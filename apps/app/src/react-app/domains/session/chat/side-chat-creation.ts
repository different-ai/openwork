import { t } from "@/i18n";
import type { WorkbenchSessionTab } from "./workbench-store";

export function sideChatOwner(primary: WorkbenchSessionTab, parents?: ReadonlyMap<string, string>): WorkbenchSessionTab {
  const ownerId = parents?.get(primary.sessionId);
  if (!ownerId) return primary;
  return { workspaceId: primary.workspaceId, workspaceTitle: primary.workspaceTitle, sessionId: ownerId };
}

export function sideChatCreationDisabledReason(options: {
  parentSideChatsEnabled: boolean;
  engineRoutingReady: boolean;
  supportsOwnedSideChats: boolean;
}): string | undefined {
  if (!options.engineRoutingReady) return t("session_management.side_chat_checking_engine");
  if (options.parentSideChatsEnabled && !options.supportsOwnedSideChats) return t("session_management.side_chat_engine_unsupported");
  return undefined;
}
