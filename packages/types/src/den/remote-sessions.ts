import { z } from "zod"
import {
  DEFAULT_REMOTE_SESSION_ACCESS_MODE,
  remoteSessionAccessModeSchema,
  remoteSessionPendingSummarySchema,
  remoteSessionReadResultSchema,
  remoteSessionThreadStatusSchema,
  remoteSessionWaitingForSchema,
  type RemoteSessionAccessMode,
} from "@openwork/types/automations"

export function cloudChatConnectorMatches<T extends { argumentsSchema: unknown }>(matches: T[]): T[] {
  let remaining = 80_000
  const result: T[] = []
  for (const match of matches) {
    const size = JSON.stringify(match.argumentsSchema).length
    if (size > remaining) continue
    remaining -= size
    result.push(match)
    if (result.length === 10) break
  }
  return result
}

export const cloudChatSessionIdSchema = z.string().max(240).regex(/^ses_[a-zA-Z0-9]+$/)
export const isDelegatedChatId = (id: string) => /^ses_owcloud[a-f0-9]{32}$/.test(id)
export const cloudChatSchema = z.object({
  sessionId: cloudChatSessionIdSchema,
  title: z.string(),
  hasOpenWebCodingTask: z.boolean().optional(),
})
export type CloudChat = z.infer<typeof cloudChatSchema>
export const cloudChatListSchema = z.object({
  chats: z.array(cloudChatSchema),
  nextCursor: z.string().nullable(),
})
const cloudChatUnsafeText = /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Bidi_Control}]/u

export const cloudChatModelIdSchema = z.string()
  .refine(id => !cloudChatUnsafeText.test(id), "Expected a model ID without control characters or line breaks.")
  .trim()
  .max(240)
  .regex(/^(?:[a-z0-9_][a-z0-9_.+-]*\/)*[a-z0-9_][a-z0-9_.+-]*(?::[a-z0-9_][a-z0-9_.+-]*)?$/i, "Expected a model ID, not a URL or path.")
  .refine(id => !Object.hasOwn(Object.prototype, id) && id !== "prototype", "Expected a usable model ID.")

export const createCloudChatSchema = z.strictObject({
  sessionId: z.string().regex(/^ses_[a-f0-9]{32}$/),
  title: z.string().trim().min(1).max(120),
  modelId: cloudChatModelIdSchema.optional(),
})
export type CreateCloudChat = z.infer<typeof createCloudChatSchema>

export const slackReviewIdSchema = z.string().regex(/^[a-f0-9]{64}$/)
export const slackReviewRequestSchema = z.discriminatedUnion("intent", [
  z.strictObject({ intent: z.literal("review"), eventId: slackReviewIdSchema }),
  z.strictObject({ intent: z.literal("preview"), eventId: slackReviewIdSchema, sessionId: createCloudChatSchema.shape.sessionId }),
  z.strictObject({ intent: z.literal("share"), eventId: slackReviewIdSchema, sessionId: createCloudChatSchema.shape.sessionId, reply: slackReviewIdSchema }),
])
export const slackReviewResponseSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("connect"), connectionId: z.string().min(1) }),
  z.object({ state: z.literal("ready"), sessionId: createCloudChatSchema.shape.sessionId, text: z.string(), hasFiles: z.boolean() }),
  z.object({ state: z.literal("preview"), text: z.string().min(1).max(39_000), reply: slackReviewIdSchema }),
  z.object({ state: z.literal("sent") }),
  z.object({ state: z.literal("uncertain") }),
])
export type SlackReviewRequest = z.infer<typeof slackReviewRequestSchema>
export type SlackReviewResponse = z.infer<typeof slackReviewResponseSchema>

export const CLOUD_CHAT_MAX_FILES = 20
export const CLOUD_CHAT_MAX_FILE_BYTES = 20 * 1024 * 1024
export const CLOUD_CHAT_INLINE_BASE64_LIMIT = 5 * 1024 * 1024
export const CLOUD_CHAT_PREVIEW_BASE64_LIMIT = 1024 * 1024
export const isCloudChatImage = (mime: string) => /^image\/(?:png|jpeg|webp|gif)$/i.test(mime)
const cloudChatMaxBase64Length = Math.ceil(CLOUD_CHAT_MAX_FILE_BYTES / 3) * 4

function base64ByteLength(data: string): number {
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0
  return (data.length / 4) * 3 - padding
}

const cloudChatFileDataSchema = z.string().max(cloudChatMaxBase64Length).refine((data) => {
  if (data.length % 4 !== 0 || data.length > cloudChatMaxBase64Length || base64ByteLength(data) > CLOUD_CHAT_MAX_FILE_BYTES) return false
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(data)) return false
  if (data.endsWith("==")) return "AQgw".includes(data.charAt(data.length - 3))
  if (data.endsWith("=")) return "AEIMQUYcgkosw048".includes(data.charAt(data.length - 2))
  return true
}, "Expected standard base64 data within the Cloud chat file size limit.")

const cloudChatFileNameSchema = z.string().min(1).max(255).refine((name) => (
  !["", ".", ".."].includes(name.trim()) &&
  !/[/\\<>:"|?*\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(name)
), "Expected a safe file name without a path or line breaks.")

export const CLOUD_CHAT_MAX_PATH_LENGTH = 512
export const CLOUD_CHAT_MAX_PATH_SEGMENTS = 16

export const cloudChatFilePathSchema = z.string().min(1).max(CLOUD_CHAT_MAX_PATH_LENGTH).refine((path) => {
  const segments = path.split("/")
  return segments.length <= CLOUD_CHAT_MAX_PATH_SEGMENTS && segments.every(segment => cloudChatFileNameSchema.safeParse(segment).success)
}, "Expected a relative path with forward slashes and no empty, . or .. segments.")

const cloudChatFileInfoShape = {
  name: cloudChatFileNameSchema,
  path: cloudChatFilePathSchema.optional(),
  mime: z.string().max(255)
    .regex(/^[a-z0-9][a-z0-9!$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!$&^_.+-]{0,126}$/i, "Expected a MIME type without parameters or URL fragments.")
    .toLowerCase(),
}

function pathEndsWithName({ name, path }: { name: string; path?: string }): boolean {
  return path === undefined || path.slice(path.lastIndexOf("/") + 1) === name
}
const pathNameMismatch = { path: ["path"], message: "Expected the path to end with the file name." }

export const cloudChatFileInfoSchema = z.object(cloudChatFileInfoShape)
  .refine(pathEndsWithName, pathNameMismatch)
  .meta({ ref: "CloudChatFileInfo" })
export type CloudChatFileInfo = z.infer<typeof cloudChatFileInfoSchema>

export const cloudChatStoredFileInfoSchema = z.object({ name: z.string(), mime: z.unknown() })
  .transform(({ name, mime }): { name: string; mime: unknown; path?: string } => (
    name.includes("/") ? { name: name.slice(name.lastIndexOf("/") + 1), path: name, mime } : { name, mime }
  ))
  .pipe(cloudChatFileInfoSchema)

export function cloudChatStoredFileName(file: Pick<CloudChatFileInfo, "name" | "path">): string {
  return file.path ?? file.name
}

export const cloudChatFileSchema = z.strictObject({
  ...cloudChatFileInfoShape,
  data: cloudChatFileDataSchema,
}).refine(pathEndsWithName, pathNameMismatch).meta({ ref: "CloudChatFile" })
export type CloudChatFile = z.infer<typeof cloudChatFileSchema>

export const cloudChatFilesSchema = z.array(cloudChatFileSchema).max(CLOUD_CHAT_MAX_FILES).refine((files) => (
  files.reduce((bytes, file) => bytes + base64ByteLength(file.data), 0) <= CLOUD_CHAT_MAX_FILE_BYTES
), "Cloud chat attachments cannot exceed 20 MiB in total.").refine((files) => {
  const paths = files.flatMap(({ path }) => path === undefined ? [] : [path])
  return new Set(paths).size === paths.length
}, "Expected each attachment path only once.")

export const cloudChatAgentSchema = z.enum(["build", "plan"])

const cloudChatModelLabelSchema = z.string()
  .refine(label => !cloudChatUnsafeText.test(label), "Expected a label without control characters or line breaks.")
  .trim()
  .min(1)
  .max(240)

export const cloudChatVariantIdSchema = z.string().regex(/^[a-z0-9_-]{1,40}$/)

export const persistentVariantSchema = z.string().regex(/^ow_(?:persist|behavior)_[a-f0-9]{24}$/)
export const persistentModelSchema = z.strictObject({
  pin: z.string().regex(/^[a-z][a-z0-9-]{0,63}:[1-9][0-9]{0,9}:[a-f0-9]{64}$/),
  variant: persistentVariantSchema,
  behaviorId: z.string().min(1).max(64).optional(),
  label: z.string().min(1).max(90).optional(),
  description: z.string().max(512).optional(),
})
export type PersistentModel = z.infer<typeof persistentModelSchema>

export const cloudModelDisplaySchema = z.object({
  gatewayProviderId: z.string().regex(/^ipr_[0-9a-z]{26}$/).optional(),
  providerName: cloudChatModelLabelSchema.optional(),
  provider: cloudChatModelLabelSchema.optional(),
  problem: z.enum(["key_rejected", "out_of_credit", "sign_in_required"]).optional(),
  credentialOwner: z.enum(["member", "org"]).optional(),
})
export type CloudModelDisplay = z.infer<typeof cloudModelDisplaySchema>

export const chatModelStartSchema = z.object({
  source: z.enum(["personal", "team", "organization", "deployment", "fallback"]),
  locked: z.boolean().optional(),
  unavailable: z.boolean().optional(),
  skipped: z.enum(["personal", "team", "organization", "deployment"]).optional(),
})
export type ChatModelStart = z.infer<typeof chatModelStartSchema>

export const cloudChatModelSchema = cloudModelDisplaySchema.extend({
  id: cloudChatModelIdSchema,
  name: cloudChatModelLabelSchema,
  protocol: z.enum(["openai", "openai-responses", "anthropic", "google"]),
  variants: z.array(z.object({ id: cloudChatVariantIdSchema })).max(40).optional(),
  persistent: persistentModelSchema.refine(item => item.variant.startsWith("ow_persist_")).optional(),
  behaviors: z.array(persistentModelSchema.refine(item => item.variant.startsWith("ow_behavior_") && !!item.behaviorId && !!item.label)).max(32).optional(),
}).meta({ ref: "CloudChatModel" })
export type CloudChatModel = z.infer<typeof cloudChatModelSchema>

export const cloudChatComposerSchema = z.object({
  modelId: cloudChatModelIdSchema,
  start: chatModelStartSchema.optional(),
  agents: z.array(cloudChatAgentSchema).length(2).refine(agents => agents[0] === "build" && agents[1] === "plan"),
  models: z.array(cloudChatModelSchema).min(1).optional(),
}).superRefine(({ modelId, models }, ctx) => {
  if (!models) return
  const ids = new Set(models.map(model => model.id))
  if (ids.size !== models.length) {
    ctx.addIssue({ code: "custom", path: ["models"], message: "Expected unique Cloud chat model IDs." })
  }
  if (!ids.has(modelId)) {
    ctx.addIssue({ code: "custom", path: ["modelId"], message: "Expected the default model to be in the catalog." })
  }
}).meta({ ref: "CloudChatComposer" })
export type CloudChatComposer = z.infer<typeof cloudChatComposerSchema>

export const cloudChatTurnSchema = z.object({
  promptContext: z.string().min(1).max(100_000).optional(),
  prompt: z.string().min(1).max(100_000).refine((prompt) => prompt.trim() !== "", "Expected a nonempty prompt."),
  files: cloudChatFilesSchema.optional(),
  agent: cloudChatAgentSchema.optional(),
  model: z.strictObject({
    providerId: z.literal("openwork"),
    modelId: cloudChatModelIdSchema,
    variant: persistentVariantSchema.optional(),
  }).optional(),
}).meta({ ref: "CloudChatTurn" })
export type CloudChatTurn = z.infer<typeof cloudChatTurnSchema>

const cloudChatMessageIdSchema = z.string().regex(/^msg_[a-zA-Z0-9_-]{1,236}$/)
const cloudChatWithdrawnInboxIdsSchema = z.array(cloudChatMessageIdSchema).max(50)
export const cloudChatInterruptRequestSchema = z.strictObject({
  withdrawInboxIds: cloudChatWithdrawnInboxIdsSchema.refine(ids => new Set(ids).size === ids.length).optional(),
})
export const cloudChatInterruptReceiptSchema = z.strictObject({
  interrupted: z.boolean(),
  withdrawnInboxIds: cloudChatWithdrawnInboxIdsSchema,
})
export const cloudChatDeliverySchema = z.enum(["queue", "steer"])
export const cloudChatDeliveryReceiptSchema = z.union([
  z.strictObject({ queued: z.literal(true), messageId: cloudChatMessageIdSchema, position: z.number().int().positive() }),
  z.strictObject({ steered: z.literal(true), messageId: cloudChatMessageIdSchema }),
]).meta({ ref: "CloudChatDeliveryReceipt" })
export const cloudChatLiveCursorSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/)
export const cloudChatLiveReplySchema = z.strictObject({
  cursor: cloudChatLiveCursorSchema,
  reply: z.strictObject({
    messageId: cloudChatMessageIdSchema,
    text: z.string().max(32_768),
  }).nullable(),
}).meta({ ref: "CloudChatLiveReply" })
export type CloudChatLiveReply = z.infer<typeof cloudChatLiveReplySchema>

const cloudChatComputerIdSchema = z.string().min(1).max(160)
export const CLOUD_CHAT_MANAGED_COMPUTER_ID = "managed"
export const cloudChatSandboxIdSchema = z.string().regex(/^sandbox_[a-f0-9]{64}(?:_rdv_[0-9a-z]{26}|_ext)?$/)
const cloudChatBindingRevisionSchema = z.string().min(1).max(240)
const cloudConversationIdSchema = z.string().startsWith("conv_").min(6)

export const cloudConversationSchema = z.object({
  id: cloudConversationIdSchema,
  organizationId: z.string().min(1),
  createdBy: z.string().min(1),
  projectId: z.null(),
  runtimeHome: z.literal("workerd"),
  nativeSessionId: cloudChatSessionIdSchema,
  visibility: z.literal("private"),
}).meta({ ref: "CloudConversation" })
export type CloudConversation = z.infer<typeof cloudConversationSchema>

export const cloudRunSchema = z.object({
  id: z.string().startsWith("run_").min(5),
  conversationId: cloudConversationIdSchema,
  sessionId: cloudChatSessionIdSchema,
  messageId: cloudChatMessageIdSchema,
  requestedBy: z.string().min(1),
  computerId: cloudChatComputerIdSchema.nullable(),
  computerLabel: z.string().nullable(),
  bindingRevision: cloudChatBindingRevisionSchema.nullable(),
  folder: z.string().nullable(),
  modelId: cloudChatModelIdSchema.optional(),
  status: z.enum(["queued", "running", "waiting", "completed", "failed", "cancelled", "unknown"]),
  reason: z.enum(["cell_restarted", "interrupted"]).optional(),
  createdAt: z.iso.datetime(),
}).meta({ ref: "CloudRun" })
export type CloudRun = z.infer<typeof cloudRunSchema>

export const cloudChatRunsSchema = z.object({
  conversation: cloudConversationSchema,
  runs: z.array(cloudRunSchema).max(100),
}).meta({ ref: "CloudChatRuns" })
export type CloudChatRuns = z.infer<typeof cloudChatRunsSchema>

export const cloudChatComputersSchema = z.object({
  computers: z.array(z.object({
    id: cloudChatComputerIdSchema,
    label: z.string(),
    online: z.boolean(),
    folder: z.string(),
    kind: z.enum(["member_machine", "local_sandbox", "cloud_sandbox"]).optional(),
    startsWhenNeeded: z.boolean().optional(),
    workspaceFiles: z.boolean().optional(),
  })),
}).meta({ ref: "CloudChatComputers" })
export type CloudChatComputers = z.infer<typeof cloudChatComputersSchema>

export const cloudChatApprovalSchema = z.enum(["auto", "ask"])
export type CloudChatApproval = z.infer<typeof cloudChatApprovalSchema>

export const cloudChatSelectionSchema = z.strictObject({
  computerId: cloudChatComputerIdSchema.nullable(),
  revision: cloudChatBindingRevisionSchema.nullable(),
  approval: cloudChatApprovalSchema.optional(),
}).meta({ ref: "CloudChatSelection" })
export type CloudChatSelection = z.infer<typeof cloudChatSelectionSchema>

export const cloudChatBindingSchema = z.object({
  ...cloudChatSelectionSchema.shape,
  label: z.string().nullable(),
  folder: z.string().nullable(),
}).meta({ ref: "CloudChatBinding" })
export type CloudChatBinding = z.infer<typeof cloudChatBindingSchema>

export function isWebChatComputer(id: string | null | undefined) {
  return Boolean(id && /^sandbox_[a-f0-9]{64}$/.test(id))
}

export function availableWebWorkspace(computer: CloudChatComputers["computers"][number]) {
  return computer.kind === "cloud_sandbox" && computer.online && computer.folder === "/shared" && isWebChatComputer(computer.id)
}

const workspacePath = z.string().min(1).max(1024)
const workspaceBytes = z.string().max(16 * 1024 * 1024)
const workspaceRequest = { revision: cloudChatBindingRevisionSchema }
export const chatWorkspaceFileRequestSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("list"), ...workspaceRequest }),
  z.strictObject({ action: z.literal("copy"), ...workspaceRequest, messageId: cloudChatMessageIdSchema,
    index: z.number().int().min(0).max(CLOUD_CHAT_MAX_FILES - 1) }),
  z.strictObject({ action: z.literal("read"), ...workspaceRequest, path: workspacePath }),
  z.strictObject({ action: z.literal("save"), ...workspaceRequest, path: workspacePath, baseUpdatedAt: z.number().nonnegative(),
    dataBase64: z.string().max(6_666_668).base64() }),
])
export type ChatWorkspaceFileRequest = z.infer<typeof chatWorkspaceFileRequestSchema>

export const chatWorkspaceCatalogSchema = z.object({
  items: z.array(z.object({ path: workspacePath, kind: z.enum(["file", "dir"]), size: z.number(), mtimeMs: z.number(), revision: z.string() })).max(10000),
  total: z.number(), truncated: z.boolean(), incomplete: z.boolean().optional(), skippedDirectories: z.array(z.string()).optional(),
})
export const chatWorkspaceSavedSchema = z.object({
  ok: z.literal(true), path: workspacePath, bytes: z.number(), updatedAt: z.number(), revision: z.string().optional(),
})
export const chatWorkspaceFileResponseSchema = z.discriminatedUnion("action", [
  chatWorkspaceCatalogSchema.extend({ action: z.literal("list") }),
  z.object({ action: z.literal("copy"), path: workspacePath, bytes: z.number().int().nonnegative() }),
  z.object({ action: z.literal("read"), path: workspacePath, updatedAt: z.number(), dataBase64: workspaceBytes }),
  chatWorkspaceSavedSchema.extend({ action: z.literal("save") }),
])
export type ChatWorkspaceFileResponse = z.infer<typeof chatWorkspaceFileResponseSchema>

export const cloudChatSharedFileRequestSchema = z.strictObject({
  path: z.string().min(1).max(1024),
  revision: cloudChatBindingRevisionSchema,
}).meta({ ref: "CloudChatSharedFileRequest" })
export type CloudChatSharedFileRequest = z.infer<typeof cloudChatSharedFileRequestSchema>

export const cloudChatSharedFileSchema = z.object({
  path: z.string().min(1).max(2048),
  content: z.string().max(200_000),
}).meta({ ref: "CloudChatSharedFile" })
export type CloudChatSharedFile = z.infer<typeof cloudChatSharedFileSchema>

/** Organization metadata key holding the ceiling. */
export const ORGANIZATION_REMOTE_SESSION_SETTINGS_KEY = "remoteSessions"

export const organizationRemoteSessionSettingsSchema = z.object({
  access: remoteSessionAccessModeSchema,
}).meta({ ref: "OrganizationRemoteSessionSettings" })
export type OrganizationRemoteSessionSettings = z.infer<typeof organizationRemoteSessionSettingsSchema>

export const DEFAULT_ORGANIZATION_REMOTE_SESSION_SETTINGS: OrganizationRemoteSessionSettings = {
  access: DEFAULT_REMOTE_SESSION_ACCESS_MODE,
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function metadataRecord(metadata: unknown): Record<string, unknown> | null {
  if (isRecord(metadata)) return metadata
  if (typeof metadata !== "string") return null
  try {
    const parsed: unknown = JSON.parse(metadata)
    return isRecord(parsed) ? parsed : null
  } catch {
    return null
  }
}

/** Anything missing or unreadable is the narrow default, never the wide one. */
export function readOrganizationRemoteSessionSettings(metadata: unknown): OrganizationRemoteSessionSettings {
  const stored = metadataRecord(metadata)?.[ORGANIZATION_REMOTE_SESSION_SETTINGS_KEY]
  const value = isRecord(stored) ? stored.access : undefined
  const access: RemoteSessionAccessMode = value === "all" || value === "off" ? value : "created"
  return { access }
}

export function withOrganizationRemoteSessionSettings(
  metadata: Record<string, unknown> | null | undefined,
  settings: OrganizationRemoteSessionSettings,
): Record<string, unknown> {
  return { ...(metadata ?? {}), [ORGANIZATION_REMOTE_SESSION_SETTINGS_KEY]: { access: settings.access } }
}

/** `GET` and `PATCH /v1/org/remote-session-settings`. */
export const organizationRemoteSessionSettingsResponseSchema = z.object({
  settings: organizationRemoteSessionSettingsSchema,
  canEdit: z.boolean(),
  allowsAll: z.boolean().default(true),
  optIn: z.boolean().default(false),
}).meta({ ref: "OrganizationRemoteSessionSettingsResponse" })
export type OrganizationRemoteSessionSettingsResponse = z.infer<typeof organizationRemoteSessionSettingsResponseSchema>

const idSchema = z.string().trim().min(1).max(240)
const timestampSchema = z.string().datetime({ offset: true })

/** One of the member's own computers that can run or reach sessions. */
export const memberSessionComputerSchema = z.object({
  computerId: z.string().max(160),
  label: z.string().max(240),
  platform: z.enum(["darwin", "win32", "linux"]).nullable(),
  online: z.boolean(),
  lastSeenAt: timestampSchema.nullable(),
  supportsAccess: z.boolean(),
  registered: z.boolean().optional(),
  access: remoteSessionAccessModeSchema,
  chosen: z.boolean().default(true),
  effectiveAccess: remoteSessionAccessModeSchema,
  sessionsUpdatedAt: timestampSchema.nullable(),
}).meta({ ref: "MemberSessionComputer" })
export type MemberSessionComputer = z.infer<typeof memberSessionComputerSchema>

/**
 * How the caller can act on a session right now.
 * - `reachable`: read it, send a follow-up, stop it, answer what it waits on.
 * - `connecting`: a start or attach is queued for the computer.
 * - `attachable`: started on the computer; attach first, then it is reachable.
 */
export const memberSessionReachSchema = z.enum(["reachable", "connecting", "attachable"])
export type MemberSessionReach = z.infer<typeof memberSessionReachSchema>

/** `unknown`: the computer listed the session but has not reported how it is doing. */
export const memberSessionStateSchema = z.enum(["starting", "running", "waiting", "idle", "error", "unknown"])
export type MemberSessionState = z.infer<typeof memberSessionStateSchema>

export const memberSessionSchema = z.object({
  key: z.string().max(700),
  computerId: z.string().max(160).nullable(),
  computerLabel: z.string().max(240).nullable(),
  workspaceId: idSchema.nullable(),
  workspaceName: z.string().max(120).nullable(),
  sessionId: idSchema.nullable(),
  title: z.string().max(240).nullable(),
  origin: z.enum(["remote", "local"]),
  reach: memberSessionReachSchema,
  commandId: z.string().max(160).nullable(),
  state: memberSessionStateSchema,
  waitingFor: remoteSessionWaitingForSchema.nullable(),
  pending: remoteSessionPendingSummarySchema.nullable(),
  latestStep: z.string().max(240).nullable(),
  updatedAt: timestampSchema.nullable(),
}).meta({ ref: "MemberSession" })
export type MemberSession = z.infer<typeof memberSessionSchema>

export const MEMBER_SESSION_LIST_LIMIT = 200

/** `GET /v1/sessions`: the member's own sessions across their computers, newest first. */
export const memberSessionListResponseSchema = z.object({
  ceiling: remoteSessionAccessModeSchema,
  optIn: z.boolean().default(false),
  computers: z.array(memberSessionComputerSchema),
  sessions: z.array(memberSessionSchema).max(MEMBER_SESSION_LIST_LIMIT),
}).meta({ ref: "MemberSessionListResponse" })
export type MemberSessionListResponse = z.infer<typeof memberSessionListResponseSchema>

/** `POST /v1/remote-sessions/attach` and `remote-session:attach`. */
export const remoteSessionAttachRequestSchema = z.object({
  computerId: z.string().trim().min(1).max(160),
  workspaceId: idSchema,
  sessionId: idSchema,
  originSessionId: idSchema.optional(),
  originWorkspaceId: idSchema.optional(),
})
export type RemoteSessionAttachRequest = z.infer<typeof remoteSessionAttachRequestSchema>

export const remoteSessionAttachResponseSchema = z.object({
  target: z.literal("desktop"),
  state: z.enum(["queued", "attached"]),
  commandId: z.string().max(160),
  computerId: z.string().max(160),
  workspaceId: idSchema,
  sessionId: idSchema,
  expiresAt: timestampSchema.nullable(),
}).meta({ ref: "RemoteSessionAttachResponse" })
export type RemoteSessionAttachResponse = z.infer<typeof remoteSessionAttachResponseSchema>

/**
 * Why an attach was refused. Every code is final for the same request except
 * `desktop_offline`, which clears when the computer reconnects.
 */
export const REMOTE_SESSION_ATTACH_ERROR_CODES = [
  "feature_disabled",
  "unknown_computer",
  "desktop_offline",
  "desktop_update_required",
  "session_access_denied",
  "session_unavailable",
] as const
export type RemoteSessionAttachErrorCode = (typeof REMOTE_SESSION_ATTACH_ERROR_CODES)[number]

/**
 * What a caller is told, with HTTP 409 and not retryable, when the computer
 * takes nothing from other devices: its owner chose `off`, has not chosen yet
 * under the organization's opt-in, or the organization's ceiling is `off`.
 */
export const REMOTE_ACCESS_OFF_ERROR = "remote_access_off"

export const boundRemoteSessionSchema = z.object({
  threadKey: z.string().max(280),
  commandId: z.string().max(160),
  parentSessionId: idSchema.nullable(),
  parentWorkspaceId: idSchema.nullable(),
  title: z.string().max(240),
  prompt: z.string().max(1000).nullable(),
  target: z.enum(["cloud", "desktop"]),
  status: remoteSessionThreadStatusSchema,
  activeSince: z.number().int().min(0),
  updatedAt: z.number().int().min(0),
  tailUpdatedAt: z.number().int().min(0).nullable(),
}).meta({ ref: "BoundRemoteSession" })
export type BoundRemoteSession = z.infer<typeof boundRemoteSessionSchema>

export const boundRemoteSessionsResponseSchema = z.object({
  sessions: z.array(boundRemoteSessionSchema).max(100),
}).meta({ ref: "BoundRemoteSessionsResponse" })
export type BoundRemoteSessionsResponse = z.infer<typeof boundRemoteSessionsResponseSchema>

export const remoteSessionTailResponseSchema = z.object({
  threadKey: z.string().max(280),
  tail: remoteSessionReadResultSchema.nullable(),
  updatedAt: z.number().int().min(0).nullable(),
  expiresAt: z.number().int().min(0).nullable(),
}).meta({ ref: "RemoteSessionTailResponse" })
export type RemoteSessionTailResponse = z.infer<typeof remoteSessionTailResponseSchema>

export const remoteSessionStreamSnapshotEventSchema = z.object({
  type: z.literal("snapshot"),
  sessions: z.array(boundRemoteSessionSchema).max(100),
})
export type RemoteSessionStreamSnapshotEvent = z.infer<typeof remoteSessionStreamSnapshotEventSchema>

export const remoteSessionStreamUpdateEventSchema = z.object({
  type: z.literal("update"),
  sessions: z.array(boundRemoteSessionSchema).max(100),
  tails: z.record(z.string(), remoteSessionReadResultSchema).optional(),
})
export type RemoteSessionStreamUpdateEvent = z.infer<typeof remoteSessionStreamUpdateEventSchema>
