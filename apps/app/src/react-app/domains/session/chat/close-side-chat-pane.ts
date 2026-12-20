import { markFeatureUsed } from "@/app/lib/den";
import { clearSessionDraft, getSessionDraft } from "../sync/draft-store";
import { composerSessionHasContent, useComposerStateStore } from "../surface/composer-state-store";
import { usePendingComputerStore } from "../surface/composer/pending-computer-store";
import { newSessionDraftOwnerKey } from "./new-session-destination";
import { discardPendingSideChat, usePendingConversationStore } from "./pending-conversation-store";
import { useWorkbenchStore, type OpenSideChatOptions, type WorkbenchSessionTab } from "./workbench-store";

export function canCloseSideChatPane(pane: WorkbenchSessionTab, draftLifecycle: boolean) {
  if (!draftLifecycle || !pane.pendingConversationId) return true;
  const pending = usePendingConversationStore.getState().conversations[pane.pendingConversationId];
  return pending?.phase !== "creating" && pending?.phase !== "persisted";
}

export function hasSideChatDraftContent(pane: WorkbenchSessionTab, scope?: string | null) {
  if (!pane.draftDestination) return false;
  if (pane.pendingConversationId && usePendingConversationStore.getState().conversations[pane.pendingConversationId]) return true;
  const key = newSessionDraftOwnerKey(scope, pane.draftDestination);
  return Boolean((key && composerSessionHasContent(useComposerStateStore.getState().sessions[key]))
    || (key && usePendingComputerStore.getState().choices[key])
    || getSessionDraft(scope, pane.workspaceId, pane.sessionId)?.text.trim());
}

export function sidePaneOpenOptions(singleSlot: boolean, scope?: string | null, additionalPane = false): OpenSideChatOptions {
  if (singleSlot) markFeatureUsed("singleSlotSidePane");
  return { singleSlot, additionalPane, preservePane: pane => hasSideChatDraftContent(pane, scope) };
}

export function closeSideChatPane(pane: WorkbenchSessionTab, options: {
  parentSideChats: boolean;
  sideChatActions?: boolean;
  owned?: boolean;
  draftScope?: string | null;
}) {
  const draftLifecycle = options.parentSideChats || options.sideChatActions;
  if (!canCloseSideChatPane(pane, Boolean(draftLifecycle))) return false;
  const workbench = useWorkbenchStore.getState();
  if (draftLifecycle && pane.draftDestination) {
    if (pane.pendingConversationId) discardPendingSideChat(pane.pendingConversationId);
    const key = newSessionDraftOwnerKey(options.draftScope, pane.draftDestination);
    if (key) {
      const composer = useComposerStateStore.getState();
      for (const attachment of composer.sessions[key]?.attachments ?? []) if (attachment.previewUrl) URL.revokeObjectURL(attachment.previewUrl);
      composer.clearSession(key);
      usePendingComputerStore.getState().clear(key);
    }
    clearSessionDraft(options.draftScope, pane.workspaceId, pane.sessionId);
    workbench.closeTab(pane);
  } else {
    workbench.removeSideChat(pane);
  }
  if (options.sideChatActions && pane.draftDestination) markFeatureUsed("sideChatActions");
  if (options.parentSideChats && (options.owned || pane.draftDestination)) markFeatureUsed("parentSideChats");
  return true;
}
