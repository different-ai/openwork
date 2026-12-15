import type { RemoteSessionAnswerInput } from "@openwork/types/automations"
import type { CloudChatTurn } from "@openwork/types/den/remote-sessions"

import { createDenClient, DenApiError, readDenSettings } from "@/app/lib/den"
import {
  latestUserMessageId,
  parseRemoteRead,
  remoteActionError,
  remoteFollowUpMessageId,
  remotePendingRequestId,
  type RemoteReadOutcome,
} from "@/lib/remote-session-thread"
import { parseRecord } from "@/lib/capability-call"
import { remoteAnswerFailure, type RemoteAnswerFailure as Failure } from "@/lib/remote-session-answers"
import { getVerifiedDenIdentity } from "@/react-app/kernel/den-auth-context"
import { cloudSessionDraftScope } from "../sync/draft-store"
import { forgetCloudChat } from "./cloud-chat-snapshots"
import { beginRemoteAnswer, refreshRemoteThreadStatus, settleRemoteAnswer, useRemoteThreadStore, type RemoteThreadEntry } from "./remote-thread-store"
import { remoteThreadView } from "./remote-thread-view"

const REQUEST_POLL_MS = 1_500
const REQUEST_WAIT_MS = 40_000
const CLOUD_CHAT_DENIAL_STATUSES = new Set([401, 403, 404, 410])
const CLOUD_CHAT_DENIAL_CODES = new Set([
  "unauthorized", "forbidden", "organization_not_found", "feature_disabled",
  "openwork_web_access_required", "unknown_session", "session_access_denied",
])

export const REMOTE_THREAD_PAGE_SIZE = 30

function context() {
  const settings = readDenSettings()
  const token = settings.authToken?.trim()
  const organizationId = settings.activeOrgId?.trim()
  if (!token || !organizationId) return null
  return { client: createDenClient({ baseUrl: settings.baseUrl, apiBaseUrl: settings.apiBaseUrl, token }), organizationId }
}

function failure(error: unknown): Failure {
  if (error instanceof DenApiError) {
    return { code: error.code, message: error.message, retryable: error.status >= 500 }
  }
  return { code: "request_failed", message: "Couldn't reach OpenWork. Check your connection and try again.", retryable: true }
}

export function remoteThreadLocation(entry: RemoteThreadEntry): { sessionId: string; workspaceId?: string; cloudChat?: true } | null {
  if (entry.start.cloudChat) {
    return entry.start.target === "cloud" && entry.start.sessionId ? { sessionId: entry.start.sessionId, cloudChat: true } : null
  }
  const sessionId = entry.status?.sessionId ?? entry.start.sessionId
  if (!sessionId) return null
  const workspaceId = entry.start.target === "desktop" ? entry.status?.workspaceId ?? entry.start.workspaceId : null
  return { sessionId, ...(workspaceId ? { workspaceId } : {}) }
}

async function call(entry: RemoteThreadEntry, action: "read" | "send" | "stop" | "answer", input: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
  const den = context()
  if (!den || (entry.start.cloudChat && den.organizationId !== entry.organizationId)) {
    throw new DenApiError(401, "unauthorized", "Sign in to OpenWork to follow this task.")
  }
  if (entry.start.cloudChat) {
    const identity = getVerifiedDenIdentity()
    const org = den.organizationId
    const scope = identity?.organizationId === org ? cloudSessionDraftScope(identity) : null
    const sessionId = entry.start.sessionId
    const address = scope && sessionId ? { org, scope, sessionId } : null
    const mutating = action !== "read"
    const invalidate = () => { if (address) forgetCloudChat(address) }
    if (mutating) invalidate()
    try {
      const payload = await den.client.remoteSessionAction(org, action, input, signal)
      if (!mutating && address) {
        const error = remoteActionError(payload)
        if (error && !error.retryable && CLOUD_CHAT_DENIAL_CODES.has(error.code)) invalidate()
      }
      if (remotePendingRequestId(payload)) {
        throw new DenApiError(503, "cloud_chat_unavailable", "Couldn’t reach this Cloud chat. Try again.")
      }
      return payload
    } catch (error) {
      if (!mutating && error instanceof DenApiError && (CLOUD_CHAT_DENIAL_STATUSES.has(error.status) || CLOUD_CHAT_DENIAL_CODES.has(error.code))) invalidate()
      throw error
    } finally {
      if (mutating) invalidate()
    }
  }
  let payload = await den.client.remoteSessionAction(den.organizationId, action, input, signal)
  const deadline = Date.now() + REQUEST_WAIT_MS
  for (let requestId = remotePendingRequestId(payload); requestId && Date.now() < deadline; requestId = remotePendingRequestId(payload)) {
    await new Promise((resolve) => setTimeout(resolve, REQUEST_POLL_MS))
    signal?.throwIfAborted()
    payload = await den.client.remoteSessionAction(den.organizationId, "read", { requestId }, signal)
  }
  return payload
}

export async function readRemoteThread(entry: RemoteThreadEntry, input: { limit: number; cursor?: string | null; signal?: AbortSignal }): Promise<RemoteReadOutcome> {
  const location = remoteThreadLocation(entry)
  if (!location) return { kind: "error", code: "not_started", message: "The conversation appears once the computer starts the task.", retryable: true }
  try {
    return parseRemoteRead(await call(entry, "read", {
      ...location,
      limit: input.limit,
      ...(input.cursor ? { from: "end", cursor: input.cursor } : {}),
    }, input.signal))
  } catch (error) {
    return { kind: "error", ...failure(error) }
  }
}

export async function sendRemoteFollowUp(
  entry: RemoteThreadEntry,
  prompt: string,
  messageId?: string,
  expectedBindingRevision?: string | null,
  extra?: Omit<CloudChatTurn, "prompt">,
): Promise<Failure | null> {
  const location = remoteThreadLocation(entry)
  if (!location) return { code: "not_started", message: "Wait for the computer to start the task, then send your follow-up.", retryable: true }
  if (location.cloudChat && expectedBindingRevision === undefined) {
    return { code: "binding_unverified", message: "Couldn’t verify the computer selection. Check it before sending again.", retryable: true }
  }
  try {
    const sentId = messageId || remoteFollowUpMessageId()
    const payload = await call(entry, "send", {
      ...location, prompt, messageId: sentId,
      ...(location.cloudChat ? {
        expectedBindingRevision,
        ...(extra?.files?.length ? { files: extra.files } : {}),
        ...(extra?.promptContext ? { promptContext: extra.promptContext } : {}),
        ...(extra?.model ? { model: extra.model } : {}),
        ...(extra?.agent ? { agent: extra.agent } : {}),
      } : {}),
    })
    if (remotePendingRequestId(payload)) return { code: "desktop_request_pending", message: "The computer hasn't confirmed your follow-up yet. Check the conversation before sending it again.", retryable: false }
    const error = remoteActionError(payload)
    if (error) return error
    if (location.cloudChat) {
      const receipt = parseRecord(payload)
      if (receipt?.state !== "accepted" || receipt.messageId !== sentId || receipt.sessionId !== location.sessionId) {
        return { code: "unconfirmed_send", message: "Couldn’t confirm your message. Try again.", retryable: true }
      }
    }
    useRemoteThreadStore.getState().followedUp(entry.start.key)
    return null
  } catch (error) {
    return failure(error)
  }
}

async function deliverAnswer(entry: RemoteThreadEntry, answer: RemoteSessionAnswerInput): Promise<Failure | null> {
  const location = remoteThreadLocation(entry)
  if (!location) return { code: "not_started", message: "The task hasn't started yet.", retryable: true }
  try {
    const payload = await call(entry, "answer", { ...location, ...answer })
    if (remotePendingRequestId(payload)) return { code: "desktop_request_pending", message: "The computer hasn't confirmed your answer yet. Check the task before answering again.", retryable: false }
    return remoteActionError(payload)
  } catch (error) {
    return failure(error)
  }
}

async function refreshStaleAnswer(entry: RemoteThreadEntry) {
  const key = entry.start.key
  const staleAttempt = useRemoteThreadStore.getState().threads[key]?.answerAttempt
  refreshRemoteThreadStatus(key)
  const outcome = await readRemoteThread(entry, { limit: REMOTE_THREAD_PAGE_SIZE })
  const store = useRemoteThreadStore.getState()
  if (outcome.kind === "page" && staleAttempt && store.threads[key]?.answerAttempt === staleAttempt) {
    store.setTail(key, outcome.page, Date.now())
  }
}

export async function answerRemoteThread(entry: RemoteThreadEntry, answer: RemoteSessionAnswerInput): Promise<Failure | null> {
  const sending = beginRemoteAnswer(entry, answer)
  if (!sending) return null
  const result = await deliverAnswer(entry, answer)
  const error = result && remoteAnswerFailure(result, remoteThreadView(entry.start, entry, Date.now()).computer)
  if (settleRemoteAnswer(entry.start.key, sending, error) && error?.code === "stale_request") void refreshStaleAnswer(entry)
  return error
}

export async function stopRemoteThread(entry: RemoteThreadEntry, latestUserId?: string | null): Promise<Failure | null> {
  const location = remoteThreadLocation(entry)
  if (!location) return { code: "not_started", message: "The task hasn't started yet.", retryable: true }
  try {
    let messageId = latestUserId ?? null
    if (!messageId) {
      const tail = await readRemoteThread(entry, { limit: 4 })
      messageId = tail.kind === "page" ? latestUserMessageId(tail.page.messages) : null
    }
    if (entry.start.cloudChat && !messageId) return { code: "unknown_turn", message: "Refresh the chat before stopping the current turn.", retryable: true }
    const result = await call(entry, "stop", { ...location, ...(messageId ? { messageId } : {}) })
    if (location.cloudChat && parseRecord(result)?.reason === "different_turn") {
      return { code: "different_turn", message: "The current turn changed. Review the chat before stopping it.", retryable: true }
    }
    return remoteActionError(result)
  } catch (error) {
    return failure(error)
  }
}
