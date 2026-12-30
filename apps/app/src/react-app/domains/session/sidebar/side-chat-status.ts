import type { WorkbenchSessionTab } from "../chat/workbench-store";
import { workbenchSessionKey } from "../chat/workbench-store";
import { isActiveWorkSessionStatus, isNeedsAttentionSessionStatus, isSessionArchived, type SessionListItem } from "./utils";

type SessionGroupLike = { workspace: { id: string }; sessions: readonly SessionListItem[] };

export function withSideChatActivity(
  statusById: Readonly<Record<string, string>>,
  sideChats: Readonly<Record<string, readonly WorkbenchSessionTab[]>>,
  groups: readonly SessionGroupLike[],
): Readonly<Record<string, string>> {
  if (!Object.values(sideChats).some((chats) => chats.some((chat) => isActiveWorkSessionStatus(statusById[chat.sessionId])))) return statusById;
  const activeIds = new Set(groups.flatMap((group) => group.sessions
    .filter((session) => !isSessionArchived(session))
    .map((session) => workbenchSessionKey({ workspaceId: group.workspace.id, sessionId: session.id }))));
  let next: Record<string, string> | null = null;
  for (const group of groups) {
    for (const session of group.sessions) {
      if (isSessionArchived(session)) continue;
      const chats = sideChats[workbenchSessionKey({ workspaceId: group.workspace.id, sessionId: session.id })] ?? [];
      const own = statusById[session.id];
      if (own === "error" || isNeedsAttentionSessionStatus(own) || isActiveWorkSessionStatus(own)) continue;
      if (!chats.some((chat) => activeIds.has(workbenchSessionKey(chat)) && isActiveWorkSessionStatus(statusById[chat.sessionId]))) continue;
      next ??= { ...statusById };
      next[session.id] = "thinking";
    }
  }
  return next ?? statusById;
}

export function shouldHideAttachedSideChat(attached: boolean, selected: boolean, status: string | undefined) {
  return attached && !selected && !isNeedsAttentionSessionStatus(status);
}
