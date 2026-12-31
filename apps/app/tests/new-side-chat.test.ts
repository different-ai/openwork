import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { newSessionDraftSlot, openNewSessionDraft, openSideChatDraft } from "../src/react-app/domains/session/chat/new-session-destination";
import { useWorkbenchStore, workbenchSessionKey } from "../src/react-app/domains/session/chat/workbench-store";

const main = { workspaceId: "ws", sessionId: "main", title: "Main" };
const earlier = { workspaceId: "ws", sessionId: "earlier-side", title: "Earlier side chat" };

test("section drafts retain the selected project and do not reuse ordinary drafts", () => {
  const project = { workspaceId: "home", groupId: "project" };
  const target = { ...project, sectionId: "travel" };
  expect(newSessionDraftSlot(target)).not.toBe(newSessionDraftSlot(project));
  let route = "";
  openNewSessionDraft(target, path => { route = path; });
  const query = new URL(route, "https://example.org").searchParams;
  expect(query.get("draftGroup")).toBe("project");
  expect(query.get("draftSection")).toBe("travel");
});

describe("Open side chat", () => {
  beforeEach(() => {
    useWorkbenchStore.setState({ tabs: [main, earlier], primary: main, secondary: earlier, sideChats: { [workbenchSessionKey(main)]: [earlier] }, focusedPane: "primary" });
  });
  afterEach(() => {
    useWorkbenchStore.setState({ tabs: [], primary: null, secondary: null, sideChats: {}, focusedPane: "primary" });
  });

  test("opens a new side chat next to the ones already open", () => {
    openNewSessionDraft({ workspaceId: "ws", parent: main }, () => undefined);
    const state = useWorkbenchStore.getState();
    const draftSlot = newSessionDraftSlot({ workspaceId: "ws", parent: main });
    expect(state.sideChats[workbenchSessionKey(main)]?.map((chat) => chat.sessionId)).toEqual(["earlier-side", draftSlot]);
    expect(state.secondary?.sessionId).toBe(draftSlot);
    expect(state.focusedPane).toBe("secondary");
  });

  test("returns to an unsent side chat instead of opening another empty one", () => {
    openNewSessionDraft({ workspaceId: "ws", parent: main }, () => undefined);
    const first = useWorkbenchStore.getState().sideChats[workbenchSessionKey(main)];
    openNewSessionDraft({ workspaceId: "ws", parent: main }, () => undefined);
    expect(useWorkbenchStore.getState().sideChats[workbenchSessionKey(main)]).toEqual(first);
  });

  test("explicit new side chats each get a pane even before typing", () => {
    for (let i = 0; i < 12; i++) {
      openSideChatDraft({ workspaceId: "ws", parent: main }, { reuseDraft: () => false });
    }
    const state = useWorkbenchStore.getState();
    const panes = state.sideChats[workbenchSessionKey(main)]!;
    expect(panes[0]).toEqual(earlier);
    const drafts = panes.slice(1);
    expect(drafts).toHaveLength(12);
    expect(new Set(drafts.map(tab => newSessionDraftSlot(tab.draftDestination!))).size).toBe(12);
    expect(drafts.every(tab => tab.draftDestination?.parent?.sessionId === main.sessionId)).toBe(true);
    expect(state.secondary).toEqual(drafts.at(-1));
  });
});
