import { whenIdle } from "@/react-app/infra/when-idle";
import type { UIMessage } from "ai";
import { create } from "zustand";
import type { FilePart, Part, PermissionRequest, PermissionV2Request, QuestionRequest, Session, SessionStatus, Todo } from "@opencode-ai/sdk/v2/client";

import { getReactQueryClient } from "../../../infra/query-client";
import { readGatewayUsageScope } from "@/app/lib/gateway-usage-scope";
import { refreshGatewayUsageAfterCompletion } from "../../cloud/gateway-usage-refresh";
import { gatewayUsageQueryPrefix } from "../../cloud/gateway-usage-state";
import { mergeReplyMetadata, replyModelFromInfo, replyStoppedFromInfo } from "./reply-model";
import { providerCredentialScope, recentProviderRejection, useProviderCredentialHealth } from "../../connections/provider-auth/credential-health";
import { isProviderCredentialRejection } from "./session-error";
import { closeSessionBrowserTabs } from "@/app/lib/desktop";
import { observeFeatureTool, rememberFailedTurn } from "@/app/lib/analytics";
import { trackTaskCompleted, trackTaskFailed } from "@/app/lib/den-telemetry";
import { noteActivationRunCompleted } from "../../cloud/activation/use-activation";
import { observeModelsTaskEvent } from "@/app/lib/models-task-analytics";
import { createClient, unwrap } from "@/app/lib/opencode";
import { AUTO_ROUTES_EVENT, createClientV2, isCloudEngineBaseUrl, isOpencodeV2BaseUrl } from "@/app/lib/opencode-v2-adapter";
import { observeCloudDelegationOutcome, readCloudChildren } from "./cloud-delegation-sync";
import { useAutoRouteStore } from "./auto-route-store";
import { autoRouterReplyRoutes } from "@openwork/types/den/auto-router";
import { perfNow, recordPerfLog } from "@/app/lib/perf-log";
import { isGeneratedSessionTitle } from "@/app/lib/session-title";
import { normalizeEvent } from "@/app/utils";
import { SYNTHETIC_SESSION_ERROR_MESSAGE_PREFIX, type OpencodeEvent, type PendingPermission, type PendingQuestion } from "@/app/types";
import {
  attachmentNoteToUIParts,
  textPartToUIPart,
  createSessionErrorUIMessage,
  snapshotToUIMessages,
} from "./usechat-adapter";
import {
  describeOpencodeSessionError,
  presentOpencodeSessionError,
  taskRunErrorAnalytics,
} from "./session-error";
import { askAfterFreeModelError, askAfterFreeModelRetries } from "./free-model-fallback";
import { chatHasImages } from "../models/free-model-chain";
import { observeTaskTurnSnapshot, observeTaskTurnTool, sessionTurnMessageId, taskTurns, taskTurnScope } from "./task-turn-analytics";
import {
  parseDynamicToolUIPart,
  parseStructuredOutputUIPart,
  withToolAttachmentOwner,
  reasoningTime,
  STRUCTURED_OUTPUT_TOOL,
} from "./parse-tool-parts";
import type { OpenworkSessionHistory, OpenworkSessionSnapshot } from "@/app/lib/openwork-server";
import type { LatestSessionHistory } from "../surface/session-render-state";
import { applyRevertCursor, reconcileTranscriptMessages } from "./transcript-reconcile";
import { messageCreated, upsertMessageByChronology } from "./message-merge";
import { isOrphanedInteraction, isTerminalToolPart, terminalToolCallIds, terminalTranscriptToolCallIds } from "./orphaned-interactions";
import {
  useSessionActivityStore,
} from "../status/session-activity-store";
import { useWorkbenchStore } from "../chat/workbench-store";
import { notifyDesktopEvent } from "../../../shell/desktop-notifications";
import { notifyAlert } from "../../../shell/notifications";
import { t } from "@/i18n";
import {
  createSessionTitleRecovery,
  type SessionTitleRecovery,
} from "./session-title-recovery";
import {
  applyPendingDeltasToTranscript,
  coalescePendingDeltas,
  getPartMetadataId,
  inferStubRole,
  partitionPendingDeltasByLane,
  partitionPendingDeltasBySession,
  selectDeltaFlushLane,
  type DeltaFlushLane,
  type PendingDelta,
} from "./session-transcript-deltas";
import { startSyncStreamLifecycle, type SyncStreamPhase } from "./sync-stream-lifecycle";
import { refreshDurableInbox } from "./durable-inbox";
import {
  BACKGROUND_SHELL_FINISHED_EVENT,
  BACKGROUND_SHELL_STARTED_EVENT,
  SHELL_CREATED_EVENT,
  SHELL_DELETED_EVENT,
  SHELL_EXITED_EVENT,
  SESSION_JOB_UPDATED,
  backgroundShellIdFromToolMetadata,
  readEngineShell,
  readWorkspaceRunningJob,
  type EngineShell,
  type WorkspaceRunningJob,
} from "@/app/lib/background-shell-tasks";
import {
  addBackgroundShell,
  clearBackgroundShellSession,
  resyncBackgroundShells,
  settleBackgroundShell,
  useBackgroundShellStore,
} from "../status/background-shell-store";
import { replaceBackgroundJob, useBackgroundJobStore } from "../status/background-job-store";
import { FOLLOW_UP_SETTLED_EVENT, FOLLOW_UP_WAITING_EVENT } from "@/app/lib/opencode-v2-adapter";
import {
  addWaitingFollowUp,
  clearWaitingFollowUps,
  settleWaitingFollowUp,
  useFollowUpDeliveryStore,
} from "../status/follow-up-delivery-store";

export { type SyncStreamPhase } from "./sync-stream-lifecycle";
export {
  applyPendingDeltasToTranscript,
  coalescePendingDeltas,
  type DeltaFlushLane,
  type PendingDelta,
} from "./session-transcript-deltas";

type SyncOptions = {
  workspaceId: string;
  baseUrl: string;
  openworkToken: string;
  visibleSessionId?: string | null;
  onSessionCreated?: (session: Session) => void;
  onSessionUpdated?: (update: { sessionId: string; info: Record<string, unknown> }) => void;
  onSessionDeleted?: (sessionId: string) => void;
  onSessionStatus?: (update: { sessionId: string; status: SessionStatus }) => void;
};

type ListenerRegistry<Listener> = Map<Listener, number>;

type MessageReconcile = {
  sessionId: string;
  controller: AbortController;
  dirty: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  finished: Promise<void>;
};

type BackgroundJobRead = {
  controller: AbortController;
  dirty: boolean;
  updates: Map<string, WorkspaceRunningJob | null>;
};

type SyncEntry = {
  input: SyncOptions;
  openworkToken: string;
  notifyStreamGenerationChanged: (() => void) | null;
  refs: number;
  dispose: () => void;
  disposeTimer: ReturnType<typeof setTimeout> | null;
  trackedSessionRefs: Map<string, number>;
  retainedSessionTimers: Map<string, { timer: ReturnType<typeof setTimeout>; releaseAt: number }>;
  sessionCreatedListeners: ListenerRegistry<NonNullable<SyncOptions["onSessionCreated"]>>;
  sessionUpdatedListeners: ListenerRegistry<NonNullable<SyncOptions["onSessionUpdated"]>>;
  sessionDeletedListeners: ListenerRegistry<NonNullable<SyncOptions["onSessionDeleted"]>>;
  sessionStatusListeners: ListenerRegistry<NonNullable<SyncOptions["onSessionStatus"]>>;
  pendingDeltas: Map<string, { sessionId: string; messageId: string; reasoning: boolean; text: string }>;
  deltaPartKinds: Map<string, "pending" | "text" | "reasoning" | "hidden">;
  deltaFlushBuffer: PendingDelta[];
  deltaFlushLane: DeltaFlushLane | null;
  cancelDeltaFlush: (() => void) | null;
  liveSessionIds: Set<string>;
  statusReconcileTimer: ReturnType<typeof setTimeout> | null;
  statusReconcileAbort: AbortController | null;
  statusReconcileFailures: number;
  runActiveObservedAt: Map<string, number>;
  assistantMessageCompletedAt: Map<string, number>;
  gatewayUsageRuns: Map<string, { scope: number; key: string; providerId: string | null; modelId: string | null; completed: boolean; startedAt: number; failed: boolean; responseCompleted: boolean }>;
  nativeSequenceBySession: Map<string, { sequence: number; revision: number }>;
  nativeSequenceRevision: number;
  nativeTerminalSessions: Set<string>;
  permissionReconciles: Map<string, AbortController>;
  questionReconciles: Map<string, AbortController>;
  messageReconciles: Map<string, MessageReconcile>;
  titleRecovery: SessionTitleRecovery | null;
  shellInfo: Map<string, EngineShell>;
  backgroundShellReads: Set<AbortController>;
  backgroundJobRead: BackgroundJobRead | null;
  deletedSessions: Set<string>;
  unsubscribeBackgroundWork: (() => void) | null;
};

type DeltaFlushScheduler = (
  lane: DeltaFlushLane,
  run: () => void,
) => () => void;

let gatewayUsageRunSequence = 0;
function newGatewayUsageRun(key: string): { scope: number; key: string; providerId: string | null; modelId: string | null; completed: boolean; startedAt: number; failed: boolean; responseCompleted: boolean } {
  return { scope: readGatewayUsageScope().generation, key, providerId: null, modelId: null, completed: false, startedAt: 0, failed: false, responseCompleted: false };
}

function gatewayUsageProviderId(value: unknown): string | null {
  if (!value || typeof value !== "object") return null;
  if ("providerID" in value && typeof value.providerID === "string") return value.providerID;
  if ("model" in value && value.model && typeof value.model === "object" && "providerID" in value.model && typeof value.model.providerID === "string") return value.model.providerID;
  return null;
}

function gatewayUsageModelId(value: unknown): string | null {
  if (!value || typeof value !== "object") return null;
  if ("modelID" in value && typeof value.modelID === "string") return value.modelID;
  if ("model" in value && value.model && typeof value.model === "object") {
    if ("modelID" in value.model && typeof value.model.modelID === "string") return value.model.modelID;
    if ("id" in value.model && typeof value.model.id === "string") return value.model.id;
  }
  return null;
}

const idleStatus: SessionStatus = { type: "idle" };
const syncs = new Map<string, SyncEntry>();
const sessionSnapshotFetchStarts = new WeakMap<OpenworkSessionHistory, number>();
const todoSnapshotFirstSeen = new WeakMap<OpenworkSessionHistory, number>();
const workspaceSyncDisposeGraceMs = 2_000;
const retainedSessionTtlMs = 10 * 60_000;
const idleRetainedSessionTtlMs = 10_000;
const backgroundDeltaFlushMs = 100;
const activeSessionStatusReconcileIntervalMs = 250;
const activeSessionStatusReconcileMaxBackoffMs = 15_000;

type SessionStatusSource = "stream" | "connect-reconcile" | "active-reconcile" | "snapshot";

export type SessionSyncEngine = "v1" | "v2";

function syncEngine(baseUrl: string): SessionSyncEngine {
  return isOpencodeV2BaseUrl(baseUrl) ? "v2" : "v1";
}

export function activeSessionStatusReconcileDelayMs(consecutiveFailures: number): number {
  if (consecutiveFailures < reconcileFailureDegradedThreshold) return activeSessionStatusReconcileIntervalMs;
  return Math.min(
    activeSessionStatusReconcileMaxBackoffMs,
    1_000 * 2 ** (consecutiveFailures - reconcileFailureDegradedThreshold),
  );
}

function developerDiagnosticsEnabled() {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem("openwork.developerMode") === "1";
  } catch {
    return false;
  }
}

function recordSessionCompletionMark(
  event: string,
  payload: Record<string, unknown>,
) {
  recordPerfLog(developerDiagnosticsEnabled(), "session.completion", event, {
    monotonicMs: Math.round(perfNow() * 100) / 100,
    ...payload,
  });
}

function createListenerRegistry<Listener>(listener?: Listener) {
  const registry: ListenerRegistry<Listener> = new Map();
  if (listener !== undefined) registry.set(listener, 1);
  return registry;
}

function retainListener<Listener>(registry: ListenerRegistry<Listener>, listener?: Listener) {
  if (listener === undefined) return;
  registry.set(listener, (registry.get(listener) ?? 0) + 1);
}

function releaseListener<Listener>(registry: ListenerRegistry<Listener>, listener?: Listener) {
  if (listener === undefined) return;
  const owners = registry.get(listener);
  if (owners === undefined) return;
  if (owners <= 1) {
    registry.delete(listener);
    return;
  }
  registry.set(listener, owners - 1);
}

type SyncSubscriptionFactory = (
  baseUrl: string,
  openworkToken: string,
  signal: AbortSignal,
) => Promise<AsyncIterable<unknown>>;

type SessionStatusFetcher = (
  baseUrl: string,
  openworkToken: string,
  signal: AbortSignal,
) => Promise<Record<string, SessionStatus>>;

function createSyncClient(baseUrl: string, openworkToken: string) {
  return isOpencodeV2BaseUrl(baseUrl)
    ? createClientV2(baseUrl, undefined, { token: openworkToken })
    : createClient(baseUrl, undefined, { token: openworkToken, mode: "openwork" });
}

const defaultSyncSubscriptionFactory: SyncSubscriptionFactory = async (baseUrl, openworkToken, signal) => {
  const client = createSyncClient(baseUrl, openworkToken);
  const subscription = await client.event.subscribe(undefined, { signal });
  return subscription.stream;
};

const defaultSessionStatusFetcher: SessionStatusFetcher = async (baseUrl, openworkToken, signal) => {
  const client = createSyncClient(baseUrl, openworkToken);
  const result = await client.session.status(undefined, { signal });
  if (result.data !== undefined) return result.data;
  throw result.error;
};

let syncSubscriptionFactory = defaultSyncSubscriptionFactory;
let sessionStatusFetcher = defaultSessionStatusFetcher;
const defaultSessionPermissionFetcher = async (baseUrl: string, token: string, sessionID: string, signal: AbortSignal) =>
  unwrap(await createSyncClient(baseUrl, token).v2.session.permission.list({ sessionID }, { signal })).data;
let sessionPermissionFetcher = defaultSessionPermissionFetcher;
type RunningShellFetcher = (baseUrl: string, openworkToken: string, signal: AbortSignal) => Promise<EngineShell[]>;
const defaultRunningShellFetcher: RunningShellFetcher = async (baseUrl, token, signal) =>
  unwrap(await createClientV2(baseUrl, undefined, { token }).listRunningShells({ signal }));
let runningShellFetcher = defaultRunningShellFetcher;

const defaultDeltaFlushScheduler: DeltaFlushScheduler = (lane, run) => {
  if (
    lane === "foreground" &&
    typeof window !== "undefined" &&
    typeof window.requestAnimationFrame === "function" &&
    (typeof document === "undefined" || document.visibilityState === "visible")
  ) {
    const frame = window.requestAnimationFrame(run);
    return () => window.cancelAnimationFrame(frame);
  }
  if (typeof window !== "undefined") {
    const timer = window.setTimeout(run, lane === "foreground" ? 50 : backgroundDeltaFlushMs);
    return () => window.clearTimeout(timer);
  }
  let cancelled = false;
  queueMicrotask(() => {
    if (!cancelled) run();
  });
  return () => {
    cancelled = true;
  };
};

let deltaFlushScheduler = defaultDeltaFlushScheduler;

export function markSessionSnapshotFetchStart(snapshot: OpenworkSessionHistory, startedAt: number) {
  sessionSnapshotFetchStarts.set(snapshot, startedAt);
}

const historyCredentials = new Map<string | null, number>();
let nextHistoryCredential = 0;

export function sessionHistoryCredential(token?: string | null) {
  const key = token ?? null;
  let credential = historyCredentials.get(key);
  if (credential === undefined) {
    credential = ++nextHistoryCredential;
    historyCredentials.set(key, credential);
    if (historyCredentials.size > 32) historyCredentials.delete(historyCredentials.keys().next().value ?? null);
  }
  return credential;
}

export const sessionMetadataKey = (input: Pick<SyncOptions, "workspaceId" | "baseUrl" | "openworkToken">, sessionId: string) =>
  ["react-session-metadata", input.workspaceId, input.baseUrl, sessionHistoryCredential(input.openworkToken), sessionId] as const;

export const sessionJobsKey = (workspaceId: string, sessionId?: string) =>
  sessionId ? ["react-session-jobs", workspaceId, sessionId] : ["react-session-jobs", workspaceId];

async function refreshSessionJobs(workspaceId: string, sessionId?: string) {
  const client = getReactQueryClient();
  const queryKey = sessionJobsKey(workspaceId, sessionId);
  await client.cancelQueries({ queryKey, fetchStatus: "fetching" });
  await client.invalidateQueries({ queryKey });
}

export const sessionContextKey = (workspaceId: string, sessionId: string) =>
  ["react-session-context", workspaceId, sessionId] as const;
export const snapshotKey = (workspaceId: string, sessionId: string) =>
  ["react-session-snapshot", workspaceId, sessionId] as const;
export const transcriptKey = (workspaceId: string, sessionId: string) =>
  ["react-session-transcript", workspaceId, sessionId] as const;
export const transcriptHasImages = (workspaceId: string, sessionId: string) =>
  chatHasImages(getReactQueryClient().getQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId)) ?? []);
export const statusKey = (workspaceId: string, sessionId: string) =>
  ["react-session-status", workspaceId, sessionId] as const;
export const todoKey = (workspaceId: string, sessionId: string) =>
  ["react-session-todos", workspaceId, sessionId] as const;
export const permissionKey = (workspaceId: string, sessionId: string) =>
  ["react-session-permissions", workspaceId, sessionId] as const;
export const questionKey = (workspaceId: string, sessionId: string) =>
  ["react-session-questions", workspaceId, sessionId] as const;

function syncKey(input: Pick<SyncOptions, "workspaceId" | "baseUrl">) {
  return `${input.workspaceId}:${input.baseUrl}`;
}

export type WorkspaceSyncReconcileHealth = {
  consecutiveFailures: number;
  lastSuccessAt: number | null;
};

export const reconcileFailureDegradedThreshold = 3;

const reconcileFailureCountCap = 99;

const lastReconcileSuccessAtByKey = new Map<string, number>();

type WorkspaceSyncStreamStore = {
  phasesByKey: Record<string, SyncStreamPhase>;
  reconcileHealthByKey: Record<string, WorkspaceSyncReconcileHealth>;
  publishPhase: (key: string, phase: SyncStreamPhase) => void;
  publishReconcileSuccess: (key: string, at: number) => void;
  publishReconcileFailure: (key: string) => void;
  removePhase: (key: string) => void;
};

export const useWorkspaceSyncStreamStore = create<WorkspaceSyncStreamStore>((set) => ({
  phasesByKey: {},
  reconcileHealthByKey: {},
  publishPhase: (key, phase) => set((state) => ({
    phasesByKey: { ...state.phasesByKey, [key]: phase },
  })),
  publishReconcileSuccess: (key, at) => {
    lastReconcileSuccessAtByKey.set(key, at);
    set((state) => {
      const current = state.reconcileHealthByKey[key];
      if (!current || current.consecutiveFailures === 0) return state;
      return {
        reconcileHealthByKey: {
          ...state.reconcileHealthByKey,
          [key]: { consecutiveFailures: 0, lastSuccessAt: at },
        },
      };
    });
  },
  publishReconcileFailure: (key) => set((state) => {
    const current = state.reconcileHealthByKey[key] ?? { consecutiveFailures: 0, lastSuccessAt: null };
    if (current.consecutiveFailures >= reconcileFailureCountCap) return state;
    return {
      reconcileHealthByKey: {
        ...state.reconcileHealthByKey,
        [key]: {
          consecutiveFailures: current.consecutiveFailures + 1,
          lastSuccessAt: current.consecutiveFailures === 0
            ? lastReconcileSuccessAtByKey.get(key) ?? current.lastSuccessAt
            : current.lastSuccessAt,
        },
      },
    };
  }),
  removePhase: (key) => {
    lastReconcileSuccessAtByKey.delete(key);
    set((state) => {
      if (!(key in state.phasesByKey) && !(key in state.reconcileHealthByKey)) return state;
      const nextPhases = { ...state.phasesByKey };
      delete nextPhases[key];
      const nextHealth = { ...state.reconcileHealthByKey };
      delete nextHealth[key];
      return { phasesByKey: nextPhases, reconcileHealthByKey: nextHealth };
    });
  },
}));

export function workspaceSyncStreamKey(
  input: Pick<SyncOptions, "workspaceId" | "baseUrl">,
): string {
  return `${input.workspaceId}:${input.baseUrl}`;
}

export function getWorkspaceSessionSyncStreamPhase(
  input: Pick<SyncOptions, "workspaceId" | "baseUrl">,
): SyncStreamPhase | null {
  return useWorkspaceSyncStreamStore.getState().phasesByKey[workspaceSyncStreamKey(input)] ?? null;
}

function getErrorStatus(error: unknown) {
  if (!error || typeof error !== "object") return null;
  const record = error as {
    status?: unknown;
    response?: { status?: unknown };
    cause?: { status?: unknown };
  };
  const status = record.status ?? record.response?.status ?? record.cause?.status;
  return typeof status === "number" ? status : null;
}

function isAuthBlockedSubscribeError(error: unknown) {
  const status = getErrorStatus(error);
  return status === 401 || status === 403 || status === 404;
}

function isTrackedSession(entry: SyncEntry, sessionId: string) {
  return (entry.trackedSessionRefs.get(sessionId) ?? 0) > 0 || entry.retainedSessionTimers.has(sessionId);
}

function admitRelatedSession(entry: SyncEntry, sessionId: string) {
  if (!isTrackedSession(entry, sessionId)) retainSession(entry.input, entry, sessionId);
}

function discoverTaskSessions(entry: SyncEntry, parentId: string) {
  if (!isTrackedSession(entry, parentId)) return;
  const records = useSessionActivityStore.getState().recordsByWorkspaceId[entry.input.workspaceId];
  const visited = new Set([parentId]);
  const parents = [parentId];
  for (const parent of parents) {
    for (const child of records?.[parent]?.childSessionIds ?? []) {
      if (visited.has(child)) continue;
      visited.add(child);
      admitRelatedSession(entry, child);
      parents.push(child);
    }
  }
}

async function reconcileCloudChildren(entry: SyncEntry, parentId: string, signal?: AbortSignal) {
  if (!isCloudEngineBaseUrl(entry.input.baseUrl)) return;
  try {
    const readSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000);
    const token = entry.openworkToken;
    const snapshotStartedAt = Date.now();
    const children = await readCloudChildren(createSyncClient(entry.input.baseUrl, token), parentId, readSignal);
    if (readSignal.aborted || token !== entry.openworkToken || entry.input.visibleSessionId !== parentId
      || !isTrackedSession(entry, parentId) || syncs.get(syncKey(entry.input)) !== entry) return;
    for (const { info, status } of children) {
      if (entry.deletedSessions.has(info.id)) continue;
      applyEvent(entry, entry.input.workspaceId, { type: "session.created", properties: { info } });
      if (status && isLiveStatus(status)) {
        seedSessionStatus(entry.input.workspaceId, info.id, status, { snapshotStartedAt, engine: "v2" });
        void reconcileSessionMessages(entry, info.id);
      }
    }
  } catch {
  }
}

function getSessionUpdatedInfo(event: OpencodeEvent) {
  if (event.type !== "session.updated") return null;
  const props = event.properties;
  if (!props || typeof props !== "object") return null;
  const record = props as { sessionID?: unknown; info?: unknown };
  const info = record.info;
  if (!info || typeof info !== "object") return null;
  const sessionId = typeof record.sessionID === "string"
    ? record.sessionID
    : typeof (info as { id?: unknown }).id === "string"
      ? (info as { id: string }).id
      : "";
  if (!sessionId) return null;
  return { sessionId, info: info as Record<string, unknown> };
}

function getSessionCreatedInfo(event: OpencodeEvent): Session | null {
  if (event.type !== "session.created") return null;
  const props = event.properties;
  if (!props || typeof props !== "object") return null;
  const info = (props as { info?: unknown }).info;
  if (!info || typeof info !== "object") return null;
  const record = info as Partial<Session>;
  if (typeof record.id !== "string" || !record.id) return null;
  return record as Session;
}

function isLiveStatus(status: SessionStatus | null | undefined) {
  return status?.type === "busy" || status?.type === "retry";
}

function sessionIdFromProperties(properties: unknown) {
  if (!properties || typeof properties !== "object") return "";
  const sessionID = (properties as { sessionID?: unknown }).sessionID;
  return typeof sessionID === "string" ? sessionID : "";
}

function sessionErrorFromProperties(properties: unknown) {
  if (!properties || typeof properties !== "object") return undefined;
  return (properties as { error?: unknown }).error;
}

function permissionNotificationDetail(permission: PermissionRequest | PermissionV2Request) {
  if ("action" in permission) {
    return `A session is waiting for permission to ${permission.action.replace(/[._-]/g, " ")}.`;
  }
  return `A session is waiting for ${permission.permission} permission.`;
}

function questionNotificationText(question: QuestionRequest) {
  const prompt = question.questions.find((item) => item.question.trim())?.question.trim();
  return prompt ? `Question: ${prompt}` : undefined;
}

function latestAssistantMessageId(messages: UIMessage[]) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!message || message.role !== "assistant") continue;
    if (message.id.startsWith(SYNTHETIC_SESSION_ERROR_MESSAGE_PREFIX)) continue;
    return message.id;
  }
  return null;
}

function partHasVisibleAssistantOutput(part: Part) {
  if (part.type === "text" && part.synthetic) return false;
  if (part.type === "text" && part.ignored) return false;
  const partType = String(part.type);
  if ("text" in part && typeof part.text === "string" && part.text.trim().length > 0) return true;
  return partType === "tool" || partType === "file" || partType === "agent";
}

function observedModel(value: unknown) {
  const providerId = gatewayUsageProviderId(value);
  const modelId = gatewayUsageModelId(value);
  return providerId && modelId ? { providerId, modelId } : undefined;
}

function rememberDeltaPartKind(entry: SyncEntry, key: string, part?: Part) {
  const kinds = entry.deltaPartKinds;
  const pending = kinds.get(key) === "pending";
  kinds.delete(key);
  const kind = !part ? "pending" : part.type === "text" && !part.synthetic && !part.ignored ? "text"
    : part.type === "reasoning" ? "reasoning" : "hidden";
  kinds.set(key, kind);
  if (kinds.size > 1024) {
    const oldest = kinds.keys().next().value;
    if (oldest !== undefined) kinds.delete(oldest);
  }
  return pending && (kind === "text" || kind === "reasoning");
}

function clearTrackedSession(input: SyncOptions, entry: SyncEntry, sessionId: string) {
  if ((entry.trackedSessionRefs.get(sessionId) ?? 0) > 0) return;
  const queryClient = getReactQueryClient();
  const record = useSessionActivityStore.getState().recordsByWorkspaceId[input.workspaceId]?.[sessionId];
  if (
    entry.liveSessionIds.has(sessionId)
    || record?.runActive
    || record?.compacting
    || record?.waitingPermissionIds.length
    || record?.waitingQuestionIds.length
    || queryClient.getQueryData<PendingPermission[]>(permissionKey(input.workspaceId, sessionId))?.length
    || queryClient.getQueryData<PendingQuestion[]>(questionKey(input.workspaceId, sessionId))?.length
    || entry.permissionReconciles.has(sessionId)
    || entry.questionReconciles.has(sessionId)
  ) {
    retainSession(input, entry, sessionId);
    return;
  }
  const retained = entry.retainedSessionTimers.get(sessionId);
  if (retained) clearTimeout(retained.timer);
  entry.retainedSessionTimers.delete(sessionId);
  entry.runActiveObservedAt.delete(sessionId);
  entry.assistantMessageCompletedAt.delete(sessionId);
  entry.gatewayUsageRuns.delete(sessionId);
  cancelMessageReconciles(entry, sessionId);
  for (const [key, pending] of entry.pendingDeltas) {
    if (pending.sessionId === sessionId) entry.pendingDeltas.delete(key);
  }
  entry.deltaFlushBuffer = entry.deltaFlushBuffer.filter(
    (item) => item.sessionId !== sessionId,
  );
  if (entry.deltaFlushBuffer.length === 0) {
    entry.cancelDeltaFlush?.();
    entry.deltaFlushLane = null;
    entry.cancelDeltaFlush = null;
  }
  const hasOtherOwner = [...syncs.values()].some((other) =>
    other !== entry && other.input.workspaceId === input.workspaceId && isTrackedSession(other, sessionId));
  if (!hasOtherOwner) {
    queryClient.removeQueries({ queryKey: permissionKey(input.workspaceId, sessionId), exact: true });
    queryClient.removeQueries({ queryKey: questionKey(input.workspaceId, sessionId), exact: true });
    queryClient.removeQueries({ queryKey: transcriptKey(input.workspaceId, sessionId), exact: true });
    queryClient.removeQueries({ queryKey: statusKey(input.workspaceId, sessionId), exact: true });
    queryClient.removeQueries({ queryKey: todoKey(input.workspaceId, sessionId), exact: true });
  }
  scheduleWorkspaceDisposal(entry);
}

function retainSession(input: SyncOptions, entry: SyncEntry, sessionId: string, ttlMs = retainedSessionTtlMs) {
  const existing = entry.retainedSessionTimers.get(sessionId);
  const releaseAt = Date.now() + ttlMs;
  if (existing && existing.releaseAt <= releaseAt) return;
  if (existing) clearTimeout(existing.timer);
  entry.retainedSessionTimers.set(sessionId, {
    releaseAt,
    timer: setTimeout(() => {
      entry.retainedSessionTimers.delete(sessionId);
      clearTrackedSession(input, entry, sessionId);
    }, ttlMs),
  });
}

function workspaceHasBackgroundWork(entry: SyncEntry) {
  const { workspaceId, baseUrl } = entry.input;
  if (!isOpencodeV2BaseUrl(baseUrl)) return false;
  const shellBook = useBackgroundShellStore.getState().booksByWorkspaceId[workspaceId];
  const jobs = useBackgroundJobStore.getState().jobsByWorkspaceId[workspaceId] ?? [];
  return Object.keys(shellBook?.running ?? {}).length > 0 || jobs.some(({ job }) =>
    job.kind !== "shell" || !shellBook?.settled.includes(job.shellId));
}

function scheduleWorkspaceDisposal(entry: SyncEntry) {
  const key = syncKey(entry.input);
  if (syncs.get(key) !== entry || entry.refs > 0 || entry.retainedSessionTimers.size > 0 || entry.disposeTimer) return;
  entry.disposeTimer = setTimeout(() => {
    entry.disposeTimer = null;
    if (entry.refs > 0 || entry.retainedSessionTimers.size > 0 || entry.backgroundJobRead || entry.backgroundShellReads.size) return;
    if (workspaceHasBackgroundWork(entry)) {
      if (!entry.unsubscribeBackgroundWork) {
        const onChange = () => {
          if (!workspaceHasBackgroundWork(entry)) scheduleWorkspaceDisposal(entry);
        };
        const unsubscribeJobs = useBackgroundJobStore.subscribe(onChange);
        const unsubscribeShells = useBackgroundShellStore.subscribe(onChange);
        entry.unsubscribeBackgroundWork = () => { unsubscribeJobs(); unsubscribeShells(); };
      }
      return;
    }
    disposeWorkspaceSync(key, entry);
  }, workspaceSyncDisposeGraceMs);
}

function disposeWorkspaceSync(key: string, entry: SyncEntry) {
  if (entry.refs > 0 || syncs.get(key) !== entry) return;
  syncs.delete(key);
  entry.unsubscribeBackgroundWork?.();
  entry.unsubscribeBackgroundWork = null;
  if (entry.disposeTimer) {
    clearTimeout(entry.disposeTimer);
    entry.disposeTimer = null;
  }
  for (const { timer } of entry.retainedSessionTimers.values()) clearTimeout(timer);
  entry.retainedSessionTimers.clear();
  entry.cancelDeltaFlush?.();
  entry.deltaFlushLane = null;
  entry.cancelDeltaFlush = null;
  if (entry.statusReconcileTimer) clearTimeout(entry.statusReconcileTimer);
  entry.statusReconcileTimer = null;
  entry.statusReconcileAbort?.abort();
  entry.statusReconcileAbort = null;
  for (const controller of entry.permissionReconciles.values()) controller.abort();
  entry.permissionReconciles.clear();
  for (const controller of entry.questionReconciles.values()) controller.abort();
  entry.questionReconciles.clear();
  cancelMessageReconciles(entry);
  for (const controller of entry.backgroundShellReads) controller.abort();
  entry.backgroundShellReads.clear();
  entry.backgroundJobRead?.controller.abort();
  entry.shellInfo.clear();
  entry.liveSessionIds.clear();
  entry.runActiveObservedAt.clear();
  entry.assistantMessageCompletedAt.clear();
  entry.gatewayUsageRuns.clear();
  entry.titleRecovery?.dispose();
  entry.dispose();
  const { workspaceId, baseUrl } = entry.input;
  if (isOpencodeV2BaseUrl(baseUrl) && ![...syncs.values()].some((other) =>
    other.input.workspaceId === workspaceId && isOpencodeV2BaseUrl(other.input.baseUrl))) {
    useBackgroundJobStore.getState().update(workspaceId, () => []);
    useBackgroundShellStore.getState().update(workspaceId, (book) => Object.keys(book.running).length
      ? { ...book, running: {} } : book);
  }
}

function releaseRetainedSessionSoon(input: SyncOptions, entry: SyncEntry, sessionId: string) {
  if (!entry.retainedSessionTimers.has(sessionId)) return;
  retainSession(input, entry, sessionId, idleRetainedSessionTtlMs);
}

type PermissionSeed = PermissionRequest | PermissionV2Request;

function isV2PermissionRequest(permission: PermissionSeed): permission is PermissionV2Request {
  return "action" in permission;
}

function legacyPermissionWithReceivedAt(permission: PermissionRequest, receivedAt: number): PendingPermission {
  return { ...permission, receivedAt, protocol: "legacy" };
}

function v2PermissionKind(action: string): string {
  if (action === "external_directory") return "external_directory";
  if (action.endsWith(".external_directory")) return "external_directory";
  if (action === "file.read") return "read";
  if (action === "file.edit" || action === "file.write") return "edit";
  return action;
}

function v2PermissionWithReceivedAt(permission: PermissionV2Request, receivedAt: number): PendingPermission {
  const metadata: Record<string, unknown> = {
    ...(permission.metadata ?? {}),
    action: permission.action,
  };
  if (permission.save?.length) metadata.save = permission.save.join(", ");
  return {
    id: permission.id,
    sessionID: permission.sessionID,
    permission: v2PermissionKind(permission.action),
    patterns: permission.resources,
    metadata,
    always: permission.save ?? [],
    ...(permission.source ? { tool: { messageID: permission.source.messageID, callID: permission.source.callID } } : {}),
    receivedAt,
    protocol: "v2",
    v2: {
      action: permission.action,
      resources: permission.resources,
      ...(permission.save ? { save: permission.save } : {}),
    },
  };
}

function permissionWithReceivedAt(permission: PermissionSeed, receivedAt: number): PendingPermission {
  return isV2PermissionRequest(permission)
    ? v2PermissionWithReceivedAt(permission, receivedAt)
    : legacyPermissionWithReceivedAt(permission, receivedAt);
}

function questionWithReceivedAt(question: QuestionRequest, receivedAt: number): PendingQuestion {
  return { ...question, receivedAt };
}

function sortPermissions(a: PendingPermission, b: PendingPermission) {
  return a.receivedAt - b.receivedAt || a.id.localeCompare(b.id);
}

function sortQuestions(a: PendingQuestion, b: PendingQuestion) {
  return a.receivedAt - b.receivedAt || a.id.localeCompare(b.id);
}

const settledQuestionsKey = (workspaceId: string, sessionId: string) =>
  [...questionKey(workspaceId, sessionId), "settled"];
const settledPermissionsKey = (workspaceId: string, sessionId: string) =>
  [...permissionKey(workspaceId, sessionId), "settled"];

export function settlePermissionState(workspaceId: string, sessionId: string, requestId: string) {
  const queryClient = getReactQueryClient();
  queryClient.setQueryData<string[]>(settledPermissionsKey(workspaceId, sessionId), (current = []) =>
    current.includes(requestId) ? current : [...current, requestId],
  );
  queryClient.setQueryData<PendingPermission[]>(permissionKey(workspaceId, sessionId), (current = []) =>
    current.filter((permission) => permission.id !== requestId),
  );
  useSessionActivityStore.getState().setWaitingRequest(workspaceId, sessionId, "permission", requestId, false);
}

export function settleQuestionState(workspaceId: string, sessionId: string, requestId: string) {
  const queryClient = getReactQueryClient();
  queryClient.setQueryData<string[]>(settledQuestionsKey(workspaceId, sessionId), (current = []) =>
    current.includes(requestId) ? current : [...current, requestId],
  );
  queryClient.setQueryData<PendingQuestion[]>(questionKey(workspaceId, sessionId), (current = []) =>
    current.filter((question) => question.id !== requestId),
  );
  useSessionActivityStore.getState().setWaitingRequest(workspaceId, sessionId, "question", requestId, false);
}

function settleOrphanedInteractions(workspaceId: string, sessionId: string, terminalCallIds: ReadonlySet<string>) {
  if (terminalCallIds.size === 0) return;
  const queryClient = getReactQueryClient();
  for (const question of queryClient.getQueryData<PendingQuestion[]>(questionKey(workspaceId, sessionId)) ?? []) {
    if (isOrphanedInteraction(question.tool, terminalCallIds)) settleQuestionState(workspaceId, sessionId, question.id);
  }
  for (const permission of queryClient.getQueryData<PendingPermission[]>(permissionKey(workspaceId, sessionId)) ?? []) {
    if (isOrphanedInteraction(permission.tool, terminalCallIds)) settlePermissionState(workspaceId, sessionId, permission.id);
  }
}

function terminalTranscriptCallIds(workspaceId: string, sessionId: string) {
  return terminalTranscriptToolCallIds(getReactQueryClient().getQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId)) ?? []);
}

export function seedPermissionState(
  workspaceId: string,
  sessionId: string,
  permissions: PermissionSeed[],
  options: { snapshotStartedAt?: number; snapshotRevision?: number } = {},
) {
  const queryClient = getReactQueryClient();
  const now = Date.now();
  const settled = new Set(queryClient.getQueryData<string[]>(settledPermissionsKey(workspaceId, sessionId)) ?? []);
  const terminalCallIds = terminalTranscriptCallIds(workspaceId, sessionId);
  for (const permission of permissions) {
    if (!isV2PermissionRequest(permission) && isOrphanedInteraction(permission.tool, terminalCallIds)) settled.add(permission.id);
  }
  const changedDuringRead = options.snapshotRevision === undefined
    || options.snapshotRevision !== (queryClient.getQueryState(permissionKey(workspaceId, sessionId))?.dataUpdateCount ?? 0);
  const snapshotKey = [...permissionKey(workspaceId, sessionId), "snapshot-started-at"];
  if (options.snapshotStartedAt !== undefined) {
    if (options.snapshotStartedAt < (queryClient.getQueryData<number>(snapshotKey) ?? 0)) return;
    queryClient.setQueryData(snapshotKey, options.snapshotStartedAt);
    const ids = new Set(permissions.filter((permission) => permission.sessionID === sessionId).map((permission) => permission.id));
    for (const permission of queryClient.getQueryData<PendingPermission[]>(permissionKey(workspaceId, sessionId)) ?? []) {
      if (!ids.has(permission.id) && (!changedDuringRead || permission.receivedAt < options.snapshotStartedAt)) settled.add(permission.id);
    }
    queryClient.setQueryData(settledPermissionsKey(workspaceId, sessionId), [...settled]);
  }
  const nextPermissions = queryClient.setQueryData<PendingPermission[]>(permissionKey(workspaceId, sessionId), (current = []) => {
    const receivedAtById = new Map(current.map((permission) => [permission.id, permission.receivedAt]));
    const seeded = permissions.flatMap((permission) =>
      permission.sessionID === sessionId && !settled.has(permission.id)
        ? [permissionWithReceivedAt(permission, receivedAtById.get(permission.id) ?? now)] : [],
    );
    const seededIds = new Set(seeded.map((permission) => permission.id));
    const snapshotStartedAt = options.snapshotStartedAt;
    const liveAfterSnapshot =
      typeof snapshotStartedAt === "number"
        ? current.filter(
            (permission) =>
              permission.sessionID === sessionId &&
              changedDuringRead &&
              permission.receivedAt >= snapshotStartedAt &&
              !seededIds.has(permission.id),
          )
        : [];
    return [...seeded, ...liveAfterSnapshot].sort(sortPermissions);
  });
  useSessionActivityStore.getState().replaceWaitingRequests(
    workspaceId,
    sessionId,
    "permission",
    (nextPermissions ?? []).map((permission) => permission.id),
  );
}

export function seedQuestionState(
  workspaceId: string,
  sessionId: string,
  questions: QuestionRequest[],
  options: { snapshotStartedAt?: number; snapshotRevision?: number } = {},
) {
  const queryClient = getReactQueryClient();
  const now = Date.now();
  const settled = new Set(queryClient.getQueryData<string[]>(settledQuestionsKey(workspaceId, sessionId)) ?? []);
  const terminalCallIds = terminalTranscriptCallIds(workspaceId, sessionId);
  for (const question of questions) {
    if (isOrphanedInteraction(question.tool, terminalCallIds)) settled.add(question.id);
  }
  const changedDuringRead = options.snapshotRevision === undefined
    || options.snapshotRevision !== (queryClient.getQueryState(questionKey(workspaceId, sessionId))?.dataUpdateCount ?? 0);
  const snapshotKey = [...questionKey(workspaceId, sessionId), "snapshot-started-at"];
  if (options.snapshotStartedAt !== undefined) {
    if (options.snapshotStartedAt < (queryClient.getQueryData<number>(snapshotKey) ?? 0)) return;
    queryClient.setQueryData(snapshotKey, options.snapshotStartedAt);
  }
  const nextQuestions = queryClient.setQueryData<PendingQuestion[]>(questionKey(workspaceId, sessionId), (current = []) => {
    const receivedAtById = new Map(current.map((question) => [question.id, question.receivedAt]));
    const seeded = questions.flatMap((question) =>
      question.sessionID === sessionId && !settled.has(question.id)
        ? [questionWithReceivedAt(question, receivedAtById.get(question.id) ?? now)] : [],
    );
    const seededIds = new Set(seeded.map((question) => question.id));
    const snapshotStartedAt = options.snapshotStartedAt;
    const liveAfterSnapshot =
      typeof snapshotStartedAt === "number"
        ? current.filter(
            (question) =>
              question.sessionID === sessionId &&
              changedDuringRead &&
              question.receivedAt >= snapshotStartedAt &&
              !seededIds.has(question.id),
          )
        : [];
    return [...seeded, ...liveAfterSnapshot].sort(sortQuestions);
  });
  useSessionActivityStore.getState().replaceWaitingRequests(
    workspaceId,
    sessionId,
    "question",
    (nextQuestions ?? []).map((question) => question.id),
  );
}

function fileProviderMetadata(part: FilePart) {
  if (part.source) {
    return { opencode: { partId: part.id, source: part.source } };
  }
  return { opencode: { partId: part.id } };
}

function toFileUIPart(part: FilePart): UIMessage["parts"][number] {
  return {
    type: "file",
    url: part.url,
    filename: part.filename,
    mediaType: part.mime,
    providerMetadata: fileProviderMetadata(part),
  };
}

function toFileSourceUIPart(part: FilePart): UIMessage["parts"][number] | null {
  const source = part.source;
  if (!source) return null;

  const sourceId = `${part.id}:source`;
  const providerMetadata = { opencode: { partId: sourceId, sourcePartId: part.id, source } };

  if (source.type === "resource") {
    if (source.uri.startsWith("http://")) {
      return { type: "source-url", sourceId, url: source.uri, title: source.uri, providerMetadata };
    }
    if (source.uri.startsWith("https://")) {
      return { type: "source-url", sourceId, url: source.uri, title: source.uri, providerMetadata };
    }
    return { type: "source-document", sourceId, mediaType: part.mime, title: source.uri, providerMetadata };
  }

  if (source.type === "symbol") {
    return { type: "source-document", sourceId, mediaType: part.mime, title: source.name, filename: source.path, providerMetadata };
  }

  return { type: "source-document", sourceId, mediaType: part.mime, title: source.path, filename: source.path, providerMetadata };
}

function toFileUIParts(part: FilePart): UIMessage["parts"] {
  const sourcePart = toFileSourceUIPart(part);
  if (sourcePart) return [toFileUIPart(part), sourcePart];
  return [toFileUIPart(part)];
}

function toUIPart(part: Part): UIMessage["parts"][number] | null {
  if (part.type === "text") {
    return textPartToUIPart(part);
  }
  if (part.type === "reasoning") {
    return {
      type: "reasoning",
      text: part.text,
      state: "done",
      providerMetadata: { opencode: { partId: part.id, ...reasoningTime(part) } },
    };
  }
  if (part.type === "file") {
    return toFileUIPart(part);
  }
  if (part.type === "tool") {
    if (part.tool === STRUCTURED_OUTPUT_TOOL) {
      return parseStructuredOutputUIPart(part);
    }
    return parseDynamicToolUIPart(part);
  }
  if (part.type === "agent") {
    return {
      type: "text",
      text: part.name ? `@${part.name}` : "@agent",
      state: "done",
      providerMetadata: { opencode: { partId: part.id, ...(part.name ? { agentMention: part.name } : {}) } },
    };
  }
  if (part.type === "step-start") return { type: "step-start" };
  return null;
}

function toUIParts(part: Part): UIMessage["parts"] {
  if (part.type === "text" && part.synthetic) return attachmentNoteToUIParts(part);
  if (part.type === "file") return toFileUIParts(part);
  const mapped = toUIPart(part);
  if (!mapped) return [];
  if (part.type === "tool" && part.tool === STRUCTURED_OUTPUT_TOOL) return [mapped];
  if (part.type === "tool" && part.state.status === "completed" && part.state.attachments) {
    return [mapped, ...withToolAttachmentOwner(part.state.attachments.flatMap(toFileUIParts), part.callID)];
  }
  return [mapped];
}

function keepFirstCreated<T extends { opencode: object }>(metadata: T, firstCreated: number | null): T {
  const created: unknown = Reflect.get(metadata.opencode, "created");
  if (firstCreated === null || typeof created !== "number" || created <= firstCreated) return metadata;
  return { ...metadata, opencode: { ...metadata.opencode, created: firstCreated } };
}

function upsertMessage(messages: UIMessage[], next: UIMessage) {
  const index = messages.findIndex((message) => message.id === next.id);
  if (next.metadata !== undefined) {
    const existing = messages[index];
    const merged = existing ? { ...existing, ...next, metadata: keepFirstCreated(mergeReplyMetadata(existing.metadata, next.metadata), messageCreated(existing)), parts: next.parts.length > 0 ? next.parts : existing.parts } : next;
    return upsertMessageByChronology(messages, merged);
  }
  if (index === -1) return [...messages, next];
  return messages.map((message, messageIndex) =>
    messageIndex === index
      ? {
          ...message,
          ...next,
          parts: next.parts.length > 0 ? next.parts : message.parts,
        }
      : message,
  );
}

function upsertPart(messages: UIMessage[], messageId: string, partId: string, next: UIMessage["parts"][number]) {
  return messages.map((message) => {
    if (message.id !== messageId) return message;
    const index = message.parts.findIndex((part) =>
      ("toolCallId" in part && part.toolCallId === partId) || getPartMetadataId(part) === partId,
    );
    if (index === -1) {
      return { ...message, parts: [...message.parts, next] };
    }
    const parts = message.parts.slice();
    parts[index] = next;
    return { ...message, parts };
  });
}

const SHELL_INFO_LIMIT = 200;

function eventRecord(event: OpencodeEvent): Record<string, unknown> {
  const props = event.properties;
  return props && typeof props === "object" && !Array.isArray(props) ? { ...props } : {};
}

function stringField(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  return typeof value === "string" ? value : "";
}

function applyBackgroundShellEvent(entry: SyncEntry, workspaceId: string, event: OpencodeEvent) {
  const store = useBackgroundShellStore.getState();
  if (!isOpencodeV2BaseUrl(entry.input.baseUrl)) return;
  const props = eventRecord(event);
  if (event.type === SHELL_CREATED_EVENT) {
    const shell = readEngineShell(props);
    if (!shell?.sessionID) return;
    entry.shellInfo.delete(shell.id);
    entry.shellInfo.set(shell.id, shell);
    if (entry.shellInfo.size > SHELL_INFO_LIMIT) {
      const oldest = entry.shellInfo.keys().next().value;
      if (oldest !== undefined) entry.shellInfo.delete(oldest);
    }
    return;
  }
  if (event.type === SHELL_EXITED_EVENT || event.type === SHELL_DELETED_EVENT) {
    const id = stringField(props, "id");
    if (!id) return;
    entry.shellInfo.delete(id);
    store.update(workspaceId, (book) => settleBackgroundShell(book, id));
    return;
  }
  if (event.type === BACKGROUND_SHELL_FINISHED_EVENT) {
    const id = stringField(props, "shellID");
    if (id) store.update(workspaceId, (book) => settleBackgroundShell(book, id));
    return;
  }
  if (event.type === BACKGROUND_SHELL_STARTED_EVENT) {
    const id = stringField(props, "shellID");
    const sessionId = sessionIdFromProperties(props);
    if (!id || !sessionId || entry.deletedSessions.has(sessionId)) return;
    const info = entry.shellInfo.get(id);
    const startedAt = typeof props.startedAt === "number" ? props.startedAt : Date.now();
    store.update(workspaceId, (book) => addBackgroundShell(book, {
      id,
      sessionId,
      command: stringField(props, "command") || info?.command || "",
      startedAt: info?.startedAt || startedAt,
      observedAt: Date.now(),
    }));
  }
}

function applyFollowUpDeliveryEvent(workspaceId: string, event: OpencodeEvent) {
  const props = eventRecord(event);
  const sessionId = sessionIdFromProperties(props);
  const messageId = stringField(props, "messageID");
  if (!sessionId || !messageId) return;
  useFollowUpDeliveryStore.getState().update(workspaceId, (book) => event.type === FOLLOW_UP_WAITING_EVENT
    ? addWaitingFollowUp(book, sessionId, messageId)
    : settleWaitingFollowUp(book, sessionId, messageId));
}

function isBackgroundShellEvent(event: OpencodeEvent) {
  return event.type === SHELL_CREATED_EVENT || event.type === SHELL_EXITED_EVENT || event.type === SHELL_DELETED_EVENT
    || event.type === BACKGROUND_SHELL_STARTED_EVENT || event.type === BACKGROUND_SHELL_FINISHED_EVENT;
}

const historyBackgroundShellIds = new Map<string, Set<string>>();

function historyBackgroundShellKey(workspaceId: string, sessionId: string) {
  return JSON.stringify([workspaceId, sessionId]);
}

function rememberHistoryBackgroundShells(workspaceId: string, snapshot: OpenworkSessionHistory) {
  const ids = new Set<string>();
  for (const message of snapshot.messages) {
    for (const part of message.parts) {
      if (part.type !== "tool" || !("metadata" in part.state)) continue;
      const shellId = backgroundShellIdFromToolMetadata(part.state.metadata);
      if (shellId) ids.add(shellId);
    }
  }
  const key = historyBackgroundShellKey(workspaceId, snapshot.session.id);
  if (ids.size === 0) return;
  const known = historyBackgroundShellIds.get(key) ?? new Set<string>();
  for (const id of ids) known.add(id);
  historyBackgroundShellIds.delete(key);
  historyBackgroundShellIds.set(key, known);
  if (historyBackgroundShellIds.size > SHELL_INFO_LIMIT) {
    const oldest = historyBackgroundShellIds.keys().next().value;
    if (oldest !== undefined) historyBackgroundShellIds.delete(oldest);
  }
}

async function reconcileBackgroundShells(entry: SyncEntry, scope: "all" | string) {
  if (!isOpencodeV2BaseUrl(entry.input.baseUrl)) return;
  const controller = new AbortController();
  entry.backgroundShellReads.add(controller);
  const startedAt = Date.now();
  try {
    const listed = await runningShellFetcher(entry.input.baseUrl, entry.openworkToken,
      AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]));
    if (controller.signal.aborted || syncs.get(syncKey(entry.input)) !== entry) return;
    const workspaceId = entry.input.workspaceId;
    const records = useSessionActivityStore.getState().recordsByWorkspaceId[workspaceId] ?? {};
    useBackgroundShellStore.getState().update(workspaceId, (book) => resyncBackgroundShells(book, {
      listed: listed.filter((shell) => !shell.sessionID || !entry.deletedSessions.has(shell.sessionID)),
      startedAt,
      sessionIds: scope === "all" ? "all" : new Set([scope]),
      admit: (shell) => {
        if (historyBackgroundShellIds.get(historyBackgroundShellKey(workspaceId, shell.sessionID))?.has(shell.id)) return true;
        const record = records[shell.sessionID];
        return record !== undefined && !record.runActive;
      },
    }));
  } catch {
  } finally {
    entry.backgroundShellReads.delete(controller);
    scheduleWorkspaceDisposal(entry);
  }
}

export async function refreshWorkspaceRunningJobs(input: Pick<SyncOptions, "workspaceId" | "baseUrl">) {
  if (!isOpencodeV2BaseUrl(input.baseUrl)) return;
  const key = syncKey(input);
  const entry = syncs.get(key);
  if (!entry) return;
  if (entry.backgroundJobRead) {
    entry.backgroundJobRead.dirty = true;
    return;
  }
  const controller = new AbortController();
  const read: BackgroundJobRead = { controller, dirty: false, updates: new Map() };
  entry.backgroundJobRead = read;
  try {
    do {
      read.dirty = false;
      read.updates.clear();
      try {
        const client = createClientV2(input.baseUrl, undefined, { token: entry.openworkToken });
        const listed = unwrap(await client.listRunningWorkspaceJobs({
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]),
        }));
        if (controller.signal.aborted) return;
        const unchanged = listed.filter(({ sessionId, job }) => !entry.deletedSessions.has(sessionId) && !read.updates.has(job.id));
        const updated = [...read.updates.values()].flatMap((job) => job && !entry.deletedSessions.has(job.sessionId) ? [job] : []);
        useBackgroundJobStore.getState().update(input.workspaceId, () => [...unchanged, ...updated]);
      } catch {
      }
    } while (read.dirty && !controller.signal.aborted);
  } finally {
    entry.backgroundJobRead = null;
    scheduleWorkspaceDisposal(entry);
  }
}

function applyJobUpdate(entry: SyncEntry, workspaceId: string, sessionId: string, info: unknown) {
  if (entry.deletedSessions.has(sessionId)) return;
  if (info && typeof info === "object" && "id" in info && typeof info.id === "string"
    && "status" in info && typeof info.status === "string") {
    const id = info.id;
    const job = readWorkspaceRunningJob(info);
    if (info.status !== "running" || job?.sessionId === sessionId) {
      entry.backgroundJobRead?.updates.set(id, job);
      useBackgroundJobStore.getState().update(workspaceId, (jobs) => replaceBackgroundJob(jobs, id, job));
      return;
    }
  }
  void refreshWorkspaceRunningJobs(entry.input);
}

function applyEvent(entry: SyncEntry, workspaceId: string, event: OpencodeEvent) {
  observeModelsTaskEvent(workspaceId, event);
  const queryClient = getReactQueryClient();
  const input = entry.input;

  if (event.type === "openwork.inbox.changed") {
    const sessionId = sessionIdFromProperties(event.properties);
    if (sessionId) void refreshDurableInbox(queryClient, workspaceId, sessionId);
    return;
  }

  if (event.type === SESSION_JOB_UPDATED) {
    const sessionId = sessionIdFromProperties(event.properties);
    if (sessionId) {
      void refreshSessionJobs(workspaceId, sessionId);
      if (isOpencodeV2BaseUrl(input.baseUrl)) applyJobUpdate(entry, workspaceId, sessionId, eventRecord(event).info);
    }
    return;
  }

  if (event.type === "openwork.message.refresh") {
    const sessionId = sessionIdFromProperties(event.properties);
    const props = event.properties;
    const messageId = props && typeof props === "object" && "messageID" in props ? props.messageID : undefined;
    const partId = props && typeof props === "object" && "partID" in props ? props.partID : undefined;
    const declared = typeof partId === "string" && (queryClient.getQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId)) ?? [])
      .some((message) => message.id === messageId && message.parts.some((part) =>
        (part.type === "text" || part.type === "reasoning") && getPartMetadataId(part) === partId));
    if (!declared && typeof messageId === "string" && messageId) reconcileSessionMessages(entry, sessionId, messageId);
    else if (messageId === undefined && sessionId) reconcileSessionMessages(entry, sessionId);
    return;
  }

  if (isBackgroundShellEvent(event)) {
    applyBackgroundShellEvent(entry, workspaceId, event);
    return;
  }

  if (event.type === FOLLOW_UP_WAITING_EVENT || event.type === FOLLOW_UP_SETTLED_EVENT) {
    const sessionId = sessionIdFromProperties(event.properties);
    const messageId = sessionTurnMessageId(event.properties);
    if (sessionId && messageId && event.type === FOLLOW_UP_SETTLED_EVENT) {
      taskTurns.delivered(taskTurnScope(entry.input.baseUrl, sessionId), messageId);
    }
    applyFollowUpDeliveryEvent(workspaceId, event);
    return;
  }

  if (event.type.startsWith("session.execution.") || event.type === "session.status") {
    const props = event.properties;
    const sessionId = sessionIdFromProperties(props);
    const sequence = props && typeof props === "object" && "sequence" in props ? props.sequence : undefined;
    if (sessionId && typeof sequence === "number") {
      if (sequence <= (entry.nativeSequenceBySession.get(sessionId)?.sequence ?? -1)) return;
      entry.nativeSequenceBySession.set(sessionId, { sequence, revision: ++entry.nativeSequenceRevision });
    }
  }

  if (event.type.startsWith("session.execution.")) {
    const sessionId = sessionIdFromProperties(event.properties);
    if (!sessionId) return;
    if (event.type === "session.execution.started") {
      entry.nativeTerminalSessions.delete(sessionId);
      applySessionRunStatus(entry, workspaceId, sessionId, { type: "busy" });
      taskTurns.running(taskTurnScope(entry.input.baseUrl, sessionId), observedModel(event.properties), sessionTurnMessageId(event.properties));
      const usageRun = entry.gatewayUsageRuns.get(sessionId);
      if (usageRun) {
        usageRun.providerId = gatewayUsageProviderId(event.properties);
        usageRun.modelId = gatewayUsageModelId(event.properties);
        const props = event.properties;
        const timestamp = props && typeof props === "object" && "timestamp" in props ? props.timestamp : undefined;
        if (typeof timestamp === "number" && Number.isFinite(timestamp) && timestamp > 0) usageRun.startedAt = timestamp;
      }
    } else if (event.type === "session.execution.progress") {
      clearSessionRetry(entry, workspaceId, sessionId);
    } else if (event.type === "session.execution.failed") {
      entry.nativeTerminalSessions.add(sessionId);
      applyEvent(entry, workspaceId, { type: "session.error", properties: event.properties });
      void reconcileSessionPermissions(entry, sessionId);
    } else if (event.type === "session.execution.succeeded") {
      entry.nativeTerminalSessions.add(sessionId);
      applySessionRunStatus(entry, workspaceId, sessionId, idleStatus, { completed: true, terminalEvent: true, messageId: sessionTurnMessageId(event.properties) });
    } else if (event.type === "session.execution.interrupted") {
      const props = event.properties;
      const reason = props && typeof props === "object" && "reason" in props ? props.reason : undefined;
      if (reason === "user") {
        entry.nativeTerminalSessions.add(sessionId);
        taskTurns.interrupted(taskTurnScope(entry.input.baseUrl, sessionId), sessionTurnMessageId(props));
        applySessionRunStatus(entry, workspaceId, sessionId, idleStatus, { completed: false, terminalEvent: true });
      } else {
        clearSessionRetry(entry, workspaceId, sessionId);
        entry.liveSessionIds.add(sessionId);
        scheduleActiveSessionStatusReconciliation(entry);
        void reconcileSessionPermissions(entry, sessionId);
        void reconcileSessionQuestions(entry, sessionId);
      }
    }
    return;
  }

  if (event.type === "session.created") {
    const session = getSessionCreatedInfo(event);
    if (!session) return;
    if (session.parentID && isTrackedSession(entry, session.parentID)) {
      if (isCloudEngineBaseUrl(input.baseUrl)) {
        useSessionActivityStore.getState().linkChild(workspaceId, session.parentID, session.id);
      }
      admitRelatedSession(entry, session.id);
      discoverTaskSessions(entry, session.id);
    }
    for (const listener of entry.sessionCreatedListeners.keys()) listener(session);
    return;
  }

  if (event.type === AUTO_ROUTES_EVENT) {
    const props = event.properties;
    if (!props || typeof props !== "object") return;
    const sessionId = Reflect.get(props, "sessionID");
    if (typeof sessionId === "string") useAutoRouteStore.getState().publish(sessionId, autoRouterReplyRoutes(Reflect.get(props, "routes")));
    return;
  }

  if (event.type === "session.updated") {
    const update = getSessionUpdatedInfo(event);
    if (!update) return;
    for (const listener of entry.sessionUpdatedListeners.keys()) listener(update);
    const title = typeof update.info.title === "string" ? update.info.title : "";
    if (title && !isGeneratedSessionTitle(title)) entry.titleRecovery?.resolve(update.sessionId);
    if (!isTrackedSession(entry, update.sessionId)) return;
    const revert = (update.info as { revert?: OpenworkSessionSnapshot["session"]["revert"] }).revert;
    queryClient.setQueryData(sessionMetadataKey(input, update.sessionId), { revert });
    queryClient.setQueryData<OpenworkSessionHistory>(
      snapshotKey(workspaceId, update.sessionId),
      (current) => {
        if (!current) return current;
        return { ...current, session: { ...current.session, revert } };
      },
    );
    return;
  }

  if (event.type === "session.deleted") {
    const props = (event.properties ?? {}) as { sessionID?: string; info?: { id?: string } };
    const sessionId = props.sessionID ?? props.info?.id ?? "";
    if (!sessionId) return;
    cancelMessageReconciles(entry, sessionId);
    entry.permissionReconciles.get(sessionId)?.abort();
    entry.permissionReconciles.delete(sessionId);
    entry.questionReconciles.get(sessionId)?.abort();
    entry.questionReconciles.delete(sessionId);
    const record = useSessionActivityStore.getState().recordsByWorkspaceId[workspaceId]?.[sessionId];
    for (const requestId of new Set([
      ...(record?.waitingPermissionIds ?? []),
      ...(queryClient.getQueryData<PendingPermission[]>(permissionKey(workspaceId, sessionId)) ?? []).map((request) => request.id),
    ])) {
      settlePermissionState(workspaceId, sessionId, requestId);
    }
    for (const requestId of new Set([
      ...(record?.waitingQuestionIds ?? []),
      ...(queryClient.getQueryData<PendingQuestion[]>(questionKey(workspaceId, sessionId)) ?? []).map((request) => request.id),
    ])) {
      settleQuestionState(workspaceId, sessionId, requestId);
    }
    queryClient.removeQueries({ queryKey: permissionKey(workspaceId, sessionId), exact: true });
    queryClient.removeQueries({ queryKey: questionKey(workspaceId, sessionId), exact: true });
    void closeSessionBrowserTabs(sessionId);
    entry.titleRecovery?.resolve(sessionId);
    useSessionActivityStore.getState().removeSession(workspaceId, sessionId);
    useBackgroundShellStore.getState().update(workspaceId, (book) => clearBackgroundShellSession(book, sessionId));
    if (isOpencodeV2BaseUrl(input.baseUrl)) {
      entry.deletedSessions.add(sessionId);
      useBackgroundJobStore.getState().update(workspaceId, (jobs) => jobs.filter((job) => job.sessionId !== sessionId));
    }
    useFollowUpDeliveryStore.getState().update(workspaceId, (book) => clearWaitingFollowUps(book, sessionId));
    historyBackgroundShellIds.delete(historyBackgroundShellKey(workspaceId, sessionId));
    useWorkbenchStore.getState().closeTab({ workspaceId, sessionId });
    stopTrackingLiveSession(entry, sessionId);
    for (const listener of entry.sessionDeletedListeners.keys()) listener(sessionId);
    clearTrackedSession(input, entry, sessionId);
    return;
  }

  if (event.type === "session.error") {
    const sessionId = sessionIdFromProperties(event.properties);
    if (sessionId) {
      const sessionError = sessionErrorFromProperties(event.properties);
      const turnModel = taskTurns.model(taskTurnScope(entry.input.baseUrl, sessionId));
      const credentialRun = entry.gatewayUsageRuns.get(sessionId);
      const failedModel = credentialRun && !credentialRun.completed && !credentialRun.failed && credentialRun.providerId && credentialRun.modelId
        ? credentialRun : turnModel;
      const errorPresentation = presentOpencodeSessionError(sessionError, undefined, {
        providerID: failedModel?.providerId, modelID: failedModel?.modelId,
      });
      if (credentialRun) {
        const active = !credentialRun.failed && !credentialRun.completed;
        credentialRun.failed = true;
        if (active && credentialRun.providerId && isProviderCredentialRejection(sessionError)) {
          useProviderCredentialHealth.getState().observe(workspaceId, credentialRun.providerId, "rejected", credentialRun.startedAt);
        } else if (active && credentialRun.providerId && credentialRun.modelId && errorPresentation.kind === "provider-access-denied") {
          useProviderCredentialHealth.getState().denyModel(workspaceId, credentialRun.providerId, credentialRun.modelId, credentialRun.startedAt);
        }
      }
      if (errorPresentation.gatewayUsage) void queryClient.invalidateQueries({ queryKey: gatewayUsageQueryPrefix });
      const errorText = describeOpencodeSessionError(sessionError);
      const terminal = taskTurns.fail(taskTurnScope(entry.input.baseUrl, sessionId),
        (model, routeModel) => taskRunErrorAnalytics(sessionError, errorPresentation, model, routeModel), {
          messageId: sessionTurnMessageId(event.properties), aborted: errorPresentation.kind === "aborted",
        });
      if (terminal?.outcome === "errored") trackTaskFailed(sessionId, terminal.duration);
      askAfterFreeModelError({ sessionId, baseUrl: entry.input.baseUrl, token: entry.openworkToken, model: turnModel,
        hasImages: () => transcriptHasImages(workspaceId, sessionId) }, errorPresentation);
      notifyDesktopEvent({ type: "task.failed", sessionId, errorText });
      useSessionActivityStore.getState().setError(workspaceId, sessionId, errorText);
      stopTrackingLiveSession(entry, sessionId);
      void reconcileSessionQuestions(entry, sessionId);
      if (isTrackedSession(entry, sessionId)) {
        flushSessionDeltas(entry, workspaceId, sessionId);
        void refreshSessionTodos(workspaceId, sessionId);
        queryClient.setQueryData(statusKey(workspaceId, sessionId), idleStatus);
        queryClient.setQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId), (current = []) => {
          const turnKey = latestAssistantMessageId(current) ?? sessionId;
          const message = createSessionErrorUIMessage(turnKey, errorPresentation);
          if (terminal?.outcome === "errored") rememberFailedTurn(message, terminal.turnId);
          return upsertMessage(current, message);
        });
        void queryClient.invalidateQueries({
          queryKey: snapshotKey(workspaceId, sessionId),
          exact: true,
        });
      }
      for (const listener of entry.sessionStatusListeners.keys()) listener({ sessionId, status: idleStatus });
    }
    return;
  }

  if (event.type === "session.next.compaction.started" || event.type === "session.compaction.started"
    || event.type === "session.compaction.delta") {
    const sessionId = sessionIdFromProperties(event.properties);
    const activity = useSessionActivityStore.getState();
    if (sessionId && !activity.recordsByWorkspaceId[workspaceId]?.[sessionId]?.compacting) {
      activity.setCompacting(workspaceId, sessionId, true);
    }
    return;
  }

  if (event.type === "session.next.compaction.ended" || event.type === "session.compacted"
    || event.type === "session.compaction.ended" || event.type === "session.compaction.failed") {
    const sessionId = sessionIdFromProperties(event.properties);
    if (sessionId) {
      const outcome = event.type === "session.compaction.failed" ? "failed" : "completed";
      useSessionActivityStore.getState().setCompacting(workspaceId, sessionId, false, outcome);
      void queryClient.invalidateQueries({ queryKey: sessionContextKey(workspaceId, sessionId) });
    }
    return;
  }

  if (event.type === "session.status") {
    const props = (event.properties ?? {}) as { sessionID?: string; status?: SessionStatus };
    if (!props.sessionID || !props.status) return;
    applySessionRunStatus(entry, workspaceId, props.sessionID, props.status, { source: "stream" });
    const { sessionID } = props;
    void askAfterFreeModelRetries({ sessionId: sessionID, baseUrl: entry.input.baseUrl, token: entry.openworkToken, hasImages: () => transcriptHasImages(workspaceId, sessionID),
      model: taskTurns.model(taskTurnScope(entry.input.baseUrl, sessionID)) }, props.status).catch(() => undefined);
    return;
  }

  if (event.type === "todo.updated") {
    const props = (event.properties ?? {}) as { sessionID?: string; todos?: Todo[] };
    if (!props.sessionID || !props.todos) return;
    if (!isTrackedSession(entry, props.sessionID)) return;
    queryClient.setQueryData(todoKey(workspaceId, props.sessionID), props.todos);
    return;
  }

  if (event.type === "permission.asked") {
    const permission = event.properties as PermissionRequest;
    if (!permission?.id || !permission.sessionID) return;
    if (queryClient.getQueryData<string[]>(settledPermissionsKey(workspaceId, permission.sessionID))?.includes(permission.id)) return;
    taskTurns.permission(taskTurnScope(entry.input.baseUrl, permission.sessionID), permission.id);
    notifyDesktopEvent({
      type: "permission.asked",
      sessionId: permission.sessionID,
      detail: permissionNotificationDetail(permission),
    });
    useSessionActivityStore.getState().setWaitingRequest(workspaceId, permission.sessionID, "permission", permission.id, true);
    const receivedAt = Date.now();
    queryClient.setQueryData<PendingPermission[]>(permissionKey(workspaceId, permission.sessionID), (current = []) => {
      const existing = current.find((item) => item.id === permission.id);
      const next = permissionWithReceivedAt(permission, existing?.receivedAt ?? receivedAt);
      if (existing) {
        return current.map((item) => (item.id === permission.id ? next : item)).sort(sortPermissions);
      }
      return [...current, next].sort(sortPermissions);
    });
    return;
  }

  if (event.type === "permission.v2.asked") {
    const permission = event.properties as PermissionV2Request;
    if (!permission?.id || !permission.sessionID) return;
    if (queryClient.getQueryData<string[]>(settledPermissionsKey(workspaceId, permission.sessionID))?.includes(permission.id)) return;
    taskTurns.permission(taskTurnScope(entry.input.baseUrl, permission.sessionID), permission.id);
    notifyDesktopEvent({
      type: "permission.asked",
      sessionId: permission.sessionID,
      detail: permissionNotificationDetail(permission),
    });
    useSessionActivityStore.getState().setWaitingRequest(workspaceId, permission.sessionID, "permission", permission.id, true);
    const receivedAt = Date.now();
    queryClient.setQueryData<PendingPermission[]>(permissionKey(workspaceId, permission.sessionID), (current = []) => {
      const existing = current.find((item) => item.id === permission.id);
      const next = permissionWithReceivedAt(permission, existing?.receivedAt ?? receivedAt);
      if (existing) {
        return current.map((item) => (item.id === permission.id ? next : item)).sort(sortPermissions);
      }
      return [...current, next].sort(sortPermissions);
    });
    return;
  }

  if (event.type === "permission.replied" || event.type === "permission.v2.replied") {
    const props = (event.properties ?? {}) as { sessionID?: string; requestID?: string };
    if (!props.sessionID || !props.requestID) return;
    settlePermissionState(workspaceId, props.sessionID, props.requestID);
    return;
  }

  if (event.type === "question.asked") {
    const question = event.properties as QuestionRequest;
    if (!question?.id || !question.sessionID) return;
    if (queryClient.getQueryData<string[]>(settledQuestionsKey(workspaceId, question.sessionID))?.includes(question.id)) return;
    if (question.tool && isOrphanedInteraction(question.tool, terminalTranscriptCallIds(workspaceId, question.sessionID))) {
      settleQuestionState(workspaceId, question.sessionID, question.id);
      return;
    }
    notifyDesktopEvent({
      type: "question.asked",
      sessionId: question.sessionID,
      question: questionNotificationText(question),
    });
    useSessionActivityStore.getState().setWaitingRequest(workspaceId, question.sessionID, "question", question.id, true);
    const receivedAt = Date.now();
    queryClient.setQueryData<PendingQuestion[]>(questionKey(workspaceId, question.sessionID), (current = []) => {
      const existing = current.find((item) => item.id === question.id);
      const next = questionWithReceivedAt(question, existing?.receivedAt ?? receivedAt);
      if (existing) {
        return current.map((item) => (item.id === question.id ? next : item)).sort(sortQuestions);
      }
      return [...current, next].sort(sortQuestions);
    });
    return;
  }

  if (event.type === "question.replied" || event.type === "question.rejected") {
    const props = (event.properties ?? {}) as { sessionID?: string; requestID?: string };
    if (!props.sessionID || !props.requestID) return;
    settleQuestionState(workspaceId, props.sessionID, props.requestID);
    return;
  }

  if (event.type === "message.updated") {
    const props = (event.properties ?? {}) as {
      info?: { id?: string; role?: UIMessage["role"] | string; sessionID?: string; parentID?: string; time?: { created?: number; completed?: number } };
    };
    const info = props.info;
    if (!info?.id || !info.sessionID || (info.role !== "user" && info.role !== "assistant" && info.role !== "system")) {
      return;
    }
    const scope = taskTurnScope(entry.input.baseUrl, info.sessionID);
    if (info.role === "user") taskTurns.user(scope, info.id);
    if (info.role === "assistant") taskTurns.assistant(scope, info.id, info.parentID, observedModel(info));
    const usageRun = entry.gatewayUsageRuns.get(info.sessionID);
    if (usageRun && info.role === "assistant") {
      usageRun.providerId = gatewayUsageProviderId(info) ?? usageRun.providerId;
      usageRun.modelId = gatewayUsageModelId(info) ?? usageRun.modelId;
      if (usageRun.startedAt === 0 && typeof info.time?.created === "number" && info.time.created > 0) usageRun.startedAt = info.time.created;
    }
    useSessionActivityStore.getState().markMessageRole(workspaceId, info.sessionID, info.id, info.role);
    if (info.role === "assistant" && typeof info.time?.completed === "number") {
      if (usageRun && !("error" in info && info.error)) usageRun.responseCompleted = true;
      const observedAt = perfNow();
      entry.assistantMessageCompletedAt.set(info.sessionID, observedAt);
      const runActiveAt = entry.runActiveObservedAt.get(info.sessionID);
      recordSessionCompletionMark("assistant-message-completed", {
        sessionID: info.sessionID,
        ...(runActiveAt === undefined
          ? {}
          : { sinceRunActiveMs: Math.round((observedAt - runActiveAt) * 100) / 100 }),
      });
    }
    if (!isTrackedSession(entry, info.sessionID)) return;
    const created = info.time?.created;
    const completed = info.time?.completed;
    const next = {
      id: info.id,
      role: info.role,
      metadata: { opencode: {
        ...(typeof created === "number" ? { created } : {}),
        ...(typeof completed === "number" ? { completed } : {}),
        ...(typeof info.parentID === "string" ? { parentID: info.parentID } : {}),
        ...(replyModelFromInfo(info) ? { replyModel: replyModelFromInfo(info) } : {}),
        ...(replyStoppedFromInfo(info) ? { stopped: true } : {}),
      } },
      parts: [],
    } satisfies UIMessage;
    queryClient.setQueryData<UIMessage[]>(transcriptKey(workspaceId, info.sessionID), (current = []) =>
      upsertMessage(current, next),
    );
    useSessionActivityStore.getState().observeTranscript(workspaceId, info.sessionID,
      queryClient.getQueryData<UIMessage[]>(transcriptKey(workspaceId, info.sessionID)) ?? []);
    discoverTaskSessions(entry, info.sessionID);
    return;
  }

  if (event.type === "session.history.truncated") {
    const props = event.properties;
    if (!props || typeof props !== "object" || !("sessionID" in props) || !("messageID" in props)
      || typeof props.sessionID !== "string" || typeof props.messageID !== "string") return;
    const { sessionID, messageID } = props;
    if (!isTrackedSession(entry, sessionID)) return;
    cancelMessageReconciles(entry, sessionID);
    const fullKey = snapshotKey(workspaceId, sessionID);
    const latestKey = ["react-session-latest", ...fullKey];
    void queryClient.cancelQueries({ queryKey: latestKey });
    void queryClient.cancelQueries({ queryKey: fullKey, exact: true });
    queryClient.setQueriesData<LatestSessionHistory>({ queryKey: latestKey }, current => current ? {
      messages: applyRevertCursor(current.messages, messageID),
      source: applyRevertCursor(current.source, messageID),
    } : current);
    queryClient.setQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionID), (current = []) => applyRevertCursor(current, messageID));
    queryClient.setQueryData<OpenworkSessionHistory>(fullKey, current => {
      if (!current) return current;
      const boundary = current.messages.findIndex(message => message.info.id === messageID);
      return boundary < 0 ? current : { ...current, messages: current.messages.slice(0, boundary) };
    });
    return;
  }

  if (event.type === "message.removed") {
    const props = (event.properties ?? {}) as { sessionID?: string; messageID?: string };
    if (!props.sessionID || !props.messageID) return;
    const scope = taskTurnScope(entry.input.baseUrl, props.sessionID);
    if (taskTurns.hasMessage(scope, props.messageID)) taskTurns.interrupted(scope, props.messageID);
    if (!isTrackedSession(entry, props.sessionID)) return;
    cancelMessageReconciles(entry, props.sessionID);
    const fullKey = snapshotKey(workspaceId, props.sessionID);
    const latestKey = ["react-session-latest", ...fullKey];
    void queryClient.cancelQueries({ queryKey: latestKey });
    void queryClient.cancelQueries({ queryKey: fullKey, exact: true });
    const keep = (message: UIMessage) => message.id !== props.messageID
      && message.id !== `${SYNTHETIC_SESSION_ERROR_MESSAGE_PREFIX}${props.messageID}`;
    queryClient.setQueriesData<LatestSessionHistory>({ queryKey: latestKey }, (current) => current ? {
      messages: current.messages.filter(keep), source: current.source.filter(keep),
    } : current);
    queryClient.setQueryData<UIMessage[]>(transcriptKey(workspaceId, props.sessionID), (current = []) =>
      current.filter(keep),
    );
    queryClient.setQueryData<OpenworkSessionHistory>(
      snapshotKey(workspaceId, props.sessionID),
      (current) => {
        if (!current) return current;
        return { ...current, messages: current.messages.filter((message) => message.info.id !== props.messageID) };
      },
    );
    return;
  }

  if (event.type === "message.part.updated") {
    const props = (event.properties ?? {}) as { part?: Part };
    const part = props.part;
    if (!part?.sessionID || !part.messageID) return;
    const pendingKey = JSON.stringify([part.sessionID, part.messageID, part.id]);
    const pendingOutput = rememberDeltaPartKind(entry, pendingKey, part);
    const scope = taskTurnScope(input.baseUrl, part.sessionID);
    if (part.type === "tool") observeTaskTurnTool(scope, part);
    if (pendingOutput || partHasVisibleAssistantOutput(part)) {
      taskTurns.output(scope, part.messageID, part.type === "text");
      clearSessionRetry(entry, workspaceId, part.sessionID);
      useSessionActivityStore.getState().markAssistantOutput(workspaceId, part.sessionID, part.messageID);
    }
    if (isTerminalToolPart(part)) settleOrphanedInteractions(workspaceId, part.sessionID, new Set([part.callID]));
    if (!isTrackedSession(entry, part.sessionID)) return;
    if (isCloudEngineBaseUrl(input.baseUrl)) observeCloudDelegationOutcome(workspaceId, part);
    if (part.type === "tool") observeFeatureTool(entry, part);
    const [mapped, ...attachments] = toUIParts(part);
    if (!mapped) return;
    const pending = entry.pendingDeltas.get(pendingKey);
    const seededPart =
      pending && (mapped.type === "text" || mapped.type === "reasoning")
        ? {
            ...mapped,
            text: pending.text.length > mapped.text.length ? pending.text : mapped.text,
            state: "streaming" as const,
          }
        : mapped;
    if (entry.deltaFlushBuffer.length > 0) {
      entry.deltaFlushBuffer = entry.deltaFlushBuffer.filter(
        (item) => item.sessionId !== part.sessionID || item.messageId !== part.messageID || item.partId !== part.id,
      );
    }
    queryClient.setQueryData<UIMessage[]>(transcriptKey(workspaceId, part.sessionID), (current = []) => {
      const existing = current.find((m) => m.id === part.messageID);
      const role = existing?.role ?? inferStubRole(current);
      const withMessage = upsertMessage(current, { id: part.messageID, role, parts: [] });
      const seededPartId = getPartMetadataId(seededPart) ?? part.id;
      let next = upsertPart(withMessage, part.messageID, seededPartId, seededPart);
      for (const attachment of attachments) {
        const attachmentId = getPartMetadataId(attachment);
        if (attachmentId) next = upsertPart(next, part.messageID, attachmentId, attachment);
      }
      return next;
    });
    if (pending) entry.pendingDeltas.delete(pendingKey);
    useSessionActivityStore.getState().observeTranscript(workspaceId, part.sessionID,
      queryClient.getQueryData<UIMessage[]>(transcriptKey(workspaceId, part.sessionID)) ?? []);
    discoverTaskSessions(entry, part.sessionID);
    return;
  }

  if (event.type === "message.part.delta") {
    const props = (event.properties ?? {}) as {
      sessionID?: string;
      messageID?: string;
      partID?: string;
      field?: string;
      delta?: string;
    };
    if (!props.sessionID || !props.messageID || !props.partID || typeof props.delta !== "string" || !props.delta) return;
    if (props.field === "text" && props.delta.trim()) {
      const key = JSON.stringify([props.sessionID, props.messageID, props.partID]);
      const kind = entry.deltaPartKinds.get(key);
      if (!kind) rememberDeltaPartKind(entry, key);
      if (kind !== "hidden" && kind !== "pending") {
        const nativeReasoningPart = isOpencodeV2BaseUrl(input.baseUrl)
          && props.partID.startsWith(`${props.messageID}:reasoning:`);
        taskTurns.output(taskTurnScope(input.baseUrl, props.sessionID), props.messageID,
          kind !== "reasoning" && !nativeReasoningPart, kind !== undefined);
      }
    }
    const activity = useSessionActivityStore.getState();
    if (activity.recordsByWorkspaceId[workspaceId]?.[props.sessionID]?.runActive) {
      clearSessionRetry(entry, workspaceId, props.sessionID);
    }
    activity.markAssistantOutput(workspaceId, props.sessionID, props.messageID, { allowUnknownMessageRole: true, markDeltaProgress: true });
    if (!isTrackedSession(entry, props.sessionID)) return;
    entry.deltaFlushBuffer.push({
      sessionId: props.sessionID!,
      messageId: props.messageID!,
      partId: props.partID!,
      reasoning: false,
      delta: props.delta!,
    });
    scheduleDeltaFlush(entry, workspaceId);
    return;
  }

  if (event.type === "session.idle") {
    const props = (event.properties ?? {}) as { sessionID?: string };
    if (!props.sessionID) return;
    applySessionRunStatus(entry, workspaceId, props.sessionID, idleStatus, {
      source: "stream",
      terminalEvent: true,
    });
  }
}

function scheduleDeltaFlush(entry: SyncEntry, workspaceId: string) {
  if (entry.deltaFlushBuffer.length === 0) return;
  const lane = selectDeltaFlushLane(entry.deltaFlushBuffer, entry.input.visibleSessionId);
  if (entry.deltaFlushLane === lane || entry.deltaFlushLane === "foreground") return;

  entry.cancelDeltaFlush?.();
  entry.deltaFlushLane = lane;
  entry.cancelDeltaFlush = deltaFlushScheduler(lane, () => {
    if (entry.deltaFlushLane !== lane) return;
    entry.deltaFlushLane = null;
    entry.cancelDeltaFlush = null;
    flushDeltas(entry, workspaceId, lane);
    scheduleDeltaFlush(entry, workspaceId);
  });
}

function flushDeltas(entry: SyncEntry, workspaceId: string, lane: DeltaFlushLane) {
  const pending = coalescePendingDeltas(entry.deltaFlushBuffer);
  const { flushing, deferred } = partitionPendingDeltasByLane(
    pending,
    entry.input.visibleSessionId,
    lane,
  );
  entry.deltaFlushBuffer = deferred;
  commitDeltas(entry, workspaceId, flushing);
}

function flushSessionDeltas(entry: SyncEntry, workspaceId: string, sessionId: string) {
  const { flushing, deferred } = partitionPendingDeltasBySession(
    entry.deltaFlushBuffer,
    sessionId,
  );
  if (flushing.length === 0) return;

  entry.deltaFlushBuffer = deferred;
  if (deferred.length === 0) {
    entry.cancelDeltaFlush?.();
    entry.deltaFlushLane = null;
    entry.cancelDeltaFlush = null;
  }
  commitDeltas(entry, workspaceId, coalescePendingDeltas(flushing));
}

function commitDeltas(entry: SyncEntry, workspaceId: string, items: PendingDelta[]) {
  const queryClient = getReactQueryClient();

  const bySession = new Map<string, PendingDelta[]>();
  for (const item of items) {
    const bucket = bySession.get(item.sessionId);
    if (bucket) bucket.push(item);
    else bySession.set(item.sessionId, [item]);
  }

  for (const [sessionId, items] of bySession) {
    let applied = false;
    queryClient.setQueryData<UIMessage[]>(
      transcriptKey(workspaceId, sessionId),
      (current = []) => {
        const result = applyPendingDeltasToTranscript(current, items);
        applied = result.unapplied.length < items.length;
        for (const item of result.unapplied) {
          const pendingKey = JSON.stringify([sessionId, item.messageId, item.partId]);
          const existing = entry.pendingDeltas.get(pendingKey) ?? {
            sessionId,
            messageId: item.messageId,
            reasoning: item.reasoning,
            text: "",
          };
          existing.text += item.delta;
          entry.pendingDeltas.set(pendingKey, existing);
        }
        return result.messages;
      },
    );
    const activity = useSessionActivityStore.getState();
    if (applied && activity.recordsByWorkspaceId[workspaceId]?.[sessionId]?.runActive) {
      activity.observeTranscript(workspaceId, sessionId,
        queryClient.getQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId)) ?? []);
    }
  }
}

function startSync(input: SyncOptions, entry: SyncEntry) {
  const streamKey = syncKey(input);
  const lifecycle = startSyncStreamLifecycle({
    subscribe: (signal) => syncSubscriptionFactory(input.baseUrl, entry.openworkToken, signal),
    onEvent: (raw) => {
      const event = normalizeEvent(raw);
      if (!event) return;
      applyEvent(entry, input.workspaceId, event);
    },
    onConnected: (signal) => {
      if (isCloudEngineBaseUrl(input.baseUrl)) {
        void refreshDurableInbox(getReactQueryClient(), input.workspaceId);
      }
      if (isOpencodeV2BaseUrl(input.baseUrl)) {
        void refreshSessionJobs(input.workspaceId);
        void reconcileTrackedMessages(entry, signal);
      }
      if (entry.input.visibleSessionId) void reconcileCloudChildren(entry, entry.input.visibleSessionId, signal);
      void reconcileSessionRunStatuses(entry, input, signal, "connect-reconcile");
    },
    onPhaseChange: (phase) => {
      useWorkspaceSyncStreamStore.getState().publishPhase(streamKey, phase);
    },
    isAuthError: isAuthBlockedSubscribeError,
  });
  entry.notifyStreamGenerationChanged = lifecycle.notifyGenerationChanged;

  return () => {
    entry.notifyStreamGenerationChanged = null;
    lifecycle.dispose();
    useWorkspaceSyncStreamStore.getState().removePhase(streamKey);
  };
}

function applySessionRunStatus(
  entry: SyncEntry,
  workspaceId: string,
  sessionId: string,
  status: SessionStatus,
  options: {
    snapshotStartedAt?: number;
    source?: SessionStatusSource;
    terminalEvent?: boolean;
    completed?: boolean;
    messageId?: string;
  } = {},
) {
  const snapshotStartedAt = options.snapshotStartedAt;
  const store = useSessionActivityStore.getState();
  const previousRecord = store.recordsByWorkspaceId[workspaceId]?.[sessionId];
  const v2 = isOpencodeV2BaseUrl(entry.input.baseUrl);
  if (v2 && snapshotStartedAt !== undefined && status.type === "busy") {
    if (entry.nativeTerminalSessions.has(sessionId)) {
      if (options.source !== "connect-reconcile") return;
      entry.nativeTerminalSessions.delete(sessionId);
    }
    const current = getReactQueryClient().getQueryData<SessionStatus>(statusKey(workspaceId, sessionId));
    if (current?.type === "retry") status = current;
  }
  const wasTrackedLive = entry.liveSessionIds.has(sessionId);
  const wasLive = wasTrackedLive || previousRecord?.runActive === true;
  if (typeof snapshotStartedAt === "number") {
    if (snapshotStartedAt < (previousRecord?.runStatusAt ?? 0)) return;
    store.seedSessionRun(workspaceId, sessionId, status, undefined, { snapshotStartedAt });
  } else {
    store.setRunStatus(workspaceId, sessionId, status);
  }

  const live = isLiveStatus(status);
  if (!live) useFollowUpDeliveryStore.getState().update(workspaceId, (book) => clearWaitingFollowUps(book, sessionId));
  if (live && (!wasLive || !entry.gatewayUsageRuns.has(sessionId))) {
    useProviderCredentialHealth.getState().bindWorkspace(workspaceId, providerCredentialScope(entry.input.baseUrl));
    entry.gatewayUsageRuns.set(sessionId, newGatewayUsageRun(`${workspaceId}:${sessionId}:run:${++gatewayUsageRunSequence}`));
  }
  if (v2 && !live) {
    store.replaceWaitingRequests(workspaceId, sessionId, "permission",
      (getReactQueryClient().getQueryData<PendingPermission[]>(permissionKey(workspaceId, sessionId)) ?? []).map((permission) => permission.id));
  }
  const observedAt = perfNow();
  if (live) {
    if (!v2 && !wasTrackedLive) taskTurns.running(taskTurnScope(entry.input.baseUrl, sessionId));
    if (status.type === "retry") taskTurns.automaticRetry(taskTurnScope(entry.input.baseUrl, sessionId));
    trackLiveSession(entry, sessionId, status, options.source ?? "stream");
  } else {
    entry.liveSessionIds.delete(sessionId);
    clearActiveSessionStatusReconcileTimer(entry);
  }

  const tracked = isTrackedSession(entry, sessionId);
  if (tracked || v2) getReactQueryClient().setQueryData(statusKey(workspaceId, sessionId), status);
  if (!live) {
    const terminal = (options.completed ?? !v2) && (wasLive || options.terminalEvent)
      ? taskTurns.complete(taskTurnScope(entry.input.baseUrl, sessionId), options.messageId) : null;
    if (terminal) {
      trackTaskCompleted(sessionId, terminal.duration);
      noteActivationRunCompleted(sessionId, terminal.duration);
      notifyDesktopEvent({ type: "task.completed", sessionId });
      entry.titleRecovery?.observe(sessionId);
    }
    const shouldRecordTerminal = wasLive || terminal !== null;
    const shouldConvergeTerminal = shouldRecordTerminal || options.terminalEvent === true;
    if (shouldConvergeTerminal && (options.completed ?? !v2)) {
      const usageRun = entry.gatewayUsageRuns.get(sessionId) ?? newGatewayUsageRun(`${workspaceId}:${sessionId}:terminal:${entry.nativeSequenceBySession.get(sessionId)?.sequence ?? "unknown"}`);
      entry.gatewayUsageRuns.set(sessionId, usageRun);
      if (!usageRun.completed) {
        usageRun.completed = true;
        if (usageRun.providerId && !usageRun.failed && (options.completed === true || usageRun.responseCompleted)) {
          useProviderCredentialHealth.getState().observe(workspaceId, usageRun.providerId, "verified", usageRun.startedAt, Date.now(), usageRun.modelId);
        }
        if (usageRun.providerId === null || usageRun.providerId.startsWith("ipr_")) {
          refreshGatewayUsageAfterCompletion(usageRun.scope, usageRun.key);
        }
      }
    }
    if (shouldConvergeTerminal) void reconcileSessionPermissions(entry, sessionId);
    if (shouldConvergeTerminal || (options.source === "stream"
      && getReactQueryClient().getQueryData<PendingQuestion[]>(questionKey(workspaceId, sessionId))?.length)) {
      void reconcileSessionQuestions(entry, sessionId);
    }
    if (tracked && shouldConvergeTerminal) void refreshSessionTodos(workspaceId, sessionId);
    if (tracked && shouldConvergeTerminal) {
      flushSessionDeltas(entry, workspaceId, sessionId);
      void getReactQueryClient().invalidateQueries({
        queryKey: snapshotKey(workspaceId, sessionId),
        exact: true,
      });
    }
    if (shouldRecordTerminal) {
      const assistantCompletedAt = entry.assistantMessageCompletedAt.get(sessionId);
      const runActiveAt = entry.runActiveObservedAt.get(sessionId);
      recordSessionCompletionMark("run-terminal", {
        sessionID: sessionId,
        source: options.source ?? "stream",
        ...(assistantCompletedAt === undefined
          ? {}
          : { sinceAssistantMessageCompletedMs: Math.round((observedAt - assistantCompletedAt) * 100) / 100 }),
        ...(runActiveAt === undefined
          ? {}
          : { sinceRunActiveMs: Math.round((observedAt - runActiveAt) * 100) / 100 }),
      });
    }
    entry.runActiveObservedAt.delete(sessionId);
    entry.assistantMessageCompletedAt.delete(sessionId);
    if (entry.input && tracked) releaseRetainedSessionSoon(entry.input, entry, sessionId);
  }
  for (const listener of entry.sessionStatusListeners.keys()) listener({ sessionId, status });
}

function clearSessionRetry(entry: SyncEntry, workspaceId: string, sessionId: string) {
  if (!isOpencodeV2BaseUrl(entry.input.baseUrl)) return;
  const status = getReactQueryClient().getQueryData<SessionStatus>(statusKey(workspaceId, sessionId));
  if (status?.type === "retry") applySessionRunStatus(entry, workspaceId, sessionId, { type: "busy" });
}

function cancelMessageReconciles(entry: SyncEntry, sessionId?: string) {
  for (const [key, read] of entry.messageReconciles) {
    if (sessionId !== undefined && read.sessionId !== sessionId) continue;
    read.controller.abort();
    if (read.timer) clearTimeout(read.timer);
    entry.messageReconciles.delete(key);
  }
}

async function reconcileSessionMessages(entry: SyncEntry, sessionId: string, messageId?: string): Promise<void> {
  if (!isOpencodeV2BaseUrl(entry.input.baseUrl) || !isTrackedSession(entry, sessionId)) return;
  const key = JSON.stringify([sessionId, messageId ?? null]);
  const pending = entry.messageReconciles.get(key);
  if (pending) { pending.dirty = true; return pending.finished; }
  const read: MessageReconcile = { sessionId, controller: new AbortController(), dirty: false, timer: null, finished: Promise.resolve() };
  entry.messageReconciles.set(key, read);
  const fetch = async () => {
    read.dirty = false;
    read.timer = null;
    try {
      const client = createSyncClient(entry.input.baseUrl, entry.openworkToken);
      const options = { signal: AbortSignal.any([read.controller.signal, AbortSignal.timeout(10_000)]) };
      const messages = messageId
        ? [unwrap(await client.session.message({ sessionID: sessionId, messageID: messageId }, options))]
        : unwrap(await client.session.messages({ sessionID: sessionId, limit: 24 }, options));
      if (read.controller.signal.aborted || syncs.get(syncKey(entry.input)) !== entry) return;
      if (messages.some(({ info, parts }) => info.sessionID !== sessionId || (messageId && info.id !== messageId)
        || parts.some((part) => part.sessionID !== sessionId || part.messageID !== info.id))) return;
      const workspaceId = entry.input.workspaceId;
      observeProviderCredentialMessages(workspaceId, messages);
      const queryClient = getReactQueryClient();
      flushSessionDeltas(entry, workspaceId, sessionId);
      queryClient.setQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId), (current = []) => applyRevertCursor(
        reconcileTranscriptMessages({ currentMessages: current, snapshotMessages: snapshotToUIMessages({ messages }) }),
        queryClient.getQueryData<OpenworkSessionHistory>(snapshotKey(workspaceId, sessionId))?.session.revert?.messageID,
      ));
      if (isCloudEngineBaseUrl(entry.input.baseUrl)) {
        for (const { parts } of messages) for (const part of parts) observeCloudDelegationOutcome(workspaceId, part);
        useSessionActivityStore.getState().observeTranscript(workspaceId, sessionId,
          queryClient.getQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId)) ?? []);
        discoverTaskSessions(entry, sessionId);
      }
      settleOrphanedInteractions(workspaceId, sessionId, terminalToolCallIds(messages));
      if (!messageId) {
        const recovered = new Set(messages.map(({ info }) => info.id));
        const unfinished = (queryClient.getQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId)) ?? [])
          .filter((message) => !recovered.has(message.id) && message.parts.some((part) =>
            part.type === "dynamic-tool" && (part.state === "input-streaming" || part.state === "input-available")))
          .map((message) => message.id);
        await Promise.all(Array.from({ length: Math.min(4, unfinished.length) }, async () => {
          while (!read.controller.signal.aborted) {
            const id = unfinished.shift();
            if (!id) return;
            await reconcileSessionMessages(entry, sessionId, id);
          }
        }));
      }
    } catch {
    } finally {
      if (read.controller.signal.aborted) return;
      read.timer = setTimeout(() => {
        if (read.dirty) read.finished = fetch();
        else entry.messageReconciles.delete(key);
      }, 500);
    }
  };
  read.finished = fetch();
  return read.finished;
}

async function reconcileTrackedMessages(entry: SyncEntry, signal: AbortSignal) {
  const tracked = new Set([...entry.trackedSessionRefs.keys(), ...entry.retainedSessionTimers.keys()]);
  const waiting: string[] = [];
  for (const sessionId of tracked) {
    const loaded = getReactQueryClient().getQueryData(transcriptKey(entry.input.workspaceId, sessionId)) !== undefined;
    if (loaded || sessionId === entry.input.visibleSessionId) void reconcileSessionMessages(entry, sessionId);
    else waiting.push(sessionId);
  }
  await Promise.allSettled([waiting, waiting].map(async (queue) => {
    for (let sessionId = queue.shift(); sessionId !== undefined; sessionId = queue.shift()) {
      await whenIdle(signal);
      await reconcileSessionMessages(entry, sessionId);
    }
  }));
}

async function listLegacyQuestions(entry: SyncEntry, signal: AbortSignal) {
  return unwrap(await createSyncClient(entry.input.baseUrl, entry.openworkToken).question.list(undefined, { signal }));
}

async function reconcileSessionQuestions(entry: SyncEntry, sessionId: string, readLegacy?: () => Promise<QuestionRequest[]>) {
  entry.questionReconciles.get(sessionId)?.abort();
  const controller = new AbortController();
  entry.questionReconciles.set(sessionId, controller);
  const workspaceId = entry.input.workspaceId;
  const snapshotStartedAt = Date.now();
  const snapshotRevision = getReactQueryClient().getQueryState(questionKey(workspaceId, sessionId))?.dataUpdateCount ?? 0;
  try {
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
    const questions = isOpencodeV2BaseUrl(entry.input.baseUrl)
      ? unwrap(await createClientV2(entry.input.baseUrl, undefined, { token: entry.openworkToken })
        .listSessionQuestions({ sessionID: sessionId }, { signal }))
      : await (readLegacy?.() ?? listLegacyQuestions(entry, signal));
    if (controller.signal.aborted || syncs.get(syncKey(entry.input)) !== entry) return;
    seedQuestionState(workspaceId, sessionId, questions, { snapshotStartedAt, snapshotRevision });
  } catch {
  } finally {
    if (entry.questionReconciles.get(sessionId) === controller) entry.questionReconciles.delete(sessionId);
  }
}

async function reconcileSessionPermissions(entry: SyncEntry, sessionId: string) {
  if (!isOpencodeV2BaseUrl(entry.input.baseUrl)) return;
  entry.permissionReconciles.get(sessionId)?.abort();
  const controller = new AbortController();
  entry.permissionReconciles.set(sessionId, controller);
  const snapshotStartedAt = Date.now();
  const snapshotRevision = getReactQueryClient().getQueryState(permissionKey(entry.input.workspaceId, sessionId))?.dataUpdateCount ?? 0;
  try {
    const permissions = await sessionPermissionFetcher(entry.input.baseUrl, entry.openworkToken, sessionId,
      AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]));
    if (controller.signal.aborted || syncs.get(syncKey(entry.input)) !== entry) return;
    seedPermissionState(entry.input.workspaceId, sessionId, permissions, { snapshotStartedAt, snapshotRevision });
  } catch {
  } finally {
    if (entry.permissionReconciles.get(sessionId) === controller) entry.permissionReconciles.delete(sessionId);
  }
}

function trackLiveSession(entry: SyncEntry, sessionId: string, status: SessionStatus, source: SessionStatusSource) {
  if (entry.refs <= 0 && !isTrackedSession(entry, sessionId)) retainSession(entry.input, entry, sessionId);
  if (!entry.liveSessionIds.has(sessionId)) {
    entry.liveSessionIds.add(sessionId);
    entry.runActiveObservedAt.set(sessionId, perfNow());
    recordSessionCompletionMark("run-active", { sessionID: sessionId, source, status: status.type });
  }
  scheduleActiveSessionStatusReconciliation(entry);
}

async function reconcileSessionRunStatuses(
  entry: SyncEntry,
  input: SyncOptions,
  signal: AbortSignal,
  source: Exclude<SessionStatusSource, "stream" | "snapshot">,
) {
  const startedAt = Date.now();
  const key = syncKey(input);
  const sequenceRevision = entry.nativeSequenceRevision;
  const workspaceRecordsOwned = !hasActiveOtherEngineSync(entry);
  if (source === "connect-reconcile") {
    void refreshWorkspaceRunningJobs(input);
    const records = useSessionActivityStore.getState().recordsByWorkspaceId[input.workspaceId] ?? {};
    const candidates = workspaceRecordsOwned ? Object.keys(records) : [];
    let legacyQuestions: Promise<QuestionRequest[]> | undefined;
    const readLegacy = () => legacyQuestions ??= listLegacyQuestions(entry, AbortSignal.any([signal, AbortSignal.timeout(10_000)]));
    for (const sessionId of new Set([...candidates, ...entry.trackedSessionRefs.keys(), ...entry.retainedSessionTimers.keys()])) {
      void reconcileSessionPermissions(entry, sessionId);
      void reconcileSessionQuestions(entry, sessionId, readLegacy);
      void refreshSessionTodos(input.workspaceId, sessionId);
    }
  }
  let statuses: Record<string, SessionStatus>;
  try {
    statuses = await sessionStatusFetcher(input.baseUrl, entry.openworkToken, signal);
  } catch {
    if (!signal.aborted) {
      entry.statusReconcileFailures += 1;
      useWorkspaceSyncStreamStore.getState().publishReconcileFailure(key);
    }
    return;
  }
  if (signal.aborted) return;
  entry.statusReconcileFailures = 0;
  const streamStore = useWorkspaceSyncStreamStore.getState();
  const recovered = (streamStore.reconcileHealthByKey[key]?.consecutiveFailures ?? 0) > 0;
  streamStore.publishReconcileSuccess(key, startedAt);
  if (recovered) entry.notifyStreamGenerationChanged?.();

  const records = useSessionActivityStore.getState().recordsByWorkspaceId[input.workspaceId] ?? {};
  const sessionIds = new Set(entry.liveSessionIds);
  for (const [sessionId, status] of Object.entries(statuses)) {
    if (source === "connect-reconcile" || isLiveStatus(status)) sessionIds.add(sessionId);
  }
  const knownSessionIds = source === "connect-reconcile" && workspaceRecordsOwned
    ? Object.keys(records)
    : [...entry.trackedSessionRefs.keys(), ...entry.retainedSessionTimers.keys()];
  for (const sessionId of knownSessionIds) {
    const record = records[sessionId];
    if (source === "connect-reconcile" || record?.runActive || record?.compacting) sessionIds.add(sessionId);
  }
  for (const sessionId of sessionIds) {
    if ((entry.nativeSequenceBySession.get(sessionId)?.revision ?? 0) > sequenceRevision) continue;
    applySessionRunStatus(entry, input.workspaceId, sessionId, statuses[sessionId] ?? idleStatus, {
      snapshotStartedAt: startedAt,
      source,
    });
  }
  if (source === "connect-reconcile") void reconcileBackgroundShells(entry, "all");
}

function clearActiveSessionStatusReconcileTimer(entry: SyncEntry) {
  if (entry.liveSessionIds.size > 0 || !entry.statusReconcileTimer) return;
  clearTimeout(entry.statusReconcileTimer);
  entry.statusReconcileTimer = null;
}

function stopTrackingLiveSession(entry: SyncEntry, sessionId: string) {
  entry.liveSessionIds.delete(sessionId);
  entry.runActiveObservedAt.delete(sessionId);
  entry.assistantMessageCompletedAt.delete(sessionId);
  clearActiveSessionStatusReconcileTimer(entry);
}

function scheduleActiveSessionStatusReconciliation(entry: SyncEntry) {
  if (
    entry.liveSessionIds.size === 0
    || entry.statusReconcileTimer
    || entry.statusReconcileAbort
  ) return;

  entry.statusReconcileTimer = setTimeout(() => {
    entry.statusReconcileTimer = null;
    if (entry.liveSessionIds.size === 0) return;

    const controller = new AbortController();
    entry.statusReconcileAbort = controller;
    void reconcileSessionRunStatuses(
      entry,
      entry.input,
      controller.signal,
      "active-reconcile",
    ).finally(() => {
      if (entry.statusReconcileAbort === controller) entry.statusReconcileAbort = null;
      scheduleActiveSessionStatusReconciliation(entry);
    });
  }, activeSessionStatusReconcileDelayMs(entry.statusReconcileFailures));
}

function hasActiveOtherEngineSync(entry: SyncEntry) {
  const engine = syncEngine(entry.input.baseUrl);
  for (const other of syncs.values()) {
    if (other === entry || other.refs <= 0 || other.input.workspaceId !== entry.input.workspaceId) continue;
    if (syncEngine(other.input.baseUrl) !== engine) return true;
  }
  return false;
}

function retireOtherEngineSyncs(input: SyncOptions) {
  const engine = syncEngine(input.baseUrl);
  for (const [key, entry] of syncs) {
    if (entry.refs > 0 || entry.input.workspaceId !== input.workspaceId) continue;
    if (syncEngine(entry.input.baseUrl) === engine) continue;
    disposeWorkspaceSync(key, entry);
  }
}

export async function revalidateWorkspaceSessionSync(input: Pick<SyncOptions, "workspaceId" | "baseUrl">) {
  const entry = syncs.get(syncKey(input));
  if (!entry) return;
  entry.notifyStreamGenerationChanged?.();
  entry.statusReconcileAbort?.abort();
  if (entry.statusReconcileTimer) clearTimeout(entry.statusReconcileTimer);
  entry.statusReconcileTimer = null;
  const controller = new AbortController();
  entry.statusReconcileAbort = controller;
  try {
    await reconcileSessionRunStatuses(entry, entry.input, controller.signal, "connect-reconcile");
  } finally {
    if (entry.statusReconcileAbort === controller) entry.statusReconcileAbort = null;
    scheduleActiveSessionStatusReconciliation(entry);
  }
}

function revalidateWorkspaceSyncs() {
  for (const entry of syncs.values()) {
    void revalidateWorkspaceSessionSync(entry.input);
  }
}

if (typeof window !== "undefined") {
  window.addEventListener("online", revalidateWorkspaceSyncs);
}

export function ensureWorkspaceSessionSync(input: SyncOptions) {
  const key = syncKey(input);
  retireOtherEngineSyncs(input);
  const existing = syncs.get(key);
  if (existing) {
    existing.input = input;
    if (existing.openworkToken !== input.openworkToken) {
      existing.openworkToken = input.openworkToken;
      existing.notifyStreamGenerationChanged?.();
    }
    if (existing.disposeTimer) {
      clearTimeout(existing.disposeTimer);
      existing.disposeTimer = null;
    }
    existing.unsubscribeBackgroundWork?.();
    existing.unsubscribeBackgroundWork = null;
    retainListener(existing.sessionCreatedListeners, input.onSessionCreated);
    retainListener(existing.sessionUpdatedListeners, input.onSessionUpdated);
    retainListener(existing.sessionDeletedListeners, input.onSessionDeleted);
    retainListener(existing.sessionStatusListeners, input.onSessionStatus);
    existing.refs += 1;
    scheduleDeltaFlush(existing, input.workspaceId);
    return () => releaseWorkspaceSessionSync(input);
  }

  const created: SyncEntry = {
    input,
    openworkToken: input.openworkToken,
    notifyStreamGenerationChanged: null,
    refs: 1,
    dispose: () => {},
    disposeTimer: null,
    trackedSessionRefs: new Map(),
    retainedSessionTimers: new Map(),
    sessionCreatedListeners: createListenerRegistry(input.onSessionCreated),
    sessionUpdatedListeners: createListenerRegistry(input.onSessionUpdated),
    sessionDeletedListeners: createListenerRegistry(input.onSessionDeleted),
    sessionStatusListeners: createListenerRegistry(input.onSessionStatus),
    pendingDeltas: new Map(),
    deltaPartKinds: new Map(),
    deltaFlushBuffer: [],
    deltaFlushLane: null,
    cancelDeltaFlush: null,
    liveSessionIds: new Set(),
    statusReconcileTimer: null,
    statusReconcileAbort: null,
    statusReconcileFailures: 0,
    runActiveObservedAt: new Map(),
    assistantMessageCompletedAt: new Map(),
    gatewayUsageRuns: new Map(),
    nativeSequenceBySession: new Map(),
    nativeSequenceRevision: 0,
    nativeTerminalSessions: new Set(),
    permissionReconciles: new Map(),
    questionReconciles: new Map(),
    messageReconciles: new Map(),
    titleRecovery: null,
    shellInfo: new Map(),
    backgroundShellReads: new Set(),
    backgroundJobRead: null,
    deletedSessions: new Set(),
    unsubscribeBackgroundWork: null,
  };
  created.titleRecovery = createSessionTitleRecovery({
    fetch: async (sessionId) => {
      const client = createSyncClient(input.baseUrl, created.openworkToken);
      const [session, messages] = await Promise.all([
        client.session.get({ sessionID: sessionId }).then(unwrap),
        client.session.messages({ sessionID: sessionId, limit: 20 }).then(unwrap),
      ]);
      return {
        title: session.title,
        messages: messages.map((message) => ({
          role: message.info.role,
          synthetic: Reflect.get(message.info, "synthetic") === true,
          error: Reflect.get(message.info, "error"),
        })),
      };
    },
    onResolved: (sessionId, title) => {
      getReactQueryClient().setQueryData<OpenworkSessionHistory>(
        snapshotKey(input.workspaceId, sessionId),
        (current) => current
          ? { ...current, session: { ...current.session, title } }
          : current,
      );
      for (const listener of created.sessionUpdatedListeners.keys()) {
        listener({ sessionId, info: { title } });
      }
    },
    onFailure: (sessionId) => {
      notifyAlert({
        kind: "system",
        severity: "warning",
        title: t("session.title_generation_failed_title"),
        body: t("session.title_generation_failed_body"),
        dedupeKey: `session-title-generation:${input.workspaceId}:${sessionId}`,
      });
    },
  });
  syncs.set(key, created);
  created.dispose = startSync(input, created);

  return () => releaseWorkspaceSessionSync(input);
}

function releaseWorkspaceSessionSync(input: SyncOptions) {
  const key = syncKey(input);
  const existing = syncs.get(key);
  if (!existing) return;
  releaseListener(existing.sessionCreatedListeners, input.onSessionCreated);
  releaseListener(existing.sessionUpdatedListeners, input.onSessionUpdated);
  releaseListener(existing.sessionDeletedListeners, input.onSessionDeleted);
  releaseListener(existing.sessionStatusListeners, input.onSessionStatus);
  existing.refs = Math.max(0, existing.refs - 1);
  if (existing.refs > 0) return;
  if (hasActiveOtherEngineSync(existing)) {
    disposeWorkspaceSync(key, existing);
    return;
  }
  for (const sessionId of existing.liveSessionIds) {
    if (!isTrackedSession(existing, sessionId)) retainSession(input, existing, sessionId);
  }
  scheduleWorkspaceDisposal(existing);
}

export function seedSessionStatus(
  workspaceId: string,
  sessionId: string,
  incomingStatus: SessionStatus,
  options: { snapshotStartedAt: number; engine?: SessionSyncEngine },
) {
  const queryClient = getReactQueryClient();
  const { snapshotStartedAt } = options;
  const record = useSessionActivityStore.getState().recordsByWorkspaceId[workspaceId]?.[sessionId];
  if (record && snapshotStartedAt <= record.runStatusAt) return;
  const currentStatus = queryClient.getQueryData<SessionStatus>(statusKey(workspaceId, sessionId));
  const terminal = [...syncs.values()].some((entry) => entry.input.workspaceId === workspaceId
    && entry.nativeTerminalSessions.has(sessionId));
  const status = incomingStatus.type === "busy" && currentStatus && (currentStatus.type === "retry" || terminal)
    ? currentStatus : incomingStatus;
  useSessionActivityStore.getState().seedSessionRun(
    workspaceId,
    sessionId,
    status,
    undefined,
    { snapshotStartedAt },
  );
  if (!isLiveStatus(status)) {
    const activity = useSessionActivityStore.getState();
    const permissions = queryClient.getQueryData<PendingPermission[]>(permissionKey(workspaceId, sessionId));
    const questions = queryClient.getQueryData<PendingQuestion[]>(questionKey(workspaceId, sessionId));
    if (permissions) activity.replaceWaitingRequests(workspaceId, sessionId, "permission", permissions.map((item) => item.id));
    if (questions) activity.replaceWaitingRequests(workspaceId, sessionId, "question", questions.map((item) => item.id));
  }
  queryClient.setQueryData(statusKey(workspaceId, sessionId), status);
  if (isLiveStatus(status)) {
    for (const entry of syncs.values()) {
      if (entry.input.workspaceId !== workspaceId) continue;
      if (options.engine && syncEngine(entry.input.baseUrl) !== options.engine) continue;
      trackLiveSession(entry, sessionId, status, "snapshot");
    }
  }
}

export function seedSessionTodos(
  workspaceId: string,
  sessionId: string,
  todos: Todo[],
  options: { snapshotStartedAt: number },
) {
  const queryClient = getReactQueryClient();
  const key = todoKey(workspaceId, sessionId);
  const state = queryClient.getQueryState(key);
  if (state?.data === undefined || options.snapshotStartedAt > state.dataUpdatedAt) {
    queryClient.setQueryData(key, todos, { updatedAt: options.snapshotStartedAt });
  }
}

async function refreshSessionTodos(workspaceId: string, sessionId: string) {
  const queryClient = getReactQueryClient();
  const queryKey = [...todoKey(workspaceId, sessionId), "hydration"];
  await queryClient.cancelQueries({ queryKey });
  await queryClient.invalidateQueries({ queryKey });
}

export function recentSessionRejection(workspaceId: string, baseUrl: string, model: { providerID: string; modelID: string }) {
  const scope = useProviderCredentialHealth.getState().workspaceScopes[workspaceId];
  if (scope && scope !== providerCredentialScope(baseUrl)) return;
  return recentProviderRejection(workspaceId, model.providerID, model.modelID);
}

export function observeProviderCredentialMessages(workspaceId: string, messages: ReadonlyArray<{
  info: { role: string; providerID?: string; modelID?: string; time?: { created?: number; completed?: number }; finish?: string; error?: unknown };
}>) {
  for (const { info } of messages) {
    if (info.role !== "assistant" || !info.providerID || !info.time?.created) continue;
    const observedAt = info.time.completed ?? info.time.created;
    if (info.error && isProviderCredentialRejection(info.error)) {
      useProviderCredentialHealth.getState().observe(workspaceId, info.providerID, "rejected", info.time.created, observedAt);
    } else if (!info.error && info.time.completed && info.finish && !["error", "aborted"].includes(info.finish)) {
      useProviderCredentialHealth.getState().observe(workspaceId, info.providerID, "verified", info.time.created, observedAt, info.modelID);
    }
  }
}

export function seedSessionState(
  workspaceId: string,
  snapshot: OpenworkSessionHistory,
  options: { preview?: boolean; engine?: SessionSyncEngine } = {},
) {
  if (options.preview && snapshot.session.revert?.messageID) return;
  const queryClient = getReactQueryClient();
  const key = transcriptKey(workspaceId, snapshot.session.id);
  observeProviderCredentialMessages(workspaceId, snapshot.messages);
  const projected = snapshotToUIMessages(snapshot);
  let incoming = projected;
  for (const entry of syncs.values()) {
    if (entry.input.workspaceId !== workspaceId) continue;
    if (!options.preview && (!options.engine || syncEngine(entry.input.baseUrl) === options.engine)) {
      observeTaskTurnSnapshot(entry.input.baseUrl, snapshot);
      if (isCloudEngineBaseUrl(entry.input.baseUrl)) {
        for (const { parts } of snapshot.messages) for (const part of parts) observeCloudDelegationOutcome(workspaceId, part);
      }
    }
    flushSessionDeltas(entry, workspaceId, snapshot.session.id);
    if (entry.pendingDeltas.size === 0) continue;
    for (let messageIndex = 0; messageIndex < incoming.length; messageIndex += 1) {
      let message = incoming[messageIndex];
      for (let partIndex = 0; partIndex < message.parts.length; partIndex += 1) {
        const part = message.parts[partIndex];
        if (part.type !== "text" && part.type !== "reasoning") continue;
        const partId = getPartMetadataId(part);
        if (!partId) continue;
        const pendingKey = JSON.stringify([snapshot.session.id, message.id, partId]);
        const pending = entry.pendingDeltas.get(pendingKey);
        if (!pending || pending.messageId !== message.id) continue;
        if (pending.text.length > part.text.length) {
          const parts = message.parts.slice();
          parts[partIndex] = { ...part, text: pending.text };
          message = { ...message, parts };
          if (incoming === projected) incoming = incoming.slice();
          incoming[messageIndex] = message;
        }
        entry.pendingDeltas.delete(pendingKey);
      }
    }
  }
  const existing = queryClient.getQueryData<UIMessage[]>(key);

  if (options.preview) {
    queryClient.setQueryData(key, reconcileTranscriptMessages({
      currentMessages: existing ?? [],
      snapshotMessages: incoming,
    }));
    return;
  }

  const snapshotStartedAt = sessionSnapshotFetchStarts.get(snapshot);
  if (snapshot.status !== undefined && typeof snapshotStartedAt === "number") {
    seedSessionStatus(workspaceId, snapshot.session.id, snapshot.status, {
      snapshotStartedAt,
      engine: options.engine,
    });
  }

  queryClient.setQueryData(key, applyRevertCursor(
    reconcileTranscriptMessages({
      currentMessages: existing ?? [],
      snapshotMessages: incoming,
      reason: "snapshot",
    }),
    snapshot.session.revert?.messageID ?? null,
  ));
  settleOrphanedInteractions(workspaceId, snapshot.session.id, terminalToolCallIds(snapshot.messages));

  if (snapshot.todos !== undefined) {
    const todosStartedAt = snapshotStartedAt ?? todoSnapshotFirstSeen.get(snapshot) ?? Date.now();
    todoSnapshotFirstSeen.set(snapshot, todosStartedAt);
    seedSessionTodos(workspaceId, snapshot.session.id, snapshot.todos, { snapshotStartedAt: todosStartedAt });
  }
  const transcript = queryClient.getQueryData<UIMessage[]>(key) ?? [];
  useSessionActivityStore.getState().observeTranscript(workspaceId, snapshot.session.id, transcript, true, {
    snapshotStartedAt,
  });
  rememberHistoryBackgroundShells(workspaceId, snapshot);
  for (const entry of syncs.values()) {
    if (entry.input.workspaceId !== workspaceId) continue;
    discoverTaskSessions(entry, snapshot.session.id);
    if (!options.engine || syncEngine(entry.input.baseUrl) === options.engine) {
      void reconcileBackgroundShells(entry, snapshot.session.id);
    }
  }
}

export function seedCreatedSessionSnapshot(workspaceId: string, session: Session) {
  getReactQueryClient().setQueryData<OpenworkSessionSnapshot>(
    snapshotKey(workspaceId, session.id),
    { session, messages: [], todos: [], status: { type: "idle" } },
    { updatedAt: 0 },
  );
}

export function applySessionRevert(workspaceId: string, session: Session) {
  const queryClient = getReactQueryClient();
  const revertMessageId = session.revert?.messageID ?? null;

  queryClient.setQueryData<OpenworkSessionHistory>(
    snapshotKey(workspaceId, session.id),
    (current) => (current ? { ...current, session: { ...current.session, revert: session.revert } } : current),
  );
  queryClient.setQueryData<UIMessage[]>(
    transcriptKey(workspaceId, session.id),
    (current = []) => applyRevertCursor(current, revertMessageId),
  );
  void queryClient.invalidateQueries({ queryKey: snapshotKey(workspaceId, session.id) });
}

export async function applySessionArchived(workspaceId: string, sessionId: string, archived: boolean) {
  const queryClient = getReactQueryClient();
  const queryKey = snapshotKey(workspaceId, sessionId);
  await queryClient.cancelQueries({ queryKey, exact: true });
  queryClient.setQueryData<OpenworkSessionHistory>(queryKey, current => current ? {
    ...current,
    session: { ...current.session, time: { ...current.session.time, archived: archived ? Date.now() : 0 } },
  } : current);
  void queryClient.invalidateQueries({ queryKey, exact: true });
}

export function applySessionUnrevert(workspaceId: string, sessionId: string) {
  const queryClient = getReactQueryClient();
  void queryClient.cancelQueries({ queryKey: snapshotKey(workspaceId, sessionId) });
  queryClient.setQueryData<OpenworkSessionHistory>(
    snapshotKey(workspaceId, sessionId),
    (current) => (current ? { ...current, session: { ...current.session, revert: undefined } } : current),
  );
}

export function trackWorkspaceSessionSync(input: SyncOptions, sessionId: string | null | undefined) {
  const normalizedSessionId = sessionId?.trim() ?? "";
  if (!normalizedSessionId) return () => {};

  const entry = syncs.get(syncKey(input));
  if (!entry) return () => {};

  const retainedTimer = entry.retainedSessionTimers.get(normalizedSessionId);
  if (retainedTimer) {
    clearTimeout(retainedTimer.timer);
    entry.retainedSessionTimers.delete(normalizedSessionId);
  }

  entry.trackedSessionRefs.set(
    normalizedSessionId,
    (entry.trackedSessionRefs.get(normalizedSessionId) ?? 0) + 1,
  );
  discoverTaskSessions(entry, normalizedSessionId);
  if (entry.input.visibleSessionId === normalizedSessionId) void reconcileCloudChildren(entry, normalizedSessionId);

  return () => {
    const current = entry.trackedSessionRefs.get(normalizedSessionId) ?? 0;
    if (current <= 1) {
      entry.trackedSessionRefs.delete(normalizedSessionId);
      retainSession(input, entry, normalizedSessionId);
      return;
    }
    entry.trackedSessionRefs.set(normalizedSessionId, current - 1);
  };
}

export function trackWorkspaceSessionsSync(input: SyncOptions, sessionIds: Array<string | null | undefined>) {
  const seen = new Set<string>();
  const releases = sessionIds.flatMap((sessionId) => {
    const id = sessionId?.trim() ?? "";
    if (!id || seen.has(id)) return [];
    seen.add(id);
    return [trackWorkspaceSessionSync(input, id)];
  });
  return () => {
    for (const release of releases) release();
  };
}

export function __createWorkspaceSessionSyncForTest(input: SyncOptions) {
  const key = syncKey(input);
  syncs.set(key, {
    input,
    openworkToken: input.openworkToken,
    notifyStreamGenerationChanged: null,
    refs: 1,
    dispose: () => {},
    disposeTimer: null,
    trackedSessionRefs: new Map(),
    retainedSessionTimers: new Map(),
    sessionCreatedListeners: createListenerRegistry(input.onSessionCreated),
    sessionUpdatedListeners: createListenerRegistry(input.onSessionUpdated),
    sessionDeletedListeners: createListenerRegistry(input.onSessionDeleted),
    sessionStatusListeners: createListenerRegistry(input.onSessionStatus),
    pendingDeltas: new Map(),
    deltaPartKinds: new Map(),
    deltaFlushBuffer: [],
    deltaFlushLane: null,
    cancelDeltaFlush: null,
    liveSessionIds: new Set(),
    statusReconcileTimer: null,
    statusReconcileAbort: null,
    statusReconcileFailures: 0,
    runActiveObservedAt: new Map(),
    assistantMessageCompletedAt: new Map(),
    gatewayUsageRuns: new Map(),
    nativeSequenceBySession: new Map(),
    nativeSequenceRevision: 0,
    nativeTerminalSessions: new Set(),
    permissionReconciles: new Map(),
    questionReconciles: new Map(),
    messageReconciles: new Map(),
    titleRecovery: null,
    shellInfo: new Map(),
    backgroundShellReads: new Set(),
    backgroundJobRead: null,
    deletedSessions: new Set(),
    unsubscribeBackgroundWork: null,
  });
  return () => {
    const entry = syncs.get(key);
    if (!entry) return;
    entry.refs = 0;
    disposeWorkspaceSync(key, entry);
  };
}

export { releaseWorkspaceSessionSync as __releaseWorkspaceSessionSyncForTest };

export function __applySessionSyncEventForTest(input: SyncOptions, event: OpencodeEvent) {
  const entry = syncs.get(syncKey(input));
  if (!entry) return;
  applyEvent(entry, input.workspaceId, event);
}

export function __setWorkspaceSessionSyncRunningShellFetcherForTest(fetcher: RunningShellFetcher | null) {
  runningShellFetcher = fetcher ?? defaultRunningShellFetcher;
}

export function __reconcileBackgroundShellsForTest(input: SyncOptions, scope: "all" | string) {
  const entry = syncs.get(syncKey(input));
  return entry ? reconcileBackgroundShells(entry, scope) : Promise.resolve();
}
