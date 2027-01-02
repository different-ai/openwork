import {
  CLOUD_CHAT_MAX_FILES,
  CLOUD_CHAT_MAX_FILE_BYTES,
  cloudChatFileInfoSchema,
  cloudChatTurnSchema,
  type CloudChatFileInfo,
  type CloudChatTurn,
} from "@openwork/types/den/remote-sessions"

import { reservedEffort } from "@/app/lib/model-behavior"
import { DenApiError } from "@/app/lib/den"
import { PromptAdmissionUnknownError } from "@/app/lib/opencode"
import { parseRecord } from "@/lib/capability-call"
import { remoteActionError, remotePendingRequestId } from "@/lib/remote-session-thread"

import type { PromptDelivery } from "@/app/lib/opencode-v2-adapter"

export type CloudSendFailure = { code: string; message: string; retryable: boolean }

const UNKNOWN_ADMISSION = new Set([
  "request_failed", "unconfirmed_send", "cloud_chat_unavailable", "cloud_run_outcome_unknown",
  "cloud_run_message_conflict", "desktop_request_pending",
])
const CLOUD_CHAT_TITLE_LIMIT = 120

export class CloudChatSendError extends Error {
  readonly code: string
  readonly status: number

  constructor(failure: CloudSendFailure, status = 409) {
    super(failure.message)
    this.name = "CloudChatSendError"
    this.code = failure.code
    this.status = status
  }
}

export function cloudChatTitle(text: string): string {
  const title = text.trim().replace(/\s+/g, " ")
  if (title.length <= CLOUD_CHAT_TITLE_LIMIT) return title
  return `${title.slice(0, CLOUD_CHAT_TITLE_LIMIT - 1).replace(/[\uD800-\uDBFF]$/, "").trimEnd()}…`
}

export function assertCloudFileLimits(sizes: readonly number[]) {
  if (sizes.length > CLOUD_CHAT_MAX_FILES) {
    throw new Error(`Send up to ${CLOUD_CHAT_MAX_FILES} attachments at a time.`)
  }
  if (sizes.reduce((total, size) => total + size, 0) > CLOUD_CHAT_MAX_FILE_BYTES) {
    throw new Error("Attachments are over 20 MiB in total. Remove a file or choose a smaller one.")
  }
}

export function assertCloudFilePaths(files: readonly Pick<CloudChatFileInfo, "path">[]) {
  const paths = files.flatMap(({ path }) => path ? [path] : [])
  if (new Set(paths).size !== paths.length) {
    throw new Error("Two attachments have the same folder path. Remove one and try again.")
  }
}

export function cloudTurnPrompt(text: string, fileCount: number): string {
  const hasText = Boolean(text.trim())
  if (!hasText && !fileCount) throw new Error("Write a message or attach a file before sending.")
  const prompt = hasText ? text : fileCount === 1 ? "See the attached file." : "See the attached files."
  if (!cloudChatTurnSchema.shape.prompt.safeParse(prompt).success) {
    throw new Error("This message is too long. Shorten it and try again.")
  }
  return prompt
}

export function cloudFileInfo(name: string, mime: string, path?: string): CloudChatFileInfo {
  const located = path === undefined ? {} : { path: `${path.slice(0, path.lastIndexOf("/") + 1)}${name}` }
  const metadata = cloudChatFileInfoSchema.safeParse({ name, mime, ...located })
  if (!metadata.success) throw new Error("An attachment has an unsupported file name or type. Rename or replace it and try again.")
  return metadata.data
}

export function cloudTurnAgent(agent: string | null | undefined): CloudChatTurn["agent"] {
  const picked = cloudChatTurnSchema.shape.agent.safeParse(agent ?? undefined)
  if (!picked.success) throw new Error("This agent isn’t available in Cloud. Choose another agent before sending.")
  return picked.data
}

export function cloudTurnModel(model: { providerID: string; modelID: string } | null | undefined, variant?: string): CloudChatTurn["model"] {
  if (!model && !reservedEffort(variant)) return undefined
  const picked = cloudChatTurnSchema.shape.model.safeParse({
    providerId: model?.providerID, modelId: model?.modelID, ...(reservedEffort(variant) ? { variant } : {}),
  })
  if (!picked.success) throw new Error("This model isn’t available in Cloud. Choose another model before sending.")
  return picked.data
}

export function cloudTurnContext(context: string | null | undefined): CloudChatTurn["promptContext"] {
  if (!context) return undefined
  if (!cloudChatTurnSchema.shape.promptContext.safeParse(context).success) {
    throw new Error("The selected context is too large. Select fewer items and try again.")
  }
  return context
}

export function cloudChatSendInput(input: {
  sessionId: string
  messageId: string
  expectedBindingRevision: string | null | undefined
  continueAfterMessageId?: string
  turn: CloudChatTurn
  delivery?: PromptDelivery
}) {
  const { turn } = input
  return {
    sessionId: input.sessionId,
    cloudChat: true,
    prompt: turn.prompt,
    messageId: input.messageId,
    expectedBindingRevision: input.expectedBindingRevision,
    ...(input.continueAfterMessageId ? { continueAfterMessageId: input.continueAfterMessageId } : {}),
    ...(input.delivery ? { delivery: input.delivery } : {}),
    ...(turn.files?.length ? { files: turn.files } : {}),
    ...(turn.promptContext ? { promptContext: turn.promptContext } : {}),
    ...(turn.model ? { model: turn.model } : {}),
    ...(turn.agent ? { agent: turn.agent } : {}),
  }
}

export function cloudChatDeliveryAccepted(payload: unknown, sent: { sessionId: string; messageId: string }): boolean {
  const receipt = parseRecord(payload)
  if (receipt?.messageId !== sent.messageId || (receipt.sessionId !== undefined && receipt.sessionId !== sent.sessionId)) return false
  if (receipt.steered === true) return receipt.queued === undefined
  return receipt.queued === true && receipt.steered === undefined
    && typeof receipt.position === "number" && Number.isInteger(receipt.position) && receipt.position > 0
}

export function cloudChatReceiptFailure(payload: unknown, sent: { sessionId: string; messageId: string }): CloudSendFailure | null {
  if (cloudChatDeliveryAccepted(payload, sent)) return null
  const receipt = parseRecord(payload)
  if (receipt?.state !== "accepted" || receipt.messageId !== sent.messageId || receipt.sessionId !== sent.sessionId) {
    return { code: "unconfirmed_send", message: "Couldn’t confirm your message. Try again.", retryable: true }
  }
  return null
}

export function cloudChatUnreachable(): DenApiError {
  return new DenApiError(503, "cloud_chat_unavailable", "Couldn’t reach this Cloud chat. Try again.")
}

export function denRequestFailure(error: unknown): CloudSendFailure {
  if (error instanceof DenApiError) {
    return { code: error.code, message: error.message, retryable: error.status >= 500 }
  }
  return { code: "request_failed", message: "Couldn't reach OpenWork. Check your connection and try again.", retryable: true }
}

export function cloudChatSendFailure(payload: unknown, sent: { sessionId: string; messageId: string }): CloudSendFailure | null {
  if (remotePendingRequestId(payload)) return denRequestFailure(cloudChatUnreachable())
  return remoteActionError(payload) ?? cloudChatReceiptFailure(payload, sent)
}

export function cloudSendError(failure: CloudSendFailure, messageId: string, status?: number): Error {
  const cause = new CloudChatSendError(failure, status)
  if (failure.code === "cloud_model_not_configured" || failure.code === "cloud_catalog_unavailable") return cause
  if (failure.retryable || UNKNOWN_ADMISSION.has(failure.code)) return new PromptAdmissionUnknownError({ cause, messageID: messageId })
  return cause
}
