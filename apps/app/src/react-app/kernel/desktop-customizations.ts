import type { DesktopViewBinding } from "./desktop-views";
import installed from "./mods/installed";

export const desktopViews: readonly DesktopViewBinding[] = installed.get("desktop.view");
export const desktopSettingsRules = installed.get("desktop.settings");
export const desktopSpeech = installed.get("desktop.dictation");
export const desktopPermissionRules = installed.get("desktop.permission");
const selected = desktopSpeech.filter(binding => binding.selected);
if (selected.length > 1) throw new Error("Select only one dictation service");
export const selectedSpeech = selected[0]?.key;
