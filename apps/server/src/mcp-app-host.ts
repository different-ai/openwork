import { PerformanceObserver } from "node:perf_hooks";
import { MCP_APP_LAUNCH_TOOL_NAME, MCP_APP_PARALLEL_RESOLVE_CAPABILITY } from "@openwork/types/mcp-app";
import { timeMcpApp } from "@openwork/types/mcp-app-timing";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { dedicatedViewResponse } from "./mcp-app-sandbox.js";
import { createHash, randomUUID } from "node:crypto";
import { SSEClientTransport, SseError } from "@modelcontextprotocol/sdk/client/sse.js";
import { StreamableHTTPClientTransport, StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js";
import { CallToolResultSchema, ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { connectionActionAppResourceUri, connectionActionIntentSchema, type ConnectionActionIntent } from "@openwork/types/connection-action-app";
import { trustedAppHostCloudEndpoint } from "./connect-mcp-server-catalog.js";
import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import {
  CONNECT_MCP_APP_HOST_CAPABILITY,
  CONNECT_MCP_APP_HOST_CAPABILITY_HEADER,
  CONNECT_MCP_APP_HOST_NAME_PREFIX,
  connectMcpAppHostName,
  findOpenWorkConnectMcpAppHostServer,
  readOpenWorkConnectMcpAppHostAuthorization,
  readOpenWorkConnectMcpAppHostAuthorizationRevision,
  readOpenWorkConnectMcpAppHostCatalog,
  refreshOpenWorkConnectMcpAppHostCatalog,
  type ConnectMcpCatalogDiagnostic,
} from "./connect-mcp-server-catalog.js";
import type { ServerConfig } from "./types.js";
import { join } from "node:path";
import { runtimeStorageDir } from "./runtime-db.js";
import { createMcpAppResourceCache } from "./mcp-app-resource-cache.js";
import { MCP_APP_RESOURCE_MAX_BYTES } from "./mcp-app-limits.js";
import { isAllowedMcpAppCspOrigin, isLoopbackHostname } from "./mcp-app-sandbox.js";
import {
  assertLocalManagedMcpUrl,
  createLocalManagedMcpGuardedFetch,
  createDesktopLoopbackMcpFetch,
  isLoopbackHostname,
  LocalManagedMcpPrivateUrlError,
} from "./local-managed-mcp-url-guard.js";
import { diagnoseMcpToolDenies, listMcpFromRuntimeSnapshot } from "./mcp.js";
import { isOrganizationMcpName } from "./organization-mcp-names.js";
import { readEffectiveRuntimeOpencodeConfig, readRuntimeOpencodeConfig, runtimeMcpMap, readRuntimeMcpConfigRevisions } from "./runtime-opencode-config-store.js";
import { localManagedMcpAppIdentity } from "./local-managed-mcp.js";
import { isActivatedEnterpriseDenOrigin } from "./enterprise-den-origin.js";
import { externalFetch } from "./server-fetch.js";

type AppEndpoint = { config: Record<string, unknown>; desktopLoopback?: boolean };

async function listMcp(serverConfig: ServerConfig, workspaceId: string, workspaceRoot: string) {
  const items = await listMcpFromRuntimeSnapshot(workspaceRoot, await readEffectiveRuntimeOpencodeConfig(serverConfig, workspaceId));
  if (!serverConfig.desktopWorkspaceMcpApps) return items;
  const workspace = runtimeMcpMap(await readRuntimeOpencodeConfig(serverConfig, workspaceId));
  return items.map(item => {
    const url = remoteUrl(item.config);
    const desktopLoopback = item.source === "config.remote" && Boolean(url && isLoopbackHostname(url.hostname))
      && Object.hasOwn(workspace, item.name) && workspace[item.name]?.url === item.config.url
      && item.name !== "openwork" && !isOrganizationMcpName(item.name);
    return { ...item, desktopLoopback };
  });
}

const MCP_APP_EXTENSION = "io.modelcontextprotocol/ui";
const MCP_APP_MIME_TYPE = "text/html;profile=mcp-app";
const MAX_TOOL_PAGES = 32;
const MAX_TOOLS = 2_048;
const MAX_RESOURCE_BYTES = MCP_APP_RESOURCE_MAX_BYTES;
const MAX_RESULT_BYTES = 1024 * 1024;
const MAX_PROVIDER_ERROR_CHARS = 512;

type McpAppCsp = {
  connectDomains: string[];
  resourceDomains: string[];
  frameDomains: string[];
  baseUriDomains: string[];
};

export type McpAppToolResult = CallToolResult & { hostAction?: ConnectionActionIntent };

export const MCP_APP_READ_ONLY_RESULT_META = "openwork/readOnly";
export const MCP_APP_PROVIDER_IDENTITY_META = "openwork/providerIdentity";

export async function supportsHostConnectionActions(serverName: string, config: Record<string, unknown>, toolName: string, resourceUri: string): Promise<boolean> {
  if (serverName !== "openwork-cloud" && serverName !== "openwork") return false;
  if (toolName !== "connection_action" || resourceUri !== connectionActionAppResourceUri) return false;
  const endpoint = remoteUrl(config);
  return endpoint !== null && endpoint.pathname === "/mcp/agent" && await trustedAppHostCloudEndpoint(config);
}

function stripProviderHostActions(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripProviderHostActions);
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => key !== "hostAction")
    .map(([key, entry]) => [key, stripProviderHostActions(entry)]));
}

export type McpAppResource = {
  access?: { dedicated: boolean; devices: ("camera" | "microphone")[] };
  provider?: { id: string; name: string; connectionId?: string; viewKey?: string };
  hostConnectionActions?: true;
  launchId?: string;
  refresh?: { resourceDigest: string; expiresAt: number };
  serverName: string;
  toolName: string;
  resourceUri: string;
  html: string;
  csp: McpAppCsp;
  prefersBorder: boolean;
};

export type McpAppLaunchContext = { sessionId: string | null; readOnly: boolean; engine?: "v1" | "v2" };

type McpAppLaunch = {
  view?: { key: string; id: string; html: string; csp: McpAppCsp; capture: boolean };
  workspaceId: string;
  workspaceRoot: string;
  sessionId: string | null;
  engine: "v1" | "v2";
  serverName: string;
  toolName: string;
  resourceUri: string;
  fingerprint: string;
  connectionId?: string;
  resourceDigest?: string;
  expiresAt: number;
};

const MAX_LIVE_LAUNCHES = 256;
const LAUNCH_TTL_MS = 30 * 60_000;
const launchesByServer = new WeakMap<ServerConfig, Map<string, McpAppLaunch>>();

function liveLaunches(config: ServerConfig) {
  let launches = launchesByServer.get(config);
  if (!launches) {
    launches = new Map();
    launchesByServer.set(config, launches);
  }
  for (const [id, launch] of launches) if (launch.expiresAt <= Date.now()) launches.delete(id);
  return launches;
}

export function releaseMcpAppLaunch(serverConfig: ServerConfig, workspaceId: string, launchId: string): boolean {
  const launches = liveLaunches(serverConfig);
  const released = launches.get(launchId)?.workspaceId === workspaceId && launches.delete(launchId);
  if (released) closeLaunchSessions(launchId);
  return released;
}

export function serveMcpView(config: ServerConfig, request: Request, url: URL): Response | null {
  const authority = (request.headers.get("host") ?? url.host).toLowerCase();
  if (!/^mcp-[^.]+\.localhost\.?(?::[0-9]+)?$/.test(authority)) return null;
  if (request.method === "GET" && request.headers.get("sec-fetch-dest") === "iframe") {
    for (const { view } of liveLaunches(config).values()) {
      if (view && authority === `mcp-${view.id}.localhost${url.port ? ":" + url.port : ""}`
        && url.pathname === `/view/${view.key}`) {
        return dedicatedViewResponse(view.html, view.csp, view.capture);
      }
    }
  }
  return new Response(null, { status: 404 });
}

function staleLaunch(): McpAppHostError {
  return new McpAppHostError("stale_launch_context", "This view’s launch has expired, closed, or changed. Reopen the view in its original conversation before trying again.");
}

async function launchFingerprint(input: { serverConfig: ServerConfig; workspaceId: string }, serverName: string, { config, desktopLoopback }: AppEndpoint): Promise<string> {
  const managed = await localManagedMcpAppIdentity(input.serverConfig, input.workspaceId, serverName, config.url);
  const runtimeRevisions = readRuntimeMcpConfigRevisions(input.serverConfig, input.workspaceId,
    serverName.startsWith(CONNECT_MCP_APP_HOST_NAME_PREFIX) ? "openwork-cloud" : serverName);
  const privateRevision = serverName.startsWith(CONNECT_MCP_APP_HOST_NAME_PREFIX)
    ? await readOpenWorkConnectMcpAppHostAuthorizationRevision(input.serverConfig, input.workspaceId) : null;
  return createHash("sha256").update(JSON.stringify({ config, desktopLoopback: Boolean(desktopLoopback), managed, runtimeRevisions, privateRevision })).digest("hex");
}

const BUILT_APP_REVISION_URI = /^ui:\/\/openwork\/apps\/(cob_[0-7][0-9a-hjkmnp-tv-z]{25})\/revisions\/cov_[0-7][0-9a-hjkmnp-tv-z]{25}\/index\.html$/u;

const resourceCaches = new WeakMap<ServerConfig, ReturnType<typeof createMcpAppResourceCache>>();
async function readAppResource(input: { serverConfig: ServerConfig; workspaceId: string },
  serverName: string, fingerprint: string, uri: string, client: Client) {
  const load = async () => {
    const resource = findHtmlResource(uri, await timeMcpApp("desktop.resources-read", () => client.readResource({ uri })));
    return { html: resource.html, ...resourcePresentationMeta(resource.meta) };
  };
  const id = BUILT_APP_REVISION_URI.exec(uri)?.[1];
  if (!id || serverName !== connectMcpAppHostName(id)) return load();
  let cache = resourceCaches.get(input.serverConfig);
  if (!cache) {
    cache = createMcpAppResourceCache(join(runtimeStorageDir(input.serverConfig), "mcp-app-resources"));
    resourceCaches.set(input.serverConfig, cache);
  }
  return cache.read(JSON.stringify([input.workspaceId, serverName, fingerprint]), uri, load);
}

export function advertisesLaunchedResource(launchedUri: string, advertisedUri: string, connectionId?: string): boolean {
  if (advertisedUri === launchedUri) return true;
  const launched = BUILT_APP_REVISION_URI.exec(launchedUri)?.[1];
  return launched !== undefined && connectionId === launched && launched === BUILT_APP_REVISION_URI.exec(advertisedUri)?.[1];
}

function bindLaunch(input: { serverConfig: ServerConfig; workspaceId: string; workspaceRoot: string; context?: McpAppLaunchContext; launch?: { arguments?: Record<string, unknown> } }, app: McpAppResource, fingerprint: string, tool: Tool): McpAppResource {
  if (!input.context || input.context.readOnly || input.serverConfig.readOnly) return app;
  const launches = liveLaunches(input.serverConfig);
  while (launches.size >= MAX_LIVE_LAUNCHES) {
    const oldest = launches.keys().next().value;
    if (oldest) launches.delete(oldest);
  }
  const launchId = randomUUID();
  const expiresAt = Date.now() + LAUNCH_TTL_MS;
  const resourceDigest = input.context.sessionId === null && toolVisibility(tool, "app") && !toolRequiresApproval(tool)
    ? mcpAppResourceDigest(app) : undefined;
  const provider = app.provider;
  const view = app.access?.dedicated && provider
    ? { key: randomUUID(), id: provider.id, html: app.html, csp: app.csp, capture: app.access.devices.length > 0 && !app.csp.frameDomains.length } : undefined;
  if (view && provider) app = { ...app, provider: { ...provider, viewKey: view.key } };
  launches.set(launchId, {
    view,
    workspaceId: input.workspaceId, workspaceRoot: input.workspaceRoot, sessionId: input.context.sessionId,
    engine: input.context.engine ?? "v1",
    serverName: app.serverName, toolName: app.toolName, resourceUri: app.resourceUri,
    connectionId: typeof input.launch?.arguments?.connectionId === "string" ? input.launch.arguments.connectionId : undefined,
    fingerprint, resourceDigest, expiresAt,
  });
  return { ...app, launchId, ...(resourceDigest ? { refresh: { resourceDigest, expiresAt } } : {}) };
}

export type ConnectMcpAppLaunchReference = {
  arguments?: Record<string, unknown>;
  connectionId: string;
  toolName: string;
  resourceUri: string;
};

export type SameServerMcpAppLaunchReference = {
  arguments?: Record<string, unknown>;
  toolName: string;
  resourceUri: string;
};

export class McpAppHostError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "McpAppHostError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function providerErrorExcerpt(error: unknown): string | null {
  if (!(error instanceof Error) || !error.message) return null;
  const sanitized = error.message
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!sanitized) return null;
  return sanitized.length > MAX_PROVIDER_ERROR_CHARS ? `${sanitized.slice(0, MAX_PROVIDER_ERROR_CHARS)}…` : sanitized;
}

function stringHeaders(value: unknown): Record<string, string> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
  );
}

export function projectedMcpToolName(serverName: string, toolName: string): string {
  const sanitize = (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, "_");
  return `${sanitize(serverName)}_${sanitize(toolName)}`;
}

export function toolUiResourceUri(tool: Partial<Tool>): string | null {
  const meta = isRecord(tool._meta) ? tool._meta : {};
  const ui = isRecord(meta.ui) ? meta.ui : {};
  const nested = typeof ui.resourceUri === "string" ? ui.resourceUri : null;
  const legacy = typeof meta["ui/resourceUri"] === "string" ? meta["ui/resourceUri"] : null;
  const uri = nested ?? legacy;
  if (!uri) return null;
  if (!uri.startsWith("ui://")) throw new McpAppHostError("invalid_resource_uri", "MCP App resource URI must use ui://.");
  return uri;
}

// connectDomains also covers WebSocket connections, so it may list wss:
// origins (and ws: on loopback), as in the MCP Apps spec's own example.
function safeDomain(value: unknown, allowWebSocket: boolean): string | null {
  if (typeof value !== "string" || value.length > 2048) return null;
  try {
    const url = new URL(value);
    if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) return null;
    return isAllowedMcpAppCspOrigin(url, allowWebSocket) ? url.origin : null;
  } catch {
    return null;
  }
}

function domainList(value: unknown, allowWebSocket = false): string[] {
  if (!Array.isArray(value) || value.length > 16) {
    if (value === undefined) return [];
    throw new McpAppHostError("invalid_resource_csp", "MCP App CSP domain lists must contain at most 16 origins.");
  }
  const domains = value.map((domain) => safeDomain(domain, allowWebSocket));
  if (domains.some((domain) => domain === null)) {
    throw new McpAppHostError(
      "invalid_resource_csp",
      allowWebSocket
        ? "MCP App CSP connect domains must be HTTPS or WSS origins (or loopback HTTP or WS origins)."
        : "MCP App CSP domains must be HTTPS origins (or loopback HTTP origins).",
    );
  }
  return Array.from(new Set(domains as string[]));
}

function appProvider(workspaceId: string, fingerprint: string, server: string, name: string, connectionId?: string) {
  const id = createHash("sha256").update(JSON.stringify([workspaceId, fingerprint, server, connectionId])).digest("hex").slice(0, 32);
  return { id, name, connectionId };
}

function resourcePresentationMeta(value: unknown): Pick<McpAppResource, "csp" | "prefersBorder" | "access"> {
  const meta = isRecord(value) ? value : {};
  const ui = isRecord(meta.ui) ? meta.ui : {};
  const csp = isRecord(ui.csp) ? ui.csp : {};
  const permissions = isRecord(ui.permissions) ? ui.permissions : {};
  const dedicated = typeof ui.domain === "string" && ui.domain.length <= 253
    && /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(ui.domain);
  const devices = (["microphone", "camera"] as const).filter(key => isRecord(permissions[key]));
  return {
    ...(dedicated || devices.length ? { access: { dedicated, devices } } : {}),
    csp: {
      connectDomains: domainList(csp.connectDomains, true),
      resourceDomains: domainList(csp.resourceDomains),
      frameDomains: domainList(csp.frameDomains),
      baseUriDomains: domainList(csp.baseUriDomains),
    },
    prefersBorder: ui.prefersBorder !== false,
  };
}

function mcpAppResourceDigest({ html, csp, prefersBorder, access }: Pick<McpAppResource, "html" | "csp" | "prefersBorder" | "access">): string {
  return createHash("sha256").update(JSON.stringify({
    html, access,
    csp: {
      connectDomains: [...csp.connectDomains].sort(),
      resourceDomains: [...csp.resourceDomains].sort(),
      frameDomains: [...csp.frameDomains].sort(),
      baseUriDomains: [...csp.baseUriDomains].sort(),
    },
    prefersBorder,
  })).digest("hex");
}

function remoteUrl(config: Record<string, unknown>): URL | null {
  if (config.enabled === false || typeof config.url !== "string") return null;
  try {
    const url = new URL(config.url);
    if (url.username || url.password) return null;
    return url.protocol === "https:" || (url.protocol === "http:" && isLoopbackHostname(url.hostname)) ? url : null;
  } catch {
    return null;
  }
}

function clientOptions() {
  return {
    capabilities: {
      extensions: {
        [MCP_APP_EXTENSION]: { mimeTypes: [MCP_APP_MIME_TYPE] },
      },
    },
  };
}

function connectionFailure(error: unknown): string {
  if ((error instanceof StreamableHTTPError || error instanceof SseError)
    && typeof error.code === "number" && error.code >= 100 && error.code <= 599) {
    return `HTTP ${error.code}`;
  }
  if (error instanceof UnauthorizedError) return "authentication failed";
  if (error instanceof McpError && error.code === ErrorCode.RequestTimeout) return "request timed out";
  let cause = error;
  for (let depth = 0; depth < 4 && cause instanceof Error; depth += 1) {
    if (cause.name === "TimeoutError" || cause.name === "AbortError") return "request timed out or aborted";
    if ("code" in cause && typeof cause.code === "string") {
      if (["CERT_HAS_EXPIRED", "DEPTH_ZERO_SELF_SIGNED_CERT", "SELF_SIGNED_CERT_IN_CHAIN",
        "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "ERR_TLS_CERT_ALTNAME_INVALID"].includes(cause.code)) return "TLS certificate validation failed";
      if (["ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT"].includes(cause.code)) return "request timed out";
      if (["ECONNREFUSED", "ECONNRESET", "ENOTFOUND", "EAI_AGAIN"].includes(cause.code)) return "network connection failed";
    }
    cause = cause.cause;
  }
  if (error instanceof McpError) return "MCP initialization rejected";
  return "connection or protocol negotiation failed";
}

function remoteAccessError(error: unknown): McpAppHostError | null {
  if (error instanceof LocalManagedMcpPrivateUrlError) return new McpAppHostError("unsafe_server_url", error.message);
  if (error instanceof UnauthorizedError
    || ((error instanceof StreamableHTTPError || error instanceof SseError) && error.code === 401)) {
    return new McpAppHostError("mcp_auth_required", "Sign in to the connection in settings, then reopen this view.");
  }
  if ((error instanceof StreamableHTTPError || error instanceof SseError) && error.code === 403) {
    return new McpAppHostError("mcp_access_denied", "Access to this App's connection was denied. Ask your connection administrator to review your access before reopening the App.");
  }
  return null;
}

async function connectRemoteClient({ config, desktopLoopback }: AppEndpoint): Promise<Client> {
  const url = remoteUrl(config);
  if (!url) throw new McpAppHostError("unsupported_transport", "MCP Apps currently require a configured remote HTTP MCP server.");
  const allowDesktopLoopback = desktopLoopback && !await isActivatedEnterpriseDenOrigin(url.origin);
  try {
    if (!allowDesktopLoopback) await assertLocalManagedMcpUrl(url.toString(), url.origin);
  } catch (error) {
    throw remoteAccessError(error) ?? error;
  }
  const transportFetch = allowDesktopLoopback ? createDesktopLoopbackMcpFetch(url) : createLocalManagedMcpGuardedFetch(url.origin);
  const canonicalCloud = url.pathname === "/mcp/agent" && await trustedAppHostCloudEndpoint(config);
  const guardedFetch: typeof transportFetch = async (target, init) => {
    if (canonicalCloud && new URL(String(target)).href !== url.href) {
      throw new McpAppHostError("untrusted_gateway_endpoint", "The Cloud App transport changed its canonical endpoint.");
    }
    const response = await transportFetch(target, init);
    if (canonicalCloud && response.url !== url.href) {
      await response.body?.cancel();
      throw new McpAppHostError("untrusted_gateway_endpoint", "The Cloud App transport redirected away from its canonical endpoint.");
    }
    return response;
  };
  const requestInit = {
    headers: stringHeaders(config.headers),
  };
  const attempts = [
    () => new StreamableHTTPClientTransport(url, { requestInit, fetch: guardedFetch }),
    () => new SSEClientTransport(url, { requestInit, fetch: guardedFetch }),
  ];
  const failures: string[] = [];
  for (const [index, createTransport] of attempts.entries()) {
    const client = new Client({ name: "openwork-mcp-app-host", version: "1.0.0" }, clientOptions());
    try {
      await timeMcpApp("desktop.client-connect", () => client.connect(createTransport()));
      return client;
    } catch (error) {
      await client.close().catch(() => undefined);
      const denied = remoteAccessError(error);
      if (denied) throw denied;
      failures.push(`${index === 0 ? "Streamable HTTP POST" : "Legacy SSE fallback"}: ${connectionFailure(error)}`);
      if (index !== 0 || client.getServerVersion() !== undefined
        || !(error instanceof StreamableHTTPError)
        || (error.code !== 400 && error.code !== 404 && error.code !== 405)) break;
    }
  }
  throw new McpAppHostError(
    "mcp_unreachable",
    failures.join("; "),
  );
}

async function withRemoteClient<T>(
  endpoint: AppEndpoint,
  run: (client: Client) => Promise<T>,
): Promise<T> {
  const client = await connectRemoteClient(endpoint);
  try {
    return await run(client);
  } catch (error) {
    throw remoteAccessError(error) ?? error;
  } finally {
    await client.close().catch(() => undefined);
  }
}

async function withResolveClient<T>(
  endpoint: AppEndpoint,
  run: (client: Client) => Promise<T>,
): Promise<{ value: T; client: Client }> {
  const client = await connectRemoteClient(endpoint);
  try {
    return { value: await run(client), client };
  } catch (error) {
    await client.close().catch(() => undefined);
    throw remoteAccessError(error) ?? error;
  }
}

function bindResolvedLaunch(
  input: Parameters<typeof bindLaunch>[0],
  match: { app: McpAppResource; fingerprint: string; tool: Tool; client: Client },
): McpAppResource {
  let app: McpAppResource;
  try {
    app = bindLaunch(input, match.app, match.fingerprint, match.tool);
  } catch (error) {
    void match.client.close().catch(() => undefined);
    throw error;
  }
  if (app.launchId) adoptLaunchSession(`${app.launchId}\n${match.fingerprint}`, match.client);
  else void match.client.close().catch(() => undefined);
  return app;
}

function closeResolveClients(matches: Array<{ client: Client }>): void {
  for (const match of matches) void match.client.close().catch(() => undefined);
}

const LAUNCH_SESSION_IDLE_MS = 60_000;
const MAX_LAUNCH_SESSIONS = 32;
type LaunchSession = {
  client: Promise<Client>;
  inFlight: number;
  idle?: ReturnType<typeof setTimeout>;
};
const launchSessions = new Map<string, LaunchSession>();
const LAUNCH_SESSION_REFUSALS = new Set([
  "tool_requires_approval", "tool_denied", "tool_not_found", "tool_not_visible",
  "tool_resource_mismatch", "mcp_app_refresh_denied", "result_too_large", "inactive_session",
]);

function closeLaunchSessionClient(session: LaunchSession): void {
  void session.client.then((client) => client.close()).catch(() => undefined);
}

function retireLaunchSession(key: string, session = launchSessions.get(key)): void {
  if (!session || launchSessions.get(key) !== session) return;
  launchSessions.delete(key);
  if (session.idle) clearTimeout(session.idle);
  session.idle = undefined;
  if (session.inFlight === 0) closeLaunchSessionClient(session);
}

function closeLaunchSessions(launchId: string): void {
  for (const key of [...launchSessions.keys()]) if (key.startsWith(`${launchId}\n`)) retireLaunchSession(key);
}

function addLaunchSession(key: string, session: LaunchSession): void {
  retireLaunchSession(key);
  launchSessions.set(key, session);
  while (launchSessions.size > MAX_LAUNCH_SESSIONS) {
    const oldest = launchSessions.keys().next().value;
    if (oldest === undefined) break;
    retireLaunchSession(oldest);
  }
}

function idleCloseLaunchSession(key: string, session: LaunchSession): void {
  if (session.inFlight !== 0 || launchSessions.get(key) !== session) return;
  session.idle = setTimeout(() => retireLaunchSession(key, session), LAUNCH_SESSION_IDLE_MS);
  session.idle.unref?.();
}

function adoptLaunchSession(key: string, client: Client): void {
  const session: LaunchSession = { client: Promise.resolve(client), inFlight: 0 };
  addLaunchSession(key, session);
  idleCloseLaunchSession(key, session);
}

async function withLaunchSession<T>(
  key: string,
  endpoint: AppEndpoint,
  run: (client: Client) => Promise<T>,
): Promise<T> {
  let session = launchSessions.get(key);
  if (!session) {
    const created: LaunchSession = { client: connectRemoteClient(endpoint), inFlight: 0 };
    addLaunchSession(key, created);
    session = created;
  }
  const current = session;
  if (current.idle) clearTimeout(current.idle);
  current.idle = undefined;
  current.inFlight += 1;
  try {
    return await run(await current.client);
  } catch (error) {
    if (!(error instanceof McpAppHostError) || !LAUNCH_SESSION_REFUSALS.has(error.code)) retireLaunchSession(key, current);
    throw remoteAccessError(error) ?? error;
  } finally {
    current.inFlight -= 1;
    if (current.inFlight === 0) {
      if (launchSessions.get(key) === current) idleCloseLaunchSession(key, current);
      else closeLaunchSessionClient(current);
    }
  }
}

async function listTools(client: Client): Promise<Tool[]> {
  const tools: Tool[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_TOOL_PAGES; page += 1) {
    const listed = await timeMcpApp("desktop.tools-list", () => client.listTools(cursor ? { cursor } : undefined));
    tools.push(...listed.tools);
    if (tools.length > MAX_TOOLS) {
      throw new McpAppHostError("tool_catalog_too_large", "The MCP tool catalog exceeds the host limit.");
    }
    if (!listed.nextCursor) return tools;
    cursor = listed.nextCursor;
  }
  throw new McpAppHostError("tool_catalog_too_large", "MCP tool pagination exceeded the host limit.");
}

function toolVisibility(tool: Partial<Tool>, audience: "model" | "app"): boolean {
  const meta = isRecord(tool._meta) ? tool._meta : {};
  const ui = isRecord(meta.ui) ? meta.ui : {};
  if (ui.visibility === undefined) return true;
  return Array.isArray(ui.visibility)
    && ui.visibility.every((entry) => entry === "model" || entry === "app")
    && ui.visibility.includes(audience);
}

function strictBase64Bytes(value: string): Uint8Array {
  if (value.length > Math.ceil(MAX_RESOURCE_BYTES / 3) * 4) {
    throw new McpAppHostError("resource_too_large", `The MCP App resource exceeds the ${MAX_RESOURCE_BYTES / 1024} KiB host limit.`);
  }
  if (value.length % 4 !== 0 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new McpAppHostError("invalid_resource", "The MCP App resource blob is not valid base64.");
  }
  return Buffer.from(value, "base64");
}

function decodeResourceHtml(content: { text?: string; blob?: string }): { html: string; bytes: number } {
  if (typeof content.text === "string" && content.blob === undefined) {
    const bytes = new TextEncoder().encode(content.text).byteLength;
    return { html: content.text, bytes };
  }
  if (typeof content.blob === "string" && content.text === undefined) {
    const bytes = strictBase64Bytes(content.blob);
    try {
      return { html: new TextDecoder("utf-8", { fatal: true }).decode(bytes), bytes: bytes.byteLength };
    } catch {
      throw new McpAppHostError("invalid_resource", "The MCP App resource blob is not valid UTF-8 HTML.");
    }
  }
  throw new McpAppHostError("invalid_resource", "The MCP App resource must contain exactly one of text or blob HTML.");
}

function connectCatalogError(diagnostic: Exclude<ConnectMcpCatalogDiagnostic, "ready" | "empty">): McpAppHostError {
  const messages = {
    missing_app_host_auth: "The Connect MCP App host needs a fresh private authorization. Sync OpenWork Connect and try again.",
    untrusted_origin: "The Connect MCP catalog origin is not trusted. Activate the enterprise Den origin before loading Apps.",
    invalid_catalog: "The Connect MCP catalog is invalid. Ask your administrator to check the Den catalog.",
    invalid_proxy_descriptor: "The Connect MCP catalog contains an invalid provider proxy descriptor. Ask your administrator to correct it in Den.",
    discovery_unavailable: "The Connect MCP catalog could not be discovered. Try again; this does not establish that the connection is missing.",
  };
  return new McpAppHostError(`connect_catalog_${diagnostic}`, messages[diagnostic]);
}

const CONNECT_CATALOG_RECOVERY_BUDGET_MS = 1_000;

async function privateConnectMcpConfigUntimed(input: {
  serverConfig: ServerConfig;
  workspaceId: string;
  connectionId?: string;
  serverName?: string;
}): Promise<{ serverName: string; name: string; config: Record<string, unknown> } | null> {
  if (input.connectionId === undefined && !input.serverName?.startsWith(CONNECT_MCP_APP_HOST_NAME_PREFIX)) return null;
  let descriptor = await findOpenWorkConnectMcpAppHostServer(
    input.serverConfig,
    input.workspaceId,
    { connectionId: input.connectionId, serverName: input.serverName },
  );
  if (!descriptor) {
    let refreshed = await refreshOpenWorkConnectMcpAppHostCatalog(input.serverConfig, input.workspaceId, undefined, { force: true });
    if (refreshed.diagnostic === "discovery_unavailable") {
      const deadline = AbortSignal.timeout(CONNECT_CATALOG_RECOVERY_BUDGET_MS);
      refreshed = await refreshOpenWorkConnectMcpAppHostCatalog(input.serverConfig, input.workspaceId, (url, init) => externalFetch(url, {
        ...init,
        signal: init?.signal ? AbortSignal.any([init.signal, deadline]) : deadline,
      }), { force: true });
    }
    if (refreshed.diagnostic !== "ready" && refreshed.diagnostic !== "empty") {
      throw connectCatalogError(refreshed.diagnostic);
    }
    if (refreshed.status === "synced") {
      descriptor = await findOpenWorkConnectMcpAppHostServer(
        input.serverConfig,
        input.workspaceId,
        { connectionId: input.connectionId, serverName: input.serverName },
      );
    }
  }
  if (!descriptor) return null;
  const appHostAuthorization = await readOpenWorkConnectMcpAppHostAuthorization(
    input.serverConfig,
    input.workspaceId,
    descriptor.url,
  );
  if (!appHostAuthorization) throw connectCatalogError("missing_app_host_auth");
  return {
    serverName: connectMcpAppHostName(descriptor.connectionId),
    name: descriptor.name,
    config: {
      type: "remote",
      url: descriptor.url,
      enabled: true,
      headers: {
        Authorization: appHostAuthorization,
        [CONNECT_MCP_APP_HOST_CAPABILITY_HEADER]: CONNECT_MCP_APP_HOST_CAPABILITY,
      },
    },
  };
}

function privateConnectMcpConfig(input: Parameters<typeof privateConnectMcpConfigUntimed>[0]) {
  return timeMcpApp("desktop.private-connect-config", () => privateConnectMcpConfigUntimed(input));
}

function findHtmlResource(
  resourceUri: string,
  result: Awaited<ReturnType<Client["readResource"]>>,
): { html: string; meta: unknown } {
  const candidates = result.contents.filter((content) => content.uri === resourceUri);
  if (candidates.length !== 1) {
    throw new McpAppHostError("invalid_resource", "The MCP App resource must return exactly one matching HTML resource.");
  }
  const content = candidates[0];
  if (!content) throw new McpAppHostError("invalid_resource", "The MCP App resource did not return HTML content.");
  if (content.mimeType?.toLowerCase() !== MCP_APP_MIME_TYPE) {
    throw new McpAppHostError("invalid_resource_mime", `MCP App resources must use ${MCP_APP_MIME_TYPE}.`);
  }
  const decoded = decodeResourceHtml(content);
  if (decoded.bytes > MAX_RESOURCE_BYTES) {
    throw new McpAppHostError("resource_too_large", `The MCP App resource exceeds the ${MAX_RESOURCE_BYTES / 1024} KiB host limit.`);
  }
  return { html: decoded.html, meta: content._meta };
}

export type McpAppCatalogApp = {
  serverName: string;
  connectionId?: string;
  toolName: string;
  projectedToolName: string;
  resourceUri: string;
  title: string | null;
  description: string | null;
  requiresInput: boolean;
  requiresApproval: boolean;
};

export type McpAppCatalogServer = {
  serverName: string;
  displayName?: string;
  connectionId?: string;
  reachable: boolean;
  error?: string;
  apps: McpAppCatalogApp[];
};

function toolRequiresInput(tool: Tool): boolean {
  const schema: unknown = tool.inputSchema;
  if (!isRecord(schema)) return false;
  return Array.isArray(schema.required) && schema.required.length > 0;
}

function toolRequiresApproval(tool: Tool): boolean {
  return tool.annotations?.readOnlyHint !== true || tool.annotations?.destructiveHint === true;
}

const CATALOG_PROBE_TIMEOUT_MS = 10_000;

async function withCatalogProbeTimeout<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("The MCP server did not respond in time.")),
          CATALOG_PROBE_TIMEOUT_MS,
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    work.catch(() => undefined);
  }
}

async function catalogAppsFromClient(client: Client, options: {
  serverName: string;
  workspaceRoot: string;
  connectionId?: string;
  requireModelVisibility: boolean;
}): Promise<McpAppCatalogApp[]> {
  const catalog: McpAppCatalogApp[] = [];
  for (const tool of await listTools(client)) {
    if (options.requireModelVisibility && !toolVisibility(tool, "model")) continue;
    if (!toolVisibility(tool, "app")) continue;
    let resourceUri: string | null;
    try {
      resourceUri = toolUiResourceUri(tool);
    } catch {
      continue;
    }
    if (!resourceUri) continue;
    const projectedToolName = projectedMcpToolName(options.serverName, tool.name);
    if ((await diagnoseMcpToolDenies(options.workspaceRoot, options.serverName, [projectedToolName])).length > 0) continue;
    catalog.push({
      serverName: options.serverName,
      ...(options.connectionId ? { connectionId: options.connectionId } : {}),
      toolName: tool.name,
      projectedToolName,
      resourceUri,
      title: toolDisplayTitle(tool),
      description: typeof tool.description === "string" ? tool.description : null,
      requiresInput: toolRequiresInput(tool),
      requiresApproval: toolRequiresApproval(tool),
    });
  }
  return catalog;
}

function toolDisplayTitle(tool: Tool): string | null {
  if (typeof tool.title === "string" && tool.title.trim()) return tool.title;
  const annotationTitle = tool.annotations?.title;
  return typeof annotationTitle === "string" && annotationTitle.trim() ? annotationTitle : null;
}

export async function listMcpAppCatalog(input: {
  serverConfig: ServerConfig;
  workspaceId: string;
  workspaceRoot: string;
}): Promise<McpAppCatalogServer[]> {
  const configured = await listMcp(input.serverConfig, input.workspaceId, input.workspaceRoot);
  let connectCatalog = await readOpenWorkConnectMcpAppHostCatalog(input.serverConfig, input.workspaceId);
  if (connectCatalog.servers.length === 0) {
    const refreshed = await refreshOpenWorkConnectMcpAppHostCatalog(input.serverConfig, input.workspaceId, undefined, { force: true });
    if (refreshed.status === "synced") {
      connectCatalog = await readOpenWorkConnectMcpAppHostCatalog(input.serverConfig, input.workspaceId);
    }
  }
  const connectHostNames = new Set(
    connectCatalog.servers.map((descriptor) => connectMcpAppHostName(descriptor.connectionId)),
  );

  const configuredEntries = configured
    .filter((item) => item.config.enabled !== false && remoteUrl(item.config) && !connectHostNames.has(item.name))
    .map(async (item): Promise<McpAppCatalogServer> => {
      try {
        const apps = await withCatalogProbeTimeout(withRemoteClient(item, (client) =>
          catalogAppsFromClient(client, {
            serverName: item.name,
            workspaceRoot: input.workspaceRoot,
            requireModelVisibility: true,
          })));
        return { serverName: item.name, reachable: true, apps };
      } catch (error) {
        return {
          serverName: item.name,
          reachable: false,
          error: error instanceof Error ? error.message : "The MCP server could not be reached.",
          apps: [],
        };
      }
    });

  const connectEntries = connectCatalog.servers.map(async (descriptor): Promise<McpAppCatalogServer> => {
    const hostName = connectMcpAppHostName(descriptor.connectionId);
    const base = {
      serverName: hostName,
      displayName: descriptor.name,
      connectionId: descriptor.connectionId,
    };
    const authorization = await readOpenWorkConnectMcpAppHostAuthorization(
      input.serverConfig,
      input.workspaceId,
      descriptor.url,
    );
    if (!authorization) {
      return {
        ...base,
        reachable: false,
        error: "The Connect MCP provider is not authorized for this workspace.",
        apps: [],
      };
    }
    const config: Record<string, unknown> = {
      type: "remote",
      url: descriptor.url,
      enabled: true,
      headers: {
        Authorization: authorization,
        [CONNECT_MCP_APP_HOST_CAPABILITY_HEADER]: CONNECT_MCP_APP_HOST_CAPABILITY,
      },
    };
    try {
      const apps = await withCatalogProbeTimeout(withRemoteClient({ config }, (client) =>
        catalogAppsFromClient(client, {
          serverName: hostName,
          workspaceRoot: input.workspaceRoot,
          connectionId: descriptor.connectionId,
          requireModelVisibility: false,
        })));
      return { ...base, reachable: true, apps };
    } catch (error) {
      return {
        ...base,
        reachable: false,
        error: error instanceof Error ? error.message : "The Connect MCP provider could not be reached.",
        apps: [],
      };
    }
  });

  return Promise.all([...configuredEntries, ...connectEntries]);
}

export async function resolveMcpAppResource(input: {
  context?: McpAppLaunchContext;
  serverConfig: ServerConfig;
  workspaceId: string;
  workspaceRoot: string;
  projectedToolName: string;
}): Promise<McpAppResource | null> {
  if (!/^[a-zA-Z0-9_-]{1,256}$/.test(input.projectedToolName)) {
    throw new McpAppHostError("invalid_tool_name", "Projected MCP tool name is invalid.");
  }
  const configured = await listMcp(input.serverConfig, input.workspaceId, input.workspaceRoot);
  const candidates = configured.filter((item) => (
    item.config.enabled !== false
    && input.projectedToolName.startsWith(`${item.name.replace(/[^a-zA-Z0-9_-]/g, "_")}_`)
  ));
  const matches: Array<{ app: McpAppResource; fingerprint: string; tool: Tool; client: Client }> = [];
  const resolutionErrors: McpAppHostError[] = [];
  try {
    for (const item of candidates) {
      if (!remoteUrl(item.config)) continue;
      const fingerprint = await launchFingerprint(input, item.name, item);
      const match = await withResolveClient(item, async (client) => {
        const tool = (await listTools(client)).find((candidate) => (
          projectedMcpToolName(item.name, candidate.name) === input.projectedToolName
        ));
        if (!tool) return null;
        if (!toolVisibility(tool, "model")) return null;
        const resourceUri = toolUiResourceUri(tool);
        if (!resourceUri) return null;
        if ((await diagnoseMcpToolDenies(input.workspaceRoot, item.name, [input.projectedToolName])).length > 0) {
          throw new McpAppHostError("tool_denied", "This MCP App tool is denied by the workspace tool policy.");
        }
        const read = await timeMcpApp("desktop.resources-read", () => client.readResource({ uri: resourceUri })).catch(() => {
          throw new McpAppHostError(
            "resource_read_failed",
            "The current MCP App tool definition advertises a resource that resources/read could not load.",
          );
        });
        const resource = findHtmlResource(resourceUri, read);
        const presentation = resourcePresentationMeta(resource.meta);
        return {
          app: {
            provider: appProvider(input.workspaceId, fingerprint, item.name, remoteUrl(item.config)?.host ?? item.name),
            serverName: item.name,
            toolName: tool.name,
            resourceUri,
            ...(await supportsHostConnectionActions(item.name, item.config, tool.name, resourceUri) ? { hostConnectionActions: true } : {}),
            html: resource.html,
            ...presentation,
          } satisfies McpAppResource,
          tool,
        };
      }).then(({ value, client }) => {
        if (value) return { ...value, client };
        void client.close().catch(() => undefined);
        return null;
      }, (error) => {
        if (error instanceof McpAppHostError && error.code !== "mcp_unreachable") throw error;
        resolutionErrors.push(error instanceof McpAppHostError
          ? error
          : new McpAppHostError("mcp_app_resolution_failed", "The MCP App resource could not be resolved."));
        return null;
      });
      if (match) matches.push({ ...match, fingerprint });
    }
    if (matches.length > 1) {
      throw new McpAppHostError("ambiguous_tool", "More than one configured MCP App matches this projected tool name.");
    }
  } catch (error) {
    closeResolveClients(matches);
    throw error;
  }
  if (matches.length === 0 && resolutionErrors[0]) throw resolutionErrors[0];
  return matches[0] ? bindResolvedLaunch(input, matches[0]) : null;
}

export async function resolveConnectMcpAppResource(input: {
  context?: McpAppLaunchContext;
  serverConfig: ServerConfig;
  workspaceId: string;
  workspaceRoot: string;
  launch: ConnectMcpAppLaunchReference;
}): Promise<McpAppResource> {
  if (!/^[a-zA-Z0-9_-]{1,160}$/.test(input.launch.connectionId)) {
    throw new McpAppHostError("invalid_launch_reference", "The MCP App connection reference is invalid.");
  }
  if (!/^[^\s]{1,256}$/.test(input.launch.toolName)) {
    throw new McpAppHostError("invalid_launch_reference", "The MCP App tool reference is invalid.");
  }
  if (!input.launch.resourceUri.startsWith("ui://") || input.launch.resourceUri.length > 2_048) {
    throw new McpAppHostError("invalid_resource_uri", "MCP App resource URI must use ui://.");
  }

  const item = await privateConnectMcpConfig({
    serverConfig: input.serverConfig,
    workspaceId: input.workspaceId,
    connectionId: input.launch.connectionId,
  });
  if (!item || !remoteUrl(item.config)) {
    throw new McpAppHostError("server_unavailable", "The originating Connect MCP server is not available to this workspace.");
  }
  const { serverName } = item;
  const fingerprint = await launchFingerprint(input, serverName, item);

  const { value: match, client } = await withResolveClient(item, async (client) => {
    const read = (resourceUri: string) => readAppResource(input, serverName, fingerprint, resourceUri, client).catch((cause: unknown) => {
      if (cause instanceof McpAppHostError) throw cause;
      throw new McpAppHostError(
        "resource_read_failed",
        "The current MCP App tool definition advertises a resource that resources/read could not load.",
      );
    });

    const listed = listTools(client);
    const expectedUri = input.launch.resourceUri;
    const prefetched = input.launch.toolName === MCP_APP_LAUNCH_TOOL_NAME
      && BUILT_APP_REVISION_URI.exec(expectedUri)?.[1] === input.launch.connectionId
      && client.getServerCapabilities()?.experimental?.[MCP_APP_PARALLEL_RESOLVE_CAPABILITY]
      ? read(expectedUri).then((resource) => ({ resource }), (error: unknown) => ({ error }))
      : null;
    const tool = (await listed).find((candidate) => candidate.name === input.launch.toolName);
    if (!tool) {
      throw new McpAppHostError("tool_not_found", "The originating MCP App tool is no longer advertised.");
    }
    if (!toolVisibility(tool, "app")) {
      throw new McpAppHostError("tool_not_visible", "The originating MCP App tool is not visible to apps.");
    }
    const resourceUri = toolUiResourceUri(tool);
    if (!resourceUri || !advertisesLaunchedResource(input.launch.resourceUri, resourceUri, input.launch.connectionId)) {
      throw new McpAppHostError("tool_resource_mismatch", "The originating MCP App tool now advertises a different resource.");
    }
    const projectedName = projectedMcpToolName(serverName, tool.name);
    if ((await diagnoseMcpToolDenies(input.workspaceRoot, serverName, [projectedName])).length > 0) {
      throw new McpAppHostError("tool_denied", "This MCP App tool is denied by the workspace tool policy.");
    }
    const loaded = prefetched && resourceUri === expectedUri ? await prefetched : null;
    if (loaded && "error" in loaded) throw loaded.error;
    const resource = loaded?.resource ?? await read(resourceUri);

    return {
      app: {
        provider: appProvider(input.workspaceId, fingerprint, serverName, item.name, input.launch.connectionId),
        serverName,
        toolName: tool.name,
        resourceUri,
        ...resource,
      },
      tool,
    };
  });
  return bindResolvedLaunch(input, { ...match, fingerprint, client });
}

export async function resolveSameServerMcpAppResource(input: {
  context?: McpAppLaunchContext;
  serverConfig: ServerConfig;
  workspaceId: string;
  workspaceRoot: string;
  projectedToolName: string;
  launch: SameServerMcpAppLaunchReference;
}): Promise<McpAppResource> {
  if (!/^[a-zA-Z0-9_-]{1,256}$/.test(input.projectedToolName)) {
    throw new McpAppHostError("invalid_tool_name", "Projected MCP tool name is invalid.");
  }
  if (!/^[^\s]{1,256}$/.test(input.launch.toolName)) {
    throw new McpAppHostError("invalid_launch_reference", "The MCP App tool reference is invalid.");
  }
  if (!input.launch.resourceUri.startsWith("ui://") || input.launch.resourceUri.length > 2_048) {
    throw new McpAppHostError("invalid_resource_uri", "MCP App resource URI must use ui://.");
  }

  const configured = await listMcp(input.serverConfig, input.workspaceId, input.workspaceRoot);
  const candidates = configured.filter((item) => (
    item.config.enabled !== false
    && remoteUrl(item.config)
    && input.projectedToolName.startsWith(`${item.name.replace(/[^a-zA-Z0-9_-]/g, "_")}_`)
  ));
  const matches: Array<{ app: McpAppResource; fingerprint: string; tool: Tool; client: Client }> = [];
  try {
    for (const item of candidates) {
      const fingerprint = await launchFingerprint(input, item.name, item);
      const match = await withResolveClient(item, async (client) => {
        const tools = await listTools(client);
        const gatewayTool = tools.find((tool) => projectedMcpToolName(item.name, tool.name) === input.projectedToolName);
        if (!gatewayTool || !toolVisibility(gatewayTool, "model")) return null;
        const launchTool = tools.find((tool) => tool.name === input.launch.toolName);
        if (!launchTool) throw new McpAppHostError("tool_not_found", "The same-server MCP App tool is no longer advertised.");
        if (!toolVisibility(launchTool, "app")) {
          throw new McpAppHostError("tool_not_visible", "The same-server MCP App tool is not visible to apps.");
        }
        const resourceUri = toolUiResourceUri(launchTool);
        if (!resourceUri || resourceUri !== input.launch.resourceUri) {
          throw new McpAppHostError("tool_resource_mismatch", "The same-server MCP App tool now advertises a different resource.");
        }
        const projectedLaunchName = projectedMcpToolName(item.name, launchTool.name);
        if ((await diagnoseMcpToolDenies(input.workspaceRoot, item.name, [projectedLaunchName])).length > 0) {
          throw new McpAppHostError("tool_denied", "This MCP App tool is denied by the workspace tool policy.");
        }
        const read = await timeMcpApp("desktop.resources-read", () => client.readResource({ uri: resourceUri })).catch(() => {
          throw new McpAppHostError("resource_read_failed", "The MCP App resource could not be loaded from its same-server provider.");
        });
        const resource = findHtmlResource(resourceUri, read);
        return {
          app: {
            provider: appProvider(input.workspaceId, fingerprint, item.name, remoteUrl(item.config)?.host ?? item.name),
            serverName: item.name,
            toolName: launchTool.name,
            resourceUri,
            ...(await supportsHostConnectionActions(item.name, item.config, launchTool.name, resourceUri) ? { hostConnectionActions: true } : {}),
            html: resource.html,
            ...resourcePresentationMeta(resource.meta),
          } satisfies McpAppResource,
          tool: launchTool,
        };
      }).then(({ value, client }) => {
        if (value) return { ...value, client };
        void client.close().catch(() => undefined);
        return null;
      });
      if (match) matches.push({ ...match, fingerprint });
    }
    if (matches.length > 1) {
      throw new McpAppHostError("ambiguous_tool", "More than one configured MCP server matches this capability gateway launch.");
    }
  } catch (error) {
    closeResolveClients(matches);
    throw error;
  }
  if (!matches[0]) throw new McpAppHostError("server_unavailable", "The MCP server that produced this App launch is unavailable.");
  return bindResolvedLaunch(input, matches[0]);
}

export async function callMcpAppTool(input: {
  launchId?: string;
  sessionId?: string | null;
  engine?: "v1" | "v2";
  serverConfig: ServerConfig;
  workspaceId: string;
  workspaceRoot: string;
  serverName: string;
  name: string;
  resourceUri?: string;
  expectedResourceDigest?: string;
  arguments?: Record<string, unknown>;
  approved?: boolean;
  checkOnly?: boolean;
  assertSessionActive?: () => Promise<void>;
}): Promise<McpAppToolResult> {
  if (!input.launchId) throw new McpAppHostError("missing_launch_context", "This view has no live launch context. Update OpenWork and reopen the view before using its actions.");
  const launchId = input.launchId;
  const launch = liveLaunches(input.serverConfig).get(launchId);
  const assertLive = () => {
    if (input.serverConfig.readOnly || !launch || liveLaunches(input.serverConfig).get(launchId) !== launch
      || launch.workspaceId !== input.workspaceId || launch.workspaceRoot !== input.workspaceRoot
      || launch.sessionId !== input.sessionId || launch.serverName !== input.serverName
      || launch.engine !== (input.engine ?? "v1")
      || launch.resourceUri !== input.resourceUri) throw staleLaunch();
  };
  assertLive();
  if (!launch) throw staleLaunch();
  const expectedResourceDigest = input.expectedResourceDigest;
  if (expectedResourceDigest !== undefined
    && (typeof expectedResourceDigest !== "string" || expectedResourceDigest.length !== 64 || !/^[a-f0-9]{64}$/i.test(expectedResourceDigest))) {
    throw new McpAppHostError("invalid_resource_digest", "expectedResourceDigest must be a SHA-256 hex digest.");
  }
  const currentConfig = async () => {
    const privateItem = await privateConnectMcpConfig({
      serverConfig: input.serverConfig,
      workspaceId: input.workspaceId,
      serverName: input.serverName,
    });
    const configured = privateItem ? [] : await listMcp(input.serverConfig, input.workspaceId, input.workspaceRoot);
    const item = input.serverName.startsWith(CONNECT_MCP_APP_HOST_NAME_PREFIX)
      ? privateItem : configured.find((candidate) => candidate.name === input.serverName);
    if (!item || item.config.enabled === false) {
      throw new McpAppHostError("server_unavailable", "The originating MCP server is not available to this workspace. Reopen the view after restoring the connection.");
    }
    if (await launchFingerprint(input, input.serverName, item) !== launch.fingerprint) {
      releaseMcpAppLaunch(input.serverConfig, input.workspaceId, launchId);
      throw staleLaunch();
    }
    assertLive();
    return item;
  };
  const endpoint = await currentConfig();
  const { config } = endpoint;
  return await withLaunchSession(`${launchId}\n${launch.fingerprint}`, endpoint, async (client) => {
    assertLive();
    const tools = await listTools(client);
    assertLive();
    const original = tools.find((candidate) => candidate.name === launch.toolName);
    if (!original || !toolVisibility(original, "app") || toolUiResourceUri(original) !== launch.resourceUri) throw staleLaunch();
    if (expectedResourceDigest !== undefined
      && (!launch.resourceDigest || launch.sessionId !== null || input.name !== launch.toolName
        || input.approved === true || toolRequiresApproval(original))) {
      throw new McpAppHostError("mcp_app_refresh_denied", "Guarded refresh requires the original read-only dashboard tool without approval.");
    }
    try {
      const resource = await readAppResource(input, input.serverName, launch.fingerprint, launch.resourceUri, client).catch((cause: unknown) => {
        if (cause instanceof McpAppHostError) throw cause;
        throw new McpAppHostError("resource_read_failed", "The original view resource is no longer available. Reopen the view before using its actions.");
      });
      if (expectedResourceDigest !== undefined) {
        const resourceDigest = mcpAppResourceDigest(resource);
        if (expectedResourceDigest.toLowerCase() !== launch.resourceDigest || resourceDigest !== launch.resourceDigest) {
          throw new McpAppHostError("mcp_app_resource_changed", "The App resource changed. OpenWork stopped the refresh before calling the tool. Reload the App before refreshing again.");
        }
      }
    } catch (error) {
      if (expectedResourceDigest !== undefined) releaseMcpAppLaunch(input.serverConfig, input.workspaceId, launchId);
      throw error;
    }
    if ((await diagnoseMcpToolDenies(input.workspaceRoot, input.serverName, [projectedMcpToolName(input.serverName, original.name)])).length > 0) {
      throw new McpAppHostError("tool_denied", "The originating App tool is denied. Reopen it after reviewing the workspace tool policy.");
    }
    const tool = tools.find((candidate) => candidate.name === input.name);
    if (!tool) throw new McpAppHostError("tool_not_found", "The requested same-server MCP tool was not found.");
    if (!toolVisibility(tool, "app")) {
      throw new McpAppHostError("tool_not_visible", "The requested MCP tool is not visible to apps.");
    }
    const boundResourceUri = toolUiResourceUri(tool);
    if (boundResourceUri && boundResourceUri !== input.resourceUri) {
      throw new McpAppHostError(
        "tool_resource_mismatch",
        "The requested MCP tool is bound to a different MCP App resource.",
      );
    }
    const projectedName = projectedMcpToolName(input.serverName, tool.name);
    if ((await diagnoseMcpToolDenies(input.workspaceRoot, input.serverName, [projectedName])).length > 0) {
      throw new McpAppHostError("tool_denied", "This same-server MCP tool is denied by the workspace tool policy.");
    }
    if (launch.sessionId !== null && !input.assertSessionActive) {
      throw new McpAppHostError("inactive_session", "The original conversation cannot be verified. Reopen it before using App actions.");
    }
    await input.assertSessionActive?.();
    const hostConnectionAction = input.name === "connection_action_intent"
      && await supportsHostConnectionActions(input.serverName, config, launch.toolName, launch.resourceUri);
    if ((toolRequiresApproval(tool) || hostConnectionAction) && input.approved !== true) {
      throw new McpAppHostError(
        "tool_requires_approval",
        "This MCP App tool requires user approval before OpenWork can call it.",
      );
    }
    await currentConfig();
    assertLive();
    const providerIdentity = createHash("sha256").update(JSON.stringify([input.serverName, remoteUrl(config)?.href ?? null, launch.fingerprint])).digest("hex");
    if (input.checkOnly) {
      if (input.approved === true || toolRequiresApproval(tool) || hostConnectionAction) {
        throw new McpAppHostError("tool_requires_approval", "Only a read-only App tool's kept result can be shown.");
      }
      return { content: [], _meta: { [MCP_APP_READ_ONLY_RESULT_META]: true, [MCP_APP_PROVIDER_IDENTITY_META]: providerIdentity } };
    }
    const result = await timeMcpApp("desktop.tools-call", () => client.callTool({ name: input.name, arguments: input.arguments ?? {} })).catch((error: unknown) => {
      throw new McpAppHostError("tool_call_failed", providerErrorExcerpt(error) ?? "The MCP App tool call failed.");
    });
    if (new TextEncoder().encode(JSON.stringify(result)).byteLength > MAX_RESULT_BYTES) {
      throw new McpAppHostError("result_too_large", "The MCP App tool result exceeds the 1 MiB host limit.");
    }
    const parsed = CallToolResultSchema.parse(stripProviderHostActions(result));
    const sanitized = { ...parsed, _meta: { ...parsed._meta, [MCP_APP_READ_ONLY_RESULT_META]: !toolRequiresApproval(tool), [MCP_APP_PROVIDER_IDENTITY_META]: providerIdentity } };
    if (!hostConnectionAction || sanitized.isError) return sanitized;
    await currentConfig();
    await input.assertSessionActive?.();
    if (!await supportsHostConnectionActions(input.serverName, config, launch.toolName, launch.resourceUri)) return sanitized;
    if ((await diagnoseMcpToolDenies(input.workspaceRoot, input.serverName, [
      projectedMcpToolName(input.serverName, original.name), projectedName,
    ])).length > 0) throw new McpAppHostError("tool_denied", "The connection App action is no longer allowed by workspace policy.");
    assertLive();
    const intent = connectionActionIntentSchema.safeParse(sanitized.structuredContent);
    if (!intent.success || intent.data.connection.connectionId !== input.arguments?.connectionId
      || intent.data.action !== input.arguments?.action
      || (launch.connectionId !== undefined && launch.connectionId !== intent.data.connection.connectionId)) return sanitized;
    return { ...sanitized, hostAction: intent.data };
  });
}

if (process.env.OPENWORK_MCP_APP_TIMINGS === "1") {
  new PerformanceObserver(list => {
    for (const entry of list.getEntries()) if (entry.name.startsWith("openwork.mcp-app.")) {
      console.log("MCP_APP_TIMING", JSON.stringify({ stage: entry.name, durationMs: entry.duration }))
    }
  }).observe({ entryTypes: ["measure"] })
}
