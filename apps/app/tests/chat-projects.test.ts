import { expect, test } from "bun:test";
import { projectArchive, projectForChat, projectKey, newChatWorkspace, projectGroup, projectHistory, projectLabel, projectLayout, recentChatOptions } from "../src/react-app/domains/session/sidebar/chat-projects";
import { mergeRouteWorkspaces } from "../src/react-app/shell/route-workspaces";
import { draftWorkspaceChangeBlocked, newSessionDraftOwnerKey } from "../src/react-app/domains/session/chat/new-session-destination";

const folder = { id: "folder", name: "OpenWork Chat", path: "/projects/OpenWork Chat", workspaceType: "local" as const, preset: "starter" };
const home = { ...folder, id: "home", path: "/storage/chat", chatHome: true };
const fresh = { ...home, firstLaunchChatHome: true };

test("existing Projects users go straight to Projects while Classic and flag-off users stay in Classic", () => {
  expect(projectLayout(true, "projects", [home, folder]).active).toBe(true);
  expect(projectLayout(true, null, [home, folder]).active).toBe(false);
  expect(projectLayout(false, "projects", [home, folder]).active).toBe(false);
  expect(projectLayout(true, "classic", [home, folder]).active).toBe(false);
});

test("a folder still has its history without a chat home, and a managed home can never masquerade as a folder", () => {
  expect(projectForChat(folder, undefined)).toBe(projectKey(folder.id));
  expect(projectForChat(folder, home.id, "sales")).toBe(projectKey(folder.id));
  expect(projectForChat(home, undefined, "sales")).toBeUndefined();
  expect(projectForChat(home, home.id)).toBeUndefined();
  expect(projectForChat(home, home.id, "sales")).toBe(projectKey(home.id, "sales"));
});

test("Recent chats preserves the previous scheduled visibility until the person picks a preference", () => {
  expect(recentChatOptions(null, false)).toEqual({ scheduled: "shown", sortBy: "activity" });
  expect(recentChatOptions("{", true)).toEqual({ scheduled: "hidden", sortBy: "activity" });
  expect(recentChatOptions('{"scheduled":"shown","sortBy":"name"}', true)).toEqual({ scheduled: "shown", sortBy: "name" });
  expect(recentChatOptions('{"scheduled":"grouped","sortBy":"bad"}', false)).toEqual({ scheduled: "grouped", sortBy: "activity" });
});

test("desktop provenance follows the same path across registry IDs, never a replaced or disconnected location", () => {
  const desktop = { ...fresh, displayNameResolved: fresh.name };
  const server = { ...folder, id: "server", path: fresh.path };
  const merged = mergeRouteWorkspaces([server], [desktop]);
  expect(projectLayout(true, null, merged)).toMatchObject({ active: true, homeId: "server" });
  const replaced = mergeRouteWorkspaces([{ ...folder, id: fresh.id }], [desktop]);
  expect(projectLayout(true, "projects", replaced).homeId).toBeUndefined();
  expect(projectLayout(true, "projects", mergeRouteWorkspaces([folder], [desktop])).homeId).toBeUndefined();
});

test("draft identity separates general chats, projects and parents; file-bearing drafts stay in their folder", () => {
  const destination = { workspaceId: home.id };
  const group = { ...destination, groupId: "a" };
  const parent = { ...destination, sessionId: "a", title: "Parent" };
  const keys = [destination, group, { ...destination, parent }, { workspaceId: folder.id }]
    .map(item => newSessionDraftOwnerKey("local", item));
  expect(new Set(keys).size).toBe(4);
  const state = { draft: "Read file:///notes.txt", attachments: [], mentions: {}, pasteParts: [], revertMessageId: null };
  expect(draftWorkspaceChangeBlocked(home.id, folder.id, state)).toBe(true);
  expect(draftWorkspaceChangeBlocked(home.id, home.id, state)).toBe(false);
  expect(draftWorkspaceChangeBlocked(home.id, folder.id, { ...state, draft: "Read @notes.txt", mentions: { "notes.txt": "file" } })).toBe(true);
  expect(draftWorkspaceChangeBlocked(home.id, folder.id, { ...state, draft: "Start here" })).toBe(false);
});

test("only a verified first launch defaults to Projects, and Classic wins over that default", () => {
  expect(projectLayout(true, null, [folder]).active).toBe(false);
  expect(projectLayout(true, null, [home]).active).toBe(false);
  expect(projectLayout(true, null, [fresh, folder]).active).toBe(false);
  expect(projectLayout(true, null, [fresh]).active).toBe(true);
  expect(projectLayout(true, "classic", [fresh]).active).toBe(false);
});

test("global New chat respects rollback and never falls back to the selected folder in Projects", () => {
  const resolve = (enabled: boolean, items: typeof folder[]) => newChatWorkspace(projectLayout(enabled, "projects", items), folder.id);
  expect(resolve(true, [folder, home])).toBe(home.id);
  expect(resolve(false, [folder, home])).toBe(folder.id);
  expect(resolve(true, [folder])).toBeUndefined();
  expect(resolve(true, [home, { ...home, id: "other" }])).toBeUndefined();
  expect(resolve(true, [])).toBeUndefined();
});

test("owned side chats follow their parent's project until promoted, without a child assignment", () => {
  const state = { assignments: { parent: "research" }, groups: [{ id: "research", label: "Research" }] };
  const group = projectGroup(state, new Map([["child", "parent"]]), "child");
  expect(projectLabel(home.id, home.id, home.name, state, group)).toBe("Research");
  expect(projectLabel(folder.id, home.id, "Docs", state, group)).toBe("Docs / Research");
  expect(projectGroup(state, new Map(), "child")).toBeUndefined();
  expect(state.assignments).toEqual({ parent: "research" });
});

test("a newer side chat stays under its parent in project history, without duplicating it or losing standalone chats", () => {
  const state = { assignments: { parent: "research", other: "research" }, groups: [{ id: "research", label: "Research" }] };
  const parents = new Map([["followup", "parent"], ["hidden", "parent"]]);
  const sessions = ["parent", "other", "followup", "unrelated", "hidden"].map((id, i) => ({
    id, title: id, time: { created: i + 1, updated: i + 1, archived: id === "hidden" ? 9 : undefined },
  }));
  const rows = projectHistory(sessions, parents, state, "research");
  expect(rows.map(({ chat, children }) => [chat.id, ...children.map(item => item.id)])).toEqual([["other"], ["parent", "followup"]]);
  expect(projectHistory(sessions.slice(1), parents).map(({ chat }) => chat.id)).toEqual(["unrelated", "followup", "other"]);
});

test("a project's archive lists its own chats newest first, with side chats following their parent's project", () => {
  const state = { assignments: { old: "research", parent: "research", elsewhere: "other" }, groups: [{ id: "research", label: "Research" }, { id: "other", label: "Other" }] };
  const side = { kind: "side" as const, owned: true, parentID: "parent" };
  const sessions = [
    { id: "parent", title: "Open", time: { created: 1 } }, { id: "old", title: "Old", time: { created: 1, archived: 5 } },
    { id: "side", title: "Side", time: { created: 1, archived: 9 }, openworkSessionLink: side },
    { id: "elsewhere", title: "Elsewhere", time: { created: 1, archived: 7 } }, { id: "loose", title: "Loose", time: { created: 1, archived: 6 } },
    { id: "agent", title: "Agent step", parentID: "old", time: { created: 1, archived: 8 } },
  ];
  expect(projectArchive(sessions, state, "research").map(chat => chat.id)).toEqual(["side", "old"]);
  expect(projectArchive(sessions, state).map(chat => chat.id)).toEqual(["side", "elsewhere", "loose", "old"]);
});
