import { describe, expect, test } from "bun:test";
import { createRouteArchiveReconciler } from "../src/react-app/shell/route-session-archive";
import { routeSessionUpdate } from "../src/react-app/shell/route-session-update";
import type { RouteSession } from "../src/react-app/shell/route-workspaces";

function session(archived: number, updated: number): RouteSession {
  return {
    id: "ses_example", slug: "example", directory: "/example", projectID: "project", title: "Example title", version: "1",
    time: { created: 1, updated, archived },
  };
}

describe("route archive reconciliation", () => {
  test("an in-flight inventory cannot overwrite a confirmed archive or Undo", () => {
    const changes = createRouteArchiveReconciler();
    const originalRead = changes.revision();
    changes.confirm("ws", "ses_example", 10, 2);
    const staleList = { ...session(0, 2), title: "Changed title" };
    expect(changes.reconcile("ws", staleList, { listRevision: originalRead })).toEqual({ ...staleList, time: { ...staleList.time, archived: 10 } });
    expect(changes.reconcile("other", staleList, { listRevision: originalRead })).toBe(staleList);
    const readBeforeUndo = changes.revision();
    changes.confirm("ws", "ses_example", 0, 3);
    expect(changes.reconcile("ws", session(10, 2), { listRevision: readBeforeUndo }).time.archived).toBe(0);
    expect(changes.reconcile("ws", session(10, 2), { listRevision: changes.revision() }).time.archived).toBe(0);
  });

  test("replayed metadata retains archive state without dropping unrelated fields", () => {
    const changes = createRouteArchiveReconciler();
    changes.confirm("ws", "ses_example", 10, 3);
    const staleEvent = { ...session(0, 2), title: "Renamed session" };
    expect(changes.reconcile("ws", staleEvent, { eventUpdated: 2 })).toMatchObject({ title: "Renamed session", time: { archived: 10 } });
    expect(changes.reconcile("ws", staleEvent, {}).time.archived).toBe(10);
    const newerEvent = session(0, 4);
    expect(changes.reconcile("ws", newerEvent, { eventUpdated: 4 })).toBe(newerEvent);
    expect(changes.reconcile("ws", session(10, 3), { eventUpdated: 3 }).time.archived).toBe(0);
    expect(changes.reconcile("ws", session(10, 3), { listRevision: changes.revision() }).time.archived).toBe(0);
  });

  test("partial rename, revert, archive and unarchive updates preserve the turn times", () => {
    const changes = createRouteArchiveReconciler();
    const original = session(0, 5);
    const initial = { ...original, time: { ...original.time, busy: 2, idle: 3 } };
    const apply = (info: Record<string, unknown>, current: RouteSession) => routeSessionUpdate("ws", initial.id, info, changes)(current);

    const renamed = apply({ title: "Renamed session" }, initial);
    expect(renamed.title).toBe("Renamed session");
    expect(renamed.time).toEqual(initial.time);
    const reverted = apply({ revert: { messageID: "msg_example" } }, renamed);
    expect(reverted.revert?.messageID).toBe("msg_example");
    expect(reverted.time).toEqual(initial.time);

    changes.confirm("ws", initial.id, 0, 5);
    const staleArchive = apply({ time: { updated: 4, archived: 4 } }, reverted);
    expect(staleArchive.time).toEqual({ ...initial.time, updated: 4 });
    const archived = apply({ time: { updated: 6, archived: 6 } }, staleArchive);
    expect(archived.time).toEqual({ ...initial.time, updated: 6, archived: 6 });
    const unarchived = apply({ time: { updated: 7, archived: 0 } }, archived);
    expect(unarchived.time).toEqual({ ...initial.time, updated: 7 });
  });

  test("a fresh inventory accepts an external change using the same update timestamp", () => {
    const changes = createRouteArchiveReconciler();
    changes.confirm("ws", "ses_example", 10, 3);
    const currentServerSession = session(0, 3);
    expect(changes.reconcile("ws", currentServerSession, { listRevision: changes.revision() })).toBe(currentServerSession);
    expect(changes.reconcile("ws", session(10, 3), { eventUpdated: 3 }).time.archived).toBe(0);
  });
});
