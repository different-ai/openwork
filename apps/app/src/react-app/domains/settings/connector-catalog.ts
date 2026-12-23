import { mcpRegistrationBlocked } from "@openwork/types/den/mcp-registration";
import type { DenExternalMcpPreset } from "../../../app/lib/den";
import { t } from "@/i18n";

type Preset = Pick<DenExternalMcpPreset, "authType" | "requiresOAuthClient" | "defaultOAuthClientId" | "registrationStatus">;

export function connectorNeedsOrganizationApp(preset: Preset, guided = false) {
  return preset.authType === "oauth" && !preset.defaultOAuthClientId && (
    preset.requiresOAuthClient === true || (guided && mcpRegistrationBlocked(preset.registrationStatus))
  );
}

export const suitePresets = [
  { presetId: "google-workspace", displayName: "Google Workspace", get description() { return t("settings.gmail_drive_calendar_sheets_and_chat"); } },
  { presetId: "microsoft-365", displayName: "Microsoft 365", get description() { return t("settings.outlook_calendar_onedrive_and_teams"); } },
];

export function discoveryPresets(presets: readonly DenExternalMcpPreset[], nativeUrls: ReadonlyMap<string, string>) {
  const suites = suitePresets.map((suite): DenExternalMcpPreset => ({
    ...suite, url: nativeUrls.get(suite.presetId) ?? "", authType: "oauth", requiresOAuthClient: true,
  }));
  return [...suites, ...presets.filter(preset => !suites.some(suite => suite.presetId === preset.presetId))];
}

export function matchesConnector(preset: DenExternalMcpPreset, needle: string) {
  const aliases = preset.presetId === "microsoft-365" ? "Office 365 Office365 Microsoft365 SharePoint" : "";
  return `${preset.displayName} ${preset.description} ${aliases}`.toLowerCase().includes(needle.trim().toLowerCase());
}

export type ConnectorAccess = { canSetUp: boolean; canAddPersonal: boolean };

export function needsAccessRequest(preset: DenExternalMcpPreset, access?: ConnectorAccess) {
  return Boolean(access && !access.canSetUp && (!access.canAddPersonal || connectorNeedsOrganizationApp(preset, true) || preset.authType === "apikey"));
}

export const connectorGroups = ["signin", "setup", "request", "key", "instant", "added"] as const;
export type ConnectorGroup = typeof connectorGroups[number];

export function groupConnectorPresets(
  presets: readonly DenExternalMcpPreset[],
  addedUrls: ReadonlySet<string>,
  signIns?: ReadonlyMap<string, { problem?: unknown; needsAdmin?: boolean }>,
  access?: ConnectorAccess,
) {
  const groups = new Map<ConnectorGroup, DenExternalMcpPreset[]>();
  for (const preset of presets) {
    const added = Boolean(preset.url) && addedUrls.has(preset.url);
    const signIn = added ? signIns?.get(preset.url) : undefined;
    const group: ConnectorGroup = added
      ? !signIn ? "added" : signIn.problem || signIn.needsAdmin ? "setup" : "signin"
      : connectorNeedsOrganizationApp(preset, true) ? "setup"
      : needsAccessRequest(preset, access) ? "request"
      : preset.authType === "apikey" ? "key"
      : preset.authType === "none" ? "instant" : "signin";
    const items = groups.get(group) ?? [];
    items.push(preset);
    groups.set(group, items);
  }
  return connectorGroups.flatMap(kind => {
    const items = groups.get(kind);
    return items ? [{kind, items}] : [];
  });
}
