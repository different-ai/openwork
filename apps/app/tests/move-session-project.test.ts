import { afterEach, expect, mock, test } from "bun:test";
import { createClientV2 } from "../src/app/lib/opencode-v2-adapter";
import { moveSessionToProject, type MoveSessionProjectDependencies } from "../src/react-app/domains/session/sidebar/move-session-project";

const originalFetch = globalThis.fetch;
afterEach(() => {
  Object.defineProperty(globalThis, "fetch", { configurable: true, value: originalFetch });
});

function dependencies(overrides: Partial<MoveSessionProjectDependencies> = {}) {
  const assignments: Record<string, Record<string, string>> = { North: { parent: "sales", side: "legal" }, home: {} };
  const listed: Record<string, Set<string>> = { North: new Set(["parent", "side"]), home: new Set() };
  const calls: string[] = [];
  const assignGroup = mock((workspaceId: string, sessionId: string, groupId: string | null) => {
    const groups = assignments[workspaceId] ?? (assignments[workspaceId] = {});
    if (groupId) groups[sessionId] = groupId;
    else delete groups[sessionId];
    calls.push(`assign:${workspaceId}:${sessionId}:${groupId ?? ""}`);
  });
  const moveOnEngine = mock(async ({ sessionId, directory }: { workspaceId: string; sessionId: string; directory: string }) => {
    calls.push(`move:${sessionId}:${directory}`);
    listed.North.delete(sessionId);
    listed.home.add(sessionId);
  });
  const reloadWorkspaces = mock(async (workspaceIds: readonly string[]) => {
    calls.push(`reload:${workspaceIds.join(",")}`);
  });
  const deps: MoveSessionProjectDependencies = {
    workspace: (workspaceId) => workspaceId === "North"
      ? { id: "North", path: "/projects/north", workspaceType: "local" }
      : workspaceId === "home" ? { id: "home", path: "/chat-home", workspaceType: "local" } : null,
    moveOnEngine,
    ownedSideChatIds: (workspaceId, sessionId) => workspaceId === "North" && sessionId === "parent" ? ["side"] : [],
    assignedGroupId: (workspaceId, sessionId) => assignments[workspaceId]?.[sessionId] ?? null,
    assignGroup,
    reloadWorkspaces,
    sessionListedIn: (workspaceId, sessionId) => listed[workspaceId]?.has(sessionId) ?? false,
    wait: async () => {},
    ...overrides,
  };
  return { deps, assignments, calls, listed, assignGroup, moveOnEngine, reloadWorkspaces };
}

test("moving a chat to another project moves it and its owned side chats on the engine and files it in the target project", async () => {
  const { deps, assignments, calls } = dependencies();
  await moveSessionToProject({ session: { workspaceId: "North", sessionId: "parent" }, destination: { workspaceId: "home", groupId: "finance" } }, deps);
  expect(calls.slice(0, 6)).toEqual([
    "move:parent:/chat-home",
    "move:side:/chat-home",
    "assign:North:parent:",
    "assign:North:side:",
    "assign:home:parent:finance",
    "reload:North,home",
  ]);
  expect(assignments).toEqual({ North: {}, home: { parent: "finance" } });
  expect(deps.moveOnEngine).toHaveBeenCalledTimes(2);
});

test("moving a chat inside the same workspace only changes its group", async () => {
  const { deps, assignments, assignGroup, moveOnEngine, reloadWorkspaces } = dependencies();
  await moveSessionToProject({ session: { workspaceId: "home", sessionId: "chat" }, destination: { workspaceId: "home", groupId: "finance" } }, deps);
  expect(assignGroup.mock.calls).toEqual([["home", "chat", "finance"]]);
  expect(moveOnEngine).not.toHaveBeenCalled();
  expect(reloadWorkspaces).not.toHaveBeenCalled();
  expect(assignments.home).toEqual({ chat: "finance" });
});

test("moving a chat to a missing or non-local project fails before moving anything", async () => {
  const { deps, moveOnEngine } = dependencies();
  await expect(moveSessionToProject({ session: { workspaceId: "North", sessionId: "parent" },
    destination: { workspaceId: "gone", groupId: null } }, deps)).rejects.toThrow("That project is no longer available.");
  await expect(moveSessionToProject({ session: { workspaceId: "North", sessionId: "parent" },
    destination: { workspaceId: "home", groupId: null } }, {
    ...deps,
    workspace: (id) => id === "home" ? { id: "home", path: "/cloud", workspaceType: "cloud" } : deps.workspace(id),
  })).rejects.toThrow("local projects");
  expect(moveOnEngine).not.toHaveBeenCalled();
});

test("the v2 engine client posts session moves to the engine move endpoint", async () => {
  const requests: Request[] = [];
  Object.defineProperty(globalThis, "fetch", { configurable: true, value: async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(input instanceof Request ? input.clone() : new Request(input, init));
    return new Response(null, { status: 204 });
  } });
  const client = createClientV2("http://127.0.0.1:8788/workspace/ws_north/opencode2", "/projects/north", { token: "fixture-token" });
  const result = await client.moveSession({ sessionID: "ses_parent", directory: "/chat-home" });
  expect(result.data).toBe(true);
  expect(requests).toHaveLength(1);
  expect(new URL(requests[0]!.url).pathname).toBe("/workspace/ws_north/opencode2/api/session/ses_parent/move");
  expect(requests[0]!.method).toBe("POST");
  expect(await requests[0]!.json()).toEqual({ directory: "/chat-home" });
});
