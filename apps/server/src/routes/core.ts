import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import type { createOpencodeClient } from "@opencode-ai/sdk/v2/client";
import {
  type ConnectSnapshotOptions,
  getConnectSnapshot,
  googleWorkspaceCloudRequired,
  writeConnectState,
} from "../connect-state.js";
import type { CloudMcpLiveStatusObserver } from "../cloud-mcp-health.js";
import { readOpenWorkConnectAgents, readOpenWorkConnectSkillContent, readOpenWorkConnectSkillContents, readOpenWorkConnectSkillIndex, readOpenWorkConnectSkillSource, renderOpenWorkConnectSkillInstruction } from "../connect-skill-catalog.js";
import { cloudSkillFoldersRoot } from "../cloud-skill-folders-root.js";
import { managedDesktopPolicy } from "../managed-desktop-policy.js";
import { MCP_SERVER_SKILL_ID_PREFIX, readMcpServerSkillCatalog, readMcpServerSkillContent } from "../mcp-server-skill-catalog.js";
import { ensureCloudSkillFolder } from "../cloud-skill-folders.js";
import { readOpenWorkAutomationCatalog, renderOpenWorkAutomationInstruction } from "../connect-automation-catalog.js";
import { EnvStoreReadError, InvalidEnvKeyError, isValidEnvKey, type EnvService } from "../env-file.js";
import { syncManagedProviderAuth, type ManagedProviderAuthResult } from "../managed-provider-auth.js";
import { ApiError } from "../errors.js";
import { readDiskSpace } from "../disk-space.js";
import { runtimeStorageDir } from "../runtime-db.js";
import { createExperimentalExtensionActions } from "../extensions/index.js";
import { takeApprovedDriveUpload } from "../extensions/approved-drive-upload.js";
import { createActionAdmission } from "../extensions/action-admission.js";
import installed from "../mods/installed.js";
import { callDriveFileAction } from "../extensions/drive-files.js";
import { takeFileSendApproved } from "../file-send-approval.js";
import type { TokenService } from "../tokens.js";
import type { Capabilities, ServerConfig, WorkspaceInfo } from "../types.js";
import { addRoute, type Route } from "./registry.js";

let installedOpencodeVersion: string | null = null;

export function setInstalledOpencodeVersion(version: string | null): void {
  installedOpencodeVersion = version;
}

export function readInstalledOpencodeVersion(): string | null {
  return installedOpencodeVersion;
}

type JsonResponse = (data: unknown, status?: number) => Response;
type ReadJsonBody = (request: Request) => Promise<Record<string, unknown>>;
type ParseOptionalBoolean = (value: string | null, name: string) => boolean | undefined;
type FetchRuntimeControl = (path: string, init?: { method?: string; body?: unknown }) => Promise<unknown>;
type WorkspaceOpencodeClient = ReturnType<typeof createOpencodeClient>;

interface RegisterCoreRoutesOptions {
  nativeEngineForWorkspace?: ConnectSnapshotOptions["nativeEngineForWorkspace"];
  routes: Route[];
  config: ServerConfig;
  tokens: TokenService;
  env: EnvService;
  serverVersion: string;
  opencodeVersion: string;
  isReady?: () => boolean;
  jsonResponse: JsonResponse;
  readJsonBody: ReadJsonBody;
  readOptionalJsonBody: ReadJsonBody;
  parseOptionalBoolean: ParseOptionalBoolean;
  ensureWritable: (config: ServerConfig) => void;
  buildCapabilities: (config: ServerConfig) => Capabilities;
  fetchRuntimeControl: FetchRuntimeControl;
  resolveWorkspace: (config: ServerConfig, id: string) => Promise<WorkspaceInfo>;
  resolveOpencodeDirectory: (workspace: WorkspaceInfo) => string | null;
  createWorkspaceOpencodeClient: (config: ServerConfig, workspace: WorkspaceInfo) => WorkspaceOpencodeClient;
  refreshRegistrationFromLiveStatus?: CloudMcpLiveStatusObserver;
  serializeWorkspace: (workspace: ServerConfig["workspaces"][number]) => unknown;
  resolveDevLogPath: () => string | null;
  onManagedProviderAuthChanged?: (result: ManagedProviderAuthResult) => Promise<void>;
  managedProviderAuthLogger?: {
    warn: (message: string, attributes?: Record<string, unknown>) => void;
    error: (message: string, attributes?: Record<string, unknown>) => void;
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionalTrimmedString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function providerModelFromValues(provider: unknown, model: unknown): ConnectSnapshotOptions["providerModel"] {
  const providerValue = optionalTrimmedString(provider);
  const modelValue = optionalTrimmedString(model);
  if (!providerValue && !modelValue) return undefined;
  if (!providerValue || !modelValue) return undefined;
  return { provider: providerValue, model: modelValue };
}

function connectSnapshotOptionsFromQuery(url: URL): ConnectSnapshotOptions {
  return {
    workspaceId: optionalTrimmedString(url.searchParams.get("workspaceId")) ?? optionalTrimmedString(url.searchParams.get("workspace")),
    directory: optionalTrimmedString(url.searchParams.get("directory")) ?? optionalTrimmedString(url.searchParams.get("worktree")),
    providerModel: providerModelFromValues(url.searchParams.get("provider"), url.searchParams.get("model")),
  };
}

function connectSnapshotOptionsFromBody(body: Record<string, unknown>): ConnectSnapshotOptions {
  const context = isRecord(body.context) ? body.context : {};
  return {
    workspaceId: optionalTrimmedString(context.workspaceId) ?? optionalTrimmedString(context.workspaceID) ?? optionalTrimmedString(body.workspaceId),
    directory: optionalTrimmedString(context.worktree) ?? optionalTrimmedString(context.directory) ?? optionalTrimmedString(body.directory),
    providerModel: providerModelFromValues(context.provider, context.model) ?? providerModelFromValues(body.provider, body.model),
  };
}

export function registerCoreRoutes(options: RegisterCoreRoutesOptions): void {
  const {
    routes,
    config,
    tokens,
    env,
    serverVersion,
    opencodeVersion,
    jsonResponse,
    readJsonBody,
    readOptionalJsonBody,
    parseOptionalBoolean,
    ensureWritable,
    buildCapabilities,
    fetchRuntimeControl,
    resolveWorkspace,
    resolveOpencodeDirectory,
    createWorkspaceOpencodeClient,
    refreshRegistrationFromLiveStatus,
    serializeWorkspace,
    resolveDevLogPath,
    onManagedProviderAuthChanged,
    managedProviderAuthLogger,
  } = options;
  const envPendingChangesByRuntime = new Map<string, boolean>();

  const connectSnapshotBaseOptions = {
    nativeEngineForWorkspace: options.nativeEngineForWorkspace,
    resolveOpencodeDirectory,
    createWorkspaceOpencodeClient,
    refreshRegistrationFromLiveStatus,
    serverMetadata: { serverVersion, expectedOpencodeVersion: opencodeVersion },
  };

  const healthResponse = () => {
    const ok = options.isReady?.() ?? true;
    return jsonResponse({
      ok,
      version: serverVersion,
      opencodeVersion,
      opencodeInstalledVersion: installedOpencodeVersion,
      uptimeMs: Date.now() - config.startedAt,
    }, ok ? 200 : 503);
  };

  addRoute(routes, "GET", "/health", "none", async () => healthResponse());

  addRoute(routes, "GET", "/w/:id/health", "none", async () => healthResponse());

  addRoute(routes, "POST", "/dev/log", "none", async (ctx) => {
    const target = resolveDevLogPath();
    if (!target) {
      return jsonResponse({ ok: false, reason: "dev_log_disabled" }, 404);
    }
    let payload: unknown = null;
    try {
      payload = await ctx.request.json();
    } catch {
      return jsonResponse({ ok: false, reason: "invalid_json" }, 400);
    }
    const entries = Array.isArray(payload) ? payload : [payload];
    try {
      await mkdir(dirname(target), { recursive: true });
      const lines = entries
        .map((entry) => {
          const at = new Date().toISOString();
          try {
            return JSON.stringify(isRecord(entry) ? { at, ...entry } : { at, raw: String(entry) });
          } catch {
            return JSON.stringify({ at, raw: String(entry) });
          }
        })
        .join("\n");
      await appendFile(target, `${lines}\n`, "utf8");
    } catch (error) {
      return jsonResponse({ ok: false, reason: error instanceof Error ? error.message : String(error) }, 500);
    }
    return jsonResponse({ ok: true, count: entries.length });
  });

  addRoute(routes, "GET", "/dev/log", "none", async () => {
    const target = resolveDevLogPath();
    if (!target) {
      return jsonResponse({ ok: false, reason: "dev_log_disabled" });
    }
    return jsonResponse({ ok: true, path: target });
  });

  addRoute(routes, "GET", "/w/:id/status", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    return jsonResponse({
      ok: true,
      version: serverVersion,
      opencodeVersion,
      uptimeMs: Date.now() - config.startedAt,
      readOnly: config.readOnly,
      approval: config.approval,
      corsOrigins: config.corsOrigins,
      workspaceCount: 1,
      activeWorkspaceId: workspace.id,
      workspace: serializeWorkspace(workspace),
      authorizedRoots: config.authorizedRoots,
      server: {
        host: config.host,
        port: config.port,
        configPath: config.configPath ?? null,
      },
      tokenSource: {
        client: config.tokenSource,
        host: config.hostTokenSource,
      },
    });
  });

  addRoute(routes, "GET", "/w/:id/capabilities", "client", async () => {
    return jsonResponse(buildCapabilities(config));
  });

  addRoute(routes, "GET", "/w/:id/workspaces", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    return jsonResponse({ items: [serializeWorkspace(workspace)], activeId: workspace.id });
  });

  addRoute(routes, "GET", "/status", "client", async () => {
    const active = config.workspaces[0];
    return jsonResponse({
      ok: true,
      version: serverVersion,
      opencodeVersion,
      uptimeMs: Date.now() - config.startedAt,
      readOnly: config.readOnly,
      approval: config.approval,
      corsOrigins: config.corsOrigins,
      workspaceCount: config.workspaces.length,
      activeWorkspaceId: active?.id ?? null,
      workspace: active ? serializeWorkspace(active) : null,
      authorizedRoots: config.authorizedRoots,
      server: {
        host: config.host,
        port: config.port,
        configPath: config.configPath ?? null,
      },
      tokenSource: {
        client: config.tokenSource,
        host: config.hostTokenSource,
      },
    });
  });

  addRoute(routes, "GET", "/disk-space", "client", async () => {
    return jsonResponse(await readDiskSpace(runtimeStorageDir(config)));
  });

  addRoute(routes, "GET", "/runtime/versions", "client", async () => {
    const snapshot = await fetchRuntimeControl("/runtime/versions");
    return jsonResponse(snapshot);
  });

  addRoute(routes, "POST", "/runtime/upgrade", "host", async (ctx) => {
    const body = await readJsonBody(ctx.request);
    const result = await fetchRuntimeControl("/runtime/upgrade", { method: "POST", body });
    return jsonResponse(result, 202);
  });

  addRoute(routes, "GET", "/w/:id/runtime/versions", "client", async () => {
    const snapshot = await fetchRuntimeControl("/runtime/versions");
    return jsonResponse(snapshot);
  });

  addRoute(routes, "POST", "/w/:id/runtime/upgrade", "host", async (ctx) => {
    const body = await readJsonBody(ctx.request);
    const result = await fetchRuntimeControl("/runtime/upgrade", { method: "POST", body });
    return jsonResponse(result, 202);
  });

  addRoute(routes, "GET", "/whoami", "client", async (ctx) => {
    return jsonResponse({ ok: true, actor: ctx.actor ?? null });
  });

  addRoute(routes, "GET", "/capabilities", "client", async () => {
    return jsonResponse(buildCapabilities(config));
  });

  addRoute(routes, "GET", "/experimental/connect/state", "client", async (ctx) => {
    return jsonResponse({
      ok: true,
      schemaVersion: 1,
      ...(await getConnectSnapshot(config, { ...connectSnapshotBaseOptions, ...connectSnapshotOptionsFromQuery(ctx.url) })),
    });
  });

  addRoute(routes, "GET", "/experimental/connect/agents", "client", async () => {
    return jsonResponse(await readOpenWorkConnectAgents(config));
  });

  addRoute(routes, "GET", "/experimental/connect/skills", "client", async (ctx) => {
    const force = ctx.url.searchParams.get("force") === "1";
    const { skills, delivery } = await readOpenWorkConnectSkillIndex(config, undefined, { force });
    return jsonResponse({
      ok: true,
      schemaVersion: 1,
      skills,
      ...(delivery ? { delivery } : {}),
      instruction: renderOpenWorkConnectSkillInstruction(skills),
    });
  });

  addRoute(routes, "POST", "/experimental/connect/skills/read", "client", async (ctx) => {
    const body = await readJsonBody(ctx.request);
    const validUrl = (url: unknown): url is string => typeof url === "string" && url.startsWith("skill://") && url.length <= 2_048;
    if (Array.isArray(body.urls)) {
      if (body.urls.length === 0 || body.urls.length > 150 || !body.urls.every(validUrl)) {
        return jsonResponse({ ok: false, reason: "invalid_url" }, 400);
      }
      const contents = await readOpenWorkConnectSkillContents(config, body.urls, { use: body.use === true });
      return jsonResponse({ ok: true, contents: Object.fromEntries(contents) });
    }
    if (!validUrl(body.url)) {
      return jsonResponse({ ok: false, reason: "invalid_url" }, 400);
    }
    const content = await readOpenWorkConnectSkillContent(config, body.url);
    if (content === null) return jsonResponse({ ok: false, reason: "unavailable" }, 404);
    return jsonResponse({ ok: true, content });
  });

  addRoute(routes, "POST", "/experimental/connect/skills/folder", "client", async (ctx) => {
    const body = await readJsonBody(ctx.request);
    if (typeof body.url !== "string" || !body.url.startsWith("skill://") || !body.url.endsWith("/SKILL.md") || body.url.length > 2_048) {
      return jsonResponse({ ok: false, reason: "invalid_url" }, 400);
    }
    const url = body.url;
    const skill = (await readOpenWorkConnectSkillIndex(config)).skills.find((entry) => entry.url === url);
    if (!skill?.digest || skill.setup || !skill.files?.length) return jsonResponse({ ok: false, reason: "unavailable" }, 404);
    const path = await ensureCloudSkillFolder({
      root: cloudSkillFoldersRoot(config),
      spec: { name: skill.name, digest: skill.digest, files: skill.files },
      read: () => readOpenWorkConnectSkillSource(config, url),
    }).catch(() => null);
    if (!path) return jsonResponse({ ok: false, reason: "unavailable" }, 404);
    return jsonResponse({ ok: true, path });
  });

  const hostExecutionAllowed = () => managedDesktopPolicy(config).assertHostExecution().then(() => true, () => false);

  addRoute(routes, "GET", "/experimental/mcp-skills", "client", async (_ctx) => {
    return jsonResponse({ ok: true, ...(await readMcpServerSkillCatalog(config, { hostAllowed: hostExecutionAllowed })) });
  });

  addRoute(routes, "POST", "/experimental/mcp-skills/read", "client", async (ctx) => {
    const body = await readJsonBody(ctx.request);
    if (typeof body.id !== "string" || !body.id.startsWith(MCP_SERVER_SKILL_ID_PREFIX) || body.id.length > 256) {
      return jsonResponse({ ok: false, reason: "invalid_id" }, 400);
    }
    const content = await readMcpServerSkillContent(config, body.id, { hostAllowed: hostExecutionAllowed });
    return jsonResponse(content === null ? { ok: false, reason: "unavailable" } : { ok: true, content });
  });

  addRoute(routes, "GET", "/experimental/connect/automations", "client", async (_ctx) => {
    const index = await readOpenWorkAutomationCatalog(config);
    return jsonResponse({
      ok: true,
      schemaVersion: 1,
      index,
      instruction: renderOpenWorkAutomationInstruction(index),
    });
  });

  addRoute(routes, "PUT", "/experimental/connect/state", "host", async (ctx) => {
    ensureWritable(config);
    const body = await readJsonBody(ctx.request);
    if (typeof body.connectEnabled !== "boolean" || Object.keys(body).some((key) => key !== "connectEnabled")) {
      throw new ApiError(400, "invalid_payload", "connectEnabled must be a boolean");
    }
    await writeConnectState(config, { connectEnabled: body.connectEnabled });
    return jsonResponse({ ok: true, schemaVersion: 1, ...(await getConnectSnapshot(config, connectSnapshotBaseOptions)) });
  });

  const actions = createExperimentalExtensionActions(
    installed.get("server.extensionAction", config.extensionActions), installed.get("models.image", config.imageProviders), config.imageMeter,
  );
  const admitAction = createActionAdmission({
    policies: installed.get("extensions.call", config.extensionActionAccess?.policies),
    confirm: config.extensionActionAccess?.confirm,
  }, actions.has);
  addRoute(routes, "GET", "/experimental/extensions/actions", "client", async (ctx) => {
    const extensionId = ctx.url.searchParams.get("extensionId") ?? "";
    return jsonResponse({
      ok: true,
      schemaVersion: 1,
      actions: actions.list(extensionId),
    });
  });

  addRoute(routes, "POST", "/experimental/extensions/call", "client", async (ctx) => {
    if (ctx.actor?.scope === "viewer") {
      throw new ApiError(403, "forbidden", "Viewer tokens cannot call extension actions");
    }
    const approvedDriveFile = takeApprovedDriveUpload(ctx.request);
    if (approvedDriveFile) ensureWritable(config);
    const approvedInChat = takeFileSendApproved(ctx.request);
    const body = await readJsonBody(ctx.request);
    if (optionalTrimmedString(body.extensionId) === "google-workspace") {
      const snapshot = await getConnectSnapshot(config, { ...connectSnapshotBaseOptions, ...connectSnapshotOptionsFromBody(body) });
      return jsonResponse(googleWorkspaceCloudRequired(snapshot.cloudHealth));
    }
    return jsonResponse(await admitAction(ctx, body, recheck =>
      actions.call(config, env, body, undefined, ctx.request.signal, approvedDriveFile, approvedInChat, {
        actor: ctx.actor, tokens: ctx.tokens, approvals: ctx.approvals, recheck,
      })));
  });

  addRoute(routes, "POST", "/experimental/drive-files/call", "client", async (ctx) => {
    if (ctx.actor?.scope === "viewer") {
      throw new ApiError(403, "forbidden", "Viewer tokens cannot call Drive file actions");
    }
    const body = await readJsonBody(ctx.request);
    const action = typeof body.action === "string" ? body.action : "";
    const args = isRecord(body.args) ? body.args : {};
    const context = isRecord(body.context) ? body.context : {};
    if (action === "drive_push_file" || action === "drive_pull_file") ensureWritable(config);
    const approvedInChat = takeFileSendApproved(ctx.request) && action === "drive_push_file";
    const result = await callDriveFileAction(config, action, args, context, { signal: ctx.request.signal, ...(approvedInChat ? { approvedInChat } : {}) });
    if (!result) throw new ApiError(404, "extension_action_not_found", "Drive file action not found");
    return jsonResponse(result);
  });

  addRoute(routes, "GET", "/workspaces", "client", async () => {
    const active = config.workspaces[0] ?? null;
    const items = config.workspaces.map(serializeWorkspace);
    return jsonResponse({ items, workspaces: items, activeId: active?.id ?? null });
  });

  addRoute(routes, "GET", "/tokens", "host", async () => {
    const items = await tokens.list();
    return jsonResponse({ items });
  });

  addRoute(routes, "POST", "/tokens", "host", async (ctx) => {
    ensureWritable(config);
    const body = await readJsonBody(ctx.request);
    const scopeRaw = typeof body.scope === "string" ? body.scope.trim() : "";
    const scope = scopeRaw === "owner" || scopeRaw === "collaborator" || scopeRaw === "viewer" ? scopeRaw : null;
    if (!scope) {
      throw new ApiError(400, "invalid_scope", "Token scope must be owner, collaborator, or viewer");
    }
    const label = typeof body.label === "string" ? body.label.trim() : undefined;
    const issued = await tokens.create(scope, { label });
    return jsonResponse(issued, 201);
  });

  addRoute(routes, "DELETE", "/tokens/:id", "host", async (ctx) => {
    ensureWritable(config);
    const ok = await tokens.revoke(ctx.params.id);
    if (!ok) {
      throw new ApiError(404, "token_not_found", "Token not found");
    }
    return jsonResponse({ ok: true });
  });

  function rethrowEnvStoreReadError(error: unknown): never {
    if (error instanceof EnvStoreReadError) {
      throw new ApiError(
        409,
        error.code,
        "Environment variable store is invalid. Fix or remove the local env file before editing.",
      );
    }
    throw error;
  }

  addRoute(routes, "GET", "/env", "host-token", async (ctx) => {
    const includeValues = parseOptionalBoolean(ctx.url.searchParams.get("includeValues"), "includeValues") ?? true;
    const items = await env.list().catch(rethrowEnvStoreReadError);
    return jsonResponse({
      items: items.map((item) => ({
        key: item.key,
        updatedAt: item.updatedAt,
        hasValue: item.value.length > 0,
        ...(includeValues ? { value: item.value } : {}),
      })),
    });
  });

  addRoute(routes, "GET", "/env/keys", "host-token", async () => {
    const items = await env.list().catch(rethrowEnvStoreReadError);
    return jsonResponse({ keys: items.map((item) => item.key) });
  });

  function envRuntimeKeyFromUrl(url: URL): string {
    return url.searchParams.get("runtimeKey")?.trim() || "default";
  }

  addRoute(routes, "GET", "/env/status", "host-token", async (ctx) => {
    const runtimeKey = envRuntimeKeyFromUrl(ctx.url);
    return jsonResponse({ runtimeKey, pendingChanges: envPendingChangesByRuntime.get(runtimeKey) === true });
  });

  addRoute(routes, "PUT", "/env/status", "host-token", async (ctx) => {
    const body = await readJsonBody(ctx.request);
    const runtimeKey = typeof body.runtimeKey === "string" && body.runtimeKey.trim()
      ? body.runtimeKey.trim()
      : "default";
    const pendingChanges = body.pendingChanges === true;
    if (pendingChanges) {
      envPendingChangesByRuntime.set(runtimeKey, true);
    } else {
      envPendingChangesByRuntime.delete(runtimeKey);
    }
    return jsonResponse({ runtimeKey, pendingChanges });
  });

  addRoute(routes, "GET", "/env/:key", "host-token", async (ctx) => {
    const key = ctx.params.key;
    if (!isValidEnvKey(key)) {
      throw new ApiError(400, "invalid_env_key", "Invalid environment variable name");
    }
    const item = (await env.list().catch(rethrowEnvStoreReadError)).find((entry) => entry.key === key);
    if (!item) {
      throw new ApiError(404, "env_not_found", "Environment variable not found");
    }
    return jsonResponse({
      item: {
        key: item.key,
        updatedAt: item.updatedAt,
        hasValue: item.value.length > 0,
        value: item.value,
      },
    });
  });

  addRoute(routes, "PUT", "/env", "host-token", async (ctx) => {
    ensureWritable(config);
    const body = await readJsonBody(ctx.request);
    const rawEntries = Array.isArray(body.entries)
      ? body.entries
      : [{ key: body.key, value: body.value }];
    const entries: Array<{ key: string; value: string }> = [];
    for (const raw of rawEntries) {
      if (!isRecord(raw)) {
        throw new ApiError(400, "invalid_entry", "Each entry must be an object");
      }
      const key = typeof raw.key === "string" ? raw.key.trim() : "";
      const value = typeof raw.value === "string" ? raw.value : "";
      if (!isValidEnvKey(key)) {
        throw new ApiError(400, "invalid_env_key", "Invalid environment variable name");
      }
      entries.push({ key, value });
    }
    if (entries.length === 0) {
      throw new ApiError(400, "no_entries", "No entries provided");
    }
    try {
      await env.upsertMany(entries);
    } catch (error) {
      if (error instanceof EnvStoreReadError) {
        rethrowEnvStoreReadError(error);
      }
      if (error instanceof InvalidEnvKeyError) {
        throw new ApiError(
          400,
          error.code,
          error.code === "reserved_env_key"
            ? "Environment variable name is reserved for OpenWork internals"
            : "Invalid environment variable name",
        );
      }
      throw error;
    }
    const authResult = await syncManagedProviderAuth({ config, env, logger: managedProviderAuthLogger }).catch(() => undefined);
    if (authResult && (authResult.delivered.length > 0 || authResult.removed.length > 0)) {
      await onManagedProviderAuthChanged?.(authResult).catch(() => undefined);
    }
    return jsonResponse({ ok: true, count: entries.length });
  });

  addRoute(routes, "DELETE", "/env/:key", "host-token", async (ctx) => {
    ensureWritable(config);
    const key = ctx.params.key;
    if (!isValidEnvKey(key)) {
      throw new ApiError(400, "invalid_env_key", "Invalid environment variable name");
    }
    const removed = await env.delete(key).catch(rethrowEnvStoreReadError);
    if (!removed) {
      throw new ApiError(404, "env_not_found", "Environment variable not found");
    }
    return jsonResponse({ ok: true });
  });

}
