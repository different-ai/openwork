import type { Hono } from "hono"
import type { MiddlewareHandler } from "hono"
import { bodyLimit } from "hono/body-limit"
import { contextStorage, getContext } from "hono/context-storage"
import { describeRoute } from "hono-openapi"
import { z } from "zod"
import type { DenTypeId } from "@openwork-ee/utils/typeid"
import { env } from "../../env.js"
import { requireFeature } from "../../features.js"
import { cloudTransportRoute, jsonValidator, orgMemberRoute, paramValidator, queryValidator } from "../../middleware/index.js"
import { invalidRequestSchema, jsonResponse, unauthorizedSchema } from "../../openapi.js"
import { getValidAccessToken } from "../../capability-sources/generic-oauth.js"
import { InvalidEventTranscriptError, readMicrosoftEventTranscript } from "../../capability-sources/microsoft-event-transcript.js"
import { isGraphTranscriptAccessDisabled, microsoftGraphErrorCodes, MicrosoftGraphTranscriptListIncompleteError, TRANSCRIPT_PAGE_MAX_CHARACTERS, DEFAULT_GRAPH_BASE_URL, MICROSOFT_MAIL_ATTACHMENT_MAX_BYTES, MicrosoftGraphClient, MicrosoftGraphPageTokenError, type Microsoft365CalendarEvent } from "../../capability-sources/microsoft-graph.js"
import { microsoftGraphPageTokens } from "../../capability-sources/microsoft-graph-page-token.js"
import { getOrgOAuthClient } from "../../capability-sources/oauth-credentials.js"
import { listNativeProviderUsableEntries, nativeProviderConnectionPolicyError, resolveDefaultNativeProviderCredentialId, type NativeProviderPolicyError } from "../../capability-sources/native-provider-connections.js"
import { clientSelectedFeatures, getNativeOAuthProvider, providerScopesSatisfy } from "../../capability-sources/provider-registry.js"
import { listTeamsForMember } from "../../orgs.js"
import { INTERNAL_CAPABILITY_CONNECTOR_HEADER, readInternalCapabilityConnectorId } from "../../session.js"
import type { OrgRouteVariables } from "./shared.js"
import {
  driveIdSchema,
  driveItemNameSchema,
  driveItemSchema,
  emailAddressSchema,
  graphError,
  graphErrorStatus,
  graphItemIdSchema,
  mailMessageSchema,
  mailMessageSummarySchema,
  needsConnectionSchema,
  pageTokenSchema,
  pagingDescription,
  pagingResponseFields,
  upstreamErrorSchema,
  type Microsoft365Access,
  type Microsoft365Identity,
} from "./microsoft-365-shared.js"
import { registerMicrosoftCollaborationRoutes } from "./microsoft-collaboration.js"
import { registerMicrosoftDriveFileRoutes, type MicrosoftDriveFileRouteOptions } from "./microsoft-drive-files.js"
import { registerMicrosoftGraphResourceRoutes } from "./microsoft-graph-resource-routes.js"
import { registerMicrosoftDocumentRoutes } from "./microsoft-documents.js"
import { registerTeamsMessageReadRoutes } from "./teams-message-read.js"
import { registerTeamsMessageSearchRoutes } from "./teams-message-search.js"
import { registerTeamsMessageSendRoutes } from "./teams-message-send.js"

const FILE_WRITE_FEATURES: readonly string[] = ["filesWrite", "filesFull"]

const CONNECT_MICROSOFT_ACCOUNT_MESSAGE = "Connect your Microsoft work account first: open Settings > Connect and use Connect your account on the Microsoft 365 row, or connect from the OpenWork Cloud dashboard."

const mailMessagesQuerySchema = z.object({
  pageToken: pageTokenSchema,
  search: z.string().trim().min(1).max(1_000).optional().describe("Optional Outlook message search text."),
  maxResults: z.coerce.number().int().min(1).max(25).default(10).describe("Maximum messages to return, capped at 25."),
})

const mailMessageParamSchema = z.object({
  messageId: graphItemIdSchema.describe("Microsoft Graph message id."),
})

const mailMessagesResponseSchema = z.object({
  ...pagingResponseFields,
  ok: z.literal(true),
  messages: z.array(mailMessageSummarySchema),
}).meta({ ref: "Microsoft365MailMessagesResponse" })

const mailMessageResponseSchema = z.object({
  ok: z.literal(true),
  message: mailMessageSchema,
}).meta({ ref: "Microsoft365MailMessageResponse" })

const bodyContentTypeSchema = z.enum(["text", "html"]).default("text")
  .describe("How Outlook stores body: text (default) or html. Use html for links, line breaks, tables, or an HTML signature; markup sent as text shows as literal tags.")

const mailDraftBodySchema = z.object({
  to: z.array(z.string().email()).min(1).max(50),
  cc: z.array(z.string().email()).max(50).optional(),
  bcc: z.array(z.string().email()).max(50).optional(),
  subject: z.string().trim().min(1).max(998),
  body: z.string().max(200_000),
  bodyContentType: bodyContentTypeSchema,
}).strict().meta({ ref: "Microsoft365MailDraftBody" })

const mailDraftResponseSchema = z.object({
  ok: z.literal(true),
  draft: mailMessageSchema,
}).meta({ ref: "Microsoft365MailDraftResponse" })

const mailSendBodySchema = z.object({
  confirmSend: z.literal(true).describe("Must be true only after the user explicitly requests sending this existing draft. Creating or reviewing a draft is not send authorization."),
}).strict().meta({ ref: "Microsoft365MailSendBody" })

const mailSendResponseSchema = z.object({
  ok: z.literal(true),
  draftId: z.string(),
  status: z.literal("accepted").describe("Graph accepted the send request. This is not confirmation of delivery."),
}).meta({ ref: "Microsoft365MailSendResponse" })

const mailReplyDraftBodySchema = z.object({
  comment: z.string().trim().min(1).max(20_000).describe("Reply text to save in a draft for user review; this does not send mail."),
  bodyContentType: bodyContentTypeSchema,
}).strict().meta({ ref: "Microsoft365MailReplyDraftBody" })

const MAIL_DRAFT_UPLOAD_MAX_FILES = 10
const MAIL_DRAFT_UPLOAD_MAX_BYTES = 4 * 1024 * 1024
const MAIL_DRAFT_UPLOAD_BODY_MAX_BYTES = MAIL_DRAFT_UPLOAD_MAX_BYTES + (256 * 1024)
const MIME_TYPE = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+\/[!#$%&'*+.^_`|~0-9A-Za-z-]+$/

const mailAttachmentSchema = z.object({
  id: z.string(),
  name: z.string(),
  contentType: z.string(),
  size: z.number().nullable(),
  isInline: z.boolean().describe("Shown inside the message body, such as a signature image, rather than as a separate file."),
  kind: z.enum(["file", "item", "reference", "unknown"]).describe("Only file attachments have bytes to download; item is an attached Outlook item and reference a link to a cloud file."),
}).meta({ ref: "Microsoft365MailAttachment" })

const mailAttachmentsResponseSchema = z.object({
  ok: z.literal(true),
  attachments: z.array(mailAttachmentSchema),
}).meta({ ref: "Microsoft365MailAttachmentsResponse" })

const mailAttachmentParamSchema = z.object({
  messageId: graphItemIdSchema.describe("Microsoft Graph message id."),
  attachmentId: graphItemIdSchema.describe("Attachment id from the mail-attachments capability."),
})

const mailAttachmentResponseSchema = z.object({
  ok: z.literal(true),
  attachment: mailAttachmentSchema.extend({
    contentBase64: z.string().nullable().describe("Standard base64-encoded file bytes; decode locally to reconstruct the file."),
    contentUnavailableReason: z.enum(["not_a_file", "file_too_large"]).nullable(),
  }),
}).meta({ ref: "Microsoft365MailAttachmentResponse" })

const connectionIdSchema = z.string().regex(/^(microsoft-365|emc_[A-Za-z0-9]+)$/).optional()

const mailDraftUploadPayloadSchema = z.union([
  mailDraftBodySchema.extend({ connectionId: connectionIdSchema }).strict(),
  z.object({ replyToMessageId: graphItemIdSchema, comment: mailReplyDraftBodySchema.shape.comment, bodyContentType: bodyContentTypeSchema, connectionId: connectionIdSchema }).strict(),
])

const mailDraftUploadResponseSchema = z.object({
  ok: z.literal(true),
  draft: mailMessageSchema,
  attachments: z.array(z.object({ name: z.string(), contentType: z.string(), size: z.number().int().nonnegative() })),
}).meta({ ref: "Microsoft365MailDraftWithAttachmentsResponse" })

const mailMessageUpdateBodySchema = z.object({
  isRead: z.boolean().optional(),
  categories: z.array(z.string().trim().min(1).max(255)).max(25).optional()
    .describe("Replace the message's categories with this list; an empty list clears them."),
}).strict().refine((value) => value.isRead !== undefined || value.categories !== undefined, "Provide isRead or categories.")
  .meta({ ref: "Microsoft365MailMessageUpdateBody" })

const mailMessageMoveBodySchema = z.object({
  destination: z.enum(["archive", "deleteditems", "inbox"]).describe("Named folder in the caller's mailbox. deleteditems moves to trash, never permanently deletes."),
  confirmTrash: z.literal(true).optional().describe("Required when destination is deleteditems. Set true only when the user explicitly requested moving this message to trash."),
}).strict().refine((value) => value.destination !== "deleteditems" || value.confirmTrash === true, {
  message: "Moving a message to deleteditems requires confirmTrash: true.", path: ["confirmTrash"],
}).meta({ ref: "Microsoft365MailMessageMoveBody" })

const calendarEventsQuerySchema = z.object({
  pageToken: pageTokenSchema,
  timeMin: z.string().datetime().describe("Inclusive lower bound for event start time."),
  timeMax: z.string().datetime().describe("Exclusive upper bound for event start time."),
  maxResults: z.coerce.number().int().min(1).max(100).default(25).describe("Maximum events to return, capped at 100."),
})

const calendarEventSchema = z.object({
  id: z.string(),
  subject: z.string(),
  preview: z.string(),
  start: z.string(),
  startTimeZone: z.string(),
  end: z.string(),
  endTimeZone: z.string(),
  isAllDay: z.boolean(),
  location: z.string(),
  organizer: emailAddressSchema.nullable(),
  attendees: z.array(emailAddressSchema),
  webLink: z.string(),
  onlineMeetingUrl: z.string().nullable(),
}).meta({ ref: "Microsoft365CalendarEvent" })

const calendarEventsResponseSchema = z.object({
  ...pagingResponseFields,
  ok: z.literal(true),
  events: z.array(calendarEventSchema),
}).meta({ ref: "Microsoft365CalendarEventsResponse" })

const onlineMeetingFields = {
  isOnlineMeeting: z.boolean().optional().describe("true makes this a Teams meeting with a join link in the invitation. Do not put \"Microsoft Teams Meeting\" in location instead; that is only text."),
  onlineMeetingProvider: z.enum(["teamsForBusiness", "skypeForBusiness", "skypeForConsumer"]).optional().describe("Online meeting service; teamsForBusiness when omitted. Only with isOnlineMeeting: true."),
}
const providerNeedsMeeting = {
  check: (value: { isOnlineMeeting?: boolean; onlineMeetingProvider?: string }) => value.onlineMeetingProvider === undefined || value.isOnlineMeeting === true,
  issue: { message: "onlineMeetingProvider needs isOnlineMeeting: true.", path: ["onlineMeetingProvider"] },
}

const calendarEventBodySchema = z.object({
  subject: z.string().trim().min(1).max(255),
  body: z.string().max(20_000).optional(),
  bodyContentType: bodyContentTypeSchema,
  start: z.string().datetime(),
  end: z.string().datetime(),
  timeZone: z.string().trim().min(1).max(100).default("UTC"),
  location: z.string().trim().max(255).optional(),
  attendees: z.array(z.string().email()).max(100).optional(),
  confirmNotifications: z.literal(true).optional().describe("Required when attendees are listed. Set true only when the user explicitly asked to invite them; Microsoft emails each attendee an invitation."),
  ...onlineMeetingFields,
}).strict().refine((value) => Date.parse(value.end) > Date.parse(value.start), {
  message: "end must be after start",
  path: ["end"],
}).refine((value) => !value.attendees?.length || value.confirmNotifications === true, {
  message: "Inviting attendees requires confirmNotifications: true.",
  path: ["confirmNotifications"],
}).refine(providerNeedsMeeting.check, providerNeedsMeeting.issue).meta({ ref: "Microsoft365CalendarEventBody" })

const calendarEventResponseSchema = z.object({
  ok: z.literal(true),
  event: calendarEventSchema,
  warning: z.string().optional().describe("Present when a Teams meeting was asked for but Microsoft returned no join link. The event exists; do not create it again."),
}).meta({ ref: "Microsoft365CalendarEventResponse" })

function calendarEventResult(input: { isOnlineMeeting?: boolean }, event: Microsoft365CalendarEvent) {
  if (input.isOnlineMeeting !== true || event.onlineMeetingUrl) return { ok: true as const, event }
  return {
    ok: true as const, event,
    warning: "The event was saved, but Microsoft did not return a Teams join link. The organization may not allow Teams meetings in Outlook, or the account has no Teams license. Tell the user to open the event in Outlook and turn on Teams meeting; do not create the event again.",
  }
}

const calendarEventParamSchema = z.object({ eventId: graphItemIdSchema })
const TRANSCRIPTS_OFF_MESSAGE = "A Microsoft Teams administrator has turned off Microsoft Graph access to meeting transcripts for this organization. Trying again will not help until they turn it back on in the Teams admin center."

const GRAPH_STATUS_HINTS: Record<number, string> = {
  403: " The member may not be on the meeting invitation, or an Entra administrator has not granted consent for meeting transcripts.",
  404: " Microsoft has no such meeting or transcript for this member; it may have expired or not come from a calendar event.",
  429: " Microsoft is limiting requests; wait before trying again.",
}

function transcriptGraphError(error: unknown): z.infer<typeof upstreamErrorSchema> {
  if (isGraphTranscriptAccessDisabled(error)) return { error: "microsoft_graph_error", message: TRANSCRIPTS_OFF_MESSAGE, retryable: false }
  if (error instanceof MicrosoftGraphTranscriptListIncompleteError) return { error: "microsoft_graph_error", message: error.message, retryable: false }
  const codes = microsoftGraphErrorCodes(error)
  if (!codes) return { error: "microsoft_graph_error", message: "Microsoft Graph request failed." }
  const reason = [codes.code, codes.innerCode].filter(Boolean).join(", ")
  return {
    error: "microsoft_graph_error",
    message: `Microsoft Graph refused the Teams meeting request: ${codes.status}${reason ? ` ${reason}` : ""}.${GRAPH_STATUS_HINTS[codes.status] ?? ""}`,
  }
}

const calendarEventTranscriptQuerySchema = z.object({
  transcriptId: graphItemIdSchema.optional().describe("Choose a transcriptId from this event's candidates or keep it when paging a chosen transcript."),
  pageToken: z.string().regex(/^\d{1,8}$/).optional().describe("nextPageToken from the previous page of the same transcript."),
  maxCharacters: z.coerce.number().int().min(1_000).max(TRANSCRIPT_PAGE_MAX_CHARACTERS).default(15_000).describe("Most characters to return; a page ends on a whole cue when it can."),
})

const transcriptEventSchema = z.object({ id: z.string(), subject: z.string(), start: z.iso.datetime(), end: z.iso.datetime() })
  .meta({ ref: "Microsoft365TranscriptCalendarEvent" })
const transcriptCandidateFields = { id: z.string(), createdDateTime: z.string(), endDateTime: z.string() }
const transcriptCandidateSchema = z.object(transcriptCandidateFields).meta({ ref: "Microsoft365CalendarEventTranscriptCandidate" })
const transcriptPageSchema = z.object({
  ...transcriptCandidateFields,
  format: z.enum(["vtt", "text"]),
  speakerAttribution: z.boolean(),
  content: z.string(),
  totalCharacters: z.number().int(),
  nextPageToken: z.string().nullable().describe("Pass as pageToken for the next page; null on the last page."),
  contentUnavailableReason: z.literal("transcript_too_large").nullable(),
}).meta({ ref: "Microsoft365CalendarEventTranscriptPage" })
const transcriptResultSchema = z.object({ ok: z.literal(true), event: transcriptEventSchema })
const transcriptMessageSchema = transcriptResultSchema.extend({ message: z.string() })
const calendarEventTranscriptResponseSchema = z.discriminatedUnion("status", [
  transcriptResultSchema.extend({ status: z.literal("transcript"), transcript: transcriptPageSchema }).meta({ ref: "Microsoft365CalendarEventTranscriptFound" }),
  transcriptMessageSchema.extend({ status: z.literal("choose_transcript"), candidates: z.array(transcriptCandidateSchema) }).meta({ ref: "Microsoft365CalendarEventTranscriptChoice" }),
  transcriptMessageSchema.extend({ status: z.literal("no_transcript"), reason: z.enum(["meeting_not_found", "no_transcript_for_event"]) }).meta({ ref: "Microsoft365CalendarEventTranscriptUnavailable" }),
  transcriptMessageSchema.extend({ status: z.literal("not_teams_meeting"), retryable: z.literal(false) }).meta({ ref: "Microsoft365CalendarEventTranscriptNotTeamsMeeting" }),
  transcriptMessageSchema.extend({ status: z.literal("recurring_series"), retryable: z.literal(false) }).meta({ ref: "Microsoft365CalendarEventTranscriptRecurringSeries" }),
]).meta({ ref: "Microsoft365CalendarEventTranscriptResponse" })

const calendarEventUpdateBodySchema = z.object({
  confirmNotifications: z.literal(true).describe("The user explicitly authorized this update and potential attendee email notifications from Microsoft Graph."),
  subject: z.string().trim().min(1).max(255).optional(),
  body: z.string().max(20_000).optional(),
  bodyContentType: z.enum(["text", "html"]).optional().describe("How Outlook stores body: text (default) or html. Only allowed together with body."),
  start: z.string().max(40).datetime().optional().describe("New UTC start, with Z suffix. Rescheduling requires both start and end."),
  end: z.string().max(40).datetime().optional().describe("New UTC end, with Z suffix."),
  location: z.string().trim().max(255).optional(),
  isOnlineMeeting: z.literal(true).optional().describe("true adds a Teams meeting and join link to this event. Microsoft cannot remove one again through this field."),
  onlineMeetingProvider: onlineMeetingFields.onlineMeetingProvider,
}).strict()
  .refine(({ confirmNotifications: _confirmation, ...fields }) => Object.values(fields).some((entry) => entry !== undefined), "Provide at least one event field.")
  .refine((value) => (value.start === undefined && value.end === undefined)
    || (value.start !== undefined && value.end !== undefined && Date.parse(value.end) > Date.parse(value.start)),
  "Rescheduling requires both start and end, with end after start.")
  .refine((value) => value.bodyContentType === undefined || value.body !== undefined, {
    message: "bodyContentType needs body.",
    path: ["bodyContentType"],
  })
  .refine(providerNeedsMeeting.check, providerNeedsMeeting.issue)
  .meta({ ref: "Microsoft365CalendarEventUpdateBody" })

const calendarCancelBodySchema = z.object({
  confirmCancel: z.literal(true).describe("The user explicitly requested cancellation, including attendee notifications."),
  comment: z.string().max(20_000).optional(),
}).strict().meta({ ref: "Microsoft365CalendarCancelBody" })

const calendarDeleteBodySchema = z.object({
  confirmDelete: z.literal(true).describe("The user explicitly requested deleting this event; organizer deletion can notify attendees."),
}).strict().meta({ ref: "Microsoft365CalendarDeleteBody" })

const calendarCancelResponseSchema = z.object({
  ok: z.literal(true), eventId: z.string(), status: z.literal("accepted"),
}).meta({ ref: "Microsoft365CalendarCancelResponse" })
const calendarDeleteResponseSchema = z.object({
  ok: z.literal(true), eventId: z.string(), status: z.literal("deleted"),
}).meta({ ref: "Microsoft365CalendarDeleteResponse" })

const driveFilesQuerySchema = z.object({
  query: z.string().trim().min(1).max(500).describe("Text to search in file names and content."),
  maxResults: z.coerce.number().int().min(1).max(25).default(10).describe("Maximum files to return, capped at 25."),
  pageToken: pageTokenSchema,
})

const driveFileParamSchema = z.object({
  itemId: graphItemIdSchema.describe("Microsoft Graph drive item id."),
})

const driveRefQuerySchema = z.object({ driveId: driveIdSchema.optional() })

const driveFilesResponseSchema = z.object({
  ok: z.literal(true),
  files: z.array(driveItemSchema),
  scope: z.enum(["all", "myDrive"]).describe("all: every OneDrive and SharePoint file the member can open; myDrive: only their own OneDrive, because the connection lacks the all-files permission."),
  ...pagingResponseFields,
}).meta({ ref: "Microsoft365DriveFilesResponse" })

const driveFileResponseSchema = z.object({
  ok: z.literal(true),
  file: driveItemSchema.extend({
    content: z.string().nullable(),
    contentBase64: z.string().nullable().describe("Standard base64-encoded file bytes for binary files; decode locally."),
    encoding: z.enum(["text", "base64", "none"]),
    contentType: z.string().nullable(),
    truncated: z.boolean(),
    contentUnavailableReason: z.enum(["folder", "file_too_large"]).nullable(),
  }),
}).meta({ ref: "Microsoft365DriveFileResponse" })

const driveFileWriteBodySchema = z.object({
  driveId: driveIdSchema.optional(),
  path: z.string().trim().min(1).max(512)
    .refine((value) => !value.split("/").some((segment) => segment === "." || segment === ".."), "path cannot contain . or .. segments"),
  content: z.string().max(200_000),
}).meta({ ref: "Microsoft365DriveFileWriteBody" })

const driveFileWriteResponseSchema = z.object({
  ok: z.literal(true),
  file: driveItemSchema,
}).meta({ ref: "Microsoft365DriveFileWriteResponse" })

const driveItemUpdateBodySchema = z.object({
  driveId: driveIdSchema.optional(),
  name: driveItemNameSchema.optional(),
  parentId: graphItemIdSchema.optional().describe("Destination folder id within the item's same drive; cross-drive moves are not supported."),
}).strict().refine((value) => value.name !== undefined || value.parentId !== undefined, "Provide name or parentId.")
  .meta({ ref: "Microsoft365DriveItemUpdateBody" })
const driveFolderBodySchema = z.object({
  driveId: driveIdSchema.optional(),
  parentId: graphItemIdSchema.describe("Existing parent folder id in that drive."),
  name: driveItemNameSchema,
}).strict().meta({ ref: "Microsoft365DriveFolderBody" })

const teamsChatsQuerySchema = z.object({
  pageToken: pageTokenSchema,
  maxResults: z.coerce.number().int().min(1).max(50).default(20),
})

const teamsChatParamSchema = z.object({
  chatId: z.string().trim().min(1).max(1_024),
})

const teamsMessagesQuerySchema = z.object({
  pageToken: pageTokenSchema,
  maxResults: z.coerce.number().int().min(1).max(50).default(20),
})

const teamsMessageBodySchema = z.object({
  content: z.string().trim().min(1).max(20_000),
  confirmSend: z.literal(true).describe("Must be true only after the user explicitly asked to send this message to this chat. Finding the chat or drafting the text is not send authorization."),
}).meta({ ref: "Microsoft365TeamsMessageBody" })

const teamsChatSchema = z.object({
  id: z.string(),
  topic: z.string(),
  chatType: z.string(),
  webUrl: z.string(),
  lastUpdatedDateTime: z.string(),
}).meta({ ref: "Microsoft365TeamsChat" })

const teamsMessageSchema = z.object({
  id: z.string(),
  createdDateTime: z.string(),
  content: z.string(),
  from: emailAddressSchema.nullable(),
  webUrl: z.string(),
}).meta({ ref: "Microsoft365TeamsMessage" })

const teamsChatsResponseSchema = z.object({
  ...pagingResponseFields,
  ok: z.literal(true),
  chats: z.array(teamsChatSchema),
}).meta({ ref: "Microsoft365TeamsChatsResponse" })

const teamsMessagesResponseSchema = z.object({
  ...pagingResponseFields,
  ok: z.literal(true),
  messages: z.array(teamsMessageSchema),
}).meta({ ref: "Microsoft365TeamsMessagesResponse" })

const teamsMessageResponseSchema = z.object({
  ok: z.literal(true),
  message: teamsMessageSchema,
}).meta({ ref: "Microsoft365TeamsMessageResponse" })

export type Microsoft365AccessToken =
  | { kind: "ok"; accessToken: string; scopes: string[] | null; enabledFeatures: string[]; graphBaseUrl?: string }
  | { kind: "needs_connection"; message: string }
  | { kind: "microsoft_graph_error"; message: string }
  | NativeProviderPolicyError

export type Microsoft365AccessTokenResolver = (input: Microsoft365Identity) => Promise<Microsoft365AccessToken>

export type Microsoft365RouteOptions = {
  graphBaseUrl?: string
  fetch?: typeof fetch
  resolveAccessToken?: Microsoft365AccessTokenResolver
  memberRoute?: MiddlewareHandler<{ Variables: OrgRouteVariables }>
  transportRoute?: MicrosoftDriveFileRouteOptions["transportRoute"]
  transportReadRoute?: MicrosoftDriveFileRouteOptions["transportReadRoute"]
}

async function defaultAccessTokenResolver({ connectionId, ...input }: Microsoft365Identity): Promise<Microsoft365AccessToken> {
  const provider = getNativeOAuthProvider("microsoft-365")
  if (!provider) {
    return { kind: "microsoft_graph_error", message: "microsoft-365 provider is not registered." }
  }
  const headers = getContext().req.raw.headers
  const requestedConnectorId = connectionId !== undefined ? connectionId : readInternalCapabilityConnectorId(headers)
  if (connectionId === undefined && headers.has(INTERNAL_CAPABILITY_CONNECTOR_HEADER) && !requestedConnectorId) {
    return { kind: "needs_connection", message: CONNECT_MICROSOFT_ACCOUNT_MESSAGE }
  }
  const memberTeams = await listTeamsForMember({ organizationId: input.organizationId, memberId: input.orgMembershipId })
  const teamIds = memberTeams.map((team) => team.id)
  let credentialProviderId: string | null
  if (requestedConnectorId) {
    const entries = await listNativeProviderUsableEntries({ ...input, teamIds })
    const selected = entries.find((entry) => entry.id === requestedConnectorId)
    credentialProviderId = selected?.nativeProviderKey === provider.providerId ? selected.id : null
  } else {
    credentialProviderId = await resolveDefaultNativeProviderCredentialId({ ...input, nativeProviderKey: provider.providerId, teamIds })
  }
  if (!credentialProviderId) {
    return await nativeProviderConnectionPolicyError(input.organizationId)
      ?? { kind: "needs_connection", message: CONNECT_MICROSOFT_ACCOUNT_MESSAGE }
  }
  const client = await getOrgOAuthClient(input.organizationId, credentialProviderId)
  if (!client) {
    return { kind: "needs_connection", message: CONNECT_MICROSOFT_ACCOUNT_MESSAGE }
  }
  if (client.sandboxEndpoints?.status === "unavailable") {
    return { kind: "needs_connection", message: client.sandboxEndpoints.message }
  }
  let token: Awaited<ReturnType<typeof getValidAccessToken>>
  try {
    token = await getValidAccessToken({ provider, credentialProviderId, ...input })
  } catch (error) {
    return { kind: "microsoft_graph_error", message: error instanceof Error ? error.message : "Microsoft OAuth token refresh failed." }
  }
  if ("error" in token) {
    return { kind: "needs_connection", message: CONNECT_MICROSOFT_ACCOUNT_MESSAGE }
  }
  return {
    kind: "ok",
    accessToken: token.accessToken,
    scopes: token.account.scopes,
    enabledFeatures: clientSelectedFeatures(provider, client.extra),
    ...(client.sandboxEndpoints?.status === "ready" ? { graphBaseUrl: client.sandboxEndpoints.graphBaseUrl } : {}),
  }
}

function featureEnabled(token: Extract<Microsoft365AccessToken, { kind: "ok" }>, features: readonly string[]): boolean {
  return features.some((feature) => token.enabledFeatures.includes(feature))
}

function featureGranted(token: Extract<Microsoft365AccessToken, { kind: "ok" }>, features: readonly string[]): boolean {
  if (!token.scopes || token.scopes.length === 0) return false
  const provider = getNativeOAuthProvider("microsoft-365")
  if (!provider) return false
  return features.some((feature) => {
    if (!token.enabledFeatures.includes(feature)) return false
    const requiredScopes = provider.optionalFeatures?.[feature]
    if (!requiredScopes || requiredScopes.length === 0) return false
    return requiredScopes.every((scope) => providerScopesSatisfy(provider, token.scopes, scope))
  })
}

function missingPermissionMessage(label: string): string {
  return `Your connected Microsoft account is missing the ${label} permission. An admin can enable it on the Microsoft 365 connector in OpenWork Cloud -> Connectors; then reconnect your account.`
}

function disabledFeatureMessage(label: string): string {
  return `The workspace administrator has disabled ${label} for the Microsoft 365 connection.`
}

function describeMutation(operationId: string, summary: string, description: string, responseSchema: z.ZodType) {
  return describeRoute({
    "x-mcp": true,
    operationId,
    tags: ["Capability Sources"],
    summary,
    description: `${description} Uses only the calling member's delegated Microsoft 365 connection. Never automatically retry a mutation after a timeout, cancellation, or ambiguous response; inspect current state first.`,
    responses: {
      200: jsonResponse("Microsoft Graph mutation receipt returned.", responseSchema),
      401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
      409: jsonResponse("The selected feature or delegated permission is missing.", needsConnectionSchema),
      413: jsonResponse("Request body exceeds 1 MiB.", z.object({ error: z.literal("invalid_request"), message: z.string() })),
      502: jsonResponse("Microsoft Graph rejected the request or the outcome is unknown.", upstreamErrorSchema),
    },
  })
}

export function registerMicrosoft365Routes<T extends { Variables: OrgRouteVariables }>(
  app: Hono<T>,
  options: Microsoft365RouteOptions = {},
) {
  app.use("/v1/capabilities/microsoft-365/*", contextStorage())
  app.use("/v1/documents/microsoft-365/*", contextStorage())
  const resolveAccessToken = options.resolveAccessToken ?? defaultAccessTokenResolver
  const orgMemberRouteMiddleware = options.memberRoute ?? orgMemberRoute()
  const boundedMutationBody = bodyLimit({
    maxSize: 1024 * 1024,
    onError: (c) => c.json({ error: "invalid_request", message: "Request exceeds 1 MiB." }, 413),
  })

  function graphClient(token: Extract<Microsoft365AccessToken, { kind: "ok" }>, signal?: AbortSignal, timeoutMs?: number, ownDriveOnly?: boolean) {
    return new MicrosoftGraphClient({
      accessToken: token.accessToken,
      baseUrl: token.graphBaseUrl ?? options.graphBaseUrl ?? env.microsoftGraphBaseUrl,
      fetch: options.fetch,
      signal,
      timeoutMs,
      ownDriveOnly,
      pageTokens: microsoftGraphPageTokens,
    })
  }

  function ownDriveOnly(token: Extract<Microsoft365AccessToken, { kind: "ok" }>, write: boolean) {
    return !featureGranted(token, write ? ["filesFull"] : ["filesReadAll", "filesFull"])
  }

  const access: Microsoft365Access = async ({ features, requiredFeatures = [], label, ...identity }) => {
    const token = await resolveAccessToken(identity)
    if (token.kind === "microsoft_graph_error") return { ok: false, status: 502, body: { error: token.kind, message: token.message } }
    if (token.kind === "needs_connection" || token.kind === "policy_blocked") return { ok: false, status: token.kind === "policy_blocked" ? 403 : 409, body: { error: token.kind, message: token.message } }
    const groups = [...(features.length ? [features] : []), ...requiredFeatures.map((feature) => [feature])]
    for (const group of groups) {
      if (!featureEnabled(token, group)) return { ok: false, status: 409, body: { error: "needs_connection", message: disabledFeatureMessage(label) } }
      if (!featureGranted(token, group)) return { ok: false, status: 409, body: { error: "needs_connection", message: missingPermissionMessage(label) } }
    }
    const write = features.every((feature) => FILE_WRITE_FEATURES.includes(feature))
    return { ok: true, graphBaseUrl: token.graphBaseUrl, graph: (client = {}) => graphClient(token, client.signal, client.timeoutMs, ownDriveOnly(token, write)) }
  }

  async function mutationClient(payload: OrgRouteVariables["organizationContext"], signal: AbortSignal, features: readonly string[], label: string) {
    if (!payload) return Response.json({ error: "unauthorized" }, { status: 401 })
    const granted = await access({ organizationId: payload.organization.id, orgMembershipId: payload.currentMember.id, features, label })
    if (!granted.ok) return Response.json(granted.body, { status: granted.status })
    return granted.graph({ signal })
  }

  registerMicrosoftGraphResourceRoutes(app, { access, memberRoute: orgMemberRouteMiddleware })
  registerMicrosoftCollaborationRoutes(app, { access, memberRoute: orgMemberRouteMiddleware })
  registerTeamsMessageReadRoutes(app, { access, memberRoute: orgMemberRouteMiddleware })
  registerTeamsMessageSearchRoutes(app, { access, memberRoute: orgMemberRouteMiddleware })
  registerTeamsMessageSendRoutes(app, { access, memberRoute: orgMemberRouteMiddleware })

  registerMicrosoftDriveFileRoutes(app, {
    access,
    graphBaseUrl: options.graphBaseUrl ?? env.microsoftGraphBaseUrl,
    fetch: options.fetch,
    memberRoute: orgMemberRouteMiddleware,
    transportRoute: options.transportRoute,
    transportReadRoute: options.transportReadRoute,
  })

  registerMicrosoftDocumentRoutes(app, {
    memberRoute: orgMemberRouteMiddleware,
    graphBaseUrl: options.graphBaseUrl ?? env.microsoftGraphBaseUrl ?? DEFAULT_GRAPH_BASE_URL,
    fetch: options.fetch ?? fetch,
    async access(c) {
      const payload = c.get("organizationContext")
      if (!payload) return { ok: false, reply: c.json({ error: "unauthorized", message: "Sign in to your workspace." }, 401) }
      const token = await resolveAccessToken({ organizationId: payload.organization.id, orgMembershipId: payload.currentMember.id })
      if (token.kind === "microsoft_graph_error") return { ok: false, reply: c.json({ error: token.kind, message: token.message }, 502) }
      if (token.kind === "needs_connection" || token.kind === "policy_blocked") return { ok: false, reply: c.json({ error: token.kind, message: token.message }, token.kind === "policy_blocked" ? 403 : 409) }
      const read = ["filesRead", "filesWrite", "filesReadAll", "filesFull"]
      if (!featureEnabled(token, read)) return { ok: false, reply: c.json({ error: "needs_connection", message: disabledFeatureMessage("OneDrive access") }, 409) }
      if (!featureGranted(token, read)) return { ok: false, reply: c.json({ error: "needs_connection", message: missingPermissionMessage("OneDrive read") }, 409) }
      return { ok: true, accessToken: token.accessToken, graphBaseUrl: token.graphBaseUrl, otherDrives: { read: !ownDriveOnly(token, false) } }
    },
  })

  app.post(
    "/v1/capabilities/microsoft-365/mail-drafts/:messageId/send",
    describeMutation("sendMicrosoft365MailDraft", "Send an existing Outlook draft after explicit user confirmation", "Requires Mail.Send and the mailSend feature. Only send an existing draft the user explicitly requested to send. Graph HTTP 202 means accepted, not delivered.", mailSendResponseSchema),
    orgMemberRouteMiddleware, boundedMutationBody, paramValidator(mailMessageParamSchema), jsonValidator(mailSendBodySchema),
    async (c) => {
      const client = await mutationClient(c.get("organizationContext"), c.req.raw.signal, ["mailSend"], "Outlook mail sending")
      if (client instanceof Response) return client
      try {
        return c.json({ ok: true, ...await client.sendMailDraft(c.req.valid("param").messageId) })
      } catch (error) { return c.json(graphError(error), 502) }
    },
  )

  app.post(
    "/v1/capabilities/microsoft-365/mail-message/:messageId/reply-draft",
    describeMutation("createMicrosoft365ReplyDraft", "Create a reply draft for a selected Outlook message", "Uses Graph createReply with Mail.ReadWrite and mailDraft. Preserves the selected message's reply context. With bodyContentType html, the comment is written as HTML above the quoted message. Saves a draft for user review and never sends it.", mailDraftResponseSchema),
    orgMemberRouteMiddleware, boundedMutationBody, paramValidator(mailMessageParamSchema), jsonValidator(mailReplyDraftBodySchema),
    async (c) => {
      const client = await mutationClient(c.get("organizationContext"), c.req.raw.signal, ["mailDraft"], "Outlook draft creation")
      if (client instanceof Response) return client
      try {
        return c.json({ ok: true, draft: await client.createMailReplyDraft(c.req.valid("param").messageId, c.req.valid("json").comment, c.req.valid("json").bodyContentType) })
      } catch (error) { return c.json(graphError(error), 502) }
    },
  )

  app.get(
    "/v1/capabilities/microsoft-365/mail-attachments/:messageId",
    describeRoute({
      "x-mcp": true,
      tags: ["Capability Sources"],
      summary: "List an Outlook message's attachments as the calling member",
      description: "Lists one Outlook message's attachments with their name, type, size and kind. Only file attachments have bytes: pass one's id to the mail-attachment capability to download it. Read-only.",
      responses: {
        200: jsonResponse("Outlook attachments returned.", mailAttachmentsResponseSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        409: jsonResponse("The calling member has not connected their Microsoft account or is missing permission.", needsConnectionSchema),
        502: jsonResponse("Microsoft Graph rejected the request.", upstreamErrorSchema),
      },
    }),
    orgMemberRouteMiddleware, paramValidator(mailMessageParamSchema),
    async (c) => {
      const client = await mutationClient(c.get("organizationContext"), c.req.raw.signal, ["mailRead"], "Outlook mail read")
      if (client instanceof Response) return client
      try {
        return c.json({ ok: true, attachments: await client.listMailAttachments(c.req.valid("param").messageId) })
      } catch (error) { return c.json(graphError(error), 502) }
    },
  )

  app.get(
    "/v1/capabilities/microsoft-365/mail-attachment/:messageId/:attachmentId",
    describeRoute({
      "x-mcp": true,
      tags: ["Capability Sources"],
      summary: "Download an Outlook attachment's bytes as the calling member",
      description: "Downloads one file attachment from an Outlook message as base64, up to 10 MiB, using the attachment id from the mail-attachments capability. Decode contentBase64 locally to reconstruct the file, e.g. a PDF or spreadsheet. Attached Outlook items, cloud links and larger files return contentUnavailableReason instead.",
      responses: {
        200: jsonResponse("Outlook attachment returned.", mailAttachmentResponseSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        409: jsonResponse("The calling member has not connected their Microsoft account or is missing permission.", needsConnectionSchema),
        502: jsonResponse("Microsoft Graph rejected the request.", upstreamErrorSchema),
      },
    }),
    orgMemberRouteMiddleware, paramValidator(mailAttachmentParamSchema),
    async (c) => {
      const client = await mutationClient(c.get("organizationContext"), c.req.raw.signal, ["mailRead"], "Outlook mail read")
      if (client instanceof Response) return client
      try {
        const { messageId, attachmentId } = c.req.valid("param")
        return c.json({ ok: true, attachment: await client.getMailAttachment(messageId, attachmentId) })
      } catch (error) { return c.json(graphError(error), 502) }
    },
  )

  app.post(
    "/v1/direct-uploads/microsoft-365/mail-drafts",
    describeRoute({
      "x-mcp": false,
      tags: ["Direct uploads"],
      security: [{ mcpAccessToken: [] }],
      summary: "Create an Outlook draft or reply draft with direct multipart workspace attachments",
      description: "Authenticated host transport for openwork-cloud-uploads. Creates the draft, attaches each file and never sends it. If a file cannot be attached, the new draft moves to Deleted Items. Attachment bytes are not stored or shown to the model.",
      responses: {
        200: jsonResponse("Outlook draft created with its attachments.", mailDraftUploadResponseSchema),
        400: jsonResponse("The multipart draft request was invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        409: jsonResponse("The calling member has not connected their Microsoft account or is missing permission.", needsConnectionSchema),
        502: jsonResponse("Microsoft Graph rejected the request or the outcome is unknown.", upstreamErrorSchema),
      },
    }),
    options.transportRoute ?? cloudTransportRoute(),
    bodyLimit({
      maxSize: MAIL_DRAFT_UPLOAD_BODY_MAX_BYTES,
      onError: (c) => c.json({ error: "invalid_request", message: "Direct upload request is too large." }, 413),
    }),
    async (c) => {
      const form = await c.req.formData()
      const files = form.getAll("file").filter((value): value is File => value instanceof File)
      const totalBytes = files.reduce((total, file) => total + file.size, 0)
      if (files.length < 1 || files.length > MAIL_DRAFT_UPLOAD_MAX_FILES || totalBytes > MAIL_DRAFT_UPLOAD_MAX_BYTES
        || files.some((file) => file.size < 1 || file.size > MICROSOFT_MAIL_ATTACHMENT_MAX_BYTES || !file.name.trim())) {
        return c.json({ error: "invalid_request", message: "Attach one to ten named, non-empty files, each under 3 MB and up to 4 MiB in all." }, 400)
      }
      const payloadValue = form.get("payload")
      let payloadJson: unknown = null
      try {
        payloadJson = typeof payloadValue === "string" ? JSON.parse(payloadValue) : null
      } catch {
        payloadJson = null
      }
      const parsed = mailDraftUploadPayloadSchema.safeParse(payloadJson)
      if (!parsed.success) {
        return c.json({ error: "invalid_request", message: `The draft payload is invalid: ${parsed.error.issues.map((issue) => `${issue.path.join(".") || "payload"} ${issue.message}`).join("; ")}` }, 400)
      }
      const payload = c.get("organizationContext")
      if (!payload) return c.json({ error: "unauthorized" }, 401)
      const granted = await access({
        organizationId: payload.organization.id, orgMembershipId: payload.currentMember.id, connectionId: parsed.data.connectionId ?? null,
        features: ["mailDraft"], label: "Outlook draft creation",
      })
      if (!granted.ok) return c.json(granted.body, granted.status)
      const client = granted.graph({ signal: c.req.raw.signal })

      let draft: Awaited<ReturnType<MicrosoftGraphClient["createMailDraft"]>>
      try {
        draft = "replyToMessageId" in parsed.data
          ? await client.createMailReplyDraft(parsed.data.replyToMessageId, parsed.data.comment, parsed.data.bodyContentType)
          : await client.createMailDraft(parsed.data)
      } catch (error) { return c.json(graphError(error), 502) }

      const attachments: { name: string; contentType: string; size: number }[] = []
      for (const file of files) {
        const name = file.name.replace(/[\r\n]/g, " ").trim()
        const mimeType = file.type.split(";", 1)[0]?.trim() ?? ""
        const contentType = MIME_TYPE.test(mimeType) ? mimeType : "application/octet-stream"
        try {
          await client.addMailAttachment(draft.id, { name, contentType, content: new Uint8Array(await file.arrayBuffer()) })
          attachments.push({ name, contentType, size: file.size })
        } catch (error) {
          const removed = await granted.graph().deleteMailDraft(draft.id).then(() => true, () => false)
          return c.json(removed
            ? { error: "microsoft_graph_error", message: `Outlook did not attach ${name}, so the new draft was moved to Deleted Items. ${graphError(error).message}` }
            : { error: "microsoft_graph_error", message: `Outlook did not attach ${name}, and the new draft may still be in Drafts without every file. Check Drafts before trying again.`, outcome: "unknown", retryable: false },
          502)
        }
      }
      return c.json({ ok: true, draft: { ...draft, hasAttachments: true }, attachments })
    },
  )

  app.patch(
    "/v1/capabilities/microsoft-365/mail-message/:messageId",
    describeMutation("updateMicrosoft365MailMessage", "Update Outlook message read state or categories", "Requires Mail.ReadWrite and mailManage. Only changes isRead and/or replaces categories; cannot alter recipients or send messages.", mailMessageResponseSchema),
    orgMemberRouteMiddleware, boundedMutationBody, paramValidator(mailMessageParamSchema), jsonValidator(mailMessageUpdateBodySchema),
    async (c) => {
      const client = await mutationClient(c.get("organizationContext"), c.req.raw.signal, ["mailManage"], "Outlook mail management")
      if (client instanceof Response) return client
      try {
        return c.json({ ok: true, message: await client.updateMailMessage(c.req.valid("param").messageId, c.req.valid("json")) })
      } catch (error) { return c.json(graphError(error), 502) }
    },
  )

  app.post(
    "/v1/capabilities/microsoft-365/mail-message/:messageId/move",
    describeMutation("moveMicrosoft365MailMessage", "Move an Outlook message to archive, deleted items, or inbox", "Requires Mail.ReadWrite and mailManage. Moves one message to a fixed named folder, never permanently deletes it. Moving to deleteditems also requires confirmTrash: true. Use the returned message id after moving, since Graph can change it.", mailMessageResponseSchema),
    orgMemberRouteMiddleware, boundedMutationBody, paramValidator(mailMessageParamSchema), jsonValidator(mailMessageMoveBodySchema),
    async (c) => {
      const client = await mutationClient(c.get("organizationContext"), c.req.raw.signal, ["mailManage"], "Outlook mail management")
      if (client instanceof Response) return client
      try {
        return c.json({ ok: true, message: await client.moveMailMessage(c.req.valid("param").messageId, c.req.valid("json").destination) })
      } catch (error) { return c.json(graphError(error), 502) }
    },
  )

  app.patch(
    "/v1/capabilities/microsoft-365/calendar-events/:eventId",
    describeMutation("updateMicrosoft365CalendarEvent", "Edit or reschedule an Outlook calendar event", "Requires Calendars.ReadWrite and calendarWrite. Updates only supplied subject, body, location, or paired UTC start/end; isOnlineMeeting: true adds a Teams meeting. Requires confirmNotifications: true because updates may email attendees.", calendarEventResponseSchema),
    orgMemberRouteMiddleware, boundedMutationBody, paramValidator(calendarEventParamSchema), jsonValidator(calendarEventUpdateBodySchema),
    async (c) => {
      const client = await mutationClient(c.get("organizationContext"), c.req.raw.signal, ["calendarWrite"], "Outlook calendar read/write")
      if (client instanceof Response) return client
      try {
        const input = c.req.valid("json")
        return c.json(calendarEventResult(input, await client.updateCalendarEvent(c.req.valid("param").eventId, input)))
      } catch (error) { return c.json(graphError(error), 502) }
    },
  )

  app.post(
    "/v1/capabilities/microsoft-365/calendar-events/:eventId/cancel",
    describeMutation("cancelMicrosoft365CalendarEvent", "Cancel an Outlook meeting and notify attendees", "Requires Calendars.ReadWrite and calendarWrite. Only the meeting organizer can cancel via Graph. Requires explicit user cancellation confirmation; a 202 receipt means cancellation was accepted.", calendarCancelResponseSchema),
    orgMemberRouteMiddleware, boundedMutationBody, paramValidator(calendarEventParamSchema), jsonValidator(calendarCancelBodySchema),
    async (c) => {
      const client = await mutationClient(c.get("organizationContext"), c.req.raw.signal, ["calendarWrite"], "Outlook calendar read/write")
      if (client instanceof Response) return client
      try {
        return c.json({ ok: true, ...await client.cancelCalendarEvent(c.req.valid("param").eventId, c.req.valid("json").comment) })
      } catch (error) { return c.json(graphError(error), 502) }
    },
  )

  app.delete(
    "/v1/capabilities/microsoft-365/calendar-events/:eventId",
    describeMutation("deleteMicrosoft365CalendarEvent", "Delete a selected Outlook calendar event", "Requires Calendars.ReadWrite and calendarWrite, plus explicit user deletion confirmation. Deleting an organizer's meeting can send cancellations to attendees. Graph 204 confirms deletion.", calendarDeleteResponseSchema),
    orgMemberRouteMiddleware, boundedMutationBody, paramValidator(calendarEventParamSchema), jsonValidator(calendarDeleteBodySchema),
    async (c) => {
      const client = await mutationClient(c.get("organizationContext"), c.req.raw.signal, ["calendarWrite"], "Outlook calendar read/write")
      if (client instanceof Response) return client
      try {
        return c.json({ ok: true, ...await client.deleteCalendarEvent(c.req.valid("param").eventId) })
      } catch (error) { return c.json(graphError(error), 502) }
    },
  )

  app.patch(
    "/v1/capabilities/microsoft-365/drive-file/:itemId",
    describeMutation("updateMicrosoft365DriveItem", "Rename or move a OneDrive or SharePoint item within the same drive", "Requires Files.ReadWrite and filesWrite for the member's own OneDrive, or Files.ReadWrite.All and filesFull for other drives. Updates only the name and/or parent folder id; cannot move across drives or upload content.", driveFileWriteResponseSchema),
    orgMemberRouteMiddleware, boundedMutationBody, paramValidator(driveFileParamSchema), jsonValidator(driveItemUpdateBodySchema),
    async (c) => {
      const client = await mutationClient(c.get("organizationContext"), c.req.raw.signal, ["filesWrite", "filesFull"], "OneDrive write")
      if (client instanceof Response) return client
      try {
        const { driveId, ...update } = c.req.valid("json")
        return c.json({ ok: true, file: await client.updateDriveItem({ driveId, itemId: c.req.valid("param").itemId }, update) })
      } catch (error) { return c.json(graphError(error), graphErrorStatus(error)) }
    },
  )

  app.post(
    "/v1/capabilities/microsoft-365/drive-folders",
    describeMutation("createMicrosoft365DriveFolder", "Create a folder in OneDrive or a SharePoint library", "Requires Files.ReadWrite and filesWrite for the member's own OneDrive, or Files.ReadWrite.All and filesFull for other drives. Creates one folder under an existing parent id. Name conflicts fail without overwriting or silently renaming anything.", driveFileWriteResponseSchema),
    orgMemberRouteMiddleware, boundedMutationBody, jsonValidator(driveFolderBodySchema),
    async (c) => {
      const client = await mutationClient(c.get("organizationContext"), c.req.raw.signal, ["filesWrite", "filesFull"], "OneDrive write")
      if (client instanceof Response) return client
      try {
        return c.json({ ok: true, file: await client.createDriveFolder(c.req.valid("json")) })
      } catch (error) { return c.json(graphError(error), graphErrorStatus(error)) }
    },
  )

  app.get(
    "/v1/capabilities/microsoft-365/mail-messages",
    describeRoute({
      "x-mcp": true,
      tags: ["Capability Sources"],
      summary: "List or search Outlook mail as the calling member",
      description: `Reads recent Outlook messages from the calling member's connected Microsoft 365 account. This capability is delegated and read-only. ${pagingDescription}`,
      responses: {
        200: jsonResponse("Outlook messages returned.", mailMessagesResponseSchema),
        400: jsonResponse("The query or page token is invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        409: jsonResponse("The calling member has not connected their Microsoft account or is missing permission.", needsConnectionSchema),
        502: jsonResponse("Microsoft Graph rejected the request.", upstreamErrorSchema),
      },
    }),
    orgMemberRouteMiddleware,
    queryValidator(mailMessagesQuerySchema),
    async (c) => {
      const payload = c.get("organizationContext")
      const token = await resolveAccessToken({
        organizationId: payload.organization.id,
        orgMembershipId: payload.currentMember.id,
      })
      if (token.kind === "microsoft_graph_error") return c.json({ error: token.kind, message: token.message }, 502)
      if (token.kind === "needs_connection" || token.kind === "policy_blocked") return c.json({ error: token.kind, message: token.message }, token.kind === "policy_blocked" ? 403 : 409)
      if (!featureEnabled(token, ["mailRead"])) {
        return c.json({ error: "needs_connection", message: disabledFeatureMessage("Outlook mail access") }, 409)
      }
      if (!featureGranted(token, ["mailRead"])) {
        return c.json({ error: "needs_connection", message: missingPermissionMessage("Outlook mail read") }, 409)
      }

      try {
        const query = c.req.valid("query")
        const { items: messages, ...paging } = await graphClient(token).listMailMessages(query)
        return c.json({ ok: true, messages, ...paging })
      } catch (error) {
        return c.json(graphError(error), error instanceof MicrosoftGraphPageTokenError ? 400 : 502)
      }
    },
  )

  app.get(
    "/v1/capabilities/microsoft-365/mail-message/:messageId",
    describeRoute({
      "x-mcp": true,
      tags: ["Capability Sources"],
      summary: "Read an Outlook message as the calling member",
      description: "Reads one Outlook message and requests its body as plain text, using the calling member's delegated Microsoft 365 connection.",
      responses: {
        200: jsonResponse("Outlook message returned.", mailMessageResponseSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        409: jsonResponse("The calling member has not connected their Microsoft account or is missing permission.", needsConnectionSchema),
        502: jsonResponse("Microsoft Graph rejected the request.", upstreamErrorSchema),
      },
    }),
    orgMemberRouteMiddleware,
    paramValidator(mailMessageParamSchema),
    async (c) => {
      const payload = c.get("organizationContext")
      const token = await resolveAccessToken({ organizationId: payload.organization.id, orgMembershipId: payload.currentMember.id })
      if (token.kind === "microsoft_graph_error") return c.json({ error: token.kind, message: token.message }, 502)
      if (token.kind === "needs_connection" || token.kind === "policy_blocked") return c.json({ error: token.kind, message: token.message }, token.kind === "policy_blocked" ? 403 : 409)
      if (!featureEnabled(token, ["mailRead"])) {
        return c.json({ error: "needs_connection", message: disabledFeatureMessage("Outlook mail access") }, 409)
      }
      if (!featureGranted(token, ["mailRead"])) {
        return c.json({ error: "needs_connection", message: missingPermissionMessage("Outlook mail read") }, 409)
      }

      try {
        const { messageId } = c.req.valid("param")
        return c.json({ ok: true, message: await graphClient(token).getMailMessage(messageId) })
      } catch (error) {
        return c.json(graphError(error), 502)
      }
    },
  )

  app.get(
    "/v1/capabilities/microsoft-365/calendar-events",
    describeRoute({
      "x-mcp": true,
      tags: ["Capability Sources"],
      summary: "List Microsoft 365 calendar events as the calling member",
      description: `Lists the calling member's Outlook calendar events in a requested time range. This capability is delegated and read-only. ${pagingDescription}`,
      responses: {
        200: jsonResponse("Outlook calendar events returned.", calendarEventsResponseSchema),
        400: jsonResponse("The query or page token is invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        409: jsonResponse("The calling member has not connected their Microsoft account or is missing permission.", needsConnectionSchema),
        502: jsonResponse("Microsoft Graph rejected the request.", upstreamErrorSchema),
      },
    }),
    orgMemberRouteMiddleware,
    queryValidator(calendarEventsQuerySchema),
    async (c) => {
      const payload = c.get("organizationContext")
      const token = await resolveAccessToken({ organizationId: payload.organization.id, orgMembershipId: payload.currentMember.id })
      if (token.kind === "microsoft_graph_error") return c.json({ error: token.kind, message: token.message }, 502)
      if (token.kind === "needs_connection" || token.kind === "policy_blocked") return c.json({ error: token.kind, message: token.message }, token.kind === "policy_blocked" ? 403 : 409)
      if (!featureEnabled(token, ["calendarRead"])) {
        return c.json({ error: "needs_connection", message: disabledFeatureMessage("Outlook calendar access") }, 409)
      }
      if (!featureGranted(token, ["calendarRead"])) {
        return c.json({ error: "needs_connection", message: missingPermissionMessage("Outlook calendar read") }, 409)
      }

      try {
        const query = c.req.valid("query")
        const { items: events, ...paging } = await graphClient(token).listCalendarEvents({
          start: query.timeMin,
          end: query.timeMax,
          maxResults: query.maxResults,
          pageToken: query.pageToken,
        })
        return c.json({ ok: true, events, ...paging })
      } catch (error) {
        return c.json(graphError(error), error instanceof MicrosoftGraphPageTokenError ? 400 : 502)
      }
    },
  )

  app.get(
    "/v1/capabilities/microsoft-365/calendar-events/:eventId/transcript",
    describeRoute({
      "x-mcp": true,
      operationId: "readMicrosoft365CalendarEventTranscript",
      tags: ["Capability Sources"],
      summary: "Read the Teams meeting transcript for a Microsoft 365 calendar event",
      description: "Pass the event id from the calendar events list; if several transcripts match, ask which one and pass its transcriptId. Page with nextPageToken until it is null. Quote speakers and times as written; cue times are relative to the start of the transcript.",
      responses: {
        200: jsonResponse("The transcript page or an explanation of why one was not returned.", calendarEventTranscriptResponseSchema),
        400: jsonResponse("An input is invalid or the transcriptId does not belong to this event.", z.union([
          invalidRequestSchema,
          z.object({ error: z.literal("invalid_request"), message: z.string() }).meta({ ref: "Microsoft365InvalidEventTranscriptError" }),
        ])),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        403: jsonResponse("The connection is blocked by organization policy.", z.object({ error: z.literal("policy_blocked"), message: z.string() })),
        409: jsonResponse("The calling member has not connected their Microsoft account or is missing permission.", needsConnectionSchema),
        502: jsonResponse("Microsoft Graph could not supply a transcript. retryable: false means a tenant policy blocks access or the transcript list is incomplete.", upstreamErrorSchema),
      },
    }),
    orgMemberRouteMiddleware,
    paramValidator(calendarEventParamSchema),
    queryValidator(calendarEventTranscriptQuerySchema),
    async (c) => {
      const payload = c.get("organizationContext")
      const identity = { organizationId: payload.organization.id, orgMembershipId: payload.currentMember.id }
      const calendar = await access({ ...identity, features: ["calendarRead"], label: "Outlook calendar read" })
      if (!calendar.ok) return c.json(calendar.body, calendar.status)
      const transcripts = await access({ ...identity, features: ["teamsTranscriptRead"], label: "Teams meeting transcript read" })
      if (!transcripts.ok) return c.json(transcripts.body, transcripts.status)
      try {
        const graph = transcripts.graph({ signal: c.req.raw.signal })
        return c.json(await readMicrosoftEventTranscript(graph, { ...c.req.valid("param"), ...c.req.valid("query") }))
      } catch (error) {
        if (error instanceof InvalidEventTranscriptError) return c.json({ error: "invalid_request", message: error.message }, 400)
        return c.json(transcriptGraphError(error), 502)
      }
    },
  )

  app.get(
    "/v1/capabilities/microsoft-365/drive-files",
    describeRoute({
      "x-mcp": true,
      tags: ["Capability Sources"],
      summary: "Search OneDrive and SharePoint files as the calling member",
      description: `Searches file names and content across every OneDrive and SharePoint library the member can open (including files shared with them and Teams files) when the connection has the all-files permission; otherwise only the member's own OneDrive, as scope reports. Results carry driveId and id for reading, pulling or saving. Read-only. ${pagingDescription}`,
      responses: {
        200: jsonResponse("Files returned.", driveFilesResponseSchema),
        400: jsonResponse("The query or page token is invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        409: jsonResponse("The calling member has not connected their Microsoft account or is missing permission.", needsConnectionSchema),
        502: jsonResponse("Microsoft Graph rejected the request.", upstreamErrorSchema),
      },
    }),
    orgMemberRouteMiddleware,
    queryValidator(driveFilesQuerySchema),
    async (c) => {
      const payload = c.get("organizationContext")
      const token = await resolveAccessToken({ organizationId: payload.organization.id, orgMembershipId: payload.currentMember.id })
      if (token.kind === "microsoft_graph_error") return c.json({ error: token.kind, message: token.message }, 502)
      if (token.kind === "needs_connection" || token.kind === "policy_blocked") return c.json({ error: token.kind, message: token.message }, token.kind === "policy_blocked" ? 403 : 409)
      if (!featureEnabled(token, ["filesRead", "filesWrite", "filesReadAll", "filesFull"])) {
        return c.json({ error: "needs_connection", message: disabledFeatureMessage("OneDrive access") }, 409)
      }
      if (!featureGranted(token, ["filesRead", "filesWrite", "filesReadAll", "filesFull"])) {
        return c.json({ error: "needs_connection", message: missingPermissionMessage("OneDrive read") }, 409)
      }

      try {
        const query = c.req.valid("query")
        const client = graphClient(token, undefined, undefined, ownDriveOnly(token, false))
        if (featureGranted(token, ["filesReadAll", "filesFull"])) {
          if (query.pageToken && !/^\d{1,6}$/.test(query.pageToken)) throw new MicrosoftGraphPageTokenError()
          const from = query.pageToken ? Number(query.pageToken) : 0
          const page = await client.searchFiles({ query: query.query, maxResults: query.maxResults, from })
          return c.json({ ok: true, files: page.files, scope: "all", nextPageToken: page.nextFrom === null ? null : String(page.nextFrom), hasMore: page.hasMore })
        }
        const { items: files, ...paging } = await client.searchDriveItems(query)
        return c.json({ ok: true, files, scope: "myDrive", ...paging })
      } catch (error) {
        return c.json(graphError(error), error instanceof MicrosoftGraphPageTokenError ? 400 : 502)
      }
    },
  )

  app.get(
    "/v1/capabilities/microsoft-365/drive-file/:itemId",
    describeRoute({
      "x-mcp": true,
      tags: ["Capability Sources"],
      summary: "Read a OneDrive or SharePoint text or binary file as the calling member",
      description: "Returns metadata and content using strict-UTF-8 content sniffing: text is returned regardless of MIME type, while binary files are returned as standard base64 up to 10 MiB. Folders and oversized files return metadata with an explicit contentUnavailableReason. Pass driveId for files outside the member's own OneDrive.",
      responses: {
        200: jsonResponse("OneDrive file returned.", driveFileResponseSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        409: jsonResponse("The calling member has not connected their Microsoft account or is missing permission.", needsConnectionSchema),
        502: jsonResponse("Microsoft Graph rejected the request.", upstreamErrorSchema),
      },
    }),
    orgMemberRouteMiddleware,
    paramValidator(driveFileParamSchema),
    queryValidator(driveRefQuerySchema),
    async (c) => {
      const payload = c.get("organizationContext")
      const token = await resolveAccessToken({ organizationId: payload.organization.id, orgMembershipId: payload.currentMember.id })
      if (token.kind === "microsoft_graph_error") return c.json({ error: token.kind, message: token.message }, 502)
      if (token.kind === "needs_connection" || token.kind === "policy_blocked") return c.json({ error: token.kind, message: token.message }, token.kind === "policy_blocked" ? 403 : 409)
      if (!featureEnabled(token, ["filesRead", "filesWrite", "filesReadAll", "filesFull"])) {
        return c.json({ error: "needs_connection", message: disabledFeatureMessage("OneDrive access") }, 409)
      }
      if (!featureGranted(token, ["filesRead", "filesWrite", "filesReadAll", "filesFull"])) {
        return c.json({ error: "needs_connection", message: missingPermissionMessage("OneDrive read") }, 409)
      }

      try {
        const { itemId } = c.req.valid("param")
        const { driveId } = c.req.valid("query")
        return c.json({ ok: true, file: await graphClient(token, undefined, undefined, ownDriveOnly(token, false)).getDriveItemWithContent({ driveId, itemId }) })
      } catch (error) {
        return c.json(graphError(error), graphErrorStatus(error))
      }
    },
  )

  app.post(
    "/v1/capabilities/microsoft-365/mail-drafts",
    describeRoute({
      "x-mcp": true,
      tags: ["Capability Sources"],
      summary: "Create an Outlook draft as the calling member",
      description: "Creates a draft in the calling member's mailbox. It never sends the message. Microsoft requires delegated Mail.ReadWrite for draft creation.",
      responses: {
        200: jsonResponse("Outlook draft created.", mailDraftResponseSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        409: jsonResponse("The calling member has not connected their Microsoft account or is missing permission.", needsConnectionSchema),
        502: jsonResponse("Microsoft Graph rejected the request.", upstreamErrorSchema),
      },
    }),
    orgMemberRouteMiddleware,
    jsonValidator(mailDraftBodySchema),
    async (c) => {
      const payload = c.get("organizationContext")
      const token = await resolveAccessToken({ organizationId: payload.organization.id, orgMembershipId: payload.currentMember.id })
      if (token.kind === "microsoft_graph_error") return c.json({ error: token.kind, message: token.message }, 502)
      if (token.kind === "needs_connection" || token.kind === "policy_blocked") return c.json({ error: token.kind, message: token.message }, token.kind === "policy_blocked" ? 403 : 409)
      if (!featureEnabled(token, ["mailDraft"])) {
        return c.json({ error: "needs_connection", message: disabledFeatureMessage("Outlook draft creation") }, 409)
      }
      if (!featureGranted(token, ["mailDraft"])) {
        return c.json({ error: "needs_connection", message: missingPermissionMessage("Outlook mail read/write") }, 409)
      }

      try {
        const body = c.req.valid("json")
        const draft = await graphClient(token).createMailDraft(body)
        return c.json({ ok: true, draft })
      } catch (error) {
        return c.json(graphError(error), 502)
      }
    },
  )

  app.post(
    "/v1/capabilities/microsoft-365/calendar-events",
    describeRoute({
      "x-mcp": true,
      tags: ["Capability Sources"],
      summary: "Create an Outlook calendar event as the calling member",
      description: "Creates an event in the calling member's default calendar. Adding attendees sends Microsoft calendar invitations, so it requires confirmNotifications: true. isOnlineMeeting: true makes it a Teams meeting; check event.onlineMeetingUrl for the join link.",
      responses: {
        200: jsonResponse("Outlook calendar event created.", calendarEventResponseSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        409: jsonResponse("The calling member has not connected their Microsoft account or is missing permission.", needsConnectionSchema),
        502: jsonResponse("Microsoft Graph rejected the request.", upstreamErrorSchema),
      },
    }),
    orgMemberRouteMiddleware,
    jsonValidator(calendarEventBodySchema),
    async (c) => {
      const payload = c.get("organizationContext")
      const token = await resolveAccessToken({ organizationId: payload.organization.id, orgMembershipId: payload.currentMember.id })
      if (token.kind === "microsoft_graph_error") return c.json({ error: token.kind, message: token.message }, 502)
      if (token.kind === "needs_connection" || token.kind === "policy_blocked") return c.json({ error: token.kind, message: token.message }, token.kind === "policy_blocked" ? 403 : 409)
      if (!featureEnabled(token, ["calendarWrite"])) {
        return c.json({ error: "needs_connection", message: disabledFeatureMessage("Outlook calendar event creation") }, 409)
      }
      if (!featureGranted(token, ["calendarWrite"])) {
        return c.json({ error: "needs_connection", message: missingPermissionMessage("Outlook calendar read/write") }, 409)
      }

      try {
        const input = c.req.valid("json")
        return c.json(calendarEventResult(input, await graphClient(token).createCalendarEvent(input)))
      } catch (error) {
        return c.json(graphError(error), 502)
      }
    },
  )

  app.put(
    "/v1/capabilities/microsoft-365/drive-files",
    describeRoute({
      "x-mcp": true,
      tags: ["Capability Sources"],
      summary: "Create or replace a OneDrive text file as the calling member",
      description: "Creates or replaces a bounded UTF-8 text file at a path in the calling member's OneDrive, or in another drive such as a SharePoint library with driveId. For Office, PDF or other binary files, use an upload session.",
      responses: {
        200: jsonResponse("OneDrive file written.", driveFileWriteResponseSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        409: jsonResponse("The calling member has not connected their Microsoft account or is missing permission.", needsConnectionSchema),
        502: jsonResponse("Microsoft Graph rejected the request.", upstreamErrorSchema),
      },
    }),
    orgMemberRouteMiddleware,
    jsonValidator(driveFileWriteBodySchema),
    async (c) => {
      const payload = c.get("organizationContext")
      const token = await resolveAccessToken({ organizationId: payload.organization.id, orgMembershipId: payload.currentMember.id })
      if (token.kind === "microsoft_graph_error") return c.json({ error: token.kind, message: token.message }, 502)
      if (token.kind === "needs_connection" || token.kind === "policy_blocked") return c.json({ error: token.kind, message: token.message }, token.kind === "policy_blocked" ? 403 : 409)
      if (!featureEnabled(token, ["filesWrite", "filesFull"])) {
        return c.json({ error: "needs_connection", message: disabledFeatureMessage("OneDrive file writing") }, 409)
      }
      if (!featureGranted(token, ["filesWrite", "filesFull"])) {
        return c.json({ error: "needs_connection", message: missingPermissionMessage("OneDrive write") }, 409)
      }

      try {
        const file = await graphClient(token, undefined, undefined, ownDriveOnly(token, true)).putDriveTextFile(c.req.valid("json"))
        return c.json({ ok: true, file })
      } catch (error) {
        return c.json(graphError(error), graphErrorStatus(error))
      }
    },
  )

  app.get(
    "/v1/capabilities/microsoft-365/teams-chats",
    describeRoute({
      "x-mcp": true,
      tags: ["Capability Sources"],
      summary: "List Microsoft Teams chats as the calling member",
      description: `Lists the calling member's Microsoft Teams chats using delegated Chat.Read permission. ${pagingDescription}`,
      responses: {
        200: jsonResponse("Teams chats returned.", teamsChatsResponseSchema),
        400: jsonResponse("The query or page token is invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        409: jsonResponse("The calling member has not connected their Microsoft account or is missing permission.", needsConnectionSchema),
        502: jsonResponse("Microsoft Graph rejected the request.", upstreamErrorSchema),
      },
    }),
    orgMemberRouteMiddleware,
    queryValidator(teamsChatsQuerySchema),
    async (c) => {
      const payload = c.get("organizationContext")
      const token = await resolveAccessToken({ organizationId: payload.organization.id, orgMembershipId: payload.currentMember.id })
      if (token.kind === "microsoft_graph_error") return c.json({ error: token.kind, message: token.message }, 502)
      if (token.kind === "needs_connection" || token.kind === "policy_blocked") return c.json({ error: token.kind, message: token.message }, token.kind === "policy_blocked" ? 403 : 409)
      if (!featureEnabled(token, ["teamsChatRead", "teamsChatSend"])) {
        return c.json({ error: "needs_connection", message: disabledFeatureMessage("Teams chat reading") }, 409)
      }
      if (!featureGranted(token, ["teamsChatRead", "teamsChatSend"])) {
        return c.json({ error: "needs_connection", message: missingPermissionMessage("Teams chat read") }, 409)
      }

      try {
        const { maxResults, pageToken } = c.req.valid("query")
        const { items: chats, ...paging } = await graphClient(token).listTeamsChats(maxResults, pageToken)
        return c.json({ ok: true, chats, ...paging })
      } catch (error) {
        return c.json(graphError(error), error instanceof MicrosoftGraphPageTokenError ? 400 : 502)
      }
    },
  )

  app.get(
    "/v1/capabilities/microsoft-365/teams-chats/:chatId/messages",
    describeRoute({
      "x-mcp": true,
      tags: ["Capability Sources"],
      summary: "List messages in a Microsoft Teams chat as the calling member",
      description: `Reads recent messages from one Teams chat using delegated Chat.Read permission. ${pagingDescription}`,
      responses: {
        200: jsonResponse("Teams chat messages returned.", teamsMessagesResponseSchema),
        400: jsonResponse("The query or page token is invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        409: jsonResponse("The calling member has not connected their Microsoft account or is missing permission.", needsConnectionSchema),
        502: jsonResponse("Microsoft Graph rejected the request.", upstreamErrorSchema),
      },
    }),
    orgMemberRouteMiddleware,
    paramValidator(teamsChatParamSchema),
    queryValidator(teamsMessagesQuerySchema),
    async (c) => {
      const payload = c.get("organizationContext")
      const token = await resolveAccessToken({ organizationId: payload.organization.id, orgMembershipId: payload.currentMember.id })
      if (token.kind === "microsoft_graph_error") return c.json({ error: token.kind, message: token.message }, 502)
      if (token.kind === "needs_connection" || token.kind === "policy_blocked") return c.json({ error: token.kind, message: token.message }, token.kind === "policy_blocked" ? 403 : 409)
      if (!featureEnabled(token, ["teamsChatRead", "teamsChatSend"])) {
        return c.json({ error: "needs_connection", message: disabledFeatureMessage("Teams chat reading") }, 409)
      }
      if (!featureGranted(token, ["teamsChatRead", "teamsChatSend"])) {
        return c.json({ error: "needs_connection", message: missingPermissionMessage("Teams chat read") }, 409)
      }

      try {
        const { maxResults, pageToken } = c.req.valid("query")
        const { items: messages, ...paging } = await graphClient(token).listTeamsMessages(c.req.valid("param").chatId, maxResults, pageToken)
        return c.json({ ok: true, messages, ...paging })
      } catch (error) {
        return c.json(graphError(error), error instanceof MicrosoftGraphPageTokenError ? 400 : 502)
      }
    },
  )

  app.post(
    "/v1/capabilities/microsoft-365/teams-chats/:chatId/messages",
    describeRoute({
      "x-mcp": true,
      tags: ["Capability Sources"],
      summary: "Send a message to an existing Microsoft Teams chat as the calling member",
      description: "Sends one message to an existing Teams chat after explicit user confirmation (confirmSend: true). The operation cannot create a new chat.",
      responses: {
        200: jsonResponse("Teams chat message sent.", teamsMessageResponseSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        409: jsonResponse("The calling member has not connected their Microsoft account or is missing permission.", needsConnectionSchema),
        502: jsonResponse("Microsoft Graph rejected the request.", upstreamErrorSchema),
      },
    }),
    orgMemberRouteMiddleware,
    paramValidator(teamsChatParamSchema),
    jsonValidator(teamsMessageBodySchema),
    async (c) => {
      const payload = c.get("organizationContext")
      const token = await resolveAccessToken({ organizationId: payload.organization.id, orgMembershipId: payload.currentMember.id })
      if (token.kind === "microsoft_graph_error") return c.json({ error: token.kind, message: token.message }, 502)
      if (token.kind === "needs_connection" || token.kind === "policy_blocked") return c.json({ error: token.kind, message: token.message }, token.kind === "policy_blocked" ? 403 : 409)
      if (!featureEnabled(token, ["teamsChatSend"])) {
        return c.json({ error: "needs_connection", message: disabledFeatureMessage("Teams chat sending") }, 409)
      }
      if (!featureGranted(token, ["teamsChatSend"])) {
        return c.json({ error: "needs_connection", message: missingPermissionMessage("Teams chat send") }, 409)
      }

      try {
        const message = await graphClient(token).sendTeamsMessage(
          c.req.valid("param").chatId,
          c.req.valid("json").content,
        )
        return c.json({ ok: true, message })
      } catch (error) {
        return c.json(graphError(error), 502)
      }
    },
  )
}
