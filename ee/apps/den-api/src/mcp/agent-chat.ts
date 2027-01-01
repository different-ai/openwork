import { driveFeatures } from "../drives/connection.js"
import { StreamableHTTPTransport } from "@hono/mcp"
import { McpServer } from "@modelcontextprotocol/server"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import type { Hono } from "hono"
import type { RequestIdVariables } from "hono/request-id"
import { z } from "zod"
import { AUDIT_UNAVAILABLE_TOOL_MESSAGE, AuditUnavailableError, mcpAuditPrincipal, runMcpServiceAction, serviceAuditResourceId } from "../audit/mcp-service-audit.js"
import { resolveCloudCodingCaller } from "../cloud-coding/caller.js"
import { env } from "../env.js"
import { cachedOrganizationFeatureContext } from "../features.js"
import { createMcpApp, isActiveMcpApp, listAccessibleMcpApps, loadMcpAppServerDefinition, McpAppError, readMcpApp, updateMcpApp, type McpAppEntry } from "../mcp-apps.js"
import { tokenRoute } from "../middleware/index.js"
import { getOrganizationContextForUser } from "../orgs.js"
import { ensurePersonalAgentMember, listSponsoredAgentSkills, SKILLS_CONNECTION_ID, SKILLS_CONNECTION_NAME } from "../personal-agents/agent-member.js"
import { askTeammateAgent, listTeammateAgents } from "../personal-agents/ask-agent.js"
import { personalAgentChatDispatchContext, personalAgentRunDispatchRefusal } from "../personal-agents/permissions-dispatch.js"
import { PluginArchAuthorizationError, type PluginArchActorContext } from "../routes/org/plugin-system/access.js"
import { PluginArchRouteFailure } from "../routes/org/plugin-system/store.js"
import { readSkillFileBytes } from "../skill-file-blobs.js"
import { skillFileText } from "../skill-files.js"
import { agentApprovalContext, approvedAgentConnectorTools } from "../tool-permissions/approvals.js"
import { primaryReadsMiddleware } from "../read-routing.js"
import { resolvePublicOrigin } from "../capability-sources/generic-oauth.js"
import { executeCapabilityWithBudget, readRemoteSkillSource, type ExecuteCapabilityToolResult } from "./agent.js"
import { registerAgentConnectorRequestTool, searchOffAgentTools, searchWords, wordScore } from "./agent-connector-request.js"
import { registerAgentMemoryTools } from "./agent-memory-tools.js"
import { appAuthoringStarter } from "./app-authoring-starter.js"
import { AppBuilderError, mcpAppLaunchResult, registerAppBuilderTools, searchMcpApps } from "./app-builder-tools.js"
import { artifactStorageSupported } from "../mcp-app-storage/index.js"
import { bindMcpAppStorage } from "./app-storage-tools.js"
import { resolveMcpAppTools } from "./app-tools.js"
import { harnessFeedbackAvailable, registerHarnessFeedbackTool } from "./harness-feedback.js"
import { getMcpResourceContext, mcpPrincipalCredentialId, verifyMcpRequest } from "./auth.js"
import { createCapabilityRegistryContext, executeCapability, searchCapabilityRegistry, type CapabilitySourceKind } from "./capability-registry.js"
import { mcpMemberForToken, resolveMcpMemberIdentity, type McpMemberIdentity } from "./external-capabilities.js"
import type { InternalApp } from "./catalog.js"
import { getCatalog } from "./index.js"
import { parseMarketplaceCapabilityName, type RemoteSkillDescriptor } from "./marketplace-capabilities.js"
import { findRemoteSkill, standardSkillMarkdown, supportingFilesNote } from "./skill-tools.js"
import { preflightMcpJsonRpcRequest } from "./json-rpc-preflight.js"
import { rejectStandaloneSseResponse } from "./standalone-sse.js"
import { personalAgentChatTurnId } from "./workbot-turn-limits.js"
import { listTeamsForMember } from "../member-teams.js"

const AGENT_CHAT_SOURCES: readonly CapabilitySourceKind[] = ["catalog", "native", "externalMcp", "harnessFeedback"]

function textResult(value: unknown, isError = false) {
  const part: { type: "text"; text: string } = { type: "text", text: JSON.stringify(value) }
  return { content: [part], isError }
}

export function registerAgentChatMcpRoutes<T extends { Variables: RequestIdVariables & Record<string, unknown> }>(app: Hono<T>) {
  app.all("/mcp/agent-chat", tokenRoute, primaryReadsMiddleware, async (c) => {
    const requestId = c.get("requestId")
    const raw = c.req.raw
    const principal = await verifyMcpRequest(raw.headers, { ...getMcpResourceContext(raw, "agent", requestId), agentChatOnly: true })
    if (principal instanceof Response) return principal
    if (raw.method === "GET") return rejectStandaloneSseResponse()
    const preflight = await preflightMcpJsonRpcRequest(raw, requestId)
    if (preflight) return preflight
    const turnId = personalAgentChatTurnId(principal.scopes)
    if (!turnId) return c.json({ error: "forbidden" }, 403)
    const organizationId = normalizeDenTypeId("organization", principal.organizationId)
    const identity = await resolveMcpMemberIdentity(principal)
    const context = identity && await personalAgentChatDispatchContext(turnId, organizationId, identity.orgMembershipId, principal.userId)
    if (!identity || !context || context.paused) return c.json({ error: "personal_agent_chat_inactive" }, 403)
    const member = mcpMemberForToken(identity, principal.scopes)
    const scopes = principal.scopes
    const redirectUriBase = resolvePublicOrigin(raw, env.apiPublicUrl)
    const internalApp: InternalApp = app
    const [catalog, { features: organizationFeatures }, harnessFeedback] = await Promise.all([
      getCatalog<unknown>(internalApp, c.env),
      cachedOrganizationFeatureContext(organizationId, principal.userId),
      harnessFeedbackAvailable(principal),
    ])
    const cloudCodingOn = Boolean(organizationFeatures.cloudCoding && organizationFeatures.personalAgents)
    const cloudCodingCaller = cloudCodingOn ? await resolveCloudCodingCaller(principal, raw.headers) : null
    const sourceKinds: CapabilitySourceKind[] = [
      ...AGENT_CHAT_SOURCES,
      ...(organizationFeatures.conversationMentions ? ["remoteSession" as const] : []),
      ...(cloudCodingOn ? ["cloudCoding" as const] : []),
      ...(organizationFeatures.personalAgents ? ["slackSendAsBot" as const] : []),
    ]
    const auditPrincipal = mcpAuditPrincipal({ organizationId, userId: principal.userId, memberId: member.orgMembershipId, credentialId: mcpPrincipalCredentialId(principal) })
    const artifactsEnabled = Boolean(organizationFeatures.personalAgents && env.appMcpServersEnabled)
    const capabilityContext = createCapabilityRegistryContext({
      app: internalApp,
      env: c.env,
      catalog,
      principal,
      organizationId,
      member,
      cloudCodingCaller,
      redirectUriBase,
      generatedArtifactViewsEnabled: env.generatedArtifactViewsEnabled,
      organizationFeatures: await driveFeatures(organizationId, organizationFeatures),
      audit: auditPrincipal,
      usageSource: "agent",
      sourceKinds,
    })
    const server = new McpServer({ name: "openwork-agent-chat", version: "1.0.0" })
    const appAccess = { organizationId, member: identity }
    let mcpAppsPromise: Promise<McpAppEntry[]> | null = null
    const loadMcpApps = () => mcpAppsPromise ??= listAccessibleMcpApps(appAccess).catch(() => [])
    let libraryContextPromise: Promise<PluginArchActorContext | null> | null = null
    const loadLibraryContext = (): Promise<PluginArchActorContext | null> => libraryContextPromise ??= (async () => {
      const [organizationContext, memberTeams] = await Promise.all([
        getOrganizationContextForUser({
          userId: normalizeDenTypeId("user", principal.userId),
          organizationId,
        }),
        listTeamsForMember({ organizationId, memberId: identity.orgMembershipId }),
      ])
      return organizationContext ? { organizationContext, memberTeams, session: null } : null
    })()
    const loadSkills = async () => {
      const approvedOnce = await approvedAgentConnectorTools({
        organizationId,
        memberId: identity.orgMembershipId,
        connectionId: SKILLS_CONNECTION_ID,
        context: agentApprovalContext(context, { kind: "chat", id: turnId }),
      })
      return listSponsoredAgentSkills({
        organizationId,
        agentId: context.agentId,
        callerMemberId: identity.orgMembershipId,
        approvedOnce,
      })
    }
    const sponsorReader = async (): Promise<McpMemberIdentity> => {
      const agentIdentity = await ensurePersonalAgentMember(organizationId, context.agentId)
      if (!agentIdentity || agentIdentity.sponsorMemberId === identity.orgMembershipId) return identity
      const teams = await listTeamsForMember({ organizationId, memberId: agentIdentity.sponsorMemberId })
      return { orgMembershipId: agentIdentity.sponsorMemberId, teamIds: teams.map((team) => team.id) }
    }
    server.registerTool("search_capabilities", {
      description: "Search every tool this agent could use: OpenWork's own tools (its routines, memory and requests, the person's OpenWork data), skills shared with this agent, and the person's connected apps. matches are tools you can call now, with the exact name, and pathParams, queryParams and bodySchema, or argumentsSchema and schemaDigest for a connected app. skills are the skills granted to this agent that you can read now. offTools are tools or skills that fit the query but are off for this agent: ask for that one with request_agent_connector_access, passing its connector and tool. offConnectors names every connector that is off.",
      inputSchema: z.object({ query: z.string().trim().min(1).max(500), limit: z.number().int().min(1).max(20).optional() }).strict(),
    }, async ({ query, limit }) => {
      const words = searchWords(query)
      const [found, agentSkills, apps] = await Promise.all([
        searchCapabilityRegistry(capabilityContext, { query, limit: limit ?? 5 }),
        loadSkills(),
        artifactsEnabled ? loadMcpApps() : Promise.resolve([]),
      ])
      const appMatches = artifactsEnabled ? searchMcpApps(apps, query, redirectUriBase) : []
      const matches = [...found.matches, ...appMatches].sort((left, right) => right.score - left.score).slice(0, limit ?? 5)
      const aboutSkills = words.includes("skill")
      const wanted = words.filter((word) => word !== "skill")
      const scored = agentSkills.granted.map((skill) => ({ skill, score: wordScore(wanted, skill.name, skill.title, skill.description) }))
      const named = scored.filter(({ score }) => score > 0).sort((a, b) => b.score - a.score)
      const fitting = named.length > 0 || !aboutSkills ? named : scored
      const off = await searchOffAgentTools(capabilityContext, {
        query,
        limit: 8,
        alsoMatch: (connectionId, toolName) => connectionId === SKILLS_CONNECTION_ID && (
          aboutSkills
          || agentSkills.offForCaller.some((skill) => skill.capability === toolName && wordScore(wanted, skill.name, skill.title, skill.description) > 0)
        ),
      })
      return textResult({
        matches,
        ...(found.externalCoverageHint ? { hint: found.externalCoverageHint } : {}),
        ...(fitting.length > 0 ? {
          skills: fitting.slice(0, 20).map(({ skill }) => ({ name: skill.capability, title: skill.title, description: skill.description.slice(0, 240) })),
          skillsHint: "Read a skill with execute_capability and its name, then follow it.",
        } : {}),
        offTools: off.offTools,
        offConnectors: off.offConnectors,
      })
    })
    const readSkill = async (skill: RemoteSkillDescriptor, file: unknown): Promise<ExecuteCapabilityToolResult> => {
      const refusal = await personalAgentRunDispatchRefusal(scopes, organizationId)
      if (refusal) return textResult(refusal, true)
      const readerMember = await sponsorReader()
      const source = await readRemoteSkillSource({ skill, organizationId, member: readerMember, recordUse: typeof file !== "string" })
      if (!source) return textResult({ error: "skill_unavailable", message: `Skill "${skill.name}" is no longer available.` }, true)
      if ("blocked" in source) return textResult({ error: "skill_needs_setup", message: source.blocked.message }, true)
      const files = source.files ?? []
      if (typeof file === "string") {
        const entry = files.find(({ path }) => path === file.replace(/^\.\//, ""))
        const bytes = entry && await readSkillFileBytes(organizationId, entry)
        const text = bytes ? skillFileText(bytes) : null
        return text === null
          ? textResult({ error: "unknown_skill_file", message: `Skill "${skill.name}" has no readable file "${file}".`, files: files.map(({ path }) => path) }, true)
          : { content: [{ type: "text", text }] }
      }
      const note = supportingFilesNote(skill, files).replace("get_skill", "execute_capability, passing body")
      return { content: [{ type: "text", text: [standardSkillMarkdown(skill, source.content), ...(note ? ["---", note] : [])].join("\n\n") }] }
    }
    server.registerTool("execute_capability", {
      description: "Call a tool by its exact name from search. For an OpenWork tool pass path, query and body as the match's pathParams, queryParams and bodySchema describe. For a connected app pass its arguments object as body and copy the schema digest. For a skill pass its name, and body { file } to read one of its supporting files. A tool that needs approval cannot run until a person approves it.",
      inputSchema: z.object({ name: z.string().min(1).max(400), schemaDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/).optional(),
        path: z.record(z.string(), z.unknown()).optional(), query: z.record(z.string(), z.unknown()).optional(),
        arguments: z.record(z.string(), z.unknown()).optional(), body: z.record(z.string(), z.unknown()).optional() }).strict(),
    }, async ({ name, schemaDigest, path, query, arguments: args, body }) => {
      if (artifactsEnabled) {
        const plugin = parseMarketplaceCapabilityName(name)
        const definition = plugin && await isActiveMcpApp({ organizationId, appId: plugin.configObjectId })
          ? await loadMcpAppServerDefinition({ ...appAccess, appId: plugin.configObjectId }).catch(() => null)
          : null
        if (definition) {
          const storage = definition.storage
            ? bindMcpAppStorage({
              organizationId,
              appId: definition.app.appId,
              revisionId: definition.app.revisionId,
              storage: definition.storage,
              memberId: identity.orgMembershipId,
            }).status
            : undefined
          return mcpAppLaunchResult({
            app: definition.app,
            publicOrigin: redirectUriBase,
            message: `Opened ${definition.app.title}.`,
            launchInput: args ?? body,
            canOpen: true,
            storage,
          })
        }
      }
      const isSkill = name.startsWith("skill:") || name.startsWith("plugin:")
      const agentSkills = isSkill ? await loadSkills() : null
      const grantedSkill = agentSkills ? findRemoteSkill(agentSkills.granted, name) : undefined
      const offSkill = !grantedSkill && agentSkills ? findRemoteSkill(agentSkills.offForCaller, name) : undefined
      const result = await executeCapabilityWithBudget({
        capability: name,
        invoke: async (): Promise<ExecuteCapabilityToolResult> => {
          if (grantedSkill) return readSkill(grantedSkill, (args ?? body)?.file)
          if (offSkill) {
            return textResult({
              error: "skill_access_required",
              message: `This agent does not have access to "${offSkill.title}" yet. Ask the person for it with request_agent_connector_access (connectionName "${SKILLS_CONNECTION_NAME}", action "${offSkill.capability}").`,
              retryable: false,
            }, true)
          }
          return executeCapability(capabilityContext, {
            name, schemaDigest, path, query, body, ...(args === undefined ? {} : { arguments: args }),
          })
        },
      })
      return { ...result, isError: result.isError === true }
    })
    registerAgentConnectorRequestTool(server, { execution: { kind: "chat", id: turnId }, capabilityContext, member })
    registerAgentMemoryTools(server, { organizationId, execution: { kind: "chat", id: turnId }, memberId: identity.orgMembershipId, userId: principal.userId })
    if (organizationFeatures.personalAgents) {
      const actor = { organizationId, memberId: identity.orgMembershipId, userId: principal.userId }
      server.registerTool("list_teammate_agents", {
        description: "List other active agents you share access to in this organization, with each agent's id, name, one-line summary and Slack channels so you know who to ask for help.",
        inputSchema: z.object({}).strict(),
      }, async () => {
        const agents = await listTeammateAgents(actor, { excludeAgentId: context.agentId })
        return textResult({ agents })
      })
      server.registerTool("ask_agent", {
        description: "Ask another accessible agent in this organization for help or delegate a scoped question. The helper runs under its own brief, memory, tools and permissions and returns its reply. Capped at 3 handoff hops with cycle protection.",
        inputSchema: z.object({
          to: z.string().trim().min(1).max(160).describe("Target agent id or name from list_teammate_agents."),
          message: z.string().trim().min(1).max(16_000).describe("Specific question or scoped subtask for the teammate agent."),
        }).strict(),
      }, async ({ to, message }) => {
        const outcome = await askTeammateAgent({ actor, target: to, message, callerAgentId: context.agentId, callerAgentName: context.agentName, callerTurnId: turnId, signal: raw.signal })
        return textResult(outcome, !outcome.ok)
      })
    }
    if (artifactsEnabled) {
      const appActor = async (): Promise<PluginArchActorContext> => {
        const actorContext = await loadLibraryContext()
        if (!actorContext) throw new AppBuilderError("mcp_membership_revoked", "The OpenWork Cloud membership for this connection is unavailable.")
        return actorContext
      }
      const appAuditPrincipal = () => {
        if (!auditPrincipal) throw new AppBuilderError("mcp_membership_revoked", "The OpenWork Cloud membership for this connection is unavailable.")
        return auditPrincipal
      }
      const appOperation = async <Result,>(run: () => Promise<Result>): Promise<Result> => {
        try {
          return await run()
        } catch (error) {
          if (error instanceof AuditUnavailableError) throw new AppBuilderError("audit_unavailable", AUDIT_UNAVAILABLE_TOOL_MESSAGE)
          if (error instanceof McpAppError) throw new AppBuilderError(error.code, error.message)
          if (error instanceof PluginArchAuthorizationError) throw new AppBuilderError(error.error, error.message, error.reason)
          if (error instanceof PluginArchRouteFailure) {
            throw new AppBuilderError(error.error, "The artifact could not be saved. Check the Plugin and your permissions.")
          }
          throw error
        }
      }
      const resolveTools = (tools: Parameters<typeof resolveMcpAppTools>[1]) => resolveMcpAppTools(capabilityContext, tools)
      registerAppBuilderTools({
        server,
        scopes,
        publicOrigin: redirectUriBase,
        storage: artifactStorageSupported,
        notifyCatalogChanged: () => { mcpAppsPromise = null },
        service: {
          prepare: (request) => appOperation(async () => {
            await appActor()
            const tools = await resolveTools(request.tools ?? [])
            await appActor()
            return appAuthoringStarter(request, tools)
          }),
          create: (request) => appOperation(async () => {
            const actorContext = await appActor()
            return runMcpServiceAction("mcp_app.create", appAuditPrincipal(), null, () => createMcpApp({ ...request, context: actorContext, resolveTools }))
          }),
          update: (request) => appOperation(async () => {
            const actorContext = await appActor()
            return runMcpServiceAction("mcp_app.update", appAuditPrincipal(), serviceAuditResourceId(request.appId), () => updateMcpApp({ ...request, context: actorContext, resolveTools }))
          }),
          read: (request) => appOperation(async () => readMcpApp({ ...request, context: await appActor() })),
        },
        canOpen: async () => true,
        storageStatus: async (appId) => {
          const definition = await loadMcpAppServerDefinition({ ...appAccess, appId }).catch(() => null)
          return definition?.storage
            ? bindMcpAppStorage({ organizationId, appId: definition.app.appId, revisionId: definition.app.revisionId, storage: definition.storage, memberId: identity.orgMembershipId }).status
            : undefined
        },
      })
    }
    if (harnessFeedback) registerHarnessFeedbackTool(server, principal)
    const transport = new StreamableHTTPTransport()
    await server.connect(transport)
    return await transport.handleRequest(c) ?? new Response(null, { status: 204 })
  })
}
