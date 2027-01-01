import { createHash, randomUUID } from "node:crypto"
import {
  connectionBlockerFromToolCalls,
  connectionBlockerMessage,
  createHeadlessThreadClient,
  isHeadlessModelAccessError,
  type ConnectionBlocker,
  type HeadlessThreadTranscript,
} from "@openwork/headless-threads"
import { and, asc, eq, isNull } from "@openwork-ee/den-db/drizzle"
import { MemberTable, WorkerTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { isAutomationCloudDefaultModel, type AutomationAction, type AutomationError, type AutomationUsage } from "@openwork/types/automations"
import { db } from "../db.js"
import { env } from "../env.js"
import {
  getOpenWorkWebRuntimeAccess,
  OPENWORK_WEB_ACCESS_REQUIRED_CODE,
  OPENWORK_WEB_ACCESS_REQUIRED_MESSAGE,
} from "../openwork-web-runtime-access.js"
import { materializeCloudWorkerProviders } from "../llm/cloud-provider-materialization.js"
import { appLogger } from "../observability/logger.js"
import { resolveCloudRuntimeAccess, type CloudWorkerAccess } from "../workers/worker-access.js"
import { workerWorkspaceId } from "../workers/worker-workspace.js"
import { cloudHostingAvailable } from "../capability-sources/cloud-hosting.js"
import { CLOUD_INSTANCE_BACKEND } from "../workers/cloud-constants.js"
import { cloudRuntimeAvailable } from "../workers/cloud-runtime.js"
import { wakeCloudWorker } from "../workers/cloud-lifecycle.js"
import { createPreviewFetch, fetchPreviewNoRedirect, previewFetch, type FetchLike } from "../workers/preview-fetch.js"
import { resolveAutomationModelAccess } from "./authority.js"
import { automationRunScope } from "../mcp/workbot-turn-limits.js"
import { DEN_MCP_HEADLESS_RUN_TOKEN_MAX_TTL_MS } from "../mcp/headless-run-token.js"
import type { mintHeadlessRunMcpToken, revokeHeadlessRunMcpToken } from "../mcp/headless-run-token-mint.js"

const WORKER_READY_TIMEOUT_MS = 120_000
const WORKER_READY_POLL_MS = 1_000
const WORKER_REQUEST_TIMEOUT_MS = 15_000
const ABORT_SETTLE_TIMEOUT_MS = 15_000
const RESULT_SUMMARY_LIMIT = 20_000
const ENGINE_WARMUP_TIMEOUT_MS = 60_000
const ENGINE_WARMUP_POLL_MS = 2_000
const ENGINE_WARMUP_FAILURE_CODE = "opencode_unconfigured"

const logger = appLogger.child({ component: "cloud_agent_executor" })

type OwnerScope = { organizationId: string; ownerMemberId: string }
type AgentAction = Extract<AutomationAction, { kind: "agent" }>
type CloudAgentRuntimeUnavailableReason = "missing" | "failed" | "waking" | "unreachable"
type CloudAgentRuntimeResult =
  | { ok: true; workerId: string; userId: string; access: CloudWorkerAccess; baseUrl: string; workspaceId: string }
  | { ok: false; reason: CloudAgentRuntimeUnavailableReason; message: string }
type CloudAgentReceipt = {
  engineLease?: string
  workerId: string
  workspaceId: string
  nativeThreadId: string
  messageId: string
}

export type CloudAgentEvent = {
  type: "user" | "assistant" | "capability_execution" | "usage" | "warning" | "terminal"
  payload: Record<string, unknown>
}

export type CloudAgentExecution =
  | {
      ok: true
      answer?: string
      threadId: string
      workspaceId: string
      resultSummary: string
      usage: AutomationUsage
      events: CloudAgentEvent[]
    }
  | {
      ok: false
      status: "failed" | "cancelled"
      code: AutomationError["code"]
      message: string
      retryable: boolean
      needsAttention?: boolean
      events?: CloudAgentEvent[]
      usage?: AutomationUsage
      resultSummary?: string
    }

export type CloudAgentExecutorInput = OwnerScope & {
  automationRunId: string
  automationName: string
  action: AgentAction
  maximumRuntimeMs: number
  previousReceipt: Record<string, unknown> | null
  signal: AbortSignal
  onAdmitted: (receipt: Record<string, unknown>) => Promise<void>
  workspaceId?: string | null
  timeZone?: string
  mcpScopes?: readonly string[]
  forAgent?: boolean
  onModelResolved?: (model: AgentAction["model"]) => Promise<void>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

function parseReceipt(value: unknown): CloudAgentReceipt | null {
  if (!isRecord(value)) return null
  if (typeof value.workerId !== "string" || typeof value.workspaceId !== "string"
    || typeof value.nativeThreadId !== "string" || typeof value.messageId !== "string") return null
  if (value.engineLease !== undefined && (typeof value.engineLease !== "string" || !value.engineLease)) return null
  return {
    ...(value.engineLease ? { engineLease: value.engineLease } : {}),
    workerId: value.workerId,
    workspaceId: value.workspaceId,
    nativeThreadId: value.nativeThreadId,
    messageId: value.messageId,
  }
}

function messageIdForRun(runId: string): string {
  return `msg_${createHash("sha256").update(`automation:${runId}`).digest("hex").slice(0, 26)}`
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(signal.reason)
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", aborted)
      resolve()
    }, ms)
    const aborted = () => {
      clearTimeout(timer)
      reject(signal.reason)
    }
    signal.addEventListener("abort", aborted, { once: true })
  })
}

function abortable<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason)
  return new Promise((resolve, reject) => {
    const aborted = () => reject(signal.reason)
    signal.addEventListener("abort", aborted, { once: true })
    operation.then(
      (value) => {
        signal.removeEventListener("abort", aborted)
        resolve(value)
      },
      (error) => {
        signal.removeEventListener("abort", aborted)
        reject(error)
      },
    )
  })
}

async function ownerCloudUserId(scope: OwnerScope) {
  const organizationId = normalizeDenTypeId("organization", scope.organizationId)
  const ownerMemberId = normalizeDenTypeId("member", scope.ownerMemberId)
  const members = await db.$primary.select({ userId: MemberTable.userId }).from(MemberTable).where(and(
    eq(MemberTable.id, ownerMemberId),
    eq(MemberTable.organizationId, organizationId),
    isNull(MemberTable.removedAt),
  )).limit(1)
  return members[0]?.userId ?? null
}

async function ownerCloudWorker(scope: OwnerScope) {
  const organizationId = normalizeDenTypeId("organization", scope.organizationId)
  const userId = await ownerCloudUserId(scope)
  if (!userId) return null
  const workers = await db.select({ id: WorkerTable.id, status: WorkerTable.status })
    .from(WorkerTable).where(and(
      eq(WorkerTable.org_id, organizationId),
      eq(WorkerTable.created_by_user_id, userId),
      eq(WorkerTable.destination, "cloud"),
      eq(WorkerTable.sandbox_backend, CLOUD_INSTANCE_BACKEND),
    )).orderBy(asc(WorkerTable.created_at), asc(WorkerTable.id)).limit(1)
  return workers[0] ?? null
}

export async function cloudAgentRuntimeAvailable(scope: OwnerScope): Promise<boolean> {
  if (!cloudRuntimeAvailable()) return false
  const organizationId = normalizeDenTypeId("organization", scope.organizationId)
  const members = await db.select({ id: MemberTable.id }).from(MemberTable).where(and(
    eq(MemberTable.id, normalizeDenTypeId("member", scope.ownerMemberId)),
    eq(MemberTable.organizationId, organizationId),
    isNull(MemberTable.removedAt),
  )).limit(1)
  if (!members[0]) return false
  if (!cloudHostingAvailable({ orgMode: env.orgMode, openworkWebEnabled: env.openworkWebEnabled })) return false
  const webAccess = await getOpenWorkWebRuntimeAccess(organizationId, { memberId: scope.ownerMemberId })
  if (!webAccess.hasAccess) return false
  const worker = await ownerCloudWorker(scope)
  return worker !== null && worker.status !== "failed"
}

function workerHeaders(access: CloudWorkerAccess) {
  return {
    Accept: "application/json",
    Authorization: `Bearer ${access.clientToken}`,
    "X-OpenWork-Host-Token": access.hostToken,
  }
}

export async function resolveCloudAgentWorkspace(
  access: CloudWorkerAccess,
  signal: AbortSignal,
  fetchImpl: typeof fetch = fetch,
) {
  try {
    const response = await fetchPreviewNoRedirect(fetchImpl, `${access.url}/workspaces`, {
      headers: workerHeaders(access),
      signal: AbortSignal.any([signal, AbortSignal.timeout(WORKER_REQUEST_TIMEOUT_MS)]),
    })
    if (!response.ok) return null
    const workspaceId = workerWorkspaceId(await response.json())
    if (workspaceId) return { baseUrl: access.url, workspaceId }
  } catch (error) {
    if (signal.aborted) throw error
    return null
  }
  return null
}

export type CloudAgentReadyWorkerDeps = {
  ownerUserId: typeof ownerCloudUserId
  resolveAccess: typeof resolveCloudRuntimeAccess
  wakeWorker: typeof wakeCloudWorker
  resolveWorkspace: typeof resolveCloudAgentWorkspace
  now: () => number
  sleep: typeof abortableSleep
}

export async function resolveCloudAgentReadyWorker(
  scope: OwnerScope,
  signal: AbortSignal,
  options: Partial<CloudAgentReadyWorkerDeps> = {},
): Promise<CloudAgentRuntimeResult> {
  const deps: CloudAgentReadyWorkerDeps = {
    ownerUserId: options.ownerUserId ?? ownerCloudUserId,
    resolveAccess: options.resolveAccess ?? resolveCloudRuntimeAccess,
    wakeWorker: options.wakeWorker ?? wakeCloudWorker,
    resolveWorkspace: options.resolveWorkspace ?? resolveCloudAgentWorkspace,
    now: options.now ?? Date.now,
    sleep: options.sleep ?? abortableSleep,
  }
  const userId = await deps.ownerUserId(scope)
  if (!userId) return { ok: false, reason: "missing", message: "Set up OpenWork Cloud before creating a Cloud Automation." }
  let deadline = deps.now() + WORKER_READY_TIMEOUT_MS
  let waitedForLifecycle = false
  let pending: Extract<CloudAgentRuntimeResult, { ok: false }> = {
    ok: false,
    reason: "waking",
    message: "OpenWork Cloud is still starting for this Automation run.",
  }
  while (!signal.aborted && deps.now() < deadline) {
    const access = await deps.resolveAccess({
      organizationId: normalizeDenTypeId("organization", scope.organizationId),
      userId,
    })
    if (access.status === "missing") {
      return { ok: false, reason: "missing", message: "Set up OpenWork Cloud before creating a Cloud Automation." }
    }
    if (
      !waitedForLifecycle &&
      access.status === "waking" &&
      (access.reason === "stopped" || access.reason === "recovering")
    ) {
      waitedForLifecycle = true
      await abortable(deps.wakeWorker(access.workerId), signal)
      deadline = deps.now() + WORKER_READY_TIMEOUT_MS
      continue
    }
    if (access.status !== "ready" && access.reason === "unreachable") {
      pending = { ok: false, reason: "unreachable", message: "The OpenWork Cloud runtime is healthy but unreachable for this Automation run." }
      await deps.sleep(WORKER_READY_POLL_MS, signal)
      continue
    }
    if (access.status === "failed") {
      return { ok: false, reason: "failed", message: "The OpenWork Cloud runtime needs repair before this Automation can run." }
    }
    if (access.status === "ready") {
      const workspace = await deps.resolveWorkspace(access, signal)
      if (workspace) return { ok: true, userId, workerId: access.workerId, access, ...workspace }
      pending = { ok: false, reason: "unreachable", message: "The OpenWork Cloud runtime session API is unreachable for this Automation run." }
    } else {
      pending = { ok: false, reason: "waking", message: "OpenWork Cloud is still starting for this Automation run." }
    }
    await deps.sleep(WORKER_READY_POLL_MS, signal)
  }
  return pending
}

export function cloudAgentRuntimeUnavailableResult(input: {
  reason: CloudAgentRuntimeUnavailableReason
  message: string
  cancelled: boolean
  timedOut: boolean
}): CloudAgentExecution {
  if (input.cancelled) {
    return { ok: false, status: "cancelled", code: "cancelled", message: "The Automation run was cancelled.", retryable: false }
  }
  if (input.timedOut) {
    return {
      ok: false,
      status: "failed",
      code: "execution_timed_out",
      message: "The Automation run exceeded its maximum runtime while starting OpenWork Cloud.",
      retryable: false,
    }
  }
  return {
    ok: false,
    status: "failed",
    code: "execution_runtime_unavailable",
    message: input.message,
    retryable: false,
    needsAttention: true,
  }
}

export type CloudConnectDeps = {
  fetchImpl: FetchLike
  materializeProviders: typeof materializeCloudWorkerProviders
  sleep: typeof abortableSleep
  now: () => number
}

type CloudConnectResult =
  | { ok: true; engine?: { lease: string; release: () => Promise<void> } }
  | { ok: false; code: "connect_access_unavailable" | "model_access_lost" | "provider_unavailable" | "execution_failed"; message: string; retryable?: boolean }

const ENGINE_HEADER = "x-openwork-automation-engine"
const engineFetch = createPreviewFetch({ connectTimeoutMs: 3_000, headersTimeoutMs: 60_000 })
type RunAccess = Pick<CloudAgentExecutorInput, "automationRunId" | "maximumRuntimeMs" | "mcpScopes"> & {
  userId: string
  previous?: string
}
type CredentialSource = {
  mint: typeof mintHeadlessRunMcpToken
  revoke: typeof revokeHeadlessRunMcpToken
  url: string
}

async function runCredentials(): Promise<CredentialSource> {
  const { mintHeadlessRunMcpToken, revokeHeadlessRunMcpToken } = await import("../mcp/headless-run-token-mint.js")
  const { DEN_MCP_OAUTH_RESOURCE } = await import("../auth.js")
  return { mint: mintHeadlessRunMcpToken, revoke: revokeHeadlessRunMcpToken, url: DEN_MCP_OAUTH_RESOURCE }
}

async function prepareRunEngine(input: {
  run: RunAccess; organizationId: string; access: CloudWorkerAccess; action: AgentAction; signal: AbortSignal
}, endpoint: string, fetchImpl: FetchLike, credentials: CredentialSource): Promise<CloudConnectResult> {
  const { run, signal } = input
  signal.throwIfAborted()
  const lease = randomUUID()
  const headers = workerHeaders(input.access)
  const issued = await credentials.mint({
    organizationId: input.organizationId,
    userId: run.userId,
    ttlMs: Math.min(run.maximumRuntimeMs + ABORT_SETTLE_TIMEOUT_MS, DEN_MCP_HEADLESS_RUN_TOKEN_MAX_TTL_MS),
    scopes: [...new Set([automationRunScope(run.automationRunId), ...(run.mcpScopes ?? [])])],
  })
  const release = async () => {
    const results = await Promise.allSettled([
      credentials.revoke(issued.tokenId),
      fetchPreviewNoRedirect(fetchImpl, endpoint, {
        method: "DELETE", headers: { ...headers, [ENGINE_HEADER]: lease }, signal: AbortSignal.timeout(5_000),
      }).then(response => response.ok),
    ])
    if (results.some(result => result.status === "rejected" || result.value === false)) {
      logger.warn("Automation engine cleanup incomplete", { run_id: run.automationRunId })
    }
  }
  let ready = false
  try {
    signal.throwIfAborted()
    const response = await fetchPreviewNoRedirect(fetchImpl, endpoint, {
      method: "POST", headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        lease, previous: run.previous, expiresAt: issued.expiresAt.getTime(), url: credentials.url, token: issued.token,
        provider: input.action.model.providerId, model: input.action.model.modelId,
      }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
    })
    const result: unknown = await response.json().catch(() => null)
    signal.throwIfAborted()
    if (response.ok && isRecord(result) && result.ready === true) {
      ready = true
      return { ok: true, engine: { lease, release } }
    }
    if (response.status === 409 && isRecord(result) && result.code === "model_access_lost") {
      return { ok: false, code: "model_access_lost", message: "The selected model cannot use OpenWork Connect. Choose a supported model to resume this Automation." }
    }
  } catch {
    signal.throwIfAborted()
  } finally {
    if (!ready) await release()
  }
  return { ok: false, code: "connect_access_unavailable", retryable: !run.previous, message: "OpenWork could not prepare this run's connections on the Cloud computer." }
}

function missingMemberCredentialMessage(providerName: string): string {
  return `${providerName} uses a separate key for each member, and the Automation owner has no active key for it. `
    + `Ask an organization admin to issue your key for ${providerName}, then resume this Automation.`
}

function engineWarmingUp(health: Record<string, unknown> | null): boolean {
  const failure = isRecord(health?.firstFailure) ? health.firstFailure : null
  return failure?.code === ENGINE_WARMUP_FAILURE_CODE
}

export async function connectHealth(input: {
  run?: RunAccess
  organizationId: string
  workerId: string
  baseUrl: string
  workspaceId: string
  access: CloudWorkerAccess
  action: AgentAction
  signal: AbortSignal
}, options: Partial<CloudConnectDeps> & { credentials?: CredentialSource } = {}): Promise<CloudConnectResult> {
  const deps: CloudConnectDeps = {
    fetchImpl: options.fetchImpl ?? previewFetch(),
    materializeProviders: options.materializeProviders ?? materializeCloudWorkerProviders,
    sleep: options.sleep ?? abortableSleep,
    now: options.now ?? Date.now,
  }
  const encodedWorkspace = encodeURIComponent(input.workspaceId)
  const query = new URLSearchParams({
    provider: input.action.model.providerId,
    model: input.action.model.modelId,
    probe: "true",
  })
  const request = async (method: "GET" | "POST", path: string, body?: unknown) => {
    const response = await fetchPreviewNoRedirect(deps.fetchImpl, `${input.baseUrl}${path}`, {
      method,
      headers: {
        ...workerHeaders(input.access),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.any([input.signal, AbortSignal.timeout(WORKER_REQUEST_TIMEOUT_MS)]),
    })
    if (!response.ok) return null
    const value: unknown = await response.json()
    return isRecord(value) ? value : null
  }
  const healthPath = `/workspace/${encodedWorkspace}/mcp/openwork-cloud/health?${query}`

  const status = input.run ? await request("GET", "/experimental/engine-v2-preview/status") : null
  const isolated = status?.automationEngine === true && status.chatRouting === true
  if (input.run && (!status || (input.run.previous && !isolated))) {
    return { ok: false, code: "execution_failed", retryable: !input.run.previous, message: "The Cloud computer could not confirm the Automation engine." }
  }
  let health = isolated ? null : await request("GET", healthPath)
  const warmupDeadline = deps.now() + ENGINE_WARMUP_TIMEOUT_MS
  while (engineWarmingUp(health) && deps.now() < warmupDeadline) {
    await deps.sleep(ENGINE_WARMUP_POLL_MS, input.signal)
    health = await request("GET", healthPath)
  }

  if (!engineWarmingUp(health)) {
    try {
      const materialized = await deps.materializeProviders({
        organizationId: normalizeDenTypeId("organization", input.organizationId),
        workerId: normalizeDenTypeId("worker", input.workerId),
        instanceUrl: input.baseUrl,
        hostToken: input.access.hostToken,
        clientToken: input.access.clientToken,
      })
      const missing = materialized.ok
        ? materialized.missingMemberCredentials.find((provider) => provider.id === input.action.model.providerId)
        : undefined
      if (missing) {
        return { ok: false, code: "provider_unavailable", message: missingMemberCredentialMessage(missing.name) }
      }
    } catch (error) {
      logger.warn("automation run provider materialization warning", {
        worker_id: input.workerId,
        message: error instanceof Error ? error.message : "provider_materialization_failed",
      })
    }
  }

  if (isolated && input.run) {
    return prepareRunEngine({ ...input, run: input.run }, `${input.baseUrl}/workspace/${encodedWorkspace}/automation-engine`,
      options.fetchImpl ?? engineFetch, options.credentials ?? await runCredentials())
  }
  if (health?.usable !== true || health.usableByCurrentModel !== true) {
    const refreshed = await request("POST", `/workspace/${encodedWorkspace}/mcp/openwork-cloud/engine-refresh`, {
      provider: input.action.model.providerId,
      model: input.action.model.modelId,
      trigger: "automation_run",
    })
    health = isRecord(refreshed?.health) ? refreshed.health : null
  }
  if (health?.usable === true && health.usableByCurrentModel === true) return { ok: true }
  const failure = isRecord(health?.firstFailure) ? health.firstFailure : null
  if (failure?.stage === "transport_auth" || failure?.code === "cloud_mcp_needs_auth") {
    return { ok: false, code: "connect_access_unavailable", retryable: true, message: "The Cloud computer could not authenticate with OpenWork Connect for this run." }
  }
  if (failure?.code === "provider_tool_projection_missing") {
    return { ok: false, code: "model_access_lost", message: "The selected model cannot use the current OpenWork Connect capabilities. Choose a supported model to resume this Automation." }
  }
  if (failure?.stage === "provider_projection" || health?.usable === true) {
    return {
      ok: false,
      code: "execution_failed",
      message: "The selected model's availability could not be checked. Retry the run when the runtime catalog is available.",
    }
  }
  return {
    ok: false,
    code: "connect_access_unavailable",
    message: typeof failure?.message === "string"
      ? failure.message
      : "OpenWork Connect is not ready in the Cloud runtime. Reconnect it before retrying this Automation.",
  }
}

function usageFromTranscript(usage: {
  inputTokens: number
  outputTokens: number
  reasoningTokens: number
  cacheReadTokens: number
  cost: number
}): AutomationUsage {
  return {
    inputTokens: usage.inputTokens + usage.cacheReadTokens,
    outputTokens: usage.outputTokens + usage.reasoningTokens,
    costMicros: Math.max(0, Math.round(usage.cost * 1_000_000)),
  }
}

function transcriptEvents(
  transcript: HeadlessThreadTranscript,
  usage: AutomationUsage,
): CloudAgentEvent[] {
  const events: CloudAgentEvent[] = []
  for (const message of transcript.messages.slice(-100)) {
    if (message.role === "user") events.push({ type: "user", payload: { messageId: message.id, text: message.text.slice(0, 20_000) } })
    if (message.role === "assistant") {
      events.push({ type: "assistant", payload: { messageId: message.id, text: message.text.slice(0, 20_000) } })
      for (const tool of message.toolCalls) {
        events.push({ type: "capability_execution", payload: { messageId: message.id, ...tool } })
      }
    }
  }
  events.push({ type: "usage", payload: usage })
  return events
}

function terminalFailure(input: {
  error: { name: string; message: string; retryable: boolean | null }
  transcript: HeadlessThreadTranscript
  usage: AutomationUsage
}): CloudAgentExecution {
  const { error, transcript, usage } = input
  const modelAccess = isHeadlessModelAccessError(error)
  return {
    ok: false,
    status: "failed",
    code: modelAccess ? "model_access_lost" : "execution_failed",
    message: error.message,
    retryable: false,
    needsAttention: modelAccess,
    usage,
    events: [
      ...transcriptEvents(transcript, usage),
      { type: "terminal", payload: { status: "failed", errorName: error.name, message: error.message } },
    ],
  }
}

export function connectionBlockedExecution(input: {
  blocker: ConnectionBlocker
  answer: string
  usage: AutomationUsage
  events: CloudAgentEvent[]
}): CloudAgentExecution {
  const { blocker } = input
  const message = connectionBlockerMessage(blocker)
  return {
    ok: false,
    status: "failed",
    code: "connection_action_required",
    message,
    retryable: false,
    ...(input.answer.trim() ? { resultSummary: input.answer.trim().slice(0, RESULT_SUMMARY_LIMIT) } : {}),
    usage: input.usage,
    events: [
      ...input.events,
      {
        type: "warning",
        payload: { code: "connection_action_required", ...blocker },
      },
      { type: "terminal", payload: { status: "failed", code: "connection_action_required", message } },
    ],
  }
}

async function abortAndObserve(
  client: ReturnType<typeof createHeadlessThreadClient>,
  nativeThreadId: string,
): Promise<boolean> {
  const cleanupSignal = AbortSignal.timeout(ABORT_SETTLE_TIMEOUT_MS)
  const accepted = await client.abortThread(nativeThreadId, { signal: cleanupSignal }).catch(() => null)
  if (!accepted?.accepted) return false
  const stopped = await client.waitUntilIdle(nativeThreadId, {
    timeoutMs: ABORT_SETTLE_TIMEOUT_MS,
    signal: cleanupSignal,
  }).catch(() => null)
  return stopped?.outcome === "settled"
}

async function currentAgentAuthority(input: OwnerScope & { action: AgentAction }): Promise<CloudAgentExecution | null> {
  if (isAutomationCloudDefaultModel(input.action.model)) {
    return {
      ok: false,
      status: "failed",
      code: "model_access_lost",
      message: "This Automation uses the cloud default model, which runs only on the headless runtime. Choose a model to run it on OpenWork Web.",
      retryable: false,
      needsAttention: true,
    }
  }
  const webAccess = await getOpenWorkWebRuntimeAccess(input.organizationId, { memberId: input.ownerMemberId })
  if (!webAccess.hasAccess) {
    return {
      ok: false,
      status: "failed",
      code: OPENWORK_WEB_ACCESS_REQUIRED_CODE,
      message: OPENWORK_WEB_ACCESS_REQUIRED_MESSAGE,
      retryable: false,
      needsAttention: true,
    }
  }
  const access = await resolveAutomationModelAccess({
    organizationId: input.organizationId,
    ownerMemberId: input.ownerMemberId,
    providerId: input.action.model.providerId,
    modelId: input.action.model.modelId,
    executionTarget: "cloud",
  })
  if (access.ok) return null
  return {
    ok: false,
    status: "failed",
    code: access.code,
    message: access.message,
    retryable: false,
    needsAttention: true,
  }
}

export async function executeCloudAgent(input: CloudAgentExecutorInput): Promise<CloudAgentExecution> {
  const deadlineController = new AbortController()
  const deadlineTimer = setTimeout(() => deadlineController.abort(new Error("automation_deadline_exceeded")), input.maximumRuntimeMs)
  const signal = AbortSignal.any([input.signal, deadlineController.signal])
  let client: ReturnType<typeof createHeadlessThreadClient> | null = null
  let nativeThreadId: string | null = null
  let engine: { lease: string; release: () => Promise<void> } | undefined
  try {
    const initialAuthorityFailure = await currentAgentAuthority(input)
    if (initialAuthorityFailure) return initialAuthorityFailure
    const runtime = await resolveCloudAgentReadyWorker(input, signal)
    if (!runtime.ok) {
      return cloudAgentRuntimeUnavailableResult({
        reason: runtime.reason,
        message: runtime.message,
        cancelled: input.signal.aborted,
        timedOut: deadlineController.signal.aborted,
      })
    }

    const previousReceipt = parseReceipt(input.previousReceipt)
    if (input.previousReceipt && !previousReceipt) {
      return { ok: false, status: "failed", code: "execution_runtime_unavailable", message: "The saved Cloud execution receipt is incomplete and cannot be recovered safely.", retryable: false, needsAttention: true }
    }
    if (previousReceipt && previousReceipt.workerId !== runtime.workerId) {
      return { ok: false, status: "failed", code: "execution_runtime_unavailable", message: "The Cloud worker changed while this Automation run was recovering.", retryable: false, needsAttention: true }
    }

    const workspaceId = previousReceipt?.workspaceId ?? input.workspaceId ?? runtime.workspaceId
    const connect = await connectHealth({
      ...(!previousReceipt || previousReceipt.engineLease ? { run: {
        userId: runtime.userId, automationRunId: input.automationRunId, maximumRuntimeMs: input.maximumRuntimeMs,
        mcpScopes: input.mcpScopes, previous: previousReceipt?.engineLease,
      } } : {}),
      organizationId: input.organizationId,
      workerId: runtime.workerId,
      baseUrl: runtime.baseUrl,
      access: runtime.access,
      workspaceId,
      action: input.action,
      signal,
    })
    if (!connect.ok) {
      return { ok: false, status: "failed", code: connect.code, message: connect.message,
        retryable: !previousReceipt && connect.retryable === true, needsAttention: connect.retryable === undefined && connect.code !== "execution_failed" }
    }

    engine = connect.engine
    const lease = engine?.lease
    client = createHeadlessThreadClient({
      ...(lease ? { engine: "v2" } : {}),
      baseUrl: runtime.baseUrl,
      workspaceId,
      token: runtime.access.clientToken,
      hostToken: runtime.access.hostToken,
      requestTimeoutMs: WORKER_REQUEST_TIMEOUT_MS,
      requireModelAvailability: true,
      fetch: (url, init = {}) => {
        const headers = new Headers(init.headers)
        if (lease) headers.set(ENGINE_HEADER, lease)
        return fetchPreviewNoRedirect(previewFetch(), url, { ...init, headers })
      },
      defaultModel: {
        providerId: input.action.model.providerId,
        modelId: input.action.model.modelId,
        ...(input.action.model.variant ? { variant: input.action.model.variant } : {}),
      },
    })

    const messageId = previousReceipt?.messageId ?? messageIdForRun(input.automationRunId)
    nativeThreadId = previousReceipt?.nativeThreadId ?? null
    const recoveringNativeThread = nativeThreadId !== null
    if (!nativeThreadId) {
      const authorityFailure = await currentAgentAuthority(input)
      if (authorityFailure) return authorityFailure
      const thread = await client.createThread({ title: `Automation: ${input.automationName}`, signal })
      nativeThreadId = thread.id
    }
    if (!recoveringNativeThread || lease) {
      await input.onAdmitted({ workerId: runtime.workerId, workspaceId, nativeThreadId, messageId, ...(lease ? { engineLease: lease } : {}) })
    }

    const authorityFailure = await currentAgentAuthority(input)
    if (authorityFailure) {
      if (recoveringNativeThread && !await abortAndObserve(client, nativeThreadId)) {
        return {
          ok: false,
          status: "failed",
          code: "execution_failed",
          message: "Model authority was revoked, but OpenWork Cloud could not confirm that the native thread stopped. Inspect the native run before retrying.",
          retryable: false,
          needsAttention: true,
          events: [{ type: "warning", payload: { code: "authority_revoked_abort_not_observed", nativeThreadId } }],
        }
      }
      return authorityFailure
    }
    const accepted = await client.sendTurn(nativeThreadId, {
      prompt: input.action.instructions,
      messageId,
      signal,
    })
    const waited = await client.waitForThread(nativeThreadId, {
      timeoutMs: Math.max(1, input.maximumRuntimeMs),
      since: accepted,
      signal,
    })
    if (waited.outcome === "failed" && waited.terminalError) {
      const transcript = await client.exportTranscript(nativeThreadId, { signal })
      const usage = usageFromTranscript(transcript.usage)
      return terminalFailure({ error: waited.terminalError, transcript, usage })
    }
    if (waited.outcome !== "settled") {
      const stopped = await abortAndObserve(client, nativeThreadId)
      const cancelled = input.signal.aborted
      if (!stopped) {
        return {
          ok: false,
          status: "failed",
          code: "execution_failed",
          message: "OpenWork Cloud could not confirm that the cancelled agent thread stopped. Inspect the native run before retrying.",
          retryable: false,
          needsAttention: true,
          events: [{ type: "warning", payload: { code: "abort_not_observed", nativeThreadId } }],
        }
      }
      return {
        ok: false,
        status: cancelled ? "cancelled" : "failed",
        code: cancelled ? "cancelled" : "execution_timed_out",
        message: cancelled ? "The Automation run was cancelled." : "The Automation run exceeded its maximum runtime.",
        retryable: false,
        events: [{ type: "terminal", payload: { status: cancelled ? "cancelled" : "failed" } }],
      }
    }

    const transcript = await client.exportTranscript(nativeThreadId, { signal })
    const usage = usageFromTranscript(transcript.usage)
    if (transcript.terminalError) return terminalFailure({ error: transcript.terminalError, transcript, usage })
    const resultSummary = transcript.finalAssistantText.trim() || "OpenWork Cloud completed the Automation run."
    const blocker = connectionBlockerFromToolCalls(transcript.messages.flatMap((message) => message.parts.flatMap((part) => part.type === "tool" ? [part] : [])))
    if (blocker) {
      return connectionBlockedExecution({ blocker, answer: transcript.finalAssistantText, usage, events: transcriptEvents(transcript, usage) })
    }
    return {
      ok: true,
      threadId: nativeThreadId,
      answer: resultSummary,
      workspaceId,
      resultSummary: resultSummary.slice(0, RESULT_SUMMARY_LIMIT),
      usage,
      events: [
        ...transcriptEvents(transcript, usage),
        { type: "terminal", payload: { status: "succeeded" } },
      ],
    }
  } catch (error) {
    const cancelled = input.signal.aborted
    const timedOut = deadlineController.signal.aborted
    if (client && nativeThreadId) {
      const stopped = await abortAndObserve(client, nativeThreadId)
      if (!stopped) {
        return {
          ok: false,
          status: "failed",
          code: "execution_failed",
          message: "OpenWork Cloud could not confirm that the interrupted agent thread stopped. Inspect the native run before retrying.",
          retryable: false,
          needsAttention: true,
          events: [{ type: "warning", payload: { code: "abort_not_observed", nativeThreadId } }],
        }
      }
    }
    const modelAccess = !cancelled && !timedOut && isHeadlessModelAccessError(error)
    return {
      ok: false,
      status: cancelled ? "cancelled" : "failed",
      code: cancelled ? "cancelled" : timedOut ? "execution_timed_out" : modelAccess ? "model_access_lost" : "execution_failed",
      needsAttention: modelAccess,
      message: cancelled ? "The Automation run was cancelled."
        : timedOut ? "The Automation run exceeded its maximum runtime." : error instanceof Error ? error.message : "Cloud agent execution failed.",
      retryable: false,
    }
  } finally {
    clearTimeout(deadlineTimer)
    await engine?.release()
  }
}
