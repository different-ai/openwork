import { isSameWorkbenchSession, useWorkbenchStore } from "./workbench-store";

export function toggleWorkbenchArchive(options: {
  sideChatActions: boolean;
  main: { workspaceId: string; sessionId: string } | null;
  toggleMain?: () => void;
  archivedInWorkspace: (workspaceId: string, sessionId: string) => boolean | undefined;
  archiveSide: (sessionId: string, archived: boolean, workspaceId: string) => unknown;
}) {
  const workbench = useWorkbenchStore.getState();
  if (!options.sideChatActions || workbench.focusedPane !== "secondary") {
    options.toggleMain?.();
    return;
  }
  if (!isSameWorkbenchSession(workbench.primary, options.main)) return;
  const pane = workbench.secondary;
  if (!pane || pane.draftDestination) return;
  const archived = options.archivedInWorkspace(pane.workspaceId, pane.sessionId);
  if (archived !== undefined) options.archiveSide(pane.sessionId, !archived, pane.workspaceId);
}
