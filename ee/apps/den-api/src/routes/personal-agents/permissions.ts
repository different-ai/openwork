import type { Hono, MiddlewareHandler } from "hono"
import { describeRoute, type DescribeRouteOptions } from "hono-openapi"
import { z } from "zod"
import { addPersonalAgentConnectorSchema, createPersonalAgentChangeRequestSchema, decidePersonalAgentRequestSchema, personalAgentConnectorChangeSchema, personalAgentPendingChangeSchema, personalAgentRequestListSchema, personalAgentRequestSchema, personalAgentToolCatalogSchema, setPersonalAgentSharedLoginSchema, setPersonalAgentSkillSchema } from "@openwork/types/den/personal-agents"
import { addAuditRequestResource } from "../../audit/request-capture.js"
import { requireFeature } from "../../features.js"
import { jsonValidator, orgMemberRoute, paramValidator, type OrganizationContextVariables } from "../../middleware/index.js"
import { getCatalog } from "../../mcp/index.js"
import { jsonResponse, notFoundSchema } from "../../openapi.js"
import { canManagePersonalAgent, personalAgentAccess, personalAgentOwnerScope, type PersonalAgentAccess } from "../../personal-agents/access.js"
import { setPersonalAgentSkillGrant } from "../../personal-agents/agent-member.js"
import { addPersonalAgentConnector, personalAgentConnectorError, removePersonalAgentConnector, type PersonalAgentConnectorChangeResult } from "../../personal-agents/connector-changes.js"
import { PERSONAL_AGENT_MEMORY_ERRORS } from "../../personal-agents/memory.js"
import { personalAgentToolCatalog } from "../../personal-agents/permissions-catalog.js"
import { personalAgentRepository } from "../../personal-agents/repository.js"
import { createPersonalAgentChangeRequest, decidePersonalAgentRequest, listPersonalAgentRequests } from "../../personal-agents/requests.js"
import { setPersonalAgentSharedLogin } from "../../personal-agents/shared-logins.js"
import type { AuthContextVariables } from "../../session.js"
import { automationRouteFailure } from "../automations/index.js"
import { personalAgentCaller, personalAgentForbidden } from "./sharing.js"

type RouteVariables = Partial<OrganizationContextVariables> & Partial<Pick<AuthContextVariables, "session" | "signInSessionId">>
const idSchema = z.string().min(1).max(160)
const agent = z.object({ id: idSchema })
const request = agent.extend({ requestId: idSchema })
const sharedLogin = agent.extend({ connectionId: idSchema })
const skillParam = agent.extend({ skillId: idSchema })
const connectorParam = agent.extend({ connectionId: idSchema })
const errorSchema = z.object({ error: z.string(), message: z.string().optional() })
const notFound = { error: "personal_agent_not_found" }
const requestNotFound = { error: "personal_agent_request_not_found" }
const forbidden = { error: "personal_agent_forbidden" }
const describe = (options: DescribeRouteOptions & { "x-mcp"?: true }) => describeRoute({ tags: ["Agents"], ...options })

function caller(c: { get(name: "organizationContext"): OrganizationContextVariables["organizationContext"] }) {
  const context = c.get("organizationContext")
  return { organizationId: context.organization.id, memberId: context.currentMember.id }
}

function failure(error: unknown) {
  if (error instanceof Error) {
    switch (error.message) {
      case "personal_agent_shared_logins_off": return { status: 403, body: { error: error.message, message: "Your admin has not allowed shared logins." } } as const
      case "personal_agent_shared_login_connection_unavailable": return { status: 403, body: { error: error.message, message: "Connect your own login before sharing it." } } as const
      case "personal_agent_organization_asks": return { status: 409, body: { error: error.message, message: "Your admin requires this tool to ask every time." } } as const
      case "agent_tool_approval_limit": return { status: 409, body: { error: error.message, message: "This agent has reached the tool limit for this connection. Remove a tool rule and try again." } } as const
      case "personal_agent_memory_full": return { status: 409, body: { error: error.message, message: PERSONAL_AGENT_MEMORY_ERRORS.personal_agent_memory_full } } as const
      case "personal_agent_change_stale": return { status: 409, body: { error: error.message, message: "This agent or routine changed since this was asked. Ask for the change again." } } as const
      case "personal_agent_forbidden": return { status: 403, body: forbidden } as const
      case "personal_agent_not_found": return { status: 404, body: notFound } as const
      case "personal_agent_skill_not_found": {
        const status: 404 = 404
        return { status, body: { error: error.message } }
      }
      case "personal_agent_routine_not_found": return { status: 404, body: { error: error.message, message: "That routine does not belong to this agent." } } as const
      case "personal_agent_request_decided": return { status: 409, body: { error: error.message, message: "Someone already decided this request." } } as const
      case "personal_agent_routine_required": return { status: 409, body: { error: error.message, message: "Create a routine for this agent first." } } as const
      case "personal_agent_routine_ambiguous": return { status: 409, body: { error: error.message, message: "Choose which routine to change." } } as const
      case "personal_agent_tool_policy_too_large":
      case "personal_agent_tool_policy_connection_invalid": return { status: 400, body: { error: error.message } } as const
    }
  }
  return automationRouteFailure(error)
}

export function registerPersonalAgentPermissionsRoutes<T extends { Variables: RouteVariables }>(app: Hono<T>, gate: MiddlewareHandler): void {
  app.get("/v1/personal-agents/:id/requests", describe({
    operationId: "listPersonalAgentRequests", "x-mcp": true, summary: "List requests for an agent", description: "Returns pending requests and those decided in the last 7 days, newest first, at most 50.",
    responses: { 200: jsonResponse("Requests, newest first.", personalAgentRequestListSchema), 404: jsonResponse("Agent not found.", notFoundSchema) },
  }), orgMemberRoute(), gate, paramValidator(agent), async (c) => {
    const member = caller(c)
    const access = await personalAgentAccess(member, c.req.valid("param").id)
    if (!access) return c.json(notFound, 404)
    return c.json(await listPersonalAgentRequests(access, member))
  })

  app.post("/v1/personal-agents/:id/requests", describe({
    operationId: "requestPersonalAgentChange", "x-mcp": true, summary: "Ask for a change to an agent",
    description: "Use this when a person who cannot change the agent asks for a change to what it does or how often it runs.",
    responses: { 201: jsonResponse("Change requested.", personalAgentRequestSchema), 403: jsonResponse("This agent cannot be changed.", errorSchema), 404: jsonResponse("Agent or routine not found.", notFoundSchema), 409: jsonResponse("Choose a routine to change.", errorSchema) },
  }), orgMemberRoute(), gate, paramValidator(agent), jsonValidator(createPersonalAgentChangeRequestSchema), async (c) => {
    const member = caller(c)
    const access = await personalAgentAccess(member, c.req.valid("param").id)
    if (!access) return c.json(notFound, 404)
    try {
      return c.json(await createPersonalAgentChangeRequest(access, member, c.req.valid("json")), 201)
    } catch (error) {
      const refused = failure(error)
      if (!refused) throw error
      return c.json(refused.body, refused.status)
    }
  })

  app.post("/v1/personal-agents/:id/requests/:requestId/decision", describe({
    operationId: "decidePersonalAgentRequest", summary: "Decide a request for an agent", description: "Approves or denies a pending request. Needs a person signed in, not an API key. A 409 means the request was already decided or no longer matches the agent.",
    responses: { 200: jsonResponse("Request decided.", personalAgentRequestSchema), 403: jsonResponse("You cannot make this decision.", errorSchema), 404: jsonResponse("Agent or request not found.", notFoundSchema), 409: jsonResponse("Someone already decided this request.", errorSchema) },
  }), orgMemberRoute(), gate, paramValidator(request), jsonValidator(decidePersonalAgentRequestSchema), async (c) => {
    if (!c.get("signInSessionId")) return c.json(forbidden, 403)
    const member = caller(c)
    const { id, requestId } = c.req.valid("param")
    const access = await personalAgentAccess(member, id)
    if (!access) return c.json(notFound, 404)
    try {
      const decided = await decidePersonalAgentRequest(access, member, requestId, c.req.valid("json").decision)
      return decided ? c.json(decided) : c.json(requestNotFound, 404)
    } catch (error) {
      if (error instanceof Error && error.message === "personal_agent_connector_unavailable") {
        return c.json({ error: error.message, message: "This connector is no longer available to approve." }, 409)
      }
      const refused = failure(error)
      if (!refused) throw error
      return c.json(refused.body, refused.status)
    }
  })

  app.get("/v1/personal-agents/:id/tools", describe({
    operationId: "listPersonalAgentTools", "x-mcp": true, summary: "List tools and permissions for an agent", description: "Returns each connection the agent can reach, its tools, and whether each tool is allowed, needs approval, or is blocked, including whose login the agent uses.",
    responses: { 200: jsonResponse("Tools and their permissions.", personalAgentToolCatalogSchema), 404: jsonResponse("Agent not found.", notFoundSchema) },
  }), orgMemberRoute(), gate, paramValidator(agent), async (c) => {
    const member = caller(c)
    const access = await personalAgentAccess(member, c.req.valid("param").id)
    if (!access) return c.json(notFound, 404)
    const current = await personalAgentRepository.get({ ...personalAgentOwnerScope(access), agentId: access.agentId })
    if (!current) return c.json(notFound, 404)
    return c.json(await personalAgentToolCatalog(member, current.revision.toolPolicy, access, await getCatalog(app, c.env ?? undefined)))
  })

  app.put("/v1/personal-agents/:id/shared-logins/:connectionId", describe({
    operationId: "setPersonalAgentSharedLogin", summary: "Share or take back your login for an agent", description: "Lends your own login on this connection to the agent, or takes it back. It only changes your login and needs a person signed in. Returns the updated tools.",
    responses: { 200: jsonResponse("Tools and their permissions.", personalAgentToolCatalogSchema), 403: jsonResponse("You cannot change this shared login.", errorSchema), 404: jsonResponse("Agent not found.", notFoundSchema) },
  }), orgMemberRoute(), gate, paramValidator(sharedLogin), jsonValidator(setPersonalAgentSharedLoginSchema), async (c) => {
    if (!c.get("signInSessionId")) return c.json(forbidden, 403)
    const member = caller(c)
    const { id, connectionId } = c.req.valid("param")
    const access = await personalAgentAccess(member, id)
    if (!access) return c.json(notFound, 404)
    const current = await personalAgentRepository.get({ ...personalAgentOwnerScope(access), agentId: access.agentId })
    if (!current) return c.json(notFound, 404)
    try {
      await setPersonalAgentSharedLogin(member, access, connectionId, c.req.valid("json").shared)
      return c.json(await personalAgentToolCatalog(member, current.revision.toolPolicy, access, await getCatalog(app, c.env ?? undefined)))
    } catch (error) {
      const refused = failure(error)
      if (!refused) throw error
      return c.json(refused.body, refused.status)
    }
  })

  app.put("/v1/personal-agents/:id/skills/:skillId", describe({
    operationId: "setPersonalAgentSkill", summary: "Grant or remove a skill for an agent", description: "Shares one of your accessible skills with the agent, or removes it. Returns the updated tools and skills.",
    responses: { 200: jsonResponse("Tools and skills.", personalAgentToolCatalogSchema), 403: jsonResponse("You cannot change this agent's skills.", errorSchema), 404: jsonResponse("Agent or skill not found.", notFoundSchema) },
  }), orgMemberRoute(), gate, paramValidator(skillParam), jsonValidator(setPersonalAgentSkillSchema), async (c) => {
    const member = caller(c)
    const { id, skillId } = c.req.valid("param")
    const access = await personalAgentAccess(member, id)
    if (!access) return c.json(notFound, 404)
    const current = await personalAgentRepository.get({ ...personalAgentOwnerScope(access), agentId: access.agentId })
    if (!current) return c.json(notFound, 404)
    try {
      await setPersonalAgentSkillGrant(member, access, skillId, c.req.valid("json").granted)
      const updated = await personalAgentRepository.get({ ...personalAgentOwnerScope(access), agentId: access.agentId }) ?? current
      return c.json(await personalAgentToolCatalog(member, updated.revision.toolPolicy, access, await getCatalog(app, c.env ?? undefined)))
    } catch (error) {
      const refused = failure(error)
      if (!refused) throw error
      return c.json(refused.body, refused.status)
    }
  })
  const connectorChanges = requireFeature("agentConnectorChanges", "Adding or removing one connector on an agent is not turned on for this organization.")
  const connectorResponses = {
    200: jsonResponse("The connector was added or removed, or nothing needed to change.", personalAgentConnectorChangeSchema),
    202: jsonResponse("Change requested and waiting for the owner.", personalAgentPendingChangeSchema),
    403: jsonResponse("You cannot make this change.", errorSchema),
    404: jsonResponse("Agent or connector not found, or this is not turned on.", notFoundSchema),
    409: jsonResponse("The connector cannot be added right now.", errorSchema),
  }
  const changeConnector = async (
    member: ReturnType<typeof personalAgentCaller>,
    agentId: string,
    audit: (agentId: string) => void,
    change: (access: PersonalAgentAccess, member: ReturnType<typeof personalAgentCaller>) => Promise<PersonalAgentConnectorChangeResult>,
  ) => {
    const access = await personalAgentAccess(member, agentId)
    if (!access) return { status: 404, body: notFound } as const
    if (!canManagePersonalAgent(access.role)) return { status: 403, body: personalAgentForbidden("Only the owner or a manager can change this agent.") } as const
    audit(access.agentId)
    try {
      const result = await change(access, member)
      if (!result) return { status: 404, body: notFound } as const
      if (result.kind === "requested") return { status: 202, body: { request: result.request } } as const
      return { status: 200, body: result.change } as const
    } catch (error) {
      const refused = personalAgentConnectorError(error) ?? failure(error)
      if (!refused) throw error
      return refused
    }
  }

  app.post("/v1/personal-agents/:id/connectors", describe({
    operationId: "addPersonalAgentConnector", summary: "Add one connector to an agent",
    description: "Lets the agent use one more connector without resending its whole tool policy. The connector has to be one the caller and the agent's owner can both use, connected for the owner, and not blocked for agents by the organization. The owner's change applies at once; a manager's answers 202 and waits for the owner. Adding a connector the agent already has answers 200 with changed false.",
    responses: { ...connectorResponses, 400: jsonResponse("Invalid request.", errorSchema) },
  }), orgMemberRoute(), gate, connectorChanges, paramValidator(agent), jsonValidator(addPersonalAgentConnectorSchema), async (c) => {
    const input = c.req.valid("json")
    const answer = await changeConnector(personalAgentCaller(c), c.req.valid("param").id, (agentId) => addAuditRequestResource(c, { type: "personal_agent", id: agentId }), (access, member) => addPersonalAgentConnector(access, member, input))
    return c.json(answer.body, answer.status)
  })

  app.delete("/v1/personal-agents/:id/connectors/:connectionId", describe({
    operationId: "removePersonalAgentConnector", summary: "Remove one connector from an agent",
    description: "Stops the agent from using one connector and leaves its other tool settings alone. The owner's change applies at once; a manager's answers 202 and waits for the owner. Removing a connector the agent does not have answers 200 with changed false.",
    responses: connectorResponses,
  }), orgMemberRoute(), gate, connectorChanges, paramValidator(connectorParam), async (c) => {
    const { id, connectionId } = c.req.valid("param")
    const answer = await changeConnector(personalAgentCaller(c), id, (agentId) => addAuditRequestResource(c, { type: "personal_agent", id: agentId }), (access, member) => removePersonalAgentConnector(access, member, connectionId))
    return c.json(answer.body, answer.status)
  })
}
