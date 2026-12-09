import { z } from "zod"

export const SLACK_UPLOAD_ROUTE = "/v1/direct-uploads/slack/files"
export const SLACK_UPLOAD_FEATURE = "slackFileUploads"
export const SLACK_UPLOAD_SCOPE = "files:write"
export const SLACK_UPLOAD_CAPABILITY = "slack_upload_files"
export const SLACK_UPLOAD_HOST_TOOL = "openwork_slack_upload"
export const SLACK_UPLOAD_MAX_FILES = 10
export const SLACK_UPLOAD_MAX_BYTES = 4 * 1024 * 1024
export const SLACK_UPLOAD_BODY_MAX_BYTES = SLACK_UPLOAD_MAX_BYTES + 256 * 1024
export const SLACK_UPLOAD_COMMENT_MAX = 4_000

export const slackUploadPayloadSchema = z.object({
  channelId: z.string().regex(/^[CGD][A-Z0-9]{8,}$/, "channelId is a Slack conversation ID, such as C0123ABCD."),
  threadTs: z.string().regex(/^\d{1,12}\.\d{1,8}$/, "threadTs is a Slack message ts, such as 1700000000.000100.").optional(),
  initialComment: z.string().trim().min(1).max(SLACK_UPLOAD_COMMENT_MAX).optional(),
  connectionId: z.string().regex(/^emc_[A-Za-z0-9]+$/).optional(),
}).strict()
export type SlackUploadPayload = z.infer<typeof slackUploadPayloadSchema>

export const slackUploadResponseSchema = z.object({
  ok: z.literal(true),
  channelId: z.string(),
  threadTs: z.string().optional(),
  files: z.array(z.object({
    id: z.string(),
    name: z.string(),
    size: z.number().int().nonnegative(),
    permalink: z.string().optional(),
  })),
})
export type SlackUploadResponse = z.infer<typeof slackUploadResponseSchema>

export type SlackUploadFile = { name: string; contentType: string; bytes: Uint8Array }
export type SlackUploadedFile = SlackUploadResponse["files"][number]

export type SlackUploadFailure = {
  ok: false
  stage: "prepare" | "bytes" | "complete"
  code: string
  outcome: "not_shared" | "unknown"
  fileName?: string
  retryAfterMs?: number
}
export type SlackUploadResult = { ok: true; files: SlackUploadedFile[] } | SlackUploadFailure

export type SlackUploadTransportInput = {
  token: string
  channelId: string
  threadTs?: string
  initialComment?: string
  files: readonly SlackUploadFile[]
  fetch?: typeof fetch
  apiBaseUrl?: string
  signal?: AbortSignal
}
export type UploadFilesToSlack = (input: SlackUploadTransportInput) => Promise<SlackUploadResult>

export type SlackUploadAccess =
  | { ok: true; token: string; connectionId: string; apiBaseUrl?: string }
  | { ok: false; status: 403 | 404 | 409 | 502; body: { error: string; message: string } }
export type ResolveSlackUploadAccess = (input: {
  organizationId: string
  orgMembershipId: string
  userId?: string
  connectionId?: string
}) => Promise<SlackUploadAccess>

export type SlackUploadFailureResponse = {
  status: 409 | 429 | 502
  body: { error: string; message: string; slackError?: string; outcome?: "unknown"; retryable?: false; retryAfterMs?: number }
}
