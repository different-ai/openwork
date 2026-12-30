import { findRoute, sameRoute, type PersistentContext, type PersistentOptions, type PersistentRoute } from "./persistent-route.js";
import { createPersistentTurn } from "./persistent-turn.js";

export const denied = () => new Error("Persistent is unavailable. Check the selected model, extension and account access.");

export function startTurn(
  ctx: PersistentContext, options: PersistentOptions, route: PersistentRoute, sessionID: string, messageID: string,
) {
  const controller = new AbortController();
  const signal = controller.signal;
  let refresh: ReturnType<typeof setTimeout> | undefined;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  const turn = createPersistentTurn({
    signal,
    gatewayModel: route.gateway ? route.modelID : undefined,
    onDeadline(deadline, state) {
      clearTimeout(expiry);
      const timeout = state === "active" ? 86_400_000 : Math.max(0, deadline - Date.now());
      expiry = setTimeout(interrupt, timeout);
    },
  });

  function stop() {
    clearTimeout(refresh);
    clearTimeout(expiry);
    controller.abort();
  }

  function interrupt() {
    if (signal.aborted) return;
    const state = turn.status().state;
    stop();
    if (state !== "complete" && state !== "failed" && state !== "cancelled") {
      void ctx.session.interrupt({ sessionID, resume: false }).catch(() => {});
    }
  }

  async function permitted() {
    if (signal.aborted) return false;
    const timeout = setTimeout(interrupt, 10_000);
    let cancel: () => void = () => {};
    const cancelled = new Promise<false>(resolve => { cancel = () => resolve(false) });
    signal.addEventListener("abort", cancel, { once: true });
    try {
      const result = await Promise.race([
        cancelled,
        Promise.all([ctx.session.get({ sessionID }), options.authorize(route, signal, sessionID)]),
      ]);
      if (!result || signal.aborted) return false;
      const [session, allowed] = result;
      return allowed === true && session !== undefined && !session.parentID &&
        sameRoute(route, findRoute(options, session.model));
    } catch {
      return false;
    } finally {
      clearTimeout(timeout);
      signal.removeEventListener("abort", cancel);
    }
  }

  function monitor() {
    if (signal.aborted || refresh !== undefined) return;
    refresh = setTimeout(async () => {
      refresh = undefined;
      const state = turn.status().state;
      if (state === "complete" || state === "failed" || state === "cancelled") return stop();
      if (state === "expired" || !(await permitted())) return interrupt();
      monitor();
    }, 5000);
  }

  return { messageID, route, turn, signal, permitted, monitor, interrupt, stop };
}

export type ActiveTurn = ReturnType<typeof startTurn>;
