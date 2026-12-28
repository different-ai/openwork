import { createExtensionKit, type ExtensionBinding } from "@openwork/types/extension-points";
import type { DesktopViewBinding } from "../desktop-views";
import type { DesktopSpeechService } from "../desktop-speech";
import type { DesktopPermission } from "../desktop-permissions";

export const { defineExtension, compose } = createExtensionKit<{
  "desktop.view": DesktopViewBinding;
  "desktop.dictation": ExtensionBinding<DesktopSpeechService> & { selected?: true };
  "desktop.permission": DesktopPermission;
}>({
  "desktop.view": "view",
  "desktop.dictation": "service",
  "desktop.permission": "policy",
});
