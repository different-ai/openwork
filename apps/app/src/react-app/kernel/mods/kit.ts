import { createExtensionKit, type ExtensionBinding } from "@openwork/types/extension-points";
import type { DesktopViewBinding } from "../desktop-views";
import type { DesktopSpeechService } from "../desktop-speech";
import type { DesktopCommand } from "../desktop-commands";
import type { DesktopPermission } from "../desktop-permissions";

export const { defineExtension, compose } = createExtensionKit<{
  "desktop.view": DesktopViewBinding;
  "desktop.command": DesktopCommand;
  "desktop.dictation": ExtensionBinding<DesktopSpeechService> & { selected?: true };
  "desktop.permission": DesktopPermission;
}>({
  "desktop.view": "view",
  "desktop.command": "action",
  "desktop.dictation": "service",
  "desktop.permission": "policy",
});
