import { driveFeatures } from "../drives/connection.js"
import { resolveCloudCodingCaller } from "../cloud-coding/caller.js"
import { registerNativeMcpEvents } from "../native-mcp-events/mcp.js"
import { eventThreadForPrincipal } from "../mcp-events/context.js"
import { registerMcpEventTools } from "../mcp-events/tools.js"
import { createAgentMcpServer, WORKFLOW_SAVE_INSTRUCTIONS } from "./agent-server.js"
export { createAgentMcpServer, AGENT_MCP_INSTRUCTIONS, LEGACY_AGENT_MCP_INSTRUCTIONS, AGENT_MCP_GUIDANCE_URI } from "./agent-server.js"
import { APP_STARTER_RESOURCE_ROOT, appAuthoringStarter, registerAppStarterResources } from "./app-authoring-starter.js"
import type { BuildAnAppSkillOptions } from "./build-an-app-skill.js"
import type { McpAppStorage } from "@openwork/types/mcp-app"
import { PLUGIN_AGENT_INDEX } from "@openwork/types/plugin-agents"
import { startMcpAppTiming } from "@openwork/types/mcp-app-timing"
import {
  McpServer,
  ProtocolError,
  ProtocolErrorCode,
  SdkError,
  SdkErrorCode,
  type ToolAnnotations,
} from "@modelcontextprotocol/server"
import { eq } from "@openwork-ee/den-db/drizzle"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { openworkCloudMcpConnectionActionSchema } from "@openwork/types/den/mcp-connection-action"
import type { Hono } from "hono"
import type { RequestIdVariables } from "hono/request-id"
import { z } from "zod"
import { connectorCatalogSchema, type ConnectorCatalog } from "@openwork/types/connection-action-app"
import { connectorCatalogForQuery } from "./connector-catalog.js"
import { registerAgentConnectionActionApp } from "./connection-action-app.js"
import { publicRoute, tokenRoute } from "../middleware/index.js"
import { db } from "../db.js"
import { getMcpResourceContext, isFirstPartyMcpPrincipal, mcpPrincipalCredentialId, thirdPartyMcpUserId, verifyMcpRequest } from "./auth.js"
import { AUDIT_UNAVAILABLE_TOOL_MESSAGE, AuditUnavailableError, auditUnavailableToolResult, mcpAuditPrincipal, runMcpServiceAction, serviceAuditResourceId, serviceErrorStatus, toolResultStatus } from "../audit/mcp-service-audit.js"
import { DEN_MCP_APP_HOST_SCOPE, DEN_MCP_WRITE_SCOPE } from "./scopes.js"
import { agentCheckRequestsAvailable, registerAgentCheckRequestTool } from "./agent-check-request.js"
import { AGENT_NOTE_PROGRESS_TOOL_NAME, AGENT_REMEMBER_TOOL_NAME, AGENT_UPDATE_SELF_TOOL_NAME, registerAgentMemoryTools } from "./agent-memory-tools.js"
import { AGENT_CONNECTOR_REQUEST_TOOL_NAME, registerAgentConnectorRequestTool } from "./agent-connector-request.js"
import { HARNESS_FEEDBACK_INSTRUCTIONS, harnessFeedbackAvailable, registerHarnessFeedbackTool } from "./harness-feedback.js"
import { getCatalog, protectedResourceMetadata, protectedResourceMetadataRoute } from "./index.js"
import { preflightMcpJsonRpcRequest } from "./json-rpc-preflight.js"
import { createScopedAgentMcpHttpHandlers, subscriptionsDrainingResponse, type AgentMcpAudience } from "./agent-http.js"
import { onDraining } from "../drain-state.js"
import { remoteSessionDirectTools } from "./remote-session-tools.js"
import { registerConnectFullTools, type CapabilityCall } from "./connect-full-tools.js"
import { rejectStandaloneSseResponse } from "./standalone-sse.js"
import { appLogger } from "../observability/logger.js"
import {
  compareCapabilityMatches,
  EXECUTE_CAPABILITY_TOOL_NAME,
  SEARCH_CAPABILITIES_TOOL_NAME,
  type CapabilityMatch,
} from "./search.js"
import { mcpMemberForToken, resolveMcpMember, resolveMcpMemberIdentity } from "./external-capabilities.js"
import { buildMarketplaceCapabilityName, executeMarketplaceCapability, listAccessiblePluginAgents, listAccessibleMarketplaceSkillDescriptors, listAccessibleMarketplaceSkillSources, parseMarketplaceCapabilityName, readMarketplaceSkillFiles, type RemoteSkillDescriptor } from "./marketplace-capabilities.js"
import type { CloudActor } from "../remote-sessions/cloud-actor.js"
import { findSkillFile, registerSkillsExtension, resolveSkills, type ResolvedSkill } from "./skills-extension.js"
import { readSkillFileBytes } from "../skill-file-blobs.js"
import { skillFileMimeType, skillFileText } from "../skill-files.js"
import { resolvePublicOrigin } from "../capability-sources/generic-oauth.js"
import { automationService } from "../automations/service.js"
import { AGENT_AUTOMATION_INDEX_LIMIT, AGENT_AUTOMATION_INDEX_URI, registerAgentAutomationResources } from "./automation-index.js"
import { env } from "../env.js"
import { cachedOrganizationFeatureContext } from "../features.js"
import { getOrganizationContextForUser } from "../orgs.js"
import { executeLiveArtifactWorkflow, getWorkflowDetail, getWorkflowSnapshot } from "../workflows.js"
import { artifactFreshness } from "../workflow-artifacts.js"
import { PluginArchAuthorizationError, requirePluginArchCapability } from "../routes/org/plugin-system/access.js"
import {
  WORKFLOW_ARTIFACT_APP_SCHEMA_VERSION,
  registerAgentWorkflowArtifactApp,
} from "./workflow-artifact-app.js"
import {
  executeBuiltinSkillCapability,
  listBuiltinSkillDescriptors,
} from "./builtin-skills.js"
import {
  buildCapabilityToolTree,
  liveArtifactConnectionFailure,
  createCapabilityRegistryContext,
  executeCapability,
  externalCapabilityErrorToolResult,
  externalCapabilitySuccessToolResult,
  searchCapabilityRegistry,
  slackSendAsBotAvailable,
  withUsageSource,
  workflowExecutionAuditStatus,
  type ExecuteCapabilityToolResult,
} from "./capability-registry.js"
import { executeWorkflowAuthoringTest, workflowAuthoringTestInputSchema, workflowAuthoringTestOutputSchema } from "./workflow-authoring-test.js"
import { workflowCodeRules } from "./codemode-script-object.js"
import { newWorkflowLanguage } from "./workflow-service.js"
import { parseNativeCapabilityName } from "./native-capabilities.js"
import { gmailFileInputPreflightSchema } from "../capability-sources/gmail-file-input.js"
import { recordWorkflowRun } from "../workflow-runs.js"
import { withPrimaryReads } from "../read-routing.js"
import {
  activateArtifactViewRevision,
  getGeneratedArtifactViewRevision,
  listArtifactViews,
  loadArtifactViewRevision,
  readArtifactViewSource,
  retireArtifactView,
  saveArtifactViewRevision,
} from "../artifact-views.js"
import {
  registerAgentGeneratedArtifactViews,
  registerGeneratedArtifactResource,
} from "./generated-artifact-views.js"
import type { PluginArchActorContext } from "../routes/org/plugin-system/access.js"
import { parseArtifactViewResourceUri } from "../artifact-view-resource.js"
import {
  listUsableExternalMcpConnections,
  readyExternalMcpConnectionsForMember,
} from "../capability-sources/external-mcp-connections.js"
import {
  CONNECT_MCP_APP_HOST_CAPABILITY_HEADER,
  CONNECT_MCP_SERVER_INDEX_URI,
  connectMcpServerIndexAppCapacity,
  registerConnectMcpServerIndex,
  selectConnectMcpServerIndexConnections,
  supportsConnectMcpAppHost,
  supportsConnectNativeSkills,
  supportsNativeMcpAppResults,
} from "./connect-mcp-server-index.js"
import { registerAgentSkillTools } from "./skill-created-app.js"
import { ensurePersonalAgentMember, listSponsoredAgentSkills, SKILLS_CONNECTION_ID, upsertAgentConfigObjectSkillGrant } from "../personal-agents/agent-member.js"
import { PERSONAL_AGENT_UNAPPROVABLE_WRITE, personalAgentExecutionContext, personalAgentPolicyRefusal, personalAgentRunDispatchRefusal } from "../personal-agents/permissions-dispatch.js"
import { agentApprovalContext, approvedAgentConnectorTools } from "../tool-permissions/approvals.js"
import { listTeamsForMember } from "../member-teams.js"
import { personalAgentExecution, personalAgentRunId } from "./workbot-turn-limits.js"
import { GET_SKILL_TOOL_NAME, LIST_SKILLS_TOOL_NAME, registerAgentSkillCatalogTools, standardSkillMarkdown, type RemoteSkillSource } from "./skill-tools.js"
import { isSkillDocumentUri, isSkillFileUri, readCachedSkill, rememberSkillRead, skillReadResponse } from "./skill-read-cache.js"
import {
  parseSkillSyncRequest,
  skillBatchResponse,
  skillIndexChanges,
  unchangedSkillIndexResponse,
  type SkillSyncRequest,
} from "./skill-index-sync.js"
import { cache } from "../cache.js"
import {
  connectionActionSearchCard,
  connectionActionAppMeta,
  connectionActionPayloadSchema,
} from "./connection-action.js"
import { needsGeneratedArtifactCatalog } from "./generated-artifact-catalog-request.js"
import { AppBuilderError, mcpAppLaunchResult, registerAppBuilderTools, searchMcpApps } from "./app-builder-tools.js"
import { resolveMcpAppTools } from "./app-tools.js"
import { artifactStorageSupported } from "../mcp-app-storage/index.js"
import { bindMcpAppStorage, registerAppStorageTools } from "./app-storage-tools.js"
import { createMcpApp, isActiveMcpApp, listAccessibleMcpApps, loadMcpAppServerDefinition, McpAppError, readMcpApp, updateMcpApp, type McpAppEntry } from "../mcp-apps.js"
import {
  createConfigObjectVersion,
  createPluginBundle,
  getConfigObjectDetail,
  listConfigObjectPlugins,
  listPluginMemberships,
  PluginArchRouteFailure,
} from "../routes/org/plugin-system/store.js"

const agentMcpLogger = appLogger.child({ component: "agent_mcp" })

export { externalToolContent } from "./tool-content.js"
export { externalCapabilityErrorToolResult, externalCapabilitySuccessToolResult }
export type { ExecuteCapabilityToolResult }

export { EXECUTE_CAPABILITY_TOOL_NAME }
export const EXECUTE_CAPABILITY_SCRIPT_TOOL_NAME = "execute_capability_script"
const searchCapabilityTypeSchema = z.enum(["all", "api", "admin", "mcp", "marketplace", "skills", "connectors"])
export const EXECUTE_CAPABILITY_TIMEOUT_MS = 180_000

export const SEARCH_CAPABILITIES_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
}
export const EXECUTE_CAPABILITY_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: true,
}

const connectionStatusOutputSchema = openworkCloudMcpConnectionActionSchema.extend({
  layer: z.enum(["mcp_connection", "downstream_provider"]),
  errorCode: z.enum(["not_connected", "invalid_refresh_token", "invalid_grant", "unauthorized", "provider_error"]),
  message: z.string(),
  action: z.object({
    type: z.enum(["connect", "reconnect", "update_credentials", "inspect_connection", "fix_provider", "fix_network", "contact_openwork"]),
    label: z.string(),
    surface: z.enum(["openwork_your_connections", "openwork_organization_connections", "provider_admin_console", "network_infrastructure", "openwork_support"]),
    retry: z.literal("search_capabilities"),
    url: z.string().url().optional(),
    askForKey: z.object({
      capability: z.literal("postMcpConnectionsCredentialPrompt"),
      path: z.object({ connectionId: z.string() }),
      body: z.object({ scope: z.enum(["shared", "personal"]) }),
    }).optional(),
  }),
})

const legacyCapabilityMatchOutputSchema = z.object({
  name: z.string(),
  method: z.string(),
  path: z.string(),
  score: z.number(),
  summary: z.string(),
  pathParams: z.array(z.string()),
  queryParams: z.array(z.string()),
  hasBody: z.boolean(),
  bodySchema: z.unknown().optional(),
  querySchema: z.unknown().optional(),
  outputSchema: z.unknown().optional(),
  argumentsSchema: z.unknown().optional(),
  schemaDigest: z.string().optional(),
  invocation: z.object({ argumentsField: z.literal("body") }).optional(),
  readOnly: z.boolean().optional(),
  kind: z.string().optional(),
  mcpApp: z.object({ resourceUri: z.string() }).optional(),
  status: z.string().optional(),
  hint: z.string().optional(),
  connectionStatus: connectionStatusOutputSchema.optional(),
  scriptPath: z.string().optional(),
}).passthrough()

export const SEARCH_CAPABILITIES_OUTPUT_SCHEMA = z.object({
  matches: z.array(legacyCapabilityMatchOutputSchema),
  connectionAction: connectionActionPayloadSchema.optional(),
  connectorCatalog: connectorCatalogSchema.optional(),
  hint: z.string().optional(),
})

async function mcpRequestInfo(request: Request): Promise<{
  id: string | number | null
  method: string | null
  resourceUri: string | null
  generatedCatalog: boolean
  toolName: string | null
  skillSync: SkillSyncRequest | null
}> {
  if (request.method.toUpperCase() !== "POST") return { id: null, method: null, resourceUri: null, generatedCatalog: false, toolName: null, skillSync: null }
  const body: unknown = await request.clone().json().catch(() => null)
  const id = typeof body === "object" && body !== null && "id" in body && (typeof body.id === "string" || typeof body.id === "number")
    ? body.id
    : null
  const method = typeof body === "object"
    && body !== null
    && "method" in body
    && typeof body.method === "string"
    ? body.method
    : null
  const params = typeof body === "object" && body !== null && "params" in body && typeof body.params === "object" && body.params !== null
    ? body.params
    : null
  const resourceUri = params && "uri" in params && typeof params.uri === "string" ? params.uri : null
  const toolName = method === "tools/call" && params && "name" in params && typeof params.name === "string" ? params.name : null
  return {
    id, method, resourceUri, generatedCatalog: needsGeneratedArtifactCatalog(method, params), toolName,
    skillSync: method === "resources/read" ? parseSkillSyncRequest(params) : null,
  }
}

export const AGENT_SKILL_INDEX_URI = "skill://index.json"
export const AGENT_SKILL_INDEX_SCHEMA = "https://schemas.agentskills.io/discovery/0.2.0/schema.json"

export type AgentResourceFamilies = {
  connectMcpServerIndex: boolean
  skills: boolean
  appStarters: boolean
  automations: boolean
  generatedArtifactView: boolean
}

export function agentResourceFamiliesForRequest(
  method: string | null,
  resourceUri: string | null,
): AgentResourceFamilies {
  if (method === "resources/list") {
    return {
      connectMcpServerIndex: true,
      skills: true,
      appStarters: true,
      automations: true,
      generatedArtifactView: true,
    }
  }
  if (method !== "resources/read" || !resourceUri) {
    return {
      connectMcpServerIndex: false,
      skills: false,
      appStarters: false,
      automations: false,
      generatedArtifactView: false,
    }
  }
  return {
    connectMcpServerIndex: resourceUri === CONNECT_MCP_SERVER_INDEX_URI,
    skills: resourceUri === AGENT_SKILL_INDEX_URI || isSkillDocumentUri(resourceUri) || isSkillFileUri(resourceUri),
    appStarters: resourceUri.startsWith(`${APP_STARTER_RESOURCE_ROOT}/`),
    automations: resourceUri === AGENT_AUTOMATION_INDEX_URI,
    generatedArtifactView: parseArtifactViewResourceUri(resourceUri) !== null,
  }
}

export function buildAgentSkillIndex(skills: RemoteSkillDescriptor[], resolved?: ResolvedSkill[]) {
  const byCapability = new Map(resolved?.map((entry) => [entry.skill.capability, entry]))
  const listed = resolved ? skills.filter((skill) => byCapability.has(skill.capability)) : skills
  return {
    $schema: AGENT_SKILL_INDEX_SCHEMA,
    ...(resolved ? { delivery: "native" as const } : {}),
    skills: listed.map((skill) => {
      const entry = byCapability.get(skill.capability)
      return {
        name: skill.name,
        type: "skill-md" as const,
        title: skill.title,
        description: skill.description,
        modelDiscovery: true,
        url: skill.location,
        capability: skill.capability,
        ...(skill.marketplaceName ? { marketplaceName: skill.marketplaceName } : {}),
        ...(skill.pluginName ? { pluginName: skill.pluginName } : {}),
        ...(entry?.content ? { digest: entry.content.digest, size: entry.content.size } : {}),
        ...(entry?.content?.files.length ? { files: entry.content.files.map((file) => ({ path: file.path, digest: file.digest, size: file.size })) } : {}),
        ...(entry?.blocked ? { setup: entry.blocked } : {}),
      }
    }),
  }
}

export async function resolveAgentSkills(input: {
  skills: RemoteSkillDescriptor[]
  organizationId: string
  member: Awaited<ReturnType<typeof resolveMcpMemberIdentity>>
  buildAnApp?: BuildAnAppSkillOptions
}): Promise<ResolvedSkill[]> {
  const marketplace = await listAccessibleMarketplaceSkillSources({ organizationId: input.organizationId, member: input.member })
  const sources = new Map<string, RemoteSkillSource>(marketplace)
  for (const skill of input.skills) {
    const builtin = await executeBuiltinSkillCapability(skill.capability, input.organizationId, input.buildAnApp)
    if (builtin) sources.set(skill.capability, { content: builtin.content, provenance: builtin.provenance })
  }
  return resolveSkills(input.skills, sources)
}

export async function readRemoteSkillSource(input: {
  skill: RemoteSkillDescriptor
  organizationId: string
  member: Awaited<ReturnType<typeof resolveMcpMemberIdentity>>
  recordUse: boolean
  buildAnApp?: BuildAnAppSkillOptions
}): Promise<RemoteSkillSource> {
  const builtinResult = await executeBuiltinSkillCapability(input.skill.capability, input.organizationId, input.buildAnApp)
  if (builtinResult) return { content: builtinResult.content, provenance: builtinResult.provenance }
  const marketplace = parseMarketplaceCapabilityName(input.skill.capability)
  if (!marketplace) return null
  const marketplaceResult = await executeMarketplaceCapability({
    organizationId: input.organizationId,
    member: input.member,
    pluginId: marketplace.pluginId,
    configObjectId: marketplace.configObjectId,
    ...(input.recordUse ? { usageSource: "agent" as const } : {}),
  })
  if (!marketplaceResult.ok || marketplaceResult.result.kind !== "skill") return null
  const result = marketplaceResult.result
  if (typeof result.content !== "string") {
    if (typeof result.status === "string" && typeof result.hint === "string") {
      return { blocked: { status: result.status, message: result.hint, action: result.action ?? null } }
    }
    return null
  }
  return {
    content: result.content,
    provenance: result.provenance,
    files: await readMarketplaceSkillFiles({ organizationId: input.organizationId, configObjectId: marketplace.configObjectId }),
  }
}

const EXECUTE_CAPABILITY_TIMEOUT_MESSAGE = `The capability call exceeded ${EXECUTE_CAPABILITY_TIMEOUT_MS / 1_000}s. Retry once; if it times out again, narrow the request (fewer results, tighter query) and tell the user the service is slow — do NOT tell them to reconfigure or reconnect.`

function textContent(text: string): { text: string; type: "text" }[] {
  return [{ type: "text", text }]
}

export function capabilitySearchToolResult<T extends CapabilityMatch>(matches: T[], coverageHint?: string, connectorCatalog?: ConnectorCatalog | null, connectionIntent = false, compact = false) {
  const hint = [
    ...(matches.length === 0 ? [connectorCatalog ? "These are setup suggestions, not connected tools. Use their setup actions; adding a connector requires an organization admin." : "No matches. Try broader or different keywords."] : []),
    ...(coverageHint ? [coverageHint] : []),
  ].join(" ")
  const card = connectionIntent ? connectionActionSearchCard(matches) : null
  const result = {
    matches,
    ...(hint ? { hint } : {}),
    ...(card ? { connectionAction: card } : {}),
    ...(connectorCatalog ? { connectorCatalog } : {}),
  }
  return {
    content: textContent(JSON.stringify(result, null, compact ? undefined : 2)),
    structuredContent: result,
    ...(card ? { _meta: connectionActionAppMeta(card.connectionId) } : {}),
  }
}

export function connectorSetupToolResult() {
  return capabilitySearchToolResult([], undefined, connectorCatalogForQuery("", true), false, true)
}

function capabilityTimeoutResult(capability: string): ExecuteCapabilityToolResult {
  const payload = { error: "capability_timeout", capability, message: EXECUTE_CAPABILITY_TIMEOUT_MESSAGE }
  return { isError: true, content: textContent(JSON.stringify(payload)), structuredContent: payload }
}

function isTimeoutError(error: unknown): boolean {
  if (error instanceof SdkError && error.code === SdkErrorCode.RequestTimeout) {
    return true
  }
  if (error instanceof DOMException && (error.name === "TimeoutError" || error.name === "AbortError")) {
    return true
  }
  return error instanceof Error && /\b(time(?:d)? out|timeout)\b/i.test(error.message)
}

export async function executeCapabilityWithBudget<T extends ExecuteCapabilityToolResult>(input: {
  capability: string
  timeoutMs?: number
  invoke: () => Promise<T>
}): Promise<T | ExecuteCapabilityToolResult> {
  let timeout: ReturnType<typeof setTimeout> | undefined
  const timeoutResult = new Promise<ExecuteCapabilityToolResult>((resolve) => {
    timeout = setTimeout(() => resolve(capabilityTimeoutResult(input.capability)), input.timeoutMs ?? EXECUTE_CAPABILITY_TIMEOUT_MS)
  })
  try {
    const invocation = input.invoke()
    void invocation.catch(() => undefined)
    return await Promise.race([invocation, timeoutResult])
  } catch (error) {
    if (isTimeoutError(error)) {
      return capabilityTimeoutResult(input.capability)
    }
    throw error
  } finally {
    if (timeout) clearTimeout(timeout)
  }
}

export function registerAgentSkillResources(input: {
  server: McpServer
  skills: RemoteSkillDescriptor[]
  organizationId: string
  member: Awaited<ReturnType<typeof resolveMcpMemberIdentity>>
  buildAnApp?: BuildAnAppSkillOptions
  resolveSkills?: () => Promise<ResolvedSkill[]>
  onSkillRead?: (uri: string, text: string) => void
  indexSync?: { revision: string | null; known?: Record<string, string> }
  fileRead?: { uri: string; resolveSkills: () => Promise<ResolvedSkill[]> }
}) {
  const fileRead = input.fileRead
  if (fileRead) {
    input.server.registerResource("agent-skill-file", fileRead.uri, {
      title: fileRead.uri.slice(fileRead.uri.lastIndexOf("/") + 1),
      description: "A supporting file of an Agent Skill.",
    }, async () => {
      const file = findSkillFile(await fileRead.resolveSkills(), fileRead.uri)
      if (!file) throw new ProtocolError(ProtocolErrorCode.InvalidParams, `No skill file at ${fileRead.uri} is available to you.`)
      const bytes = await readSkillFileBytes(input.organizationId, file)
      if (!bytes) throw new ProtocolError(ProtocolErrorCode.InternalError, `The skill file at ${fileRead.uri} could not be read. Try again.`)
      const text = skillFileText(bytes)
      return {
        contents: [text !== null
          ? { uri: file.uri, mimeType: file.mimeType, text }
          : { uri: file.uri, mimeType: skillFileMimeType(file.path, false), blob: Buffer.from(bytes).toString("base64") }],
      }
    })
  }
  input.server.registerResource("agent-skills-index", AGENT_SKILL_INDEX_URI, {
    title: "Available Agent Skills",
    description: "Authorized Agent Skills discovery index for this OpenWork member.",
    mimeType: "application/json",
  }, async () => {
    const index = buildAgentSkillIndex(input.skills, input.resolveSkills ? await input.resolveSkills() : undefined)
    return {
      contents: [{
        uri: AGENT_SKILL_INDEX_URI,
        mimeType: "application/json",
        text: JSON.stringify(input.indexSync ? skillIndexChanges(index, input.indexSync.revision, input.indexSync.known) : index),
      }],
    }
  })
  for (const skill of input.skills) {
    input.server.registerResource(skill.name, skill.location, {
      title: skill.title,
      description: skill.description,
      mimeType: "text/markdown",
    }, async () => {
      const source = await readRemoteSkillSource({
        skill,
        organizationId: input.organizationId,
        member: input.member,
        recordUse: false,
        buildAnApp: input.buildAnApp,
      })
      if (!source) {
        throw new ProtocolError(ProtocolErrorCode.InvalidRequest, "Skill is no longer available")
      }
      if ("blocked" in source) {
        throw new ProtocolError(ProtocolErrorCode.InvalidRequest, source.blocked.message)
      }
      const text = standardSkillMarkdown(skill, source.content)
      input.onSkillRead?.(skill.location, text)
      return {
        contents: [{
          uri: skill.location,
          mimeType: "text/markdown",
          text,
        }],
      }
    })
  }
}

const cloudAgentMcpRequests = new WeakMap<Request, { actor: CloudActor; artifactCapability?: string }>()

export async function dispatchCloudAgentMcpRequest(
  request: Request,
  actor: CloudActor,
  artifactCapability: string | undefined,
  fetch: (request: Request) => Response | Promise<Response>,
) {
  cloudAgentMcpRequests.set(request, { actor, artifactCapability })
  try {
    return await fetch(request)
  } finally {
    cloudAgentMcpRequests.delete(request)
  }
}

export function registerAgentMcpRoutes<T extends { Variables: RequestIdVariables & Record<string, unknown> }>(app: Hono<T>) {
  const handlers = createScopedAgentMcpHttpHandlers(
    (error) => agentMcpLogger.warn("Agent MCP transport error", { error }),
  )
  onDraining(() => {
    void handlers.closeSubscriptions().catch((error) => appLogger.warn("Failed to close Agent MCP subscriptions during drain", { error }))
  })

  app.get("/.well-known/oauth-protected-resource/mcp/agent", protectedResourceMetadataRoute("agent"), publicRoute, (c) =>
    c.json(protectedResourceMetadata(c.req.raw, "agent")))
  app.get("/mcp/agent/.well-known/oauth-protected-resource", protectedResourceMetadataRoute("agent"), publicRoute, (c) =>
    c.json(protectedResourceMetadata(c.req.raw, "agent")))

  app.all("/mcp/agent", tokenRoute, async (c) => {
    const requestIdValue = c.get("requestId")
    const requestId = typeof requestIdValue === "string" ? requestIdValue : "unknown"
    const principal = await verifyMcpRequest(
      c.req.raw.headers,
      getMcpResourceContext(c.req.raw, "agent", requestId),
    )
    if (principal instanceof Response) {
      return principal
    }

    if (c.req.method === "GET") {
      return rejectStandaloneSseResponse()
    }

    const preflightResponse = await preflightMcpJsonRpcRequest(c.req.raw, requestId)
    if (preflightResponse) {
      return preflightResponse
    }

    const requestInfo = await mcpRequestInfo(c.req.raw)
    const method = requestInfo.method
    if (method === "notifications/initialized" && requestInfo.id === null) {
      return new Response(null, { status: 202 })
    }
    if (method === "subscriptions/listen" && handlers.draining()) return subscriptionsDrainingResponse(requestInfo.id)
    const organizationId = normalizeDenTypeId("organization", principal.organizationId)
    const personalRun = personalAgentRunId(principal.scopes)
    if (personalRun !== undefined) {
      const refusal = await personalAgentRunDispatchRefusal(principal.scopes, organizationId)
      if (refusal && method !== "tools/call") {
        return c.json({ jsonrpc: "2.0", id: requestInfo.id, error: { code: -32000, message: refusal.message } })
      }
      if (method === "tools/call") {
        if (requestInfo.id === null) return new Response(null, { status: 202 })
        const allowed = new Set<string | null>([SEARCH_CAPABILITIES_TOOL_NAME, EXECUTE_CAPABILITY_TOOL_NAME,
          EXECUTE_CAPABILITY_SCRIPT_TOOL_NAME, LIST_SKILLS_TOOL_NAME, GET_SKILL_TOOL_NAME, AGENT_REMEMBER_TOOL_NAME, AGENT_NOTE_PROGRESS_TOOL_NAME,
          AGENT_UPDATE_SELF_TOOL_NAME, AGENT_CONNECTOR_REQUEST_TOOL_NAME])
        const blocked = refusal ?? (allowed.has(requestInfo.toolName) ? null : personalAgentPolicyRefusal(PERSONAL_AGENT_UNAPPROVABLE_WRITE))
        if (blocked) return c.json({ jsonrpc: "2.0", id: requestInfo.id, result: {
          isError: true, content: textContent(JSON.stringify(blocked)), structuredContent: blocked,
        } })
      }
    }
    const skillReadUri = method === "resources/read" && requestInfo.id !== null && isSkillDocumentUri(requestInfo.resourceUri)
      ? requestInfo.resourceUri
      : null
    const skillFileReadUri = method === "resources/read" && isSkillFileUri(requestInfo.resourceUri) ? requestInfo.resourceUri : null
    const skillBatch = skillReadUri && requestInfo.skillSync && (requestInfo.skillSync.uris || requestInfo.skillSync.use)
      ? { uris: [...new Set([skillReadUri, ...(requestInfo.skillSync.uris ?? [])])], use: requestInfo.skillSync.use === true }
      : null
    const indexSync = method === "resources/read" && requestInfo.resourceUri === AGENT_SKILL_INDEX_URI ? requestInfo.skillSync : null
    const inventoryRevision = skillReadUri || indexSync ? await cache.inventory.revision(organizationId) : null
    if (indexSync?.revision && indexSync.revision === inventoryRevision && requestInfo.id !== null) {
      return unchangedSkillIndexResponse(requestInfo.id, AGENT_SKILL_INDEX_URI, AGENT_SKILL_INDEX_SCHEMA, inventoryRevision)
    }
    const skillReadKey = skillReadUri && inventoryRevision && !skillBatch
      ? { organizationId, userId: principal.userId, uri: skillReadUri, revision: inventoryRevision }
      : null
    const cachedSkill = skillReadKey ? readCachedSkill(skillReadKey) : null
    if (skillReadKey && cachedSkill !== null && requestInfo.id !== null) {
      return skillReadResponse(requestInfo.id, skillReadKey.uri, cachedSkill)
    }

    const finishIndexTiming = startMcpAppTiming("den.agent-index-read")
    const catalog = await getCatalog(app as unknown as Hono, c.env)
    const { features: organizationFeatures } = await cachedOrganizationFeatureContext(organizationId, principal.userId)
    const member = await resolveMcpMember({
      userId: principal.userId,
      organizationId: principal.organizationId,
    })
    const memberIdentity = member ? mcpMemberForToken(member.identity, principal.scopes) : null
    const cloudRequest = cloudAgentMcpRequests.get(c.req.raw)
    const cloudArtifactName = cloudRequest?.artifactCapability
    if (cloudRequest && (organizationId !== cloudRequest.actor.organizationId || principal.userId !== cloudRequest.actor.userId
      || memberIdentity?.orgMembershipId !== cloudRequest.actor.memberId)) {
      return c.json({ error: "mcp_membership_revoked" }, 403)
    }
    const connectMcpAppHostSupported = supportsConnectMcpAppHost(
      c.req.header(CONNECT_MCP_APP_HOST_CAPABILITY_HEADER),
    ) && principal.scopes.has(DEN_MCP_APP_HOST_SCOPE)
    const firstPartyToken = isFirstPartyMcpPrincipal(principal)
    const audience: AgentMcpAudience = { organizationId, userId: principal.userId }
    const redirectUriBase = resolvePublicOrigin(c.req.raw, env.apiPublicUrl)
    const auditPrincipal = mcpAuditPrincipal({
      organizationId,
      userId: principal.userId,
      memberId: memberIdentity?.orgMembershipId,
      credentialId: mcpPrincipalCredentialId(principal),
    })
    const cloudCodingCaller = organizationFeatures.cloudCoding && memberIdentity ? await resolveCloudCodingCaller(principal, c.req.raw.headers) : null
    const capabilityContext = createCapabilityRegistryContext({
      app: app as unknown as Hono,
      env: c.env,
      catalog,
      principal,
      organizationId,
      member: memberIdentity,
      cloudCodingCaller,
      redirectUriBase,
      generatedArtifactViewsEnabled: env.generatedArtifactViewsEnabled,
      organizationFeatures: await driveFeatures(organizationId, organizationFeatures),
      audit: auditPrincipal,
      browserApprovalUserId: thirdPartyMcpUserId(principal),
      usageSource: "agent",
    })
    const appServersEnabled = env.appMcpServersEnabled
    const agentExecution = personalAgentExecution(principal.scopes)
    let skillReaderPromise: Promise<typeof memberIdentity> | null = null
    const loadSkillReaderMember = (): Promise<typeof memberIdentity> => {
      skillReaderPromise ??= (async () => {
        if (!agentExecution || !memberIdentity) return memberIdentity
        const execContext = await personalAgentExecutionContext(agentExecution, organizationId, memberIdentity.orgMembershipId, principal.userId)
        if (!execContext) return memberIdentity
        const agentIdentity = await ensurePersonalAgentMember(organizationId, execContext.agentId)
        if (!agentIdentity || agentIdentity.sponsorMemberId === memberIdentity.orgMembershipId) return memberIdentity
        const sponsorTeams = await listTeamsForMember({ organizationId, memberId: agentIdentity.sponsorMemberId })
        return { orgMembershipId: agentIdentity.sponsorMemberId, teamIds: sponsorTeams.map((team) => team.id) }
      })()
      return skillReaderPromise
    }
    let remoteSkillsPromise: Promise<RemoteSkillDescriptor[]> | null = null
    const loadRemoteSkills = (): Promise<RemoteSkillDescriptor[]> => {
      remoteSkillsPromise ??= (async () => {
        if (agentExecution && memberIdentity) {
          const execContext = await personalAgentExecutionContext(agentExecution, organizationId, memberIdentity.orgMembershipId, principal.userId)
          if (!execContext || execContext.paused) return []
          const approvedOnce = await approvedAgentConnectorTools({
            organizationId,
            memberId: memberIdentity.orgMembershipId,
            connectionId: SKILLS_CONNECTION_ID,
            context: agentApprovalContext(execContext, agentExecution),
          })
          const sponsored = await listSponsoredAgentSkills({
            organizationId: principal.organizationId,
            agentId: execContext.agentId,
            callerMemberId: memberIdentity.orgMembershipId,
            approvedOnce,
          })
          return [...sponsored.granted].sort((a, b) => a.name.localeCompare(b.name) || a.capability.localeCompare(b.capability))
        }
        return [
          ...listBuiltinSkillDescriptors(),
          ...(await listAccessibleMarketplaceSkillDescriptors({
            organizationId: principal.organizationId,
            member: memberIdentity,
          })),
        ].sort((a, b) => a.name.localeCompare(b.name) || a.capability.localeCompare(b.capability))
      })()
      return remoteSkillsPromise
    }
    let libraryContextPromise: Promise<PluginArchActorContext | null> | null = null
    const loadLibraryContext = (): Promise<PluginArchActorContext | null> => libraryContextPromise ??= (async () => {
      if (!member) return null
      const organizationContext = await getOrganizationContextForUser({
        userId: normalizeDenTypeId("user", principal.userId),
        organizationId,
      })
      return organizationContext ? { organizationContext, memberTeams: member.teams, session: null } : null
    })()
    const appAccess = { organizationId: principal.organizationId, member: memberIdentity }
    let mcpAppsPromise: Promise<McpAppEntry[]> | null = null
    const loadMcpApps = () => mcpAppsPromise ??= listAccessibleMcpApps(appAccess).catch((error: unknown) => {
      if (cloudArtifactName !== undefined) throw new Error("Could not list openable artifacts")
      console.error("mcp_app_listing_failed", { organizationId: principal.organizationId, error: error instanceof Error ? error.message : String(error) })
      return []
    })
    let openableAppsPromise: Promise<McpAppEntry[]> | null = null
    const loadOpenableApps = () => openableAppsPromise ??= (async () => {
      const apps = await loadMcpApps()
      if (apps.length === 0 || !memberIdentity) return apps
      const connections = await listUsableExternalMcpConnections({
        organizationId,
        orgMembershipId: memberIdentity.orgMembershipId,
        teamIds: memberIdentity.teamIds,
      }).catch((error: unknown) => {
        if (cloudArtifactName !== undefined) throw new Error("Could not check openable artifact capacity")
        console.error("mcp_app_capacity_check_failed", { organizationId: principal.organizationId, error: error instanceof Error ? error.message : String(error) })
        return null
      })
      return connections ? apps.slice(0, connectMcpServerIndexAppCapacity(connections.length)) : apps
    })()
    const nativeSkills = Boolean(memberIdentity)
    const skillsExtension = Boolean(memberIdentity)
    let resolvedSkillsPromise: Promise<ResolvedSkill[]> | null = null
    const buildAnApp: BuildAnAppSkillOptions = { storage: artifactStorageSupported }
    const loadResolvedSkills = (): Promise<ResolvedSkill[]> => resolvedSkillsPromise ??= (async () => resolveAgentSkills({
      skills: await loadRemoteSkills(),
      organizationId: principal.organizationId,
      member: await loadSkillReaderMember(),
      buildAnApp,
    }))()
    if (skillBatch && requestInfo.id !== null) {
      const skills = await loadRemoteSkills()
      const contents: Array<{ uri: string; text: string }> = []
      for (const uri of skillBatch.uris) {
        const skill = skills.find((entry) => entry.location === uri)
        if (!skill) continue
        const key = inventoryRevision ? { organizationId, userId: principal.userId, uri, revision: inventoryRevision } : null
        const cached = key && !skillBatch.use ? readCachedSkill(key) : null
        if (cached !== null) {
          contents.push({ uri, text: cached })
          continue
        }
        const source = await readRemoteSkillSource({ skill, organizationId: principal.organizationId, member: memberIdentity, recordUse: skillBatch.use, buildAnApp })
        if (!source || "blocked" in source) continue
        const text = standardSkillMarkdown(skill, source.content)
        if (key) rememberSkillRead(key, text)
        contents.push({ uri, text })
      }
      finishIndexTiming()
      return skillBatchResponse(requestInfo.id, contents)
    }
    const storageStatusOf = (definition: { app: { appId: string; revisionId: string }; storage?: McpAppStorage }) => definition.storage && memberIdentity
      ? bindMcpAppStorage({ organizationId, appId: definition.app.appId, revisionId: definition.app.revisionId, storage: definition.storage, memberId: memberIdentity.orgMembershipId }).status
      : undefined
    const resolveArtifact = async (name: string) => {
      const plugin = appServersEnabled && !personalRun ? parseMarketplaceCapabilityName(name) : null
      return plugin && await isActiveMcpApp({ organizationId: principal.organizationId, appId: plugin.configObjectId })
        ? await loadMcpAppServerDefinition({ ...appAccess, appId: plugin.configObjectId }).catch((error: unknown) => {
          if (cloudArtifactName !== undefined && !(error instanceof McpAppError && error.status === 404)) {
            throw new Error("Could not resolve artifact launch")
          }
          return null
        })
        : null
    }
    const cloudArtifact = cloudArtifactName === undefined ? null : await resolveArtifact(cloudArtifactName)
    if (cloudArtifactName !== undefined && (!cloudArtifact
      || buildMarketplaceCapabilityName(cloudArtifact.app.pluginId, cloudArtifact.app.appId) !== cloudArtifactName
      || !(await loadOpenableApps()).some(app => app.appId === cloudArtifact.app.appId))) {
      return c.json({ error: "tool_not_available" }, 403)
    }
    const nativeMcpAppResults = supportsNativeMcpAppResults(c.req.header(CONNECT_MCP_APP_HOST_CAPABILITY_HEADER))
    const executeCapabilityTool = async ({ name, arguments: args, schemaDigest, path, query, body }: CapabilityCall & { schemaDigest?: string }) => {
      if (cloudRequest && (!cloudArtifact || name !== cloudArtifactName)) {
        throw new ProtocolError(ProtocolErrorCode.InvalidRequest, "Only an openable artifact can be launched from a Cloud chat.")
      }
      const definition = cloudArtifact ?? await resolveArtifact(name)
      if (definition) {
        const canOpen = (await loadOpenableApps()).some((app) => app.appId === definition.app.appId)
        return mcpAppLaunchResult({ app: definition.app, publicOrigin: redirectUriBase, message: `Opened ${definition.app.title}.`, launchInput: args ?? body, canOpen, storage: storageStatusOf(definition) })
      }
      const result = await executeCapabilityWithBudget({
        capability: name,
        invoke: async (): Promise<ExecuteCapabilityToolResult> => (
          executeCapability(capabilityContext, { name, schemaDigest, path, query, body, nativeMcpAppResults, ...(args === undefined ? {} : { arguments: args }) })
        ),
      })
      const native = parseNativeCapabilityName(name)
      if (result.isError === true
        && native?.toolName === "postCapabilitiesGoogleWorkspaceGmailDrafts"
        && (native.connectionId === "google-workspace" || /^emc_[0-9a-hjkmnp-tv-z]{26}$/.test(native.connectionId))
        && result.content.length === 1) {
        const part = result.content[0]
        if (part?.type === "text") {
          try {
            if (gmailFileInputPreflightSchema.safeParse(JSON.parse(part.text)).success) {
              return { ...result, isError: false }
            }
          } catch {
          }
        }
      }
      return result
    }
    const advertisesInstructions = method === "initialize" || method === "server/discover"
    const listsSkillsNatively = nativeSkills && supportsConnectNativeSkills(c.req.header(CONNECT_MCP_APP_HOST_CAPABILITY_HEADER))
    const harnessFeedback = await harnessFeedbackAvailable(principal)
    const server = createAgentMcpServer({
      personalDrive: Boolean(memberIdentity && principal.scopes.has(DEN_MCP_WRITE_SCOPE) && capabilityContext.catalog.some(op => op.path === "/v1/drive/access")),
      harnessFeedbackInstructions: harnessFeedback ? HARNESS_FEEDBACK_INSTRUCTIONS : undefined,
      appServers: appServersEnabled,
      cloudCoding: cloudCodingCaller !== null,
      remoteSessionStatus: Boolean(memberIdentity),
      remoteSessionEvents: true,
      canSendSlackMessages: slackSendAsBotAvailable(capabilityContext),
      slackRichMessages: organizationFeatures.slackRichMessages,
      myAgent: Boolean(memberIdentity && principal.scopes.has(DEN_MCP_WRITE_SCOPE)),
      personalAgents: Boolean(organizationFeatures.personalAgents && memberIdentity && principal.scopes.has(DEN_MCP_WRITE_SCOPE) && !capabilityContext.limitedAgentRun),
      skillsExtension,
      nativeEvents: Boolean(auditPrincipal),
      skills: skillsExtension && advertisesInstructions && !listsSkillsNatively ? await loadRemoteSkills() : undefined,
    })
    if (auditPrincipal) registerNativeMcpEvents(server, auditPrincipal, c.req.raw, principal.scopes.has(DEN_MCP_WRITE_SCOPE), { poll: true, forward: { scopes: [...principal.scopes] } })
    if (harnessFeedback) registerHarnessFeedbackTool(server, principal)
    if (skillsExtension) registerSkillsExtension(server, loadResolvedSkills)
    if (personalRun !== undefined && memberIdentity && organizationFeatures.personalAgents) {
      registerAgentMemoryTools(server, { organizationId, execution: { kind: "run", id: personalRun }, memberId: memberIdentity.orgMembershipId })
      registerAgentConnectorRequestTool(server, { execution: { kind: "run", id: personalRun }, member: memberIdentity, capabilityContext })
    }
    if (memberIdentity && agentCheckRequestsAvailable({ scopes: principal.scopes, member: true })) {
      registerAgentCheckRequestTool(server, { organizationId, memberId: memberIdentity.orgMembershipId, userId: normalizeDenTypeId("user", principal.userId), audit: auditPrincipal })
    }
    if (auditPrincipal) {
      const eventThread = await eventThreadForPrincipal(principal)
      if (eventThread) registerMcpEventTools(server, eventThread, [...principal.scopes], auditPrincipal)
    }
    registerAgentConnectionActionApp(server, { organizationId: principal.organizationId, member: memberIdentity })
    if (appServersEnabled) {
      const appActor = async (): Promise<PluginArchActorContext> => {
        const context = await loadLibraryContext()
        if (!context) throw new AppBuilderError("mcp_membership_revoked", "The OpenWork Cloud membership for this connection is unavailable.")
        return context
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
      if (artifactStorageSupported && memberIdentity) {
        const storageMember = memberIdentity
        registerAppStorageTools({
          server,
          scopes: principal.scopes,
          bind: async (appId) => {
            const definition = await loadMcpAppServerDefinition({ ...appAccess, appId }).catch(() => null)
            if (!definition?.storage) return null
            return bindMcpAppStorage({ organizationId, appId: definition.app.appId, revisionId: definition.app.revisionId, storage: definition.storage, memberId: storageMember.orgMembershipId })
          },
        })
      }
      registerAppBuilderTools({
        server,
        scopes: principal.scopes,
        publicOrigin: redirectUriBase,
        storage: artifactStorageSupported,
        service: {
          prepare: (request) => appOperation(async () => {
            await appActor()
            const tools = await resolveTools(request.tools ?? [])
            await appActor()
            return appAuthoringStarter(request, tools)
          }),
          create: (request) => appOperation(async () => {
            const context = await appActor()
            return runMcpServiceAction("mcp_app.create", appAuditPrincipal(), null, () => createMcpApp({ ...request, context, resolveTools }))
          }),
          update: (request) => appOperation(async () => {
            const context = await appActor()
            return runMcpServiceAction("mcp_app.update", appAuditPrincipal(), serviceAuditResourceId(request.appId), () => updateMcpApp({ ...request, context, resolveTools }))
          }),
          read: (request) => appOperation(async () => readMcpApp({ ...request, context: await appActor() })),
        },
        canOpen: async (appId) => (await loadOpenableApps()).some((app) => app.appId === appId),
        storageStatus: async (appId) => {
          const definition = await loadMcpAppServerDefinition({ ...appAccess, appId }).catch(() => null)
          return definition ? storageStatusOf(definition) : undefined
        },
        notifyCatalogChanged: () => {
          mcpAppsPromise = null
          openableAppsPromise = null
          handlers.notify.resourcesChanged(audience)
        },
      })
    }
    const resourceFamilies = agentResourceFamiliesForRequest(method, requestInfo.resourceUri)
    if (resourceFamilies.connectMcpServerIndex && memberIdentity) {
      const indexCandidates = selectConnectMcpServerIndexConnections({
        appHostClient: connectMcpAppHostSupported,
        connections: await listUsableExternalMcpConnections({
          organizationId,
          orgMembershipId: memberIdentity.orgMembershipId,
          teamIds: memberIdentity.teamIds,
          withheldConnectionIds: memberIdentity.withheldConnectionIds,
        }),
      })
      registerConnectMcpServerIndex({
        server,
        ...(appServersEnabled && connectMcpAppHostSupported ? { apps: await loadMcpApps() } : {}),
        connections: await readyExternalMcpConnectionsForMember(indexCandidates, memberIdentity.orgMembershipId),
        publicOrigin: redirectUriBase,
      })
    }
    const agentsUri = PLUGIN_AGENT_INDEX
    if (memberIdentity && !agentExecution && !capabilityContext.limitedAgentRun && organizationFeatures.pluginAgents
      && (method === "resources/list" || requestInfo.resourceUri === agentsUri)) {
      server.registerResource("plugin-agents", agentsUri, {
        title: "Shared plugin agents", mimeType: "application/json",
      }, async () => {
        const agents = await listAccessiblePluginAgents({ organizationId, member: memberIdentity })
        return { contents: [{ uri: agentsUri, mimeType: "application/json", text: JSON.stringify({ agents }) }] }
      })
    }
    if (resourceFamilies.skills) {
      registerAgentSkillResources({
        server,
        skills: await loadRemoteSkills(),
        organizationId: principal.organizationId,
        member: await loadSkillReaderMember(),
        buildAnApp,
        ...(nativeSkills ? { resolveSkills: loadResolvedSkills } : {}),
        ...(indexSync ? { indexSync: { revision: inventoryRevision, known: indexSync.known } } : {}),
        ...(skillFileReadUri ? { fileRead: { uri: skillFileReadUri, resolveSkills: loadResolvedSkills } } : {}),
        ...(skillReadKey ? { onSkillRead: (uri: string, text: string) => {
          if (uri === skillReadKey.uri) rememberSkillRead(skillReadKey, text)
        } } : {}),
      })
    }
    if (resourceFamilies.appStarters && appServersEnabled) {
      registerAppStarterResources(server, { storage: artifactStorageSupported })
    }
    if (resourceFamilies.automations && env.automations.runtimeEnabled) {
      const automations = memberIdentity
        ? await automationService.list({
          organizationId: principal.organizationId,
          ownerMemberId: memberIdentity.orgMembershipId,
        }, { limit: AGENT_AUTOMATION_INDEX_LIMIT }).catch(() => null)
        : null
      registerAgentAutomationResources({
        server,
        items: automations?.items ?? [],
        fetchedAt: Date.now(),
      })
    }

    finishIndexTiming()
    server.registerTool(
      SEARCH_CAPABILITIES_TOOL_NAME,
      {
        title: "Search capabilities",
        description: [
          "Search connection actions, saved Workflows, and skills by keyword.",
          appServersEnabled
            ? "Direct tools such as create_skill, get_skill, and the artifact tools prepare_app, create_app, read_app, and update_app are outside this search; call them directly."
            : "Direct MCP tools such as create_skill and save_artifact_view are outside this search; call an available direct tool itself. For an artifact or dashboard of Workflow results, use save_artifact_view and follow its prerequisites.",
          "Search covers native Google Workspace capabilities (Gmail, Calendar, Drive, Gmail drafts), org-connected external MCPs, and namespaced OpenWork Admin tools for allowlisted platform admins.",
          "Accessible Workflows appear as marketplace matches with kind workflow and execute through execute_capability like every other exact search result.",
          "Try 2-4 keyword variants before deciding a capability is unavailable.",
          "Native API matches include a connector-namespaced name, pathParams, queryParams, querySchema, hasBody, and bodySchema. External MCP matches include argumentsSchema, schemaDigest, and invocation.argumentsField.",
          appServersEnabled
            ? "A match with kind mcp_app is a standard MCP App launch capability, for either an artifact built in OpenWork or an MCP App from a connected server. Execute it normally to render its advertised ui:// resource. An artifact also has its own MCP server, named in its description."
            : "A match with kind mcp_app is a standard MCP App launch capability from a connected MCP server; execute it normally and the OpenWork host will render its advertised ui:// resource.",
          "Returns matches with exact name, summary, kind, invocation schemas, and connection status where available.",
          "An optional hint explains coverage or next steps. connectionAction carries an explicit sign-in card; connectorCatalog contains setup suggestions, not executable tools. Built-in and marketplace skills return SKILL.md when executed; list_skills/get_skill reach them directly.",
        ].join(" "),
        annotations: SEARCH_CAPABILITIES_ANNOTATIONS,
        _meta: { ui: { visibility: ["model", "app"] } },
        inputSchema: z.object({
          intent: z.enum(["discover", "connect"]).optional().describe("Use connect only when the user explicitly asks to connect, reconnect, or set up a service. Ordinary capability discovery must omit this or use discover; it will not show sign-in cards."),
          query: z.string().min(1).describe("Keywords describing the capability you need, e.g. \"create organization\" or \"list workers\"."),
          limit: z.number().int().min(1).max(20).optional().describe("Result budget for the highest-ranking capability matches."),
          type: searchCapabilityTypeSchema.optional().describe("Source to search: API operations, platform-admin tools, connected MCPs, marketplace capabilities, or skills. connectors browses setup suggestions without probing tools; all combines accessible sources."),
        }),
        outputSchema: SEARCH_CAPABILITIES_OUTPUT_SCHEMA,
      },
      async ({ query, limit, type, intent }) => {
        if (type === "connectors") return connectorSetupToolResult()
        const boundedLimit = limit ?? 5
        const includeApps = appServersEnabled && (type === undefined || type === "all" || type === "mcp" || type === "marketplace")
        const result = await searchCapabilityRegistry(capabilityContext, { query, limit: boundedLimit, type })
        const openable = includeApps ? await loadOpenableApps() : []
        const matches = [...result.matches, ...searchMcpApps(openable, query, redirectUriBase)].sort(compareCapabilityMatches).slice(0, boundedLimit)
        return capabilitySearchToolResult(matches, result.externalCoverageHint, intent === "connect" && (type === undefined || type === "all" || type === "mcp") && !matches.some(match => match.name.startsWith("mcp:")) ? connectorCatalogForQuery(query, false) : null, intent === "connect")
      },
    )

    server.registerTool(
      EXECUTE_CAPABILITY_TOOL_NAME,
      {
        title: "Execute capability",
        description: [
          "Call a capability found via search_capabilities, by its exact name. Pass path/query/body only as described by that match's pathParams/queryParams/hasBody.",
          "For external MCP capabilities, provider-advertised schema mismatches are returned as advisory schemaGuidance alongside the provider result; they do not block the downstream call.",
          "When the exact capability is a standard MCP App launch tool, this call preserves its originating tool and ui:// binding so compatible OpenWork hosts render it without requiring a generated direct-tool name.",
          "For skill capabilities listed in the remote skill catalog, this returns their authorized SKILL.md content; get_skill reads the same content by skill name without a search.",
          "Returns the capability's content and, when supplied, its structuredContent unchanged: provider fields, Workflow results, skill content, or an App launch reference. Connection failures can include a connectionAction card; schemaGuidance is advisory. Other failures return isError with the error as text and structuredContent; invalid_capability_arguments lists the issues to correct, and unknown_capability means search again.",
        ].join(" "),
        annotations: EXECUTE_CAPABILITY_ANNOTATIONS,
        _meta: { ui: { visibility: ["model", "app"] } },
        inputSchema: z.object({
          name: z.string().min(1).describe("Capability identifier from a current search_capabilities match or authorized skill catalog entry."),
          schemaDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/).optional().describe("For an external MCP match, copy the exact schemaDigest returned by search_capabilities so schema drift can be reported as advisory guidance without blocking the provider call."),
          path: z.union([z.record(z.string(), z.unknown()), z.string()]).optional().describe("Values substituted into the native API route placeholders named by the match's pathParams."),
          query: z.union([z.record(z.string(), z.unknown()), z.string()]).optional().describe("Native API URL query values used to filter, sort, or page the request, keyed as advertised by the match's querySchema and queryParams."),
          body: z.unknown().optional().describe(appServersEnabled
            ? "For native API capabilities, the JSON body. For external MCP capabilities, the arguments object matching argumentsSchema. For an App (kind mcp_app), an optional launch input object the App receives."
            : "For native API capabilities, the JSON body. For external MCP capabilities, the arguments object matching argumentsSchema."),
          arguments: z.unknown().optional().describe("Alternative to path/query/body: one object holding them for a native API capability, or the arguments object for an external MCP capability."),
        }),
      },
      executeCapabilityTool,
    )
    if (memberIdentity && !firstPartyToken && (method === "tools/list" || method === "tools/call")) {
      registerConnectFullTools({
        server,
        tools: remoteSessionDirectTools({ answer: capabilityContext.remoteSessionAnswersAllowed, attach: capabilityContext.remoteSessionAttachAllowed }),
        execute: executeCapabilityTool,
      })
    }

    registerAgentSkillCatalogTools({
      server,
      listSkills: loadRemoteSkills,
      readSkill: async (skill, read) => readRemoteSkillSource({
        skill,
        organizationId: principal.organizationId,
        member: await loadSkillReaderMember(),
        buildAnApp,
        recordUse: read.file === undefined,
      }),
      readFile: (file) => readSkillFileBytes(principal.organizationId, file),
    })

    registerAgentSkillTools({
      server,
      create: async ({ pluginName, skillMarkdown, files }) => {
        if (!principal.scopes.has(DEN_MCP_WRITE_SCOPE)) {
          return {
            ok: false,
            error: "insufficient_mcp_scope",
            message: `Creating a skill requires the ${DEN_MCP_WRITE_SCOPE} scope.`,
          }
        }
        const skillContext = await loadLibraryContext()
        if (!skillContext || !auditPrincipal) {
          return {
            ok: false,
            error: "mcp_membership_revoked",
            message: "The OpenWork Cloud membership for this connection is unavailable.",
          }
        }
        try {
          const { plugin, memberships } = await withPrimaryReads(async () => {
            const plugin = await runMcpServiceAction("plugin.bundle.create", auditPrincipal, null, async () => {
              await requirePluginArchCapability(skillContext, "plugin.create")
              await requirePluginArchCapability(skillContext, "config_object.create")
              return createPluginBundle({
                context: skillContext,
                name: pluginName,
                components: [{ type: "skill", value: { rawSourceText: skillMarkdown, ...(files ? { normalizedPayloadJson: { files } } : {}) } }],
              })
            })
            const memberships = await listPluginMemberships({
              context: skillContext,
              pluginId: plugin.id,
              includeConfigObjects: true,
              onlyActive: true,
            })
            return { plugin, memberships }
          })
          const skill = memberships.items
            .map((membership) => membership.configObject)
            .find((configObject) => configObject?.objectType === "skill")
          if (!skill || !skill.description) {
            return {
              ok: false,
              error: "skill_creation_incomplete",
              message: "The Plugin was created, but its skill could not be resolved.",
            }
          }
          if (agentExecution && memberIdentity) {
            const execContext = await personalAgentExecutionContext(agentExecution, organizationId, memberIdentity.orgMembershipId, principal.userId)
            const agentIdentity = execContext ? await ensurePersonalAgentMember(organizationId, execContext.agentId) : null
            if (agentIdentity) {
              await db.transaction((tx) => upsertAgentConfigObjectSkillGrant(tx, {
                organizationId,
                agentMemberId: agentIdentity.memberId,
                configObjectId: skill.id,
                pluginId: plugin.id,
                actorMemberId: memberIdentity.orgMembershipId,
                granted: true,
                role: "manager",
              }))
            }
          }
          return {
            ok: true,
            payload: {
              schemaVersion: "1",
              name: skill.title,
              pluginId: plugin.id,
              skillId: skill.id,
              description: skill.description,
              libraryUrl: new URL(
                `/dashboard/library/plugins/${encodeURIComponent(plugin.id)}`,
                env.betterAuthUrl,
              ).toString(),
            },
          }
        } catch (error) {
          if (error instanceof AuditUnavailableError) return { ok: false, error: "audit_unavailable", message: AUDIT_UNAVAILABLE_TOOL_MESSAGE }
          if (error instanceof PluginArchRouteFailure || error instanceof PluginArchAuthorizationError) {
            return { ok: false, error: error.error, message: error.message }
          }
          throw error
        }
      },
      update: async ({ skillId, skillMarkdown, files, reason }) => {
        if (!principal.scopes.has(DEN_MCP_WRITE_SCOPE)) {
          return {
            ok: false,
            error: "insufficient_mcp_scope",
            message: `Updating a skill requires the ${DEN_MCP_WRITE_SCOPE} scope.`,
          }
        }
        const skillContext = await loadLibraryContext()
        if (!skillContext || !auditPrincipal) {
          return {
            ok: false,
            error: "mcp_membership_revoked",
            message: "The OpenWork Cloud membership for this connection is unavailable.",
          }
        }
        try {
          const configObjectId = normalizeDenTypeId("configObject", skillId)
          const versioned = await withPrimaryReads(() => runMcpServiceAction("skill.version.create", auditPrincipal, serviceAuditResourceId(configObjectId), async () => {
            const existing = await getConfigObjectDetail(skillContext, configObjectId)
            if (existing.objectType !== "skill") return { created: false as const, objectType: existing.objectType }
            return {
              created: true as const,
              detail: await createConfigObjectVersion({
                context: skillContext,
                configObjectId,
                reason,
                value: { rawSourceText: skillMarkdown, ...(files ? { normalizedPayloadJson: { files } } : {}) },
              }),
            }
          }, { result: (value) => value.created ? null : 400 }))
          if (!versioned.created) {
            return {
              ok: false,
              error: "not_a_skill",
              message: `Config object "${skillId}" is a ${versioned.objectType}, not a skill.`,
            }
          }
          const detail = versioned.detail
          const memberships = await listConfigObjectPlugins({ context: skillContext, configObjectId })
          const pluginId = memberships.items.find((membership) => membership.removedAt === null)?.pluginId
            ?? memberships.items[0]?.pluginId
          if (!pluginId) {
            return {
              ok: false,
              error: "skill_plugin_missing",
              message: "The skill was updated, but no owning Plugin is visible to you.",
            }
          }
          if (!detail.description) {
            return {
              ok: false,
              error: "skill_update_incomplete",
              message: "The skill was updated, but its description could not be resolved.",
            }
          }
          return {
            ok: true,
            payload: {
              schemaVersion: "1",
              mode: "updated",
              name: detail.title,
              pluginId,
              skillId: detail.id,
              description: detail.description,
              libraryUrl: new URL(
                `/dashboard/library/plugins/${encodeURIComponent(pluginId)}`,
                env.betterAuthUrl,
              ).toString(),
            },
          }
        } catch (error) {
          if (error instanceof AuditUnavailableError) return { ok: false, error: "audit_unavailable", message: AUDIT_UNAVAILABLE_TOOL_MESSAGE }
          if (error instanceof PluginArchRouteFailure || error instanceof PluginArchAuthorizationError) {
            return { ok: false, error: error.error, message: error.message }
          }
          throw error
        }
      },
    })

    const loadWorkflowArtifact = async ({
      configObjectId,
      receiptId,
      maxAgeMs,
      expectedOutputSchemaDigest,
      dataMode,
      timeZone,
    }: {
      configObjectId: string
      receiptId?: string
      maxAgeMs?: number
      expectedOutputSchemaDigest?: string
      dataMode?: "live" | "snapshot"
      timeZone?: string
    }) => {
      const artifactContext = await loadLibraryContext()
      if (!artifactContext || !auditPrincipal) {
        return {
          ok: false as const,
          error: "workflow_not_found",
          message: "The Workflow is unavailable to this member.",
        }
      }
      try {
        if (dataMode === "live") {
          if (receiptId || !expectedOutputSchemaDigest) {
            return { ok: false as const, error: "invalid_arguments", message: "Live apps require a view schema and do not accept receipt overrides." }
          }
          const execution = await runMcpServiceAction("workflow.execute", auditPrincipal, serviceAuditResourceId(configObjectId), () => executeLiveArtifactWorkflow({
            context: artifactContext, configObjectId, expectedOutputSchemaDigest, timeZone,
            buildTools: (required) => buildCapabilityToolTree(withUsageSource(capabilityContext, "artifact"), required),
            describeUnavailable: (missing) => liveArtifactConnectionFailure(capabilityContext, missing),
          }), { result: workflowExecutionAuditStatus, error: serviceErrorStatus })
          if (!execution.ok) return execution
          if (!execution.receiptId) return { ok: false as const, error: "workflow_receipt_unavailable", message: "The live result could not be retained." }
          receiptId = execution.receiptId
        }
        const detail = await getWorkflowDetail({
          context: artifactContext,
          configObjectId,
          maxAgeMs,
        })
        const snapshot = receiptId
          ? await getWorkflowSnapshot({ context: artifactContext, configObjectId, receiptId })
          : detail.latestSuccessfulSnapshot
        if (!snapshot) {
          return {
            ok: false as const,
            error: "workflow_snapshot_not_found",
            message: receiptId
              ? "That immutable artifact snapshot was not found."
              : "This Workflow does not have a successful artifact snapshot yet. Run it explicitly or through its Automation first.",
          }
        }
        if (snapshot.status !== "succeeded" || snapshot.contentDeletedAt !== null
          || snapshot.markdown === null
          || snapshot.resultDigest === null || snapshot.rendererVersion !== "codemode-markdown-v1") {
          return {
            ok: false as const,
            error: "workflow_snapshot_unavailable",
            message: "This artifact snapshot has no readable successful content.",
          }
        }
        if (expectedOutputSchemaDigest && snapshot.outputSchemaDigest !== expectedOutputSchemaDigest) {
          return {
            ok: false as const,
            error: "artifact_view_schema_incompatible",
            message: "This Artifact result does not match the immutable view revision's output schema.",
          }
        }
        const freshness = receiptId
          ? artifactFreshness({
              latestFinishedAt: new Date(snapshot.finishedAt),
              latestStatus: "succeeded",
              latestSuccessfulFinishedAt: new Date(snapshot.finishedAt),
              latestSuccessfulReceiptId: snapshot.receiptId,
              maxAgeMs: Math.min(30 * 24 * 60 * 60_000, Math.max(60_000, maxAgeMs ?? 24 * 60 * 60_000)),
            })
          : detail.freshness
        return {
          ok: true as const,
          markdown: snapshot.markdown,
          payload: {
            schemaVersion: WORKFLOW_ARTIFACT_APP_SCHEMA_VERSION,
            artifact: {
              title: detail.title,
              description: detail.description,
              pluginId: snapshot.pluginId,
              configObjectId: snapshot.configObjectId,
              configObjectVersionId: snapshot.configObjectVersionId,
              receiptId: snapshot.receiptId,
              automationRunId: snapshot.automationRunId,
              source: snapshot.source,
              generatedAt: snapshot.finishedAt,
              resultDigest: snapshot.resultDigest,
              rendererVersion: snapshot.rendererVersion,
              freshness,
            },
            data: snapshot.value,
          },
        }
      } catch (error) {
        if (error instanceof AuditUnavailableError) {
          return { ok: false as const, error: "audit_unavailable", message: AUDIT_UNAVAILABLE_TOOL_MESSAGE }
        }
        if (error instanceof PluginArchAuthorizationError) {
          return {
            ok: false as const,
            error: "workflow_not_found",
            message: "The Workflow is unavailable to this member.",
          }
        }
        const message = error instanceof Error ? error.message : "workflow_not_found"
        return {
          ok: false as const,
          error: message.includes("not_found") ? "workflow_not_found" : message === "artifact_view_schema_incompatible" ? message : "workflow_unavailable",
          message: "The Workflow's retained Artifact could not be loaded.",
        }
      }
    }

    registerAgentWorkflowArtifactApp({
      server,
      load: loadWorkflowArtifact,
      selectApp: async ({ configObjectId, receiptId }) => {
        const artifactContext = env.generatedArtifactViewsEnabled ? await loadLibraryContext() : null
        if (!artifactContext) return null
        const views = await listArtifactViews({ context: artifactContext, activeOnly: true, savedOnly: true })
        const snapshot = await getWorkflowSnapshot({ context: artifactContext, configObjectId, receiptId })
        if (!snapshot) return null
        for (const view of views) {
          if (view.dataMode === "live" || view.configObjectId !== configObjectId || view.useInWorkflow === false) continue
          const revision = view.revisions.find((entry) => entry.id === view.activeRevisionId)
          if (!revision || revision.buildStatus !== "ready" || revision.retiredAt
            || revision.outputSchemaDigest !== snapshot.outputSchemaDigest) continue
          return { artifactViewId: view.id, viewRevisionId: revision.id, resourceUri: revision.resourceUri, toolName: `render_artifact_${view.id}` }
        }
        return null
      },
    })

    const listsOrCallsGeneratedViews = method === "tools/list" || method === "tools/call"
      || resourceFamilies.generatedArtifactView
    const artifactContext = env.generatedArtifactViewsEnabled && auditPrincipal && listsOrCallsGeneratedViews
      ? await loadLibraryContext()
      : null
    if (artifactContext && auditPrincipal && env.generatedArtifactViewsEnabled) {
      const artifactAuditPrincipal = auditPrincipal
      const loadGeneratedResource = async ({ artifactViewId, revisionId }: { artifactViewId: string; revisionId: string }) => {
        const { revision } = await loadArtifactViewRevision({ context: artifactContext, artifactViewId, revisionId })
        if (revision.build_status !== "ready" || !revision.compiled_html || !revision.resource_digest) {
          throw new Error("artifact_view_revision_not_ready")
        }
        return { html: revision.compiled_html, resourceDigest: revision.resource_digest, csp: revision.csp }
      }
      const generatedViews = requestInfo.generatedCatalog ? await listArtifactViews({ context: artifactContext }) : []
      registerAgentGeneratedArtifactViews({
        server,
        views: generatedViews,
        loadResource: loadGeneratedResource,
        loadData: loadWorkflowArtifact,
        readSource: (request) => readArtifactViewSource({ context: artifactContext, ...request }),
        save: (request) => runMcpServiceAction("artifact_view.save", artifactAuditPrincipal, serviceAuditResourceId(request.artifactViewId),
          () => saveArtifactViewRevision({ context: artifactContext, ...request }), { error: serviceErrorStatus }),
        activate: (request) => runMcpServiceAction("artifact_view.activate", artifactAuditPrincipal, serviceAuditResourceId(request.artifactViewId),
          () => activateArtifactViewRevision({ context: artifactContext, ...request }), { error: serviceErrorStatus }),
        retire: (request) => runMcpServiceAction("artifact_view.deactivate", artifactAuditPrincipal, serviceAuditResourceId(request.artifactViewId),
          () => retireArtifactView({ context: artifactContext, ...request }), { error: serviceErrorStatus }),
        notifyCatalogChanged: () => {
          handlers.notify.toolsChanged(audience)
          handlers.notify.resourcesChanged(audience)
        },
        legacyViewsWritable: !appServersEnabled,
      })

      const exactResource = requestInfo.resourceUri ? parseArtifactViewResourceUri(requestInfo.resourceUri) : null
      if (exactResource && !generatedViews.some((view) => view.revisions.some((revision) => revision.resourceUri === requestInfo.resourceUri))) {
        const exact = await getGeneratedArtifactViewRevision({ context: artifactContext, ...exactResource })
        registerGeneratedArtifactResource({
          server,
          view: exact.view,
          revision: exact.revision,
          loadResource: loadGeneratedResource,
        })
      }
    }

    const workflowLanguage = method === "tools/list" || method === "tools/call" ? await newWorkflowLanguage() : "codemode-js"
    server.registerTool(
      EXECUTE_CAPABILITY_SCRIPT_TOOL_NAME,
      {
        title: "Execute capability script",
        description: [
          workflowCodeRules(workflowLanguage),
          "mode defaults to adhoc with optional input parameters. Explicit live mode can call the same tools as adhoc (including connection tools), rejects all caller input, and supplies only input.runtime.{now,today,dayStart,dayEnd,timeZone} from the server; optional IANA timeZone defaults to UTC and is live-only.",
          "Use exact scriptPath from search_capabilities, never guessed namespaces or operation names. For a discovered Den/native path call it with {path:{...},query:{...},body:{...}} only as advertised; native query parameters must be wrapped in query, e.g. {query:{q:input.query}}. External MCP paths take their argumentsSchema object directly.",
          WORKFLOW_SAVE_INSTRUCTIONS,
          "Example adhoc code: return 1 + 1. Example live code: return {today:input.runtime.today}. tools.$codemode.search({query}) is for adhoc exploration; saved Workflows must call discovered paths directly.",
          "Optional inputSchema is checked before dispatch and outputSchema after execution; inspect discovered outputSchema rather than guessing. Returns value and metadata: receiptId, mode, executionType, verification, executedAt/fetchedAt, optional timeZone, and retention (scope, ttlMs, available, canSaveByReceipt, and any error/message). Retention determines whether saveWorkflow can reuse the receipt. This is an authoring test, not a saved Workflow artifact snapshot. " + (appServersEnabled
            ? "To back an App with a reusable live procedure: test with mode:live and outputSchema, saveWorkflow with receiptId and the same schemas (omit code/currentInput), then bind that saved Workflow in create_app with mode live."
            : "For live apps: test with mode:live and outputSchema, saveWorkflow with receiptId and the same schemas (omit code/currentInput), run the saved version with mode:live and timeZone, then save_artifact_view for draft preview; the user chooses Save."),
        ].join(" "),
        annotations: EXECUTE_CAPABILITY_ANNOTATIONS,
        inputSchema: workflowAuthoringTestInputSchema,
        outputSchema: workflowAuthoringTestOutputSchema,
      },
      async (request) => executeCapabilityWithBudget({
        capability: EXECUTE_CAPABILITY_SCRIPT_TOOL_NAME,
        invoke: async (): Promise<ExecuteCapabilityToolResult> => {
          if (!auditPrincipal) {
            return { isError: true, content: textContent(JSON.stringify({ error: "membership_required", message: "Workflow tests require an active organization membership." })) }
          }
          try {
            return await runMcpServiceAction("workflow_run.record", auditPrincipal, null, () => executeWorkflowAuthoringTest(request, {
              organizationId,
              orgMembershipId: memberIdentity?.orgMembershipId,
              runtime: workflowLanguage === "ecmascript" ? "standard" : "openwork",
              buildTools: () => buildCapabilityToolTree(capabilityContext),
              recordRun: (receipt) => recordWorkflowRun(db, receipt),
            }), { result: toolResultStatus })
          } catch (error) {
            if (error instanceof AuditUnavailableError) return auditUnavailableToolResult()
            throw error
          }
        },
      }),
    )

    return await (method === "subscriptions/listen"
      ? handlers.listen(audience, c.req.raw, server, requestInfo.id)
      : handlers.fetch(audience, c.req.raw, server))
  })
}
