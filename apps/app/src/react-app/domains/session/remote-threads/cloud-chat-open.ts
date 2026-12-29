import { DenApiError, type DenClient } from "@/app/lib/den"
import { parseRecord } from "@/lib/capability-call"
import { parseRemoteRead, remoteActionError, type RemoteReadOutcome } from "@/lib/remote-session-thread"
import {
  cloudChatEpoch,
  currentCloudChat,
  forgetCloudChat,
  peekCloudChat,
  rememberCloudChat,
  type CloudChatAddress,
} from "./cloud-chat-snapshots"
import { t } from "@/i18n"

export const CLOUD_OPEN_LIMIT = 30

type CloudChatClient = Pick<DenClient, "remoteSessionAction">
type CloudChatRead = {
  epoch: number
  controller: AbortController
  subscribers: Set<(outcome: RemoteReadOutcome) => void>
}

const inFlight = new Map<string, CloudChatRead>()
const denialStatuses = new Set([401, 403, 404, 410])
const denialCodes = new Set(["unknown_session", "session_access_denied", "openwork_web_access_required", "feature_disabled"])

function unavailable(): RemoteReadOutcome {
  return { kind: "error", code: "cloud_unavailable", retryable: false, message: t("session.this_chat_isnt_available") }
}

function canceled(): RemoteReadOutcome {
  return { kind: "error", code: "aborted", retryable: false, message: t("session.opening_this_chat_was_canceled") }
}

function failed(code: string, retryable = true): RemoteReadOutcome {
  return { kind: "error", code, retryable, message: t("session.couldnt_open_this_chat_try_again") }
}

async function fetchCloudChat(client: CloudChatClient, { org, sessionId }: CloudChatAddress, signal: AbortSignal): Promise<RemoteReadOutcome> {
  try {
    const payload = await client.remoteSessionAction(org, "read", { sessionId, cloudChat: true, from: "end", limit: CLOUD_OPEN_LIMIT }, signal)
    const error = remoteActionError(payload)
    if (error) return denialCodes.has(error.code) ? unavailable() : failed(error.code, error.retryable)
    const record = typeof payload === "object" ? parseRecord(payload) : null
    if (record?.target !== "cloud" || record.sessionId !== sessionId || !Array.isArray(record.messages)
      || (record.title !== null && typeof record.title !== "string")) {
      return failed("invalid_cloud_read")
    }
    const outcome = parseRemoteRead(record)
    return outcome.kind === "page" ? outcome : failed("invalid_cloud_read")
  } catch (error) {
    if (error instanceof DenApiError) {
      if (denialStatuses.has(error.status) || denialCodes.has(error.code)) return unavailable()
      return failed(error.code, error.status === 408 || error.status === 429 || error.status >= 500)
    }
    return failed("request_failed")
  }
}

async function settleCloudChat(client: CloudChatClient, address: CloudChatAddress, key: string, request: CloudChatRead) {
  let outcome = await fetchCloudChat(client, address, request.controller.signal)
  if (inFlight.get(key) === request) inFlight.delete(key)
  if (!request.subscribers.size) return

  if (!currentCloudChat(address)) {
    outcome = unavailable()
  } else if (cloudChatEpoch(address) !== request.epoch) {
    outcome = failed("stale_cloud_read")
  } else if (outcome.kind === "page") {
    rememberCloudChat(address, outcome.page)
  } else if (outcome.kind === "error" && (outcome.code === "invalid_cloud_read" || !outcome.retryable)) {
    forgetCloudChat(address)
  }

  for (const finish of request.subscribers) finish(outcome)
  request.subscribers.clear()
}

export async function loadCloudChat(client: CloudChatClient, address: CloudChatAddress, signal?: AbortSignal): Promise<RemoteReadOutcome> {
  if (signal?.aborted) return canceled()
  if (!currentCloudChat(address)) return unavailable()

  const key = JSON.stringify([address.org, address.scope, address.sessionId])
  const epoch = cloudChatEpoch(address)
  const existing = inFlight.get(key)
  const shared = existing?.epoch === epoch ? existing : null
  const request: CloudChatRead = shared ?? { epoch, controller: new AbortController(), subscribers: new Set() }

  return new Promise((resolve) => {
    const finish = (outcome: RemoteReadOutcome) => {
      signal?.removeEventListener("abort", abort)
      resolve(outcome)
    }
    const abort = () => {
      request.subscribers.delete(finish)
      finish(canceled())
      if (request.subscribers.size) return
      if (inFlight.get(key) === request) inFlight.delete(key)
      request.controller.abort()
    }
    request.subscribers.add(finish)
    signal?.addEventListener("abort", abort, { once: true })

    if (!shared) {
      inFlight.set(key, request)
      void settleCloudChat(client, { ...address }, key, request)
    }
  })
}

export function warmCloudChat(client: CloudChatClient, address: CloudChatAddress): void {
  if (!peekCloudChat(address)) void loadCloudChat(client, address).catch(() => {})
}
