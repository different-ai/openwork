import { t } from "@/i18n";

export function sideChatCreationDisabledReason(options: {
  parentSideChatsEnabled: boolean;
  engineRoutingReady: boolean;
  supportsOwnedSideChats: boolean;
}): string | undefined {
  if (!options.engineRoutingReady) return t("session_management.side_chat_checking_engine");
  if (options.parentSideChatsEnabled && !options.supportsOwnedSideChats) return t("session_management.side_chat_engine_unsupported");
  return undefined;
}
