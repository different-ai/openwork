import { expect, test } from "bun:test";
import type { WorkspaceSessionGroup } from "../src/app/types";
import { chatGroupIndex, groupMembers, readChatGroups, saveGroup, projectSections } from "../src/react-app/domains/session/sidebar/chat-groups";
import { projectKey, projectList } from "../src/react-app/domains/session/sidebar/chat-projects";
import { sessionSelectionKey } from "../src/react-app/domains/session/sidebar/session-selection-store";
import { buildParentSideChatIndex } from "../src/react-app/domains/session/sidebar/parent-side-chats";

const key = (workspaceId: string, sessionId: string) => sessionSelectionKey({ workspaceId, sessionId });
const inventory: WorkspaceSessionGroup[] = [
  {
    workspace: { id: "home", name: "Chat", workspaceType: "local", path: "/chat", chatHome: true, preset: "starter" },
    status: "ready",
    sessions: [
      { id: "a", title: "Launch plan" },
      { id: "side", title: "Availability", openworkSessionLink: { kind: "side", owned: true, parentID: "a" } },
      { id: "other", title: "Lunch" },
      { id: "archive", title: "Past", time: { archived: 5 } },
      { id: "agent", title: "Assistant", parentID: "a" },
    ],
  },
  {
    workspace: { id: "folder", name: "Events", workspaceType: "local", path: "/events", preset: "starter" },
    status: "ready",
    sessions: [{ id: "a", title: "Plan the workshop" }],
  },
];
const states = {
  home: { groups: [{ id: "one", label: "Launch" }], assignments: { a: "one" } },
  folder: { groups: [{ id: "one", label: "Bookings" }], assignments: { a: "one" } },
};
const links = [key("home", "a"), key("folder", "a"), key("home", "other"), key("home", "side")];

test("the project list retains folder order, chat-only projects and distinct identities for identical names", () => {
  const same = { ...inventory[1]!, workspace: { ...inventory[1]!.workspace, name: "Launch" } };
  const more = { ...same, workspace: { ...same.workspace, id: "more", name: "More", path: "/more" } };
  const data = [same, inventory[0]!, more];
  const before = JSON.stringify({ data, states });
  const first = { separate: false, foldersFirst: true };
  const { rows } = projectList(data, states, "home", first);
  expect(rows.map(row => [row.workspace.id, row.group?.id, row.label])).toEqual([
    ["folder", undefined, "Launch"], ["more", undefined, "More"], ["home", "one", "Launch"],
  ]);
  expect(new Set(rows.map(row => row.key)).size).toBe(3);
  expect(projectList(data, states, "home", { ...first, foldersFirst: false }).rows.map(row => row.workspace.id)).toEqual(["home", "folder", "more"]);
  expect(projectList(data, states, "home", { ...first, separate: true }).rows.map(row => row.label)).toEqual(["Launch"]);
  expect(projectList(data, states, undefined, first).rows.map(row => row.workspace.id)).toEqual(["folder", "more"]);
  expect(JSON.stringify({ data, states })).toBe(before);
});

test("project sections show only their own slice of a personal list, with side chats under the parent's project", () => {
  const saved = saveGroup([], { id: "week", label: "This week", links });
  const sideChats = buildParentSideChatIndex(inventory, { groups: states });
  const index = chatGroupIndex(inventory, states, "home", saved, sideChats);
  const sections = projectSections(index);
  const home = sections.get(projectKey("home", "one"))!;
  const folder = sections.get(projectKey("folder"))!;
  expect(home.map(s => s.group.label)).toEqual(["This week"]);
  expect(home[0]!.members.map(m => m.sessionId)).toEqual(["a", "side"]);
  expect(folder.map(s => s.group.label)).toEqual(["Bookings", "This week"]);
  expect(folder[0]!.group.source?.group.id).toBe("one");
  expect(folder[1]!.members.map(m => m.workspaceId)).toEqual(["folder"]);
  expect(folder[1]!.allMembers.map(m => m.key)).toEqual(links);
  expect(sections.has(projectKey("home"))).toBe(false);
  expect(groupMembers(index.groups[0]!, index.chats)).toHaveLength(4);
});

test("identically named sections stay separate, including empty ones, and links cannot change assignments", () => {
  const second = { ...inventory[1]!, workspace: { ...inventory[1]!.workspace, id: "south", name: "South" } };
  const data = [...inventory, second];
  const source = { ...states, south: { groups: [{ id: "one", label: "Bookings" }, { id: "two", label: "Empty" }], assignments: { a: "one" } } };
  const index = chatGroupIndex(data, source, "home", []);
  const north = index.groups[0]!;
  const saved = saveGroup([], { ...north, links: [key("south", "a")] });
  const linked = chatGroupIndex(data, source, "home", saved);
  expect(linked.groups.map(group => [group.label, group.folder])).toEqual([["Bookings","Events"],["Bookings","South"],["Empty","South"]]);
  expect(groupMembers(linked.groups[0]!, linked.chats)).toHaveLength(2);
  const local = projectSections(linked).get(projectKey("folder"))!;
  expect(local[0]!.members.map(m => m.workspaceId)).toEqual(["folder"]);
  expect(projectSections(linked).get(projectKey("south"))!.map(s => s.group.label)).toEqual(["Bookings", "Empty"]);
  expect(source.south.assignments).toEqual({ a: "one" });
});

test("cross-folder links don't move chats, turn projects into groups or promote side chats", () => {
  const sideChats = buildParentSideChatIndex(inventory, { groups: states });
  const stored = saveGroup([], { id: "week", label: "This week", links });
  const { groups, chats } = chatGroupIndex(inventory, states, "home", stored, sideChats);
  expect(groups.map(group => group.label)).toEqual(["This week", "Bookings"]);
  expect(groupMembers(groups[0]!, chats).map(chat => [chat.title, chat.location])).toEqual([
    ["Launch plan", "Launch"], ["Plan the workshop", "Events / Bookings"], ["Lunch", ""], ["Availability", "Launch"],
  ]);
  expect(chats.get(key("home", "side"))?.parentId).toBe("a");
  const extended = saveGroup(stored, { ...groups[1]!, links: [links[0]!, links[1]!] });
  const reloaded = chatGroupIndex(inventory, states, "home", readChatGroups(JSON.stringify(extended))!);
  expect(groupMembers(reloaded.groups[1]!, reloaded.chats).map(chat => chat.title)).toEqual(["Plan the workshop", "Launch plan"]);
  expect(states.home.assignments).toEqual({ a: "one" });
  expect(states.folder.assignments).toEqual({ a: "one" });
  expect(JSON.stringify(extended)).not.toContain("Launch plan");
  expect(JSON.stringify(extended)).not.toContain("Bookings");
});

test("unavailable chats stay out of view and links survive a rename while a folder is disconnected", () => {
  const saved = saveGroup([], { id: "week", label: "Week", links: [...links, key("home", "archive"), key("home", "agent")] });
  const offline = chatGroupIndex(inventory.slice(0, 1), states, "home", saved);
  expect(groupMembers(offline.groups[0]!, offline.chats).map(chat => chat.title)).toEqual(["Launch plan", "Lunch", "Availability"]);
  const renamed = saveGroup(saved, { ...offline.groups[0]!, label: " Next " });
  const back = chatGroupIndex(inventory, states, "home", renamed);
  expect(back.groups[0]?.label).toBe("Next");
  expect(groupMembers(back.groups[0]!, back.chats)).toHaveLength(4);
  expect(readChatGroups('{"broken":true}')).toBeNull();
});
