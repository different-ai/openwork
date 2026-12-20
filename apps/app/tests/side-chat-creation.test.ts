import { expect, test } from "bun:test";
import { sideChatCreationDisabledReason, sideChatOwner } from "../src/react-app/domains/session/chat/side-chat-creation";
import { consumePendingChatSeed, setPendingChatSeed } from "../src/react-app/domains/session/chat/pending-chat-seed";

const legacyWorkspace = { engineRoutingReady: true, supportsOwnedSideChats: false };

test("unowned side-chat drafts are available on a ready legacy engine", () => {
  expect(sideChatCreationDisabledReason({ ...legacyWorkspace, parentSideChatsEnabled: false })).toBeUndefined();
});

test("only parent-owned side-chat creation requires the v2 engine", () => {
  expect(sideChatCreationDisabledReason({ ...legacyWorkspace, parentSideChatsEnabled: true })).toContain("doesn’t support linked side chats");
  expect(sideChatCreationDisabledReason({ ...legacyWorkspace, parentSideChatsEnabled: true, supportsOwnedSideChats: true })).toBeUndefined();
});


test("a promoted chat starts its own side chats instead of going back to its former owner", () => {
  const primary = { workspaceId: "ws", sessionId: "side", title: "Budget" };
  expect(sideChatOwner(primary, new Map([["side", "main"]])).sessionId).toBe("main");
  expect(sideChatOwner(primary, new Map())).toEqual(primary);
});

test("another open composer cannot consume a side chat's selected text", () => {
  setPendingChatSeed("Selected passage", undefined, "second");
  expect(consumePendingChatSeed("first")).toBeNull();
  expect(consumePendingChatSeed()).toBeNull();
  expect(consumePendingChatSeed("second")?.draft).toBe("Selected passage");
  expect(consumePendingChatSeed("second")).toBeNull();
});
