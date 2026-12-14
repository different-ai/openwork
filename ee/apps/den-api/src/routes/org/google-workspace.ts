import type { Hono } from "hono"
import { contextStorage, getContext } from "hono/context-storage"
import { randomUUID } from "node:crypto"
import { bodyLimit } from "hono/body-limit"
import { describeRoute } from "hono-openapi"
import { z } from "zod"
import type { DenTypeId } from "@openwork-ee/utils/typeid"
import { env } from "../../env.js"
import { requireFeature } from "../../features.js"
import { buildCalendarEventPayload, calendarRecurrenceMatches, createCalendarEventBodySchema } from "../../capability-sources/google-calendar-events.js"
import { cloudTransportRoute, jsonValidator, orgMemberRoute, paramValidator, queryValidator } from "../../middleware/index.js"
import { invalidRequestSchema, jsonResponse, unauthorizedSchema } from "../../openapi.js"
import { decodeFileContent, decodeTruncatedText, readBoundedBytes, readBytesWithin } from "../../capability-sources/binary-content.js"
import { extractPdfText } from "../../capability-sources/pdf-text.js"
import { buildGmailDraftRaw, gmailDraftUrl, gmailThreadUrl, normalizeGmailHeaderValue, readGmailDraftIds } from "../../capability-sources/gmail.js"
import type { GmailDraftAttachment, GmailDraftQuote } from "../../capability-sources/gmail.js"
import { gmailFileInputPreflight, gmailFileInputPreflightSchema } from "../../capability-sources/gmail-file-input.js"
import { getValidAccessToken } from "../../capability-sources/generic-oauth.js"
import { listNativeProviderUsableEntries, nativeProviderConnectionPolicyError, resolveDefaultNativeProviderCredentialId, type NativeProviderPolicyError } from "../../capability-sources/native-provider-connections.js"
import {
  buildDriveMultipartUpload,
  buildDriveSearchQuery,
  buildGmailQuote,
  extractCalendarEvents,
  extractDriveFiles,
  type GoogleWorkspaceDriveFile,
  extractDrivePermission,
  extractGmailAttachmentData,
  extractGmailMessage,
  extractGmailMessageIds,
  extractGmailThreadMetadata,
  extractGmailThreadQuoteInput,
  extractGmailThreadReplyContext,
  gmailBodyHasQuotedHistory,
  truncateText,
} from "../../capability-sources/google-workspace-api.js"
import { getOrgOAuthClient, type ConnectedAccountRow } from "../../capability-sources/oauth-credentials.js"
import { clientSelectedFeatures, getNativeOAuthProvider, providerScopesSatisfy, resolveProviderScopes } from "../../capability-sources/provider-registry.js"
import { registerGoogleDocumentEditorRoutes } from "./google-document-editor.js"
import { registerGoogleDriveFileRoutes } from "./google-drive-files.js"
import { registerGoogleDriveUploadRoutes } from "./google-drive-uploads.js"
import { isGoogleAuthorizationFailure, parseGoogleError } from "./google-workspace-actions.js"
import { registerGmailManagementRoutes } from "./gmail-management.js"
import { registerGoogleProductivityManagementRoutes } from "./google-productivity-management.js"
import { registerGoogleDocumentRoutes } from "./google-documents.js"
import { registerGoogleChatRoutes } from "./google-chat.js"
import { listTeamsForMember } from "../../orgs.js"
import { readInternalCapabilityConnectorId } from "../../session.js"
import type { OrgRouteVariables } from "./shared.js"

const GMAIL_READ_SCOPE = "https://www.googleapis.com/auth/gmail.readonly"
const CALENDAR_READ_SCOPE = "https://www.googleapis.com/auth/calendar.readonly"
const CALENDAR_EVENTS_SCOPE = "https://www.googleapis.com/auth/calendar.events"
const DRIVE_FILE_SCOPE = "https://www.googleapis.com/auth/drive.file"
const DRIVE_READ_SCOPE = "https://www.googleapis.com/auth/drive.readonly"
const DRIVE_FULL_SCOPE = "https://www.googleapis.com/auth/drive"
const DRIVE_FOLDER_MIME_TYPE = "application/vnd.google-apps.folder"
const GOOGLE_WORKSPACE_API_TIMEOUT_MS = 30_000
const MAX_DRIVE_FILE_CONTENT_BYTES = 64 * 1024
const PDF_MIME_TYPE = "application/pdf"
const DRIVE_PDF_MAX_BYTES = 50 * 1024 * 1024
const DRIVE_PDF_TEXT_TIMEOUT_MS = 15_000

type DrivePdfTextUnavailableReason = "file_too_large" | "no_extractable_text" | "extraction_timed_out"
const DRIVE_PDF_TEXT_HINTS: Record<DrivePdfTextUnavailableReason, string> = {
  file_too_large: "This PDF is over the 50 MB limit for reading its text here.",
  no_extractable_text: "This PDF has no text layer; it is probably scanned.",
  extraction_timed_out: "Reading this PDF's text took too long.",
}

type DrivePdfTextUnavailable = {
  ok: true
  file: GoogleWorkspaceDriveFile & {
    content: null
    contentBase64: null
    encoding: "none"
    truncated: false
    contentUnavailableReason: DrivePdfTextUnavailableReason
    contentUnavailableHint: string
  }
}

function pdfTextUnavailable(file: GoogleWorkspaceDriveFile, reason: DrivePdfTextUnavailableReason): DrivePdfTextUnavailable {
  return {
    ok: true,
    file: {
      ...file,
      content: null,
      contentBase64: null,
      encoding: "none",
      truncated: false,
      contentUnavailableReason: reason,
      contentUnavailableHint: `${DRIVE_PDF_TEXT_HINTS[reason]} If you have a shell, call createGoogleDriveDownloadLink with this fileId, download the file and read it locally (for example with pdftotext). Otherwise tell the person and ask them to share the part you need.`,
    },
  }
}
const DRIVE_TEXT_CHARACTER_LIMIT = 200_000
const DRIVE_TEXT_BYTE_LIMIT = DRIVE_TEXT_CHARACTER_LIMIT * 4
const DIRECT_UPLOAD_MAX_BYTES = 4 * 1024 * 1024
const DIRECT_UPLOAD_BODY_MAX_BYTES = DIRECT_UPLOAD_MAX_BYTES + (256 * 1024)
const DIRECT_UPLOAD_MAX_FILES = 10
const GMAIL_REPLY_SUBJECT_RE = /^\s*(re|fwd?)\s*:/i
const GMAIL_METADATA_CONCURRENCY = 4

const CONNECT_GOOGLE_ACCOUNT_MESSAGE = "Connect your Google account first: open Settings > Library > Connections and connect the Google Workspace connection, or use OpenWork Cloud > Your Connections."

const draftHeaderSchema = z.string().overwrite(normalizeGmailHeaderValue)

const draftMetadataSchema = z.object({
  to: draftHeaderSchema.min(3).max(320).describe("Recipient email address."),
  cc: draftHeaderSchema.min(3).max(1_000).optional().describe("Optional comma-separated Cc email addresses."),
  bcc: draftHeaderSchema.min(3).max(1_000).optional().describe("Optional comma-separated Bcc email addresses."),
  subject: draftHeaderSchema.min(1).max(500).describe("Draft subject line. For replies or forwards, include threadId; subjects starting with Re: or Fwd: are rejected without threadId so the draft stays on the existing conversation."),
  body: z.string().min(1).max(50_000).describe("Draft body: plain prose or a safe Markdown subset (headings, **bold**, *italic* or _italic_, `code`, [text](url), bare URLs, lists (-, *, 1.) with simple indented nesting, > block quotes, pipe tables, and fenced code). Links must use http, https, or mailto. Raw HTML is displayed as text, never executed. Separate paragraphs with blank lines; single line breaks, indentation, and repeated spaces are preserved. Do not hard-wrap prose. Put the closing (e.g. Thanks,) and sender name on separate lines with a real newline, never joined on one line. For threaded drafts, the server appends the quoted conversation automatically; do not include quoted history."),
  timeZone: z.string().trim().min(1).max(100).refine((value) => {
    if (/^[+-]/.test(value)) return false
    try { new Intl.DateTimeFormat("en-US", { timeZone: value }); return true } catch { return false }
  }, "Use a valid IANA time zone.").optional().describe("User's IANA time zone (for example America/New_York). Pass the user's zone to format reply attribution like Gmail Web, including daylight saving time. When omitted, attribution keeps the original message Date header's offset, not the server's time zone."),
  threadId: z.string().trim().min(1).max(512).optional().describe("Gmail thread id to reply on. Required for replies and forwards; get it from the gmail-messages capability. When set, the draft is attached to that thread as a reply — keep the thread's subject (e.g. 'Re: …')."),
}).strict()

const createDraftBodySchema = draftMetadataSchema.extend({
  attachments: z.array(z.string().trim().min(1)).min(1).max(DIRECT_UPLOAD_MAX_FILES).optional().describe("Optional workspace file paths, 1 to 10 files totaling at most 4 MiB. File bytes stay outside model context. Requires a direct execute_capability call from a supporting OpenWork host; Code Mode and other MCP hosts are unsupported and create no draft. Do not retry without attachments."),
})

const directDraftPayloadSchema = draftMetadataSchema.extend({
  connectionId: z.string().trim().min(1).optional().describe("Selected native Google Workspace connection ID, or google-workspace for the legacy credential. An unavailable selection never falls back to another account."),
})

const createDraftResponseSchema = z.object({
  ok: z.literal(true),
  draftId: z.string(),
  messageId: z.string().nullable(),
  draftUrl: z.string().nullable().describe("Gmail URL for the ready-to-send draft. Always share draftUrl with the user so they can open the draft in Gmail for review and send."),
  threadUrl: z.string().nullable().describe("Gmail URL for the conversation thread returned by Gmail for this draft."),
  to: z.string(),
  subject: z.string(),
  threadId: z.string().nullable(),
  quotedHistoryIncluded: z.boolean().describe("True when quoted conversation history was included by the server or already present in the request body."),
  attachments: z.array(z.object({
    filename: z.string(),
    mimeType: z.string(),
    size: z.number().int().nonnegative(),
  })).optional(),
}).meta({ ref: "GoogleWorkspaceDraftResponse" })

const needsConnectionSchema = z.object({
  error: z.literal("needs_connection"),
  message: z.string(),
}).meta({ ref: "GoogleWorkspaceNeedsConnectionError" })

const missingThreadIdSchema = z.object({
  error: z.literal("missing_thread_id"),
  message: z.string(),
}).meta({ ref: "GoogleWorkspaceMissingThreadIdError" })

const upstreamErrorSchema = z.object({
  error: z.literal("google_api_error"),
  message: z.string(),
}).meta({ ref: "GoogleWorkspaceUpstreamError" })

const gmailMessagesQuerySchema = z.object({
  q: z.string().trim().min(1).max(1_000).optional().describe("Optional Gmail search query, using Gmail's search syntax."),
  maxResults: z.coerce.number().int().min(1).max(25).default(10).describe("Maximum messages to return, capped at 25."),
  pageToken: z.string().min(1).max(2048).optional().describe("nextPageToken from a previous page of the same Gmail search."),
})

const gmailMessageParamSchema = z.object({
  messageId: z.string().trim().min(1).max(512).describe("Gmail message id."),
})

const gmailAttachmentSchema = z.object({
  attachmentId: z.string(),
  filename: z.string(),
  mimeType: z.string(),
  size: z.number().nullable(),
}).meta({ ref: "GoogleWorkspaceGmailAttachment" })

const gmailMessageSummarySchema = z.object({
  id: z.string(),
  threadId: z.string(),
  from: z.string(),
  to: z.string(),
  bcc: z.string(),
  subject: z.string(),
  date: z.string(),
  snippet: z.string(),
}).meta({ ref: "GoogleWorkspaceGmailMessageSummary" })

const gmailMessageMetadataFields = {
  cc: z.string(),
  replyTo: z.string(),
  internalDate: z.number().int().nullable().describe("Gmail internal timestamp in epoch milliseconds, or null if unavailable."),
  labelIds: z.array(z.string()),
}

const gmailThreadParamSchema = z.object({
  threadId: z.string().trim().min(1).max(512).refine((id) => id !== "." && id !== "..").describe("Gmail thread id from a Gmail message."),
})

const gmailThreadMessageSchema = gmailMessageSummarySchema.extend(gmailMessageMetadataFields)
  .meta({ ref: "GoogleWorkspaceGmailThreadMessage" })

const gmailThreadResponseSchema = z.object({
  ok: z.literal(true),
  threadId: z.string(),
  historyId: z.string().optional(),
  messages: z.array(gmailThreadMessageSchema),
}).meta({ ref: "GoogleWorkspaceGmailThreadResponse" })

const gmailMessageSchema = gmailThreadMessageSchema.extend({
  body: z.string(),
  bodyTruncated: z.boolean().describe("Whether the returned body was trimmed to the message body limit."),
  attachments: z.array(gmailAttachmentSchema),
}).meta({ ref: "GoogleWorkspaceGmailMessage" })

const gmailMessagesResponseSchema = z.object({
  ok: z.literal(true),
  messages: z.array(gmailMessageSummarySchema),
  nextPageToken: z.string().optional(),
}).meta({ ref: "GoogleWorkspaceGmailMessagesResponse" })

const gmailMessageResponseSchema = z.object({
  ok: z.literal(true),
  message: gmailMessageSchema,
}).meta({ ref: "GoogleWorkspaceGmailMessageResponse" })

const gmailAttachmentParamSchema = z.object({
  messageId: z.string().trim().min(1).max(512).describe("Gmail message id that contains the attachment."),
  attachmentId: z.string().trim().min(1).max(2_048).describe("Attachment id from the gmail-message capability's attachments metadata."),
})

const gmailAttachmentResponseSchema = z.object({
  ok: z.literal(true),
  messageId: z.string(),
  attachmentId: z.string(),
  size: z.number().describe("Attachment size in bytes."),
  dataBase64: z.string().describe("Standard base64-encoded attachment bytes; decode locally to reconstruct the file."),
}).meta({ ref: "GoogleWorkspaceGmailAttachmentResponse" })

const calendarEventsQuerySchema = z.object({
  timeMin: z.string().datetime({ offset: true }).describe("Inclusive lower bound for event start time. RFC 3339 date-time with a UTC offset or Z, e.g. 2026-09-03T00:00:00+02:00 or 2026-09-02T22:00:00Z."),
  timeMax: z.string().datetime({ offset: true }).describe("Exclusive upper bound for event start time. RFC 3339 date-time with a UTC offset or Z, e.g. 2026-09-04T00:00:00+02:00 or 2026-09-03T22:00:00Z."),
  maxResults: z.coerce.number().int().min(1).max(100).default(25).describe("Maximum events to return, capped at 100."),
})

const calendarEventParamSchema = z.object({
  eventId: z.string().trim().min(1).max(512).describe("Google Calendar event id."),
})

const calendarEventSchema = z.object({
  id: z.string(),
  summary: z.string(),
  description: z.string(),
  location: z.string(),
  start: z.string(),
  end: z.string(),
  status: z.string(),
  htmlLink: z.string(),
  attendees: z.array(z.string()),
  meetLink: z.string().nullable(),
  recurringEventId: z.string().nullable().describe("Series master ID for a recurring occurrence; null for a one-time event or the master itself. Use the occurrence id to edit one meeting, this ID to edit the whole series."),
  recurrence: z.array(z.string()).nullable().describe("Recurrence rules on a series master; null on an expanded occurrence or a one-time event."),
}).meta({ ref: "GoogleWorkspaceCalendarEvent" })

const calendarEventsResponseSchema = z.object({
  ok: z.literal(true),
  events: z.array(calendarEventSchema),
}).meta({ ref: "GoogleWorkspaceCalendarEventsResponse" })

const createCalendarEventResponseSchema = z.object({
  ok: z.literal(true),
  eventId: z.string(),
  htmlLink: z.string(),
  summary: z.string(),
  start: z.string(),
  end: z.string(),
  meetLink: z.string().nullable(),
  recurrence: z.array(z.string()).nullable().describe("Google-confirmed recurrence rules for the created series; null for a one-time event. eventId is the series master ID."),
}).meta({ ref: "GoogleWorkspaceCreateCalendarEventResponse" })

const updateCalendarEventBodySchema = z.object({
  createMeetLink: z.literal(true).describe("Set true to add a Google Meet conferencing link to this existing event."),
}).meta({ ref: "GoogleWorkspaceUpdateCalendarEventBody" })

const updateCalendarEventResponseSchema = z.object({
  ok: z.literal(true),
  eventId: z.string(),
  htmlLink: z.string(),
  summary: z.string(),
  start: z.string(),
  end: z.string(),
  meetLink: z.string().nullable(),
}).meta({ ref: "GoogleWorkspaceUpdateCalendarEventResponse" })

const driveFilesQuerySchema = z.object({
  query: z.string().trim().min(1).max(500).optional().describe("Optional text to search in Drive file names and full text. Omit to list files."),
  maxResults: z.coerce.number().int().min(1).max(25).default(10).describe("Maximum files to return, capped at 25."),
  pageToken: z.string().min(1).max(2048).optional(),
  orderBy: z.enum(["folder,name_natural", "recency desc", "modifiedTime desc"]).optional(),
  filesOnly: z.enum(["true", "false"]).optional(),
  modifiedAfter: z.string().datetime({ offset: true }).optional().describe("Only files modified after this RFC3339 timestamp; follow nextPageToken to enumerate all matching files."),
  folderId: z.string().min(1).max(512).regex(/^[A-Za-z0-9_-]+$/).optional().describe("Limit to direct children of this folder."),
})

const driveFileParamSchema = z.object({
  fileId: z.string().trim().min(1).max(512).describe("Google Drive file id."),
})

const shareDriveFileBodySchema = z.object({
  type: z.enum(["user", "domain"]).describe("Use type=user to share with one person, or type=domain to share with the entire organization."),
  emailAddress: z.string().trim().email().max(320).optional().describe("Required when type=user; pass the person's email address, for example raghav@openworklabs.com."),
  domain: z.string().trim().min(1).max(255).optional().describe("Required when type=domain; pass the organization's Google Workspace domain, for example openworklabs.com."),
  role: z.enum(["reader", "commenter", "writer"]).default("reader").describe("Drive permission role to grant."),
  sendNotificationEmail: z.boolean().default(true).describe("Whether Google should email the recipient about the new access."),
}).strict().superRefine((input, context) => {
  if (input.type === "user" && !input.emailAddress) {
    context.addIssue({
      code: "custom",
      path: ["emailAddress"],
      message: "emailAddress is required when type is user.",
    })
  }
  if (input.type === "domain" && !input.domain) {
    context.addIssue({
      code: "custom",
      path: ["domain"],
      message: "domain is required when type is domain.",
    })
  }
}).meta({ ref: "GoogleWorkspaceShareDriveFileBody" })

const driveFileSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  mimeType: z.string(),
  modifiedTime: z.string(),
  webViewLink: z.string(),
  size: z.string().nullable(),
}).meta({ ref: "GoogleWorkspaceDriveFileSummary" })

const driveFilesResponseSchema = z.object({
  ok: z.literal(true),
  files: z.array(driveFileSummarySchema),
  nextPageToken: z.string().optional(),
  incompleteSearch: z.boolean().optional().describe("Google reports some drives were not searched; do not claim these are all matching files."),
}).meta({ ref: "GoogleWorkspaceDriveFilesResponse" })

const uploadDriveFileResponseSchema = z.object({
  ok: z.literal(true),
  file: driveFileSummarySchema,
}).meta({ ref: "GoogleWorkspaceUploadDriveFileResponse" })

const driveFileResponseSchema = z.object({
  ok: z.literal(true),
  file: driveFileSummarySchema.extend({
    content: z.string().nullable(),
    contentBase64: z.string().nullable().describe("Standard base64-encoded file bytes for binary files; decode to a workspace file. To upload, use the host's Google Workspace upload action with the workspace file path, if that action is available in the current client. There is no dataBase64 Drive upload capability."),
    encoding: z.enum(["text", "base64", "none"]),
    truncated: z.boolean(),
    contentUnavailableReason: z.enum(["file_too_large", "no_extractable_text", "extraction_timed_out"]).nullable().describe("file_too_large: over the inline limit, pull the file into the workspace instead. no_extractable_text: a PDF with no text layer, such as a scan. extraction_timed_out: reading a PDF's text took too long."),
    contentUnavailableHint: z.string().optional().describe("What to do instead when content is unavailable."),
  }),
}).meta({ ref: "GoogleWorkspaceDriveFileResponse" })

const shareDriveFileResponseSchema = z.object({
  ok: z.literal(true),
  fileId: z.string(),
  permissionId: z.string(),
  type: z.string(),
  role: z.string(),
}).meta({ ref: "GoogleWorkspaceShareDriveFileResponse" })

export type GoogleWorkspaceAccessToken =
  | { kind: "ok"; accessToken: string; account: ConnectedAccountRow; enabledScopes: string[]; enabledFeatures?: string[]; connectionId?: string }
  | { kind: "needs_connection"; message: string }
  | { kind: "google_api_error"; message: string }
  | NativeProviderPolicyError

export function gmailReadTokenError(token: Exclude<GoogleWorkspaceAccessToken, { kind: "ok" }>): {
  status: 403 | 409 | 502
  body: { error: typeof token.kind; message: string }
} {
  const status = token.kind === "policy_blocked" ? 403 : token.kind === "needs_connection" ? 409 : 502
  return { status, body: { error: token.kind, message: token.message } }
}

type CalendarConferenceData = {
  createRequest: {
    requestId: string
    conferenceSolutionKey: { type: "hangoutsMeet" }
  }
}

function gmailApiBase(): string {
  return (env.googleApiBaseUrl ?? "https://gmail.googleapis.com").replace(/\/+$/, "")
}

function calendarApiBase(): string {
  return (env.googleApiBaseUrl ?? "https://www.googleapis.com").replace(/\/+$/, "")
}

function driveApiBase(): string {
  return (env.googleApiBaseUrl ?? "https://www.googleapis.com").replace(/\/+$/, "")
}

export function missingScope(account: ConnectedAccountRow, anyOf: string[]): boolean {
  const scopes = account.scopes
  if (!Array.isArray(scopes) || scopes.length === 0) {
    return false
  }
  const provider = getNativeOAuthProvider("google-workspace")
  return !anyOf.some((scope) => scopes.includes(scope) || (provider && providerScopesSatisfy(provider, scopes, scope)))
}

function missingPermissionMessage(label: string): string {
  return `Your connected Google account is missing the ${label} permission. An admin can enable it on the Google Workspace connector in OpenWork Cloud -> Connectors; then reconnect that Google Workspace connection in OpenWork Cloud -> Your Connections.`
}

function driveReadPermissionMessage(account: ConnectedAccountRow): string | null {
  const scopes = account.scopes
  if (!Array.isArray(scopes) || scopes.length === 0) {
    return "OpenWork could not verify the Google Drive permissions granted to this connection. An organization admin must enable Read all Drive files, then reconnect Google Workspace and grant Drive read access."
  }
  const grantedScopes = new Set(scopes)
  if (grantedScopes.has(DRIVE_READ_SCOPE) || grantedScopes.has(DRIVE_FULL_SCOPE)) return null
  return "Your connected Google account does not grant Read all Drive files. The selected-file Drive permission can upload or share files created through OpenWork, but it cannot search or read your general Drive. An organization admin must enable Read all Drive files, then reconnect Google Workspace and grant Drive read access."
}

function isDeclaredTextFile(mimeType: string): boolean {
  return mimeType.startsWith("text/")
    || mimeType === "application/json"
    || mimeType === "application/xml"
    || mimeType === "application/javascript"
    || mimeType.endsWith("+json")
    || mimeType.endsWith("+xml")
}

async function googleWorkspaceToken(input: {
  organizationId: DenTypeId<"organization">
  orgMembershipId: DenTypeId<"member">
  connectionId?: string | null
}): Promise<GoogleWorkspaceAccessToken> {
  const provider = getNativeOAuthProvider("google-workspace")
  if (!provider) {
    return { kind: "google_api_error", message: "google-workspace provider is not registered." }
  }
  const memberTeams = await listTeamsForMember({
    organizationId: input.organizationId,
    memberId: input.orgMembershipId,
  })
  const teamIds = memberTeams.map((team) => team.id)
  const requestedConnectorId = input.connectionId === undefined
    ? readInternalCapabilityConnectorId(getContext().req.raw.headers)
    : input.connectionId
  let credentialProviderId: string | null
  if (requestedConnectorId) {
    const entries = await listNativeProviderUsableEntries({
      organizationId: input.organizationId,
      orgMembershipId: input.orgMembershipId,
      teamIds,
    })
    const selected = entries.find((entry) => entry.id === requestedConnectorId)
    credentialProviderId = selected?.nativeProviderKey === provider.providerId ? selected.id : null
  } else {
    credentialProviderId = await resolveDefaultNativeProviderCredentialId({
      organizationId: input.organizationId,
      orgMembershipId: input.orgMembershipId,
      nativeProviderKey: provider.providerId,
      teamIds,
    })
  }
  if (!credentialProviderId) {
    return await nativeProviderConnectionPolicyError(input.organizationId)
      ?? { kind: "needs_connection", message: CONNECT_GOOGLE_ACCOUNT_MESSAGE }
  }

  let token: Awaited<ReturnType<typeof getValidAccessToken>>
  try {
    token = await getValidAccessToken({
      provider,
      credentialProviderId,
      organizationId: input.organizationId,
      orgMembershipId: input.orgMembershipId,
    })
  } catch (error) {
    return { kind: "google_api_error", message: error instanceof Error ? error.message : "Google OAuth token refresh failed." }
  }
  if ("error" in token) {
    return { kind: "needs_connection", message: CONNECT_GOOGLE_ACCOUNT_MESSAGE }
  }

  const client = await getOrgOAuthClient(input.organizationId, credentialProviderId)
  const enabledFeatures = client ? clientSelectedFeatures(provider, client.extra) : []
  const enabledScopes = client ? resolveProviderScopes(provider, enabledFeatures) : []
  return { kind: "ok", accessToken: token.accessToken, account: token.account, enabledScopes, enabledFeatures, connectionId: credentialProviderId }
}

export type MemberCalendarRead =
  | { kind: "ok"; json: unknown }
  | { kind: "needs_connection" | "policy_blocked" | "missing_scope" | "google_api_error" }

export async function readMemberGoogleCalendar(input: {
  organizationId: DenTypeId<"organization">
  orgMembershipId: DenTypeId<"member">
  connectionId?: string | null
  timeMin: string
  timeMax: string
}): Promise<MemberCalendarRead> {
  const token = await googleWorkspaceToken({ organizationId: input.organizationId, orgMembershipId: input.orgMembershipId, connectionId: input.connectionId ?? null })
  if (token.kind !== "ok") return { kind: token.kind }
  if (missingScope(token.account, [CALENDAR_READ_SCOPE, CALENDAR_EVENTS_SCOPE])) return { kind: "missing_scope" }
  const url = new URL(`${calendarApiBase()}/calendar/v3/calendars/primary/events`)
  url.searchParams.set("timeMin", input.timeMin)
  url.searchParams.set("timeMax", input.timeMax)
  url.searchParams.set("singleEvents", "true")
  url.searchParams.set("showDeleted", "true")
  url.searchParams.set("orderBy", "startTime")
  url.searchParams.set("maxResults", "250")
  const response = await googleWorkspaceApiFetch(url, { headers: { authorization: `Bearer ${token.accessToken}` } })
  if (!response.ok) return { kind: "google_api_error" }
  return { kind: "ok", json: await readJson(response) }
}

export type MemberMailArrivals =
  | { kind: "ok"; messages: { from: string; subject: string; snippet: string; labels: string[] }[]; more: boolean }
  | { kind: "needs_connection" | "policy_blocked" | "missing_scope" | "google_api_error" }

export async function readMemberGmailArrivals(input: {
  organizationId: DenTypeId<"organization">
  orgMembershipId: DenTypeId<"member">
  connectionId: string
  since: number
  limit: number
}): Promise<MemberMailArrivals> {
  const token = await googleWorkspaceToken({ organizationId: input.organizationId, orgMembershipId: input.orgMembershipId, connectionId: input.connectionId })
  if (token.kind !== "ok") return { kind: token.kind }
  if (missingScope(token.account, [GMAIL_READ_SCOPE])) return { kind: "missing_scope" }
  const listUrl = new URL(`${gmailApiBase()}/gmail/v1/users/me/messages`)
  listUrl.searchParams.set("q", `after:${Math.floor(input.since / 1000)} -in:sent -in:drafts -in:chats -in:spam -in:trash`)
  listUrl.searchParams.set("maxResults", String(input.limit + 1))
  const listed = await googleWorkspaceApiFetch(listUrl, { headers: { authorization: `Bearer ${token.accessToken}` } })
  if (!listed.ok) return { kind: "google_api_error" }
  const ids = extractGmailMessageIds(await readJson(listed), input.limit + 1)
  const metadata = await fetchGmailMetadata(ids.slice(0, input.limit), token.accessToken, AbortSignal.timeout(GOOGLE_WORKSPACE_API_TIMEOUT_MS))
  if (!metadata.ok) return { kind: "google_api_error" }
  return {
    kind: "ok",
    more: ids.length > input.limit,
    messages: metadata.json.map((json) => {
      const message = extractGmailMessage(json)
      const labels: unknown = isRecordValue(json) ? json.labelIds : null
      return { from: message.from, subject: message.subject, snippet: message.snippet, labels: Array.isArray(labels) ? labels.filter((label): label is string => typeof label === "string") : [] }
    }),
  }
}

async function googleApiError(operation: string, response: Response) {
  const text = await response.text()
  return { error: "google_api_error" as const, message: `${operation} failed: ${response.status} ${text.slice(0, 300)}` }
}

function isRecordValue(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function googleErrorReasons(text: string): Set<string> {
  try {
    return parseGoogleError(JSON.parse(text)).reasons
  } catch {
    return new Set()
  }
}

async function googleDriveApiError(
  operation: string,
  response: Response,
  options: { generalRead?: boolean } = {},
): Promise<{
  status: 409 | 502
  body: { error: "needs_connection" | "google_api_error"; message: string }
}> {
  const text = await response.text()
  const error = { error: "google_api_error" as const, message: `${operation} failed: ${response.status} ${text.slice(0, 300)}` }
  const isFileReadOperation = operation === "Google Drive file metadata" || operation === "Google Drive file content"
  if (response.status === 404 && isFileReadOperation) {
    return {
      status: 502,
      body: {
        error: "google_api_error",
        message: `${operation} failed because Google Drive could not find the requested item. The connected account may not be able to see it, the file ID may be incorrect, or the item may have been deleted.`,
      },
    }
  }
  if (!isGoogleAuthorizationFailure(response.status, googleErrorReasons(text))) return { status: 502, body: error }
  return {
    status: 409,
    body: {
      error: "needs_connection",
      message: options.generalRead
        ? "Google rejected this connection's Drive authorization. An organization admin must enable Read all Drive files, then reconnect Google Workspace and grant Drive read access."
        : "Google rejected this connection's Drive authorization. Reconnect Google Workspace and grant the enabled Drive permissions, then retry.",
    },
  }
}

async function googleWorkspaceApiFetch(input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> {
  const timeoutSignal = AbortSignal.timeout(GOOGLE_WORKSPACE_API_TIMEOUT_MS)
  const signal = init?.signal ? AbortSignal.any([init.signal, timeoutSignal]) : timeoutSignal
  return fetch(input, {
    ...init,
    signal,
  })
}

type GmailMetadataFetchResult =
  | { ok: true; json: unknown }
  | { ok: false; error: { error: "google_api_error"; message: string } }

async function fetchGmailMetadata(
  ids: readonly string[],
  accessToken: string,
  signal: AbortSignal,
): Promise<
  | { ok: true; json: unknown[] }
  | { ok: false; error: { error: "google_api_error"; message: string } }
> {
  const results = new Array<unknown>(ids.length)
  const controller = new AbortController()
  const metadataSignal = AbortSignal.any([signal, controller.signal])
  let nextIndex = 0
  let stopped = false
  let firstError: GmailMetadataFetchResult & { ok: false } | undefined
  const stop = (error: GmailMetadataFetchResult & { ok: false }) => {
    if (firstError) return
    firstError = error
    stopped = true
    controller.abort()
  }
  const workerCount = Math.min(GMAIL_METADATA_CONCURRENCY, ids.length)
  const workers = Array.from({ length: workerCount }, async () => {
    while (!stopped && nextIndex < ids.length) {
      const index = nextIndex
      nextIndex += 1
      const id = ids[index]
      if (id === undefined) continue
      try {
        const messageUrl = new URL(`${gmailApiBase()}/gmail/v1/users/me/messages/${encodeURIComponent(id)}`)
        messageUrl.searchParams.set("format", "metadata")
        messageUrl.searchParams.append("metadataHeaders", "From")
        messageUrl.searchParams.append("metadataHeaders", "To")
        messageUrl.searchParams.append("metadataHeaders", "Bcc")
        messageUrl.searchParams.append("metadataHeaders", "Subject")
        messageUrl.searchParams.append("metadataHeaders", "Date")
        const response = await googleWorkspaceApiFetch(messageUrl, {
          headers: { authorization: `Bearer ${accessToken}` },
          signal: metadataSignal,
        })
        if (!response.ok) {
          stop({ ok: false, error: await googleApiError("Gmail message metadata", response) })
          continue
        }
        results[index] = await readJson(response)
      } catch {
        stop({
          ok: false,
          error: {
            error: "google_api_error",
            message: "Gmail message metadata failed before Google returned a response.",
          },
        })
      }
    }
  })
  await Promise.all(workers)
  if (firstError) return firstError
  return { ok: true, json: results }
}

async function readJson(response: Response): Promise<unknown> {
  const body: unknown = await response.json()
  return body
}

function buildCalendarConferenceData(): CalendarConferenceData {
  return {
    createRequest: {
      requestId: `openwork-${randomUUID()}`,
      conferenceSolutionKey: { type: "hangoutsMeet" },
    },
  }
}

function directUploadFiles(form: FormData) {
  const files = form.getAll("file").filter((value): value is File => value instanceof File)
  if (files.length < 1 || files.length > DIRECT_UPLOAD_MAX_FILES) return null
  const totalBytes = files.reduce((total, file) => total + file.size, 0)
  if (files.some((file) => file.size < 1) || totalBytes > DIRECT_UPLOAD_MAX_BYTES) return null
  return files
}

function directUploadAttachments(files: File[]): Promise<GmailDraftAttachment[]> {
  return Promise.all(files.map(async (file) => {
    const mimeType = file.type.split(";", 1)[0]?.trim() ?? ""
    return {
      filename: file.name.replace(/[\r\n]/g, " ").trim(),
      mimeType: /^[!#$%&'*+.^_`|~0-9A-Za-z-]+\/[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(mimeType)
        ? mimeType
        : "application/octet-stream",
      content: Buffer.from(await file.arrayBuffer()),
    }
  }))
}

type OrganizationContext = NonNullable<OrgRouteVariables["organizationContext"]>

async function executeGmailDraft(
  input: z.infer<typeof createDraftBodySchema>,
  payload: OrganizationContext,
  attachments: GmailDraftAttachment[],
  connectionId?: string | null,
): Promise<{ status: 200 | 400 | 403 | 409 | 422 | 502; body: Record<string, unknown> }> {
  const { to, cc, bcc, subject, body, threadId } = input
  if (!threadId && GMAIL_REPLY_SUBJECT_RE.test(subject)) {
    return {
      status: 400,
      body: {
        error: "missing_thread_id",
        message: "Subject looks like a reply but threadId is missing. Fetch the thread with the gmail-messages capability and pass threadId so the draft stays on the conversation. Only omit threadId for brand-new emails.",
      },
    }
  }

  const token = await googleWorkspaceToken({
    organizationId: payload.organization.id,
    orgMembershipId: payload.currentMember.id,
    connectionId,
  })
  if (token.kind === "google_api_error") {
    return { status: 502, body: { error: "google_api_error", message: token.message } }
  }
  if (token.kind === "needs_connection" || token.kind === "policy_blocked") {
    return { status: token.kind === "policy_blocked" ? 403 : 409, body: { error: token.kind, message: token.message } }
  }

  if (threadId && missingScope(token.account, [GMAIL_READ_SCOPE])) {
    return { status: 409, body: { error: "needs_connection", message: missingPermissionMessage("Gmail read") } }
  }
  if (input.attachments) {
    return { status: 422, body: gmailFileInputPreflight }
  }

  const headers: { name: string; value: string }[] = []
  let draftQuote: GmailDraftQuote | undefined
  let quotedHistoryIncluded = false
  if (threadId) {
    const threadUrl = new URL(`${gmailApiBase()}/gmail/v1/users/me/threads/${encodeURIComponent(threadId)}`)
    threadUrl.searchParams.set("format", "full")
    const threadResponse = await googleWorkspaceApiFetch(threadUrl, {
      headers: { authorization: `Bearer ${token.accessToken}` },
    })
    if (!threadResponse.ok) {
      return { status: 502, body: await googleApiError("Gmail thread read", threadResponse) }
    }

    const thread = await readJson(threadResponse)
    const replyContext = extractGmailThreadReplyContext(thread)
    if (!replyContext) {
      return { status: 502, body: { error: "google_api_error", message: "Gmail thread has no Message-ID metadata; cannot build a threaded reply draft." } }
    }
    headers.push(
      { name: "In-Reply-To", value: replyContext.lastMessageId },
      { name: "References", value: replyContext.references },
    )

    if (gmailBodyHasQuotedHistory(body)) {
      quotedHistoryIncluded = true
    } else {
      const quote = extractGmailThreadQuoteInput(thread)
      if (quote) {
        draftQuote = buildGmailQuote({ ...quote, timeZone: input.timeZone })
        quotedHistoryIncluded = true
      }
    }
  }

  const message: { raw: string; threadId?: string } = {
    raw: buildGmailDraftRaw({ to, cc, bcc, subject, body, quote: draftQuote, headers, attachments }),
  }
  if (threadId) message.threadId = threadId
  const response = await googleWorkspaceApiFetch(`${gmailApiBase()}/gmail/v1/users/me/drafts`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token.accessToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ message }),
  })
  const responseText = await response.text()
  if (!response.ok) {
    return {
      status: 502,
      body: { error: "google_api_error", message: `Gmail draft create failed: ${response.status} ${responseText.slice(0, 300)}` },
    }
  }

  const { draftId, messageId, threadId: returnedThreadId } = readGmailDraftIds(responseText)
  if (!draftId) {
    return { status: 502, body: { error: "google_api_error", message: "Gmail returned no draft id." } }
  }
  const result: Record<string, unknown> = {
    ok: true,
    draftId,
    messageId,
    draftUrl: gmailDraftUrl(messageId, token.account.externalAccountId ?? undefined),
    threadUrl: gmailThreadUrl(returnedThreadId, token.account.externalAccountId ?? undefined),
    to,
    subject,
    threadId: returnedThreadId,
    quotedHistoryIncluded,
  }
  if (attachments.length > 0) {
    result.attachments = attachments.map((attachment) => ({
      filename: attachment.filename,
      mimeType: attachment.mimeType,
      size: attachment.content.byteLength,
    }))
  }
  return { status: 200, body: result }
}

export function registerGoogleWorkspaceRoutes<T extends { Variables: OrgRouteVariables }>(app: Hono<T>) {
  app.use("/v1/capabilities/google-workspace/*", contextStorage())
  app.use("/v1/direct-uploads/google-workspace/*", contextStorage())
  app.use("/v1/direct-downloads/google-workspace/*", contextStorage())
  const actionDependencies = { token: googleWorkspaceToken, fetch: googleWorkspaceApiFetch }
  registerGoogleDriveUploadRoutes(app, actionDependencies)
  registerGoogleDriveFileRoutes(app, actionDependencies)
  registerGoogleDocumentEditorRoutes(app, actionDependencies)
  registerGmailManagementRoutes(app, actionDependencies)
  registerGoogleProductivityManagementRoutes(app, actionDependencies)
  registerGoogleDocumentRoutes(app, actionDependencies)
  registerGoogleChatRoutes(app, actionDependencies)

  app.post(
    "/v1/direct-uploads/google-workspace/drive-files",
    describeRoute({
      "x-mcp": false,
      tags: ["Direct uploads"],
      security: [{ mcpAccessToken: [] }],
      summary: "Upload one multipart workspace file directly to Google Drive",
      description: "Authenticated host transport for openwork-cloud-uploads. Uploads one non-empty file up to 4 MiB. Optional multipart connectionId selects a native Google Workspace connection (google-workspace or emc_...); unavailable selections never fall back to the default. The route immediately forwards the file to Google and does not persist it or expose its bytes to the model. Larger files use drive-upload-sessions when enabled.",
      responses: {
        200: jsonResponse("Google Drive file uploaded.", uploadDriveFileResponseSchema),
        400: jsonResponse("The multipart upload was invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        409: jsonResponse("The calling member has not connected their Google account or is missing permission.", needsConnectionSchema),
        502: jsonResponse("Google rejected the request.", upstreamErrorSchema),
      },
    }),
    cloudTransportRoute(),
    bodyLimit({
      maxSize: DIRECT_UPLOAD_BODY_MAX_BYTES,
      onError: (c) => c.json({ error: "invalid_request", message: "Direct upload request is too large." }, 413),
    }),
    async (c) => {
      const form = await c.req.formData()
      const files = directUploadFiles(form)
      if (!files || files.length !== 1) {
        return c.json({ error: "invalid_request", message: "Upload exactly one non-empty file up to 4 MiB." }, 400)
      }
      const connectionId = form.get("connectionId")
      if (connectionId !== null && (typeof connectionId !== "string" || !/^(google-workspace|emc_[A-Za-z0-9]+)$/.test(connectionId))) {
        return c.json({ error: "invalid_request", message: "connectionId must identify a native Google Workspace connection." }, 400)
      }
      const payload = c.get("organizationContext")
      const token = await googleWorkspaceToken({
        organizationId: payload.organization.id,
        orgMembershipId: payload.currentMember.id,
        connectionId: connectionId ?? undefined,
      })
      if (token.kind === "google_api_error") {
        return c.json({ error: "google_api_error", message: token.message }, 502)
      }
      if (token.kind === "needs_connection" || token.kind === "policy_blocked") {
        return c.json({ error: token.kind, message: token.message }, token.kind === "policy_blocked" ? 403 : 409)
      }
      if (missingScope(token.account, [DRIVE_FILE_SCOPE, DRIVE_FULL_SCOPE])) {
        return c.json({ error: "needs_connection", message: missingPermissionMessage("Google Drive write") }, 409)
      }

      const file = files[0]
      if (!file) return c.json({ error: "invalid_request", message: "A file is required." }, 400)
      const folderIdValue = form.get("folderId")
      const folderId = typeof folderIdValue === "string" ? folderIdValue.trim() : ""
      const metadata: { name: string; parents?: string[] } = { name: file.name }
      if (folderId) metadata.parents = [folderId]
      const boundary = `openwork-${randomUUID()}`
      const url = new URL(`${driveApiBase()}/upload/drive/v3/files`)
      url.searchParams.set("uploadType", "multipart")
      url.searchParams.set("supportsAllDrives", "true")
      url.searchParams.set("fields", "id,name,mimeType,modifiedTime,webViewLink,size")
      const uploadBody = buildDriveMultipartUpload({
        metadata,
        content: Buffer.from(await file.arrayBuffer()),
        mimeType: file.type || "application/octet-stream",
        boundary,
      })
      const uploadBodyBytes = new Uint8Array(uploadBody.byteLength)
      uploadBodyBytes.set(uploadBody)
      const response = await googleWorkspaceApiFetch(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token.accessToken}`,
          "content-type": `multipart/related; boundary=${boundary}`,
        },
        body: uploadBodyBytes,
      })
      if (!response.ok) {
        const error = await googleDriveApiError("Google Drive file upload", response)
        return error.status === 409 ? c.json(error.body, 409) : c.json(error.body, 502)
      }
      const uploadedFile = extractDriveFiles({ files: [await readJson(response)] })[0]
      if (!uploadedFile?.id) {
        return c.json({ error: "google_api_error", message: "Google Drive returned no file id." }, 502)
      }
      return c.json({ ok: true, file: uploadedFile })
    },
  )

  app.post(
    "/v1/direct-uploads/google-workspace/gmail-drafts",
    describeRoute({
      "x-mcp": false,
      tags: ["Direct uploads"],
      security: [{ mcpAccessToken: [] }],
      summary: "Create a Gmail draft with direct multipart workspace attachments",
      description: "Authenticated host transport for openwork-cloud-uploads. The route immediately creates the draft and does not persist attachment bytes or expose them to the model.",
      responses: {
        200: jsonResponse("Gmail draft created.", createDraftResponseSchema),
        400: jsonResponse("The multipart draft request was invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        409: jsonResponse("The calling member has not connected their Google account or is missing permission.", needsConnectionSchema),
        502: jsonResponse("Google rejected the request.", upstreamErrorSchema),
      },
    }),
    cloudTransportRoute(),
    bodyLimit({
      maxSize: DIRECT_UPLOAD_BODY_MAX_BYTES,
      onError: (c) => c.json({ error: "invalid_request", message: "Direct upload request is too large." }, 413),
    }),
    async (c) => {
      const form = await c.req.formData()
      const files = directUploadFiles(form)
      if (!files) {
        return c.json({ error: "invalid_request", message: "Attach between one and ten non-empty files totaling up to 4 MiB." }, 400)
      }
      const payloadValue = form.get("payload")
      if (typeof payloadValue !== "string") {
        return c.json({ error: "invalid_request", message: "Draft payload is required." }, 400)
      }
      let payloadJson: unknown
      try {
        payloadJson = JSON.parse(payloadValue)
      } catch {
        return c.json({ error: "invalid_request", message: "Draft payload must be valid JSON." }, 400)
      }
      const parsed = directDraftPayloadSchema.safeParse(payloadJson)
      if (!parsed.success) {
        return c.json({ error: "invalid_request", details: parsed.error.flatten() }, 400)
      }
      const attachments = await directUploadAttachments(files)
      if (attachments.some((attachment) => !attachment.filename)) {
        return c.json({ error: "invalid_request", message: "Every attachment requires a filename." }, 400)
      }
      const result = await executeGmailDraft(parsed.data, c.get("organizationContext"), attachments, parsed.data.connectionId ?? null)
      return c.json(result.body, result.status)
    },
  )

  app.get(
    "/v1/capabilities/google-workspace/gmail-messages",
    describeRoute({
      "x-mcp": true,
      tags: ["Capability Sources"],
      summary: "List or search Gmail messages as the calling member",
      description: "Reads and searches inbox mail in the calling member's Gmail mailbox, using the Google account they connected through the org Google Workspace connection. Returns needs_connection when the member has not connected their Google account yet or the connection lacks Gmail read permission.",
      responses: {
        200: jsonResponse("Gmail messages returned.", gmailMessagesResponseSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        409: jsonResponse("The calling member has not connected their Google account or is missing permission.", needsConnectionSchema),
        502: jsonResponse("Google rejected the request.", upstreamErrorSchema),
      },
    }),
    orgMemberRoute(),
    queryValidator(gmailMessagesQuerySchema),
    async (c) => {
      const payload = c.get("organizationContext")
      const token = await googleWorkspaceToken({
        organizationId: payload.organization.id,
        orgMembershipId: payload.currentMember.id,
      })
      if (token.kind === "google_api_error") {
        return c.json({ error: "google_api_error", message: token.message }, 502)
      }
      if (token.kind === "needs_connection" || token.kind === "policy_blocked") {
        return c.json({ error: token.kind, message: token.message }, token.kind === "policy_blocked" ? 403 : 409)
      }
      if (missingScope(token.account, [GMAIL_READ_SCOPE])) {
        return c.json({ error: "needs_connection", message: missingPermissionMessage("Gmail read") }, 409)
      }

      const query = c.req.valid("query")
      const listUrl = new URL(`${gmailApiBase()}/gmail/v1/users/me/messages`)
      if (query.q) listUrl.searchParams.set("q", query.q)
      listUrl.searchParams.set("maxResults", String(query.maxResults))
      if (query.pageToken) listUrl.searchParams.set("pageToken", query.pageToken)

      const listResponse = await googleWorkspaceApiFetch(listUrl, {
        headers: { authorization: `Bearer ${token.accessToken}` },
      })
      if (!listResponse.ok) {
        return c.json(await googleApiError("Gmail messages list", listResponse), 502)
      }

      const listed = await readJson(listResponse)
      const ids = extractGmailMessageIds(listed, 25)
      const metadata = await fetchGmailMetadata(ids, token.accessToken, c.req.raw.signal)
      if (!metadata.ok) {
        return c.json(metadata.error, 502)
      }
      const messages: z.infer<typeof gmailMessageSummarySchema>[] = metadata.json.map((json) => {
        const message = extractGmailMessage(json)
        return {
          id: message.id,
          threadId: message.threadId,
          from: message.from,
          to: message.to,
          bcc: message.bcc,
          subject: message.subject,
          date: message.date,
          snippet: message.snippet,
        }
      })

      return c.json({ ok: true, messages, ...(isRecordValue(listed) && typeof listed.nextPageToken === "string" ? { nextPageToken: listed.nextPageToken } : {}) })
    },
  )

  app.get(
    "/v1/capabilities/google-workspace/gmail-message/:messageId",
    describeRoute({
      "x-mcp": true,
      tags: ["Capability Sources"],
      summary: "Read a Gmail message with its plain-text body as the calling member",
      description: "Reads one Gmail message, including decoded plain-text body content and attachment metadata, using the calling member's connected Google Workspace account. To download an attachment's bytes, pass its attachmentId to the gmail-attachment capability.",
      responses: {
        200: jsonResponse("Gmail message returned.", gmailMessageResponseSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        409: jsonResponse("The calling member has not connected their Google account or is missing permission.", needsConnectionSchema),
        502: jsonResponse("Google rejected the request.", upstreamErrorSchema),
      },
    }),
    orgMemberRoute(),
    paramValidator(gmailMessageParamSchema),
    async (c) => {
      const payload = c.get("organizationContext")
      const token = await googleWorkspaceToken({
        organizationId: payload.organization.id,
        orgMembershipId: payload.currentMember.id,
      })
      if (token.kind === "google_api_error") {
        return c.json({ error: "google_api_error", message: token.message }, 502)
      }
      if (token.kind === "needs_connection" || token.kind === "policy_blocked") {
        return c.json({ error: token.kind, message: token.message }, token.kind === "policy_blocked" ? 403 : 409)
      }
      if (missingScope(token.account, [GMAIL_READ_SCOPE])) {
        return c.json({ error: "needs_connection", message: missingPermissionMessage("Gmail read") }, 409)
      }

      const { messageId } = c.req.valid("param")
      const messageUrl = new URL(`${gmailApiBase()}/gmail/v1/users/me/messages/${encodeURIComponent(messageId)}`)
      messageUrl.searchParams.set("format", "full")
      const response = await googleWorkspaceApiFetch(messageUrl, {
        headers: { authorization: `Bearer ${token.accessToken}` },
      })
      if (!response.ok) {
        return c.json(await googleApiError("Gmail message read", response), 502)
      }

      return c.json({ ok: true, message: extractGmailMessage(await readJson(response)) })
    },
  )

  app.get(
    "/v1/capabilities/google-workspace/gmail-thread/:threadId",
    describeRoute({
      "x-mcp": true,
      tags: ["Capability Sources"],
      summary: "Read a Gmail thread by ID as the calling member",
      description: "Lists messages in a Gmail conversation in chronological order, with headers, snippets and per-message label IDs but no bodies. Use the threadId from a Gmail message.",
      responses: {
        200: jsonResponse("Gmail thread metadata returned.", gmailThreadResponseSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        403: jsonResponse("The connection is blocked by organization policy.", z.object({ error: z.literal("policy_blocked"), message: z.string() })),
        404: jsonResponse("Gmail thread read is disabled.", z.object({ error: z.literal("feature_disabled"), feature: z.literal("gmailThreadRead") })),
        409: jsonResponse("The calling member has not connected their Google account or is missing permission.", needsConnectionSchema),
        502: jsonResponse("Google rejected the request.", upstreamErrorSchema),
      },
    }),
    orgMemberRoute(),
    requireFeature("gmailThreadRead"),
    paramValidator(gmailThreadParamSchema),
    async (c) => {
      const payload = c.get("organizationContext")
      const token = await googleWorkspaceToken({
        organizationId: payload.organization.id,
        orgMembershipId: payload.currentMember.id,
      })
      if (token.kind !== "ok") {
        const { body, status } = gmailReadTokenError(token)
        return c.json(body, status)
      }
      if (missingScope(token.account, [GMAIL_READ_SCOPE])) {
        return c.json({ error: "needs_connection", message: missingPermissionMessage("Gmail read") }, 409)
      }

      const { threadId } = c.req.valid("param")
      const threadUrl = new URL(`${gmailApiBase()}/gmail/v1/users/me/threads/${encodeURIComponent(threadId)}`)
      threadUrl.searchParams.set("format", "metadata")
      for (const header of ["From", "To", "Cc", "Bcc", "Reply-To", "Subject", "Date"]) {
        threadUrl.searchParams.append("metadataHeaders", header)
      }
      try {
        const response = await googleWorkspaceApiFetch(threadUrl, {
          headers: { authorization: `Bearer ${token.accessToken}` },
          signal: c.req.raw.signal,
        })
        if (!response.ok) {
          return c.json(await googleApiError("Gmail thread read", response), 502)
        }
        return c.json({ ok: true, ...extractGmailThreadMetadata(await readJson(response), threadId) })
      } catch {
        return c.json({ error: "google_api_error", message: "Gmail thread read failed." }, 502)
      }
    },
  )

  app.get(
    "/v1/capabilities/google-workspace/gmail-attachment/:messageId/:attachmentId",
    describeRoute({
      "x-mcp": true,
      tags: ["Capability Sources"],
      summary: "Download a Gmail attachment's bytes as the calling member",
      description: "Downloads one Gmail attachment (file) as base64-encoded bytes, using the messageId and the attachmentId from the gmail-message capability's attachments metadata. Decode dataBase64 locally to reconstruct the file, e.g. a PDF or spreadsheet, then extract its contents.",
      responses: {
        200: jsonResponse("Gmail attachment returned.", gmailAttachmentResponseSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        409: jsonResponse("The calling member has not connected their Google account or is missing permission.", needsConnectionSchema),
        502: jsonResponse("Google rejected the request.", upstreamErrorSchema),
      },
    }),
    orgMemberRoute(),
    paramValidator(gmailAttachmentParamSchema),
    async (c) => {
      const payload = c.get("organizationContext")
      const token = await googleWorkspaceToken({
        organizationId: payload.organization.id,
        orgMembershipId: payload.currentMember.id,
      })
      if (token.kind === "google_api_error") {
        return c.json({ error: "google_api_error", message: token.message }, 502)
      }
      if (token.kind === "needs_connection" || token.kind === "policy_blocked") {
        return c.json({ error: token.kind, message: token.message }, token.kind === "policy_blocked" ? 403 : 409)
      }
      if (missingScope(token.account, [GMAIL_READ_SCOPE])) {
        return c.json({ error: "needs_connection", message: missingPermissionMessage("Gmail read") }, 409)
      }

      const { messageId, attachmentId } = c.req.valid("param")
      const url = new URL(`${gmailApiBase()}/gmail/v1/users/me/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`)
      const response = await googleWorkspaceApiFetch(url, {
        headers: { authorization: `Bearer ${token.accessToken}` },
      })
      if (!response.ok) {
        return c.json(await googleApiError("Gmail attachment download", response), 502)
      }

      const attachment = extractGmailAttachmentData(await readJson(response))
      if (!attachment) {
        return c.json({ error: "google_api_error", message: "Gmail attachment download returned no data." }, 502)
      }

      return c.json({ ok: true, messageId, attachmentId, size: attachment.size, dataBase64: attachment.dataBase64 })
    },
  )

  app.get(
    "/v1/capabilities/google-workspace/calendar-events",
    describeRoute({
      "x-mcp": true,
      tags: ["Capability Sources"],
      summary: "List Google Calendar events in a time range as the calling member",
      description: "Lists primary-calendar events for the calling member in a requested ISO time range. Recurring meetings are expanded into occurrences; recurringEventId identifies the series master. Use an occurrence id to edit one meeting, or the master ID to edit the whole recurrence series.",
      responses: {
        200: jsonResponse("Google Calendar events returned.", calendarEventsResponseSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        409: jsonResponse("The calling member has not connected their Google account or is missing permission.", needsConnectionSchema),
        502: jsonResponse("Google rejected the request.", upstreamErrorSchema),
      },
    }),
    orgMemberRoute(),
    queryValidator(calendarEventsQuerySchema),
    async (c) => {
      const payload = c.get("organizationContext")
      const token = await googleWorkspaceToken({
        organizationId: payload.organization.id,
        orgMembershipId: payload.currentMember.id,
      })
      if (token.kind === "google_api_error") {
        return c.json({ error: "google_api_error", message: token.message }, 502)
      }
      if (token.kind === "needs_connection" || token.kind === "policy_blocked") {
        return c.json({ error: token.kind, message: token.message }, token.kind === "policy_blocked" ? 403 : 409)
      }
      if (missingScope(token.account, [CALENDAR_READ_SCOPE, CALENDAR_EVENTS_SCOPE])) {
        return c.json({ error: "needs_connection", message: missingPermissionMessage("Google Calendar read") }, 409)
      }

      const query = c.req.valid("query")
      const url = new URL(`${calendarApiBase()}/calendar/v3/calendars/primary/events`)
      url.searchParams.set("timeMin", query.timeMin)
      url.searchParams.set("timeMax", query.timeMax)
      url.searchParams.set("singleEvents", "true")
      url.searchParams.set("orderBy", "startTime")
      url.searchParams.set("maxResults", String(query.maxResults))

      const response = await googleWorkspaceApiFetch(url, {
        headers: { authorization: `Bearer ${token.accessToken}` },
      })
      if (!response.ok) {
        return c.json(await googleApiError("Google Calendar events list", response), 502)
      }

      return c.json({ ok: true, events: extractCalendarEvents(await readJson(response)) })
    },
  )

  app.post(
    "/v1/capabilities/google-workspace/calendar-events",
    describeRoute({
      "x-mcp": true,
      tags: ["Capability Sources"],
      summary: "Create a Google Calendar event (one-time or recurring series) as the calling member",
      description: "Create a recurring meeting, repeat weekly, or create a one-time event on the member's primary calendar. For recurrence writes, pass structured recurrence or advanced rrule (not both), a finite count/until, and an explicit IANA timeZone. eventId identifies the new series master. Set createMeetLink to request a Google Meet link.",
      responses: {
        200: jsonResponse("Google Calendar event created.", createCalendarEventResponseSchema),
        400: jsonResponse("Invalid recurrence, missing IANA timeZone, or recurring meetings disabled.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        409: jsonResponse("The calling member has not connected their Google account or is missing permission.", needsConnectionSchema),
        502: jsonResponse("Google rejected the request.", upstreamErrorSchema),
      },
    }),
    orgMemberRoute(),
    jsonValidator(createCalendarEventBodySchema),
    async (c) => {
      const payload = c.get("organizationContext")
      const input = c.req.valid("json")
      const token = await googleWorkspaceToken({
        organizationId: payload.organization.id,
        orgMembershipId: payload.currentMember.id,
      })
      if (token.kind === "google_api_error") {
        return c.json({ error: "google_api_error", message: token.message }, 502)
      }
      if (token.kind === "needs_connection" || token.kind === "policy_blocked") {
        return c.json({ error: token.kind, message: token.message }, token.kind === "policy_blocked" ? 403 : 409)
      }
      if (missingScope(token.account, [CALENDAR_EVENTS_SCOPE])) {
        return c.json({ error: "needs_connection", message: missingPermissionMessage("Google Calendar write") }, 409)
      }

      const url = new URL(`${calendarApiBase()}/calendar/v3/calendars/primary/events`)
      const eventPayload = buildCalendarEventPayload(input)
      if (input.createMeetLink) {
        url.searchParams.set("conferenceDataVersion", "1")
        eventPayload.conferenceData = buildCalendarConferenceData()
      }

      const response = await googleWorkspaceApiFetch(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token.accessToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(eventPayload),
      })
      if (!response.ok) {
        return c.json(await googleApiError("Google Calendar event create", response), 502)
      }

      const event = extractCalendarEvents({ items: [await readJson(response)] })[0]
      if (!event?.id) {
        return c.json({ error: "google_api_error", message: "Google Calendar returned no event id." }, 502)
      }

      if (eventPayload.recurrence && (event.status === "cancelled" || event.recurringEventId
        || !calendarRecurrenceMatches(eventPayload.recurrence, event.recurrence))) {
        return c.json({ error: "google_api_error", message: "Google did not confirm the requested recurrence. The event may have been created; check the calendar before retrying." }, 502)
      }
      return c.json({
        ok: true,
        eventId: event.id,
        htmlLink: event.htmlLink,
        summary: event.summary,
        start: event.start,
        end: event.end,
        meetLink: event.meetLink,
        recurrence: event.recurrence,
      })
    },
  )

  app.patch(
    "/v1/capabilities/google-workspace/calendar-event/:eventId",
    describeRoute({
      "x-mcp": true,
      tags: ["Capability Sources"],
      summary: "Add a Google Meet link to a Calendar event",
      description: "Updates one primary-calendar event by id to request Google Meet conferencing, using the calling member's connected Google Workspace account. Use this for an existing event that needs a Meet link without creating a duplicate.",
      responses: {
        200: jsonResponse("Google Calendar event updated.", updateCalendarEventResponseSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        409: jsonResponse("The calling member has not connected their Google account or is missing permission.", needsConnectionSchema),
        502: jsonResponse("Google rejected the request.", upstreamErrorSchema),
      },
    }),
    orgMemberRoute(),
    paramValidator(calendarEventParamSchema),
    jsonValidator(updateCalendarEventBodySchema),
    async (c) => {
      const payload = c.get("organizationContext")
      const token = await googleWorkspaceToken({
        organizationId: payload.organization.id,
        orgMembershipId: payload.currentMember.id,
      })
      if (token.kind === "google_api_error") {
        return c.json({ error: "google_api_error", message: token.message }, 502)
      }
      if (token.kind === "needs_connection" || token.kind === "policy_blocked") {
        return c.json({ error: token.kind, message: token.message }, token.kind === "policy_blocked" ? 403 : 409)
      }
      if (missingScope(token.account, [CALENDAR_EVENTS_SCOPE])) {
        return c.json({ error: "needs_connection", message: missingPermissionMessage("Google Calendar write") }, 409)
      }

      const { eventId } = c.req.valid("param")
      const url = new URL(`${calendarApiBase()}/calendar/v3/calendars/primary/events/${encodeURIComponent(eventId)}`)
      url.searchParams.set("conferenceDataVersion", "1")
      const response = await googleWorkspaceApiFetch(url, {
        method: "PATCH",
        headers: {
          authorization: `Bearer ${token.accessToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ conferenceData: buildCalendarConferenceData() }),
      })
      if (!response.ok) {
        return c.json(await googleApiError("Google Calendar event update", response), 502)
      }

      const event = extractCalendarEvents({ items: [await readJson(response)] })[0]
      if (!event?.id) {
        return c.json({ error: "google_api_error", message: "Google Calendar returned no event id." }, 502)
      }

      return c.json({
        ok: true,
        eventId: event.id,
        htmlLink: event.htmlLink,
        summary: event.summary,
        start: event.start,
        end: event.end,
        meetLink: event.meetLink,
      })
    },
  )

  app.get(
    "/v1/capabilities/google-workspace/drive-files",
    describeRoute({
      "x-mcp": true,
      tags: ["Capability Sources"],
      summary: "Search Google Drive files as the calling member",
      description: "Lists or searches Drive files, including an optional modifiedAfter date and direct-parent folder filter. Follow nextPageToken until absent, and honor incompleteSearch before claiming complete coverage.",
      responses: {
        200: jsonResponse("Google Drive files returned.", driveFilesResponseSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        409: jsonResponse("The calling member has not connected their Google account or is missing permission.", needsConnectionSchema),
        502: jsonResponse("Google rejected the request.", upstreamErrorSchema),
      },
    }),
    orgMemberRoute(),
    queryValidator(driveFilesQuerySchema),
    async (c) => {
      const payload = c.get("organizationContext")
      const token = await googleWorkspaceToken({
        organizationId: payload.organization.id,
        orgMembershipId: payload.currentMember.id,
      })
      if (token.kind === "google_api_error") {
        return c.json({ error: "google_api_error", message: token.message }, 502)
      }
      if (token.kind === "needs_connection" || token.kind === "policy_blocked") {
        return c.json({ error: token.kind, message: token.message }, token.kind === "policy_blocked" ? 403 : 409)
      }
      const permissionMessage = driveReadPermissionMessage(token.account)
      const enabledRead = token.enabledScopes.some((scope) => scope === DRIVE_READ_SCOPE || scope === DRIVE_FULL_SCOPE)
      if (permissionMessage || !enabledRead) {
        return c.json({ error: "needs_connection", message: permissionMessage ?? "An organization admin must enable Read all Drive files in connector setup, then reconnect Google Workspace." }, 409)
      }

      const query = c.req.valid("query")
      const url = new URL(`${driveApiBase()}/drive/v3/files`)
      const filters = [query.query ? buildDriveSearchQuery(query.query) : "trashed = false"]
      if (query.filesOnly === "true") filters.push("mimeType != 'application/vnd.google-apps.folder'")
      if (query.orderBy) url.searchParams.set("orderBy", query.orderBy)
      if (query.modifiedAfter) filters.push(`modifiedTime > '${query.modifiedAfter}'`)
      if (query.folderId) filters.push(`'${query.folderId}' in parents`)
      url.searchParams.set("q", filters.join(" and "))
      if (query.pageToken) url.searchParams.set("pageToken", query.pageToken)
      url.searchParams.set("pageSize", String(query.maxResults))
      url.searchParams.set("corpora", "allDrives")
      url.searchParams.set("spaces", "drive")
      url.searchParams.set("supportsAllDrives", "true")
      url.searchParams.set("includeItemsFromAllDrives", "true")
      url.searchParams.set("fields", "files(id,name,mimeType,modifiedTime,webViewLink,size),nextPageToken,incompleteSearch")

      const response = await googleWorkspaceApiFetch(url, {
        headers: { authorization: `Bearer ${token.accessToken}` },
      })
      if (!response.ok) {
        const error = await googleDriveApiError("Google Drive files search", response, { generalRead: true })
        return error.status === 409 ? c.json(error.body, 409) : c.json(error.body, 502)
      }

      const listed = await readJson(response)
      return c.json({ ok: true, files: extractDriveFiles(listed),
        ...(isRecordValue(listed) && typeof listed.nextPageToken === "string" ? { nextPageToken: listed.nextPageToken } : {}),
        ...(isRecordValue(listed) && typeof listed.incompleteSearch === "boolean" ? { incompleteSearch: listed.incompleteSearch } : {}),
      })
    },
  )

  app.get(
    "/v1/capabilities/google-workspace/drive-file/:fileId",
    describeRoute({
      "x-mcp": true,
      tags: ["Capability Sources"],
      summary: "Read a Google Drive file's text or binary content as the calling member",
      description: "Reads a Drive file. Docs and Slides export as plain text; Sheets exports the first tab as CSV; PDFs up to 50 MB return their extracted text when that is enabled for the organization. For every spreadsheet tab or edits use the spreadsheet metadata and values capabilities. Downloaded content is bounded; binary files use standard base64 within the model-safety limit. To analyze or edit a whole file (Office, PDF, large CSV), pull it into the workspace with the drive_pull_file tool instead, or with createGoogleDriveDownloadLink from a shell.",
      responses: {
        200: jsonResponse("Google Drive file returned.", driveFileResponseSchema),
        400: jsonResponse("The Drive item is not a readable file.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        409: jsonResponse("The calling member has not connected their Google account or is missing permission.", needsConnectionSchema),
        502: jsonResponse("Google rejected the request.", upstreamErrorSchema),
      },
    }),
    orgMemberRoute(),
    paramValidator(driveFileParamSchema),
    async (c) => {
      const payload = c.get("organizationContext")
      const token = await googleWorkspaceToken({
        organizationId: payload.organization.id,
        orgMembershipId: payload.currentMember.id,
      })
      if (token.kind === "google_api_error") {
        return c.json({ error: "google_api_error", message: token.message }, 502)
      }
      if (token.kind === "needs_connection" || token.kind === "policy_blocked") {
        return c.json({ error: token.kind, message: token.message }, token.kind === "policy_blocked" ? 403 : 409)
      }
      const permissionMessage = driveReadPermissionMessage(token.account)
      const enabledRead = token.enabledScopes.some((scope) => scope === DRIVE_READ_SCOPE || scope === DRIVE_FULL_SCOPE)
      if (permissionMessage || !enabledRead) {
        return c.json({ error: "needs_connection", message: permissionMessage ?? "An organization admin must enable Read all Drive files in connector setup, then reconnect Google Workspace." }, 409)
      }

      const { fileId } = c.req.valid("param")
      const metadataUrl = new URL(`${driveApiBase()}/drive/v3/files/${encodeURIComponent(fileId)}`)
      metadataUrl.searchParams.set("supportsAllDrives", "true")
      metadataUrl.searchParams.set("fields", "id,name,mimeType,modifiedTime,webViewLink,size")
      const metadataResponse = await googleWorkspaceApiFetch(metadataUrl, {
        headers: { authorization: `Bearer ${token.accessToken}` },
      })
      if (!metadataResponse.ok) {
        const error = await googleDriveApiError("Google Drive file metadata", metadataResponse, { generalRead: true })
        return error.status === 409 ? c.json(error.body, 409) : c.json(error.body, 502)
      }

      const file = extractDriveFiles({ files: [await readJson(metadataResponse)] })[0]
      if (!file?.id) {
        return c.json({ error: "google_api_error", message: "Google Drive returned no file id." }, 502)
      }
      if (file.mimeType === DRIVE_FOLDER_MIME_TYPE) {
        return c.json({
          error: "invalid_request",
          details: [{ message: "The requested Drive item is a folder, not a readable file. Folder traversal is not supported by this file-read operation." }],
        }, 400)
      }

      const isGoogleAppsFile = file.mimeType.startsWith("application/vnd.google-apps")
      const readPdfText = file.mimeType === PDF_MIME_TYPE
      if (
        !isGoogleAppsFile
        && !isDeclaredTextFile(file.mimeType)
        && file.size !== null
        && Number(file.size) > (readPdfText ? DRIVE_PDF_MAX_BYTES : MAX_DRIVE_FILE_CONTENT_BYTES)
      ) {
        if (readPdfText) return c.json(pdfTextUnavailable(file, "file_too_large"))
        return c.json({
          ok: true,
          file: {
            ...file,
            content: null,
            contentBase64: null,
            encoding: "none",
            truncated: false,
            contentUnavailableReason: "file_too_large",
          },
        })
      }

      const contentUrl = isGoogleAppsFile
        ? new URL(`${driveApiBase()}/drive/v3/files/${encodeURIComponent(fileId)}/export`)
        : new URL(`${driveApiBase()}/drive/v3/files/${encodeURIComponent(fileId)}`)
      if (isGoogleAppsFile) {
        contentUrl.searchParams.set("mimeType", file.mimeType === "application/vnd.google-apps.spreadsheet" ? "text/csv" : "text/plain")
      } else {
        contentUrl.searchParams.set("alt", "media")
        contentUrl.searchParams.set("supportsAllDrives", "true")
      }

      const contentResponse = await googleWorkspaceApiFetch(contentUrl, {
        headers: { authorization: `Bearer ${token.accessToken}` },
      })
      if (!contentResponse.ok) {
        const error = await googleDriveApiError("Google Drive file content", contentResponse, { generalRead: true })
        return error.status === 409 ? c.json(error.body, 409) : c.json(error.body, 502)
      }

      if (readPdfText) {
        const pdf = await readBytesWithin(contentResponse, DRIVE_PDF_MAX_BYTES)
        if (!pdf) return c.json(pdfTextUnavailable(file, "file_too_large"))
        const smallPdfBase64 = pdf.byteLength <= MAX_DRIVE_FILE_CONTENT_BYTES ? Buffer.from(pdf).toString("base64") : null
        const extracted = await extractPdfText(pdf, { maxCharacters: DRIVE_TEXT_CHARACTER_LIMIT, timeoutMs: DRIVE_PDF_TEXT_TIMEOUT_MS })
        if (extracted.kind === "text") {
          return c.json({
            ok: true,
            file: {
              ...file,
              content: extracted.text,
              contentBase64: null,
              encoding: "text",
              truncated: extracted.truncated,
              contentUnavailableReason: null,
            },
          })
        }
        if (extracted.kind === "timed_out") return c.json(pdfTextUnavailable(file, "extraction_timed_out"))
        if (smallPdfBase64 !== null) {
          return c.json({
            ok: true,
            file: {
              ...file,
              content: null,
              contentBase64: smallPdfBase64,
              encoding: "base64",
              truncated: false,
              contentUnavailableReason: null,
            },
          })
        }
        return c.json(pdfTextUnavailable(file, extracted.kind === "no_text" ? "no_extractable_text" : "file_too_large"))
      }

      const { bytes, truncated } = await readBoundedBytes(contentResponse, DRIVE_TEXT_BYTE_LIMIT)
      if (isGoogleAppsFile || (truncated && isDeclaredTextFile(file.mimeType))) {
        const content = truncateText(decodeTruncatedText(bytes, false), DRIVE_TEXT_CHARACTER_LIMIT)
        return c.json({
          ok: true,
          file: {
            ...file,
            content: content.text,
            contentBase64: null,
            encoding: "text",
            truncated: truncated || content.truncated,
            contentUnavailableReason: null,
          },
        })
      }

      let content: ReturnType<typeof decodeFileContent>
      if (truncated) {
        try {
          content = { kind: "text", content: truncateText(decodeTruncatedText(bytes, true), DRIVE_TEXT_CHARACTER_LIMIT).text, truncated: true }
        } catch {
          content = { kind: "too_large", byteSize: bytes.byteLength }
        }
      } else {
        content = decodeFileContent(bytes, {
          maxTextCharacters: DRIVE_TEXT_CHARACTER_LIMIT,
          maxBinaryBytes: MAX_DRIVE_FILE_CONTENT_BYTES,
        })
      }
      if (content.kind === "text") {
        return c.json({
          ok: true,
          file: {
            ...file,
            content: content.content,
            contentBase64: null,
            encoding: "text",
            truncated: content.truncated,
            contentUnavailableReason: null,
          },
        })
      }
      if (content.kind === "binary") {
        return c.json({
          ok: true,
          file: {
            ...file,
            content: null,
            contentBase64: content.contentBase64,
            encoding: "base64",
            truncated: false,
            contentUnavailableReason: null,
          },
        })
      }
      return c.json({
        ok: true,
        file: {
          ...file,
          content: null,
          contentBase64: null,
          encoding: "none",
          truncated: false,
          contentUnavailableReason: "file_too_large",
        },
      })
    },
  )

  app.post(
    "/v1/capabilities/google-workspace/drive-file-share/:fileId",
    describeRoute({
      "x-mcp": true,
      tags: ["Capability Sources"],
      summary: "Share a Google Drive file with a person or the organization",
      description: "Creates a Drive permission for one file using the calling member's Google Workspace account. To share with one person pass type=user plus emailAddress; to share with the entire organization pass type=domain plus the org's Google Workspace domain (e.g. openworklabs.com). Sharing files not created through OpenWork needs the Full Drive access feature enabled by an admin.",
      responses: {
        200: jsonResponse("Google Drive file shared.", shareDriveFileResponseSchema),
        400: jsonResponse("The share request was invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        409: jsonResponse("The calling member has not connected their Google account or is missing permission.", needsConnectionSchema),
        502: jsonResponse("Google rejected the request.", upstreamErrorSchema),
      },
    }),
    orgMemberRoute(),
    paramValidator(driveFileParamSchema),
    jsonValidator(shareDriveFileBodySchema),
    async (c) => {
      const payload = c.get("organizationContext")
      const token = await googleWorkspaceToken({
        organizationId: payload.organization.id,
        orgMembershipId: payload.currentMember.id,
      })
      if (token.kind === "google_api_error") {
        return c.json({ error: "google_api_error", message: token.message }, 502)
      }
      if (token.kind === "needs_connection" || token.kind === "policy_blocked") {
        return c.json({ error: token.kind, message: token.message }, token.kind === "policy_blocked" ? 403 : 409)
      }
      if (missingScope(token.account, [DRIVE_FILE_SCOPE, DRIVE_FULL_SCOPE])) {
        return c.json({ error: "needs_connection", message: missingPermissionMessage("Google Drive write") }, 409)
      }

      const { fileId } = c.req.valid("param")
      const input = c.req.valid("json")
      const permissionPayload = input.type === "user" && input.emailAddress
        ? { type: input.type, role: input.role, emailAddress: input.emailAddress }
        : input.type === "domain" && input.domain
          ? { type: input.type, role: input.role, domain: input.domain }
          : null
      if (!permissionPayload) {
        return c.json({ error: "invalid_request", details: "emailAddress is required for user shares and domain is required for domain shares." }, 400)
      }

      const url = new URL(`${driveApiBase()}/drive/v3/files/${encodeURIComponent(fileId)}/permissions`)
      url.searchParams.set("sendNotificationEmail", String(input.sendNotificationEmail))
      url.searchParams.set("supportsAllDrives", "true")
      url.searchParams.set("fields", "id,type,role")
      const response = await googleWorkspaceApiFetch(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token.accessToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(permissionPayload),
      })
      if (!response.ok) {
        const error = await googleDriveApiError("Google Drive file share", response)
        return error.status === 409 ? c.json(error.body, 409) : c.json(error.body, 502)
      }

      const permission = extractDrivePermission(await readJson(response))
      if (!permission.id) {
        return c.json({ error: "google_api_error", message: "Google Drive returned no permission id." }, 502)
      }

      return c.json({ ok: true, fileId, permissionId: permission.id, type: permission.type, role: permission.role })
    },
  )

  app.post(
    "/v1/capabilities/google-workspace/gmail-drafts",
    describeRoute({
      "x-mcp": true,
      tags: ["Capability Sources"],
      summary: "Create a Gmail draft or threaded reply with optional workspace attachments",
      description: "Creates a plain-text Gmail draft in the calling member own mailbox. Optional attachments are workspace paths, up to 10 files totaling at most 4 MiB, fulfilled outside model context by a supporting OpenWork host on direct execute_capability calls. Code Mode and other MCP hosts cannot fulfill attachments and create no draft. Set threadId for replies and forwards. Always share the returned draftUrl.",
      responses: {
        200: jsonResponse("Draft created.", createDraftResponseSchema),
        400: jsonResponse("The draft request was invalid.", z.union([invalidRequestSchema, missingThreadIdSchema])),
        422: jsonResponse("Workspace attachments require a supporting OpenWork host; no draft was created.", gmailFileInputPreflightSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        409: jsonResponse("The calling member has not connected their Google account or is missing permission.", needsConnectionSchema),
        502: jsonResponse("Google rejected the request.", upstreamErrorSchema),
      },
    }),
    orgMemberRoute(),
    jsonValidator(createDraftBodySchema),
    async (c) => {
      const result = await executeGmailDraft(c.req.valid("json"), c.get("organizationContext"), [])
      return c.json(result.body, result.status)
    },
  )
}
