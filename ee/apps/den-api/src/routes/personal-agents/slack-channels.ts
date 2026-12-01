import type { Hono, MiddlewareHandler } from "hono"
import { describeRoute, type DescribeRouteOptions } from "hono-openapi"
import { z } from "zod"
import { addAuditRequestResource } from "../../audit/request-capture.js"
import { requireFeature } from "../../features.js"
import { jsonValidator, orgMemberRoute, paramValidator, requireOrgPermission, type OrganizationContextVariables } from "../../middleware/index.js"
import { forbiddenSchema, invalidRequestSchema, jsonResponse, notFoundSchema } from "../../openapi.js"
import { canManagePersonalAgent, personalAgentAccess } from "../../personal-agents/access.js"
import {
  addPersonalAgentSlackChannel,
  listPersonalAgentSlackChannels,
  personalAgentSlackChannelListSchema,
  personalAgentSlackChannelSchema,
  removePersonalAgentSlackChannel,
  slackChannelIdSchema,
  slackChannelRefSchema,
  slackDisplayNameSchema,
} from "../../personal-agents/slack-channels.js"
import { ensureFreshPrivilegedSession } from "../../privileged-session.js"
import type { AuthContextVariables } from "../../session.js"
import { orgAccessFailureStatus } from "../org/shared.js"
import { personalAgentCaller, personalAgentForbidden } from "./sharing.js"

type RouteVariables = Partial<OrganizationContextVariables> & Partial<Pick<AuthContextVariables, "session">>
const agentParams = z.object({ id: z.string().min(1).max(160) })
const channelParams = agentParams.extend({ channelId: slackChannelRefSchema })
const addBody = z.object({
  channelId: slackChannelIdSchema.optional(),
  channel: slackChannelRefSchema.optional(),
  displayName: slackDisplayNameSchema.nullable().optional(),
}).strict().refine((value) => Boolean(value.channelId || value.channel), "Provide channel or channelId.")
const notFound = { error: "personal_agent_not_found" }
const channelNotFound = { error: "slack_channel_not_found", message: "This agent is not in that Slack channel." }
const managersOnly = personalAgentForbidden("Only the owner or a manager can choose this agent's Slack channels.")
const conflictSchema = z.object({
  error: z.enum(["slack_not_installed", "slack_workspace_ambiguous", "slack_channel_taken", "slack_channel_lookup_scope_missing", "slack_channel_lookup_failed"]),
  message: z.string(),
})
const off = "Agents in Slack channels are not turned on for this organization."
const responses = {
  403: jsonResponse("The caller cannot manage this agent, lacks the Manage connections permission, or needs to sign in again.", z.union([forbiddenSchema, invalidRequestSchema])),
  404: jsonResponse("Not found, or the feature is off.", notFoundSchema),
}

const recentSignIn: MiddlewareHandler<{ Variables: AuthContextVariables & Partial<OrganizationContextVariables> }> = async (c, next) => {
  const fresh = ensureFreshPrivilegedSession(c)
  if (!fresh.ok) return c.json(fresh.response, orgAccessFailureStatus(fresh.response))
  await next()
}

export function registerPersonalAgentSlackChannelRoutes<T extends { Variables: RouteVariables }>(app: Hono<T>, gate: MiddlewareHandler): void {
  const feature = requireFeature("agentSlackChannels", off)
  const manage = requireOrgPermission("connections.manage")
  const managed = async (caller: ReturnType<typeof personalAgentCaller>, agentId: string, audit: (id: string) => void) => {
    const access = await personalAgentAccess(caller, agentId, true)
    if (!access || access.state === "archived") return { status: 404, body: notFound } as const
    audit(access.agentId)
    if (!canManagePersonalAgent(access.role)) return { status: 403, body: managersOnly } as const
    return { status: 200, access, caller } as const
  }

  const describe = (options: DescribeRouteOptions) => describeRoute({ tags: ["Agents"], ...options })

  app.get("/v1/personal-agents/:id/slack-channels",
    describe({ operationId: "listPersonalAgentSlackChannels", summary: "See an agent's Slack channels", description: "Returns the Slack channels where a mention of OpenWork goes to this agent, oldest first. Only the owner or a manager of the agent can read it.",
      responses: { ...responses, 200: jsonResponse("The agent's Slack channels.", personalAgentSlackChannelListSchema) } }),
    orgMemberRoute(), gate, feature, paramValidator(agentParams), async (c) => {
      const found = await managed(personalAgentCaller(c), c.req.valid("param").id, (id) => addAuditRequestResource(c, { type: "personal_agent", id }))
      if (found.status !== 200) return c.json(found.body, found.status)
      return c.json({ channels: await listPersonalAgentSlackChannels(found.access) })
    })

  app.post("/v1/personal-agents/:id/slack-channels",
    describe({ operationId: "addPersonalAgentSlackChannel", summary: "Put an agent in a Slack channel", description: "Sends mentions of OpenWork in one Slack channel to this agent. Pass the channel by #name or by id, and an optional displayName to post under any name. A channel has one agent at most. Invite OpenWork to the channel in Slack first.",
      responses: { ...responses, 200: jsonResponse("The channel now belongs to this agent.", personalAgentSlackChannelSchema), 400: jsonResponse("Invalid request.", invalidRequestSchema), 409: jsonResponse("Slack is not connected, needs channel lookup scope, or the channel already has an agent.", conflictSchema) } }),
    orgMemberRoute(), gate, feature, manage, paramValidator(agentParams), jsonValidator(addBody), recentSignIn, async (c) => {
      const found = await managed(personalAgentCaller(c), c.req.valid("param").id, (id) => addAuditRequestResource(c, { type: "personal_agent", id }))
      if (found.status !== 200) return c.json(found.body, found.status)
      const body = c.req.valid("json")
      const channelRef = body.channel ?? body.channelId ?? ""
      const added = await addPersonalAgentSlackChannel(found.access, found.caller, channelRef, { displayName: body.displayName })
      if (added.status === "slack_not_installed") return c.json({ error: added.status, message: "Connect Slack to this organization before putting an agent in a channel." }, 409)
      if (added.status === "slack_workspace_ambiguous") return c.json({ error: added.status, message: "This organization has more than one Slack workspace connected, so the channel's workspace cannot be told apart." }, 409)
      if (added.status === "scope_missing") return c.json({ error: "slack_channel_lookup_scope_missing", message: "Reconnect Slack to grant channel list access (channels:read / groups:read), or pass the channel id (C0123ABCD)." }, 409)
      if (added.status === "lookup_failed") return c.json({ error: "slack_channel_lookup_failed", message: "Could not look up that Slack channel right now. Try again or pass the channel id (C0123ABCD)." }, 409)
      if (added.status === "channel_not_found") return c.json({ error: "slack_channel_not_found", message: `No Slack channel named ${channelRef} was found. Invite @openwork to private channels first, or pass the channel id.` }, 404)
      if (added.status === "added" || added.status === "unchanged") return c.json(added.channel)
      return c.json({ error: "slack_channel_taken", message: "This Slack channel already has an agent." }, 409)
    })

  app.delete("/v1/personal-agents/:id/slack-channels/:channelId",
    describe({ operationId: "removePersonalAgentSlackChannel", summary: "Take an agent out of a Slack channel", description: "Stops sending mentions of OpenWork in that Slack channel to this agent. Accepts either the channel id or its stored channel name.",
      responses: { ...responses, 200: jsonResponse("The agent's remaining Slack channels.", personalAgentSlackChannelListSchema), 400: jsonResponse("Invalid request.", invalidRequestSchema) } }),
    orgMemberRoute(), gate, feature, manage, paramValidator(channelParams), recentSignIn, async (c) => {
      const params = c.req.valid("param")
      const found = await managed(personalAgentCaller(c), params.id, (id) => addAuditRequestResource(c, { type: "personal_agent", id }))
      if (found.status !== 200) return c.json(found.body, found.status)
      if (!(await removePersonalAgentSlackChannel(found.access, found.caller, params.channelId))) return c.json(channelNotFound, 404)
      return c.json({ channels: await listPersonalAgentSlackChannels(found.access) })
    })
}
