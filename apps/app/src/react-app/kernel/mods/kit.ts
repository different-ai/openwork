import { createExtensionKit, type ExtensionBinding } from "@openwork/types/extension-points";
import type { DesktopViewBinding } from "../desktop-views";
import type { DesktopSpeechService } from "../desktop-speech";
import type { DesktopSettingsRule } from "../desktop-settings";

export const { defineExtension, compose } = createExtensionKit<{
  "desktop.view": DesktopViewBinding;
  "desktop.settings": DesktopSettingsRule;
  "desktop.dictation": ExtensionBinding<DesktopSpeechService> & { selected?: true };
}>({
  "desktop.view": "view",
  "desktop.settings": "policy",
  "desktop.dictation": "service",
});
