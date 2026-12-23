import type { Hono, MiddlewareHandler } from "hono"
import { bodyLimit } from "hono/body-limit"
import { describeRoute } from "hono-openapi"
import { z } from "zod"
import { teamsMessageDetailSchema } from "../../capability-sources/teams-message-detail.js"
import { renderTeamsRichMessage, teamsRichMessageSchema } from "../../capability-sources/teams-rich-message.js"
import { requireFeature } from "../../features.js"
import { jsonValidator, paramValidator } from "../../middleware/index.js"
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

const chatParamSchema = z.object({
  chatId: teamsGraphIdSchema.describe("Teams chat ID from the chats list."),
})

const channelParamSchema = z.object({
  teamId: graphItemIdSchema.describe("Team ID from the joined teams list."),
  channelId: teamsGraphIdSchema.describe("Channel ID from the team's channels list."),
})

const channelMessageParamSchema = channelParamSchema.extend({
  messageId: teamsGraphIdSchema.describe("Parent message ID from the channel messages list."),
})

const richMessageBodySchema = z.object({
  confirmSend: z.literal(true).describe("Must be true only after the user explicitly asked to send this message to this destination."),
  message: teamsRichMessageSchema,
}).strict().meta({ ref: "Microsoft365TeamsRichMessageBody" })

const richMessageResponseSchema = z.object({
  message: teamsMessageDetailSchema,
}).meta({ ref: "Microsoft365TeamsRichMessageResponse" })

const policyBlockedSchema = z.object({ error: z.literal("policy_blocked"), message: z.string() })
const featureDisabledSchema = z.object({ error: z.literal("feature_disabled"), feature: z.literal("teamsMessaging") })
const bodyTooLargeSchema = z.object({ error: z.literal("invalid_request"), message: z.string() })

const boundedMutationBody = bodyLimit({
  maxSize: 512 * 1024,
  onError: (c) => c.json({ error: "invalid_request", message: "Request body is too large." }, 413),
})

const commonErrors = {
  400: jsonResponse("A request parameter or payload is invalid.", invalidRequestSchema),
  401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
  403: jsonResponse("The connection is blocked by organization policy.", policyBlockedSchema),
  404: jsonResponse("Teams messaging is not enabled.", featureDisabledSchema),
  409: jsonResponse("The calling member has not connected Microsoft 365 or is missing permission.", needsConnectionSchema),
  413: jsonResponse("The request body is too large.", bodyTooLargeSchema),
  502: jsonResponse("Microsoft Graph rejected the request.", upstreamErrorSchema),
}

export function registerTeamsMessageSendRoutes<T extends { Variables: OrgRouteVariables }>(
  app: Hono<T>,
  { access, memberRoute }: { access: Microsoft365Access; memberRoute: MiddlewareHandler<{ Variables: OrgRouteVariables }> },
) {
  const requireTeamsMessaging = requireFeature("teamsMessaging")

  app.post(
    `${PREFIX}/teams-chats/:chatId/rich-messages`,
    describeRoute({
      "x-mcp": true,
      operationId: "sendMicrosoft365TeamsRichChatMessage",
      tags: ["Capability Sources"],
      summary: "Send a rich message to a Microsoft Teams chat",
      description: "Sends one structured rich message to an existing Teams chat after explicit user confirmation (confirmSend: true). Requires delegated Teams chat send permission.",
      responses: {
        200: jsonResponse("Teams chat message sent.", richMessageResponseSchema),
        ...commonErrors,
      },
    }),
    memberRoute,
    requireTeamsMessaging,
    boundedMutationBody,
    paramValidator(chatParamSchema),
    jsonValidator(richMessageBodySchema),
    async (c) => {
      const { organization, currentMember } = c.get("organizationContext")
      const granted = await access({
        organizationId: organization.id,
        orgMembershipId: currentMember.id,
        features: ["teamsChatSend"],
        label: "Teams chat sending",
      })
      if (!granted.ok) return c.json(granted.body, granted.status)
      try {
        const { chatId } = c.req.valid("param")
        const payload = renderTeamsRichMessage(c.req.valid("json").message)
        const message = await granted.graph({ signal: c.req.raw.signal }).sendTeamsRichChatMessage(chatId, payload)
        return c.json({ message })
      } catch (error) {
        return c.json(graphError(error), graphErrorStatus(error))
      }
    },
  )

  app.post(
    `${PREFIX}/teams/:teamId/channels/:channelId/rich-messages`,
    describeRoute({
      "x-mcp": true,
      operationId: "postMicrosoft365TeamsRichChannelMessage",
      tags: ["Capability Sources"],
      summary: "Post a rich message to a Microsoft Teams channel",
      description: "Posts one structured rich message to an existing Teams channel after explicit user confirmation (confirmSend: true). Requires delegated Teams channel send permission.",
      responses: {
        200: jsonResponse("Teams channel message posted.", richMessageResponseSchema),
        ...commonErrors,
      },
    }),
    memberRoute,
    requireTeamsMessaging,
    boundedMutationBody,
    paramValidator(channelParamSchema),
    jsonValidator(richMessageBodySchema),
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
        const payload = renderTeamsRichMessage(c.req.valid("json").message)
        const message = await granted.graph({ signal: c.req.raw.signal }).sendTeamsRichChannelMessage(teamId, channelId, payload)
        return c.json({ message })
      } catch (error) {
        return c.json(graphError(error), graphErrorStatus(error))
      }
    },
  )

  app.post(
    `${PREFIX}/teams/:teamId/channels/:channelId/messages/:messageId/rich-replies`,
    describeRoute({
      "x-mcp": true,
      operationId: "replyMicrosoft365TeamsRichChannelMessage",
      tags: ["Capability Sources"],
      summary: "Post a rich reply to a Microsoft Teams channel message",
      description: "Posts one structured rich reply to a Teams channel thread after explicit user confirmation (confirmSend: true). Requires delegated Teams channel send permission.",
      responses: {
        200: jsonResponse("Teams channel reply posted.", richMessageResponseSchema),
        ...commonErrors,
      },
    }),
    memberRoute,
    requireTeamsMessaging,
    boundedMutationBody,
    paramValidator(channelMessageParamSchema),
    jsonValidator(richMessageBodySchema),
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
        const payload = renderTeamsRichMessage(c.req.valid("json").message)
        const message = await granted.graph({ signal: c.req.raw.signal }).sendTeamsRichChannelMessage(teamId, channelId, payload, messageId)
        return c.json({ message })
      } catch (error) {
        return c.json(graphError(error), graphErrorStatus(error))
      }
    },
  )
}
