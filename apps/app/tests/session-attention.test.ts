import { describe, expect, mock, test } from "bun:test";
import { isNewUnreadSessionResult } from "../src/react-app/domains/session/sidebar/utils";
import { addBackgroundShell, emptyBackgroundShellBook, settleBackgroundShell } from "../src/react-app/domains/session/status/background-shell-store";
import { createWorkspaceSessionAttentionSelector, selectSessionAttention, sessionAttentionSidebarStatus } from "../src/react-app/domains/session/status/session-attention";
import type { SessionActivityStatus } from "../src/react-app/domains/session/status/session-activity-store";
import type { WorkspaceRunningJob } from "../src/app/lib/background-shell-tasks";
import { getDisplaySessionTitle } from "../src/app/lib/session-title";

const sessions = [
  { id: "parent", title: "Plan the route" },
  { id: "child", title: "Check travel times", parentID: "parent" },
  { id: "other", title: "Review supplies" },
];
const approval = { id: "approval", reason: "credential" };

describe("sidebar computer approvals", () => {
  test("a parent waits for its own approval while its child and unrelated chat keep working", () => {
    const select = createWorkspaceSessionAttentionSelector();
    const inputs = { statuses: { parent: "responding", child: "thinking", other: "responding" } } as const;
    const active = select(sessions, inputs);
    const waiting = select(sessions, { ...inputs, computerRequests: { parent: approval } });
    expect(active.get("parent")?.status).toBe("responding");
    expect(waiting.get("parent")).toMatchObject({ status: "waiting", blockedBy: null, descendantActivity: { busy: 1, waiting: 0 } });
    expect(waiting.get("child")?.status).toBe("thinking");
    expect(waiting.get("other")?.status).toBe("responding");
    expect(select(sessions, inputs).get("parent")?.status).toBe("responding");
  });

  test("an approval from a known child also reaches its parent, even without a run snapshot", () => {
    const select = createWorkspaceSessionAttentionSelector();
    const attention = select(sessions, { computerRequests: { child: approval } });
    expect(attention.get("child")?.status).toBe("waiting");
    expect(attention.get("parent")).toMatchObject({
      status: "waiting",
      blockedBy: { sessionId: "child", kind: "permission", relationship: "child" },
      descendantActivity: { busy: 0, waiting: 1, unknown: 0 },
    });
  });

  test("when only the child is working, the parent can show the working indicator", () => {
    const select = createWorkspaceSessionAttentionSelector();
    const parent = select(sessions, { statuses: { child: "thinking" } }).get("parent");
    expect(parent && sessionAttentionSidebarStatus(parent)).toBe("thinking");
  });
});

const nested = [...sessions, { id: "grandchild", parentID: "child" }];
const activeShell = { id: "sh_render", sessionId: "grandchild", command: "render", startedAt: 100, observedAt: 100 };
const shellBook = addBackgroundShell(emptyBackgroundShellBook, activeShell);

function displayed(entry: ReturnType<typeof selectSessionAttention>, id: string) {
  const attention = entry.get(id);
  return attention && sessionAttentionSidebarStatus(attention);
}

describe("background activity", () => {
  test("a running shell keeps its owner and every ancestor working until the shell settles", () => {
    const select = createWorkspaceSessionAttentionSelector();
    expect(displayed(select(nested, { statuses: { parent: "responding" }, shells: shellBook }), "parent")).toBe("responding");
    const active = select(nested, { statuses: { parent: "idle" }, shells: shellBook });
    for (const id of ["parent", "child", "grandchild"]) {
      expect(displayed(active, id)).toBe("thinking");
      expect(active.get(id)?.working).toBe(true);
    }
    expect(displayed(active, "other")).toBe("idle");
    expect(active.get("parent")?.descendantActivity.busy).toBe(1);

    const settled = select(nested, { shells: settleBackgroundShell(shellBook, activeShell.id) });
    for (const id of ["parent", "child", "grandchild"]) {
      expect(displayed(settled, id)).toBe("idle");
      expect(settled.get(id)?.working).toBe(false);
    }
  });

  test("an engine shell job counts unless its shell already settled; non-shell jobs remain independent", () => {
    const select = createWorkspaceSessionAttentionSelector();
    const shell: WorkspaceRunningJob = { sessionId: "grandchild", job: { id: "job_shell", kind: "shell", shellId: activeShell.id, label: "render", startedAt: 100 } };
    const image: WorkspaceRunningJob = { sessionId: "child", job: { id: "job_image", kind: "image", label: "map", startedAt: 100 } };
    expect(displayed(select(nested, { jobs: [shell] }), "parent")).toBe("thinking");
    const shells = settleBackgroundShell(shellBook, activeShell.id);
    expect(displayed(select(nested, { jobs: [shell], shells }), "parent")).toBe("idle");
    const mixed = select(nested, { jobs: [shell, image], shells });
    expect(displayed(mixed, "parent")).toBe("thinking");
    expect(displayed(mixed, "grandchild")).toBe("idle");
  });

  test("active remote work rolls up through its owner without replacing higher-priority attention", () => {
    const select = createWorkspaceSessionAttentionSelector();
    const remoteWorking = new Set(["child"]);
    expect(displayed(select(sessions, { remoteWorking }), "parent")).toBe("thinking");
    expect(displayed(select(sessions, { remoteWorking, waiting: { child: "question" } }), "parent")).toBe("waiting");
    expect(displayed(select(sessions, {}), "parent")).toBe("idle");
  });

  test.each<SessionActivityStatus>(["waiting", "error", "responding", "compacting"])(
    "background work preserves the session's own %s status", (status) => {
      const select = createWorkspaceSessionAttentionSelector();
      const active = select(nested, { statuses: { grandchild: status }, shells: shellBook });
      expect(displayed(active, "grandchild")).toBe(status);
      expect(active.get("grandchild")?.working).toBe(true);
      expect(displayed(active, "parent")).toBe(status === "waiting" ? "waiting" : "thinking");
    },
  );

  test("archived owners and archived ancestors do not surface background work", () => {
    const select = createWorkspaceSessionAttentionSelector();
    const remoteWorking = new Set(["parent", "grandchild"]);
    const archivedOwner = nested.map((session) => session.id === "grandchild" ? { ...session, time: { archived: 1 } } : session);
    const ownerAttention = select(archivedOwner, { shells: shellBook });
    expect(displayed(ownerAttention, "grandchild")).toBe("idle");
    expect(displayed(ownerAttention, "parent")).toBe("idle");
    const archivedBranch = nested.map((session) => session.id === "child" ? { ...session, time: { archived: 1 } } : session);
    const branchAttention = select(archivedBranch, { statuses: { grandchild: "responding" }, shells: shellBook });
    expect(branchAttention.get("parent")).toMatchObject({ working: false, inventoryComplete: true, descendantActivity: { busy: 0, waiting: 0, unknown: 0 } });
    const archivedParent = nested.map((session) => session.id === "parent" ? { ...session, time: { archived: 1 } } : session);
    const parentAttention = select(archivedParent, { shells: shellBook, remoteWorking });
    expect(displayed(parentAttention, "parent")).toBe("idle");
    expect(parentAttention.get("parent")?.working).toBe(false);
    expect(displayed(parentAttention, "grandchild")).toBe("thinking");
  });
});

test("the sidebar marks an unselected parent unread only after its last background task ends", () => {
  const select = createWorkspaceSessionAttentionSelector();
  const markUnread = mock(() => {});
  let previous: string | undefined;
  const observe = (status: SessionActivityStatus, running: boolean, selected = false) => {
    const current = displayed(select(nested, { statuses: { parent: status }, shells: running ? shellBook : undefined }), "parent");
    if (current && isNewUnreadSessionResult(previous, current, selected)) markUnread();
    previous = current;
  };
  observe("responding", true);
  observe("idle", true);
  expect(markUnread).not.toHaveBeenCalled();
  observe("idle", false);
  observe("idle", false);
  expect(markUnread).toHaveBeenCalledTimes(1);
  observe("idle", true, true);
  observe("idle", false, true);
  expect(markUnread).toHaveBeenCalledTimes(1);
});

test("an unlisted child's live activity counts while an unreadable descendant remains unknown", () => {
  const parent = [{ id: "parent" }];
  const children: Record<string, string[]> = { parent: ["working", "waiting", "unknown"], working: ["idle"] };
  const statuses: Record<string, SessionActivityStatus> = { working: "responding", idle: "idle" };
  const active = selectSessionAttention(parent, (id) => statuses[id], (id) => id === "waiting" ? "question" : undefined,
    (id) => children[id] ?? []);
  expect(active.get("parent")).toMatchObject({
    status: "waiting", working: true, inventoryComplete: false,
    blockedBy: { sessionId: "waiting", title: getDisplaySessionTitle(""), kind: "question", relationship: "child" },
    descendantActivity: { busy: 1, waiting: 1, unknown: 1 },
  });
  const settled = selectSessionAttention(parent, () => "idle", () => undefined, (id) => children[id] ?? []);
  expect(settled.get("parent")).toMatchObject({
    status: "idle", working: false, inventoryComplete: true,
    descendantActivity: { busy: 0, waiting: 0, unknown: 0 },
  });
});

test("known busy status below an unlisted intermediate child reaches the parent", () => {
  const children: Record<string, string[]> = { parent: ["child"], child: ["grandchild"] };
  const attention = selectSessionAttention([{ id: "parent" }], (id) => id === "grandchild" ? "thinking" : undefined,
    () => undefined, (id) => children[id] ?? []);
  expect(displayed(attention, "parent")).toBe("thinking");
  expect(attention.get("parent")).toMatchObject({
    descendantActivity: { busy: 1, waiting: 0, unknown: 1 }, inventoryComplete: false,
  });
});
