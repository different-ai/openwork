import { t } from "@/i18n";
export const ADVANCED_SETTINGS_SECTIONS = [
  { id: "organization-server", get title() { return t("settings.organization_server_title"); }, keywords: ["den", "control plane", "server url", "reset server"] },
  { id: "runtime", get title() { return t("settings.runtime_title"); }, keywords: ["opencode engine", "openwork server", "connection status"] },
  { id: "agent-access", get title() { return t("settings.diagnostics"); }, keywords: ["agent access", "cloud mcp", "health", "tools", "connections", "copy report", "support", "version"] },
  { id: "config-sources", get title() { return t("settings.opencode_config_sources"); }, keywords: ["runtime db", "injected config", "project config", "global config"] },
  { id: "experimental-engine", get title() { return t("settings.experimental_engine"); }, keywords: ["engine v2", "chat engine", "preview"] },
  { id: "workspace-run-mode", get title() { return t("settings.workspace_run_mode"); }, keywords: ["approvals", "permissions", "keep going", "feature flag"] },
  { id: "developer", get title() { return t("settings.developer"); }, keywords: ["developer mode", "debug", "deep link"] },
];
