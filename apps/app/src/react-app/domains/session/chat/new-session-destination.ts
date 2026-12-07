import { workspaceSessionRoute } from "@/react-app/shell/workspace-routes";
import { NEW_TASK_DRAFT_SESSION_ID, sessionDraftScopeKey } from "../sync/draft-store";
import { useWorkbenchStore, workbenchSideChatsOf, type WorkbenchSessionTab } from "./workbench-store";
import type { ComposerSessionState } from "../surface/composer-state-store";
import { encodeComposerMentionValue } from "../surface/composer/mention-encoding";

export type NewSessionDestination = {
  workspaceId: string;
  groupId?: string;
  parent?: WorkbenchSessionTab;
};

export function newSessionDraftSlot(destination: NewSessionDestination): string {
  if (!destination.groupId && !destination.parent) return NEW_TASK_DRAFT_SESSION_ID;
  return `${NEW_TASK_DRAFT_SESSION_ID}${JSON.stringify([destination.groupId ?? null, destination.parent?.sessionId ?? null])}`;
}

export function newSessionDraftOwnerKey(scope: string | null | undefined, destination: NewSessionDestination) {
  return sessionDraftScopeKey(scope, destination.workspaceId, newSessionDraftSlot(destination));
}

export function draftHasWorkspaceFiles(state: Pick<ComposerSessionState, "attachments" | "draft" | "mentions">) {
  const hasFileMentions = Object.entries(state.mentions).some(([value, kind]) => kind === "file" && state.draft.includes(`@${encodeComposerMentionValue(value)}`));
  return state.attachments.length > 0 || hasFileMentions || /file:\/\//i.test(state.draft);
}

export function draftWorkspaceChangeBlocked(source: string, destination: string, state: ComposerSessionState) {
  if (source === destination) return false;
  return draftHasWorkspaceFiles(state);
}

export function openSideChatDraft(destination: NewSessionDestination & { parent: WorkbenchSessionTab }) {
  const workbench = useWorkbenchStore.getState();
  const unsentDraft = workbenchSideChatsOf(workbench, destination.parent).find((chat) => chat.draftDestination);
  const tab = unsentDraft ?? {
    workspaceId: destination.parent.workspaceId,
    workspaceTitle: destination.parent.workspaceTitle,
    sessionId: newSessionDraftSlot(destination),
    title: "Draft",
    draftDestination: destination,
  };
  workbench.openTab(tab);
  workbench.setSideChat(destination.parent, tab);
}

export function openNewSessionDraft(destination: NewSessionDestination, navigate: (path: string) => void) {
  if (destination.parent) {
    openSideChatDraft({ ...destination, parent: destination.parent });
    return;
  }
  const workbench = useWorkbenchStore.getState();
  workbench.focusPane("primary");
  const query = destination.groupId ? `?draftGroup=${encodeURIComponent(destination.groupId)}` : "";
  navigate(`${workspaceSessionRoute(destination.workspaceId)}${query}`);
}
