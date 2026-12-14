import { t } from "@/i18n";

export function sideChatCreationDisabledReason(options: {
  parentSideChatsEnabled: boolean;
  engineRoutingReady: boolean;
  parentIsOwnedSideChat?: boolean;
  supportsOwnedSideChats: boolean;
}): string | undefined {
  if (options.parentSideChatsEnabled && options.parentIsOwnedSideChat) return t("session_management.side_chat_needs_top_level_parent");
  if (!options.engineRoutingReady) return t("session_management.side_chat_checking_engine");
  if (options.parentSideChatsEnabled && !options.supportsOwnedSideChats) return t("session_management.side_chat_engine_unsupported");
  return undefined;
}
