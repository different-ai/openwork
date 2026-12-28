import { createExtensionPolicy, type ExtensionPolicy } from "@openwork/types/extension-points";
import { createContext, useContext } from "react";
import { SETTINGS_TAB_VALUES, type SettingsTab } from "@/app/types";

export type DesktopSettingsRule = ExtensionPolicy<{ tab: SettingsTab }>;
export type SettingsAccess = (tab: SettingsTab) => boolean;

const unrestricted: SettingsAccess = () => true;
export const DesktopSettings = createContext<SettingsAccess>(unrestricted);
export const useSettingsAccess = () => useContext(DesktopSettings);

export function canonicalSettingsTab(tab: SettingsTab): SettingsTab {
  switch (tab) {
    case "connect":
    case "cloud-marketplaces":
    case "skills": return "extensions";
    case "recovery": return "advanced";
    default: return tab;
  }
}

export async function resolveDesktopSettings(rules: readonly DesktopSettingsRule[]): Promise<SettingsAccess> {
  if (!rules.length) return unrestricted;
  const policy = createExtensionPolicy<{ tab: SettingsTab }>(
    { id: "desktop.settings", version: 1, kind: "policy" }, rules,
  );
  const allowed = new Set<SettingsTab>(["cloud-account"]);
  const tabs = new Set(SETTINGS_TAB_VALUES.map(canonicalSettingsTab));
  tabs.delete("cloud-account");
  await Promise.all([...tabs].map(async tab => {
    if (await policy.decide({ tab }) === "pass") allowed.add(tab);
  }));
  return tab => allowed.has(canonicalSettingsTab(tab));
}
