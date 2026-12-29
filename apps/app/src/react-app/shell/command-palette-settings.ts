import { t } from "@/i18n";
import { isDesktopRuntime } from "@/app/lib/runtime-env";
import type { PlatformCapabilities } from "@/app/lib/platform-capabilities";
import type { DesktopAppRestrictionChecker } from "@/app/cloud/desktop-app-restrictions";
import type { SettingsTab } from "@/app/types";
import {
  getSettingsNavGroups,
  getSettingsTabDescription,
  getSettingsTabLabel,
} from "@/react-app/domains/settings/shell/settings-page";

import { ADVANCED_SETTINGS_SECTIONS } from "@/react-app/domains/settings/advanced-sections";

import type { PaletteItem } from "./command-palette-search";

const SETTINGS_KEYWORDS: Partial<Record<SettingsTab, string[]>> = {
  ai: ["provider", "providers", "api key", "anthropic", "openai", "openrouter", "google", "gemini", "claude", "gpt", "connect model", "models"],
  preferences: ["default model", "reasoning", "thinking", "compaction", "effort"],
  permissions: ["authorized folders", "folder access", "file access", "allow", "permission denied", "sandbox", "approvals", "file sharing", "uploads", "always allow", "drive", "gmail", "outlook"],
  extensions: ["library", "skills", "plugins", "mcp", "connections", "tools", "apps"],
  environment: ["env", "environment variables", "secrets", "tokens", "api keys"],
  advanced: ["advanced settings", "runtime", "developer", "connection", "server", "port", "reset", "fix", "repair", "clean up", "troubleshoot", "recovery"],
  shortcuts: ["shortcut", "shortcuts", "keyboard", "keys", "hotkey", "keybinding", "switch model", "fast"],
  appearance: ["theme", "dark mode", "light mode", "color", "font", "look"],
  updates: ["version", "upgrade", "check for updates", "release"],
  debug: ["logs", "diagnostics", "developer mode"],
  usage: ["usage", "limit", "spend", "budget", "quota", "increase"],
  computer: ["computer use", "control apps", "mouse", "keyboard", "screen", "accessibility", "screen recording", "automate mac"],
  devices: ["devices", "remote", "cloud computers", "desktops", "other computers"],
  "cloud-account": ["sign in", "log in", "login", "account", "organization", "org", "den", "cloud", "openwork cloud"],
  general: ["settings", "preferences", "options", "configure"],
};

const LIBRARY_SECTIONS = [
  { slug: "skills", title: "Skills", get detail() { return t("shell.instructions_that_teach_agents_specialized"); }, keywords: ["skill", "instructions", "workflows"] },
  { slug: "mcps", get title() { return t("shell.mcp_servers"); }, get detail() { return t("shell.tools_and_services_connected_through_mcp"); }, keywords: ["mcp", "servers", "tools"] },
  { slug: "connections", get title() { return t("activity.filter_connections"); }, get detail() { return t("shell.connected_organization_apps_and_services"); }, keywords: ["apps", "services", "sign in"] },
  { slug: "plugins", get title() { return t("composer.plus_plugins"); }, get detail() { return t("shell.extensions_that_add_tools_and_behavior"); }, keywords: ["extensions", "tools", "hooks"] },
  { slug: "agents", get title() { return t("composer.agents_label"); }, get detail() { return t("shell.specialized_agents_available_in_conversations"); }, keywords: ["agent", "assistants", "modes"] },
  { slug: "commands", get title() { return t("composer.plus_commands"); }, get detail() { return t("shell.slash_commands_available_in_the_composer"); }, keywords: ["command", "slash", "prompts"] },
] satisfies Array<{ slug: string; title: string; detail: string; keywords: string[] }>;

export function buildCommandPaletteSettingsItems(input: {
  developerMode: boolean;
  capabilities: Pick<PlatformCapabilities, "autoUpdate">;
  checkRestriction?: DesktopAppRestrictionChecker;
  projects?: boolean;
  onOpenOrganization?: () => void;
  onOpenSettings: (route: string) => void;
  onOpenExtensions: (section?: string) => void;
}): PaletteItem[] {
  const checkRestriction = input.checkRestriction ?? (() => false);
  const nav = getSettingsNavGroups({ developerMode: input.developerMode, capabilities: input.capabilities, checkRestriction, projects: input.projects });
  const tabs: SettingsTab[] = [
    ...nav.hub,
    ...nav.workspace.filter((tab) => tab !== "project"),
    ...nav.global,
    ...nav.cloud,
  ];

  const tabItems = tabs.map((tab): PaletteItem => ({
    id: `settings:${tab}`,
    title: tab === "advanced" ? t("mcp.advanced_settings") : getSettingsTabLabel(tab),
    detail: getSettingsTabDescription(tab, input.projects),
    keywords: input.projects ? SETTINGS_KEYWORDS[tab]?.filter((keyword) => keyword !== "default model") : SETTINGS_KEYWORDS[tab],
    breadcrumb: t("settings.tab_general"),
    group: "settings",
    action: () => {
      if (tab === "extensions") {
        input.onOpenExtensions();
        return;
      }
      input.onOpenSettings(`/settings/${tab}`);
    },
  }));

  if (input.onOpenOrganization) tabItems.push({
    id: "organization-settings",
    title: t("status.organization_settings"),
    group: "settings",
    keywords: ["team", "members", "license", "billing", "organization"],
    action: input.onOpenOrganization,
  });

  const libraryItems = LIBRARY_SECTIONS.map((section): PaletteItem => ({
    id: `settings:extensions/${section.slug}`,
    title: section.title,
    detail: section.detail,
    keywords: section.keywords,
    breadcrumb: t("shell.settings_library"),
    group: "settings",
    action: () => input.onOpenExtensions(section.slug),
  }));

  const advancedItems: PaletteItem[] = tabs.includes("advanced")
    ? ADVANCED_SETTINGS_SECTIONS.filter((section) => section.id !== "experimental-engine" || isDesktopRuntime()).map((section) => ({
        id: `settings:advanced/${section.id}`,
        title: section.title,
        keywords: section.keywords,
        breadcrumb: t("shell.settings_advanced"),
        group: "settings",
        action: () => input.onOpenSettings(`/settings/advanced/${section.id}`),
      }))
    : [];

  return input.developerMode
    ? [...advancedItems, ...tabItems, ...libraryItems]
    : [...tabItems, ...advancedItems, ...libraryItems];
}
