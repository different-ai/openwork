import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { newSessionDraftSlot, openNewSessionDraft } from "../src/react-app/domains/session/chat/new-session-destination";
import { useWorkbenchStore, workbenchSessionKey } from "../src/react-app/domains/session/chat/workbench-store";

const main = { workspaceId: "ws", sessionId: "main", title: "Main" };
const earlier = { workspaceId: "ws", sessionId: "earlier-side", title: "Earlier side chat" };

describe("Open side chat", () => {
  beforeEach(() => {
    useWorkbenchStore.setState({ tabs: [main, earlier], primary: main, secondary: earlier, sideChats: { [workbenchSessionKey(main)]: earlier }, focusedPane: "primary" });
  });
  afterEach(() => {
    useWorkbenchStore.setState({ tabs: [], primary: null, secondary: null, sideChats: {}, focusedPane: "primary" });
  });

  test("starts a new side chat even when one is already open beside the chat", () => {
    openNewSessionDraft({ workspaceId: "ws", parent: main }, () => undefined);
    const attached = useWorkbenchStore.getState().sideChats[workbenchSessionKey(main)];
    expect(attached?.sessionId).toBe(newSessionDraftSlot({ workspaceId: "ws", parent: main }));
    expect(attached?.draftDestination?.parent?.sessionId).toBe("main");
    // The earlier side chat is still a conversation of its own, listed under the main chat.
    expect(useWorkbenchStore.getState().tabs.some((tab) => tab.sessionId === earlier.sessionId)).toBe(true);
  });

  test("returns to an unsent side chat instead of opening another empty one", () => {
    openNewSessionDraft({ workspaceId: "ws", parent: main }, () => undefined);
    const first = useWorkbenchStore.getState().sideChats[workbenchSessionKey(main)];
    openNewSessionDraft({ workspaceId: "ws", parent: main }, () => undefined);
    expect(useWorkbenchStore.getState().sideChats[workbenchSessionKey(main)]).toBe(first);
  });
});
