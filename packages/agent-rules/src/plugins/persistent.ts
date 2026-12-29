import { hostRest } from "./persistent-rest.js";
import { checkOrdinary, prepareHttp } from "./persistent-http.js";
import { denied, startTurn, type ActiveTurn } from "./persistent-lease.js";
import {
  addVariants, findRoute, marked, sameRoute,
  type PersistentContext, type PersistentOptions, type PersistentRoute,
} from "./persistent-route.js";

export type { PersistentContext, PersistentOptions, PersistentRoute } from "./persistent-route.js";
export type { WakeSignal } from "./persistent-rest.js";

export async function registerPersistent(ctx: PersistentContext, options: PersistentOptions): Promise<() => Promise<void>> {
  const prompts = new Map<string, Map<string, PersistentRoute>>();
  const active = new Map<string, ActiveTurn>();
  const rest = options.rest && ctx.tool ? hostRest(active, options.restDecision) : undefined;
  const outgoing = new Map<string, ActiveTurn>();
  const inflight = new WeakMap<Request, ActiveTurn>();
  const events = new AbortController();
  const registrations: { dispose(): Promise<void> }[] = [];

  function finish(sessionID: string) {
    active.get(sessionID)?.stop();
    active.delete(sessionID);
    outgoing.delete(sessionID);
    prompts.delete(sessionID);
  }

  async function cleanup() {
    events.abort();
    for (const turn of active.values()) turn.interrupt();
    active.clear();
    outgoing.clear();
    prompts.clear();
    await Promise.all(registrations.splice(0).map(registration => registration.dispose()));
  }

  async function listen() {
    const stream = ctx.event.subscribe({
      types: ["session.execution.succeeded", "session.execution.failed", "session.execution.interrupted",
        "session.inbox.enqueued", "session.inbox.cancelled"],
      signal: events.signal,
    });
    for await (const { type, data } of stream) {
      if (type === "session.inbox.enqueued") {
        const turn = active.get(data.sessionID);
        if (turn && data.inboxID && prompts.get(data.sessionID)?.has(data.inboxID)) rest?.wake(turn, data.inboxID);
      } else if (type === "session.inbox.cancelled") {
        if (data.inboxID) prompts.get(data.sessionID)?.delete(data.inboxID);
      } else finish(data.sessionID);
    }
  }

  try {
    if (options.onRoutesChanged) {
      const unsubscribe = options.onRoutesChanged(() => {
        const revoked = (route: PersistentRoute) => !sameRoute(route, findRoute(options, {
          providerID: route.providerID, id: route.modelID, variant: route.variant,
        }));
        for (const turn of active.values()) if (revoked(turn.route)) turn.interrupt();
        for (const [sessionID, entries] of prompts) {
          for (const [id, route] of entries) if (revoked(route)) entries.delete(id);
          if (!entries.size) prompts.delete(sessionID);
        }
      });
      registrations.push({ dispose: async () => unsubscribe() });
    }
    if (rest && ctx.tool) {
      const unsubscribe = options.onQueue?.((sessionID, messageID) => {
        const turn = active.get(sessionID);
        if (turn && messageID && turn.messageID !== messageID) rest.wake(turn, messageID);
      });
      if (unsubscribe) registrations.push({ dispose: async () => unsubscribe() });
      if (options.registerWake) registrations.push(await options.registerWake(rest.wakeCurrent));
      registrations.push(await ctx.tool.transform(rest.install));
      registrations.push(await ctx.session.hook("compaction", rest.hide));
      registrations.push(await ctx.session.hook("generate", rest.hide));
    }
    registrations.push(await ctx.model.transform(editor => addVariants(editor, options)));
    registrations.push(await ctx.session.hook("prompt", async event => {
      const requested = options.promptRoute?.(event.metadata);
      if (requested === null) throw denied();
      if (!options.routes.length && !active.has(event.sessionID) && requested === undefined) return;
      const session = await ctx.session.get({ sessionID: event.sessionID }).catch(() => undefined);
      const route = findRoute(options, session?.model);
      if (requested) {
        if (!route || session?.parentID || requested.variant !== route.variant ||
            requested.providerID !== route.providerID || requested.modelID !== route.modelID) throw denied();
      } else if (options.promptRoute && session?.model && marked(session.model)) throw denied();
      if (active.has(event.sessionID) || prompts.has(event.sessionID)) event.delivery = "queue";
      if (!route || !session || session.parentID) return;
      const queue = prompts.get(event.sessionID) ?? new Map<string, PersistentRoute>();
      queue.set(event.messageID, route);
      prompts.set(event.sessionID, queue);
    }));
    registrations.push(await ctx.session.hook("context", event => {
      const { sessionID, model, messages } = event;
      const current = active.get(sessionID);
      if (!marked(model) || model.variant?.startsWith("ow_behavior_")) rest?.hide(event);
      if (!current && !marked(model)) return;
      if (events.signal.aborted) throw denied();
      const route = findRoute(options, model);
      const messageID = [...messages].reverse().find(entry => entry.role === "user")?.id;
      if (current?.turn.status().state === "complete") {
        current.stop();
        active.delete(sessionID);
        if (!marked(model)) return;
      } else if (current) {
        if (sameRoute(current.route, route) && current.messageID === messageID &&
            (current.route.plan || current.turn.status().state === "waiting")) return;
        current.stop();
        throw denied();
      }
      const queue = prompts.get(sessionID);
      if (!route || !messageID || !sameRoute(route, queue?.get(messageID))) throw denied();
      queue?.delete(messageID);
      active.set(sessionID, startTurn(ctx, options, route, sessionID, messageID));
    }));
    registrations.push(await ctx.session.hook("model.request", event => {
      if (event.kind !== "primary" || !marked(event.model)) return;
      const current = active.get(event.sessionID);
      if (!current || !sameRoute(current.route, findRoute(options, event.model))) throw denied();
      outgoing.set(event.sessionID, current);
    }));
    registrations.push(await ctx.session.hook("experimental.ws.handshake", event => {
      if (event.kind !== "primary" || !marked(event.model)) return;
      event.url = "data:,";
      throw new Error("Persistent requires the HTTP Responses transport.");
    }));
    registrations.push(await ctx.session.hook("http.request", async event => {
      const { sessionID, model, request } = event;
      const current = event.kind === "primary" ? outgoing.get(sessionID) : undefined;
      try {
        if (!current && (event.kind !== "primary" || !marked(model))) return await checkOrdinary(request);
        outgoing.delete(sessionID);
        if (!current || !sameRoute(current.route, findRoute(options, model))) throw denied();
        event.request = await prepareHttp(request, current, sessionID, options.verifyRequest);
        inflight.set(event.request, current);
      } catch {
        current?.stop();
        event.request = new Request("data:,");
        event.response = Response.json({ error: { message: denied().message } }, { status: 403 });
        throw denied();
      }
    }));
    registrations.push(await ctx.session.hook("http.response", async event => {
      if (event.kind !== "primary" || !marked(event.model)) return;
      const current = inflight.get(event.request);
      inflight.delete(event.request);
      if (!current || current !== active.get(event.sessionID) || !sameRoute(current.route, findRoute(options, event.model)) ||
          event.response.redirected || (event.response.status >= 300 && event.response.status < 400)) {
        current?.stop();
        void event.response.body?.cancel().catch(() => {});
        throw denied();
      }
      if (!current.route.plan) event.response = await current.turn.observe(event.response, event.request.signal);
    }));
    registrations.push(await ctx.session.hook("retry", event => {
      if (marked(event.model)) event.decision = { retry: false };
    }));
    void listen().finally(() => {
      if (!events.signal.aborted) {
        for (const turn of active.values()) turn.interrupt();
        events.abort();
      }
    }).catch(() => {});
    return cleanup;
  } catch (error) {
    await cleanup();
    throw error;
  }
}
