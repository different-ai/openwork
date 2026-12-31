import { mcpRegistrationBlocked } from "@openwork/types/den/mcp-registration";
import { MCP_QUICK_CONNECT, type McpDirectoryInfo } from "@/app/constants";
import { readDenBootstrapConfig, type DenExternalMcpConnection, type DenExternalMcpPreset } from "@/app/lib/den";
import { readDesktopDistributionInfo } from "@/app/lib/desktop";
import { isDesktopRuntime } from "@/app/utils";

type Preset = Pick<DenExternalMcpPreset, "authType" | "requiresOAuthClient" | "defaultOAuthClientId" | "registrationStatus">;

export function connectorNeedsOrganizationApp(preset: Preset, guided = false) {
  return preset.authType === "oauth" && !preset.defaultOAuthClientId && (
    preset.requiresOAuthClient === true || (guided && mcpRegistrationBlocked(preset.registrationStatus))
  );
}

export const CUSTOM_CONNECTOR = "custom";

export function connectorSetupMode(input: { desktop: boolean; signedOut: boolean; managed: boolean }): "choose" | "account" {
  return input.desktop && input.signedOut && !input.managed ? "choose" : "account";
}

export function isManagedDesktop(): boolean {
  const bootstrap = readDenBootstrapConfig();
  return readDesktopDistributionInfo().flavor === "enterprise"
    || bootstrap.requireSignin || Boolean(bootstrap.requireActivation) || Boolean(bootstrap.enterpriseActivation);
}

export function readConnectorSetupMode(signedOut: boolean) {
  return connectorSetupMode({ desktop: isDesktopRuntime(), signedOut, managed: isManagedDesktop() });
}

export function connectorUrlKey(value: string | undefined): string | null {
  if (!value || !URL.canParse(value)) return null;
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return null;
  return `${url.host}${url.pathname.replace(/\/+$/, "")}`.toLowerCase();
}

export function connectorReturnPath(extensionsPath: string, connector?: string) {
  const query = new URLSearchParams({ add: "connection", ...(connector ? { connector } : {}) });
  return `${extensionsPath}?${query}`;
}

export function localConnectorDirectory(configured: readonly string[]): McpDirectoryInfo[] {
  return MCP_QUICK_CONNECT.filter((entry) => entry.kind === "mcp" && entry.managedBy === undefined && !configured.includes(entry.serverName ?? entry.name));
}

export function presetForConnector(connector: string, presets: readonly DenExternalMcpPreset[]) {
  const key = connectorUrlKey(MCP_QUICK_CONNECT.find((entry) => entry.serverName === connector)?.url);
  return key ? presets.find((preset) => connectorUrlKey(preset.url) === key) : undefined;
}

export type LocalConnectorReview = {
  name: string;
  label: string;
  iconSrc?: string;
  preset?: DenExternalMcpPreset;
};

export function reviewLocalConnectors(input: {
  servers: readonly { name: string; config: { type?: unknown; url?: unknown } }[];
  presets: readonly DenExternalMcpPreset[];
  connections: readonly Pick<DenExternalMcpConnection, "url">[];
}): LocalConnectorReview[] {
  const inAccount = new Set(input.connections.flatMap((connection) => connectorUrlKey(connection.url) ?? []));
  const seen = new Set<string>();
  return input.servers.flatMap((server): LocalConnectorReview[] => {
    if (server.name.startsWith("openwork-")) return [];
    const key = server.config.type === "local" || typeof server.config.url !== "string" ? null : connectorUrlKey(server.config.url);
    if (key && (inAccount.has(key) || seen.has(key))) return [];
    if (key) seen.add(key);
    const preset = key ? input.presets.find((item) => connectorUrlKey(item.url) === key) : undefined;
    const portable = preset && preset.authType !== "apikey" && !connectorNeedsOrganizationApp(preset, true);
    const iconSrc = key ? MCP_QUICK_CONNECT.find((entry) => connectorUrlKey(entry.url) === key)?.iconSrc : undefined;
    return [{ name: server.name, label: preset?.displayName ?? server.name, ...(iconSrc ? { iconSrc } : {}), ...(portable ? { preset } : {}) }];
  });
}
