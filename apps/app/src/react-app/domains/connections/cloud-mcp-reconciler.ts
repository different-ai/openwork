import {
  type DenMcpToken,
  type DenMcpTokenMintContext,
  resolveCloudMcpResourceUrl,
} from "../../../app/lib/den";
import type {
  OpenworkCloudMcpEngineRefresh,
  OpenworkCloudMcpEngineRefreshResult,
  OpenworkCloudMcpFailure,
  OpenworkCloudMcpHealth,
  OpenworkCloudMcpProviderModelContext,
  OpenworkCloudMcpReconcilePayload,
} from "../../../app/lib/openwork-server";
import {
  CLOUD_MCP_SERVER_NAME,
  clearCloudMcpScopedMetadata,
  clearCloudMcpUnhealthyRemintAttempt,
  clearCloudMcpUserState,
  getCloudMcpScopeKey,
  isCloudMcpSyncMarkerFresh,
  normalizeCloudMcpScope,
  readCloudMcpSyncMarker,
  readCloudMcpUnhealthyRemintAttempt,
  readCloudMcpUserState,
  writeCloudMcpSyncMarker,
  writeCloudMcpUnhealthyRemintAttempt,
  writeCloudMcpUserState,
  type CloudMcpScope,
  type CloudMcpUserState,
} from "./cloud-mcp-user-state";
import { markCloudCredentialRefreshed } from "./cloud-credential-revision";
import { t } from "@/i18n";

export const OPENWORK_CLOUD_EXPECTED_TOOLS = [
  "openwork-cloud_search_capabilities",
  "openwork-cloud_execute_capability",
];

export type CloudMcpClient = {
  baseUrl: string;
  getOpenworkCloudMcpHealth: (
    workspaceId: string,
    providerModel?: OpenworkCloudMcpProviderModelContext,
    options?: { probe?: boolean },
  ) => Promise<OpenworkCloudMcpHealth>;
  reconcileOpenworkCloudMcp: (
    workspaceId: string,
    payload: OpenworkCloudMcpReconcilePayload,
  ) => Promise<OpenworkCloudMcpHealth>;
  refreshOpenworkCloudMcpCatalog?: (
    workspaceId: string,
    providerModel?: OpenworkCloudMcpProviderModelContext,
  ) => Promise<OpenworkCloudMcpHealth>;
  refreshOpenworkCloudMcpEngine?: (
    workspaceId: string,
    payload?: { provider?: string; model?: string; trigger?: string },
  ) => Promise<OpenworkCloudMcpEngineRefreshResult>;
};

export type CloudMcpOperationContext = CloudMcpScope & {
  denAuthToken: string | null;
  orgSlug?: string | null;
  orgName?: string | null;
  fallbackUrl?: string | null;
  providerModel?: OpenworkCloudMcpProviderModelContext;
  connectCatalogEnabled?: boolean;
  trigger?: string;
};

export type CloudMcpOperationMode = "health" | "repair";

export type CloudMcpOperationResult = {
  status: "checked" | "ready" | "repaired" | "unchanged" | "skipped" | "failed";
  health: OpenworkCloudMcpHealth | null;
  skippedReason?: "signed_out" | "missing_org" | "missing_workspace" | "disabled" | "deduped" | "mint_failed";
  attempts: number;
  markerWritten: boolean;
  reminted: boolean;
};

export type CloudMcpMainStatus = "ready" | "connecting" | "disabled" | "degraded" | "signed_out";

export type CloudMcpDisplaySummary = {
  status: CloudMcpMainStatus;
  statusLabel: string;
  tone: "ready" | "warning" | "neutral" | "error";
  stageLabel: string;
  recommendedAction: string;
};

type MintCloudMcpToken = (context: DenMcpTokenMintContext) => Promise<DenMcpToken | null>;

type CloudMcpReconcilerInput = {
  mode: CloudMcpOperationMode;
  client: CloudMcpClient;
  context: CloudMcpOperationContext;
  mintToken: MintCloudMcpToken;
  force?: boolean;
  refreshMarginMs: number;
  now?: number;
  configuredEnabled?: boolean | null;
  probe?: boolean;
};

type OpenCodeDisconnectClient = {
  mcp: {
    disconnect: (input: { directory: string; name: string }) => Promise<unknown>;
  };
};

type CleanupClient = {
  baseUrl: string;
  removeMcp: (workspaceId: string, name: string) => Promise<unknown>;
};

const repairInFlight = new Map<string, Promise<CloudMcpOperationResult>>();
const APP_HOST_AUTHORIZATION_RETRY_MS = 60 * 60 * 1_000;

const APP_VERSION = String(import.meta.env.VITE_OPENWORK_APP_VERSION ?? "").trim();
const APP_BUILD_SHA = String(import.meta.env.VITE_OPENWORK_BUILD_SHA ?? import.meta.env.VITE_OPENWORK_GIT_SHA ?? "").trim();

function normalizeCode(code: string | null | undefined): string {
  return code?.trim().toLowerCase().replace(/[-.]/g, "_") ?? "";
}

function isProviderProjectionFailure(failure?: OpenworkCloudMcpFailure | null): boolean {
  if (!failure) return false;
  if (failure.stage === "provider_projection") return true;
  const code = normalizeCode(failure.code);
  if (
    code === "provider_tool_projection_missing" ||
    code === "provider_projection_missing" ||
    code === "provider_projection_unavailable"
  ) {
    return true;
  }
  return code.includes("provider_projection") || code.includes("provider_tool_projection");
}

function normalizedContextScope(context: CloudMcpOperationContext): CloudMcpScope | null {
  return normalizeCloudMcpScope({
    denBaseUrl: context.denBaseUrl,
    serverBaseUrl: context.serverBaseUrl,
    orgId: context.orgId,
    workspaceId: context.workspaceId,
  });
}

function tokenMetadata(token: DenMcpToken): Record<string, string | number | boolean | null> {
  return {
    organizationId: token.organizationId,
    expiresAt: token.expiresAt,
    resource: token.resource,
    scopes: token.scopes.join(" "),
  };
}

function orgMetadata(context: CloudMcpOperationContext): Record<string, string | number | boolean | null> {
  return {
    id: context.orgId.trim(),
    slug: context.orgSlug?.trim() || null,
    name: context.orgName?.trim() || null,
  };
}

function appMetadata(): Record<string, string | number | boolean | null> | undefined {
  const metadata: Record<string, string | number | boolean | null> = {};
  if (APP_VERSION) metadata.version = APP_VERSION;
  if (APP_BUILD_SHA) metadata.buildSha = APP_BUILD_SHA;
  return Object.keys(metadata).length ? metadata : undefined;
}

function resolveMcpUrl(token: DenMcpToken, fallbackUrl?: string | null): string | null {
  const healedResource = resolveCloudMcpResourceUrl(token.resource);
  if (healedResource) return `${healedResource}/agent`;
  const fallback = fallbackUrl?.trim() ?? "";
  return fallback || null;
}

export function buildOpenworkCloudMcpReconcilePayload(input: {
  context: CloudMcpOperationContext;
  token: DenMcpToken;
}): OpenworkCloudMcpReconcilePayload | null {
  const workspaceId = input.context.workspaceId.trim();
  const url = resolveMcpUrl(input.token, input.context.fallbackUrl);
  if (!workspaceId || !url) return null;
  const app = appMetadata();
  return {
    workspaceId,
    name: CLOUD_MCP_SERVER_NAME,
    config: {
      type: "remote",
      enabled: true,
      url,
      headers: { Authorization: `Bearer ${input.token.token}` },
      oauth: false,
    },
    ...(input.token.appHostToken
      ? { appHostAuthorization: `Bearer ${input.token.appHostToken}` }
      : {}),
    tokenMetadata: tokenMetadata(input.token),
    org: orgMetadata(input.context),
    ...(app ? { app, appVersion: typeof app.version === "string" ? app.version : undefined, buildSha: typeof app.buildSha === "string" ? app.buildSha : undefined } : {}),
    connectCatalogEnabled: input.context.connectCatalogEnabled ?? true,
    trigger: input.context.trigger ?? "desktop-repair",
    ...(input.context.providerModel ? {
      provider: input.context.providerModel.provider,
      model: input.context.providerModel.model,
    } : {}),
  };
}

export function isCloudMcpAuthTokenFailureCode(code: string | null | undefined): boolean {
  const normalized = normalizeCode(code);
  if (!normalized) return false;
  if (
    normalized.includes("membership") ||
    normalized.includes("scope") ||
    normalized.includes("policy") ||
    normalized.includes("forbidden") ||
    normalized.includes("resource") ||
    normalized.includes("not_found") ||
    normalized.includes("client_registration")
  ) {
    return false;
  }
  return normalized === "openwork_cloud_auth_required" ||
    normalized === "openwork_cloud_auth_invalid" ||
    normalized === "openwork_cloud_token_expired" ||
    normalized === "invalid_mcp_token" ||
    normalized === "missing_mcp_token" ||
    normalized.includes("invalid_token") ||
    normalized.includes("unauthorized") ||
    normalized.includes("expired") ||
    normalized.includes("auth");
}

export function isCloudMcpAuthTokenFailure(failure: Pick<OpenworkCloudMcpFailure, "code" | "aliases"> | null | undefined): boolean {
  if (!failure) return false;
  if (isCloudMcpAuthTokenFailureCode(failure.code)) return true;
  return (failure.aliases ?? []).some((alias) => isCloudMcpAuthTokenFailureCode(alias));
}

function shouldSkipForPrerequisite(input: CloudMcpReconcilerInput, scope: CloudMcpScope): CloudMcpOperationResult | null {
  if (!scope.workspaceId) return { status: "skipped", health: null, skippedReason: "missing_workspace", attempts: 0, markerWritten: false, reminted: false };
  if (input.mode === "health") return null;
  if (!input.context.denAuthToken?.trim()) return { status: "skipped", health: null, skippedReason: "signed_out", attempts: 0, markerWritten: false, reminted: false };
  if (!scope.orgId) return { status: "skipped", health: null, skippedReason: "missing_org", attempts: 0, markerWritten: false, reminted: false };
  if (input.configuredEnabled === false) {
    return { status: "skipped", health: null, skippedReason: "disabled", attempts: 0, markerWritten: false, reminted: false };
  }
  if (input.configuredEnabled !== true && readCloudMcpUserState(scope) !== null) {
    return { status: "skipped", health: null, skippedReason: "disabled", attempts: 0, markerWritten: false, reminted: false };
  }
  return null;
}

function usableForOrganization(
  health: OpenworkCloudMcpHealth | null,
  scope: CloudMcpScope,
): health is OpenworkCloudMcpHealth {
  if (!health?.usable) return false;
  const organizationId = health.desired.token.metadata.organizationId ?? health.desired.org?.id;
  return typeof organizationId !== "string" || !organizationId.trim() || organizationId.trim() === scope.orgId;
}

function writeUsableMarker(input: {
  health: OpenworkCloudMcpHealth | null;
  scope: CloudMcpScope;
  expiresAt: string | null;
  lastRealProbeAt?: number;
}): boolean {
  if (!usableForOrganization(input.health, input.scope) || !input.expiresAt) return false;
  writeCloudMcpSyncMarker({
    ...input.scope,
    expiresAt: input.expiresAt,
    ...(input.lastRealProbeAt !== undefined ? { lastRealProbeAt: input.lastRealProbeAt } : {}),
  });
  return true;
}

async function probeHealth(input: CloudMcpReconcilerInput, scope: CloudMcpScope, options?: { writeFreshnessMarker?: boolean }): Promise<CloudMcpOperationResult> {
  const health = await input.client.getOpenworkCloudMcpHealth(
    scope.workspaceId,
    input.context.providerModel,
    input.probe ? { probe: true } : undefined,
  );
  const marker = options?.writeFreshnessMarker ? readCloudMcpSyncMarker(scope) : null;
  const desiredExpiresAt = typeof health.desired.token.metadata.expiresAt === "string"
    ? health.desired.token.metadata.expiresAt
    : null;
  const markerWritten = options?.writeFreshnessMarker === true
    ? writeUsableMarker({
      health,
      scope,
      expiresAt: desiredExpiresAt ?? marker?.expiresAt ?? null,
      ...(input.probe ? { lastRealProbeAt: input.now ?? Date.now() } : {}),
    })
    : false;
  return {
    status: health.usable ? "ready" : "checked",
    health,
    attempts: 0,
    markerWritten,
    reminted: false,
  };
}

async function mintAndPost(input: CloudMcpReconcilerInput, scope: CloudMcpScope): Promise<{ health: OpenworkCloudMcpHealth | null; token: DenMcpToken | null }> {
  const token = await input.mintToken({
    baseUrl: scope.denBaseUrl,
    authToken: input.context.denAuthToken,
    orgId: scope.orgId,
  });
  if (!token) return { health: null, token: null };
  const payload = buildOpenworkCloudMcpReconcilePayload({ context: { ...input.context, ...scope }, token });
  if (!payload) return { health: null, token };
  return {
    health: await input.client.reconcileOpenworkCloudMcp(scope.workspaceId, payload),
    token,
  };
}

function needsAppHostAuthorizationRepair(health: OpenworkCloudMcpHealth, scope: CloudMcpScope, now: number): boolean {
  if (health.appHostAuthorizationReady !== false) return false;
  const attempt = readCloudMcpUnhealthyRemintAttempt(scope);
  if (!attempt) return true;
  const elapsed = now - attempt.attemptedAt;
  return elapsed < 0 || elapsed >= APP_HOST_AUTHORIZATION_RETRY_MS;
}

async function refreshHealthyCloudCatalog(
  input: CloudMcpReconcilerInput,
  scope: CloudMcpScope,
  result: CloudMcpOperationResult,
): Promise<CloudMcpOperationResult> {
  if (result.health?.appHostAuthorizationReady !== true || !input.client.refreshOpenworkCloudMcpCatalog) return result;
  const health = await input.client.refreshOpenworkCloudMcpCatalog(scope.workspaceId, input.context.providerModel);
  const refreshed = health.connectCatalogDiagnostic === "ready" || health.connectCatalogDiagnostic === "empty";
  return { ...result, health, status: !health.usable ? "failed" : refreshed ? "repaired" : "unchanged" };
}

async function repairCloudMcp(input: CloudMcpReconcilerInput, scope: CloudMcpScope): Promise<CloudMcpOperationResult> {
  const now = input.now ?? Date.now();
  let appHostOnlyHealth: OpenworkCloudMcpHealth | null = null;
  if (!input.force) {
    const healthResult = await probeHealth(input, scope, { writeFreshnessMarker: true });
    if (healthResult.health?.appHostAuthorizationReady === true) clearCloudMcpUnhealthyRemintAttempt(scope);
    if (usableForOrganization(healthResult.health, scope) && !needsAppHostAuthorizationRepair(healthResult.health, scope, now)) {
      return refreshHealthyCloudCatalog(input, scope, { ...healthResult, status: "unchanged" });
    }
    if (usableForOrganization(healthResult.health, scope)) appHostOnlyHealth = healthResult.health;
  }

  const marker = readCloudMcpSyncMarker(scope);
  if (!input.force && input.probe && marker && isCloudMcpSyncMarkerFresh({
    expiresAt: marker.expiresAt,
    now,
    refreshMarginMs: input.refreshMarginMs,
  })) {
    const health = await input.client.getOpenworkCloudMcpHealth(scope.workspaceId, input.context.providerModel);
    if (usableForOrganization(health, scope) && !needsAppHostAuthorizationRepair(health, scope, now)) {
      return refreshHealthyCloudCatalog(input, scope, { status: "unchanged", health, attempts: 0, markerWritten: false, reminted: false });
    }
    appHostOnlyHealth = usableForOrganization(health, scope) ? health : null;
  }

  const deferAppHostRepair = (): CloudMcpOperationResult => {
    writeCloudMcpUnhealthyRemintAttempt({ ...scope, attemptedAt: now });
    return { status: "failed", health: appHostOnlyHealth, attempts: 1, markerWritten: false, reminted: false };
  };
  let first: Awaited<ReturnType<typeof mintAndPost>>;
  try {
    first = await mintAndPost(input, scope);
  } catch (error) {
    if (!appHostOnlyHealth) throw error;
    return deferAppHostRepair();
  }
  if (!first.token) {
    if (appHostOnlyHealth) return deferAppHostRepair();
    return { status: "skipped", health: null, skippedReason: "mint_failed", attempts: 1, markerWritten: false, reminted: false };
  }

  let attempts = 1;
  let health = first.health;
  let token = first.token;
  let reminted = false;
  if (isCloudMcpAuthTokenFailure(health?.firstFailure)) {
    const second = await mintAndPost(input, scope);
    attempts += 1;
    reminted = true;
    if (second.token) token = second.token;
    if (second.health) health = second.health;
  }

  if (health?.appHostAuthorizationReady === false) {
    writeCloudMcpUnhealthyRemintAttempt({ ...scope, attemptedAt: now });
  } else if (health?.appHostAuthorizationReady === true) {
    clearCloudMcpUnhealthyRemintAttempt(scope);
  }
  const markerWritten = writeUsableMarker({ health, scope, expiresAt: token.expiresAt, lastRealProbeAt: now });
  const repaired = health?.usable === true && health.appHostAuthorizationReady !== false;
  if (repaired) markCloudCredentialRefreshed(scope);
  return {
    status: repaired ? "repaired" : "failed",
    health,
    attempts,
    markerWritten,
    reminted,
  };
}

export async function runOpenworkCloudMcpReconciler(input: CloudMcpReconcilerInput): Promise<CloudMcpOperationResult> {
  const scope = normalizedContextScope(input.context);
  if (!scope) return { status: "skipped", health: null, skippedReason: "missing_workspace", attempts: 0, markerWritten: false, reminted: false };
  const prerequisite = shouldSkipForPrerequisite(input, scope);
  if (prerequisite) return prerequisite;

  if (input.mode === "health") return probeHealth(input, scope);

  const scopeKey = getCloudMcpScopeKey(scope);
  if (!scopeKey) return { status: "skipped", health: null, skippedReason: "missing_workspace", attempts: 0, markerWritten: false, reminted: false };
  const existing = repairInFlight.get(scopeKey);
  if (existing) return existing;
  const task = repairCloudMcp(input, scope).finally(() => {
    repairInFlight.delete(scopeKey);
  });
  repairInFlight.set(scopeKey, task);
  return task;
}

export type CloudMcpEngineRefreshRunResult = {
  status: "refreshed" | "failed" | "skipped";
  skippedReason?: "missing_workspace" | "unsupported";
  health: OpenworkCloudMcpHealth | null;
  refresh: OpenworkCloudMcpEngineRefresh | null;
};

const engineRefreshInFlight = new Map<string, Promise<CloudMcpEngineRefreshRunResult>>();

export async function runOpenworkCloudMcpEngineRefresh(input: {
  client: CloudMcpClient;
  context: CloudMcpOperationContext;
}): Promise<CloudMcpEngineRefreshRunResult> {
  const scope = normalizedContextScope(input.context);
  if (!scope?.workspaceId) {
    return { status: "skipped", skippedReason: "missing_workspace", health: null, refresh: null };
  }
  const refreshEngine = input.client.refreshOpenworkCloudMcpEngine;
  if (!refreshEngine) {
    return { status: "skipped", skippedReason: "unsupported", health: null, refresh: null };
  }
  const scopeKey = getCloudMcpScopeKey(scope);
  if (!scopeKey) {
    return { status: "skipped", skippedReason: "missing_workspace", health: null, refresh: null };
  }
  const existing = engineRefreshInFlight.get(scopeKey);
  if (existing) return existing;
  const task = (async (): Promise<CloudMcpEngineRefreshRunResult> => {
    const providerModel = input.context.providerModel;
    const result = await refreshEngine(scope.workspaceId, {
      ...(providerModel ? { provider: providerModel.provider, model: providerModel.model } : {}),
      trigger: input.context.trigger ?? "desktop-engine-refresh",
    });
    return {
      status: result.health.usable ? "refreshed" : "failed",
      health: result.health,
      refresh: result.refresh,
    };
  })().finally(() => {
    engineRefreshInFlight.delete(scopeKey);
  });
  engineRefreshInFlight.set(scopeKey, task);
  return task;
}

export function cloudMcpFailureStageLabel(input: {
  signedIn: boolean;
  orgSelected: boolean;
  userState?: CloudMcpUserState | null;
  health?: OpenworkCloudMcpHealth | null;
}): string {
  if (!input.signedIn) return t("connections.sign_in_required");
  if (!input.orgSelected) return t("common.select_an_organization");
  if (input.userState) return t("connections.agent_access_disabled");
  const code = normalizeCode(input.health?.firstFailure?.code);
  if (!code) return input.health?.usableByCurrentModel === null ? t("connections.current_model_access_not_checked") : t("common.agent_access_ready");
  if (code === "cloud_mcp_disabled" || code === "cloud_disabled") return t("connections.agent_access_disabled");
  if (code === "cloud_desired_missing" || code === "cloud_mcp_missing") return t("connections.couldnt_apply_cloud_access_to_this_workspace");
  if (code.includes("auth") || code.includes("token") || code.includes("unauthorized")) return t("connections.cloud_authentication_expired");
  if (code === "cloud_tools_missing") return t("connections.cloud_endpoint_tools_are_missing");
  if (code === "cloud_status_missing" || code === "cloud_registration_failed") return t("connections.cloud_tools_werent_registered");
  if (isProviderProjectionFailure(input.health?.firstFailure)) return t("connections.current_model_cant_use_cloud_tools");
  if (code.includes("tool_ids") || code.includes("client_registration")) return t("connections.openwork_components_need_updating");
  if (code === "extensions_plugin_missing") return t("connections.agent_instructions_are_out_of_date");
  if (code.includes("unreachable") || code.includes("connection") || code.includes("status_missing")) return t("connections.cloud_connection_unavailable");
  return t("connections.couldnt_apply_cloud_access_to_this_workspace");
}

export function cloudMcpRecommendedAction(input: {
  signedIn: boolean;
  orgSelected: boolean;
  userState?: CloudMcpUserState | null;
  health?: OpenworkCloudMcpHealth | null;
}): string {
  if (!input.signedIn) return t("connections.sign_in_to_openwork_cloud");
  if (!input.orgSelected) return t("common.choose_the_organization_agents_should_use");
  if (input.userState) return t("connections.enable_agent_access_or_use_repair_and");
  const code = normalizeCode(input.health?.firstFailure?.code);
  if (!code) {
    if (input.health?.usableByCurrentModel === null) return t("connections.model_access_was_not_checked_because_no");
    return t("connect.state_ready_action");
  }
  if (code === "cloud_mcp_disabled" || code === "cloud_disabled") return t("connections.enable_agent_access_or_use_repair_and");
  if (code === "cloud_desired_missing" || code === "cloud_mcp_missing") return t("connections.use_repair_and_test_to_apply_agent");
  if (code.includes("auth") || code.includes("token") || code.includes("unauthorized")) return t("connections.use_repair_and_test_to_refresh_cloud");
  if (code.includes("membership")) return t("connections.ask_an_organization_admin_to_grant_access");
  if (code.includes("scope")) return t("connections.reconnect_openwork_cloud_with_the_required");
  if (code.includes("policy") || code.includes("forbidden") || code.includes("resource")) return t("connections.check_organization_policy_and_resource_access");
  if (isProviderProjectionFailure(input.health?.firstFailure)) return t("connections.choose_a_model_that_can_use_openwork");
  if (code.includes("tool_ids") || code.includes("client_registration")) return t("connections.update_openwork_then_retry");
  if (code === "extensions_plugin_missing") return t("connections.reload_the_agent_so_openwork_instructions_are");
  if (code === "cloud_tools_missing") return t("connections.reconnect_openwork_cloud_so_the_endpoint");
  if (code === "cloud_status_missing" || code === "cloud_registration_failed") return t("connections.use_repair_and_test_to_register_the");
  return input.health?.firstFailure?.recommendedAction || t("connections.use_repair_and_test_then_check_advanced");
}

export function cloudMcpDisplaySummary(input: {
  signedIn: boolean;
  orgSelected: boolean;
  connecting: boolean;
  userState?: CloudMcpUserState | null;
  health?: OpenworkCloudMcpHealth | null;
}): CloudMcpDisplaySummary {
  if (input.connecting) {
    return {
      status: "connecting",
      statusLabel: t("status.connecting"),
      tone: "warning",
      stageLabel: t("connections.cloud_connection_unavailable"),
      recommendedAction: t("connections.checking_agent_access_now"),
    };
  }
  if (!input.signedIn) {
    return {
      status: "signed_out",
      statusLabel: t("den.signed_out"),
      tone: "neutral",
      stageLabel: cloudMcpFailureStageLabel(input),
      recommendedAction: cloudMcpRecommendedAction(input),
    };
  }
  const code = normalizeCode(input.health?.firstFailure?.code);
  const configEnabled = input.health?.desired.config?.enabled;
  const disabled = input.userState || code === "cloud_mcp_disabled" || code === "cloud_disabled" || configEnabled === false;
  if (disabled) {
    return {
      status: "disabled",
      statusLabel: t("settings.disabled"),
      tone: "neutral",
      stageLabel: cloudMcpFailureStageLabel(input),
      recommendedAction: cloudMcpRecommendedAction(input),
    };
  }
  if (input.health?.usable) {
    return {
      status: "ready",
      statusLabel: t("connect.row_chip_ready"),
      tone: "ready",
      stageLabel: cloudMcpFailureStageLabel(input),
      recommendedAction: cloudMcpRecommendedAction(input),
    };
  }
  return {
    status: "degraded",
    statusLabel: t("settings.degraded"),
    tone: "error",
    stageLabel: cloudMcpFailureStageLabel(input),
    recommendedAction: cloudMcpRecommendedAction(input),
  };
}

export async function cleanupOpenworkCloudMcpAfterSignOut(input: {
  context: CloudMcpScope;
  openworkClient: CleanupClient | null;
  opencodeClient: OpenCodeDisconnectClient | null;
  directory: string;
}): Promise<void> {
  const scope = normalizeCloudMcpScope(input.context);
  if (scope) clearCloudMcpScopedMetadata(scope);

  await Promise.all([
    input.openworkClient && scope
      ? input.openworkClient.removeMcp(scope.workspaceId, CLOUD_MCP_SERVER_NAME).catch(() => null)
      : Promise.resolve(null),
    input.opencodeClient && input.directory.trim()
      ? input.opencodeClient.mcp.disconnect({ directory: input.directory.trim(), name: CLOUD_MCP_SERVER_NAME }).catch(() => null)
      : Promise.resolve(null),
  ]);
}

export function recordCloudMcpDisabledIntent(scope: CloudMcpScope, state: CloudMcpUserState): void {
  writeCloudMcpUserState(state, scope);
  clearCloudMcpScopedMetadata(scope);
}

export function clearCloudMcpDisabledIntent(scope: CloudMcpScope): void {
  clearCloudMcpUserState(scope);
}
