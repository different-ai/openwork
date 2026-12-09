import { describe, expect, test } from "bun:test";

import {
  closeWorkbenchTab,
  focusWorkbenchSideChat,
  navigateWorkbenchSideChat,
  openWorkbenchSideChatForOwner,
  removeWorkbenchSideChat,
  replaceWorkbenchSideChat,
  setWorkbenchSideChat,
  setWorkbenchSplit,
  syncWorkbenchSnapshot,
  workbenchSideChatsOf,
  type WorkbenchSnapshot,
} from "../src/react-app/domains/session/chat/workbench-store";

const tab = (sessionId: string) => ({ workspaceId: "ws", sessionId, title: sessionId });
const main = tab("main");
const start: WorkbenchSnapshot = {
  revision: 0, primary: main, secondary: null, focusedPane: "primary", sideChats: {},
  tabs: [main, tab("a"), tab("b"), tab("c"), tab("child")],
};
const ids = (state: WorkbenchSnapshot) => workbenchSideChatsOf(state, main).map((chat) => chat.sessionId);
const open = (...sessionIds: string[]) => sessionIds.reduce((state, id) => setWorkbenchSideChat(state, main, tab(id)), start);

describe("several side chats open next to a chat", () => {
  test("each new side chat opens to the right and takes focus", () => {
    const state = open("a", "b", "c");
    expect(ids(state)).toEqual(["a", "b", "c"]);
    expect(state.secondary?.sessionId).toBe("c");
    expect(state.focusedPane).toBe("secondary");
  });

  test("focusing a pane keeps the order; closing one keeps the others", () => {
    const focused = focusWorkbenchSideChat(open("a", "b", "c"), tab("a"));
    expect(ids(focused)).toEqual(["a", "b", "c"]);
    expect(focused.secondary?.sessionId).toBe("a");
    const closed = removeWorkbenchSideChat(focused, tab("a"));
    expect(ids(closed)).toEqual(["b", "c"]);
    expect(closed.secondary?.sessionId).toBe("c");
    expect(closed.focusedPane).toBe("primary");
    expect(ids(setWorkbenchSplit(closed, null))).toEqual(["b"]);
  });

  test("opening a session inside a pane replaces that pane in place", () => {
    const state = navigateWorkbenchSideChat(focusWorkbenchSideChat(open("a", "b"), tab("a")), tab("child"));
    expect(ids(state)).toEqual(["child", "b"]);
    expect(state.secondary?.sessionId).toBe("child");
    expect(ids(replaceWorkbenchSideChat(open("a", "b"), tab("b"), tab("a")))).toEqual(["a"]);
  });

  test("the panes come back with the chat and drop sessions that went away", () => {
    const state = open("a", "b");
    const elsewhere = syncWorkbenchSnapshot(state, { workspaceId: "ws", primarySessionId: "c", sessions: [], sessionsKnown: true });
    expect(elsewhere.secondary).toBeNull();
    const back = syncWorkbenchSnapshot(elsewhere, { workspaceId: "ws", primarySessionId: "main", sessions: [], sessionsKnown: true });
    expect(ids(back)).toEqual(["a", "b"]);
    expect(ids(closeWorkbenchTab(back, tab("a")))).toEqual(["b"]);
  });
});


describe("single side pane", () => {
  test.each([
    { singleSlot: false, additionalPane: false, expected: ["a", "b"] },
    { singleSlot: true, additionalPane: false, expected: ["b"] },
    { singleSlot: true, additionalPane: true, expected: ["a", "b"] },
  ])("opening with single slot=$singleSlot and Option/Alt=$additionalPane", ({ expected, ...options }) => {
    const state = openWorkbenchSideChatForOwner(open("a"), main, tab("b"), options);
    expect(ids(state)).toEqual(expected);
    expect(state.secondary?.sessionId).toBe("b");
    expect(state.tabs).toContainEqual(tab("a"));
  });

  test("reuses the focused position without adding or duplicating a column", () => {
    const before = focusWorkbenchSideChat(open("a", "b"), tab("a"));
    const replaced = openWorkbenchSideChatForOwner(before, main, tab("c"), { singleSlot: true });
    expect(ids(replaced)).toEqual(["c", "b"]);
    const refocused = openWorkbenchSideChatForOwner(replaced, main, tab("b"), { singleSlot: true, additionalPane: true });
    expect(ids(refocused)).toEqual(["c", "b"]);
    expect(refocused.secondary?.sessionId).toBe("b");
  });

  test("opening for a different parent does not hijack the current route", () => {
    const state = openWorkbenchSideChatForOwner(open("a"), tab("child"), tab("b"), { singleSlot: true });
    expect(state.primary).toEqual(main);
    expect(state.secondary).toEqual(tab("a"));
    expect(workbenchSideChatsOf(state, tab("child"))).toEqual([tab("b")]);
  });
});
