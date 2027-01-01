import { createHash } from "node:crypto"
import { GATEWAY_MODEL_ERRORS, gatewayModelFailure } from "@openwork/types/den/gateway-model-errors"
import {
  connectionBlockerFromToolCalls,
  connectionBlockerMessage,
  createHeadlessThreadClient,
  isHeadlessModelAccessError,
} from "@openwork/headless-threads"
import { automationFailureDetail, automationTimeoutDetail, automationTurnFailureDetail } from "./automation-failure.mjs"
import { desktopEngineForcePolicy } from "./engine-force-policy.mjs"
import {
  createAttachedCommandStore,
  createSessionAccessStore,
  effectiveSessionAccess,
  isSessionAccessMode,
  SESSION_ACCESS_CAPABILITY,
  SESSION_CHOICE_CAPABILITY,
  sessionAccessKey,
} from "./session-access.mjs"

const EMPTY_USAGE = { inputTokens: null, outputTokens: null, costMicros: null }
/**
 * Den's 403 error for a desktop that was disconnected from its organization:
 * the credential is refused until someone signs in on this computer again.
 */
export const COMPUTER_DISCONNECTED_ERROR = "computer_disconnected"
/** Why Den refused the runner credential: the computer was disconnected, or any other 401/403. */
const credentialRejectionReason = (status, responseError) => status === 403 && responseError === COMPUTER_DISCONNECTED_ERROR
  ? COMPUTER_DISCONNECTED_ERROR
  : "credential_rejected"
const RUNNER_WORK_POLL_MS = 60_000
/** Extra silence between heartbeat ticks before a run counts as paused, as when the computer sleeps. */
const RUN_SUSPENDED_GAP_MS = 60_000
/** How long a run keeps rereading a chat it cannot read. Only the read repeats, never the prompt. */
const CHAT_READ_RECOVERY_MS = 60_000
const CHAT_READ_MIN_ATTEMPTS = 3
/** Inventory is gathered at most this often; it is sent only when it changed. */
const INVENTORY_MIN_INTERVAL_MS = 2 * 60_000
const INVENTORY_WORKSPACE_LIMIT = 50
const INVENTORY_MODEL_LIMIT = 200
const INVENTORY_REQUEST_TIMEOUT_MS = 10_000
const INVENTORY_CONCURRENCY = 4
/** Sessions a computer reports while its owner lets other devices reach all of them. */
const SESSION_REPORT_LIMIT = 100
/** Sessions are read at most this often, just under the work poll so each poll may report; sent only when they changed. */
const SESSION_REPORT_MIN_INTERVAL_MS = 55_000
/** Older Den versions without session reporting answer 404; ask again this much later. */
const SESSION_REPORT_DISABLED_RETRY_MS = 10 * 60_000
/** Archived sessions count toward a v1 list's limit, so more than a report holds are read. */
const SESSION_LIST_V1_LIMIT = 300
const SESSION_LIST_V2_PAGE_LIMIT = 200
const SESSION_LIST_V2_MAX_PAGES = 20

function serializedError(value) {
  if (value instanceof Error) return value.message
  if (typeof value === "string") return value
  if (typeof value?.message === "string") return value.message
  if (typeof value?.data?.message === "string") return value.data.message
  try { return JSON.stringify(value) } catch { return String(value) }
}

export function classifyAutomationExecutionError(error) {
  const gateway = gatewayModelFailure(error)
  if (gateway) return { code: "model_access_lost", message: GATEWAY_MODEL_ERRORS[gateway] }
  const raw = serializedError(error)
  if (error?.code === "model_access_lost") {
    return { code: "model_access_lost", message: raw }
  }
  if (isHeadlessModelAccessError(error)) {
    const identity = raw.match(/model\s+not\s+found\s*:\s*([^.,}\]"\n]+)/i)?.[1]?.trim()
    return {
      code: "model_access_lost",
      message: identity
        ? `The selected model ${identity} is no longer available. Choose a supported model to resume this Automation.`
        : "The selected model is no longer available. Choose a supported model to resume this Automation.",
    }
  }
  return {
    code: "execution_failed",
    message: raw || "Desktop Automation execution failed",
  }
}

/**
 * How long a remote session's first turn is watched before it is reported.
 * Long enough for a provider to reject the request, short enough that the
 * runner slot held during the window is released promptly.
 */
export const REMOTE_SESSION_FIRST_TURN_WINDOW_MS = 20_000
const REMOTE_SESSION_IDLE_GRACE_MS = 5_000
const REMOTE_SESSION_POLL_MS = 500
const REMOTE_SESSION_MESSAGE_LIMIT = 2_000

function isProviderAuthError(error, raw) {
  if (error?.name === "ProviderAuthError") return true
  return /invalid\s+api\s+key|authentication\s+failed|unauthori[sz]ed|\b401\b/i.test(raw)
}

export function automationFailureCategory(error, stage) {
  const status = error?.status ?? error?.statusCode ?? error?.data?.statusCode;
  if (error?.code === "cancelled") return "cancelled";
  if (error?.name === "TimeoutError" || error?.code === "execution_timeout" || status === 408 || status === 504) return "timeout";
  if (status === 401 || status === 403 || error?.name === "ProviderAuthError"
    || error?.code === "connection_action_required") return "auth";
  if (stage === "runner" || error?.code === "execution_runtime_unavailable" || error?.code === "runner_lease_lost") return "runner";
  return "engine_model";
}

function automationError(code, message) {
  return Object.assign(new Error(message), { code });
}

/**
 * Classifies a remote session's first-turn failure. Desktop Automations keep
 * `classifyAutomationExecutionError`; this only adds the credential case.
 */
export function classifyRemoteSessionError(error) {
  if (gatewayModelFailure(error)) return classifyAutomationExecutionError(error)
  const raw = serializedError(error)
  if (isProviderAuthError(error, raw)) {
    return { code: "provider_auth_failed", message: "The model provider rejected its credentials." }
  }
  return classifyAutomationExecutionError(error)
}

function remoteSessionFailureMessage(sessionId, workspaceId, summary, raw) {
  const location = `The first reply failed in local session ${sessionId} (workspace ${workspaceId}).`
  const detail = raw && raw !== summary ? ` Provider error: ${raw}` : ""
  return `${location} ${summary}${detail}`.slice(0, REMOTE_SESSION_MESSAGE_LIMIT)
}

function hasAssistantOutput(message) {
  return (Array.isArray(message?.parts) ? message.parts : []).some((part) => (
    part?.type === "tool"
    || ((part?.type === "text" || part?.type === "reasoning") && typeof part.text === "string" && part.text.trim())
  ))
}

/**
 * Watches a freshly prompted session until its first turn shows a reply, an
 * error, or the window ends. A busy session at the deadline counts as started;
 * only an explicit error or an idle session without output counts as failed.
 */
async function observeRemoteSessionFirstTurn(client, sessionId, workspaceId, options) {
  const windowMs = options.firstTurnWindowMs ?? REMOTE_SESSION_FIRST_TURN_WINDOW_MS
  const idleGraceMs = options.idleGraceMs ?? REMOTE_SESSION_IDLE_GRACE_MS
  const pollIntervalMs = options.pollIntervalMs ?? REMOTE_SESSION_POLL_MS
  const startedAt = Date.now()
  const deadlineAt = startedAt + windowMs
  while (Date.now() < deadlineAt) {
    const timeoutSignal = AbortSignal.timeout(Math.max(1, deadlineAt - Date.now()))
    let snapshot = null
    try {
      snapshot = await client.getThreadSnapshot(sessionId, {
        signal: AbortSignal.any([options.signal, timeoutSignal]),
        limit: 50,
      })
    } catch (error) {
      if (options.signal.aborted) throw error
      // The session exists and accepted its prompt; an unreadable snapshot
      // is not evidence of failure, so keep watching until the window ends.
    }
    const assistants = Array.isArray(snapshot?.messages)
      ? snapshot.messages.filter((message) => message?.role === "assistant")
      : []
    const failed = [...assistants].reverse().find((message) => message?.error)
    if (failed) {
      const classified = classifyRemoteSessionError(failed.error)
      return {
        outcome: "failed",
        code: classified.code,
        message: remoteSessionFailureMessage(sessionId, workspaceId, classified.message, serializedError(failed.error)),
      }
    }
    if (assistants.some(hasAssistantOutput)) return { outcome: "replied" }
    if (snapshot?.status?.type === "idle" && Date.now() - startedAt >= idleGraceMs) {
      return {
        outcome: "failed",
        code: "no_reply",
        message: remoteSessionFailureMessage(sessionId, workspaceId, "The session stopped without replying.", ""),
      }
    }
    const remaining = deadlineAt - Date.now()
    if (remaining <= 0) break
    await sleep(Math.min(pollIntervalMs, remaining), options.signal)
  }
  return { outcome: "busy" }
}

/**
 * After a remote session is delivered, its progress is followed in the
 * background until it settles so Den callers can see the outcome.
 */
export const REMOTE_SESSION_WATCH = Object.freeze({
  fastPollMs: 3_000,
  fastWindowMs: 5 * 60_000,
  slowPollMs: 15_000,
  keepaliveMs: 60_000,
  maxMs: 6 * 60 * 60_000,
  /** Consecutive idle polls without any reply before the session counts as silent. */
  silentIdlePolls: 3,
})
const REMOTE_SESSION_FINAL_TEXT_LIMIT = 20_000
const REMOTE_SESSION_SNAPSHOT_LIMIT = 200

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/** Reads the optional engine and model a headless thread may carry. */
export function remoteSessionThreadIdentity(thread) {
  const engine = thread?.engine === "v1" || thread?.engine === "v2" ? thread.engine : undefined
  const raw = isRecord(thread?.model) ? thread.model : null
  const model = raw && typeof raw.providerId === "string" && raw.providerId && typeof raw.modelId === "string" && raw.modelId
    ? {
      providerId: raw.providerId,
      modelId: raw.modelId,
      ...(typeof raw.variant === "string" && raw.variant ? { variant: raw.variant } : {}),
    }
    : undefined
  return { ...(engine ? { engine } : {}), ...(model ? { model } : {}) }
}

function messageText(message) {
  return (Array.isArray(message?.parts) ? message.parts : [])
    .filter((part) => part?.type === "text" && !part.synthetic && !part.ignored && typeof part.text === "string")
    .map((part) => part.text.trim())
    .filter(Boolean)
    .join("\n\n")
}

/**
 * Reads the pending permission or question for a session through the same
 * engine proxy routes the desktop UI and task recovery already use.
 * Returns undefined when the probe could not be read.
 */
export async function readRemoteSessionWaitingFor(local, workspaceId, sessionId, engine, fetchImpl, signal) {
  const workspace = `/workspace/${encodeURIComponent(workspaceId)}`
  const session = encodeURIComponent(sessionId)
  const [permissionPath, questionPath] = engine === "v2"
    ? [`${workspace}/opencode2/api/session/${session}/permission`, `${workspace}/opencode2/api/session/${session}/form`]
    : [`${workspace}/opencode/permission`, `${workspace}/opencode/question`]
  const list = async (requestPath) => {
    const payload = await requestJson(fetchImpl, local.baseUrl, local.token, requestPath, { signal })
    const rows = isRecord(payload) && "data" in payload ? payload.data : payload
    if (!Array.isArray(rows)) throw new Error("Invalid pending request list")
    return rows.filter((row) => isRecord(row) && (engine === "v2" || row.sessionID === sessionId))
  }
  try {
    const [permissions, questions] = await Promise.all([list(permissionPath), list(questionPath)])
    if (permissions.length) return "permission"
    if (questions.length) return "question"
    return null
  } catch (error) {
    if (signal.aborted) throw error
    return undefined
  }
}

/** Turns one local snapshot into the session report Den stores. */
export function remoteSessionObservation(snapshot, waitingFor) {
  const messages = Array.isArray(snapshot?.messages) ? snapshot.messages : []
  let lastUser = -1
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "user") { lastUser = index; break }
  }
  const replies = messages.slice(lastUser + 1).filter((message) => message?.role === "assistant")
  const failed = [...replies].reverse().find((message) => message?.error)
  const running = snapshot?.status?.type === "busy" || snapshot?.status?.type === "retry"
  if (failed && !running) {
    const classified = classifyRemoteSessionError(failed.error)
    return {
      status: "error",
      error: {
        code: classified.code,
        message: (classified.message || "The session failed").slice(0, REMOTE_SESSION_MESSAGE_LIMIT),
      },
      messageCount: messages.length,
    }
  }
  if (waitingFor) return { status: "waiting", waitingFor, messageCount: messages.length }
  if (running) return { status: "running", messageCount: messages.length }
  const finalText = [...replies].reverse().map(messageText).find(Boolean)
  if (finalText || replies.some(hasAssistantOutput)) {
    return {
      status: "idle",
      ...(finalText ? { finalText: finalText.slice(0, REMOTE_SESSION_FINAL_TEXT_LIMIT) } : {}),
      messageCount: messages.length,
    }
  }
  // Idle with no reply yet: status and messages are read separately, so one
  // such read is not proof the session stopped.
  return { status: "silent", messageCount: messages.length }
}

function observationKey(observation) {
  return JSON.stringify([
    observation.status,
    observation.waitingFor ?? null,
    observation.error?.code ?? null,
    observation.error?.message ?? null,
    observation.finalText ?? null,
  ])
}

/**
 * Follows a delivered remote session and reports its progress until it
 * settles, the watch window ends, or Den stops accepting reports.
 * `report` resolves to false when Den retired the command (404/409).
 */
export async function watchRemoteSession(input) {
  const timing = { ...REMOTE_SESSION_WATCH, ...input.timing }
  const fetchImpl = input.fetchImpl ?? fetch
  const startedAt = Date.now()
  let lastKey = null
  let lastReportedAt = 0
  let silentPolls = 0
  let turnSeen = false
  while (!input.signal.aborted && Date.now() - startedAt < timing.maxMs) {
    let observation = null
    try {
      const local = await input.getLocalRuntime()
      if (!local?.baseUrl || !local?.token) throw new Error("The desktop runtime is unavailable")
      const client = createWorkspaceSessionClient(local, input.workspaceId, fetchImpl)
      const snapshot = await client.getThreadSnapshot(input.sessionId, {
        signal: input.signal,
        limit: REMOTE_SESSION_SNAPSHOT_LIMIT,
      })
      const running = snapshot?.status?.type === "busy" || snapshot?.status?.type === "retry"
      // A long turn pushes its own user message out of the bounded tail; once seen, it stays sent.
      if (input.turn && !turnSeen && !remoteSessionTurnVisible(snapshot, input.turn) && input.turn.messageId
        && Array.isArray(snapshot?.messages) && snapshot.messages.length > 0) {
        turnSeen = remoteSessionTurnVisible(await client.getThreadSnapshot(input.sessionId, { signal: input.signal }), input.turn)
      }
      if (input.turn && !turnSeen && remoteSessionTurnVisible(snapshot, input.turn)) turnSeen = true
      if (input.turn && !turnSeen) {
        // A follow-up was just accepted; until its user message shows up the
        // previous turn's answer must not be reported as this turn's.
        observation = { status: "silent", messageCount: Array.isArray(snapshot?.messages) ? snapshot.messages.length : 0 }
      } else {
        const waitingFor = running
          ? await readRemoteSessionWaitingFor(local, input.workspaceId, input.sessionId, input.engine, fetchImpl, input.signal)
          : null
        observation = remoteSessionObservation(snapshot, waitingFor)
      }
    } catch (error) {
      if (input.signal.aborted) return "stopped"
      if (error?.status === 404) {
        observation = {
          status: "error",
          error: { code: "session_not_found", message: "The local session is no longer available." },
        }
      } else {
        input.log?.(`remote session watch read failed: ${serializedError(error)}`)
      }
    }
    if (observation?.status === "silent") {
      silentPolls += 1
      observation = silentPolls >= timing.silentIdlePolls
        ? {
          status: "error",
          error: { code: "no_reply", message: "The session stopped without replying." },
          messageCount: observation.messageCount,
        }
        : null
    } else if (observation) {
      silentPolls = 0
    }
    if (observation) {
      const key = observationKey(observation)
      const terminal = observation.status === "idle" || observation.status === "error"
      if (key !== lastKey || Date.now() - lastReportedAt >= timing.keepaliveMs) {
        let accepted
        try {
          accepted = await input.report({
            ...observation,
            waitingFor: observation.waitingFor ?? null,
            error: observation.error ?? null,
            ...(input.engine ? { engine: input.engine } : {}),
            ...(input.model ? { model: input.model } : {}),
            observedAt: Date.now(),
          })
        } catch (error) {
          if (input.signal.aborted) return "stopped"
          input.log?.(`remote session progress report failed: ${serializedError(error)}`)
          accepted = null
        }
        if (accepted === false) return "retired"
        if (accepted === true) {
          lastKey = key
          lastReportedAt = Date.now()
          if (terminal) return observation.status
        }
      }
    }
    const elapsed = Date.now() - startedAt
    try {
      await sleep(elapsed < timing.fastWindowMs ? timing.fastPollMs : timing.slowPollMs, input.signal)
    } catch {
      return "stopped"
    }
  }
  return input.signal.aborted ? "stopped" : "expired"
}

function lastUserMessageId(snapshot) {
  const messages = Array.isArray(snapshot?.messages) ? snapshot.messages : []
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "user") return typeof messages[index].id === "string" ? messages[index].id : null
  }
  return null
}

/** Whether the user message of a just-accepted follow-up is in the snapshot. */
export function remoteSessionTurnVisible(snapshot, turn) {
  const messages = Array.isArray(snapshot?.messages) ? snapshot.messages : []
  if (turn.messageId) return messages.some((message) => message?.role === "user" && message.id === turn.messageId)
  const latest = lastUserMessageId(snapshot)
  return Boolean(latest) && latest !== turn.previousUserMessageId
}

/**
 * Den asks the runner that delivered a remote session to read, follow up on,
 * or stop it. Each request is short and bounded so it never needs the runner
 * slot an Automation run holds.
 */
export const REMOTE_SESSION_REQUEST_TIMEOUT_MS = 15_000
export const REMOTE_SESSION_REQUEST_POLL = Object.freeze({
  /** How often pending requests are fetched while the desktop is in active remote use. */
  pollMs: 2_000,
  /** How long after the last remote-session activity the fast poll continues. */
  activeWindowMs: 30 * 60_000,
})
export const REMOTE_SESSION_CONTROL_CAPABILITY = "remote_session_control_v1"
/** Asks Den's runner event stream to announce queued remote-session tasks. */
export const REMOTE_SESSION_PUSH_HEADER = "X-OpenWork-Remote-Session-Push"
/** An older Den may not serve runner events; ask again this much later. */
const REMOTE_SESSION_PUSH_DISABLED_RETRY_MS = 10 * 60_000

/**
 * Reads a server-sent event stream and calls onEvent with each event's type.
 * Returns when the stream ends; a read error (including an aborted fetch) throws.
 */
export async function readRunnerEvents(body, isActive, onEvent) {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  try {
    while (isActive()) {
      const { done, value } = await reader.read()
      if (done) return
      buffer += decoder.decode(value, { stream: true }).replaceAll("\r\n", "\n")
      let boundary
      while ((boundary = buffer.indexOf("\n\n")) >= 0) {
        const block = buffer.slice(0, boundary)
        buffer = buffer.slice(boundary + 2)
        let type = "message"
        for (const line of block.split("\n")) {
          if (line.startsWith("event:")) type = line.slice(6).trim()
        }
        onEvent(type)
      }
    }
  } finally {
    reader.cancel().catch(() => undefined)
  }
}
export const REMOTE_SESSION_RECOVERY_CAPABILITY = "remote_session_recovery_v1"
const TRANSCRIPT_TEXT_LIMIT = 20_000
const TOOL_SUMMARY_LIMIT = 2_000
const TOOL_CALLS_PER_MESSAGE_LIMIT = 200
const TRANSCRIPT_PARTS_LIMIT = 200
const REASONING_PART_LIMIT = 4_000
/** Summaries past this per-message budget are dropped so one message always fits a page. */
const TOOL_SUMMARY_BUDGET_BYTES = 64 * 1024
/** Den accepts 256 KB; the rest is headroom for the result envelope. */
const TRANSCRIPT_PAGE_BUDGET_BYTES = 224 * 1024

function jsonBytes(value) {
  return Buffer.byteLength(JSON.stringify(value), "utf8")
}

function boundedSummary(value) {
  if (value === undefined || value === null) return { text: null, truncated: false }
  let raw
  if (typeof value === "string") raw = value
  else {
    try { raw = JSON.stringify(value) } catch { raw = String(value) }
  }
  if (typeof raw !== "string") return { text: null, truncated: false }
  return raw.length > TOOL_SUMMARY_LIMIT
    ? { text: raw.slice(0, TOOL_SUMMARY_LIMIT), truncated: true }
    : { text: raw, truncated: false }
}

function transcriptToolCalls(message) {
  const tools = (Array.isArray(message?.parts) ? message.parts : []).filter((part) => part?.type === "tool")
  let budget = TOOL_SUMMARY_BUDGET_BYTES
  return tools.slice(0, TOOL_CALLS_PER_MESSAGE_LIMIT).map((part) => {
    const input = boundedSummary(part.toolInput)
    const output = boundedSummary(part.toolOutput)
    const error = boundedSummary(part.toolError)
    const call = {
      id: String(part.id ?? "").slice(0, 240),
      name: String(part.tool ?? "").slice(0, 240),
      status: typeof part.toolStatus === "string" ? part.toolStatus.slice(0, 60) : null,
      input: input.text,
      output: output.text,
      error: error.text,
      truncated: input.truncated || output.truncated || error.truncated,
    }
    const size = jsonBytes(call)
    if (size > budget) {
      budget = 0
      const listed = { ...call, input: null, output: null, error: null }
      return { ...listed, truncated: listed.truncated || call.input !== null || call.output !== null || call.error !== null }
    }
    budget -= size
    return call
  })
}

function timestamp(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null
}

/**
 * The message's text, reasoning and tool steps in the order the engine
 * recorded them. Tool summaries share the same per-message budget as
 * `toolCalls`; past it a step keeps its name and status only.
 */
function transcriptParts(message) {
  const parts = (Array.isArray(message?.parts) ? message.parts : [])
    .filter((part) => !part?.synthetic && !part?.ignored)
    .filter((part) => part?.type === "tool" || ((part?.type === "text" || part?.type === "reasoning") && typeof part.text === "string" && part.text.trim()))
    .slice(0, TRANSCRIPT_PARTS_LIMIT)
  let budget = TOOL_SUMMARY_BUDGET_BYTES
  // Text and reasoning share one character budget, so a message's steps never
  // outgrow the page however many text parts it has.
  let chars = TRANSCRIPT_TEXT_LIMIT
  const prose = (text, cap) => {
    const kept = text.slice(0, Math.min(cap, chars))
    chars -= kept.length
    return kept
  }
  return parts.map((part) => {
    if (part.type === "text") return { type: "text", text: prose(part.text, TRANSCRIPT_TEXT_LIMIT) }
    const startedAt = timestamp(part.startedAt)
    const endedAt = timestamp(part.endedAt)
    if (part.type === "reasoning") {
      return {
        type: "reasoning",
        text: prose(part.text, REASONING_PART_LIMIT),
        ...(startedAt !== null && endedAt !== null && endedAt >= startedAt ? { durationMs: endedAt - startedAt } : {}),
      }
    }
    const input = boundedSummary(part.toolInput)
    const output = boundedSummary(part.toolOutput)
    const error = boundedSummary(part.toolError)
    const step = {
      type: "tool",
      id: String(part.id ?? "").slice(0, 240),
      name: String(part.tool ?? "").slice(0, 240),
      status: typeof part.toolStatus === "string" ? part.toolStatus.slice(0, 60) : null,
      ...(typeof part.toolTitle === "string" && part.toolTitle ? { title: part.toolTitle.slice(0, 240) } : {}),
      input: input.text,
      output: output.text,
      error: error.text,
      truncated: input.truncated || output.truncated || error.truncated,
      ...(startedAt === null ? {} : { startedAt }),
      ...(endedAt === null ? {} : { endedAt }),
    }
    const size = jsonBytes(step)
    if (size > budget) {
      budget = 0
      return { ...step, input: null, output: null, error: null, truncated: step.truncated || step.input !== null || step.output !== null || step.error !== null }
    }
    budget -= size
    return step
  })
}

function transcriptMessage(message) {
  const text = messageText(message)
  const failure = message?.error ? classifyRemoteSessionError(message.error) : null
  const toolCount = (Array.isArray(message?.parts) ? message.parts : []).filter((part) => part?.type === "tool").length
  const completedAt = timestamp(message?.completedAt)
  return {
    id: String(message.id ?? "").slice(0, 240),
    role: message.role,
    createdAt: timestamp(message?.createdAt),
    text: text.slice(0, TRANSCRIPT_TEXT_LIMIT),
    truncated: text.length > TRANSCRIPT_TEXT_LIMIT || toolCount > TOOL_CALLS_PER_MESSAGE_LIMIT,
    toolCalls: transcriptToolCalls(message),
    error: failure
      ? { code: failure.code.slice(0, 60), message: (failure.message || "The turn failed").slice(0, REMOTE_SESSION_MESSAGE_LIMIT) }
      : null,
    parts: transcriptParts(message),
    ...(completedAt === null ? {} : { completedAt }),
  }
}

function invalidCursorError(cursor) {
  const error = new Error(`No message ${cursor} in this session; read again without a cursor.`)
  Object.defineProperty(error, "code", { value: "invalid_cursor" })
  return error
}

/**
 * One transcript page. Cursors are message ids, so a page stays stable while
 * the session grows: from "start" pages forward after the cursor, from "end"
 * pages backward before it. Pages hold at most `limit` messages and stop early
 * to stay within Den's result size.
 */
export function remoteSessionTranscriptPage(snapshot, input, waitingFor) {
  const messages = (Array.isArray(snapshot?.messages) ? snapshot.messages : [])
    .filter((message) => message?.role === "user" || message?.role === "assistant")
  const cursorIndex = input.cursor ? messages.findIndex((message) => message.id === input.cursor) : -1
  if (input.cursor && cursorIndex < 0) throw invalidCursorError(input.cursor)
  const forward = input.from === "start"
  const page = []
  let bytes = 0
  let index = forward ? (input.cursor ? cursorIndex + 1 : 0) : (input.cursor ? cursorIndex - 1 : messages.length - 1)
  while (index >= 0 && index < messages.length && page.length < input.limit) {
    const mapped = transcriptMessage(messages[index])
    const size = jsonBytes(mapped)
    if (page.length > 0 && bytes + size > TRANSCRIPT_PAGE_BUDGET_BYTES) break
    page.push(mapped)
    bytes += size
    index += forward ? 1 : -1
  }
  const more = index >= 0 && index < messages.length
  if (!forward) page.reverse()
  const observation = remoteSessionObservation(snapshot, waitingFor)
  const status = observation.status === "silent" ? "idle" : observation.status
  return {
    title: typeof snapshot?.title === "string" ? snapshot.title.slice(0, 240) : null,
    status,
    waitingFor: status === "waiting" ? observation.waitingFor ?? null : null,
    lastError: observation.error ?? null,
    messageCount: messages.length,
    from: forward ? "start" : "end",
    messages: page,
    nextCursor: more && page.length ? (forward ? page.at(-1).id : page[0].id) : null,
  }
}

function modelInputFromAssignment(model) {
  return model
    ? { providerId: model.providerId, modelId: model.modelId, ...(model.variant ? { variant: model.variant } : {}) }
    : undefined
}

/**
 * Runs one Den request against the local session it names. The caller bounds
 * it with `options.signal`. A follow-up returns the turn the progress watcher
 * should wait for.
 */
export async function executeRemoteSessionRequest(assignment, options) {
  const fetchImpl = options.fetchImpl ?? fetch
  const local = await options.getLocalRuntime()
  if (!local?.baseUrl || !local?.token) {
    const error = new Error("The desktop runtime is unavailable")
    Object.defineProperty(error, "code", { value: "runtime_unavailable" })
    throw error
  }
  const client = createWorkspaceSessionClient(local, assignment.workspaceId, fetchImpl)
  if (assignment.action === "read") {
    const snapshot = await client.getThreadSnapshot(assignment.sessionId, { signal: options.signal })
    const running = snapshot?.status?.type === "busy" || snapshot?.status?.type === "retry"
    const waitingFor = running
      ? await readRemoteSessionWaitingFor(local, assignment.workspaceId, assignment.sessionId, assignment.engine ?? undefined, fetchImpl, options.signal)
      : null
    return { action: "read", result: remoteSessionTranscriptPage(snapshot, assignment.input, waitingFor ?? null) }
  }
  if (assignment.action === "send") {
    const model = modelInputFromAssignment(assignment.input.model)
    const before = assignment.input.messageId
      ? null
      : await client.getThreadSnapshot(assignment.sessionId, { signal: options.signal, limit: 50 })
    const accepted = await client.sendTurn(assignment.sessionId, {
      prompt: assignment.input.prompt,
      ...(assignment.input.messageId ? { messageId: assignment.input.messageId } : {}),
      ...(model ? { model } : {}),
      signal: options.signal,
    })
    return {
      action: "send",
      result: { messageId: accepted.messageId ?? null, alreadyPresent: accepted.alreadyPresent === true },
      turn: { messageId: accepted.messageId ?? null, previousUserMessageId: before ? lastUserMessageId(before) : null },
      model,
    }
  }
  if (assignment.action === "stop") {
    if (assignment.input.messageId) {
      const snapshot = await client.getThreadSnapshot(assignment.sessionId, { signal: options.signal, limit: 50 })
      if (lastUserMessageId(snapshot) !== assignment.input.messageId) {
        return { action: "stop", result: { stopped: false, reason: "different_turn" } }
      }
    }
    const aborted = await client.abortThread(assignment.sessionId, { signal: options.signal })
    return { action: "stop", result: { stopped: aborted.accepted === true, reason: null } }
  }
  const error = new Error(`Unsupported remote-session request ${String(assignment.action)}`)
  Object.defineProperty(error, "code", { value: "unsupported_request" })
  throw error
}

/** The failure Den stores for a request; never echoes more than 2,000 characters. */
export function classifyRemoteSessionRequestError(error, timedOut) {
  if (timedOut) {
    return { code: "desktop_timeout", message: "The desktop did not finish the request in time." }
  }
  if (error?.status === 404) {
    return { code: "unknown_session", message: "The local session is no longer available." }
  }
  if (["invalid_cursor", "runtime_unavailable", "unsupported_request"].includes(error?.code)) {
    return { code: error.code, message: serializedError(error).slice(0, REMOTE_SESSION_MESSAGE_LIMIT) }
  }
  return {
    code: "request_failed",
    message: (serializedError(error) || "The desktop request failed").slice(0, REMOTE_SESSION_MESSAGE_LIMIT),
  }
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort)
      resolve()
    }, ms)
    const abort = () => {
      clearTimeout(timer)
      reject(signal.reason instanceof Error ? signal.reason : new Error("Automation run cancelled"))
    }
    if (signal.aborted) abort()
    else signal.addEventListener("abort", abort, { once: true })
  })
}

export async function requestJson(fetchImpl, baseUrl, token, requestPath, options = {}) {
  const response = await fetchImpl(`${baseUrl.replace(/\/+$/, "")}${requestPath}`, {
    method: options.method ?? "GET",
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${token}`,
      ...(options.body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: options.signal,
    redirect: options.redirect,
  })
  if (options.redirect === "error" && (response.redirected || (response.status >= 300 && response.status < 400))) {
    await response.body?.cancel()
    throw new Error("This request cannot follow redirects")
  }
  const text = await response.text()
  let payload = null
  try { payload = text ? JSON.parse(text) : null } catch { /* handled below */ }
  if (!response.ok) {
    const error = new Error(String(payload?.message ?? payload?.error ?? `Request returned ${response.status}`))
    Object.defineProperty(error, "status", { value: response.status })
    // The `error` name the server answered with. Not `code`: failures are classified by that elsewhere.
    if (typeof payload?.error === "string") Object.defineProperty(error, "responseError", { value: payload.error })
    Object.defineProperty(error, "responseBody", { value: payload })
    throw error
  }
  return payload
}

export function createWorkspaceSessionClient(local, workspaceId, fetchImpl, requireModelAvailability = false, engine = undefined) {
  return createHeadlessThreadClient({
    baseUrl: local.baseUrl,
    workspaceId,
    token: local.token,
    requireModelAvailability,
    ...(engine ? { engine } : {}),
    // Automation run receipts own recovery; desktop restart must not independently
    // resume an occurrence that its scheduler may already have settled or retried.
    fetch: (input, init) => {
      const headers = new Headers(init?.headers)
      headers.set("x-openwork-task-recovery", "off")
      return fetchImpl(input, { ...init, headers })
    },
    requestTimeoutMs: requireModelAvailability ? 15_000 : 0,
  })
}

function assistantResult(snapshot) {
  const assistants = Array.isArray(snapshot?.messages)
    ? snapshot.messages.filter((message) => message?.role === "assistant")
    : []
  let resultSummary = null
  let inputTokens = 0
  let outputTokens = 0
  let sawInput = false
  let sawOutput = false
  let sawCompletedTool = false
  for (const message of assistants) {
    const usage = message?.usage
    if (Number.isFinite(usage?.inputTokens)) { inputTokens += Number(usage.inputTokens); sawInput = true }
    if (Number.isFinite(usage?.outputTokens)) { outputTokens += Number(usage.outputTokens); sawOutput = true }
    for (const part of Array.isArray(message?.parts) ? message.parts : []) {
      if (part?.type === "text" && typeof part.text === "string" && part.text.trim()) {
        resultSummary = part.text.trim().slice(0, 20_000)
      }
      if (part?.type === "tool" && part?.toolStatus === "completed") {
        sawCompletedTool = true
      }
    }
  }
  const toolCalls = assistants.flatMap((message) => (Array.isArray(message?.parts) ? message.parts : [])
    .filter((part) => part?.type === "tool")
    .map((part) => ({ name: String(part.tool ?? ""), output: part.toolOutput ?? null, error: part.toolError ?? null })))
  return {
    resultSummary,
    hasCompletedOutput: Boolean(resultSummary) || sawCompletedTool,
    connectionBlocker: connectionBlockerFromToolCalls(toolCalls),
    usage: {
      inputTokens: sawInput ? inputTokens : null,
      outputTokens: sawOutput ? outputTokens : null,
      costMicros: null,
    },
  }
}

function isTransientRequestError(error) {
  const status = error?.status
  return !Number.isInteger(status) || status >= 500 || status === 408 || status === 429
}

function deliveryFailureKind(error) {
  if (error?.status === 409 && error.responseError === "terminal_result_conflict") return "conflict"
  if (error?.status === 409 && error.responseError === "runner_lease_lost") return "lease_lost"
  return Number.isInteger(error?.status) ? "rejected" : "unreachable"
}

/** Whether the chat's last turn ended in an answer, rather than being cut off before or during a tool call. */
function endsWithAnswer(snapshot) {
  const last = snapshot?.messages?.at(-1)
  if (last?.role !== "assistant" || last.completedAt == null) return false
  const part = last.parts.findLast(({ type }) => type === "text" || type === "tool")
  return part?.type === "text" && Boolean(part.text?.trim())
}

function assistantFailure(snapshot) {
  const messages = Array.isArray(snapshot?.messages) ? snapshot.messages : []
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message?.role !== "assistant" || !message.error) continue
    return { ...classifyAutomationExecutionError(message.error), failureCategory: automationFailureCategory(message.error, "engine"), failureDetail: automationTurnFailureDetail(message.error) }
  }
  return null
}

/**
 * Picks the assignment's target workspace.
 *
 * A pinned workspace must exist locally: running the Automation in whatever
 * workspace happens to be active would silently retarget it, which is the
 * exact bug pinning exists to prevent. Unpinned (legacy) assignments keep the
 * historical active-workspace fallback.
 */
export function resolveAssignmentWorkspace(listed, pinnedWorkspaceId) {
  const workspaces = Array.isArray(listed?.items) ? listed.items : []
  if (pinnedWorkspaceId) {
    const pinned = workspaces.find((item) => item?.id === pinnedWorkspaceId)
    if (!pinned?.id) {
      const error = new Error(`The Automation's pinned workspace is not available on this desktop`)
      Object.defineProperty(error, "code", { value: "execution_runtime_unavailable" })
      throw error
    }
    return pinned
  }
  const workspace = workspaces.find((item) => item?.id === listed?.activeId) ?? workspaces[0]
  if (!workspace?.id) throw automationError("execution_runtime_unavailable", "No local workspace is available")
  return workspace
}

/**
 * Ids of the workspaces this desktop has, or null when the local runtime
 * cannot say (it is starting, or unreachable).
 */
export async function listLocalWorkspaceIds(options) {
  const local = await options.getLocalRuntime()
  if (!local?.baseUrl || !local?.token) return null
  const listed = await requestJson(options.fetchImpl ?? fetch, local.baseUrl, local.token, "/workspaces", { signal: options.signal })
  const items = Array.isArray(listed?.items) ? listed.items : []
  return new Set(items.flatMap((item) => (typeof item?.id === "string" && item.id ? [item.id] : [])))
}

/**
 * Picks the first work item this desktop can run. A member may have many
 * desktops and every one of them sees the same work, so a run pinned to a
 * workspace this desktop lacks is left for the desktop that has it rather
 * than claimed and failed here. Local workspaces are listed only when a pinned
 * item appears; when they cannot be listed, pinned items wait for the next poll.
 */
export async function selectRunnableWorkItem(items, listWorkspaceIds) {
  let workspaceIds
  for (const item of Array.isArray(items) ? items : []) {
    if (item?.kind === "remote_session_create" || item?.kind === "remote_session_attach") {
      if (item.commandId) return item
      continue
    }
    if (!item?.runId) continue
    if (!item.workspaceId) return item
    if (workspaceIds === undefined) workspaceIds = await listWorkspaceIds().catch(() => null)
    if (workspaceIds?.has(item.workspaceId)) return item
  }
  return null
}

/** Runs the assignment as a normal visible local OpenWork thread. */
export async function executeDesktopAutomation(assignment, options) {
  const local = await options.getLocalRuntime()
  if (!local?.baseUrl || !local?.token) throw automationError("execution_runtime_unavailable", "The desktop runtime is unavailable")
  const localRequest = (requestPath, request = {}) => requestJson(
    options.fetchImpl ?? fetch,
    local.baseUrl,
    local.token,
    requestPath,
    { ...request, signal: options.signal },
  )
  options.onStage?.("workspace")
  const listed = await localRequest("/workspaces")
  const workspace = resolveAssignmentWorkspace(listed, assignment.workspaceId ?? null)
  const workspaceId = String(workspace.id)
  const client = createWorkspaceSessionClient(local, workspaceId, options.fetchImpl ?? fetch, true)
  options.onStage?.("start")
  const created = await client.createThread({
    title: `Automation: ${assignment.automationName}`.slice(0, 120),
    ...(assignment.instructions ? { prompt: assignment.instructions } : {}),
    model: modelInputFromAssignment(assignment.model),
    signal: options.signal,
  })
  const sessionId = created.id
  options.onStage?.("run")
  // The assignment signal is already aborted when this listener runs. Do not
  // pass it to the cleanup request or fetch can reject before reaching OpenCode.
  const abort = () => void client.abortThread(sessionId).catch(() => undefined)
  options.signal.addEventListener("abort", abort, { once: true })
  try {
    const startedAt = Date.now()
    const deadlineAt = startedAt + assignment.timeoutMs
    const readRecoveryMs = options.readRecoveryMs ?? CHAT_READ_RECOVERY_MS
    let snapshot = null
    let readError = null
    let failedReads = 0
    let failingSince = 0
    const timedOut = async () => Object.assign(
      automationError("execution_timeout", "Desktop Automation execution timed out"),
      { failureDetail: await automationTimeoutDetail(client, sessionId, snapshot, options.signal) },
    )
    while (true) {
      if (Date.now() > deadlineAt) throw await timedOut()
      // The wall-clock check above only runs between awaits. A machine that
      // suspends mid-request can leave this socket half-open with no error,
      // which would make the assignment timeout unreachable: bound each poll
      // by the remaining execution budget so the deadline always fires.
      const timeoutSignal = AbortSignal.timeout(Math.max(1, deadlineAt - Date.now()))
      try {
        snapshot = await client.getThreadSnapshot(sessionId, {
          signal: AbortSignal.any([options.signal, timeoutSignal]),
          limit: 200,
        })
      } catch (error) {
        if (!options.signal.aborted && (timeoutSignal.aborted || Date.now() >= deadlineAt)) {
          throw await timedOut()
        }
        if (options.signal.aborted || !isTransientRequestError(error)) throw error
        readError = error
        failedReads += 1
        if (failedReads === 1) failingSince = Date.now()
        if (failedReads >= CHAT_READ_MIN_ATTEMPTS && Date.now() - failingSince >= readRecoveryMs) throw error
        await sleep(500, options.signal)
        continue
      }
      failedReads = 0
      const output = assistantResult(snapshot)
      const snapshotError = assistantFailure(snapshot)
      if (snapshotError) {
        throw Object.assign(automationError(snapshotError.code, snapshotError.message), {
          failureCategory: snapshotError.failureCategory,
          failureDetail: snapshotError.failureDetail,
        })
      }
      const finished = readError ? endsWithAnswer(snapshot) : output.hasCompletedOutput
      if (snapshot?.status?.type === "idle" && finished) {
        return {
          sessionId,
          workspaceId,
          resultSummary: output.resultSummary,
          usage: output.usage,
          connectionBlocker: output.connectionBlocker,
        }
      }
      if (snapshot?.status?.type === "idle" && Date.now() - startedAt > (options.replyGraceMs ?? 10_000)) {
        if (readError) throw readError
        throw Object.assign(new Error("Desktop Automation finished without an assistant result"), { failureDetail: "no_reply" })
      }
      await sleep(500, options.signal)
    }
  } catch (error) {
    const contextualError = error instanceof Error ? error : new Error(serializedError(error))
    if (Reflect.get(contextualError, "sessionId") === undefined) {
      Object.defineProperty(contextualError, "sessionId", { value: sessionId })
    }
    if (Reflect.get(contextualError, "workspaceId") === undefined) {
      Object.defineProperty(contextualError, "workspaceId", { value: workspaceId })
    }
    throw contextualError
  } finally {
    options.signal.removeEventListener("abort", abort)
  }
}

function trimmedText(value, limit) {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, limit) : null
}

/** Runs `task` over `items` with at most `limit` in flight, preserving order. */
async function mapBounded(items, limit, task) {
  const results = new Array(items.length)
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const index = next++
      results[index] = await task(items[index])
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}

function modelsFromV1Providers(payload) {
  const providers = Array.isArray(payload?.all) ? payload.all : []
  const connected = Array.isArray(payload?.connected) ? new Set(payload.connected) : null
  const models = []
  for (const provider of providers) {
    const providerId = trimmedText(provider?.id, 160)
    if (!providerId || (connected && !connected.has(providerId))) continue
    const entries = provider?.models && typeof provider.models === "object" ? Object.entries(provider.models) : []
    for (const [key, model] of entries) {
      const modelId = trimmedText(model?.id, 160) ?? trimmedText(key, 160)
      if (!modelId) continue
      models.push({ providerId, modelId, name: trimmedText(model?.name, 200) ?? modelId })
    }
  }
  return models
}

function modelsFromV2Catalog(payload) {
  const items = Array.isArray(payload) ? payload : Array.isArray(payload?.data) ? payload.data : []
  return items.flatMap((model) => {
    const providerId = trimmedText(model?.providerID, 160)
    const modelId = trimmedText(model?.id, 160)
    if (!providerId || !modelId) return []
    return [{ providerId, modelId, name: trimmedText(model?.name, 200) ?? modelId }]
  })
}

function defaultModelFrom(payload) {
  const model = payload?.model
  const providerId = trimmedText(model?.providerID, 160)
  const modelId = trimmedText(model?.modelID, 160)
  if (!providerId || !modelId) return null
  const variant = trimmedText(model?.variant, 60)
  return { providerId, modelId, ...(variant ? { variant } : {}) }
}

/**
 * What this desktop has for remote-session callers: a friendly computer
 * label and, per workspace, its engine, default model and usable models.
 * Every source is optional: an endpoint this openwork-server lacks (404) or
 * that fails reads as "nothing known" rather than failing the report. Returns
 * null when the local runtime is not up yet.
 */
export async function collectDesktopInventory(options) {
  const local = await options.getLocalRuntime()
  if (!local?.baseUrl || !local?.token) return null
  const computer = await options.describeComputer()
  const localRequest = (requestPath) => requestJson(options.fetchImpl ?? fetch, local.baseUrl, local.token, requestPath, {
    signal: options.signal
      ? AbortSignal.any([options.signal, AbortSignal.timeout(INVENTORY_REQUEST_TIMEOUT_MS)])
      : AbortSignal.timeout(INVENTORY_REQUEST_TIMEOUT_MS),
  })
  const optional = (requestPath) => localRequest(requestPath).catch(() => null)
  const listed = await localRequest("/workspaces")
  const status = await optional("/experimental/engine-v2-preview/status")
  const engine = status?.enabled === true && status?.chatRouting === true ? "v2" : "v1"
  const items = (Array.isArray(listed?.items) ? listed.items : [])
    .filter((item) => typeof item?.id === "string" && item.id)
    .slice(0, INVENTORY_WORKSPACE_LIMIT)
  const workspaces = await mapBounded(items, INVENTORY_CONCURRENCY, async (item) => {
    const base = `/workspace/${encodeURIComponent(item.id)}`
    const [defaults, catalog] = await Promise.all([
      optional(`${base}/default-model`),
      optional(engine === "v2" ? `${base}/opencode2/api/model` : `${base}/opencode/provider`),
    ])
    const models = engine === "v2" ? modelsFromV2Catalog(catalog) : modelsFromV1Providers(catalog)
    return {
      workspaceId: String(item.id).slice(0, 240),
      name: trimmedText(item.displayName, 120) ?? trimmedText(item.name, 120) ?? "Workspace",
      active: item.id === listed?.activeId,
      engine,
      defaultModel: defaultModelFrom(defaults),
      models: models.slice(0, INVENTORY_MODEL_LIMIT),
    }
  })
  return {
    computer: {
      label: trimmedText(computer?.label, 120) ?? "Computer",
      platform: computer.platform,
      appVersion: trimmedText(computer?.appVersion, 80) ?? "unknown",
    },
    workspaces,
  }
}

function reportedSession(workspaceId, engine, row, running) {
  const info = isRecord(row?.info) ? row.info : row
  const sessionId = info?.id
  if (typeof sessionId !== "string" || !sessionId || sessionId.length > 240 || info.parentID) return null
  const time = isRecord(info.time) ? info.time : {}
  if (Number(time.archived) > 0) return null
  const updatedAt = [time.updated, time.created].find((value) => Number.isFinite(value) && value >= 0)
  return {
    workspaceId,
    sessionId,
    title: trimmedText(info.title, 240) ?? "",
    engine,
    updatedAt: Math.floor(updatedAt ?? 0),
    ...(running ? { working: running.has(sessionId) } : {}),
  }
}

async function listV1Sessions(localRequest, base) {
  const rows = await localRequest(`${base}/opencode/session?roots=true&limit=${SESSION_LIST_V1_LIMIT}`)
  if (!Array.isArray(rows)) throw new Error("Invalid session list")
  return rows
}

async function listV2Sessions(localRequest, base) {
  const rows = []
  const cursors = new Set()
  let cursor = null
  // The workspace mount can filter a whole page, so only the engine's cursor says the list ended.
  for (let page = 0; page < SESSION_LIST_V2_MAX_PAGES; page += 1) {
    const query = new URLSearchParams({ limit: String(SESSION_LIST_V2_PAGE_LIMIT), ...(cursor ? { cursor } : {}) })
    const payload = await localRequest(`${base}/opencode2/api/session?${query}`)
    if (!Array.isArray(payload?.data)) throw new Error("Invalid session list")
    rows.push(...payload.data)
    const next = payload.cursor?.next
    if (typeof next !== "string" || !next || cursors.has(next)) break
    cursors.add(next)
    cursor = next
  }
  return rows
}

/** Ids of the sessions running a turn right now, or null when the engine could not say. */
async function listRunningSessions(localRequest, base, engine) {
  try {
    if (engine === "v2") {
      const active = (await localRequest(`${base}/opencode2/api/session/active`))?.data
      if (!isRecord(active)) return null
      return new Set(Object.keys(active).filter((id) => active[id]?.type === "running"))
    }
    const statuses = await localRequest(`${base}/opencode/session/status`)
    if (!isRecord(statuses)) return null
    return new Set(Object.keys(statuses).filter((id) => ["busy", "retry"].includes(statuses[id]?.type)))
  } catch {
    return null
  }
}

/**
 * The sessions this computer has, for its owner's other devices: root
 * sessions that are not archived, most recently changed first. Both engines
 * are read through each workspace's own mount, which lists only that
 * workspace's sessions; an engine that is stopped or fails lists none. A
 * session both engines list (imported history keeps its ids) is reported once,
 * on the engine chats are routed to. Returns null when the local runtime is
 * not up yet.
 */
export async function collectRunnerSessions(options) {
  const local = await options.getLocalRuntime()
  if (!local?.baseUrl || !local?.token) return null
  const localRequest = (requestPath) => requestJson(options.fetchImpl ?? fetch, local.baseUrl, local.token, requestPath, {
    signal: options.signal
      ? AbortSignal.any([options.signal, AbortSignal.timeout(INVENTORY_REQUEST_TIMEOUT_MS)])
      : AbortSignal.timeout(INVENTORY_REQUEST_TIMEOUT_MS),
  })
  const listed = await localRequest("/workspaces")
  const status = await localRequest("/experimental/engine-v2-preview/status").catch(() => null)
  const engines = status?.enabled !== true ? ["v1"] : status.chatRouting === true ? ["v2", "v1"] : ["v1", "v2"]
  const items = (Array.isArray(listed?.items) ? listed.items : [])
    .filter((item) => typeof item?.id === "string" && item.id)
    .slice(0, INVENTORY_WORKSPACE_LIMIT)
  const workspaces = await mapBounded(items, INVENTORY_CONCURRENCY, async (item) => {
    const base = `/workspace/${encodeURIComponent(item.id)}`
    const workspaceId = String(item.id).slice(0, 240)
    const sessions = new Map()
    for (const engine of engines) {
      const [rows, running] = await Promise.all([
        (engine === "v2" ? listV2Sessions(localRequest, base) : listV1Sessions(localRequest, base)).catch(() => []),
        listRunningSessions(localRequest, base, engine),
      ])
      for (const row of rows) {
        const session = reportedSession(workspaceId, engine, row, running)
        if (session && !sessions.has(session.sessionId)) sessions.set(session.sessionId, session)
      }
    }
    return [...sessions.values()]
  })
  return workspaces.flat()
    .sort((left, right) => right.updatedAt - left.updatedAt)
    .slice(0, SESSION_REPORT_LIMIT)
}

/**
 * What Den says the organization allows; null when it sent no policy (an
 * older Den, or an organization that uses none of this). `optIn`: a computer
 * whose owner has not chosen takes nothing. `knowsOff`: this Den accepts `off`
 * in a session report; one from before `off` existed sends no `optIn` at all.
 */
function sessionAccessPolicyFrom(payload) {
  const policy = payload?.sessionAccess
  if (!isRecord(policy)) return null
  return {
    // A ceiling this app does not know is treated as the narrowest.
    ceiling: isSessionAccessMode(policy.ceiling) ? policy.ceiling : "off",
    optIn: policy.optIn === true,
    knowsOff: Object.hasOwn(policy, "optIn"),
  }
}

/**
 * Describes this computer for remote-session callers. macOS has a
 * user-visible computer name (System Settings > General > Sharing); other
 * platforms, and a Mac whose name cannot be read, use the host name.
 */
export function createComputerDescriber(options) {
  return async () => {
    const named = options.platform === "darwin" && options.readComputerName
      ? trimmedText(await options.readComputerName().catch(() => null), 120)
      : null
    let hostname = null
    try { hostname = trimmedText(options.hostname(), 120) } catch { /* unnamed host */ }
    return {
      label: named ?? hostname ?? "Computer",
      platform: options.platform,
      appVersion: options.appVersion,
    }
  }
}

function workspaceUnavailable(workspaceId) {
  const error = new Error(`Workspace ${workspaceId} is not available on this desktop`)
  Object.defineProperty(error, "code", { value: "workspace_unavailable" })
  return error
}

/**
 * The desktop app is connected and took the command, but its local OpenWork
 * server or engine is not answering. Den shows this code as final, so the
 * caller does not queue the same task again until OpenWork is running.
 */
const LOCAL_RUNTIME_UNREACHABLE = Object.freeze({
  code: "openwork_unreachable",
  message: "Can't reach OpenWork on your desktop. Make sure OpenWork is running.",
})

/** A runner without the durable journal never opens a session that was started on this computer. */
const ATTACH_UNSUPPORTED = Object.freeze({
  code: "attach_unsupported",
  message: "This computer can't open its own sessions for other devices. Update OpenWork on it and sign in again.",
})

/** An attach this computer could not note durably is not delivered: nothing would tell its later requests apart. */
const ATTACH_UNRECORDED = Object.freeze({
  code: "attach_unsupported",
  message: "This computer couldn't save that it opened this session. Try again.",
})

/** What every remote command and request is told while nothing may reach this computer. */
const REMOTE_ACCESS_OFF = Object.freeze({
  code: "remote_access_off",
  message: "This computer doesn't take tasks from other devices.",
})

/**
 * A request for an attach this computer no longer has in its journal. Den
 * detaches the session on this code, so the person can attach to it again.
 */
const ATTACH_FORGOTTEN = Object.freeze({
  code: "unknown_receipt",
  message: "Connect to this session again.",
})

/** Codes the local OpenWork server answers with when its engine is down or not started. */
const LOCAL_ENGINE_DOWN_CODES = new Set(["opencode_unreachable", "opencode_engine_unreachable", "engine_v2_preview_not_running"])

/** True only when the local runtime gave no answer, or said its engine is down; an engine's own error is not that. */
function isLocalRuntimeUnreachable(error) {
  if (error?.code === "runtime_unavailable" || error?.name === "TimeoutError") return true
  // The session client keeps the server's code, or its whole body when the body uses `error`.
  if (LOCAL_ENGINE_DOWN_CODES.has(error?.code) || LOCAL_ENGINE_DOWN_CODES.has(error?.body?.error)) return true
  if (typeof error?.status === "number") return false
  // No response at all: the session client's network failure, or a raw fetch that was refused, reset or timed out.
  if (error?.code === "request_failed") return true
  return /fetch failed|ECONNREFUSED|ECONNRESET|ETIMEDOUT|socket hang up|other side closed/i
    .test(`${serializedError(error)} ${serializedError(error?.cause ?? "")}`)
}

/** The failure Den stores when a remote command could not start a local session. */
export function classifyRemoteSessionCommandError(error) {
  if (error?.code === "workspace_unavailable") {
    return { code: "workspace_unavailable", message: serializedError(error).slice(0, REMOTE_SESSION_MESSAGE_LIMIT) }
  }
  const detail = serializedError(error)
  // Once a session exists the task started; only a failure to start it is about reachability.
  if (Reflect.get(Object(error), "sessionId") === undefined && isLocalRuntimeUnreachable(error)) {
    return {
      code: LOCAL_RUNTIME_UNREACHABLE.code,
      message: `${LOCAL_RUNTIME_UNREACHABLE.message}${detail ? ` (details: ${detail.slice(0, 300)})` : ""}`,
    }
  }
  return {
    code: "execution_failed",
    message: (detail || "Remote session creation failed").slice(0, REMOTE_SESSION_MESSAGE_LIMIT),
  }
}

/** Delivers a remote command as a normal visible local OpenWork session. */
export async function executeDesktopRemoteSession(assignment, options) {
  const local = await options.getLocalRuntime()
  if (!local?.baseUrl || !local?.token) {
    const error = new Error("The desktop runtime is unavailable")
    Object.defineProperty(error, "code", { value: "runtime_unavailable" })
    throw error
  }
  const localRequest = (requestPath, request = {}) => requestJson(
    options.fetchImpl ?? fetch,
    local.baseUrl,
    local.token,
    requestPath,
    { ...request, signal: options.signal },
  )
  const listed = await localRequest("/workspaces")
  let workspace
  try {
    // The caller's chosen workspace must exist here, exactly like an
    // Automation's pinned workspace; never fall back to the active one.
    workspace = resolveAssignmentWorkspace(listed, assignment.workspaceId ?? null)
  } catch (error) {
    if (assignment.workspaceId) throw workspaceUnavailable(assignment.workspaceId)
    throw error
  }
  const workspaceId = String(workspace.id)
  const client = createWorkspaceSessionClient(local, workspaceId, options.fetchImpl ?? fetch)
  let sessionId = null
  try {
    const created = await client.createThread({
      title: assignment.title,
      ...(assignment.prompt ? { prompt: assignment.prompt } : {}),
      ...(assignment.model ? { model: modelInputFromAssignment(assignment.model) } : {}),
      signal: options.signal,
    })
    sessionId = created.id
    const started = created.started
    const firstTurn = started
      ? await observeRemoteSessionFirstTurn(client, sessionId, workspaceId, options)
      : { outcome: "not_started" }
    return { sessionId, workspaceId, started, firstTurn, ...remoteSessionThreadIdentity(created) }
  } catch (error) {
    const contextualError = error instanceof Error ? error : new Error(serializedError(error))
    if (sessionId && Reflect.get(contextualError, "sessionId") === undefined) {
      Object.defineProperty(contextualError, "sessionId", { value: sessionId })
    }
    if (Reflect.get(contextualError, "workspaceId") === undefined) {
      Object.defineProperty(contextualError, "workspaceId", { value: workspaceId })
    }
    throw contextualError
  }
}

/**
 * The runner sends its bearer token to whatever base URL it is configured
 * with, and the configuration arrives over IPC from the renderer. A
 * compromised renderer must not be able to point the token at an arbitrary
 * endpoint: only https origins are accepted, with plain http reserved for
 * loopback development hosts.
 */
export function normalizeRunnerBaseUrl(value) {
  let parsed
  try { parsed = new URL(String(value)) } catch { return null }
  const loopback = ["localhost", "127.0.0.1", "::1", "[::1]"].includes(parsed.hostname)
    || parsed.hostname.endsWith(".localhost")
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && loopback)) return null
  if (parsed.username || parsed.password) return null
  return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, "")
}

/**
 * Runner credentials are opaque to the renderer but carry a server-signed
 * audience in their payload. The main process does not need the Den signing
 * key here: changing the audience also changes the token, so a renderer cannot
 * redirect an intact credential without failing this binding check.
 */
function runnerTokenBinding(token) {
  try {
    const [payload, signature, extra] = String(token).split(".")
    if (!payload || !signature || extra) return null
    const decoded = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"))
    const account = [decoded?.o, decoded?.m, decoded?.r].every((value) => typeof value === "string" && value.trim())
      ? { organizationId: decoded.o, memberId: decoded.m, runnerId: decoded.r }
      : null
    // Den signs the capabilities it accepted at registration into the token.
    const capabilities = Array.isArray(decoded?.c) ? decoded.c.filter((value) => typeof value === "string") : []
    if (decoded?.v === 1) return { version: 1, audience: null, account, capabilities }
    if (decoded?.v !== 2 || typeof decoded.a !== "string") return null
    const audience = normalizeRunnerBaseUrl(decoded.a)
    return audience ? { version: 2, audience, account, capabilities } : null
  } catch {
    return null
  }
}

export function runnerTokenAudience(token) {
  return runnerTokenBinding(token)?.audience ?? null
}

const RUNNER_OFF_VALUES = new Set(["off", "0", "false", "disabled"])

/**
 * `OPENWORK_AUTOMATION_RUNNER=off` keeps this desktop from claiming any
 * Automation run or remote-session command. Eval desktops set it by default:
 * Den hands a member's work to any of that member's runners, so a test
 * desktop signed in to a real account would otherwise take real work.
 */
export function automationRunnerDisabledReason(env) {
  const value = String(env?.OPENWORK_AUTOMATION_RUNNER ?? "").trim().toLowerCase()
  return RUNNER_OFF_VALUES.has(value) ? `OPENWORK_AUTOMATION_RUNNER=${value}` : null
}

export function createDesktopAutomationRunner(options) {
  const fetchImpl = options.fetchImpl ?? fetch
  const random = options.random ?? Math.random
  const waitBeforeReconnect = options.waitBeforeReconnect ?? sleep
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? 10_000
  const heartbeatTimeoutMs = options.heartbeatTimeoutMs ?? 8_000
  const heartbeatMissLimit = options.heartbeatMissLimit ?? 3
  const suspendedGapMs = options.suspendedGapMs ?? RUN_SUSPENDED_GAP_MS
  const workPollTimeoutMs = options.workPollTimeoutMs ?? 30_000
  const lifecycleRequestTimeoutMs = options.lifecycleRequestTimeoutMs ?? 30_000
  const requestPoll = { ...REMOTE_SESSION_REQUEST_POLL, ...options.remoteSessionRequestPoll }
  const remoteRequestTimeoutMs = options.remoteSessionRequestTimeoutMs ?? REMOTE_SESSION_REQUEST_TIMEOUT_MS
  const legacyBaseUrls = new Set((options.legacyBaseUrls ?? [])
    .map((value) => normalizeRunnerBaseUrl(value))
    .filter(Boolean))
  let generation = 0
  let current = null
  let pendingConfiguration = null
  let stopped = false
  const rejectedCredentials = new Set()
  // A native journal belongs to an account, not a short-lived token generation.
  // Retiring a credential aborts its poll, but never drops recovery receipts.
  const sessionRunners = new Map()

  const inventoryMinIntervalMs = options.inventoryMinIntervalMs ?? INVENTORY_MIN_INTERVAL_MS
  const sessionReportMinIntervalMs = options.sessionReportMinIntervalMs ?? SESSION_REPORT_MIN_INTERVAL_MS
  const now = options.now ?? Date.now

  // The owner's choices are kept beside the journals, one per organization;
  // the organization's policy lives only on the connected runner, so signing
  // out, reconfiguring or stopping always forgets it.
  const sessionAccessStore = typeof options.getJournalRoot === "function"
    ? createSessionAccessStore(() => options.getJournalRoot())
    : null
  // Attach commands this computer ever took. The journal forgets pruned
  // commands; this record keeps their requests away from the legacy executor,
  // which would act on any session Den names.
  const attachedCommands = typeof options.getJournalRoot === "function"
    ? createAttachedCommandStore(() => options.getJournalRoot())
    : null
  /** What the owner chose for this organization; null when they have not chosen or it is unknown. */
  const sessionAccessChoice = (accessKey) => (sessionAccessStore && accessKey ? sessionAccessStore.read(accessKey) : null)
  const connectedRunner = () => (current && isCurrent(current) ? current : null)
  /**
   * The access in force for an organization's choice under the policy of the
   * runner connected for it, if one is. Without that runner nothing wider
   * than tasks started remotely applies, and a choice of `off` still does.
   */
  const sessionAccessFor = (accessKey, state) => effectiveSessionAccess({
    choice: sessionAccessChoice(accessKey),
    policy: state?.sessionPolicy ?? null,
    capable: state?.accessCapable === true,
  })
  /** Never cached: every command, request and report reads the access in force at that moment. */
  const sessionAccess = () => {
    const state = connectedRunner()
    return sessionAccessFor(state?.accessKey ?? null, state)
  }
  /**
   * The journalled runner stops following sessions by itself while access is
   * off. The watchers of sessions delivered without the journal stop here.
   */
  const stopWatchesWhileOff = (state) => {
    if (sessionAccess() !== "off") return
    for (const controller of state.watchControllers.values()) controller.abort(new Error("Remote access is off"))
  }

  /**
   * Tells Den what this desktop has, so remote-session callers can choose a
   * computer, workspace and model. Sent once per credential (registration)
   * and then only when it changed, gathered at most once per interval. Den
   * versions without the endpoint answer 404 and are not asked again under
   * this credential. A failure never affects polling for work.
   */
  const reportInventory = (state) => {
    if (!options.describeComputer || state.inventoryUnsupported || state.inventoryInFlight || !isCurrent(state)) return
    if (state.inventoryCheckedAt !== null && now() - state.inventoryCheckedAt < inventoryMinIntervalMs) return
    state.inventoryCheckedAt = now()
    state.inventoryInFlight = (async () => {
      try {
        const inventory = await collectDesktopInventory({
          getLocalRuntime: options.getLocalRuntime,
          describeComputer: options.describeComputer,
          fetchImpl,
          signal: state.controller.signal,
        })
        if (!inventory || !isCurrent(state)) {
          // The local runtime is still starting: try again on the next poll.
          if (!inventory) state.inventoryCheckedAt = null
          return
        }
        const key = JSON.stringify(inventory)
        if (key === state.inventoryKey) return
        await runnerRequest(state, "/v1/automation-runner/inventory", {
          method: "PUT",
          body: inventory,
          signal: AbortSignal.timeout(lifecycleRequestTimeoutMs),
        })
        state.inventoryKey = key
      } catch (error) {
        if (error?.status === 404) state.inventoryUnsupported = true
        else options.log?.(`runner inventory report failed: ${serializedError(error)}`)
      } finally {
        state.inventoryInFlight = null
        options.onInventoryReported?.()
      }
    })()
  }

  /** What a report says besides the sessions: the access in force and whether the owner chose. */
  const sessionReportStance = (state) => `${sessionAccess()}:${sessionAccessChoice(state.accessKey) !== null}`

  /**
   * Tells Den the access in force, whether the owner chose it and, with all
   * sessions allowed, which sessions this computer has, so its owner's other
   * devices can open them. Only while Den sends a policy to a runner it
   * accepted for the owner's choice or for session access. With all sessions
   * allowed the list is sent when it changed, read at most about once a
   * minute; otherwise one empty report makes Den forget what it had. A change
   * in the access in force, or in whether the owner chose, is reported at
   * once. A Den from before `off` existed would reject it, so it is told
   * `created`; this computer refuses everything all the same. Older Den versions
   * without this endpoint answer 404 and are asked again ten minutes later.
   * A failure never affects polling for work.
   */
  const reportSessions = (state) => {
    if (!(state.accessCapable || state.choiceCapable) || state.sessionPolicy === null || !isCurrent(state)) return
    if (state.sessionReportInFlight) {
      state.sessionReportQueued = true
      return
    }
    if (now() < state.sessionReportBlockedUntil) return
    const access = sessionAccess()
    const chosen = sessionAccessChoice(state.accessKey) !== null
    const stance = sessionReportStance(state)
    if (stance === state.sessionReportStance && now() - state.sessionReportCheckedAt < sessionReportMinIntervalMs) return
    state.sessionReportStance = stance
    state.sessionReportCheckedAt = now()
    state.sessionReportInFlight = Promise.resolve().then(async () => {
      try {
        const sessions = access === "all"
          ? await collectRunnerSessions({ getLocalRuntime: options.getLocalRuntime, fetchImpl, signal: state.controller.signal })
          : []
        if (!isCurrent(state)) return
        if (!sessions) {
          // The local runtime is still starting: try again on the next poll.
          state.sessionReportStance = null
          return
        }
        // Access may have narrowed while the sessions were read: never send them then.
        if (sessionReportStance(state) !== stance || state.sessionPolicy === null) return
        const report = { access: access === "off" && !state.sessionPolicy.knowsOff ? "created" : access, chosen, sessions }
        const key = JSON.stringify(report)
        if (key === state.sessionReportKey) return
        let response
        try {
          response = await runnerRequest(state, "/v1/session-runners/sessions", {
            method: "PUT",
            body: report,
            signal: AbortSignal.timeout(lifecycleRequestTimeoutMs),
          })
        } catch (error) {
          if (error?.status !== 404) throw error
          // Compatibility with Den versions without session reporting: ask again much later.
          state.sessionReportBlockedUntil = now() + SESSION_REPORT_DISABLED_RETRY_MS
          return
        }
        state.sessionReportKey = key
        // The answer repeats the ceiling so it narrows at once. Only an answer
        // that names the opt-in changes it: one without it is not "no opt-in".
        const answered = sessionAccessPolicyFrom(response)
        if (answered) state.sessionPolicy = answered.knowsOff ? answered : { ...state.sessionPolicy, ceiling: answered.ceiling }
        stopWatchesWhileOff(state)
      } catch (error) {
        if (isCurrent(state)) options.log?.(`runner session report failed: ${serializedError(error)}`)
      } finally {
        state.sessionReportInFlight = null
        const changed = state.sessionReportStance !== null && sessionReportStance(state) !== state.sessionReportStance
        if (state.sessionReportQueued || changed) {
          state.sessionReportQueued = false
          reportSessions(state)
        }
      }
    })
  }

  const credentialKey = (configuration) => `${configuration.baseUrl}\n${configuration.token}`
  const isCurrent = (state) => !stopped
    && current === state
    && current.generation === state.generation
    && !state.retired
  const retire = (state, reason) => {
    if (state.retired) return
    state.retired = true
    state.controller.abort(reason)
    state.active?.controller.abort(reason)
    if (current === state) current = null
  }

  const rejectCredential = (state, status, responseError) => {
    if (state.credentialRejected) return
    state.credentialRejected = true
    const reason = credentialRejectionReason(status, responseError)
    const key = credentialKey(state.configuration)
    rejectedCredentials.add(key)
    const affectedCurrent = current === state || (current && credentialKey(current.configuration) === key)
      ? current
      : null
    retire(state, new Error(`Automation runner credential rejected with HTTP ${status}`))
    if (affectedCurrent && affectedCurrent !== state) {
      affectedCurrent.credentialRejected = true
      retire(affectedCurrent, new Error(`Automation runner credential rejected with HTTP ${status}`))
    }
    if (pendingConfiguration && credentialKey(pendingConfiguration) === key) pendingConfiguration = null
    options.log?.(reason === COMPUTER_DISCONNECTED_ERROR
      ? "this computer was disconnected from its organization; it takes no work until someone signs in again"
      : `runner credential rejected with HTTP ${status}`)
    if (affectedCurrent) options.onCredentialRejected?.({ reason })
    if (affectedCurrent && pendingConfiguration) {
      const next = pendingConfiguration
      pendingConfiguration = null
      activateConfiguration(next)
    }
  }

  const runnerRequest = async (state, requestPath, request = {}) => {
    if (!isCurrent(state)) {
      throw state.controller.signal.reason ?? new Error("Automation runner generation retired")
    }
    try {
      const payload = await requestJson(
        fetchImpl,
        state.configuration.baseUrl,
        state.configuration.token,
        requestPath,
        {
          ...request,
          signal: request.signal
            ? AbortSignal.any([state.controller.signal, request.signal])
            : state.controller.signal,
        },
      )
      // Decoding claims is not signature verification. Require a successful
      // authenticated Den call before replaying any journalled native effects.
      state.credentialValidated = true
      if (isCurrent(state)) {
        const policy = desktopEngineForcePolicy(payload)
        if (policy) applyEnginePolicyInBackground(policy)
      }
      return payload
    } catch (error) {
      if ([401, 403].includes(error?.status)) rejectCredential(state, error.status, error.responseError)
      throw error
    }
  }

  // The engine policy rides on work responses but must never fail them: while
  // the local server starts (or if it rejects the write) the runner still has
  // to find Automations. Every poll re-sends it, because a restarted local
  // server forgets the last instruction; one write runs at a time, and each
  // distinct failure is logged once.
  let enginePolicyInFlight = false
  let lastEnginePolicyError = null
  const applyEnginePolicyInBackground = (policy) => {
    if (enginePolicyInFlight || typeof options.onEnginePolicy !== "function") return
    enginePolicyInFlight = true
    Promise.resolve()
      .then(() => options.onEnginePolicy(policy))
      .then(() => { lastEnginePolicyError = null }, (error) => {
        const message = error instanceof Error ? error.message : String(error)
        if (message !== lastEnginePolicyError) console.warn(`[automation-runner] engine policy not applied yet: ${message}`)
        lastEnginePolicyError = message
      })
      .finally(() => { enginePolicyInFlight = false })
  }

  const getSessionRunner = (state) => {
    if (!state.recoveryKey) throw new Error("Session recovery was not negotiated")
    let entry = sessionRunners.get(state.recoveryKey)
    if (entry) return entry.runner
    entry = {
      runner: null,
      reconcilePromise: null,
      watching: true,
      tailPush: new Map(),
      reportBackoff: new Map(),
      nextReportRetryAt: Infinity,
    }
    const recoveryKey = state.recoveryKey
    const accessKey = state.accessKey
    const baseUrl = state.configuration.baseUrl
    const account = state.account
    const tailDigest = (tail) => createHash("sha256").update(JSON.stringify(tail?.messages ?? [])).digest("hex")
    // Loaded only after Den negotiated the feature-gated recovery capability;
    // released and feature-off credentials keep the legacy path untouched.
    entry.runner = (async () => {
      const [{ createSessionRunner }, { createDesktopSessionAdapter }, journal] = await Promise.all([
        import("@openwork/remote-sessions"),
        import("./session-runner-adapter.mjs"),
        import("./session-runner-journal.mjs"),
      ])
      const store = createDesktopSessionJournalStore(journal, baseUrl, account)
      const deliver = (path, body, signal, redirect = undefined) => {
        // Never capture a bearer in an outbox or this closure. Rotation within
        // the signed account uses the current credential; switching accounts
        // must not acknowledge the old account's work with the new token.
        const live = current
        if (!live || !isCurrent(live) || live.recoveryKey !== recoveryKey) {
          throw new Error("The session runner account is not connected")
        }
        return runnerRequest(live, path, {
          method: "POST",
          body,
          redirect,
          signal: AbortSignal.any([signal, AbortSignal.timeout(lifecycleRequestTimeoutMs)]),
        }).then(() => undefined)
      }
      const adapter = createDesktopSessionAdapter({
        getLocalRuntime: options.getLocalRuntime, fetchImpl, now,
        computerRequests: options.computerRequests,
        creationOwner: journal.desktopSessionRunnerPartition(baseUrl, account),
      })
      const readTail = (receipt, signal) => adapter.readTail(receipt, { limit: 20 }, signal)
      const postProgress = async (id, progress, tail, signal) => {
        const body = tail ? { ...progress, tail: { ...tail, messageCount: Math.max(tail.messageCount, progress.messageCount ?? 0) } } : progress
        await deliver(`/v1/remote-session-commands/${encodeURIComponent(id)}/session`, body, signal, "error")
        entry.reportBackoff.delete(id)
        if (tail) entry.tailPush.set(id, { digest: tailDigest(tail), at: now() })
      }
      return createSessionRunner({
        canReportProgress: (id) => {
          const backoff = entry.reportBackoff.get(id)
          if (!backoff) return true
          if (backoff.retryAt > now()) return false
          backoff.retryAt = 0
          return true
        },
        onProgressReportError: (id) => {
          const attempts = Math.min(5, (entry.reportBackoff.get(id)?.attempts ?? 0) + 1)
          const delay = Math.min(60_000, Math.round(5_000 * 2 ** (attempts - 1) * (0.8 + 0.4 * random())))
          entry.reportBackoff.set(id, { attempts, retryAt: now() + delay })
        },
        // Read on every use. A runner outlives its credential, so it allows
        // nothing more than sessions started remotely unless its own account
        // is connected, and nothing at all once its organization's choice is off.
        sessionAccess: () => {
          const state = connectedRunner()
          return sessionAccessFor(accessKey, state?.recoveryKey === recoveryKey ? state : null)
        },
        adapter,
        store,
        transport: {
          complete: (id, body, signal) => deliver(`/v1/remote-session-commands/${encodeURIComponent(id)}/complete`, body, signal),
          report: async (id, body, signal, receipt) => {
            const tail = await readTail(receipt, signal).catch(() => null)
            await postProgress(id, body, tail, signal)
          },
          refreshReport: async (id, body, signal, receipt) => {
            const previous = entry.tailPush.get(id)
            const currentNow = now()
            if (previous && currentNow - previous.at < REMOTE_SESSION_WATCH.fastPollMs) return false
            const tail = await readTail(receipt, signal)
            const digest = tailDigest(tail)
            if (previous?.digest === digest) {
              entry.tailPush.set(id, { digest, at: currentNow })
              return false
            }
            await postProgress(id, body, tail, signal)
            return true
          },
          completeRequest: (id, body, signal) => deliver(`/v1/remote-session-requests/${encodeURIComponent(id)}/complete`, body, signal),
        },
        now,
      })
    })().catch((error) => {
      // Failed module/store initialization has no native effects. Retry the
      // initialization next poll, without ever erasing an unreadable journal.
      if (sessionRunners.get(recoveryKey) === entry) sessionRunners.delete(recoveryKey)
      throw error
    })
    sessionRunners.set(recoveryKey, entry)
    return entry.runner
  }

  const createDesktopSessionJournalStore = (journal, baseUrl, account) => {
    const root = options.getJournalRoot()
    const partition = journal.desktopSessionRunnerPartition(baseUrl, account)
    return journal.createDesktopSessionJournal(root, partition)
  }

  const reconcileSessions = async (state) => {
    // Nothing remote runs before Den's first work response under this
    // credential: until then its policy, and with it the opt-in, is unknown.
    if (!state.recoveryKey || !state.credentialValidated || !state.sessionPolicyRead || !isCurrent(state)) return
    const runner = await getSessionRunner(state)
    const entry = sessionRunners.get(state.recoveryKey)
    if (!entry || !isCurrent(state)) return
    if (entry.reconcilePromise) return entry.reconcilePromise
    const promise = (async () => {
      let reconciled = false
      try {
        await runner.reconcile(state.controller.signal)
        reconciled = true
      } finally {
        try {
          let journal = await runner.inspect()
          if (journal.commands.length > 192 || journal.requests.length > 192) journal = await runner.prune()
          const access = sessionAccess()
          const sending = new Set(journal.requests.filter(r => r.request.action === "send" && r.completion === null).map(r => r.request.commandId))
          const eligible = journal.commands.filter((command) => command.phase === "delivered"
            && command.completionAcknowledged && command.reportRetirement === null && !sending.has(command.command.commandId)
            && (command.command.kind === "remote_session_attach" ? access === "all" : access !== "off"))
          const liveIds = new Set(journal.commands.filter(command => command.reportRetirement === null).map(command => command.command.commandId))
          for (const id of entry.reportBackoff.keys()) if (!liveIds.has(id)) entry.reportBackoff.delete(id)
          for (const id of entry.tailPush.keys()) if (!liveIds.has(id)) entry.tailPush.delete(id)
          entry.nextReportRetryAt = Infinity
          entry.watching = false
          for (const command of eligible) {
            const retryAt = entry.reportBackoff.get(command.command.commandId)?.retryAt ?? 0
            if (retryAt > 0) {
              entry.nextReportRetryAt = Math.min(entry.nextReportRetryAt, retryAt)
            } else if (command.progress || !["idle", "error"].includes(command.reportedProgress?.status)) {
              entry.watching = true
            }
          }
        } catch (error) {
          if (reconciled) throw error
        }
      }
    })().finally(() => {
      if (entry.reconcilePromise === promise) entry.reconcilePromise = null
    })
    entry.reconcilePromise = promise
    return promise
  }

  const heartbeat = async (state, active) => {
    if (state.active !== active || !isCurrent(state)) return
    const response = await runnerRequest(
      state,
      `/v1/automation-runs/${encodeURIComponent(active.assignment.runId)}/heartbeat`,
      {
        method: "POST",
        body: { attempt: active.assignment.attempt },
        // Bounded below the interval so a hung probe settles before the next
        // one is due instead of pinning the lease refresh on a dead socket.
        signal: AbortSignal.timeout(heartbeatTimeoutMs),
      },
    )
    if (state.active === active && (response.cancelRequested || response.leaseValid !== true)) {
      active.controller.abort(response.cancelRequested
        ? automationError("cancelled", "Automation run cancelled")
        : automationError("runner_lease_lost", "Automation run lease lost"))
    }
  }

  let activateConfiguration

  const runAssignment = async (state, assignment) => {
    const controller = new AbortController()
    const active = { assignment, controller }
    state.active = active
    const reportLifecycle = (event) => {
      try { options.onRunLifecycle?.(event) } catch {}
    }
    reportLifecycle({ phase: "started" })
    // Only retry idempotent reports. Reconcile waits for this run, so a
    // stalled request must release the runner even if the network stays down.
    const deliver = async (label, send, signal) => {
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        try {
          await send()
          return null
        } catch (error) {
          const retry = attempt === 1 && isCurrent(state) && !signal?.aborted && isTransientRequestError(error)
          options.log?.(`runner ${label} delivery failed${retry ? ", retrying" : ""}: ${deliveryFailureKind(error)}`)
          if (!retry) throw error
        }
      }
    }
    let sequence = 0
    let eventFailure
    const event = async (type, payload) => {
      // Den deduplicates by run, attempt and sequence, and rejects gaps.
      // If an acknowledgement stays lost, only the independent completion
      // can be sent safely. It still carries the result, session and usage.
      if (eventFailure) return
      const body = { attempt: assignment.attempt, sequence: ++sequence, type, payload, createdAt: Date.now() }
      const signal = type === "terminal" ? undefined : AbortSignal.any([controller.signal, AbortSignal.timeout(lifecycleRequestTimeoutMs)])
      try {
        await deliver(`${type} event`, () => runnerRequest(state, `/v1/automation-runs/${encodeURIComponent(assignment.runId)}/events`, {
          method: "POST", body, signal: signal ?? AbortSignal.timeout(lifecycleRequestTimeoutMs),
        }), signal)
      } catch (error) {
        eventFailure = deliveryFailureKind(error)
        // Do not start model work without an acknowledged assignment.
        if (type === "user") {
          if (eventFailure === "lease_lost") throw automationError("runner_lease_lost", "Automation run lease lost")
          throw error
        }
      }
      if (type !== "terminal") controller.signal.throwIfAborted()
    }
    // Self-scheduling instead of setInterval: the next probe is armed only
    // after the current one settles, so a slow heartbeat can never overlap
    // the next tick. One transient failure must not kill a healthy run, so
    // the run aborts only after consecutive misses outlast the lease.
    let heartbeatTimer = null
    let heartbeatStopped = false
    let heartbeatMisses = 0
    let lastTickAt = Date.now()
    let suspended = false
    const noteTick = () => {
      const tickAt = Date.now()
      if (tickAt - lastTickAt > heartbeatIntervalMs + heartbeatTimeoutMs + suspendedGapMs) suspended = true
      lastTickAt = tickAt
    }
    const heartbeatTick = async () => {
      noteTick()
      try {
        await heartbeat(state, active)
        heartbeatMisses = 0
      } catch (error) {
        heartbeatMisses += 1
        if (heartbeatMisses >= heartbeatMissLimit) {
          controller.abort(automationError("runner_lease_lost", `Automation run heartbeat failed ${heartbeatMisses} times: ${serializedError(error)}`))
          return
        }
        options.log?.(`runner heartbeat missed (${heartbeatMisses}/${heartbeatMissLimit}): ${serializedError(error)}`)
      }
      if (!heartbeatStopped && state.active === active && !controller.signal.aborted) scheduleHeartbeat()
    }
    const scheduleHeartbeat = () => {
      heartbeatTimer = setTimeout(() => void heartbeatTick(), heartbeatIntervalMs)
    }
    scheduleHeartbeat()
    let result
    let stage = "accept"
    let failureCategory
    let failureDetail
    try {
      await event("user", { text: assignment.instructions, executionTarget: "desktop" })
      stage = "runtime"
      const output = await executeDesktopAutomation(assignment, {
        getLocalRuntime: options.getLocalRuntime,
        fetchImpl,
        signal: controller.signal,
        onStage: (next) => { stage = next },
      })
      stage = "report"
      if (output.resultSummary) await event("assistant", {
        text: output.resultSummary,
        sessionId: output.sessionId,
        workspaceId: output.workspaceId,
      })
      await event("usage", output.usage)
      const { connectionBlocker, ...completed } = output
      if (connectionBlocker) {
        // The agent finished, but a connection it needed must be connected or
        // reconnected first: the run did not do its work, so it fails and names the connection.
        const message = connectionBlockerMessage(connectionBlocker)
        await event("warning", { code: "connection_action_required", ...connectionBlocker })
        result = { status: "failed", ...completed, error: { code: "connection_action_required", message, retryable: false } }
        failureCategory = "auth"
        failureDetail = "connection_action_required"
      } else {
        result = { status: "succeeded", ...completed, error: null }
      }
    } catch (error) {
      const failure = controller.signal.reason ?? error
      failureCategory = failure?.failureCategory ?? automationFailureCategory(failure, stage === "accept" || stage === "report" ? "runner" : "engine")
      failureDetail = automationFailureDetail(failure, stage)
      const cancelled = failureCategory === "cancelled"
      const classified = classifyAutomationExecutionError(error)
      result = {
        status: cancelled ? "cancelled" : "failed",
        sessionId: typeof error?.sessionId === "string" ? error.sessionId : null,
        workspaceId: typeof error?.workspaceId === "string" ? error.workspaceId : null,
        resultSummary: null,
        usage: EMPTY_USAGE,
        error: {
          code: cancelled ? "cancelled" : classified.code,
          message: cancelled
            ? (error instanceof Error ? error.message : "Automation run cancelled")
            : classified.message,
          retryable: false,
        },
      }
    } finally {
      heartbeatStopped = true
      clearTimeout(heartbeatTimer)
      noteTick()
    }
    try {
      await event("terminal", {
        status: result.status,
        executionTarget: "desktop",
        sessionId: result.sessionId,
      })
      const deliveryFailure = await deliver("completion", () => runnerRequest(state, `/v1/automation-runs/${encodeURIComponent(assignment.runId)}/complete`, {
        method: "POST",
        body: { ...result, attempt: assignment.attempt },
        signal: AbortSignal.timeout(lifecycleRequestTimeoutMs),
      })).catch(deliveryFailureKind)
      reportLifecycle({
        phase: "finished",
        outcome: result.status,
        failureCategory,
        ...(result.status === "failed" ? { failureStage: stage, failureDetail } : {}),
        suspended,
        ...(eventFailure ? { eventFailure } : {}),
        delivered: deliveryFailure === null,
        ...(deliveryFailure === null ? {} : { deliveryFailure }),
      })
    } finally {
      if (state.active === active) state.active = null
      if (isCurrent(state) && pendingConfiguration) {
        const next = pendingConfiguration
        pendingConfiguration = null
        activateConfiguration(next)
      }
    }
  }

  const runRemoteSessionCommand = async (state, assignment, initialRefusal = null) => {
    // The journalled runner refuses by itself while access is off. Nothing
    // else here may start or open a session then, whatever else was wrong.
    const refusal = sessionAccess() === "off" && (initialRefusal || !state.recoveryKey) ? REMOTE_ACCESS_OFF : initialRefusal
    const controller = new AbortController()
    const active = { assignment, controller }
    state.active = active
    if (state.recoveryKey && !refusal) {
      try {
        const runner = await getSessionRunner(state)
        await runner.accept(assignment, AbortSignal.any([state.controller.signal, controller.signal]))
        state.lastRemoteActivityAt = now()
        const entry = sessionRunners.get(state.recoveryKey)
        if (entry) entry.watching = true
      } finally {
        if (state.active === active) state.active = null
        if (isCurrent(state) && pendingConfiguration) {
          const next = pendingConfiguration
          pendingConfiguration = null
          activateConfiguration(next)
        }
      }
      return
    }
    let result
    let delivered = null
    if (refusal) {
      result = { status: "failed", error: refusal }
    } else {
      try {
        const output = await executeDesktopRemoteSession(assignment, {
          getLocalRuntime: options.getLocalRuntime,
          fetchImpl,
          signal: controller.signal,
          firstTurnWindowMs: options.remoteSessionFirstTurnWindowMs,
          idleGraceMs: options.remoteSessionIdleGraceMs,
          pollIntervalMs: options.remoteSessionPollIntervalMs,
        })
        // Released Den rejects session ids on a failed completion, so the
        // failure message carries them for a person to find the local session.
        result = output.firstTurn.outcome === "failed"
          ? { status: "failed", error: { code: output.firstTurn.code, message: output.firstTurn.message } }
          : {
            status: "delivered",
            sessionId: output.sessionId,
            workspaceId: output.workspaceId,
            resultSummary: "Remote session created",
          }
        // A session without a first turn has nothing to follow.
        if (result.status === "delivered" && output.started) delivered = output
      } catch (error) {
        result = { status: "failed", error: classifyRemoteSessionCommandError(error) }
      }
    }
    try {
      await runnerRequest(state, `/v1/remote-session-commands/${encodeURIComponent(assignment.commandId)}/complete`, {
        method: "POST",
        body: result,
        signal: AbortSignal.timeout(lifecycleRequestTimeoutMs),
      })
      if (result.status === "delivered") state.lastRemoteActivityAt = Date.now()
      if (delivered) {
        startRemoteSessionWatch(state, assignment.commandId, {
          sessionId: delivered.sessionId,
          workspaceId: delivered.workspaceId,
          engine: delivered.engine,
          model: delivered.model ?? modelInputFromAssignment(assignment.model),
        })
      }
    } finally {
      if (state.active === active) state.active = null
      if (isCurrent(state) && pendingConfiguration) {
        const next = pendingConfiguration
        pendingConfiguration = null
        activateConfiguration(next)
      }
    }
  }

  /**
   * Follows a delivered session in the background. It holds no runner slot,
   * so the work loop keeps claiming; retiring the generation (configuration
   * change, credential rejection, or stop) aborts it. Watchers live only in
   * memory: a desktop restart stops reporting. A follow-up restarts the
   * command's watcher for the new turn.
   */
  const startRemoteSessionWatch = (state, commandId, session, turn = null) => {
    const commandPath = `/v1/remote-session-commands/${encodeURIComponent(commandId)}/session`
    state.watchControllers.get(commandId)?.abort(new Error("Remote session watch restarted"))
    const controller = new AbortController()
    state.watchControllers.set(commandId, controller)
    const watch = watchRemoteSession({
      sessionId: session.sessionId,
      workspaceId: session.workspaceId,
      ...(session.engine ? { engine: session.engine } : {}),
      ...(session.model ? { model: session.model } : {}),
      ...(turn ? { turn } : {}),
      getLocalRuntime: options.getLocalRuntime,
      fetchImpl,
      signal: AbortSignal.any([state.controller.signal, controller.signal]),
      timing: options.remoteSessionWatch,
      log: options.log,
      report: async (body) => {
        // Nothing about a session leaves this computer while access is off.
        if (sessionAccess() === "off") return false
        try {
          await runnerRequest(state, commandPath, {
            method: "POST",
            body,
            signal: AbortSignal.timeout(lifecycleRequestTimeoutMs),
          })
          return true
        } catch (error) {
          // An older Den without this route, or a command that is no longer
          // delivered: stop reporting rather than retrying forever.
          if (error?.status === 404 || error?.status === 409) return false
          throw error
        }
      },
    })
    state.watchers.add(watch)
    watch
      .then((outcome) => options.log?.(`remote session ${commandId} watch ended: ${outcome}`))
      .catch((error) => options.log?.(`remote session ${commandId} watch failed: ${serializedError(error)}`))
      .finally(() => {
        state.watchers.delete(watch)
        if (state.watchControllers.get(commandId) === controller) state.watchControllers.delete(commandId)
        // Remote use keeps request polling fast for a while after the watch ends.
        state.lastRemoteActivityAt = Math.max(state.lastRemoteActivityAt, Date.now())
      })
  }

  /** Claims, runs, and answers one Den request without taking the runner slot. */
  const runRemoteSessionRequest = async (state, requestId) => {
    const requestPath = `/v1/remote-session-requests/${encodeURIComponent(requestId)}`
    let claimed
    try {
      claimed = await runnerRequest(state, `${requestPath}/claim`, {
        method: "POST",
        body: {},
        signal: AbortSignal.timeout(lifecycleRequestTimeoutMs),
      })
    } catch (error) {
      if (error?.status === 409) return
      throw error
    }
    const assignment = claimed?.assignment
    if (!assignment?.requestId) return
    state.lastRemoteActivityAt = Date.now()
    if (state.recoveryKey) {
      const runner = await getSessionRunner(state)
      const journal = await runner.inspect()
      if (journal.commands.some((command) => command.command.commandId === assignment.commandId)) {
        const completion = await runner.execute(assignment, state.controller.signal)
        const entry = sessionRunners.get(state.recoveryKey)
        if (entry && completion.status === "done" && assignment.action === "send"
          && (entry.reportBackoff.get(assignment.commandId)?.retryAt ?? 0) <= now()) entry.watching = true
        return
      }
      // Sessions delivered by a released desktop predate the durable journal.
      // Keep their existing controls usable, without pretending they can be
      // recovered by (or recreating them in) the new core.
    }
    const remainingMs = Number(assignment.expiresAt) - Date.now()
    let body
    let followUp = null
    if (sessionAccess() === "off") {
      // The executor below would act on any session Den names: it is not reached.
      body = { status: "failed", error: REMOTE_ACCESS_OFF }
    } else if (attachedCommands?.has(assignment.commandId)) {
      // The journal no longer has this attach, so the core cannot check the
      // owner's choice for it. Never fall back to the executor below.
      body = { status: "failed", error: ATTACH_FORGOTTEN }
    } else if (!(remainingMs > 0)) {
      // Never act on a stale request, least of all a follow-up nobody awaits.
      body = { status: "failed", error: { code: "request_expired", message: "The request expired before the desktop ran it." } }
    } else {
      const timeout = AbortSignal.timeout(Math.min(remoteRequestTimeoutMs, remainingMs))
      try {
        const outcome = await executeRemoteSessionRequest(assignment, {
          getLocalRuntime: options.getLocalRuntime,
          fetchImpl,
          signal: AbortSignal.any([state.controller.signal, timeout]),
        })
        body = { status: "done", outcome: { action: outcome.action, result: outcome.result } }
        if (outcome.action === "send" && !outcome.result.alreadyPresent) followUp = outcome
      } catch (error) {
        if (!isCurrent(state)) return
        body = { status: "failed", error: classifyRemoteSessionRequestError(error, timeout.aborted) }
      }
    }
    const complete = (payload) => runnerRequest(state, `${requestPath}/complete`, {
      method: "POST",
      body: payload,
      signal: AbortSignal.timeout(lifecycleRequestTimeoutMs),
    })
    try {
      await complete(body)
    } catch (error) {
      if (error?.status !== 400 || body.status !== "done") throw error
      // Den rejected the result itself (for example its size): report why.
      await complete({ status: "failed", error: { code: "result_rejected", message: "Den rejected the desktop's result." } })
    }
    // Den marks the command running again on completion; only then may the
    // watcher report, so it cannot be overwritten.
    if (followUp) {
      startRemoteSessionWatch(state, assignment.commandId, {
        sessionId: assignment.sessionId,
        workspaceId: assignment.workspaceId,
        engine: assignment.engine ?? undefined,
        model: followUp.model,
      }, followUp.turn)
    }
  }

  const drainRemoteSessionRequests = (state) => {
    if (!state.controlCapable || !state.sessionPolicyRead || !isCurrent(state)) return Promise.resolve()
    if (state.requestDrain) return state.requestDrain
    const promise = (async () => {
      const attempted = new Set()
      while (isCurrent(state)) {
        const response = await runnerRequest(state, "/v1/remote-session-requests/pending", {
          signal: AbortSignal.timeout(workPollTimeoutMs),
        })
        const ids = (Array.isArray(response?.items) ? response.items : [])
          .filter((item) => item?.kind === "remote_session_request" && typeof item.requestId === "string")
          .map((item) => item.requestId)
          .filter((id) => !attempted.has(id))
        if (!ids.length) return
        for (const id of ids) {
          if (!isCurrent(state)) return
          attempted.add(id)
          try {
            await runRemoteSessionRequest(state, id)
          } catch (error) {
            if (!isCurrent(state)) return
            if ([401, 403].includes(error?.status)) return
            options.log?.(`remote session request ${id} failed: ${serializedError(error)}`)
          }
        }
      }
    })().finally(() => {
      if (state.requestDrain === promise) state.requestDrain = null
    })
    state.requestDrain = promise
    return promise
  }

  /**
   * Requests are polled every few seconds only while the desktop is in
   * active remote use: a session is being watched, or one was delivered or
   * asked about recently. Otherwise the regular work poll picks them up.
   */
  const remoteSessionRequestLoop = async (state) => {
    while (isCurrent(state)) {
      const entry = state.recoveryKey ? sessionRunners.get(state.recoveryKey) : null
      const active = state.watchers.size > 0
        || (state.recoveryKey && ((entry?.watching ?? true) || (entry?.nextReportRetryAt ?? Infinity) <= now()))
        || Date.now() - state.lastRemoteActivityAt < requestPoll.activeWindowMs
      if (active) {
        await reconcileSessions(state).catch((error) => {
          if (isCurrent(state)) options.log?.(`remote session recovery failed: ${serializedError(error)}`)
        })
        try {
          await drainRemoteSessionRequests(state)
        } catch (error) {
          if (!isCurrent(state)) return
          options.log?.(`remote session request poll failed: ${serializedError(error)}`)
        }
      }
      try {
        await sleep(requestPoll.pollMs, state.controller.signal)
      } catch {
        return
      }
    }
  }

  const reconcile = (state) => {
    if (!isCurrent(state)) return Promise.resolve()
    if (state.reconcilePromise) return state.reconcilePromise
    const promise = (async () => {
      while (isCurrent(state)) {
        // Remote progress has its own durable outbox. An offline native
        // session or a retired Den command must not park scheduled Automations.
        reconcileSessions(state).catch((error) => {
          if (isCurrent(state)) options.log?.(`remote session recovery failed: ${serializedError(error)}`)
        })
        // A machine that suspends mid-request can leave this socket half-open
        // with no error, which would park the loop until the process restarts.
        // Bounding the idle poll turns that into an ordinary retry.
        const response = await runnerRequest(state, "/v1/automation-runner/work", {
          signal: AbortSignal.timeout(workPollTimeoutMs),
        })
        if (!isCurrent(state)) break
        // Den repeats the organization's policy on every poll; without it only remotely started sessions are reachable.
        state.sessionPolicy = sessionAccessPolicyFrom(response)
        state.sessionPolicyRead = true
        stopWatchesWhileOff(state)
        reportSessions(state)
        // The first authenticated work response unlocks cold-boot recovery.
        reconcileSessions(state).catch((error) => {
          if (isCurrent(state)) options.log?.(`remote session recovery failed: ${serializedError(error)}`)
        })
        const items = Array.isArray(response?.items) ? response.items : []
        // Session requests run beside the slot; the loop continues with the
        // first item that needs it.
        if (items.some((entry) => entry?.kind === "remote_session_request")) {
          drainRemoteSessionRequests(state).catch((error) => {
            options.log?.(`remote session request drain failed: ${serializedError(error)}`)
          })
        }
        // A run pinned to a workspace this desktop lacks is left for the
        // owner's desktop that has it; request items are never selected here.
        const item = await selectRunnableWorkItem(items, () => listLocalWorkspaceIds({
          getLocalRuntime: options.getLocalRuntime,
          fetchImpl,
          signal: AbortSignal.any([state.controller.signal, AbortSignal.timeout(workPollTimeoutMs)]),
        }))
        if (!isCurrent(state) || !item) break
        if (item.kind === "remote_session_create" || item.kind === "remote_session_attach") {
          state.claimInFlight = true
          let claimed
          try {
            claimed = await runnerRequest(
              state,
              `/v1/remote-session-commands/${encodeURIComponent(item.commandId)}/claim`,
              { method: "POST", body: {}, signal: AbortSignal.timeout(lifecycleRequestTimeoutMs) },
            )
          } catch (error) {
            if (error?.status === 409) continue
            throw error
          } finally {
            state.claimInFlight = false
          }
          if (!claimed?.assignment) break
          let refusal = null
          if (item.kind === "remote_session_attach" || claimed.assignment.kind === "remote_session_attach") {
            // Only the journalled runner checks the owner's choice, so nothing else may open an existing session.
            if (!state.recoveryKey) refusal = ATTACH_UNSUPPORTED
            try {
              // Noted before anything else happens to it, so its requests are known for what they are from now on.
              if (!attachedCommands) throw new Error("No place to keep the record")
              await attachedCommands.record([...new Set([item.commandId, claimed.assignment.commandId])])
            } catch (error) {
              options.log?.(`attach ${item.commandId} not recorded: ${serializedError(error)}`)
              refusal ??= ATTACH_UNRECORDED
            }
          }
          await runRemoteSessionCommand(state, claimed.assignment, refusal)
          continue
        }
        state.claimInFlight = true
        let claimed
        try {
          claimed = await runnerRequest(state, `/v1/automation-runs/${encodeURIComponent(item.runId)}/claim`, {
            method: "POST",
            body: {},
            signal: AbortSignal.timeout(lifecycleRequestTimeoutMs),
          })
        } finally {
          state.claimInFlight = false
        }
        if (!claimed?.assignment) break
        await runAssignment(state, claimed.assignment)
      }
    })().finally(() => {
      if (state.reconcilePromise === promise) state.reconcilePromise = null
      if (isCurrent(state) && pendingConfiguration && !state.active) {
        const next = pendingConfiguration
        pendingConfiguration = null
        activateConfiguration(next)
      }
      // A task announced while this check ran may have missed its last /work read.
      if (isCurrent(state) && state.reconcileRequested) {
        state.reconcileRequested = false
        requestReconcile(state)
      }
    })
    state.reconcilePromise = promise
    return promise
  }

  const requestReconcile = (state) => {
    if (!isCurrent(state)) return
    if (state.reconcilePromise) {
      state.reconcileRequested = true
      return
    }
    reconcile(state).catch((error) => {
      if (isCurrent(state)) options.log?.(`announced work check failed: ${serializedError(error)}`)
    })
  }

  /**
   * Den announces a remote-session task queued for this desktop the moment it
   * is queued, so it starts within a second or two instead of at the next 60 s
   * poll. The poll stays as the fallback; while the feature is off Den answers
   * 404 and the desktop asks again much later.
   */
  const remoteSessionPushLoop = async (state) => {
    let attempt = 0
    while (isCurrent(state)) {
      try {
        const response = await fetchImpl(`${state.configuration.baseUrl.replace(/\/+$/, "")}/v1/automation-runners/events`, {
          headers: {
            Accept: "text/event-stream",
            Authorization: `Bearer ${state.configuration.token}`,
            [REMOTE_SESSION_PUSH_HEADER]: "1",
          },
          signal: state.controller.signal,
        })
        if ([401, 403].includes(response.status)) {
          const refusal = await response.json().catch(() => null)
          rejectCredential(state, response.status, refusal?.error)
          return
        }
        if (response.status === 404) {
          await response.body?.cancel().catch(() => undefined)
          attempt = 0
          await waitBeforeReconnect(REMOTE_SESSION_PUSH_DISABLED_RETRY_MS, state.controller.signal)
          continue
        }
        if (!response.ok || !response.body) throw new Error(`event stream returned ${response.status}`)
        await readRunnerEvents(response.body, () => isCurrent(state), (type) => {
          attempt = 0
          if (type === "remote_session_work_available") requestReconcile(state)
        })
      } catch (error) {
        if (!isCurrent(state)) return
        options.log?.(`remote session push reconnecting: ${serializedError(error)}`)
      }
      if (!isCurrent(state)) return
      const backoff = Math.min(30_000, 1_000 * (2 ** attempt++))
      try {
        await waitBeforeReconnect(Math.round(backoff * (0.5 + random())), state.controller.signal)
      } catch {
        if (!isCurrent(state)) return
      }
    }
  }

  const connectLoop = async (state) => {
    let reconnectAttempt = 0
    while (isCurrent(state)) {
      reportInventory(state)
      try {
        await reconcile(state)
        reconnectAttempt = 0
        await waitBeforeReconnect(RUNNER_WORK_POLL_MS, state.controller.signal)
      } catch (error) {
        if (!isCurrent(state)) return
        if ([401, 403].includes(error?.status)) return
        options.log?.(`runner polling failed: ${error instanceof Error ? error.message : String(error)}`)
        const backoff = Math.min(30_000, 500 * (2 ** reconnectAttempt++))
        try {
          await waitBeforeReconnect(Math.round(backoff * (0.5 + random())), state.controller.signal)
        } catch (waitError) {
          if (!isCurrent(state)) return
          options.log?.(`runner polling wait failed: ${waitError instanceof Error ? waitError.message : String(waitError)}`)
        }
      }
    }
  }

  activateConfiguration = (configuration) => {
    const previous = current
    generation += 1
    if (previous) retire(previous, new Error("Automation runner configuration changed"))
    if (!configuration || stopped) return
    const binding = runnerTokenBinding(configuration.token)
    const recoveryCapable = binding?.version === 2
      && binding.account?.runnerId === configuration.runnerId
      && binding.capabilities.includes(REMOTE_SESSION_RECOVERY_CAPABILITY)
      && typeof options.getJournalRoot === "function"
    const recoveryKey = recoveryCapable
      ? JSON.stringify([configuration.baseUrl, binding.account.organizationId, binding.account.memberId, binding.account.runnerId])
      : null
    const state = {
      generation,
      account: binding?.account,
      recoveryKey,
      configuration,
      controller: new AbortController(),
      reconcilePromise: null,
      reconcileRequested: false,
      claimInFlight: false,
      active: null,
      watchers: new Set(),
      watchControllers: new Map(),
      controlCapable: (runnerTokenBinding(configuration.token)?.capabilities ?? []).includes(REMOTE_SESSION_CONTROL_CAPABILITY),
      accessCapable: (binding?.capabilities ?? []).includes(SESSION_ACCESS_CAPABILITY),
      // Den accepted this runner as one whose owner can choose; with either capability it reports what applies.
      choiceCapable: (binding?.capabilities ?? []).includes(SESSION_CHOICE_CAPABILITY),
      // Which stored choice applies: the one made for this Den and organization.
      accessKey: sessionAccessKey(configuration.baseUrl, binding?.account?.organizationId),
      // null until Den says: signed out, offline, an older Den or an organization that uses none of it.
      sessionPolicy: null,
      // Whether Den answered a work poll under this credential, with a policy or without one.
      sessionPolicyRead: false,
      sessionReportKey: null,
      sessionReportStance: null,
      sessionReportCheckedAt: 0,
      sessionReportInFlight: null,
      sessionReportQueued: false,
      sessionReportBlockedUntil: 0,
      requestDrain: null,
      lastRemoteActivityAt: 0,
      retired: false,
      credentialRejected: false,
      credentialValidated: false,
      inventoryKey: null,
      inventoryCheckedAt: null,
      inventoryInFlight: null,
      inventoryUnsupported: false,
    }
    current = state
    if (sessionAccessStore && state.accessKey) {
      // A choice saved before choices were kept per organization goes to this one, and to no other.
      sessionAccessStore.adoptLegacy(state.accessKey).then((adopted) => {
        if (adopted && isCurrent(state)) reportSessions(state)
      }, (error) => options.log?.(`session access choice not carried over: ${serializedError(error)}`))
    }
    void connectLoop(state)
    if (state.controlCapable) void remoteSessionRequestLoop(state)
    if (state.controlCapable) void remoteSessionPushLoop(state)
  }

  /**
   * What the owner chose for the organization this computer is connected to
   * and what applies right now. `mode` is null while they have not chosen,
   * `ceiling` is null until Den says what the organization allows, `optIn` is
   * whether a computer whose owner has not chosen takes nothing, `supported`
   * is whether Den accepted this runner for session access, and `connected`
   * is whether a runner is configured for an organization, so a choice can be
   * made.
   */
  const describeSessionAccess = () => {
    const state = connectedRunner()
    return {
      mode: sessionAccessChoice(state?.accessKey ?? null),
      ceiling: state?.sessionPolicy?.ceiling ?? null,
      effective: sessionAccess(),
      supported: state?.accessCapable === true,
      optIn: state?.sessionPolicy?.optIn === true,
      connected: Boolean(sessionAccessStore && state?.accessKey),
    }
  }

  const disabledReason = options.disabledReason ?? null
  let loggedDisabled = false

  return {
    configure(next) {
      if (disabledReason) {
        if (next && !loggedDisabled) {
          loggedDisabled = true
          options.log?.(`ignoring runner configuration: disabled by ${disabledReason}; this desktop will not claim Automation runs or remote-session commands`)
        }
        return { connected: false }
      }
      const baseUrl = next ? normalizeRunnerBaseUrl(next.baseUrl) : null
      const token = next?.token ? String(next.token) : ""
      const binding = token ? runnerTokenBinding(token) : null
      const destinationAllowed = baseUrl && (
        (binding?.version === 2 && binding.audience === baseUrl)
        || (binding?.version === 1 && legacyBaseUrls.has(baseUrl))
      )
      const normalized = destinationAllowed && token && next?.runnerId
        ? { baseUrl, token, runnerId: String(next.runnerId) }
        : null
      if (next && !normalized) {
        // Without this the desktop stays quiet while every scheduled run is
        // recorded as missed, which reads as a scheduler fault rather than a
        // credential bound to a different Den route than this desktop uses.
        options.log?.(`rejected runner credential for ${baseUrl ?? "an unusable base URL"}`
          + `: token audience ${binding?.audience ?? (binding ? "v1 (untrusted here)" : "unreadable")}`)
      }
      if (normalized && rejectedCredentials.has(credentialKey(normalized))) {
        return { connected: false }
      }
      if (
        normalized
        && current?.configuration.baseUrl === normalized.baseUrl
        && current.configuration.token === normalized.token
      ) {
        pendingConfiguration = null
        return { connected: !current.controller.signal.aborted }
      }
      if (normalized && (current?.active || current?.claimInFlight)) {
        pendingConfiguration = normalized
        return { connected: !current.controller.signal.aborted }
      }
      pendingConfiguration = null
      activateConfiguration(normalized)
      return { connected: false }
    },
    /**
     * A sleeping machine parks the loop mid-wait, so a due occurrence can sit
     * queued for most of a poll interval after the desktop is already back.
     * Waking the machine polls for work now. The reconcile guard reuses an
     * in-flight cycle, so a run already holding its lease is left alone and no
     * second claim loop starts.
     */
    wake() {
      const state = current
      if (stopped || !state || !isCurrent(state)) return { polled: false }
      reportInventory(state)
      reconcile(state).catch((error) => {
        options.log?.(`runner wake poll failed: ${error instanceof Error ? error.message : String(error)}`)
      })
      return { polled: true }
    },
    getSessionAccess: describeSessionAccess,
    /**
     * Saves the owner's choice for the organization this computer is connected
     * to and tells Den at once. Narrowing applies before it is saved.
     */
    async setSessionAccess(mode) {
      if (!isSessionAccessMode(mode)) throw new Error("Choose what other devices can do on this computer.")
      const state = connectedRunner()
      if (!sessionAccessStore || !state?.accessKey) {
        throw new Error("Connect this computer to your organization to choose what other devices can do on it.")
      }
      const applyNow = () => {
        if (!isCurrent(state)) return
        stopWatchesWhileOff(state)
        reportSessions(state)
      }
      const saved = sessionAccessStore.write(state.accessKey, mode)
      applyNow()
      await saved
      applyNow()
      return describeSessionAccess()
    },
    stop() {
      stopped = true
      generation += 1
      pendingConfiguration = null
      if (current) retire(current, new Error("Desktop is shutting down"))
    },
  }
}
