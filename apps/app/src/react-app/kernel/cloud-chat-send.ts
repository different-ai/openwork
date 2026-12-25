import {
  CLOUD_CHAT_MAX_FILES,
  CLOUD_CHAT_MAX_FILE_BYTES,
  cloudChatFileInfoSchema,
  cloudChatTurnSchema,
  type CloudChatFileInfo,
  type CloudChatTurn,
} from "@openwork/types/den/remote-sessions"

import { DenApiError } from "@/app/lib/den"
import { PromptAdmissionUnknownError } from "@/app/lib/opencode"
import { parseRecord } from "@/lib/capability-call"
import { remoteActionError, remotePendingRequestId } from "@/lib/remote-session-thread"

import type { PromptDelivery } from "@/app/lib/opencode-v2-adapter"
import { t } from "@/i18n"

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
    throw new Error(t("app.send_up_to_attachments_at_a_time", { cloud_chat_max_files: CLOUD_CHAT_MAX_FILES }))
  }
  if (sizes.reduce((total, size) => total + size, 0) > CLOUD_CHAT_MAX_FILE_BYTES) {
    throw new Error(t("app.attachments_are_over_20_mib_in_total"))
  }
}

export function assertCloudFilePaths(files: readonly Pick<CloudChatFileInfo, "path">[]) {
  const paths = files.flatMap(({ path }) => path ? [path] : [])
  if (new Set(paths).size !== paths.length) {
    throw new Error(t("app.two_attachments_have_the_same_folder_path"))
  }
}

export function cloudTurnPrompt(text: string, fileCount: number): string {
  const hasText = Boolean(text.trim())
  if (!hasText && !fileCount) throw new Error(t("app.write_a_message_or_attach_a_file"))
  const prompt = hasText ? text : fileCount === 1 ? t("app.see_the_attached_file") : t("app.see_the_attached_files")
  if (!cloudChatTurnSchema.shape.prompt.safeParse(prompt).success) {
    throw new Error(t("app.this_message_is_too_long_shorten_it"))
  }
  return prompt
}

export function cloudFileInfo(name: string, mime: string, path?: string): CloudChatFileInfo {
  const located = path === undefined ? {} : { path: `${path.slice(0, path.lastIndexOf("/") + 1)}${name}` }
  const metadata = cloudChatFileInfoSchema.safeParse({ name, mime, ...located })
  if (!metadata.success) throw new Error(t("app.an_attachment_has_an_unsupported_file_name"))
  return metadata.data
}

export function cloudTurnAgent(agent: string | null | undefined): CloudChatTurn["agent"] {
  const picked = cloudChatTurnSchema.shape.agent.safeParse(agent ?? undefined)
  if (!picked.success) throw new Error(t("app.this_agent_isnt_available_in_cloud_choose"))
  return picked.data
}

export function cloudTurnModel(model: { providerID: string; modelID: string } | null | undefined): CloudChatTurn["model"] {
  if (!model) return undefined
  const picked = cloudChatTurnSchema.shape.model.safeParse({ providerId: model.providerID, modelId: model.modelID })
  if (!picked.success) throw new Error(t("app.this_model_isnt_available_in_cloud_choose"))
  return picked.data
}

export function cloudTurnContext(context: string | null | undefined): CloudChatTurn["promptContext"] {
  if (!context) return undefined
  if (!cloudChatTurnSchema.shape.promptContext.safeParse(context).success) {
    throw new Error(t("app.the_selected_context_is_too_large_select"))
  }
  return context
}

export function cloudChatSendInput(input: {
  sessionId: string
  messageId: string
  expectedBindingRevision: string | null | undefined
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
    return { code: "unconfirmed_send", message: t("common.couldnt_confirm_your_message_try_again"), retryable: true }
  }
  return null
}

export function cloudChatUnreachable(): DenApiError {
  return new DenApiError(503, "cloud_chat_unavailable", t("app.couldnt_reach_this_cloud_chat_try_again"))
}

export function denRequestFailure(error: unknown): CloudSendFailure {
  if (error instanceof DenApiError) {
    return { code: error.code, message: error.message, retryable: error.status >= 500 }
  }
  return { code: "request_failed", message: t("app.couldnt_reach_openwork_check_your_connection"), retryable: true }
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
