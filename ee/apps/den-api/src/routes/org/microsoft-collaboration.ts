import type { Hono, MiddlewareHandler } from "hono"
import { bodyLimit } from "hono/body-limit"
import { describeRoute } from "hono-openapi"
import { z } from "zod"
import { MicrosoftGraphNotDraftError } from "../../capability-sources/microsoft-graph.js"
import { InvalidSitePageUrlError, resolveMicrosoftSitePageByLink } from "../../capability-sources/microsoft-site-pages.js"
import { requireFeature } from "../../features.js"
import { jsonValidator, paramValidator, queryValidator } from "../../middleware/index.js"
import { invalidRequestSchema, jsonResponse, unauthorizedSchema } from "../../openapi.js"
import {
  emailAddressSchema,
  graphError,
  graphErrorStatus,
  graphItemIdSchema,
  mailMessageSchema,
  needsConnectionSchema,
  pageTokenSchema,
  pagingDescription,
  pagingResponseFields,
  siteIdSchema,
  siteSchema,
  teamsGraphIdSchema,
  upstreamErrorSchema,
  type Microsoft365Access,
} from "./microsoft-365-shared.js"
import type { OrgRouteVariables } from "./shared.js"

export const MICROSOFT_COLLABORATION_FLAG = "microsoft365CollaborationTools" as const

const PREFIX = "/v1/capabilities/microsoft-365"

export const MICROSOFT_COLLABORATION_OPENAPI_PATHS: readonly string[] = [
  `${PREFIX}/teams-chats/{chatId}/members`,
  `${PREFIX}/teams/{teamId}/channels/{channelId}/messages`,
  `${PREFIX}/teams/{teamId}/channels/{channelId}/messages/{messageId}/replies`,
  `${PREFIX}/sites/{siteId}/pages`,
  `${PREFIX}/sites/{siteId}/pages/{pageId}`,
  `${PREFIX}/site-page-by-link`,
  `${PREFIX}/calendar-availability`,
  `${PREFIX}/mail-drafts/{messageId}`,
]

const policyBlockedSchema = z.object({ error: z.literal("policy_blocked"), message: z.string() })
const featureDisabledSchema = z.object({
  error: z.literal("feature_disabled"),
  feature: z.literal(MICROSOFT_COLLABORATION_FLAG),
})
const invalidMessageErrorSchema = z.object({
  error: z.literal("invalid_request"),
  message: z.string(),
})

const boundedMutationBody = bodyLimit({
  maxSize: 512 * 1024,
  onError: (c) => c.json({ error: "invalid_request", message: "Request body is too large." }, 413),
})

const chatParamSchema = z.object({
  chatId: teamsGraphIdSchema.describe("Teams chat ID from the chats list."),
})

const chatMembersQuerySchema = z.object({
  maxResults: z.coerce.number().int().min(1).max(50).default(50).describe("Maximum members per page (default 50)."),
  pageToken: pageTokenSchema,
})

const teamsChatMemberSchema = z.object({
  id: z.string(),
  displayName: z.string(),
  email: z.string(),
  userId: z.string(),
  roles: z.array(z.string()),
}).meta({ ref: "Microsoft365TeamsChatMember" })

const teamsChatMembersResponseSchema = z.object({
  ok: z.literal(true),
  members: z.array(teamsChatMemberSchema),
  ...pagingResponseFields,
}).meta({ ref: "Microsoft365TeamsChatMembersResponse" })

const channelParamSchema = z.object({
  teamId: graphItemIdSchema.describe("Team ID from the joined teams list."),
  channelId: teamsGraphIdSchema.describe("Channel ID from the team's channels list."),
})

const channelMessageParamSchema = channelParamSchema.extend({
  messageId: teamsGraphIdSchema.describe("Channel message ID from the channel messages list."),
})

const channelMessagesQuerySchema = z.object({
  maxResults: z.coerce.number().int().min(1).max(50).default(20).describe("Maximum messages per page (default 20)."),
  pageToken: pageTokenSchema,
})

const teamsChannelMessageSchema = z.object({
  id: z.string(),
  createdDateTime: z.string(),
  lastModifiedDateTime: z.string(),
  subject: z.string(),
  content: z.string(),
  contentType: z.string(),
  messageType: z.string(),
  from: emailAddressSchema.nullable(),
  webUrl: z.string(),
}).meta({ ref: "Microsoft365TeamsChannelMessage" })

const teamsChannelMessagesResponseSchema = z.object({
  ok: z.literal(true),
  messages: z.array(teamsChannelMessageSchema),
  ...pagingResponseFields,
}).meta({ ref: "Microsoft365TeamsChannelMessagesResponse" })

const teamsChannelRepliesResponseSchema = z.object({
  ok: z.literal(true),
  replies: z.array(teamsChannelMessageSchema),
  ...pagingResponseFields,
}).meta({ ref: "Microsoft365TeamsChannelRepliesResponse" })

const teamsChannelMessageBodySchema = z.object({
  subject: z.string().trim().min(1).max(255).optional().describe("Optional subject line for a new channel post."),
  content: z.string().trim().min(1).max(20_000),
  confirmSend: z.literal(true).describe("Must be true only after the user explicitly asked to post this message to this channel."),
}).strict().meta({ ref: "Microsoft365TeamsChannelMessageBody" })

const teamsChannelReplyBodySchema = z.object({
  content: z.string().trim().min(1).max(20_000),
  confirmSend: z.literal(true).describe("Must be true only after the user explicitly asked to send this channel thread reply."),
}).strict().meta({ ref: "Microsoft365TeamsChannelReplyBody" })

const teamsChannelMessageResponseSchema = z.object({
  ok: z.literal(true),
  message: teamsChannelMessageSchema,
}).meta({ ref: "Microsoft365TeamsChannelMessageResponse" })

const teamsChannelReplyResponseSchema = z.object({
  ok: z.literal(true),
  reply: teamsChannelMessageSchema,
}).meta({ ref: "Microsoft365TeamsChannelReplyResponse" })

const siteParamSchema = z.object({ siteId: siteIdSchema })
const sitePageParamSchema = z.object({
  siteId: siteIdSchema,
  pageId: graphItemIdSchema.describe("SharePoint page ID from the site pages list."),
})

const sitePagesQuerySchema = z.object({
  maxResults: z.coerce.number().int().min(1).max(50).default(20).describe("Maximum pages per page (default 20)."),
  pageToken: pageTokenSchema,
})

const sitePageLinkQuerySchema = z.object({
  url: z.string().url().max(2048).startsWith("https://").describe("SharePoint modern page URL (for example https://contoso.sharepoint.com/sites/Team/SitePages/Home.aspx)."),
})

const sitePageSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  title: z.string(),
  description: z.string(),
  webUrl: z.string(),
  createdDateTime: z.string(),
  lastModifiedDateTime: z.string(),
  pageLayout: z.string(),
}).meta({ ref: "Microsoft365SitePageSummary" })

const sitePageSectionSchema = z.object({
  layout: z.string(),
  text: z.string(),
  unsupportedWebPartCount: z.number().int().nonnegative(),
}).meta({ ref: "Microsoft365SitePageSection" })

const sitePageSchema = sitePageSummarySchema.extend({
  sectionCount: z.number().int().nonnegative(),
  sections: z.array(sitePageSectionSchema),
  text: z.string(),
  truncated: z.boolean(),
}).meta({ ref: "Microsoft365SitePage" })

const sitePagesResponseSchema = z.object({
  ok: z.literal(true),
  pages: z.array(sitePageSummarySchema),
  ...pagingResponseFields,
}).meta({ ref: "Microsoft365SitePagesResponse" })

const sitePageResponseSchema = z.object({
  ok: z.literal(true),
  page: sitePageSchema,
}).meta({ ref: "Microsoft365SitePageResponse" })

const sitePageLinkResponseSchema = z.union([
  z.object({
    ok: z.literal(true),
    status: z.literal("page"),
    site: siteSchema,
    page: sitePageSchema,
  }),
  z.object({
    ok: z.literal(true),
    status: z.literal("not_found"),
    site: siteSchema,
    message: z.string(),
  }),
]).meta({ ref: "Microsoft365SitePageLinkResponse" })

const calendarAvailabilityBodySchema = z.object({
  schedules: z.array(z.string().email()).min(1).max(20).describe("Email addresses of people or rooms whose free/busy schedule to check (up to 20)."),
  start: z.string().datetime().describe("Inclusive UTC start timestamp (ISO 8601 with Z suffix)."),
  end: z.string().datetime().describe("Exclusive UTC end timestamp (ISO 8601 with Z suffix)."),
  timeZone: z.string().trim().min(1).max(100).default("UTC").describe("Preferred output timezone (for example Europe/London or UTC)."),
  intervalMinutes: z.coerce.number().int().min(5).max(1440).default(30).describe("Slot size in minutes for availabilityView (default 30)."),
}).strict().refine((value) => Date.parse(value.end) > Date.parse(value.start), {
  message: "end must be after start",
  path: ["end"],
}).meta({ ref: "Microsoft365CalendarAvailabilityBody" })

const calendarScheduleItemSchema = z.object({
  status: z.string(),
  start: z.string(),
  startTimeZone: z.string(),
  end: z.string(),
  endTimeZone: z.string(),
  isPrivate: z.boolean(),
}).meta({ ref: "Microsoft365CalendarScheduleItem" })

const calendarWorkingHoursSchema = z.object({
  daysOfWeek: z.array(z.string()),
  startTime: z.string(),
  endTime: z.string(),
  timeZone: z.string(),
}).meta({ ref: "Microsoft365CalendarWorkingHours" })

const calendarScheduleSchema = z.object({
  scheduleId: z.string(),
  availabilityView: z.string().describe("One character per interval: 0=free, 1=tentative, 2=busy, 3=out of office, 4=working elsewhere, ?=unknown."),
  scheduleItems: z.array(calendarScheduleItemSchema),
  workingHours: calendarWorkingHoursSchema.nullable(),
  error: z.string().nullable(),
}).meta({ ref: "Microsoft365CalendarSchedule" })

const calendarAvailabilityResponseSchema = z.object({
  ok: z.literal(true),
  schedules: z.array(calendarScheduleSchema),
}).meta({ ref: "Microsoft365CalendarAvailabilityResponse" })

const mailDraftParamSchema = z.object({
  messageId: graphItemIdSchema.describe("Microsoft Graph message ID of an unsent Outlook draft."),
})

const mailDraftUpdateBodySchema = z.object({
  to: z.array(z.string().email()).min(1).max(50).optional(),
  cc: z.array(z.string().email()).max(50).optional(),
  bcc: z.array(z.string().email()).max(50).optional(),
  subject: z.string().trim().min(1).max(998).optional(),
  body: z.string().max(200_000).optional(),
  bodyContentType: z.enum(["text", "html"]).optional().describe("How Outlook stores body: text (default) or html. Only allowed together with body."),
}).strict()
  .refine(
    (value) => value.to !== undefined || value.cc !== undefined || value.bcc !== undefined || value.subject !== undefined || value.body !== undefined,
    "Provide at least one draft field to update.",
  )
  .refine((value) => value.bodyContentType === undefined || value.body !== undefined, {
    message: "bodyContentType needs body.",
    path: ["bodyContentType"],
  })
  .meta({ ref: "Microsoft365MailDraftUpdateBody" })

const mailDraftUpdateResponseSchema = z.object({
  ok: z.literal(true),
  draft: mailMessageSchema,
}).meta({ ref: "Microsoft365MailDraftUpdateResponse" })

export function registerMicrosoftCollaborationRoutes<T extends { Variables: OrgRouteVariables }>(
  app: Hono<T>,
  { access, memberRoute }: { access: Microsoft365Access; memberRoute: MiddlewareHandler<{ Variables: OrgRouteVariables }> },
) {
  const gate = requireFeature(MICROSOFT_COLLABORATION_FLAG)
  const commonErrors = {
    400: jsonResponse("A request parameter or payload is invalid.", z.union([invalidRequestSchema, invalidMessageErrorSchema])),
    401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
    403: jsonResponse("The connection is blocked by organization policy.", policyBlockedSchema),
    404: jsonResponse("This Microsoft 365 collaboration feature is disabled.", featureDisabledSchema),
    409: jsonResponse("The calling member has not connected Microsoft 365 or is missing permission.", needsConnectionSchema),
    502: jsonResponse("Microsoft Graph rejected the request.", upstreamErrorSchema),
  }

  app.get(
    `${PREFIX}/teams-chats/:chatId/members`,
    describeRoute({
      operationId: "listMicrosoft365TeamsChatMembers",
      tags: ["Capability Sources"],
      summary: "List members of a Microsoft Teams chat",
      description: `Lists the members of a Teams chat with display names, emails, user IDs and roles. Uses existing Teams chat read permission. ${pagingDescription}`,
      responses: {
        200: jsonResponse("Teams chat members returned.", teamsChatMembersResponseSchema),
        ...commonErrors,
      },
    }),
    memberRoute,
    gate,
    paramValidator(chatParamSchema),
    queryValidator(chatMembersQuerySchema),
    async (c) => {
      const { organization, currentMember } = c.get("organizationContext")
      const granted = await access({
        organizationId: organization.id,
        orgMembershipId: currentMember.id,
        features: ["teamsChatRead", "teamsChatSend"],
        label: "Teams chat reading",
      })
      if (!granted.ok) return c.json(granted.body, granted.status)
      try {
        const { maxResults, pageToken } = c.req.valid("query")
        const { items: members, ...paging } = await granted.graph({ signal: c.req.raw.signal })
          .listTeamsChatMembers(c.req.valid("param").chatId, maxResults, pageToken)
        return c.json({ ok: true, members, ...paging })
      } catch (error) {
        return c.json(graphError(error), graphErrorStatus(error))
      }
    },
  )

  app.get(
    `${PREFIX}/teams/:teamId/channels/:channelId/messages`,
    describeRoute({
      operationId: "listMicrosoft365ChannelMessages",
      tags: ["Capability Sources"],
      summary: "List messages in a Microsoft Teams channel",
      description: `Lists recent posts in a Teams channel with authors, subjects, message types, bodies and links. Requires the Teams channel messages read permission. ${pagingDescription}`,
      responses: {
        200: jsonResponse("Teams channel messages returned.", teamsChannelMessagesResponseSchema),
        ...commonErrors,
      },
    }),
    memberRoute,
    gate,
    paramValidator(channelParamSchema),
    queryValidator(channelMessagesQuerySchema),
    async (c) => {
      const { organization, currentMember } = c.get("organizationContext")
      const granted = await access({
        organizationId: organization.id,
        orgMembershipId: currentMember.id,
        features: ["teamsChannelRead"],
        label: "Teams channel message reading",
      })
      if (!granted.ok) return c.json(granted.body, granted.status)
      try {
        const { teamId, channelId } = c.req.valid("param")
        const { maxResults, pageToken } = c.req.valid("query")
        const { items: messages, ...paging } = await granted.graph({ signal: c.req.raw.signal })
          .listTeamsChannelMessages(teamId, channelId, maxResults, pageToken)
        return c.json({ ok: true, messages, ...paging })
      } catch (error) {
        return c.json(graphError(error), graphErrorStatus(error))
      }
    },
  )

  app.get(
    `${PREFIX}/teams/:teamId/channels/:channelId/messages/:messageId/replies`,
    describeRoute({
      operationId: "listMicrosoft365ChannelMessageReplies",
      tags: ["Capability Sources"],
      summary: "List replies to a Microsoft Teams channel message",
      description: `Lists thread replies on one Teams channel message. Requires the Teams channel messages read permission. ${pagingDescription}`,
      responses: {
        200: jsonResponse("Teams channel replies returned.", teamsChannelRepliesResponseSchema),
        ...commonErrors,
      },
    }),
    memberRoute,
    gate,
    paramValidator(channelMessageParamSchema),
    queryValidator(channelMessagesQuerySchema),
    async (c) => {
      const { organization, currentMember } = c.get("organizationContext")
      const granted = await access({
        organizationId: organization.id,
        orgMembershipId: currentMember.id,
        features: ["teamsChannelRead"],
        label: "Teams channel message reading",
      })
      if (!granted.ok) return c.json(granted.body, granted.status)
      try {
        const { teamId, channelId, messageId } = c.req.valid("param")
        const { maxResults, pageToken } = c.req.valid("query")
        const { items: replies, ...paging } = await granted.graph({ signal: c.req.raw.signal })
          .listTeamsChannelMessageReplies(teamId, channelId, messageId, maxResults, pageToken)
        return c.json({ ok: true, replies, ...paging })
      } catch (error) {
        return c.json(graphError(error), graphErrorStatus(error))
      }
    },
  )

  app.post(
    `${PREFIX}/teams/:teamId/channels/:channelId/messages`,
    describeRoute({
      operationId: "postMicrosoft365ChannelMessage",
      tags: ["Capability Sources"],
      summary: "Post a message to a Microsoft Teams channel",
      description: "Posts one new message to a Teams channel after explicit user confirmation (confirmSend: true). Requires the Teams channel send permission.",
      responses: {
        200: jsonResponse("Teams channel message posted.", teamsChannelMessageResponseSchema),
        ...commonErrors,
      },
    }),
    memberRoute,
    gate,
    boundedMutationBody,
    paramValidator(channelParamSchema),
    jsonValidator(teamsChannelMessageBodySchema),
    async (c) => {
      const { organization, currentMember } = c.get("organizationContext")
      const granted = await access({
        organizationId: organization.id,
        orgMembershipId: currentMember.id,
        features: ["teamsChannelSend"],
        label: "Teams channel sending",
      })
      if (!granted.ok) return c.json(granted.body, granted.status)
      try {
        const { teamId, channelId } = c.req.valid("param")
        const { subject, content } = c.req.valid("json")
        const message = await granted.graph({ signal: c.req.raw.signal })
          .sendTeamsChannelMessage(teamId, channelId, { subject, content })
        return c.json({ ok: true, message })
      } catch (error) {
        return c.json(graphError(error), graphErrorStatus(error))
      }
    },
  )

  app.post(
    `${PREFIX}/teams/:teamId/channels/:channelId/messages/:messageId/replies`,
    describeRoute({
      operationId: "replyMicrosoft365ChannelMessage",
      tags: ["Capability Sources"],
      summary: "Reply to a Microsoft Teams channel message",
      description: "Posts one reply in a Teams channel thread after explicit user confirmation (confirmSend: true). Requires the Teams channel send permission.",
      responses: {
        200: jsonResponse("Teams channel reply posted.", teamsChannelReplyResponseSchema),
        ...commonErrors,
      },
    }),
    memberRoute,
    gate,
    boundedMutationBody,
    paramValidator(channelMessageParamSchema),
    jsonValidator(teamsChannelReplyBodySchema),
    async (c) => {
      const { organization, currentMember } = c.get("organizationContext")
      const granted = await access({
        organizationId: organization.id,
        orgMembershipId: currentMember.id,
        features: ["teamsChannelSend"],
        label: "Teams channel sending",
      })
      if (!granted.ok) return c.json(granted.body, granted.status)
      try {
        const { teamId, channelId, messageId } = c.req.valid("param")
        const { content } = c.req.valid("json")
        const reply = await granted.graph({ signal: c.req.raw.signal })
          .replyTeamsChannelMessage(teamId, channelId, messageId, content)
        return c.json({ ok: true, reply })
      } catch (error) {
        return c.json(graphError(error), graphErrorStatus(error))
      }
    },
  )

  app.get(
    `${PREFIX}/sites/:siteId/pages`,
    describeRoute({
      operationId: "listMicrosoft365SitePages",
      tags: ["Capability Sources"],
      summary: "List modern SharePoint pages on a site",
      description: `Lists SharePoint modern pages (SitePages) on one site with titles, filenames, IDs and URLs. Uses the SharePoint site access permission. ${pagingDescription}`,
      responses: {
        200: jsonResponse("SharePoint pages returned.", sitePagesResponseSchema),
        ...commonErrors,
      },
    }),
    memberRoute,
    gate,
    paramValidator(siteParamSchema),
    queryValidator(sitePagesQuerySchema),
    async (c) => {
      const { organization, currentMember } = c.get("organizationContext")
      const granted = await access({
        organizationId: organization.id,
        orgMembershipId: currentMember.id,
        features: ["sitesRead"],
        label: "SharePoint site access",
      })
      if (!granted.ok) return c.json(granted.body, granted.status)
      try {
        const { siteId } = c.req.valid("param")
        const { maxResults, pageToken } = c.req.valid("query")
        const { items: pages, ...paging } = await granted.graph({ signal: c.req.raw.signal })
          .listSitePages(siteId, maxResults, pageToken)
        return c.json({ ok: true, pages, ...paging })
      } catch (error) {
        return c.json(graphError(error), graphErrorStatus(error))
      }
    },
  )

  app.get(
    `${PREFIX}/sites/:siteId/pages/:pageId`,
    describeRoute({
      operationId: "readMicrosoft365SitePage",
      tags: ["Capability Sources"],
      summary: "Read a modern SharePoint page",
      description: "Reads one SharePoint modern page's title, section structure and readable text from its canvas layout. Uses the SharePoint site access permission.",
      responses: {
        200: jsonResponse("SharePoint page returned.", sitePageResponseSchema),
        ...commonErrors,
      },
    }),
    memberRoute,
    gate,
    paramValidator(sitePageParamSchema),
    async (c) => {
      const { organization, currentMember } = c.get("organizationContext")
      const granted = await access({
        organizationId: organization.id,
        orgMembershipId: currentMember.id,
        features: ["sitesRead"],
        label: "SharePoint site access",
      })
      if (!granted.ok) return c.json(granted.body, granted.status)
      try {
        const { siteId, pageId } = c.req.valid("param")
        const page = await granted.graph({ signal: c.req.raw.signal }).getSitePage(siteId, pageId)
        return c.json({ ok: true, page })
      } catch (error) {
        return c.json(graphError(error), graphErrorStatus(error))
      }
    },
  )

  app.get(
    `${PREFIX}/site-page-by-link`,
    describeRoute({
      operationId: "resolveMicrosoft365SitePageLink",
      tags: ["Capability Sources"],
      summary: "Resolve and read a SharePoint modern page from its URL",
      description: "Turns a SharePoint modern page link (ending in .aspx under SitePages) into its site and full readable page content. Use this instead of drive-item-by-link for SitePages .aspx links. Uses the SharePoint site access permission.",
      responses: {
        200: jsonResponse("Resolved SharePoint page, or not_found when no page matched on the site.", sitePageLinkResponseSchema),
        ...commonErrors,
      },
    }),
    memberRoute,
    gate,
    queryValidator(sitePageLinkQuerySchema),
    async (c) => {
      const { organization, currentMember } = c.get("organizationContext")
      const granted = await access({
        organizationId: organization.id,
        orgMembershipId: currentMember.id,
        features: ["sitesRead"],
        label: "SharePoint site access",
      })
      if (!granted.ok) return c.json(granted.body, granted.status)
      try {
        const result = await resolveMicrosoftSitePageByLink(granted.graph({ signal: c.req.raw.signal }), c.req.valid("query").url)
        return c.json({ ok: true, ...result })
      } catch (error) {
        if (error instanceof InvalidSitePageUrlError) return c.json({ error: "invalid_request", message: error.message }, 400)
        return c.json(graphError(error), graphErrorStatus(error))
      }
    },
  )

  app.post(
    `${PREFIX}/calendar-availability`,
    describeRoute({
      operationId: "getMicrosoft365CalendarAvailability",
      tags: ["Capability Sources"],
      summary: "Check Outlook calendar free/busy availability for people or rooms",
      description: "Checks free/busy availability windows for up to 20 colleagues or rooms via Microsoft Graph getSchedule. Read-only; uses existing Outlook calendar read permission.",
      responses: {
        200: jsonResponse("Free/busy schedules returned.", calendarAvailabilityResponseSchema),
        ...commonErrors,
      },
    }),
    memberRoute,
    gate,
    boundedMutationBody,
    jsonValidator(calendarAvailabilityBodySchema),
    async (c) => {
      const { organization, currentMember } = c.get("organizationContext")
      const granted = await access({
        organizationId: organization.id,
        orgMembershipId: currentMember.id,
        features: ["calendarRead"],
        label: "Outlook calendar reading",
      })
      if (!granted.ok) return c.json(granted.body, granted.status)
      try {
        const schedules = await granted.graph({ signal: c.req.raw.signal }).getCalendarSchedule(c.req.valid("json"))
        return c.json({ ok: true, schedules })
      } catch (error) {
        return c.json(graphError(error), graphErrorStatus(error))
      }
    },
  )

  app.patch(
    `${PREFIX}/mail-drafts/:messageId`,
    describeRoute({
      operationId: "updateMicrosoft365MailDraft",
      tags: ["Capability Sources"],
      summary: "Update an unsent Outlook email draft",
      description: "Updates subject, body, or recipients on an existing unsent Outlook draft without sending it. Refuses messages that are not drafts. Requires Outlook draft permission (Mail.ReadWrite).",
      responses: {
        200: jsonResponse("Outlook draft updated.", mailDraftUpdateResponseSchema),
        ...commonErrors,
      },
    }),
    memberRoute,
    gate,
    boundedMutationBody,
    paramValidator(mailDraftParamSchema),
    jsonValidator(mailDraftUpdateBodySchema),
    async (c) => {
      const { organization, currentMember } = c.get("organizationContext")
      const granted = await access({
        organizationId: organization.id,
        orgMembershipId: currentMember.id,
        features: ["mailDraft"],
        label: "Outlook draft creation",
      })
      if (!granted.ok) return c.json(granted.body, granted.status)
      try {
        const draft = await granted.graph({ signal: c.req.raw.signal })
          .updateMailDraft(c.req.valid("param").messageId, c.req.valid("json"))
        return c.json({ ok: true, draft })
      } catch (error) {
        if (error instanceof MicrosoftGraphNotDraftError) return c.json({ error: "invalid_request", message: error.message }, 400)
        return c.json(graphError(error), graphErrorStatus(error))
      }
    },
  )
}
