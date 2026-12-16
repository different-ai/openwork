import { newSessionDraftOwnerKey, newSessionDraftSlot, type NewSessionDestination } from "./new-session-destination";
import { usePendingComputerStore } from "../surface/composer/pending-computer-store";
import { persistableComposerDraftText, useComposerStateStore, type ComposerSessionState } from "../surface/composer-state-store";
import { clearSessionDraft, getSessionDraft, saveSessionDraft } from "../sync/draft-store";

export function moveNewSessionDraft(
  sessionDraftScope: string | null,
  source: NewSessionDestination,
  destination: NewSessionDestination,
  state: ComposerSessionState,
) {
  const sourceKey = newSessionDraftOwnerKey(sessionDraftScope, source);
  const targetKey = newSessionDraftOwnerKey(sessionDraftScope, destination);
  if (!destination.workspaceId || !targetKey) throw new Error("Workspace is unavailable. Try again.");
  const computers = usePendingComputerStore.getState();
  const computer = computers.choices[sourceKey];
  const existing = useComposerStateStore.getState().sessions[targetKey];
  const occupied = existing?.draft || existing?.attachments.length || getSessionDraft(sessionDraftScope, destination.workspaceId, newSessionDraftSlot(destination))?.text || computers.choices[targetKey];
  if (occupied && (state.draft || state.attachments.length || computer)) {
    throw new Error("Destination already has a draft. Open or discard it first.");
  }
  if (!occupied) {
    const saved = saveSessionDraft(sessionDraftScope, destination.workspaceId, newSessionDraftSlot(destination), { text: persistableComposerDraftText(state.draft), mode: "prompt" });
    if (saved.status === "conflict") throw new Error("Destination draft changed. Try again.");
    useComposerStateStore.setState((current) => ({ sessions: { ...current.sessions, [targetKey]: state } }));
  }
  clearSessionDraft(sessionDraftScope, source.workspaceId, newSessionDraftSlot(source));
  useComposerStateStore.getState().clearSession(sourceKey);
  if (computer) {
    computers.choose(targetKey, computer);
    computers.clear(sourceKey);
  }
}
