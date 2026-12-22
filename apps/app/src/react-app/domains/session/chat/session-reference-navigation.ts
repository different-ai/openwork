import type { SessionReference } from "@/components/chat/session-reference";
import {
  isSameWorkbenchSession,
  type WorkbenchPane,
  type WorkbenchSessionTab,
  type WorkbenchSnapshot,
  workbenchSideChatsOf,
} from "./workbench-store";

export function openSessionReference(
  reference: SessionReference,
  workbench: Pick<WorkbenchSnapshot, "primary" | "secondary" | "focusedPane" | "sideChats">,
  actions: {
    openTab: (tab: WorkbenchSessionTab) => void;
    focusPane: (pane: WorkbenchPane) => void;
    focusSideChat: (session: WorkbenchSessionTab) => void;
    navigateSplit: (session: WorkbenchSessionTab) => void;
    onOpenSession: (workspaceId: string, sessionId: string) => void;
  },
): void {
  if (isSameWorkbenchSession(workbench.primary, reference)) {
    actions.focusPane("primary");
    return;
  }
  if (workbenchSideChatsOf(workbench, workbench.primary).some((chat) => isSameWorkbenchSession(chat, reference))) {
    actions.focusSideChat(reference);
    return;
  }
  actions.openTab(reference);
  if (workbench.primary && workbench.secondary && workbench.focusedPane === "secondary" && !reference.archived) {
    actions.navigateSplit(reference);
    return;
  }
  actions.focusPane("primary");
  actions.onOpenSession(reference.workspaceId, reference.sessionId);
}
