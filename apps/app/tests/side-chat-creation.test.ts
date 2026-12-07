import { expect, test } from "bun:test";
import { sideChatCreationDisabledReason } from "../src/react-app/domains/session/chat/side-chat-creation";

const legacyWorkspace = { engineRoutingReady: true, supportsOwnedSideChats: false };

test("unowned side-chat drafts are available on a ready legacy engine", () => {
  expect(sideChatCreationDisabledReason({ ...legacyWorkspace, parentSideChatsEnabled: false })).toBeUndefined();
});

test("only parent-owned side-chat creation requires the v2 engine", () => {
  expect(sideChatCreationDisabledReason({ ...legacyWorkspace, parentSideChatsEnabled: true })).toContain("doesn’t support linked side chats");
  expect(sideChatCreationDisabledReason({ ...legacyWorkspace, parentSideChatsEnabled: true, supportsOwnedSideChats: true })).toBeUndefined();
});


test("the shared new-split and quote creation guard blocks a full-screen owned child", () => {
  const options = { engineRoutingReady: true, supportsOwnedSideChats: true, parentSideChatsEnabled: true };
  expect(sideChatCreationDisabledReason({ ...options, parentIsOwnedSideChat: true }))
    .toBe("Start a side chat from a top-level chat instead.");
  expect(sideChatCreationDisabledReason({ ...options, parentIsOwnedSideChat: false })).toBeUndefined();
  expect(sideChatCreationDisabledReason({ ...options, parentIsOwnedSideChat: true, parentSideChatsEnabled: false })).toBeUndefined();
});
