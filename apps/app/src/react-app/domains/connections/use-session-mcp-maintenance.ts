import { useEffect, useMemo, useState } from "react";

import {
  mintCloudControlMcpToken,
  readDenSettings,
  DenApiError,
  type DenMcpToken,
  type DenSettings,
} from "../../../app/lib/den";
import { recordInspectorEvent } from "../../../app/lib/app-inspector";
import { denSettingsChangedEvent } from "../../../app/lib/den-session-events";
import type { DenAuthStatus } from "../cloud/den-auth-provider";
import {
  isLoopbackOpenworkServerUrl,
  OpenworkServerError,
  type OpenworkCloudMcpFailure,
  type OpenworkCloudMcpHealth,
  type OpenworkCloudMcpProviderModelContext,
  type OpenworkServerClient,
} from "../../../app/lib/openwork-server";
import { unwrap } from "../../../app/lib/opencode";
import type { Client, McpServerEntry, McpStatusMap } from "../../../app/types";
import { attemptSilentMcpReauth } from "./mcp-silent-reauth";
import { recordCloudMcpMaintenanceOutcome } from "./cloud-mcp-maintenance-outcome";
import {
  CLOUD_MCP_SERVER_NAME,
  isCloudMcpSyncMarkerFresh,
  readCloudMcpSyncMarker,
  readCloudMcpUserState,
  type CloudMcpScope,
} from "./cloud-mcp-user-state";
import {
  runOpenworkCloudMcpReconciler,
  type CloudMcpClient,
} from "./cloud-mcp-reconciler";
import { CLOUD_INVENTORY_CHANGED_EVENT } from "./cloud-inventory-cache";

export const SESSION_MCP_MAINTENANCE_INTERVAL_MS = 5 * 60 * 1000;
export const SESSION_MCP_FOCUS_THROTTLE_MS = 2 * 60 * 1000;
export const SESSION_MCP_MAINTENANCE_TIMEOUT_MS = 2 * 60 * 1000;
export const CLOUD_MCP_REFRESH_MARGIN_MS = 24 * 60 * 60 * 1000;
export const CLOUD_MCP_REAL_PROBE_INTERVAL_MS = 30 * 60 * 1000;
export const CLOUD_MCP_MAINTENANCE_RETRY_DELAYS_MS = [1_000, 3_000, 10_000, 30_000, 60_000];

export function shouldProbeCloudMcpHealth(input: {
  scope: CloudMcpScope | null;
  now?: number;
  refreshMarginMs?: number;
  realProbeIntervalMs?: number;
}): boolean {
  if (!input.scope) return true;
  const marker = readCloudMcpSyncMarker(input.scope);
  if (!marker) return true;
  const now = input.now ?? Date.now();
  if (!isCloudMcpSyncMarkerFresh({
    expiresAt: marker.expiresAt,
    now,
    refreshMarginMs: input.refreshMarginMs ?? CLOUD_MCP_REFRESH_MARGIN_MS,
  })) {
    return true;
  }
  if (marker.lastRealProbeAt === undefined) return true;
  const realProbeIntervalMs = input.realProbeIntervalMs ?? CLOUD_MCP_REAL_PROBE_INTERVAL_MS;
  const elapsed = now - marker.lastRealProbeAt;
  return elapsed < 0 || elapsed >= realProbeIntervalMs;
}

export function shouldRunFocusMcpMaintenance(input: {
  lastCompletedAt: number | null;
  lastOutcome: SessionCloudMcpMaintenanceState["status"];
  now?: number;
  throttleMs?: number;
}): boolean {
  if (input.lastOutcome === "failed" || input.lastOutcome === "retrying") return true;
  if (input.lastCompletedAt === null) return true;
  const now = input.now ?? Date.now();
  const throttleMs = input.throttleMs ?? SESSION_MCP_FOCUS_THROTTLE_MS;
  return now - input.lastCompletedAt >= throttleMs;
}

type CloudMcpMaintenanceClient = CloudMcpClient & Pick<OpenworkServerClient, "listMcp">;

const maintenanceInFlight = new Map<string, symbol>();

export type CloudMcpMaintenanceIssue = Pick<
  OpenworkCloudMcpFailure,
  "code" | "stage" | "retryable" | "recommendedAction" | "message"
>;

export type CloudMcpBackgroundSyncResult =
  | {
      outcome: "ready";
      status: "synced" | "unchanged";
      health: OpenworkCloudMcpHealth;
    }
  | {
      outcome: "skipped";
      status: "skipped";
      reason: "signed_out" | "missing_org" | "missing_workspace" | "disabled";
      health: null;
    }
  | {
      outcome: "failed";
      status: "failed";
      issue: CloudMcpMaintenanceIssue;
      health: OpenworkCloudMcpHealth | null;
    };

export type SessionCloudMcpMaintenanceState = {
  status: "idle" | "checking" | "ready" | "skipped" | "retrying" | "failed";
  issue: CloudMcpMaintenanceIssue | null;
  attempt: number;
  maxAttempts: number;
};

const IDLE_CLOUD_MCP_MAINTENANCE_STATE: SessionCloudMcpMaintenanceState = {
  status: "idle",
  issue: null,
  attempt: 0,
  maxAttempts: 1 + CLOUD_MCP_MAINTENANCE_RETRY_DELAYS_MS.length,
};

function genericCloudMcpMaintenanceIssue(input?: {
  code?: string;
  message?: string;
  retryable?: boolean;
  recommendedAction?: string;
}): CloudMcpMaintenanceIssue {
  return {
    code: input?.code ?? "cloud_mcp_maintenance_failed",
    stage: "engine_delivery",
    retryable: input?.retryable ?? true,
    recommendedAction: input?.recommendedAction ?? "Retry, then open Settings → Connect if the problem continues.",
    message: input?.message ?? "OpenWork could not verify connected service tools for this workspace.",
  };
}

function failedCloudMcpBackgroundSync(input: {
  health: OpenworkCloudMcpHealth | null;
  issue?: CloudMcpMaintenanceIssue;
  code?: string;
  message?: string;
}): CloudMcpBackgroundSyncResult {
  return {
    outcome: "failed",
    status: "failed",
    health: input.health,
    issue: input.issue ?? genericCloudMcpMaintenanceIssue({ code: input.code, message: input.message }),
  };
}

export function cloudMcpMaintenanceFailure(error: unknown, serverBaseUrl?: string): CloudMcpBackgroundSyncResult {
  if (error instanceof OpenworkServerError && error.code === "insufficient_storage") {
    return failedCloudMcpBackgroundSync({
      health: null,
      issue: genericCloudMcpMaintenanceIssue({
        code: error.code,
        message: error.message,
        retryable: false,
        recommendedAction: "Free up disk space on this computer, then try again.",
      }),
    });
  }
  return failedCloudMcpBackgroundSync({
    health: null,
    issue: error instanceof OpenworkServerError || error instanceof DenApiError
      ? genericCloudMcpMaintenanceIssue({
          code: error.code,
          message: error.message,
          retryable: error.code === "policy_unavailable" || error.status === 408
            || error.status === 429 || error.status >= 500
            || (error instanceof OpenworkServerError && error.status === 403 && error.code === "sandbox_only"
              && !!serverBaseUrl && isLoopbackOpenworkServerUrl(serverBaseUrl)),
        })
      : undefined,
  });
}

export function jitterCloudMcpRetryDelay(delayMs: number, random: () => number = Math.random): number {
  if (delayMs <= 0) return 0;
  const sample = Math.max(0, Math.min(1, random()));
  return Math.round(delayMs * (0.5 + sample * 0.5));
}

export function waitForCloudMcpRetry(
  delayMs: number,
  signal?: AbortSignal,
  onlineTarget?: EventTarget,
  random?: () => number,
): Promise<void> {
  signal?.throwIfAborted();
  const effectiveDelayMs = jitterCloudMcpRetryDelay(delayMs, random);
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", finish);
      onlineTarget?.removeEventListener("online", finish);
      resolve();
    };
    const timer = setTimeout(finish, effectiveDelayMs);
    signal?.addEventListener("abort", finish, { once: true });
    onlineTarget?.addEventListener("online", finish, { once: true });
  });
}

export function getSessionMcpMaintenanceTargetKey(input: {
  client: Pick<OpenworkServerClient, "baseUrl">;
  cloudSignedIn: boolean;
  denBaseUrl?: string | null;
  orgId?: string | null;
  workspaceId: string;
  providerModel?: OpenworkCloudMcpProviderModelContext;
}): string {
  return JSON.stringify([
    input.denBaseUrl?.trim().replace(/\/+$/, "") ?? "",
    input.client.baseUrl.trim().replace(/\/+$/, ""),
    input.workspaceId.trim(),
    input.cloudSignedIn ? input.orgId?.trim() ?? "" : "local-only",
    input.providerModel?.provider.trim() ?? "",
    input.providerModel?.model.trim() ?? "",
  ]);
}

type MaintenanceTaskSettled =
  | { kind: "ok" }
  | { kind: "error"; detail: string }
  | { kind: "timed_out" };

function maintenanceErrorDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function runSessionMcpMaintenanceTask(input: {
  targetKey: string;
  task: (signal: AbortSignal) => Promise<void>;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<boolean> {
  if (maintenanceInFlight.has(input.targetKey)) return false;
  const runToken = Symbol("session-mcp-maintenance-run");
  maintenanceInFlight.set(input.targetKey, runToken);
  const controller = new AbortController();
  const signal = input.signal ? AbortSignal.any([input.signal, controller.signal]) : controller.signal;
  const releaseOwnLock = () => {
    if (maintenanceInFlight.get(input.targetKey) === runToken) {
      maintenanceInFlight.delete(input.targetKey);
    }
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<MaintenanceTaskSettled>((resolve) => {
    timer = setTimeout(() => {
      resolve({ kind: "timed_out" });
      controller.abort();
    }, input.timeoutMs ?? SESSION_MCP_MAINTENANCE_TIMEOUT_MS);
  });
  try {
    const settled = await Promise.race([
      input.task(signal).then(
        (): MaintenanceTaskSettled => ({ kind: "ok" }),
        (error: unknown): MaintenanceTaskSettled => ({ kind: "error", detail: maintenanceErrorDetail(error) }),
      ),
      timedOut,
    ]);
    if (settled.kind === "timed_out") {
      recordCloudMcpMaintenanceOutcome(input.targetKey, { status: "timed_out" });
    } else if (settled.kind === "error") {
      recordCloudMcpMaintenanceOutcome(input.targetKey, { status: "error", detail: settled.detail });
    } else {
      recordCloudMcpMaintenanceOutcome(input.targetKey, { status: "ok" });
    }
    return true;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    releaseOwnLock();
  }
}

export async function syncCloudControlMcpInBackground(input: {
  client: CloudMcpMaintenanceClient;
  workspaceId: string;
  force?: boolean;
  probe?: boolean;
  now?: number;
  settings?: DenSettings;
  mintToken?: () => Promise<DenMcpToken | null>;
  providerModel?: OpenworkCloudMcpProviderModelContext;
  isCurrent?: () => boolean;
}): Promise<CloudMcpBackgroundSyncResult> {
  const guarded = async <T,>(operation: () => Promise<T>): Promise<T> => {
    const check = () => {
      if (input.isCurrent?.() === false) throw new DOMException("MCP maintenance context changed", "AbortError");
    };
    check();
    const result = await operation();
    check();
    return result;
  };
  const workspaceId = input.workspaceId.trim();
  const settings = input.settings ?? readDenSettings();
  const orgId = settings.activeOrgId?.trim() ?? "";
  if (!workspaceId) {
    return { outcome: "skipped", status: "skipped", reason: "missing_workspace", health: null };
  }
  if (!settings.authToken?.trim()) {
    return { outcome: "skipped", status: "skipped", reason: "signed_out", health: null };
  }
  if (!orgId) {
    return { outcome: "skipped", status: "skipped", reason: "missing_org", health: null };
  }
  const scope = {
    denBaseUrl: settings.baseUrl,
    serverBaseUrl: input.client.baseUrl,
    orgId,
    workspaceId,
  };
  let listed: Awaited<ReturnType<CloudMcpMaintenanceClient["listMcp"]>>;
  try {
    listed = await guarded(() => input.client.listMcp(workspaceId));
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw error;
    return cloudMcpMaintenanceFailure(error, input.client.baseUrl);
  }
  const configured = listed.items.find((entry) => entry.name === CLOUD_MCP_SERVER_NAME);
  if (configured?.config.enabled === false) {
    return { outcome: "skipped", status: "skipped", reason: "disabled", health: null };
  }
  const configuredEnabled = configured !== undefined && configured.config.enabled !== false;
  if (!configuredEnabled && readCloudMcpUserState(scope) !== null) {
    return { outcome: "skipped", status: "skipped", reason: "disabled", health: null };
  }
  const configuredUrl = typeof configured?.config.url === "string" ? configured.config.url : null;

  const refreshCatalog = input.client.refreshOpenworkCloudMcpCatalog;
  const probe = input.probe ?? (
    input.force === true
    || !configuredEnabled
    || shouldProbeCloudMcpHealth({ scope, now: input.now })
  );
  const result = await runOpenworkCloudMcpReconciler({
    mode: "repair",
    client: {
      baseUrl: input.client.baseUrl,
      getOpenworkCloudMcpHealth: (...args) => guarded(() => input.client.getOpenworkCloudMcpHealth(...args)),
      reconcileOpenworkCloudMcp: (...args) => guarded(() => input.client.reconcileOpenworkCloudMcp(...args)),
      ...(refreshCatalog ? { refreshOpenworkCloudMcpCatalog: (...args: Parameters<typeof refreshCatalog>) => guarded(() => refreshCatalog(...args)) } : {}),
    },
    context: {
      ...scope,
      denAuthToken: settings.authToken,
      orgSlug: settings.activeOrgSlug,
      orgName: settings.activeOrgName,
      fallbackUrl: configured?.config.type === "remote" ? configuredUrl : null,
      providerModel: input.providerModel,
      trigger: input.force ? "desktop-background-forced" : "desktop-background",
    },
    mintToken: (context) => guarded(() => input.mintToken ? input.mintToken() : mintCloudControlMcpToken(context)),
    force: input.force,
    probe,
    refreshMarginMs: CLOUD_MCP_REFRESH_MARGIN_MS,
    now: input.now,
    configuredEnabled: configured === undefined ? null : configured.config.enabled !== false,
  });
  if (result.health?.usable) {
    return {
      outcome: "ready",
      status: result.status === "repaired" ? "synced" : "unchanged",
      health: result.health,
    };
  }
  if (result.status === "skipped") {
    if (result.skippedReason === "signed_out") {
      return { outcome: "skipped", status: "skipped", reason: "signed_out", health: null };
    }
    if (result.skippedReason === "missing_org") {
      return { outcome: "skipped", status: "skipped", reason: "missing_org", health: null };
    }
    if (result.skippedReason === "missing_workspace") {
      return { outcome: "skipped", status: "skipped", reason: "missing_workspace", health: null };
    }
    if (result.skippedReason === "disabled") {
      return { outcome: "skipped", status: "skipped", reason: "disabled", health: null };
    }
    if (result.skippedReason === "mint_failed") {
      return failedCloudMcpBackgroundSync({
        health: result.health,
        code: "cloud_mcp_token_mint_failed",
        message: "OpenWork could not refresh Cloud authentication for connected service tools.",
      });
    }
  }
  return failedCloudMcpBackgroundSync({
    health: result.health,
    issue: result.health?.firstFailure ?? undefined,
  });
}

export async function runCloudMcpMaintenanceWithRetry(input: {
  attempt: () => Promise<CloudMcpBackgroundSyncResult>;
  retryDelaysMs?: number[];
  wait?: (delayMs: number) => Promise<void>;
  signal?: AbortSignal;
  onAttempt?: (input: {
    result: CloudMcpBackgroundSyncResult;
    attempt: number;
    maxAttempts: number;
    willRetry: boolean;
  }) => void;
}): Promise<CloudMcpBackgroundSyncResult> {
  const retryDelaysMs = input.retryDelaysMs ?? CLOUD_MCP_MAINTENANCE_RETRY_DELAYS_MS;
  const wait = input.wait ?? ((delayMs: number) => waitForCloudMcpRetry(delayMs, input.signal));
  const maxAttempts = 1 + retryDelaysMs.length;
  let lastResult: CloudMcpBackgroundSyncResult | null = null;

  for (let index = 0; index < maxAttempts; index += 1) {
    input.signal?.throwIfAborted();
    if (index > 0) await wait(retryDelaysMs[index - 1] ?? 0);
    input.signal?.throwIfAborted();
    try {
      lastResult = await input.attempt();
    } catch (error) {
      input.signal?.throwIfAborted();
      lastResult = cloudMcpMaintenanceFailure(error);
    }
    input.signal?.throwIfAborted();
    const willRetry = lastResult.outcome === "failed"
      && lastResult.issue.retryable
      && index < maxAttempts - 1;
    input.onAttempt?.({ result: lastResult, attempt: index + 1, maxAttempts, willRetry });
    if (!willRetry) return lastResult;
  }

  return lastResult ?? failedCloudMcpBackgroundSync({ health: null });
}

export async function healWorkspaceMcpInBackground(input: {
  client: CloudMcpMaintenanceClient;
  workspaceId: string;
  opencodeClient: Client;
  directory: string;
}): Promise<boolean> {
  const workspaceId = input.workspaceId.trim();
  const directory = input.directory.trim();
  if (!workspaceId || !directory) return false;

  const listed = await input.client.listMcp(workspaceId);
  const servers = listed.items.map((entry) => ({
    name: entry.name,
    config: entry.config as McpServerEntry["config"],
  }));
  if (servers.length === 0) return false;

  const statuses = unwrap(await input.opencodeClient.mcp.status({ directory })) as McpStatusMap;
  return attemptSilentMcpReauth({
    client: input.opencodeClient,
    directory,
    servers,
    statuses,
  });
}

export function useSessionMcpMaintenance(input: {
  cloudSignedIn: boolean;
  cloudAuthStatus?: DenAuthStatus;
  client: OpenworkServerClient | null;
  workspaceId: string | null;
  opencodeClient: Client | null;
  directory: string;
  engineReloadBusy?: boolean;
  providerModel?: OpenworkCloudMcpProviderModelContext;
}): SessionCloudMcpMaintenanceState {
  const [cloudMcpState, setCloudMcpState] = useState<SessionCloudMcpMaintenanceState>(
    IDLE_CLOUD_MCP_MAINTENANCE_STATE,
  );
  const [settingsVersion, setSettingsVersion] = useState(0);
  const settings = useMemo(() => readDenSettings(), [input.cloudSignedIn, settingsVersion]);
  useEffect(() => {
    const refresh = () => setSettingsVersion((version) => version + 1);
    window.addEventListener(denSettingsChangedEvent, refresh);
    return () => window.removeEventListener(denSettingsChangedEvent, refresh);
  }, []);

  useEffect(() => {
    if (input.engineReloadBusy) {
      setCloudMcpState(input.cloudSignedIn
        ? { ...IDLE_CLOUD_MCP_MAINTENANCE_STATE, status: "checking" }
        : IDLE_CLOUD_MCP_MAINTENANCE_STATE);
      return;
    }
    const workspaceId = input.workspaceId?.trim() ?? "";
    const directory = input.directory.trim();
    const client = input.client;
    const opencodeClient = input.opencodeClient;
    if (!client || !opencodeClient || !workspaceId || !directory) {
      setCloudMcpState(IDLE_CLOUD_MCP_MAINTENANCE_STATE);
      return;
    }
    const targetKey = getSessionMcpMaintenanceTargetKey({
      client,
      cloudSignedIn: input.cloudSignedIn,
      denBaseUrl: settings.baseUrl,
      orgId: settings.activeOrgId,
      workspaceId,
      providerModel: input.providerModel,
    });

    let cancelled = false;
    let running = false;
    const controller = new AbortController();
    const isCurrent = () => {
      const current = readDenSettings();
      return !cancelled && current.baseUrl === settings.baseUrl
        && current.authToken === settings.authToken && current.activeOrgId === settings.activeOrgId;
    };
    let busyRetryTimer: number | null = null;
    let rerunRequested = false;
    let lastCompletedAt: number | null = null;
    let lastOutcome: SessionCloudMcpMaintenanceState["status"] = "idle";
    setCloudMcpState(input.cloudSignedIn
      ? { ...IDLE_CLOUD_MCP_MAINTENANCE_STATE, status: "checking" }
      : IDLE_CLOUD_MCP_MAINTENANCE_STATE);

    const recordCloudAttempt = (attemptInput: {
      result: CloudMcpBackgroundSyncResult;
      attempt: number;
      maxAttempts: number;
      willRetry: boolean;
    }) => {
      const issue = attemptInput.result.outcome === "failed" ? attemptInput.result.issue : null;
      recordInspectorEvent("cloud_mcp.session_maintenance", {
        workspaceId,
        outcome: attemptInput.result.outcome,
        status: attemptInput.result.status,
        attempt: attemptInput.attempt,
        maxAttempts: attemptInput.maxAttempts,
        willRetry: attemptInput.willRetry,
        code: issue?.code ?? null,
        stage: issue?.stage ?? null,
        retryable: issue?.retryable ?? null,
      });
      if (!isCurrent()) return;
      const nextStatus: SessionCloudMcpMaintenanceState["status"] = attemptInput.result.outcome === "ready"
        ? "ready"
        : attemptInput.result.outcome === "skipped"
          ? "skipped"
          : attemptInput.willRetry
            ? "retrying"
            : "failed";
      lastOutcome = nextStatus;
      setCloudMcpState({
        status: nextStatus,
        issue,
        attempt: attemptInput.attempt,
        maxAttempts: attemptInput.maxAttempts,
      });
    };

    const scheduleBusyRetry = () => {
      if (cancelled || busyRetryTimer !== null) return;
      busyRetryTimer = window.setTimeout(() => {
        busyRetryTimer = null;
        void tick();
      }, 250);
    };

    const tick = async () => {
      if (!isCurrent() || running) return;
      running = true;
      const started = await runSessionMcpMaintenanceTask({
        targetKey,
        signal: controller.signal,
        timeoutMs: SESSION_MCP_MAINTENANCE_TIMEOUT_MS + CLOUD_MCP_MAINTENANCE_RETRY_DELAYS_MS.reduce((sum, delay) => sum + delay, 0),
        task: async (signal) => {
          if (input.cloudSignedIn) {
            await runCloudMcpMaintenanceWithRetry({
              signal,
              wait: (delay) => waitForCloudMcpRetry(delay, signal, window),
              attempt: () => syncCloudControlMcpInBackground({
                client,
                workspaceId,
                settings,
                isCurrent: () => !signal.aborted && isCurrent(),
                providerModel: input.providerModel,
              }),
              onAttempt: recordCloudAttempt,
            });
          }
          if (signal.aborted || !isCurrent()) return;
          await healWorkspaceMcpInBackground({
            client,
            workspaceId,
            opencodeClient,
            directory,
          }).catch(() => {
            recordInspectorEvent("mcp.session_reauth_failed", { workspaceId });
            return false;
          });
        },
      });
      running = false;
      if (started) lastCompletedAt = Date.now();
      if (!started || rerunRequested) {
        rerunRequested = false;
        scheduleBusyRetry();
      }
    };

    void tick();
    const handleOnline = () => void tick();
    const handleFocus = () => {
      if (document.visibilityState !== "visible") return;
      if (!shouldRunFocusMcpMaintenance({ lastCompletedAt, lastOutcome })) return;
      void tick();
    };
    const handleCloudInventoryChanged = () => {
      if (running) rerunRequested = true;
      else void tick();
    };
    window.addEventListener("online", handleOnline);
    window.addEventListener("focus", handleFocus);
    window.addEventListener(CLOUD_INVENTORY_CHANGED_EVENT, handleCloudInventoryChanged);
    const interval = window.setInterval(() => void tick(), SESSION_MCP_MAINTENANCE_INTERVAL_MS);
    return () => {
      cancelled = true;
      controller.abort();
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("focus", handleFocus);
      window.removeEventListener(CLOUD_INVENTORY_CHANGED_EVENT, handleCloudInventoryChanged);
      window.clearInterval(interval);
      if (busyRetryTimer !== null) window.clearTimeout(busyRetryTimer);
    };
  }, [
    input.client,
    input.cloudSignedIn,
    input.cloudAuthStatus,
    input.directory,
    input.engineReloadBusy,
    input.opencodeClient,
    input.providerModel?.model,
    input.providerModel?.provider,
    input.workspaceId,
    settings.baseUrl,
    settings.authToken,
    settings.activeOrgId,
  ]);

  return cloudMcpState;
}
