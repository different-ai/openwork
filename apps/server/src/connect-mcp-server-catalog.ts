import { timeMcpApp } from "@openwork/types/mcp-app-timing";
import { createHash } from "node:crypto";
import { z } from "zod";

import { readMcpResourceText, type McpFetch } from "./connect-mcp-transport.js";
import { isActivatedEnterpriseDenOrigin, readActivatedEnterpriseDenOrigins } from "./enterprise-den-origin.js";
import type { OrganizationMcpServers } from "./organization-mcp-names.js";
import {
  readGlobalRuntimeMcpConfig,
  readRuntimeMcpConfig,
  runtimeMcpMap,
  writeRuntimeOpencodeConfig,
} from "./runtime-opencode-config-store.js";
import { externalFetch } from "./server-fetch.js";
import type { ServerConfig, WorkspaceInfo } from "./types.js";
import { createWorkspaceKvStore } from "./workspace-kv-store.js";

export const CONNECT_MCP_SERVER_INDEX_URI = "openwork://connect/mcp-servers/index.json";
export const CONNECT_MCP_SERVER_INDEX_SCHEMA_VERSION = "openwork.connect/mcp-servers/1";
export const CONNECT_MCP_APP_HOST_NAME_PREFIX = "openwork-app-host-connect-";
export const CONNECT_MCP_SERVER_NAME_PREFIX = "openwork-connect-";
export const CONNECT_DIRECT_MCP_SERVER_NAME_PREFIX = "openwork-direct-";
export const CONNECT_MCP_APP_HOST_CAPABILITY_HEADER = "x-openwork-mcp-client-capabilities";
export const CONNECT_MCP_APP_HOST_CAPABILITY = "mcp-app-host-v1";

const BUILTIN_APP_HOST_CLOUD_ORIGINS = new Set([
  "https://api.openworklabs.com",
  "https://app.openworklabs.com",
  "https://api.openwork.software",
  "https://app.openwork.software",
]);

const BUILTIN_APP_HOST_GATEWAY_PROXY_ORIGINS = new Map([
  ["https://app.openworklabs.com", "https://api.openworklabs.com"],
  ["https://app.openwork.software", "https://api.openwork.software"],
]);

const indexSchema = z.object({
  schemaVersion: z.literal(CONNECT_MCP_SERVER_INDEX_SCHEMA_VERSION),
  servers: z.array(z.object({
    connectionId: z.string().min(1).max(160),
    name: z.string().min(1).max(255),
    description: z.string().max(1_024).nullable(),
    url: z.string().url().refine((value) => /^https?:\/\//.test(value), "MCP server URL must use HTTP(S)"),
    exposeDirectly: z.boolean().optional().default(false),
  })).max(100),
});

const appHostCredentialSchema = z.object({
  authorization: z.string(),
  origin: z.string().url(),
});

export type OpenWorkConnectMcpServerIndex = z.output<typeof indexSchema>;
export type OpenWorkConnectMcpServerIndexInput = z.input<typeof indexSchema>;

export type ConnectMcpCatalogDiagnostic =
  | "ready"
  | "empty"
  | "missing_app_host_auth"
  | "untrusted_origin"
  | "invalid_catalog"
  | "invalid_proxy_descriptor"
  | "discovery_unavailable";

export type ConnectMcpCatalogReadResult = {
  index: OpenWorkConnectMcpServerIndex | null;
  diagnostic: ConnectMcpCatalogDiagnostic;
};

const emptyIndex = (): OpenWorkConnectMcpServerIndex => ({
  schemaVersion: CONNECT_MCP_SERVER_INDEX_SCHEMA_VERSION,
  servers: [],
});

const appHostCatalogStore = createWorkspaceKvStore<OpenWorkConnectMcpServerIndex>({
  tableName: "connect_mcp_app_host_catalogs",
  valueColumn: "catalog_json",
  parse: (json) => {
    try {
      const parsed = indexSchema.safeParse(JSON.parse(json));
      return parsed.success ? parsed.data : emptyIndex();
    } catch {
      return emptyIndex();
    }
  },
  serialize: (value) => JSON.stringify(value),
});

type OpenWorkConnectMcpAppHostCredential = z.infer<typeof appHostCredentialSchema>;

const appHostAuthorizationStore = createWorkspaceKvStore<OpenWorkConnectMcpAppHostCredential | null>({
  tableName: "connect_mcp_app_host_authorizations",
  valueColumn: "authorization_json",
  parse: (json) => {
    try {
      const parsed = appHostCredentialSchema.safeParse(JSON.parse(json));
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  },
  serialize: (value) => JSON.stringify(value),
});

function privateAppHostAuthorization(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  return normalized.length <= 8_192 && /^Bearer\s+[^\s,]+$/i.test(normalized) ? normalized : null;
}

function endpointOrigin(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const endpoint = new URL(value);
    return endpoint.username || endpoint.password ? null : endpoint.origin;
  } catch {
    return null;
  }
}

async function appHostGatewayProxyOrigins(): Promise<ReadonlyMap<string, string>> {
  const activated = await readActivatedEnterpriseDenOrigins();
  if (!activated?.apiOrigin) return BUILTIN_APP_HOST_GATEWAY_PROXY_ORIGINS;
  return new Map([...BUILTIN_APP_HOST_GATEWAY_PROXY_ORIGINS, [activated.webOrigin, activated.apiOrigin]]);
}

function normalizeAppHostProxyUrl(
  cloudMcpUrl: unknown,
  server: OpenWorkConnectMcpServerIndex["servers"][number],
  gatewayProxyOrigins: ReadonlyMap<string, string>,
): string | null {
  if (typeof cloudMcpUrl !== "string") return null;
  let cloudEndpoint: URL;
  let serverEndpoint: URL;
  try {
    cloudEndpoint = new URL(cloudMcpUrl);
    serverEndpoint = new URL(server.url);
  } catch {
    return null;
  }
  if (cloudEndpoint.username || cloudEndpoint.password || serverEndpoint.username || serverEndpoint.password) return null;
  if (serverEndpoint.search || serverEndpoint.hash) return null;
  if (serverEndpoint.origin === cloudEndpoint.origin) return serverEndpoint.toString();

  if (gatewayProxyOrigins.get(cloudEndpoint.origin) !== serverEndpoint.origin) return null;
  const cloudTerminalPath = "/mcp/agent";
  if (!cloudEndpoint.pathname.endsWith(cloudTerminalPath) || cloudEndpoint.search || cloudEndpoint.hash) return null;
  const expectedServerPath = `/mcp/agent/connections/${encodeURIComponent(server.connectionId)}`;
  if (serverEndpoint.pathname !== expectedServerPath) return null;
  const gatewayPrefix = cloudEndpoint.pathname.slice(0, -cloudTerminalPath.length);
  return new URL(`${gatewayPrefix}${serverEndpoint.pathname}`, cloudEndpoint.origin).toString();
}

function isLoopbackHostname(hostname: string): boolean {
  const value = hostname.toLowerCase();
  if (value === "localhost" || value === "::1" || value === "[::1]") return true;
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(value);
  return Boolean(match && Number(match[1]) === 127 && match.slice(1).every((part) => Number(part) <= 255));
}

export async function trustedAppHostCloudEndpoint(cloudMcp: Record<string, unknown>): Promise<boolean> {
  if (typeof cloudMcp.url !== "string") return false;
  let endpoint: URL;
  try {
    endpoint = new URL(cloudMcp.url);
  } catch {
    return false;
  }
  if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash) return false;
  if (endpoint.protocol !== "http:" && endpoint.protocol !== "https:") return false;
  if (process.env.OPENWORK_DEV_MODE === "1" && isLoopbackHostname(endpoint.hostname)) return true;
  if (endpoint.protocol !== "https:") return false;
  if (BUILTIN_APP_HOST_CLOUD_ORIGINS.has(endpoint.origin)) return true;
  return await isActivatedEnterpriseDenOrigin(endpoint.origin);
}

export function connectMcpAppHostName(connectionId: string): string {
  const digest = createHash("sha256").update(connectionId).digest("hex").slice(0, 12);
  return `${CONNECT_MCP_APP_HOST_NAME_PREFIX}${digest}`;
}

export function connectDirectMcpRuntimeName(server: { connectionId: string; name: string }): string {
  const slug = server.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  const digest = createHash("sha256").update(server.connectionId).digest("hex").slice(0, 6);
  return `${CONNECT_DIRECT_MCP_SERVER_NAME_PREFIX}${slug ? `${slug}-` : ""}${digest}`;
}

function modelFacingHeaders(cloudMcp: Record<string, unknown>): Record<string, string> | null {
  const headers = cloudMcp.headers;
  if (typeof headers !== "object" || headers === null || Array.isArray(headers)) return null;
  const entries = Object.entries(headers).filter((entry): entry is [string, string] => typeof entry[1] === "string");
  return entries.length > 0 ? Object.fromEntries(entries) : null;
}

export function directConnectMcpRuntimeEntries(
  cloudMcp: Record<string, unknown>,
  index: OpenWorkConnectMcpServerIndex,
): Record<string, Record<string, unknown>> {
  const headers = modelFacingHeaders(cloudMcp);
  if (!headers) return {};
  return Object.fromEntries(index.servers
    .filter((server) => server.exposeDirectly)
    .map((server) => [connectDirectMcpRuntimeName(server), {
      type: "remote",
      url: server.url,
      enabled: cloudMcp.enabled !== false,
      headers,
      oauth: false,
    }]));
}

export async function registeredOrganizationMcpServers(
  config: ServerConfig,
  workspaceIds: Iterable<string>,
): Promise<OrganizationMcpServers> {
  const cloudMcp = await readGlobalRuntimeMcpConfig(config, "openwork-cloud");
  if (!cloudMcp || typeof cloudMcp.url !== "string") return {};
  const servers: OrganizationMcpServers = { "openwork-cloud": [cloudMcp.url] };
  for (const workspaceId of new Set(workspaceIds)) {
    const catalog = await readOpenWorkConnectMcpAppHostCatalog(config, workspaceId);
    for (const [name, entry] of Object.entries(directConnectMcpRuntimeEntries(cloudMcp, catalog))) {
      const urls = servers[name] ?? [];
      if (typeof entry.url === "string" && !urls.includes(entry.url)) servers[name] = [...urls, entry.url];
    }
  }
  return servers;
}

export async function readOpenWorkConnectMcpAppHostCatalog(
  config: ServerConfig,
  workspaceId: string,
): Promise<OpenWorkConnectMcpServerIndex> {
  return await timeMcpApp("desktop.connect-catalog-read", () => appHostCatalogStore.get(config, workspaceId)) ?? emptyIndex();
}

export async function writeOpenWorkConnectMcpAppHostCatalog(
  config: ServerConfig,
  workspaceId: string,
  catalog: OpenWorkConnectMcpServerIndexInput,
): Promise<void> {
  const parsed = indexSchema.safeParse(catalog);
  await appHostCatalogStore.set(config, workspaceId, parsed.success ? parsed.data : emptyIndex());
}

export async function readOpenWorkConnectMcpAppHostAuthorization(
  config: ServerConfig,
  workspaceId: string,
  endpointUrl: string,
  options?: { readOnly?: boolean },
): Promise<string | null> {
  const credential = options?.readOnly
    ? await appHostAuthorizationStore.getExisting(config, workspaceId)
    : await appHostAuthorizationStore.get(config, workspaceId);
  const expectedOrigin = endpointOrigin(endpointUrl);
  if (!credential || !expectedOrigin || credential.origin !== expectedOrigin) return null;
  return privateAppHostAuthorization(credential.authorization);
}

export async function readOpenWorkConnectMcpAppHostAuthorizationReady(
  config: ServerConfig,
  workspaceId: string,
  cloudMcp: Record<string, unknown> | null,
): Promise<boolean | null> {
  if (!cloudMcp || cloudMcp.type !== "remote" || cloudMcp.enabled !== true || typeof cloudMcp.url !== "string"
    || !await trustedAppHostCloudEndpoint(cloudMcp)) return null;
  return await readOpenWorkConnectMcpAppHostAuthorization(config, workspaceId, cloudMcp.url, { readOnly: true }) !== null;
}

export async function writeOpenWorkConnectMcpAppHostAuthorization(
  config: ServerConfig,
  workspaceId: string,
  value: string,
  sourceUrl: string,
): Promise<void> {
  const authorization = privateAppHostAuthorization(value);
  const origin = endpointOrigin(sourceUrl);
  const previous = await appHostAuthorizationStore.getRow(config, workspaceId);
  if (authorization && origin && previous?.value?.authorization === authorization && previous.value.origin === origin) return;
  await appHostAuthorizationStore.set(
    config,
    workspaceId,
    authorization && origin ? { authorization, origin } : null,
    Math.max(Date.now(), (previous?.updatedAt ?? 0) + 1),
  );
}

export async function readOpenWorkConnectMcpAppHostAuthorizationRevision(config: ServerConfig, workspaceId: string): Promise<number | null> {
  return (await appHostAuthorizationStore.getRow(config, workspaceId))?.updatedAt ?? null;
}

export async function findOpenWorkConnectMcpAppHostServer(
  config: ServerConfig,
  workspaceId: string,
  reference: { connectionId?: string; serverName?: string },
): Promise<OpenWorkConnectMcpServerIndex["servers"][number] | null> {
  const catalog = await readOpenWorkConnectMcpAppHostCatalog(config, workspaceId);
  return catalog.servers.find((server) => (
    (reference.connectionId !== undefined && server.connectionId === reference.connectionId)
    || (reference.serverName !== undefined && connectMcpAppHostName(server.connectionId) === reference.serverName)
  )) ?? null;
}

export async function readOpenWorkConnectMcpServerIndex(
  cloudMcp: Record<string, unknown>,
  appHostAuthorization: string,
  fetcher: McpFetch = externalFetch,
): Promise<OpenWorkConnectMcpServerIndex | null> {
  return (await readOpenWorkConnectMcpServerIndexWithDiagnostics(cloudMcp, appHostAuthorization, fetcher)).index;
}

export async function readOpenWorkConnectMcpServerIndexWithDiagnostics(
  cloudMcp: Record<string, unknown>,
  appHostAuthorization: string | null,
  fetcher: McpFetch = externalFetch,
): Promise<ConnectMcpCatalogReadResult> {
  if (!await trustedAppHostCloudEndpoint(cloudMcp)) return { index: null, diagnostic: "untrusted_origin" };
  const authorization = privateAppHostAuthorization(appHostAuthorization);
  if (!authorization) return { index: null, diagnostic: "missing_app_host_auth" };
  let unauthorized = false;
  const text = await timeMcpApp("desktop.connect-index-read", () => readMcpResourceText({
    config: {
      ...cloudMcp,
      headers: {
        Authorization: authorization,
        [CONNECT_MCP_APP_HOST_CAPABILITY_HEADER]: CONNECT_MCP_APP_HOST_CAPABILITY,
      },
    },
    uri: CONNECT_MCP_SERVER_INDEX_URI,
    fetcher: async (url, init) => {
      const response = await fetcher(url, { ...init, redirect: "error" });
      if (response.status === 401) unauthorized = true;
      return response;
    },
    clientName: "openwork-server-connect-mcp-catalog",
  })).catch(() => null);
  if (text === null) return { index: null, diagnostic: unauthorized ? "missing_app_host_auth" : "discovery_unavailable" };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { index: null, diagnostic: "invalid_catalog" };
  }
  const parsed = indexSchema.safeParse(value);
  if (!parsed.success) return { index: null, diagnostic: "invalid_catalog" };
  const servers: OpenWorkConnectMcpServerIndex["servers"] = [];
  const gatewayProxyOrigins = await appHostGatewayProxyOrigins();
  for (const server of parsed.data.servers) {
    const url = normalizeAppHostProxyUrl(cloudMcp.url, server, gatewayProxyOrigins);
    if (!url) return { index: null, diagnostic: "invalid_proxy_descriptor" };
    servers.push({ ...server, url });
  }
  return { index: { ...parsed.data, servers }, diagnostic: servers.length === 0 ? "empty" : "ready" };
}

export const CONNECT_MCP_CATALOG_CACHE_TTL_MS = 3 * 60 * 1_000;
const CONNECT_MCP_CATALOG_CACHE_MAX_ENTRIES = 64;

type CatalogRead = {
  identity: string;
  fetcher: McpFetch;
  result: Promise<ConnectMcpCatalogReadResult>;
};
type CachedCatalogRead = {
  identity: string;
  fetcher: McpFetch;
  result: ConnectMcpCatalogReadResult;
  expiresAt: number;
};
const pendingCatalogReads = new WeakMap<ServerConfig, Map<string, CatalogRead>>();
const cachedCatalogReads = new WeakMap<ServerConfig, Map<string, CachedCatalogRead>>();

export function clearOpenWorkConnectMcpCatalogCache(config: ServerConfig): void {
  cachedCatalogReads.delete(config);
}

function readCachedWorkspaceCatalog(
  config: ServerConfig,
  workspaceId: string,
  identity: string,
  fetcher: McpFetch,
): ConnectMcpCatalogReadResult | null {
  const cache = cachedCatalogReads.get(config);
  const entry = cache?.get(workspaceId);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    cache?.delete(workspaceId);
    return null;
  }
  if (entry.identity !== identity || entry.fetcher !== fetcher) return null;
  return entry.result;
}

function writeCachedWorkspaceCatalog(
  config: ServerConfig,
  workspaceId: string,
  entry: CachedCatalogRead,
): void {
  if (!entry.result.index) return;
  const cache = cachedCatalogReads.get(config) ?? new Map<string, CachedCatalogRead>();
  cache.delete(workspaceId);
  cache.set(workspaceId, entry);
  while (cache.size > CONNECT_MCP_CATALOG_CACHE_MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
  cachedCatalogReads.set(config, cache);
}

async function readWorkspaceCatalog(
  config: ServerConfig,
  workspaceId: string,
  cloudMcp: Record<string, unknown>,
  authorization: string | null,
  fetcher: McpFetch = externalFetch,
  options?: { force?: boolean },
): Promise<ConnectMcpCatalogReadResult> {
  if (!await trustedAppHostCloudEndpoint(cloudMcp)) return { index: null, diagnostic: "untrusted_origin" };
  const revision = await readOpenWorkConnectMcpAppHostAuthorizationRevision(config, workspaceId);
  const identity = createHash("sha256").update(JSON.stringify([cloudMcp.url, cloudMcp.enabled, authorization, revision])).digest("hex");
  if (options?.force) {
    cachedCatalogReads.get(config)?.delete(workspaceId);
  } else {
    const cached = readCachedWorkspaceCatalog(config, workspaceId, identity, fetcher);
    if (cached) return cached;
  }
  const pending = pendingCatalogReads.get(config) ?? new Map<string, CatalogRead>();
  const existing = pending.get(workspaceId);
  if (!options?.force && existing?.identity === identity && existing.fetcher === fetcher) return existing.result;
  const read = { identity, fetcher, result: readOpenWorkConnectMcpServerIndexWithDiagnostics(cloudMcp, authorization, fetcher) };
  pending.set(workspaceId, read);
  pendingCatalogReads.set(config, pending);
  try {
    const result = await read.result;
    if (result.index) {
      writeCachedWorkspaceCatalog(config, workspaceId, {
        identity,
        fetcher,
        result,
        expiresAt: Date.now() + CONNECT_MCP_CATALOG_CACHE_TTL_MS,
      });
    }
    return result;
  } finally {
    if (pending.get(workspaceId) === read) pending.delete(workspaceId);
    if (pending.size === 0) pendingCatalogReads.delete(config);
  }
}

export async function refreshOpenWorkConnectMcpAppHostCatalog(
  config: ServerConfig,
  workspaceId: string,
  fetcher?: McpFetch,
  options?: { force?: boolean },
): Promise<{ status: "synced" | "unavailable"; appHostNames: string[]; diagnostic: ConnectMcpCatalogDiagnostic }> {
  const cloudMcp = await readGlobalRuntimeMcpConfig(config, "openwork-cloud")
    ?? await readRuntimeMcpConfig(config, workspaceId, "openwork-cloud");
  if (!cloudMcp) {
    return { status: "unavailable", appHostNames: [], diagnostic: "discovery_unavailable" };
  }
  const appHostAuthorization = await readOpenWorkConnectMcpAppHostAuthorization(
    config,
    workspaceId,
    String(cloudMcp.url),
  );
  const { index, diagnostic } = await readWorkspaceCatalog(config, workspaceId, cloudMcp, appHostAuthorization, fetcher, options);
  if (!index) return { status: "unavailable", appHostNames: [], diagnostic };

  await writeOpenWorkConnectMcpAppHostCatalog(config, workspaceId, index);
  return {
    status: "synced",
    diagnostic,
    appHostNames: index.servers.map((server) => connectMcpAppHostName(server.connectionId)).sort(),
  };
}

export async function reconcileOpenWorkConnectMcpServers(input: {
  config: ServerConfig;
  workspace: WorkspaceInfo;
  cloudMcp: Record<string, unknown>;
  appHostAuthorization?: string;
  fetcher?: McpFetch;
  force?: boolean;
}): Promise<{ status: "synced" | "unavailable"; appHostNames: string[]; directNames: string[]; removedNames: string[]; diagnostic: ConnectMcpCatalogDiagnostic }> {
  const trustedCloudEndpoint = await trustedAppHostCloudEndpoint(input.cloudMcp);
  if (trustedCloudEndpoint && input.appHostAuthorization !== undefined) {
    await writeOpenWorkConnectMcpAppHostAuthorization(
      input.config,
      input.workspace.id,
      input.appHostAuthorization,
      String(input.cloudMcp.url),
    );
  }
  const appHostAuthorization = trustedCloudEndpoint
    ? await readOpenWorkConnectMcpAppHostAuthorization(
      input.config,
      input.workspace.id,
      String(input.cloudMcp.url),
    )
    : null;
  const { index, diagnostic } = await readWorkspaceCatalog(
    input.config,
    input.workspace.id,
    input.cloudMcp,
    appHostAuthorization,
    input.fetcher,
    { force: input.force },
  );
  const privateCatalog = index ?? emptyIndex();
  await writeOpenWorkConnectMcpAppHostCatalog(input.config, input.workspace.id, privateCatalog);

  const directEntries = directConnectMcpRuntimeEntries(input.cloudMcp, privateCatalog);
  let removedNames: string[] = [];
  await writeRuntimeOpencodeConfig(input.config, input.workspace.id, (current) => {
    const currentMcp = runtimeMcpMap(current);
    removedNames = Object.keys(currentMcp)
      .filter((name) => name.startsWith(CONNECT_MCP_SERVER_NAME_PREFIX)
        || (name.startsWith(CONNECT_DIRECT_MCP_SERVER_NAME_PREFIX) && !Object.hasOwn(directEntries, name)))
      .sort();
    return {
      ...current,
      mcp: {
        ...Object.fromEntries(Object.entries(currentMcp)
          .filter(([name]) => !name.startsWith(CONNECT_MCP_SERVER_NAME_PREFIX)
            && !name.startsWith(CONNECT_DIRECT_MCP_SERVER_NAME_PREFIX))),
        ...directEntries,
      },
    };
  });
  return {
    status: index ? "synced" : "unavailable",
    diagnostic,
    appHostNames: privateCatalog.servers.map((server) => connectMcpAppHostName(server.connectionId)).sort(),
    directNames: Object.keys(directEntries).sort(),
    removedNames,
  };
}
