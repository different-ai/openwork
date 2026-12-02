import { cloudComputerActivityAt } from "./cloud-computer-activity.js";
import { externalFetch } from "./server-fetch.js";
import { createWorkspaceOpencodeClient } from "./server.js";
import type { ServerConfig } from "./types.js";

const DEFAULT_ACTIVITY_WINDOW_MS = 5 * 60_000;
const DEFAULT_ACTIVITY_HEARTBEAT_INTERVAL_MS = 5 * 60_000;
export const ACTIVITY_HEARTBEAT_FIRST_RETRY_MS = 5_000;

export type WorkerActivityHeartbeatConfig = {
  enabled: boolean;
  workerId: string;
  url: string;
  token: string;
  intervalMs: number;
  activeWindowMs: number;
};

export type WorkerActivityHeartbeatHandle = {
  stop: () => void;
};

export type WorkerActivityHeartbeatLogger = {
  log: (level: "info" | "warn" | "error", message: string, attributes?: Record<string, unknown>) => void;
};

export type WorkerActivityHeartbeatPayload = {
  sentAt: string;
  isActiveRecently: boolean;
  lastActivityAt: string | null;
  openSessionCount: number;
};

export type EngineForcePolicy = { upgrade: boolean };

export function readEngineForcePolicy(response: unknown): EngineForcePolicy | undefined {
  if (!isRecord(response) || !isRecord(response.enginePolicy)) return undefined;
  const policy = response.enginePolicy;
  if (typeof policy.upgrade !== "boolean") return undefined;
  return { upgrade: policy.upgrade };
}

type HeartbeatEnv = Record<string, string | undefined>;
type HeartbeatFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

function parsePositiveNumberEnv(value: string | undefined, fallback: number): number {
  const raw = value?.trim();
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return parsed;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

export function parseSessionActivityAt(session: unknown): number | null {
  if (!isRecord(session) || !isRecord(session.time)) return null;
  const updated = session.time.updated;
  if (typeof updated === "number" && Number.isFinite(updated) && updated > 0) return updated;
  const created = session.time.created;
  if (typeof created === "number" && Number.isFinite(created) && created > 0) return created;
  return null;
}

export function resolveWorkerActivityHeartbeatConfig(env: HeartbeatEnv = process.env): WorkerActivityHeartbeatConfig {
  const enabled = (env.DEN_ACTIVITY_HEARTBEAT_ENABLED ?? "").trim().toLowerCase();
  const provider = (env.DEN_RUNTIME_PROVIDER ?? "").trim().toLowerCase();
  const managed = (env.DEN_RUNTIME_MANAGED ?? "").trim().toLowerCase();
  const workerId = (env.DEN_WORKER_ID ?? "").trim();
  const url = (env.DEN_ACTIVITY_HEARTBEAT_URL ?? "").trim();
  const token = (env.DEN_ACTIVITY_HEARTBEAT_TOKEN ?? "").trim();
  const featureEnabled = enabled === "1" || enabled === "true" || enabled === "yes";
  const denManaged = managed === "1" || managed === "true" || managed === "yes" || provider === "daytona";

  if (!featureEnabled || !denManaged || !workerId || !url || !token) {
    return {
      enabled: false,
      workerId: "",
      url: "",
      token: "",
      intervalMs: DEFAULT_ACTIVITY_HEARTBEAT_INTERVAL_MS,
      activeWindowMs: DEFAULT_ACTIVITY_WINDOW_MS,
    };
  }

  const intervalSeconds = parsePositiveNumberEnv(
    env.DEN_ACTIVITY_HEARTBEAT_INTERVAL_SECONDS,
    DEFAULT_ACTIVITY_HEARTBEAT_INTERVAL_MS / 1000,
  );
  const activeWindowSeconds = parsePositiveNumberEnv(
    env.DEN_ACTIVITY_WINDOW_SECONDS,
    DEFAULT_ACTIVITY_WINDOW_MS / 1000,
  );

  return {
    enabled: true,
    workerId,
    url,
    token,
    intervalMs: Math.round(intervalSeconds * 1000),
    activeWindowMs: Math.round(activeWindowSeconds * 1000),
  };
}

export function buildWorkerActivityHeartbeatPayload(
  sessions: readonly unknown[],
  now: number,
  activeWindowMs: number,
): WorkerActivityHeartbeatPayload {
  let latestActivityAt = cloudComputerActivityAt();
  for (const session of sessions) {
    const activityAt = parseSessionActivityAt(session);
    if (activityAt && activityAt > latestActivityAt) latestActivityAt = activityAt;
  }

  return {
    sentAt: new Date(now).toISOString(),
    isActiveRecently: latestActivityAt > 0 && now - latestActivityAt <= activeWindowMs,
    lastActivityAt: latestActivityAt > 0 ? new Date(latestActivityAt).toISOString() : null,
    openSessionCount: sessions.length,
  };
}

export async function postWorkerActivityHeartbeat(input: {
  config: WorkerActivityHeartbeatConfig;
  sessions: readonly unknown[];
  fetchImpl?: HeartbeatFetch;
  now?: () => number;
  onEnginePolicy?: (policy: EngineForcePolicy) => void | Promise<void>;
}): Promise<WorkerActivityHeartbeatPayload | null> {
  if (!input.config.enabled) return null;

  const payload = buildWorkerActivityHeartbeatPayload(
    input.sessions,
    input.now ? input.now() : Date.now(),
    input.config.activeWindowMs,
  );
  const response = await (input.fetchImpl ?? externalFetch)(input.config.url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${input.config.token}`,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(10_000),
  });

  if (!response.ok) throw new Error(`heartbeat_failed:${response.status}`);
  const body: unknown = await response.json().catch(() => undefined);
  const policy = readEngineForcePolicy(body);
  if (policy) await input.onEnginePolicy?.(policy);
  return payload;
}

async function listOpenSessions(config: ServerConfig): Promise<readonly unknown[]> {
  const workspace = config.workspaces[0];
  if (!workspace) return [];
  const opencode = createWorkspaceOpencodeClient(config, workspace);
  const result = await opencode.session.list({ limit: 200 });
  if (result.data != null) return result.data;
  if (result.error === undefined) throw new Error("opencode_empty_response");
  const upstreamStatus = result.response?.status;
  throw new Error(upstreamStatus === undefined ? "opencode_request_failed" : `opencode_request_failed:${upstreamStatus}`);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function nextWorkerActivityHeartbeatDelay(input: {
  complete: boolean;
  previousRetryMs: number | null;
  intervalMs: number;
}): { delayMs: number; retryMs: number | null } {
  if (input.complete) return { delayMs: input.intervalMs, retryMs: null };
  const retryMs = input.previousRetryMs === null
    ? ACTIVITY_HEARTBEAT_FIRST_RETRY_MS
    : input.previousRetryMs * 2;
  const delayMs = Math.min(retryMs, input.intervalMs);
  return { delayMs, retryMs: delayMs };
}

export function startWorkerActivityHeartbeat(
  config: ServerConfig,
  logger: WorkerActivityHeartbeatLogger,
  options?: {
    env?: HeartbeatEnv;
    fetchImpl?: HeartbeatFetch;
    listSessions?: () => Promise<readonly unknown[]>;
    now?: () => number;
    onEnginePolicy?: (policy: EngineForcePolicy) => void | Promise<void>;
    schedule?: (run: () => void, delayMs: number) => () => void;
  },
): WorkerActivityHeartbeatHandle | null {
  const heartbeatConfig = resolveWorkerActivityHeartbeatConfig(options?.env);
  if (!heartbeatConfig.enabled) return null;

  logger.log("info", "Worker activity heartbeat enabled", {
    workerId: heartbeatConfig.workerId,
    intervalMs: heartbeatConfig.intervalMs,
    activeWindowMs: heartbeatConfig.activeWindowMs,
  });

  return runWorkerActivityHeartbeatLoop({
    config: heartbeatConfig,
    logger,
    listSessions: options?.listSessions ?? (() => listOpenSessions(config)),
    fetchImpl: options?.fetchImpl,
    now: options?.now,
    onEnginePolicy: options?.onEnginePolicy,
    schedule: options?.schedule,
  });
}

export function runWorkerActivityHeartbeatLoop(input: {
  config: WorkerActivityHeartbeatConfig;
  logger: WorkerActivityHeartbeatLogger;
  listSessions: () => Promise<readonly unknown[]>;
  fetchImpl?: HeartbeatFetch;
  now?: () => number;
  onEnginePolicy?: (policy: EngineForcePolicy) => void | Promise<void>;
  schedule?: (run: () => void, delayMs: number) => () => void;
}): WorkerActivityHeartbeatHandle {
  const { config: heartbeatConfig, logger, listSessions } = input;
  const schedule = input.schedule ?? ((run: () => void, delayMs: number) => {
    const timer = setTimeout(run, delayMs);
    return () => clearTimeout(timer);
  });
  let stopped = false;
  let cancelNext: (() => void) | undefined;
  let retryMs: number | null = null;

  const runHeartbeat = async (): Promise<void> => {
    let sessions: readonly unknown[] = [];
    let sessionsListed = true;
    try {
      sessions = await listSessions();
    } catch (error) {
      sessionsListed = false;
      logger.log("warn", "Worker activity heartbeat could not list sessions; reporting liveness only", { error: errorMessage(error) });
    }

    let delivered = false;
    try {
      await postWorkerActivityHeartbeat({
        config: heartbeatConfig,
        sessions,
        fetchImpl: input.fetchImpl,
        now: input.now,
        onEnginePolicy: input.onEnginePolicy,
      });
      delivered = true;
    } catch (error) {
      logger.log("warn", "Worker activity heartbeat failed", { error: errorMessage(error) });
    }

    if (stopped) return;
    const next = nextWorkerActivityHeartbeatDelay({
      complete: delivered && sessionsListed,
      previousRetryMs: retryMs,
      intervalMs: heartbeatConfig.intervalMs,
    });
    retryMs = next.retryMs;
    cancelNext = schedule(() => {
      cancelNext = undefined;
      void runHeartbeat();
    }, next.delayMs);
  };

  void runHeartbeat();
  return {
    stop: () => {
      stopped = true;
      cancelNext?.();
    },
  };
}
