import { modelBehaviorPlan } from "@openwork/types/model-behavior";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { isAbsolute } from "node:path";
import { registerPersistent, type PersistentContext, type PersistentRoute, type WakeSignal } from "@openwork/agent-rules/plugins/persistent";
import { sameRoute } from "@openwork/agent-rules/plugins/persistent-route";
import { record } from "@openwork/agent-rules/plugins/persistent-turn-wire";
import constants from "../../../../constants.json" with { type: "json" };

const idField = { type: "string", minLength: 30, maxLength: 30 };
const wakeFields = { sessionID: idField, turnID: idField, variant: { type: "string", maxLength: 35 }, messageID: idField };
const definition = {
  id: "openwork.persistent",
  methods: {
    wake: {
      input: { type: "object", properties: wakeFields, required: Object.keys(wakeFields), maxProperties: 4, additionalProperties: true },
      output: { type: "object", properties: { woke: { type: "boolean" } }, required: ["woke"], additionalProperties: false },
    },
  },
  events: {},
};

function isWakeSignal(input: unknown): input is WakeSignal {
  if (!record(input) || Object.keys(input).length !== 4) return false;
  const { sessionID, turnID, variant, messageID } = input;
  return typeof sessionID === "string" && /^ses_[a-zA-Z0-9]{26}$/.test(sessionID) &&
    typeof turnID === "string" && /^msg_[a-zA-Z0-9]{26}$/.test(turnID) &&
    typeof variant === "string" && /^ow_persist_[a-f0-9]{24}$/.test(variant) &&
    typeof messageID === "string" && /^msg_[a-f0-9]{26}$/.test(messageID);
}

type RequestBroker = (fetcher: typeof fetch, endpoint: string, signal: AbortSignal) => Promise<Response | null>;
type Broker = { fetchSession: RequestBroker; modelBehaviors: RequestBroker };
type Actor = { identity: string; gatewayKey: string };
type Context = PersistentContext & {
  options: { desktopSession?: unknown };
  provider: { reload(): Promise<void> };
  app?: { version?: string };
  rpc?: {
    register(schema: typeof definition, handlers: {
      wake(input: unknown): Promise<{ woke: boolean }>;
    }): Promise<{ dispose(): Promise<void> }>;
  };
};

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const binding = (actor: Actor, key: string) => digest(actor.identity + ":" + key);
const fingerprint = /^[0-9a-f]{64}$/;
const catalogs = new Map<string, ReturnType<typeof desktopBehaviors>>();

function isBroker(value: unknown): value is Broker {
  return record(value) && typeof value.fetchSession === "function" && typeof value.modelBehaviors === "function";
}

function credentialBroker() {
  const file = process.env.OPENWORK_PROVIDER_SESSION_BROKER;
  if (!file || !isAbsolute(file)) return;
  const value: unknown = createRequire(import.meta.url)(file);
  if (isBroker(value)) return value;
}

async function read(request: RequestBroker, endpoint: string, signal: AbortSignal) {
  const response = await request(fetch, endpoint, signal);
  if (!response?.ok || response.redirected || signal.aborted) {
    await response?.body?.cancel();
    return;
  }
  const result: unknown = await response.json();
  return record(result) && !signal.aborted ? result : undefined;
}

function approvedRoutes(items: unknown, actor: Actor, origin: string): PersistentRoute[] {
  if (!Array.isArray(items)) return [];
  const routes: PersistentRoute[] = [];
  for (const item of items) {
    if (!record(item)) continue;
    const { providerID, modelID, endpoint, variant, pin, gateway, keySha256 } = item;
    if (typeof providerID !== "string" || typeof modelID !== "string" || typeof endpoint !== "string" ||
        typeof variant !== "string" || typeof pin !== "string" || typeof gateway !== "boolean") continue;
    const key = gateway ? actor.gatewayKey : keySha256;
    if (typeof key !== "string" || !fingerprint.test(key)) continue;
    if (!gateway && (/^(?:[il]pr_|openwork(?:$|-))/.test(providerID) || modelID !== "gpt-6.3-astra")) continue;
    if (gateway && (!/^ipr_[a-z0-9]{26}$/.test(providerID) || !/^gwm_[A-Za-z0-9_-]+$/.test(modelID) ||
        endpoint !== origin + "/api/v1/providers/" + providerID + "/responses")) continue;
    const plan = modelBehaviorPlan.safeParse(item.plan).data;
    const scheduled = modelBehaviorPlan.safeParse(item.scheduled).data;
    if (item.scheduled !== undefined && !scheduled?.persistent) continue;
    if (variant.startsWith("ow_behavior_") && (!gateway || !plan || plan.persistent)) continue;
    routes.push({ providerID, modelID, endpoint, variant, pin, gateway, binding: binding(actor, key),
      ...(scheduled && { scheduled }), ...(variant.startsWith("ow_behavior_") && plan ? { plan } : {}) });
  }
  return routes.sort((a, b) => a.providerID.localeCompare(b.providerID) || a.modelID.localeCompare(b.modelID));
}

export function desktopBehaviors(endpoint: string, broker: Broker) {
  const origin = new URL(endpoint).origin;
  const lifetime = new AbortController();
  const subscribers = new Set<() => void>();
  let actor: Actor | undefined;
  let routes: PersistentRoute[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let refreshAt = 0;
  let expires = 0;
  let revision = 0;

  function publish(next: PersistentRoute[]) {
    refreshAt = Date.now() + (next.length ? 15_000 : 60_000);
    expires = Date.now() + 25_000;
    if (routes.length === next.length && routes.every((route, index) => sameRoute(route, next[index]))) return;
    routes = next;
    for (const notify of subscribers) notify();
  }

  async function session() {
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(1500)]);
    const data = await read(broker.fetchSession, endpoint, signal);
    if (!data || typeof data.identity !== "string" || !fingerprint.test(data.identity) ||
        typeof data.orgId !== "string" || !data.orgId || "token" in data || data.inferenceOrigin !== origin ||
        typeof data.inferenceKey !== "string" || !/^ow_local_[a-f0-9]{64}$/.test(data.inferenceKey)) return;
    return { identity: data.identity, gatewayKey: digest(data.inferenceKey) };
  }

  async function refresh(current: Actor, signal = lifetime.signal) {
    const ticket = ++revision;
    const cancel = AbortSignal.any([signal, lifetime.signal, AbortSignal.timeout(8500)]);
    const data = await read(broker.modelBehaviors, endpoint, cancel).catch(() => undefined);
    if (actor !== current || signal.aborted || lifetime.signal.aborted) return [];
    const next = data?.identity === current.identity ? approvedRoutes(data.routes, current, origin) : [];
    if (ticket === revision) publish(next);
    return next;
  }

  async function poll() {
    const observed = await session().catch(() => undefined);
    if (lifetime.signal.aborted) return;
    if (observed?.identity !== actor?.identity || observed?.gatewayKey !== actor?.gatewayKey) {
      actor = observed;
      revision++;
      publish([]);
      refreshAt = 0;
    }
    if (actor && Date.now() >= refreshAt) {
      refreshAt = Date.now() + 10_000;
      void refresh(actor);
    }
    timer = setTimeout(poll, 2000);
    timer.unref?.();
  }

  return {
    get routes() { return Date.now() < expires ? routes : [] },
    subscribe(notify: () => void) {
      subscribers.add(notify);
      if (subscribers.size === 1) void poll();
      return () => {
        subscribers.delete(notify);
        if (subscribers.size) return;
        lifetime.abort();
        clearTimeout(timer);
        catalogs.delete(endpoint);
      };
    },
    async authorize(route: PersistentRoute, signal: AbortSignal) {
      const current = actor;
      if (!current || signal.aborted || !routes.some(candidate => sameRoute(route, candidate))) return false;
      const next = await refresh(current, signal);
      return !signal.aborted && actor === current && next.some(candidate => sameRoute(route, candidate)) &&
        routes.some(candidate => sameRoute(route, candidate));
    },
    verifyRequest(route: PersistentRoute, request: Request) {
      const key = /^Bearer ([^\s,]+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
      if (!actor || !key || route.binding !== binding(actor, digest(key)) || Date.now() >= expires ||
          !routes.some(candidate => sameRoute(route, candidate))) return false;
      for (const name of request.headers.keys()) {
        if (/^(?:x-)?(?:openai-)?(?:organization|project)(?:-id)?$|^(?:x-)?(?:goog-)?api-key$/i.test(name)) return false;
      }
      return true;
    },
  };
}

export default {
  id: definition.id,
  async setup(ctx: Context) {
    const endpoint = ctx.options.desktopSession;
    if (typeof endpoint !== "string" || !/^http:\/\/127\.0\.0\.1:\d+\/session$/.test(endpoint)) return;
    const broker = credentialBroker();
    if (!broker || typeof ctx.provider?.reload !== "function") return;
    const catalog = catalogs.get(endpoint) ?? desktopBehaviors(endpoint, broker);
    catalogs.set(endpoint, catalog);
    const rpc = ctx.app?.version === constants.opencodeV2Version ? ctx.rpc : undefined;
    return registerPersistent(ctx, {
      get routes() { return catalog.routes },
      rest: true,
      authorize: catalog.authorize,
      verifyRequest: catalog.verifyRequest,
      registerWake: rpc && typeof rpc.register === "function" ? notify => rpc.register(definition, {
        async wake(input) {
          return { woke: isWakeSignal(input) && await notify(input) };
        },
      }) : undefined,
      promptRoute(metadata) {
        if (!record(metadata) || !record(metadata.openwork)) return;
        const { persistentVariant: variant, persistentProviderID: providerID, persistentModelID: modelID } = metadata.openwork;
        if (variant === undefined && providerID === undefined && modelID === undefined) return;
        if (typeof variant !== "string" || typeof providerID !== "string" || typeof modelID !== "string") return null;
        return { providerID, modelID, variant };
      },
      onRoutesChanged(notify) {
        return catalog.subscribe(() => {
          notify();
          void ctx.provider.reload().catch(() => {});
        });
      },
    });
  },
};
