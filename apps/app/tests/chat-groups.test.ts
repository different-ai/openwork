import { expect, test } from "bun:test";
import type { WorkspaceSessionGroup } from "../src/app/types";
import { chatGroupIndex, groupMembers, readChatGroups, saveGroup } from "../src/react-app/domains/session/sidebar/chat-groups";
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
