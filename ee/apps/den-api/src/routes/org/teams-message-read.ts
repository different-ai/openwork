import type { Hono, MiddlewareHandler } from "hono"
import { describeRoute } from "hono-openapi"
import { z } from "zod"
import { teamsMessageDetailSchema } from "../../capability-sources/teams-message-detail.js"
import { requireFeature } from "../../features.js"
import { paramValidator } from "../../middleware/index.js"
import { invalidRequestSchema, jsonResponse, unauthorizedSchema } from "../../openapi.js"
import {
  graphError,
  graphErrorStatus,
  graphItemIdSchema,
  needsConnectionSchema,
  teamsGraphIdSchema,
  upstreamErrorSchema,
  type Microsoft365Access,
} from "./microsoft-365-shared.js"
import type { OrgRouteVariables } from "./shared.js"

const PREFIX = "/v1/capabilities/microsoft-365"
const CHANNEL_MESSAGE_PATH = `${PREFIX}/teams/:teamId/channels/:channelId/messages/:messageId`

const chatMessageParamSchema = z.object({
  chatId: teamsGraphIdSchema.describe("Teams chat ID from the chats list."),
  messageId: teamsGraphIdSchema.describe("Message ID from the chat messages list."),
})

const channelMessageParamSchema = z.object({
  teamId: graphItemIdSchema.describe("Team ID from the joined teams list."),
  channelId: teamsGraphIdSchema.describe("Channel ID from the team's channels list."),
  messageId: teamsGraphIdSchema.describe("Channel message ID from the channel messages list."),
})

const channelReplyParamSchema = channelMessageParamSchema.extend({
  replyId: teamsGraphIdSchema.describe("Reply ID from the channel message replies list."),
})

const teamsMessageDetailResponseSchema = z.object({
  message: teamsMessageDetailSchema,
}).meta({ ref: "Microsoft365TeamsMessageDetailResponse" })

export function registerTeamsMessageReadRoutes<T extends { Variables: OrgRouteVariables }>(
  app: Hono<T>,
  { access, memberRoute }: { access: Microsoft365Access; memberRoute: MiddlewareHandler<{ Variables: OrgRouteVariables }> },
) {
  const responses = {
    200: jsonResponse("Teams message details returned.", teamsMessageDetailResponseSchema),
    400: jsonResponse("A request parameter is invalid.", invalidRequestSchema),
    401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
    403: jsonResponse("The connection is blocked by organization policy.", z.object({ error: z.literal("policy_blocked"), message: z.string() })),
    404: jsonResponse("Teams messaging is disabled.", z.object({ error: z.literal("feature_disabled"), feature: z.literal("teamsMessaging") })),
    409: jsonResponse("The calling member has not connected Microsoft 365 or is missing permission.", needsConnectionSchema),
    502: jsonResponse("Microsoft Graph rejected the request.", upstreamErrorSchema),
  }

  app.get(
    `${PREFIX}/teams-chats/:chatId/messages/:messageId`,
    describeRoute({
      "x-mcp": true,
      operationId: "getMicrosoft365TeamsChatMessage",
      tags: ["Capability Sources"],
      summary: "Read one Microsoft Teams chat message",
      description: "Reads a single message by ID from a Teams chat as the calling member. Uses existing Teams chat read permission.",
      responses,
    }),
    memberRoute,
    requireFeature("teamsMessaging"),
    paramValidator(chatMessageParamSchema),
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
        const { chatId, messageId } = c.req.valid("param")
        const message = await granted.graph({ signal: c.req.raw.signal }).readTeamsChatMessage(chatId, messageId)
        return c.json({ message })
      } catch (error) {
        return c.json(graphError(error), graphErrorStatus(error))
      }
    },
  )

  app.get(
    CHANNEL_MESSAGE_PATH,
    describeRoute({
      "x-mcp": true,
      operationId: "getMicrosoft365TeamsChannelMessage",
      tags: ["Capability Sources"],
      summary: "Read one Microsoft Teams channel message",
      description: "Reads a single channel post by ID as the calling member. Requires the Teams channel messages read permission.",
      responses,
    }),
    memberRoute,
    requireFeature("teamsMessaging"),
    paramValidator(channelMessageParamSchema),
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
        const message = await granted.graph({ signal: c.req.raw.signal }).readTeamsChannelMessage(teamId, channelId, messageId)
        return c.json({ message })
      } catch (error) {
        return c.json(graphError(error), graphErrorStatus(error))
      }
    },
  )

  app.get(
    `${CHANNEL_MESSAGE_PATH}/replies/:replyId`,
    describeRoute({
      "x-mcp": true,
      operationId: "getMicrosoft365TeamsChannelReply",
      tags: ["Capability Sources"],
      summary: "Read one Microsoft Teams channel reply",
      description: "Reads a single reply by ID from a Teams channel thread as the calling member. Requires the Teams channel messages read permission.",
      responses,
    }),
    memberRoute,
    requireFeature("teamsMessaging"),
    paramValidator(channelReplyParamSchema),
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
        const { teamId, channelId, messageId, replyId } = c.req.valid("param")
        const message = await granted.graph({ signal: c.req.raw.signal }).readTeamsChannelMessage(teamId, channelId, messageId, replyId)
        return c.json({ message })
      } catch (error) {
        return c.json(graphError(error), graphErrorStatus(error))
      }
    },
  )
}
