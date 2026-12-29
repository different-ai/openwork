import { BlockList, isIP } from "node:net";
import { hostname, networkInterfaces } from "node:os";
import { resolve } from "node:path";
import { z } from "zod";
import { agentPermissionEngineMcpDenial, agentPermissionRulesOf } from "./agent-permission-engine.js";
import { registeredOrganizationMcpServers } from "./connect-mcp-server-catalog.js";
import { managedDesktopPolicy } from "./managed-desktop-policy.js";
import { mcpNamespace } from "./opencode-v2-mcp-readiness.js";
import { isOrganizationMcpName, mcpServerUrl, type OrganizationMcpServers } from "./organization-mcp-names.js";
import { readEffectiveRuntimeOpencodeConfig, runtimeMcpMap } from "./runtime-opencode-config-store.js";
import { readAppliedSandboxSettings } from "./sandbox-settings-store.js";
import type { ServerConfig } from "./types.js";
import { createWorkspaceKvStore, isRecord } from "./workspace-kv-store.js";

const connectorSchema = z.object({ name: z.string().min(1).max(200), url: z.string().min(1).max(4_096) }).strict();
export type SandboxConnector = z.infer<typeof connectorSchema>;
export const sandboxConnectorUpdateSchema = connectorSchema.extend({ allowed: z.boolean() });

const ENGINE_GLOBAL = "__openwork_engine_global__";
const store = createWorkspaceKvStore<SandboxConnector[]>({
  tableName: "runtime_sandbox_connectors", valueColumn: "connectors_json",
  parse: (json) => {
    try {
      const parsed = z.array(connectorSchema).safeParse(JSON.parse(json));
      return parsed.success ? parsed.data : [];
    } catch { return []; }
  },
  serialize: (value) => JSON.stringify(z.array(connectorSchema).parse(value)),
});

const LOOPBACK = new BlockList();
LOOPBACK.addSubnet("127.0.0.0", 8, "ipv4");
LOOPBACK.addSubnet("0.0.0.0", 8, "ipv4");
LOOPBACK.addAddress("::1", "ipv6");
LOOPBACK.addAddress("::", "ipv6");

export function runsOnThisComputer(url: URL): boolean {
  const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  const family = isIP(host);
  if (family === 0) {
    const own = hostname().toLowerCase();
    return host === "localhost" || host.endsWith(".localhost") || host === own || host === `${own.replace(/\.local$/, "")}.local`;
  }
  if (LOOPBACK.check(host, family === 6 ? "ipv6" : "ipv4")) return true;
  const own = new BlockList();
  for (const { address, family: kind } of Object.values(networkInterfaces()).flatMap((entries) => entries ?? [])) {
    own.addAddress(address.replace(/%.*$/, ""), kind === "IPv6" ? "ipv6" : "ipv4");
  }
  return own.check(host, family === 6 ? "ipv6" : "ipv4");
}

export function sandboxConnectorUrl(name: string, server: unknown, organizationMcp: OrganizationMcpServers): string | null {
  if (!isRecord(server) || server.type !== "remote" || server.enabled === false || server.disabled === true) return null;
  const url = mcpServerUrl(server);
  if (url === null || !URL.canParse(url)) return null;
  if (Object.hasOwn(organizationMcp, name) && organizationMcp[name]?.includes(url)) return url;
  if (isOrganizationMcpName(name) || /^open(?:work|code)/i.test(mcpNamespace(name))) return null;
  const parsed = new URL(url);
  return ["http:", "https:"].includes(parsed.protocol) && !runsOnThisComputer(parsed) ? url : null;
}

async function availableConnectors(config: ServerConfig, workspaceId: string): Promise<SandboxConnector[]> {
  const effective = await readEffectiveRuntimeOpencodeConfig(config, workspaceId);
  const rules = agentPermissionRulesOf(effective.managedPolicy);
  const organizationMcp = await registeredOrganizationMcpServers(config, [workspaceId]);
  return Object.entries(runtimeMcpMap(effective)).flatMap(([name, server]) => {
    const url = sandboxConnectorUrl(name, server, organizationMcp);
    return url === null || agentPermissionEngineMcpDenial(rules, name, server, organizationMcp) !== null ? [] : [{ name, url }];
  });
}

function sameConnector(left: SandboxConnector, right: SandboxConnector): boolean {
  return left.name === right.name && left.url === right.url;
}

export async function listSandboxConnectors(config: ServerConfig, workspaceId: string) {
  const access = await managedDesktopPolicy(config).sandboxConnectorAccess();
  if (access !== "allowed") return { access, connectors: [] };
  const [available, approved] = await Promise.all([availableConnectors(config, workspaceId), store.get(config, ENGINE_GLOBAL)]);
  return {
    access,
    connectors: available.map((connector) => ({ ...connector, allowed: approved?.some((entry) => sameConnector(entry, connector)) === true })),
  };
}

const writes = new WeakMap<ServerConfig, Promise<unknown>>();
export async function setSandboxConnector(config: ServerConfig, workspaceId: string, update: z.infer<typeof sandboxConnectorUpdateSchema>): Promise<boolean> {
  const { allowed, ...connector } = update;
  if (allowed && !(await availableConnectors(config, workspaceId)).some((entry) => sameConnector(entry, connector))) return false;
  const pending = (writes.get(config) ?? Promise.resolve()).catch(() => undefined).then(async () => {
    const others = (await store.get(config, ENGINE_GLOBAL) ?? []).filter((entry) => !sameConnector(entry, connector));
    await store.set(config, ENGINE_GLOBAL, allowed ? [...others, connector] : others);
  });
  writes.set(config, pending);
  await pending;
  return true;
}

export async function activeSandboxConnectors(config: ServerConfig, workspaceId: string): Promise<SandboxConnector[]> {
  if (!(await store.get(config, ENGINE_GLOBAL))?.length) return [];
  return (await listSandboxConnectors(config, workspaceId)).connectors.flatMap(({ allowed, name, url }) => allowed ? [{ name, url }] : []);
}

export function isSandboxConnector(connectors: readonly SandboxConnector[], name: string, server: unknown): boolean {
  const url = mcpServerUrl(server);
  return url !== null && connectors.some((connector) => sameConnector(connector, { name, url }));
}

export type SandboxKeptAccess = { connectors: SandboxConnector[]; skills: boolean };
export async function sandboxKeptAccess(config: ServerConfig, directory: string): Promise<SandboxKeptAccess> {
  const none = { connectors: [], skills: false };
  const policy = managedDesktopPolicy(config);
  const workspace = config.workspaces.find((entry) => resolve(entry.path) === resolve(directory));
  if (!workspace || policy.projectIsolationTransition() || !(await readAppliedSandboxSettings(config)).forceSandbox) return none;
  if (await policy.sandboxConnectorAccess() !== "allowed") return none;
  return { connectors: await activeSandboxConnectors(config, workspace.id), skills: true };
}
