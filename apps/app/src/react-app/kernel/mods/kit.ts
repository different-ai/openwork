import { createExtensionKit, type ExtensionBinding } from "@openwork/types/extension-points";
import type { DesktopViewBinding } from "../desktop-views";
import type { DesktopSpeechService } from "../desktop-speech";
import type { DesktopCommand, GlobalShortcut } from "../desktop-commands";
import type { DesktopPermission } from "../desktop-permissions";
import type { DesktopSettingsRule } from "../desktop-settings";

export const { defineExtension, compose } = createExtensionKit<{
  "desktop.view": DesktopViewBinding;
  "desktop.command": DesktopCommand;
  "desktop.globalShortcut": GlobalShortcut;
  "desktop.settings": DesktopSettingsRule;
  "desktop.dictation": ExtensionBinding<DesktopSpeechService> & { selected?: true };
  "desktop.permission": DesktopPermission;
}>({
  "desktop.view": "view",
  "desktop.command": "action",
  "desktop.globalShortcut": "action",
  "desktop.settings": "policy",
  "desktop.dictation": "service",
  "desktop.permission": "policy",
});
