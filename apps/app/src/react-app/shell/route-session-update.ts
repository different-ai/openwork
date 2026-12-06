import type { createRouteArchiveReconciler } from "./route-session-archive";
import type { RouteSession } from "./route-workspaces";

function runtimeSessionTimes(value: unknown): { created?: number; updated?: number; archived?: number } {
  if (!value || typeof value !== "object") return {};
  const times: { created?: number; updated?: number; archived?: number } = {};
  for (const key of ["created", "updated", "archived"] as const) {
    const time: unknown = Reflect.get(value, key);
    if (typeof time === "number") times[key] = time;
  }
  return times;
}

export function routeSessionUpdate(
  workspaceId: string,
  sessionId: string,
  info: Record<string, unknown>,
  archiveChanges: ReturnType<typeof createRouteArchiveReconciler>,
): (session: RouteSession) => RouteSession {
  const times = runtimeSessionTimes(info.time);
  return (session) => {
    const next = { ...session, ...info, time: { ...session.time, ...times }, id: sessionId };
    return times.archived === undefined ? next : archiveChanges.reconcile(workspaceId, next, { eventUpdated: times.updated });
  };
}
