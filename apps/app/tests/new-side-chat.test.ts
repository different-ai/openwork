import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { newSessionDraftSlot, openNewSessionDraft } from "../src/react-app/domains/session/chat/new-session-destination";
import { useWorkbenchStore, workbenchSessionKey } from "../src/react-app/domains/session/chat/workbench-store";

const main = { workspaceId: "ws", sessionId: "main", title: "Main" };
const earlier = { workspaceId: "ws", sessionId: "earlier-side", title: "Earlier side chat" };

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
});
