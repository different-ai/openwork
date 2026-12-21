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


describe("opening saved side chats", () => {
  test("appends beside the focused pane and refocuses without duplicating or reordering", () => {
    const before = focusWorkbenchSideChat(open("a", "b"), tab("a"));
    const appended = openWorkbenchSideChatForOwner(before, main, tab("c"));
    expect(ids(appended)).toEqual(["a", "b", "c"]);
    expect(appended.secondary?.sessionId).toBe("c");
    const refocused = openWorkbenchSideChatForOwner(appended, main, tab("b"));
    expect(ids(refocused)).toEqual(["a", "b", "c"]);
    expect(refocused.secondary?.sessionId).toBe("b");
  });

  test("opening for a different parent does not hijack the current route", () => {
    const state = openWorkbenchSideChatForOwner(open("a"), tab("child"), tab("b"));
    expect(state.primary).toEqual(main);
    expect(state.secondary).toEqual(tab("a"));
    expect(workbenchSideChatsOf(state, tab("child"))).toEqual([tab("b")]);
  });
});
