import { expect, test } from "bun:test";
import type { WorkspaceSessionGroup } from "../src/app/types";
import {
  chatGroupIndex, groupMembers, matchSections, planSectionMove, readChatGroups, restoreSectionLinks, saveGroup, saveSectionLinks, type ChatGroup,
} from "../src/react-app/domains/session/sidebar/chat-groups";
import { projectList } from "../src/react-app/domains/session/sidebar/chat-projects";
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
  const { rows } = projectList(data, states, "home");
  expect(rows.map(row => [row.workspace.id, row.group?.id, row.label])).toEqual([
    ["folder", undefined, "Launch"], ["more", undefined, "More"], ["home", "one", "Launch"],
  ]);
  expect(new Set(rows.map(row => row.key)).size).toBe(3);
  expect(rows.map(row => row.showChatsOnly)).toEqual([false, false, true]);
  expect(projectList(data, states, undefined).rows.map(row => row.workspace.id)).toEqual(["folder", "more"]);
  expect(JSON.stringify({ data, states })).toBe(before);
});

const south = { ...inventory[1]!, workspace: { ...inventory[1]!.workspace, id: "south", name: "South" } };
const both = [...inventory, south];
const sources = { ...states, south: {
  groups: [{ id: "one", label: "  bOOKings " }, { id: "two", label: "Bookings 2027" }],
  assignments: { a: "one" },
} };

test("one global section per trimmed, case-insensitive name keeps projects and original assignments separate", () => {
  const before = JSON.stringify(sources);
  const { groups, chats } = chatGroupIndex(both, sources, "home", []);
  const sections = matchSections(groups);
  expect(sections.map(section => section.label)).toEqual(["Bookings", "Bookings 2027"]);
  expect(sections[0]!.sources.map(group => group.project?.name)).toEqual(["Events", "South"]);
  expect(groupMembers(sections[0]!, chats).map(chat => [chat.workspaceId, chat.sessionId])).toEqual([
    ["folder", "a"], ["south", "a"],
  ]);
  expect(groupMembers(sections[1]!, chats)).toEqual([]);
  expect(JSON.stringify(sources)).toBe(before);
});

test("matching follows new assignments, renames, disconnects and reconnects without copying any chats", () => {
  const changed = { ...sources, south: { ...sources.south, assignments: { a: "one", b: "one" } } };
  const added = [...inventory, { ...south, sessions: [...south.sessions, { id: "b", title: "New deal" }] }];
  const current = chatGroupIndex(added, changed, "home", []);
  expect(groupMembers(matchSections(current.groups)[0]!, current.chats).map(chat => chat.sessionId)).toEqual(["a", "a", "b"]);
  const renamed = chatGroupIndex(added, { ...changed, south: { ...changed.south, groups: [{ id: "one", label: "Deals" }] } }, "home", []);
  expect(matchSections(renamed.groups).map(section => section.label)).toEqual(["Bookings", "Deals"]);
  const offline = chatGroupIndex(inventory, sources, "home", []);
  expect(groupMembers(matchSections(offline.groups)[0]!, offline.chats)).toHaveLength(1);
  const back = chatGroupIndex(added, changed, "home", []);
  expect(groupMembers(matchSections(back.groups)[0]!, back.chats)).toHaveLength(3);
});

test("links on matching groups and a same-name personal list deduplicate without rewriting the original lists", () => {
  const [north, other] = chatGroupIndex(both, sources, "home", []).groups;
  const old = [
    { id: north!.id, label: "", links: [key("south", "a"), key("home", "a"), key("offline", "x")] },
    { id: other!.id, label: "", links: [key("home", "a")] },
    { id: "mine", label: "Bookings", links: [key("home", "a")] },
  ];
  const before = JSON.stringify(old);
  const { groups, chats } = chatGroupIndex(both, sources, "home", old);
  const section = matchSections(groups)[0]!;
  expect(section.sources).toHaveLength(3);
  expect(groupMembers(section, chats).map(chat => chat.key)).toEqual([key("folder", "a"), key("south", "a"), key("home", "a")]);
  const extra = key("home", "other");
  const saved = saveSectionLinks(old, section, [...section.links, extra]);
  expect(saved.slice(0, 2)).toEqual(old.slice(0, 2));
  expect(saved[2]).toEqual({ ...old[2], links: [key("home", "a"), extra] });
  const unlinked = saveSectionLinks(old, section, section.links.filter(item => item !== key("home", "a")));
  expect(unlinked.map(item => item.links)).toEqual([[key("south", "a"), key("offline", "x")], [], []]);
  expect(JSON.stringify(old)).toBe(before);
});

test("adding a standalone chat to a shared section preserves it even when source projects disconnect", () => {
  const { groups } = chatGroupIndex(both, sources, "home", []);
  const saved = saveSectionLinks([], matchSections(groups)[0]!, [key("home", "other")]);
  expect(saved).toHaveLength(1);
  expect(saved[0]!.id.startsWith("folder:")).toBe(false);
  const offline = chatGroupIndex([inventory[0]!], sources, "home", saved);
  expect(groupMembers(offline.groups[0]!, offline.chats).map(chat => chat.title)).toEqual(["Lunch"]);
  expect(matchSections(chatGroupIndex(both, sources, "home", saved).groups)).toHaveLength(2);
});

test("one project keeps its existing link record and a renamed section follows it", () => {
  const first = matchSections(chatGroupIndex(inventory, states, "home", []).groups)[0]!;
  const saved = saveSectionLinks([], first, [key("home", "other")]);
  expect(saved).toEqual([{ id: first.sources[0]!.id, label: "", links: [key("home", "other")] }]);
  const moved = { ...states, folder: { ...states.folder, groups: [{ id: "one", label: "Deals" }] } };
  const index = chatGroupIndex(inventory, moved, "home", saved);
  const renamed = matchSections(index.groups)[0]!;
  expect(renamed.label).toBe("Deals");
  expect(groupMembers(renamed, index.chats).map(chat => chat.title)).toEqual(["Plan the workshop", "Lunch"]);
});

test("editing a matched section preserves links added since opening the editor", () => {
  const old = [{ id: "personal", label: "Bookings", links: [key("home", "a")] }];
  const section = matchSections(chatGroupIndex(both, sources, "home", old).groups)[0]!;
  const current = [{ ...old[0]!, links: [...old[0]!.links, key("offline", "new")] }];
  const updated = saveSectionLinks(current, section, [key("home", "other")]);
  expect(updated[0]?.links).toEqual([key("offline", "new"), key("home", "other")]);
  expect(saveSectionLinks(current, section, section.links)).toBe(current);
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

function planned(saved: ChatGroup[]) {
  const { groups, chats } = chatGroupIndex(both, sources, "home", saved);
  const sections = matchSections(groups);
  const named = (label: string) => sections.find(section => section.label === label)!;
  return { chats, named, sections };
}

test("a chat joins its own project's group when it has none, and is linked from anywhere else", () => {
  const { chats, named } = planned([]);
  const join = named("Bookings 2027");
  const plan = planSectionMove(chats, [key("south", "a"), key("folder", "a"), key("home", "a"), key("home", "side"), "gone"], { leave: [named("Bookings")], join });
  expect(plan.left).toBe(true);
  expect(plan.assignments).toEqual([
    { workspaceId: "south", sessionId: "a", previous: "one", next: "two" },
    { workspaceId: "folder", sessionId: "a", previous: "one", next: null },
  ]);
  expect(plan.links([])).toEqual([{ id: join.sources[0]!.id, label: "", links: [key("folder", "a"), key("home", "a"), key("home", "side")] }]);
});

test("filing without leaving a section keeps the chat's project group", () => {
  const { chats, named } = planned([]);
  const plan = planSectionMove(chats, [key("south", "a")], { leave: [], join: named("Bookings 2027") });
  expect([plan.left, plan.assignments]).toEqual([false, []]);
  expect(plan.links([])[0]!.links).toEqual([key("south", "a")]);
});

test("taking a chat out clears every link to it, never a project, and undo puts back only what moved", () => {
  const other = key("home", "other");
  const before: ChatGroup[] = [{ id: "mine", label: "Bookings", links: [other, key("home", "side")] }, { id: "trip", label: "Trip", links: [other, key("home", "a")] }];
  const { chats, sections } = planned(before);
  const plan = planSectionMove(chats, [other, key("home", "a")], { leave: sections });
  expect(plan.assignments).toEqual([]);
  const after = plan.links(before);
  expect(after.map(group => group.links)).toEqual([[key("home", "side")], []]);
  const edited = [...after.map(group => group.id === "mine" ? { ...group, links: [...group.links, "later"] } : group), { id: "made", label: "New", links: [other] }];
  expect(restoreSectionLinks(edited, before, [other, key("home", "a")]).map(group => [group.id, group.links])).toEqual([
    ["mine", [key("home", "side"), "later", other]], ["trip", [other, key("home", "a")]],
  ]);
});
