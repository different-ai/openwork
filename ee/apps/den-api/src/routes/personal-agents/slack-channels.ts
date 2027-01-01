import type { Hono, MiddlewareHandler } from "hono"
import { describeRoute, type DescribeRouteOptions } from "hono-openapi"
import { z } from "zod"
import { addAuditRequestResource } from "../../audit/request-capture.js"
import { jsonValidator, orgMemberRoute, paramValidator, queryValidator, requireOrgPermission, type OrganizationContextVariables } from "../../middleware/index.js"
import { forbiddenSchema, invalidRequestSchema, jsonResponse, notFoundSchema } from "../../openapi.js"
import { canManagePersonalAgent, personalAgentAccess, personalAgentOwnerScope } from "../../personal-agents/access.js"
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
import { DEFAULT_SLACK_SEND_AS_BOT_DEPS, executeSlackSendAsBot } from "../../mcp/slack-send-as-bot.js"
import { OPENWORK_CONNECTION_ID } from "../../personal-agents/connector-access.js"
import { personalAgentToolCatalog } from "../../personal-agents/permissions-catalog.js"
import { personalAgentRepository } from "../../personal-agents/repository.js"
import { canTestSlackPost, checkSlackPostingTarget, postingTarget } from "../../personal-agents/slack-posting-target.js"
import { defaultWorkbotDirectMessageDeps } from "../../slack-assistant/direct-message.js"
import { ensureFreshPrivilegedSession } from "../../privileged-session.js"
import type { AuthContextVariables } from "../../session.js"
import { orgAccessFailureStatus } from "../org/shared.js"
import { personalAgentCaller, personalAgentForbidden } from "./sharing.js"

type RouteVariables = Partial<OrganizationContextVariables> & Partial<Pick<AuthContextVariables, "session" | "signInSessionId">>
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
  const manage = requireOrgPermission("connections.manage")
  const managed = async (caller: ReturnType<typeof personalAgentCaller>, agentId: string, audit: (id: string) => void) => {
    const access = await personalAgentAccess(caller, agentId, true)
    if (!access || access.state === "archived") return { status: 404, body: notFound } as const
    audit(access.agentId)
    if (!canManagePersonalAgent(access.role)) return { status: 403, body: managersOnly } as const
    return { status: 200, access, caller } as const
  }

  const describe = (options: DescribeRouteOptions) => describeRoute({ "x-mcp": false, tags: ["Agents"], ...options })

  const ownerOnly = personalAgentForbidden("Only the agent owner can check Slack destinations and send a test.")
  const linked = async ({ organization, currentMember }: OrganizationContextVariables["organizationContext"]) => {
    const deps = defaultWorkbotDirectMessageDeps
    const installations = await deps.installations(organization.id)
    const members = await Promise.all(installations.map(async (installation) => {
      const slackUserId = await deps.linkedSlackUser({ organizationId: organization.id, userId: currentMember.userId, installation })
      return slackUserId ? { ok: true as const, ...installation, slackUserId } : null
    }))
    return members.filter((member) => member !== null)
  }
  const checkResult = z.object({ workspaces: z.array(z.string()), channel: z.string().nullable() })
  app.get("/v1/personal-agents/:id/slack-posting",
    describe({ operationId: "checkPersonalAgentSlackPosting", summary: "Check a Slack posting destination", description: "Returns the owner's linked workspaces. Supply a workspace and channel to check member access and bot membership without posting.",
      responses: { ...responses, 200: jsonResponse("Linked workspaces and the verified channel name, if available.", checkResult), 400: jsonResponse("Invalid destination.", invalidRequestSchema) } }),
    orgMemberRoute(), gate, paramValidator(agentParams), queryValidator(postingTarget.partial()), async (c) => {
      const found = await managed(personalAgentCaller(c), c.req.valid("param").id, (id) => addAuditRequestResource(c, { type: "personal_agent", id }))
      if (found.status !== 200) return c.json(found.body, found.status)
      if (!c.get("signInSessionId") || found.access.role !== "owner") return c.json(ownerOnly, 403)
      const members = await linked(c.get("organizationContext"))
      const { teamId, channelId } = c.req.valid("query")
      const member = members.find((item) => item.teamId === teamId)
      const channel = member && teamId && channelId ? await checkSlackPostingTarget(member, { teamId, channelId }) : null
      return c.json({ workspaces: members.map((item) => item.teamId), channel })
    })

  app.post("/v1/personal-agents/:id/slack-posting/test",
    describe({ operationId: "testPersonalAgentSlackPosting", summary: "Send a Slack test message", description: "Sends one fixed test from OpenWork to a channel the owner has allowed. Checks the current policy, workspace and channel again before sending.",
      responses: { ...responses, 200: jsonResponse("Slack confirmed the post.", z.object({ messageTs: z.string() })), 400: jsonResponse("Invalid destination.", invalidRequestSchema), 409: jsonResponse("The post could not be confirmed.", invalidRequestSchema) } }),
    orgMemberRoute(), gate, paramValidator(agentParams), jsonValidator(postingTarget), recentSignIn, async (c) => {
      const found = await managed(personalAgentCaller(c), c.req.valid("param").id, (id) => addAuditRequestResource(c, { type: "personal_agent", id }))
      if (found.status !== 200) return c.json(found.body, found.status)
      const { access, caller } = found
      if (!c.get("signInSessionId") || access.role !== "owner") return c.json(ownerOnly, 403)
      if (access.pausedAt !== null) return c.json(personalAgentForbidden("Resume the agent before sending a test."), 403)
      const target = c.req.valid("json")
      const context = c.get("organizationContext")
      const member = (await linked(context)).find((item) => item.teamId === target.teamId)
      if (!member || !await checkSlackPostingTarget(member, target)) return c.json(personalAgentForbidden("Check your Slack connection and invite OpenWork to the channel."), 403)
      const current = await personalAgentRepository.get({ ...personalAgentOwnerScope(access), agentId: access.agentId })
      if (!current) return c.json(notFound, 404)
      const catalog = await personalAgentToolCatalog(caller, current.revision.toolPolicy, access)
      const tools = catalog.connections.find((connection) => connection.connectionId === OPENWORK_CONNECTION_ID)?.tools ?? []
      if (!canTestSlackPost(access.agentId, target, tools)) return c.json(personalAgentForbidden("Allow this channel before sending a test."), 403)
      const result = await executeSlackSendAsBot({
        organizationId: context.organization.id, userId: context.currentMember.userId, memberId: context.currentMember.id,
        hasWriteScope: true, approvedChannel: target,
        attribution: { agentName: current.agent.name, trigger: "test" },
        body: { target: "channel", channelId: target.channelId, text: "Test message from OpenWork. Channel posting is connected." },
      }, { ...DEFAULT_SLACK_SEND_AS_BOT_DEPS, resolveMember: async () => member })
      const ts = result.structuredContent.messageTs
      if (result.isError || typeof ts !== "string") return c.json({ error: "slack_test_unconfirmed", message: "Check Slack before trying again." }, 409)
      return c.json({ messageTs: ts })
    })

  app.get("/v1/personal-agents/:id/slack-channels",
    describe({ operationId: "listPersonalAgentSlackChannels", summary: "See an agent's Slack channels", description: "Returns the Slack channels where a mention of OpenWork goes to this agent, oldest first. Only the owner or a manager of the agent can read it.",
      responses: { ...responses, 200: jsonResponse("The agent's Slack channels.", personalAgentSlackChannelListSchema) } }),
    orgMemberRoute(), gate, paramValidator(agentParams), async (c) => {
      const found = await managed(personalAgentCaller(c), c.req.valid("param").id, (id) => addAuditRequestResource(c, { type: "personal_agent", id }))
      if (found.status !== 200) return c.json(found.body, found.status)
      return c.json({ channels: await listPersonalAgentSlackChannels(found.access) })
    })

  app.post("/v1/personal-agents/:id/slack-channels",
    describe({ operationId: "addPersonalAgentSlackChannel", summary: "Put an agent in a Slack channel", description: "Sends mentions of OpenWork in one Slack channel to this agent. Pass the channel by #name or by id, and an optional displayName to post under any name. Up to 10 agents from the same organization can share a channel; mentions route by name or relevance. Invite OpenWork to the channel in Slack first.",
      responses: { ...responses, 200: jsonResponse("The channel now belongs to this agent.", personalAgentSlackChannelSchema), 400: jsonResponse("Invalid request.", invalidRequestSchema), 409: jsonResponse("Slack is not connected, needs channel lookup scope, or the channel already has an agent.", conflictSchema) } }),
    orgMemberRoute(), gate, manage, paramValidator(agentParams), jsonValidator(addBody), recentSignIn, async (c) => {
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
    orgMemberRoute(), gate, manage, paramValidator(channelParams), recentSignIn, async (c) => {
      const params = c.req.valid("param")
      const found = await managed(personalAgentCaller(c), params.id, (id) => addAuditRequestResource(c, { type: "personal_agent", id }))
      if (found.status !== 200) return c.json(found.body, found.status)
      if (!(await removePersonalAgentSlackChannel(found.access, found.caller, params.channelId))) return c.json(channelNotFound, 404)
      return c.json({ channels: await listPersonalAgentSlackChannels(found.access) })
    })
}
