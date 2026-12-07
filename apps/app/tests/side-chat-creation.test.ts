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
