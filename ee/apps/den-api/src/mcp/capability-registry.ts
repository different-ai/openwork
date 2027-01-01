import { agentSlackPostingTools, approvedSlackChannel } from "../personal-agents/slack-posting.js"
import { readSubjectToolPolicy } from "../tool-permissions/rules.js"
import type { CloudCodingTaskOrigin } from "../cloud-coding/tasks.js"
import { Tool, toolError } from "@openwork/codemode"
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js"
import type { DenTypeId } from "@openwork-ee/utils/typeid"
import type { CapabilityUsageSource } from "@openwork-ee/den-db/schema"
import { Effect } from "effect"
import { z } from "zod"
import { connectionActionAppSchemaVersion } from "@openwork/types/connection-action-app"
import { organizationFeatureEnabled, type FeatureMap } from "../features.js"
import { artifactStorageSupported } from "../mcp-app-storage/index.js"
import { markFeaturesUsed } from "../feature-usage.js"
import { AuditUnavailableError, auditUnavailableToolResult, runMcpServiceAction, serviceAuditResourceId, serviceErrorStatus, toolResultStatus, type McpAuditPrincipal } from "../audit/mcp-service-audit.js"
import type { AuditServiceActionName } from "../audit/service-actions.js"
import { cloudCodingSource } from "../cloud-coding/mcp/capabilities.js"
import { isPlatformAdminUserId } from "../middleware/admin.js"
import { mcpPrincipalCredentialId, type McpPrincipal } from "./auth.js"
import { catalogOperationAvailableToCapabilities, filterGmailThreadRead, filterOrgSecrets, filterPersonalAgents, filterTeamsMessaging } from "./catalog-availability.js"
import { slackDeliveryHint } from "./slack-delivery.js"
import { decidedBySecretGrant, OPENWORK_CONNECTION_ID, OPENWORK_CONNECTION_NAME, personalAgentOperationAlwaysRefused, personalAgentRemoteSessionToolForExecution } from "../personal-agents/builtin-connection.js"
import { personalAgentConnectionToolFilter, personalAgentConnectorAccess, SLACK_DM_AGENT_TOOLS } from "../personal-agents/connector-access.js"
import { PERSONAL_AGENT_UNAPPROVABLE_WRITE, personalAgentExecutionContext, personalAgentPolicyRefusal, personalAgentRunDispatchRefusal } from "../personal-agents/permissions-dispatch.js"
import { toolPermissionRefusal } from "../tool-permissions/dispatch.js"
import { isLimitedAgentRun, LIMITED_AGENT_RUN_MESSAGE, personalAgentExecution } from "./workbot-turn-limits.js"
import type { InternalApp, McpToolOperation } from "./catalog.js"
import {
  executeAdminCapability,
  listAvailableAdminCapabilities,
  parseAdminCapabilityName,
  searchAvailableAdminCapabilities,
} from "./admin-capabilities.js"
import {
  executeBuiltinSkillCapability,
  listBuiltinSkillDescriptors,
  searchBuiltinSkillCapabilities,
} from "./builtin-skills.js"
import {
  buildDenCatalogToolTree,
  buildExternalMcpToolTree,
  buildNativeProviderToolTree,
  isCredentialBoundNativeOperation,
  type BuiltCodemodeTools,
  type RequiredCapability,
} from "./codemode-tools.js"
import {
  codemodeScriptPath,
  resolveCodemodeConnectionNamespaceContext,
  type CodemodeConnectionNamespaceContext,
} from "./codemode-namespaces.js"
import {
  connectedConnectionActionPayload,
  connectionActionPayloadFromStatus,
  connectionActionPayloadSchema,
  connectionActionAppMeta,
  connectionActionTextFallback,
} from "./connection-action.js"
import {
  buildExternalCapabilityName,
  executeExternalCapability,
  externalMcpSearchCoverageHint,
  parseExternalCapabilityName,
  probeExternalConnectionStatus,
  searchExternalCapabilities,
  unavailableExternalCapabilityStatus,
  type ExternalCapabilityExecuteResult,
  type McpMemberIdentity,
} from "./external-capabilities.js"
import { invokeMcpOperation, normalizeToolBody, normalizeToolRecord } from "./invoke.js"
import {
  executeMarketplaceCapability,
  listAccessibleMarketplaceCapabilityReferences,
  parseMarketplaceCapabilityName,
  searchMarketplaceCapabilities,
  type MarketplaceCapabilityExecuteResult,
  type MarketplaceCapabilityObjectType,
  type MarketplaceWorkflowAudit,
} from "./marketplace-capabilities.js"
import {
  connectionStatusMatch,
  executeNativeCapability,
  parseNativeCapabilityName,
  searchNativeCapabilities,
} from "./native-capabilities.js"
import {
  executeRemoteSessionCapability,
  parseRemoteSessionCapabilityName,
  searchRemoteSessionCapabilities,
  type RemoteSessionAction,
} from "./remote-session-capabilities.js"
import { followRemoteSession } from "./remote-session-events.js"
import { eventThreadForPrincipal } from "../mcp-events/context.js"
import { slackPostAttribution } from "./slack-post-attribution.js"
import { DEN_MCP_WRITE_SCOPE } from "./scopes.js"
import {
  AGENT_SLACK_DM_ONLY_MESSAGE,
  executeSlackSendAsBot,
  isSlackSendAsBotCapabilityName,
  searchSlackSendAsBotCapability,
} from "./slack-send-as-bot.js"
import { getInstallation, isSlackAssistantConnection, isSlackConnection } from "../slack-assistant/repository.js"
import { resolveSlackUploadAccess } from "../slack-uploads/access.js"
import { isSlackUploadFilesCapabilityName, searchSlackUploadFilesCapability, slackUploadFilesPreflight } from "./slack-upload-files.js"
import { headlessRunTokenId } from "./headless-run-token.js"
import {
  compareCapabilityMatches,
  EXECUTE_CAPABILITY_TOOL_NAME,
  searchCapabilities,
  searchCapabilitySourceFilter,
  SEARCH_CAPABILITIES_TOOL_NAME,
  type CapabilityMatch,
  type SearchCapabilityType,
} from "./search.js"
import { externalToolContent } from "./tool-content.js"
import { capabilityCallInput } from "./capability-tool.js"
import { computerSource } from "./computer-capabilities.js"
import { harnessFeedbackSource, type HarnessFeedbackAction } from "./harness-feedback-capabilities.js"

export const CAPABILITY_SOURCE_KINDS = ["catalog", "native", "externalMcp", "marketplace", "builtinSkill", "remoteSession", "computers", "slackSendAsBot", "slackUploadFiles", "cloudCoding", "harnessFeedback", "admin"] as const
export type CapabilitySourceKind = (typeof CAPABILITY_SOURCE_KINDS)[number]

const SCRIPT_SOURCE_KINDS: readonly CapabilitySourceKind[] = CAPABILITY_SOURCE_KINDS.filter((kind) => kind !== "admin")

export type ParsedCapability =
  | { kind: "catalog"; name: string }
  | { kind: "native"; name: string; connectionId: string; toolName: string }
  | { kind: "externalMcp"; name: string; connectionId: string; toolName: string }
  | { kind: "marketplace"; name: string; configObjectId: string; pluginId: string }
  | { kind: "builtinSkill"; name: string }
  | { kind: "remoteSession"; name: string; action: RemoteSessionAction }
  | { kind: "computers"; name: string }
  | { kind: "slackSendAsBot"; name: string }
  | { kind: "slackUploadFiles"; name: string }
  | { kind: "cloudCoding"; name: string; action: "start" | "status" | "repositories" | "finish" }
  | { kind: "harnessFeedback"; name: string; action: HarnessFeedbackAction }
  | { kind: "admin"; name: string; toolName: string }

export type ExecuteCapabilityToolResult = {
  isError?: boolean
  content: CallToolResult["content"]
  structuredContent?: Record<string, unknown>
  _meta?: Record<string, unknown>
}

export type CapabilityExecuteInput = {
  name: string
  nativeMcpAppResults?: boolean
  schemaDigest?: string
  requireSchemaMatch?: boolean
  requireReadOnly?: boolean
  refuseDestructive?: boolean
  arguments?: unknown
  path?: unknown
  query?: unknown
  body?: unknown
}

export type CapabilityRegistryContext = {
  app: InternalApp
  env: unknown
  catalog: readonly McpToolOperation[]
  principal: McpPrincipal
  organizationId: DenTypeId<"organization">
  member: McpMemberIdentity | null
  cloudCodingCaller?: CloudCodingTaskOrigin | null
  redirectUriBase: string
  generatedArtifactViewsEnabled: boolean
  managedDeploymentsEnabled: boolean
  slackRichMessagesEnabled?: boolean
  slackFileUploadsEnabled?: boolean
  hasSlackUploadConnection: () => Promise<boolean>
  conversationMentionsEnabled?: boolean
  agentCloudCodingEnabled?: boolean
  agentSlackDmEnabled?: boolean
  limitedAgentRun: boolean
  agentExecution: boolean
  agentToolFilter: (connectionId: string) => Promise<((toolName: string) => boolean) | null>
  sourceKinds?: readonly CapabilitySourceKind[]
  remoteSessionAnswersAllowed: boolean
  remoteSessionAttachAllowed: boolean
  resolvePlatformAdmin: () => Promise<boolean>
  resolveNamespaceContext: () => Promise<CodemodeConnectionNamespaceContext>
  audit: McpAuditPrincipal | null
  browserApprovalUserId?: string
  usageSource: CapabilityUsageSource
}

export type CapabilityRegistryContextInput = {
  app: InternalApp
  env: unknown
  catalog: readonly McpToolOperation[]
  principal: McpPrincipal
  organizationId: DenTypeId<"organization">
  member: McpMemberIdentity | null
  cloudCodingCaller?: CloudCodingTaskOrigin | null
  redirectUriBase: string
  generatedArtifactViewsEnabled: boolean
  organizationFeatures: Partial<Pick<FeatureMap, "managedDeployments" | "gmailThreadRead" | "teamsMessaging" | "personalAgents" | "slackRichMessages" | "slackFileUploads" | "conversationMentions" | "cloudCoding" | "orgSecrets" | "personalDrives">>
  audit?: McpAuditPrincipal | null
  browserApprovalUserId?: string
  usageSource: CapabilityUsageSource
  sourceKinds?: readonly CapabilitySourceKind[]
}

const everyTool = () => true

export function createCapabilityRegistryContext(input: CapabilityRegistryContextInput): CapabilityRegistryContext {
  let platformAdmin: Promise<boolean> | undefined
  const resolvePlatformAdmin = () => {
    platformAdmin ??= isPlatformAdminUserId(input.principal.userId)
    return platformAdmin
  }
  let namespaceContext: Promise<CodemodeConnectionNamespaceContext> | undefined
  const resolveNamespaceContext = () => {
    namespaceContext ??= resolveCodemodeConnectionNamespaceContext({
      organizationId: input.organizationId,
      member: input.member,
    })
    return namespaceContext
  }
  const agentExecution = personalAgentExecution(input.principal.scopes) !== undefined
  let agentAccess: ReturnType<typeof personalAgentConnectorAccess> | undefined
  const agentToolFilter = async (connectionId: string) => {
    if (!agentExecution) return everyTool
    if (!input.member) return null
    agentAccess ??= personalAgentConnectorAccess({ scopes: input.principal.scopes, organizationId: input.organizationId, memberId: input.member.orgMembershipId })
    const access = await agentAccess
    return access ? personalAgentConnectionToolFilter(access, connectionId) : null
  }
  const catalog = filterTeamsMessaging(input.catalog, input.organizationFeatures.teamsMessaging)
  return {
    app: input.app,
    env: input.env,
    catalog: filterOrgSecrets(
      filterPersonalAgents(
        filterGmailThreadRead(
          input.organizationFeatures.personalDrives ? catalog : catalog.filter(op => op.path !== "/v1/drive/access"),
          input.organizationFeatures.gmailThreadRead,
        ),
        input.organizationFeatures.personalAgents,
      ),
      input.organizationFeatures.orgSecrets,
    ),
    principal: input.principal,
    organizationId: input.organizationId,
    member: input.member,
    cloudCodingCaller: input.cloudCodingCaller ?? null,
    redirectUriBase: input.redirectUriBase,
    generatedArtifactViewsEnabled: input.generatedArtifactViewsEnabled,
    managedDeploymentsEnabled: input.organizationFeatures.managedDeployments === true,
    slackRichMessagesEnabled: input.organizationFeatures.slackRichMessages === true,
    slackFileUploadsEnabled: input.organizationFeatures.slackFileUploads === true,
    hasSlackUploadConnection: async () => {
      if (!input.member) return false
      const { codemodeExternalMcpConnections } = await resolveNamespaceContext()
      for (const connection of codemodeExternalMcpConnections) {
        if (connection.authType !== "oauth" || connection.credentialMode !== "per_member") continue
        if (!isSlackConnection(connection) && !isSlackAssistantConnection(connection, await getInstallation(connection.id))) continue
        const access = await resolveSlackUploadAccess({
          organizationId: input.organizationId, orgMembershipId: input.member.orgMembershipId, connectionId: connection.id,
        })
        if (access.ok) return true
      }
      return false
    },
    conversationMentionsEnabled: input.organizationFeatures.conversationMentions === true,
    agentCloudCodingEnabled: Boolean(input.organizationFeatures.personalAgents && input.organizationFeatures.cloudCoding),
    agentSlackDmEnabled: input.organizationFeatures.personalAgents === true,
    limitedAgentRun: isLimitedAgentRun(input.principal.scopes),
    agentExecution,
    agentToolFilter,
    ...(input.sourceKinds ? { sourceKinds: input.sourceKinds } : {}),
    remoteSessionAnswersAllowed: input.usageSource === "agent",
    remoteSessionAttachAllowed: input.usageSource === "agent",
    resolvePlatformAdmin,
    resolveNamespaceContext,
    audit: input.audit ?? null,
    browserApprovalUserId: input.browserApprovalUserId,
    usageSource: input.usageSource,
  }
}

export function withUsageSource<T extends Pick<CapabilityRegistryContext, "usageSource">>(ctx: T, usageSource: CapabilityUsageSource): T {
  return ctx.usageSource === usageSource ? ctx : { ...ctx, usageSource }
}

export function workflowUsageContext<T extends Pick<CapabilityRegistryContext, "usageSource">>(ctx: T): T {
  return ctx.usageSource === "agent" ? withUsageSource(ctx, "workflow") : ctx
}

export function workflowExecutionAuditStatus(result: { ok: true } | { ok: false; error: string }): number | null {
  if (result.ok) return null
  if (result.error === "invalid_arguments" || result.error === "invalid_result") return 400
  if (result.error === "capability_unavailable" || result.error === "unsupported") return 424
  return 502
}

export function workflowExecutionAudit(ctx: Pick<CapabilityRegistryContext, "audit">): MarketplaceWorkflowAudit | undefined {
  const principal = ctx.audit
  if (!principal) return undefined
  return (configObjectId, run) => runMcpServiceAction("workflow.execute", principal, serviceAuditResourceId(configObjectId), run, {
    result: workflowExecutionAuditStatus, error: serviceErrorStatus,
  })
}

export function slackSendAsBotAvailable(ctx: Pick<CapabilityRegistryContext, "member" | "principal" | "agentExecution" | "agentSlackDmEnabled">): boolean {
  if (ctx.agentExecution && ctx.agentSlackDmEnabled !== true) return false
  return ctx.member !== null && ctx.principal.scopes.has(DEN_MCP_WRITE_SCOPE)
}

const SLACK_DM_AGENT_TOOL = SLACK_DM_AGENT_TOOLS[0]

function slackSendAsBotTarget(body: unknown): unknown {
  const normalized = normalizeToolBody(body)
  return typeof normalized === "object" && normalized !== null && !Array.isArray(normalized) && "target" in normalized ? normalized.target : undefined
}

const remoteSessionAuditActions: Partial<Record<RemoteSessionAction, AuditServiceActionName>> = {
  create: "remote_session.create", send: "remote_session.send", stop: "remote_session.stop", answer: "remote_session.answer",
  attach: "remote_session.attach",
}

function remoteSessionResourceId(body: unknown): string | null {
  const normalized = normalizeToolBody(body)
  if (typeof normalized !== "object" || normalized === null || Array.isArray(normalized) || !("sessionId" in normalized)) return null
  return serviceAuditResourceId(normalized.sessionId)
}

export { catalogOperationAvailableToCapabilities }

type CapabilitySearchContext = CapabilityRegistryContext & {
  sourceFilter: ReturnType<typeof searchCapabilitySourceFilter>
  marketplaceObjectTypes?: MarketplaceCapabilityObjectType[]
  reportExternalCoverage: (hint: string | undefined) => void
}

export type CapabilityLeaf = {
  namespace: string
  toolName: string
  scriptPath: string
  capabilityName: string
  readOnly?: boolean
  authority?: "den" | "external"
  definition: Tool.Definition
}

type CapabilitySourceExclusion = { excluded: string }

export type CapabilitySource = {
  kind: CapabilitySourceKind
  parseName: (name: string) => ParsedCapability | null
  search: (ctx: CapabilitySearchContext, query: string, limit: number) => Promise<CapabilityMatch[]>
  enumerate: (ctx: CapabilityRegistryContext, required?: readonly RequiredCapability[]) => Promise<CapabilityLeaf[]> | CapabilitySourceExclusion
  execute: (ctx: CapabilityRegistryContext, parsed: ParsedCapability, input: CapabilityExecuteInput) => Promise<ExecuteCapabilityToolResult>
}

function textContent(text: string): { text: string; type: "text" }[] {
  return [{ type: "text", text }]
}

function capabilityErrorResult(payload: Record<string, unknown>): ExecuteCapabilityToolResult {
  return { isError: true, content: textContent(JSON.stringify(payload)), structuredContent: payload }
}

export function unknownCapabilityResult(name: string): ExecuteCapabilityToolResult {
  return capabilityErrorResult({
    error: "unknown_capability",
    message: `No capability named "${name}". Call search_capabilities to find a valid name.`,
  })
}

const externalMcpProviderErrorOutputSchema = z.object({
  jsonRpcCode: z.number().int().optional(),
  message: z.string().optional(),
  data: z.string().optional(),
})

const externalCapabilityErrorPayloadSchema = z.object({
  error: z.string(),
  reason: z.string().optional(),
  message: z.string(),
  requiredScope: z.enum(["mcp:read", "mcp:write"]).optional(),
  referenceId: z.string().optional(),
  retryable: z.boolean().optional(),
  approvalUrl: z.url().optional(),
  providerError: externalMcpProviderErrorOutputSchema.optional(),
  connectionStatus: z.unknown().optional(),
  capability: z.string().optional(),
  issues: z.array(z.object({
    path: z.string(),
    keyword: z.string(),
    message: z.string(),
  })).optional(),
  schemaDigest: z.string().optional(),
  sameArgumentsRetryable: z.literal(false).optional(),
  retry: z.object({
    action: z.enum(["correct_arguments", "search_capabilities"]),
    searchRequired: z.boolean(),
  }).optional(),
  schemaGuidance: z.unknown().optional(),
  connectionCard: z.string().optional(),
})

export function externalCapabilityErrorToolResult(
  result: Exclude<ExternalCapabilityExecuteResult, { ok: true }>,
): ExecuteCapabilityToolResult {
  const statusCapability = result.connectionStatus
    ? buildExternalCapabilityName(result.connectionStatus.connectionId, "*")
    : undefined
  const payload = externalCapabilityErrorPayloadSchema.parse({
    error: result.error,
    ...(result.reason ? { reason: result.reason } : {}),
    message: result.message,
    ...(result.requiredScope ? { requiredScope: result.requiredScope } : {}),
    ...(result.referenceId === undefined ? {} : { referenceId: result.referenceId }),
    ...(result.retryable === undefined ? {} : { retryable: result.retryable }),
    ...(result.error === "needs_approval" && result.approvalUrl ? { approvalUrl: result.approvalUrl } : {}),
    ...(result.providerError ? { providerError: result.providerError } : {}),
    ...(result.connectionStatus ? { connectionStatus: result.connectionStatus } : {}),
    ...(result.capability ? { capability: result.capability } : {}),
    ...(result.issues ? { issues: result.issues } : {}),
    ...(result.schemaDigest ? { schemaDigest: result.schemaDigest } : {}),
    ...(result.sameArgumentsRetryable === false ? { sameArgumentsRetryable: false } : {}),
    ...(result.retry ? { retry: result.retry } : {}),
    ...(result.schemaGuidance ? { schemaGuidance: result.schemaGuidance } : {}),
    ...(statusCapability
      ? { connectionCard: `Execute "${statusCapability}" once to show the member an actionable connection card, then relay the action in text.` }
      : {}),
  })
  if (!result.connectionStatus) return capabilityErrorResult(payload)
  return {
    isError: true,
    content: textContent(JSON.stringify(payload)),
    structuredContent: connectionActionPayloadFromStatus(result.connectionStatus),
    _meta: connectionActionAppMeta(result.connectionStatus.connectionId),
  }
}

export function externalCapabilitySuccessToolResult(
  result: Extract<ExternalCapabilityExecuteResult, { ok: true }>,
  nativeMcpAppResults = false,
): ExecuteCapabilityToolResult {
  const content = externalToolContent(result.result)
  const providerStructuredContent = isRecord(result.result)
    && isRecord(result.result.structuredContent)
    ? result.result.structuredContent
    : undefined
  const failed = isRecord(result.result) && result.result.isError === true
  const structuredContent = nativeMcpAppResults && !failed && (result.mcpApp || providerStructuredContent?.["openwork/nativeMcpAppV1"] !== undefined)
    ? { "openwork/nativeMcpAppV1": result.mcpApp ?? null, structuredContent: providerStructuredContent }
    : providerStructuredContent
  const providerMeta = isRecord(result.result) && isRecord(result.result._meta)
    ? result.result._meta
    : {}
  const meta = {
    ...providerMeta,
    ...(result.mcpApp ? {
      "openwork/mcpApp": result.mcpApp,
      "openwork/serverTools": {
        searchCapabilities: SEARCH_CAPABILITIES_TOOL_NAME,
        executeCapability: EXECUTE_CAPABILITY_TOOL_NAME,
      },
    } : {}),
    ...(result.schemaGuidance ? { "openwork/schemaGuidance": result.schemaGuidance } : {}),
  }
  return {
    ...(isRecord(result.result) && typeof result.result.isError === "boolean" ? { isError: result.result.isError } : {}),
    content: [
      ...content,
      ...(result.schemaGuidance ? textContent(JSON.stringify({ "openwork/schemaGuidance": result.schemaGuidance })) : []),
    ],
    ...(structuredContent ? { structuredContent } : {}),
    ...(Object.keys(meta).length > 0 ? { _meta: meta } : {}),
  }
}

function marketplaceCapabilityErrorToolResult(
  result: Exclude<MarketplaceCapabilityExecuteResult, { ok: true }>,
): ExecuteCapabilityToolResult {
  return capabilityErrorResult(Object.fromEntries(Object.entries(result).filter(([key]) => key !== "ok")))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function isCodemodeJsonSchema(value: unknown): value is Tool.JsonSchema {
  return isRecord(value)
}

function textParts(value: unknown): string[] {
  if (!isRecord(value) || !Array.isArray(value.content)) return []
  return value.content.flatMap((part) => isRecord(part) && part.type === "text" && typeof part.text === "string" ? [part.text] : [])
}

function toolResultValue(value: unknown): unknown {
  if (isRecord(value) && value.structuredContent !== undefined) return value.structuredContent
  const text = textParts(value)
  if (text.length === 0) return null
  if (text.length > 1) return text.join("\n")
  try {
    return JSON.parse(text[0] ?? "")
  } catch {
    return text[0] ?? ""
  }
}

function toolResultError(value: unknown): string {
  const text = textParts(value).join("\n").trim()
  return text || "Capability execution failed."
}

function leavesFromBuilt(built: BuiltCodemodeTools): CapabilityLeaf[] {
  const definitions = new Map<string, { namespace: string; toolName: string; definition: Tool.Definition }>()
  for (const [namespace, tools] of Object.entries(built.tools)) {
    for (const [toolName, definition] of Object.entries(tools)) {
      definitions.set(codemodeScriptPath(namespace, toolName), { namespace, toolName, definition })
    }
  }
  return built.manifest.flatMap((entry) => {
    const resolved = definitions.get(entry.scriptPath)
    return resolved ? [{ ...resolved, ...entry }] : []
  })
}

function contentLeaf(input: {
  namespace: string
  toolName: string
  capabilityName: string
  description: string
  readOnly: boolean
  authority: "den" | "external"
  input?: Tool.JsonSchema
  run: (args: unknown) => Promise<unknown>
}): CapabilityLeaf {
  return {
    namespace: input.namespace,
    toolName: input.toolName,
    capabilityName: input.capabilityName,
    scriptPath: codemodeScriptPath(input.namespace, input.toolName),
    readOnly: input.readOnly,
    authority: input.authority,
    definition: Tool.make({
      description: input.description,
      input: input.input ?? { type: "object" },
      run: (args) => Effect.promise(() => input.run(args)),
    }),
  }
}

async function executeMarketplaceSource(
  ctx: CapabilityRegistryContext,
  parsed: Extract<ParsedCapability, { kind: "marketplace" }>,
  input: CapabilityExecuteInput,
): Promise<MarketplaceCapabilityExecuteResult> {
  return executeMarketplaceCapability({
    buildTools: (required) => buildCapabilityToolTree(workflowUsageContext(ctx), required),
    organizationId: ctx.organizationId,
    member: ctx.member,
    pluginId: parsed.pluginId,
    configObjectId: parsed.configObjectId,
    body: input.body,
    validateScriptOutput: true,
    redirectUriBase: ctx.redirectUriBase,
    auditWorkflowExecution: workflowExecutionAudit(ctx),
    readOnly: ctx.agentExecution,
    usageSource: ctx.usageSource,
    describeUnavailable: (missing) => liveArtifactConnectionFailure(ctx, missing),
  })
}

function parsedForKind<K extends CapabilitySourceKind>(parsed: ParsedCapability, kind: K): parsed is Extract<ParsedCapability, { kind: K }> {
  return parsed.kind === kind
}

function askFirstAvailability(ctx: CapabilityRegistryContext): CapabilityRegistryContext {
  return ctx.agentExecution && ctx.limitedAgentRun ? { ...ctx, limitedAgentRun: false } : ctx
}

export function openWorkOperations(ctx: CapabilityRegistryContext): readonly McpToolOperation[] {
  const availability = askFirstAvailability(ctx)
  return ctx.catalog.filter((operation) => !isCredentialBoundNativeOperation(operation) && catalogOperationAvailableToCapabilities(availability, operation))
}

async function openWorkOperationFilter(ctx: CapabilityRegistryContext): Promise<(operation: McpToolOperation) => boolean> {
  const visible = await ctx.agentToolFilter(OPENWORK_CONNECTION_ID)
  return (operation) => (ctx.agentExecution && decidedBySecretGrant(operation)) || Boolean(visible?.(operation.name))
}

const catalogSource: CapabilitySource = {
  kind: "catalog",
  parseName: (name) => name.includes(":") || isSlackSendAsBotCapabilityName(name) || isSlackUploadFilesCapabilityName(name) ? null : { kind: "catalog", name },
  search: async (ctx, query, limit) => {
    if (!ctx.sourceFilter.api) return []
    const visible = await openWorkOperationFilter(ctx)
    return searchCapabilities(
      openWorkOperations(ctx).filter((operation) => visible(operation) && (!ctx.agentExecution || !personalAgentOperationAlwaysRefused(operation))),
      query,
      limit,
    ).map((match) => ({ ...match, scriptPath: codemodeScriptPath("den", match.name) }))
  },
  enumerate: async (ctx) => {
    const visible = await openWorkOperationFilter(ctx)
    const catalog = ctx.catalog.filter((operation) =>
      catalogOperationAvailableToCapabilities(ctx, operation)
      && visible(operation)
      && (!ctx.agentExecution || !personalAgentOperationAlwaysRefused(operation)))
    return catalog.length ? leavesFromBuilt(buildDenCatalogToolTree({ ...ctx, catalog })) : []
  },
  execute: async (ctx, parsed, input) => {
    if (!parsedForKind(parsed, "catalog")) return unknownCapabilityResult(input.name)
    const operation = openWorkOperations(ctx).find((candidate) => candidate.name === parsed.name)
    if (!operation) return unknownCapabilityResult(input.name)
    const path = normalizeToolRecord(input.path)
    const body = normalizeToolBody(input.body)
    const result = await invokeMcpOperation({
      app: ctx.app,
      env: ctx.env,
      operation,
      principal: ctx.principal,
      toolInput: {
        path,
        query: normalizeToolRecord(input.query),
        body,
      },
      includePayload: true,
    })
    const reply = { isError: result.isError, content: result.content }
    const status = result.isError && isRecord(result.payload) ? result.payload.connectionStatus : undefined
    const card = isRecord(status) ? connectionActionPayloadSchema.safeParse({ ...status, schemaVersion: connectionActionAppSchemaVersion }) : null
    return card?.success
      ? { ...reply, structuredContent: card.data, _meta: connectionActionAppMeta(card.data.connectionId) }
      : reply
  },
}

const nativeSource: CapabilitySource = {
  kind: "native",
  parseName: (name) => {
    const parsed = parseNativeCapabilityName(name)
    return parsed ? { kind: "native", name, ...parsed } : null
  },
  search: async (ctx, query, limit) => {
    if (!ctx.sourceFilter.api) return []
    return searchNativeCapabilities({
      organizationId: ctx.organizationId,
      member: ctx.member,
      query,
      catalog: ctx.catalog,
      limit,
      namespaceContext: await ctx.resolveNamespaceContext(),
      scopes: ctx.principal.scopes,
      ...(ctx.agentExecution ? { agentToolFilter: ctx.agentToolFilter } : {}),
    })
  },
  enumerate: async (ctx) => {
    const leaves = leavesFromBuilt(await buildNativeProviderToolTree({ ...ctx, namespaceContext: await ctx.resolveNamespaceContext() }))
    if (!ctx.agentExecution) return leaves
    const visible = await Promise.all(leaves.map(async (leaf) => {
      const parsed = parseNativeCapabilityName(leaf.capabilityName)
      const filter = parsed && await ctx.agentToolFilter(parsed.connectionId)
      return Boolean(parsed && filter && filter(parsed.toolName))
    }))
    return leaves.filter((_, index) => visible[index])
  },
  execute: async (ctx, parsed, input) => {
    if (!parsedForKind(parsed, "native")) return unknownCapabilityResult(input.name)
    const result = await executeNativeCapability({
      app: ctx.app,
      env: ctx.env,
      name: parsed.name,
      organizationId: ctx.organizationId,
      member: ctx.member,
      catalog: ctx.catalog,
      principal: ctx.principal,
      path: input.path,
      query: input.query,
      body: input.body,
      usageSource: ctx.usageSource,
    })
    return result ?? unknownCapabilityResult(input.name)
  },
}

const externalMcpSource: CapabilitySource = {
  kind: "externalMcp",
  parseName: (name) => {
    const parsed = parseExternalCapabilityName(name)
    return parsed ? { kind: "externalMcp", name, ...parsed } : null
  },
  search: async (ctx, query, limit) => {
    if (!ctx.sourceFilter.mcp) return []
    return searchExternalCapabilities({
      organizationId: ctx.organizationId,
      member: ctx.member,
      query,
      redirectUriBase: ctx.redirectUriBase,
      limit,
      namespaceContext: await ctx.resolveNamespaceContext(),
      reportCoverage: (coverage) => ctx.reportExternalCoverage(externalMcpSearchCoverageHint(coverage)),
      scopes: ctx.principal.scopes,
    })
  },
  enumerate: async (ctx, required) => {
    return leavesFromBuilt(await buildExternalMcpToolTree({
      organizationId: ctx.organizationId,
      member: ctx.member,
      scopes: ctx.principal.scopes,
      browserApprovalUserId: ctx.usageSource === "agent" ? ctx.browserApprovalUserId : undefined,
      redirectUriBase: ctx.redirectUriBase,
      namespaceContext: await ctx.resolveNamespaceContext(),
      required,
      usageSource: ctx.usageSource,
    }))
  },
  execute: async (ctx, parsed, input) => {
    if (!parsedForKind(parsed, "externalMcp")) return unknownCapabilityResult(input.name)
    if (parsed.toolName === "*") {
      const probe = await probeExternalConnectionStatus({
        organizationId: ctx.organizationId,
        member: ctx.member,
        connectionId: parsed.connectionId,
        live: { redirectUriBase: ctx.redirectUriBase },
      })
      if (!probe.ok) {
        return capabilityErrorResult({ error: probe.error, message: probe.message })
      }
      const payload = probe.connected
        ? connectedConnectionActionPayload({ connectionId: probe.connection.id, connectionName: probe.connection.name })
        : connectionActionPayloadFromStatus(probe.status)
      return {
        content: textContent(connectionActionTextFallback(payload)),
        structuredContent: { ...payload },
        _meta: connectionActionAppMeta(payload.connectionId),
      }
    }
    const runTokenId = parsed.toolName === "slack_send_message" ? headlessRunTokenId(ctx.principal.payload) : null
    const result = await executeExternalCapability({
      threadRun: runTokenId ? { runTokenId, userId: ctx.principal.userId, organizationId: ctx.organizationId } : undefined,
      organizationId: ctx.organizationId,
      member: ctx.member,
      scopes: ctx.principal.scopes,
      browserApprovalUserId: ctx.usageSource === "agent" ? ctx.browserApprovalUserId : undefined,
      connectionId: parsed.connectionId,
      toolName: parsed.toolName,
      args: normalizeToolBody(input.body),
      schemaDigest: input.schemaDigest,
      ...(input.requireSchemaMatch ? { requireSchemaMatch: true } : {}),
      ...(input.requireReadOnly ? { requireReadOnly: true } : {}),
      ...(input.refuseDestructive ? { refuseDestructive: true } : {}),
      redirectUriBase: ctx.redirectUriBase,
      usageSource: ctx.usageSource,
    })
    return result.ok
      ? externalCapabilitySuccessToolResult(result, input.nativeMcpAppResults)
      : externalCapabilityErrorToolResult(result)
  },
}

const marketplaceSource: CapabilitySource = {
  kind: "marketplace",
  parseName: (name) => {
    const parsed = parseMarketplaceCapabilityName(name)
    return parsed ? { kind: "marketplace", name, ...parsed } : null
  },
  search: async (ctx, query, limit) => {
    if (!ctx.sourceFilter.marketplace) return []
    const matches = await searchMarketplaceCapabilities({
      organizationId: ctx.organizationId,
      member: ctx.member,
      objectTypes: ctx.marketplaceObjectTypes,
      query,
      limit,
    })
    return matches.map((match) => match.kind !== "workflow"
      ? { ...match, scriptPath: codemodeScriptPath("marketplace", match.name) }
      : match)
  },
  enumerate: async (ctx) => {
    const references = await listAccessibleMarketplaceCapabilityReferences({
      organizationId: ctx.organizationId,
      member: ctx.member,
    })
    const uniqueReferences = new Map(references
      .filter((reference) => reference.objectType !== "workflow")
      .map((reference) => [`${reference.pluginId}:${reference.configObjectId}`, reference]))
    return [...uniqueReferences.values()].map((reference) => {
      const capabilityName = `plugin:${reference.pluginId}:${reference.configObjectId}`
      const parsed: Extract<ParsedCapability, { kind: "marketplace" }> = {
        kind: "marketplace",
        name: capabilityName,
        pluginId: reference.pluginId,
        configObjectId: reference.configObjectId,
      }
      return contentLeaf({
        namespace: "marketplace",
        toolName: capabilityName,
        capabilityName,
        description: `Retrieve marketplace capability ${capabilityName}`,
        readOnly: true,
        authority: "den",
        run: async (args) => {
          const result = await executeMarketplaceSource(ctx, parsed, { name: capabilityName, body: args })
          if (!result.ok) throw toolError(result.message)
          const content = result.result.content ?? result.result.source ?? result.result.definition
          return typeof content === "string" ? content : JSON.stringify(result.result)
        },
      })
    })
  },
  execute: async (ctx, parsed, input) => {
    if (!parsedForKind(parsed, "marketplace")) return unknownCapabilityResult(input.name)
    const result = await executeMarketplaceSource(ctx, parsed, input)
    if (!result.ok) {
      return result.error === "unknown_capability"
        ? unknownCapabilityResult(input.name)
        : marketplaceCapabilityErrorToolResult(result)
    }
    return {
      content: textContent(JSON.stringify(result.result, null, 2)),
      structuredContent: result.result,
    }
  },
}

const builtinSkillSource: CapabilitySource = {
  kind: "builtinSkill",
  parseName: (name) => name.startsWith("skill:") && name.length > "skill:".length
    ? { kind: "builtinSkill", name }
    : null,
  search: async (ctx, query, limit) => {
    if (!ctx.sourceFilter.skills) return []
    return searchBuiltinSkillCapabilities(query, limit).map((match) => ({ ...match, scriptPath: codemodeScriptPath("skills", match.name) }))
  },
  enumerate: (ctx) => Promise.resolve(listBuiltinSkillDescriptors().map((skill) => contentLeaf({
    namespace: "skills",
    toolName: skill.capability,
    capabilityName: skill.capability,
    description: skill.description,
    readOnly: true,
    authority: "den",
    run: async () => (await executeBuiltinSkillCapability(skill.capability, ctx.organizationId, { storage: artifactStorageSupported }))?.content ?? "",
  }))),
  execute: async (ctx, parsed, input) => {
    if (!parsedForKind(parsed, "builtinSkill")) return unknownCapabilityResult(input.name)
    const result = await executeBuiltinSkillCapability(parsed.name, ctx.organizationId, { storage: artifactStorageSupported })
    return result
      ? { content: textContent(JSON.stringify(result, null, 2)) }
      : unknownCapabilityResult(input.name)
  },
}

const remoteSessionSource: CapabilitySource = {
  kind: "remoteSession",
  parseName: (name) => {
    const action = parseRemoteSessionCapabilityName(name)
    return action ? { kind: "remoteSession", name, action } : null
  },
  search: async (ctx, query, limit) => {
    if (!ctx.sourceFilter.api || !ctx.member) return []
    if (ctx.agentExecution) {
      if (!ctx.conversationMentionsEnabled) return []
      const visible = await ctx.agentToolFilter(OPENWORK_CONNECTION_ID)
      if (!visible) return []
      const execution = personalAgentExecution(ctx.principal.scopes)
      const attachAllowed = ctx.remoteSessionAttachAllowed && execution?.kind === "chat"
      return searchRemoteSessionCapabilities(query, limit, { answer: false, attach: attachAllowed })
        .filter((match) => {
          const action = parseRemoteSessionCapabilityName(match.name)
          return action !== null
            && personalAgentRemoteSessionToolForExecution({ action, execution, conversationMentionsEnabled: ctx.conversationMentionsEnabled === true }) !== null
            && visible(match.name)
        })
    }
    return searchRemoteSessionCapabilities(query, limit, { answer: ctx.remoteSessionAnswersAllowed, attach: ctx.remoteSessionAttachAllowed })
  },
  enumerate: () => Promise.resolve([]),
  execute: async (ctx, parsed, input) => {
    if (!parsedForKind(parsed, "remoteSession")) return unknownCapabilityResult(input.name)
    if (parsed.action === "answer" && !ctx.remoteSessionAnswersAllowed) return unknownCapabilityResult(input.name)
    if (parsed.action === "attach" && !ctx.remoteSessionAttachAllowed) return unknownCapabilityResult(input.name)
    if (!ctx.member) {
      return capabilityErrorResult({
        error: "membership_required",
        message: "Remote sessions require an active organization membership.",
      })
    }
    if (ctx.agentExecution) {
      const execution = personalAgentExecution(ctx.principal.scopes)
      const tool = personalAgentRemoteSessionToolForExecution({
        action: parsed.action,
        execution,
        conversationMentionsEnabled: ctx.conversationMentionsEnabled === true,
      })
      if (!tool) {
        return capabilityErrorResult({ error: "policy_blocked", message: LIMITED_AGENT_RUN_MESSAGE })
      }
      const refusal = await toolPermissionRefusal({
        scopes: ctx.principal.scopes,
        connection: { id: OPENWORK_CONNECTION_ID, name: OPENWORK_CONNECTION_NAME, organizationId: ctx.organizationId },
        tool,
        actingMemberId: ctx.member.orgMembershipId,
        teamIds: ctx.member.teamIds,
      })
      if (refusal) return capabilityErrorResult(refusal)
    } else if (ctx.limitedAgentRun) {
      return capabilityErrorResult({ error: "policy_blocked", message: LIMITED_AGENT_RUN_MESSAGE })
    }
    const run = async () => {
      const hostedThread = (parsed.action === "create" || parsed.action === "attach" || parsed.action === "send" || parsed.action === "answer")
        ? await eventThreadForPrincipal(ctx.principal).catch(() => null)
        : null
      return followRemoteSession({
        principal: ctx.principal,
        organizationId: ctx.organizationId,
        action: parsed.action,
        result: await executeRemoteSessionCapability({
          action: parsed.action,
          organizationId: ctx.organizationId,
          userId: ctx.principal.userId,
          hasWriteScope: ctx.principal.scopes.has(DEN_MCP_WRITE_SCOPE),
          body: input.body,
          headlessRunTokenId: headlessRunTokenId(ctx.principal.payload),
          ...(hostedThread ? { originSessionId: hostedThread.sessionId } : {}),
        }),
      })
    }
    const auditAction = remoteSessionAuditActions[parsed.action]
    if (!auditAction || !ctx.audit) return run()
    try {
      return await runMcpServiceAction(auditAction, ctx.audit, remoteSessionResourceId(input.body), run, { result: toolResultStatus })
    } catch (error) {
      if (error instanceof AuditUnavailableError) return auditUnavailableToolResult()
      throw error
    }
  },
}

const slackSendAsBotSource: CapabilitySource = {
  kind: "slackSendAsBot",
  parseName: (name) => isSlackSendAsBotCapabilityName(name) ? { kind: "slackSendAsBot", name } : null,
  search: async (ctx, query) => {
    if (!(ctx.sourceFilter.api || ctx.sourceFilter.mcp) || !slackSendAsBotAvailable(ctx)) return []
    if (ctx.agentExecution) {
      const visible = await ctx.agentToolFilter(OPENWORK_CONNECTION_ID)
      if (!visible?.(SLACK_DM_AGENT_TOOL.name)) return []
    }
    return searchSlackSendAsBotCapability(query, { rich: ctx.slackRichMessagesEnabled === true })
  },
  enumerate: () => Promise.resolve([]),
  execute: async (ctx, parsed, input) => {
    if (!parsedForKind(parsed, "slackSendAsBot")) return unknownCapabilityResult(input.name)
    let agentName: string | undefined
    let approvedChannel: { teamId: string; channelId: string } | undefined
    if (ctx.agentExecution) {
      if (!slackSendAsBotAvailable(ctx) || !ctx.member) return unknownCapabilityResult(input.name)
      const permission = {
        scopes: ctx.principal.scopes,
        connection: { id: OPENWORK_CONNECTION_ID, name: OPENWORK_CONNECTION_NAME, organizationId: ctx.organizationId },
        actingMemberId: ctx.member.orgMembershipId,
        teamIds: ctx.member.teamIds,
      }
      let channelTool
      if (slackSendAsBotTarget(input.body) !== "me") {
        const body = normalizeToolRecord(input.body)
        const channelId = body?.target === "channel" && typeof body.channelId === "string" ? body.channelId.trim() : ""
        const execution = personalAgentExecution(ctx.principal.scopes)
        const actor = execution && await personalAgentExecutionContext(execution, ctx.organizationId, ctx.member.orgMembershipId, ctx.principal.userId)
        if (!actor || actor.paused || !channelId) return capabilityErrorResult({ error: "policy_blocked", message: AGENT_SLACK_DM_ONLY_MESSAGE })
        const policy = await readSubjectToolPolicy({ organizationId: ctx.organizationId, kind: "agent", id: actor.agentId })
        const rules = policy.tools[OPENWORK_CONNECTION_ID] ?? {}
        const approvals = agentSlackPostingTools(actor.agentId, rules).filter(({ name }) => name.endsWith(`:${channelId}`) && rules[name] !== "block")
        const teamId = approvals.length === 1 ? approvals[0].name.split(":")[2] : ""
        channelTool = approvedSlackChannel(actor.agentId, teamId, channelId, rules)
        if (!channelTool) return capabilityErrorResult({ error: "policy_blocked", message: AGENT_SLACK_DM_ONLY_MESSAGE })
        agentName = actor.agentName
        approvedChannel = { teamId, channelId }
      }
      const refusal = await toolPermissionRefusal({
        ...permission,
        tool: channelTool ? { ...channelTool, annotations: { readOnlyHint: false } } : SLACK_DM_AGENT_TOOL,
        ...(channelTool ? { parentToolName: SLACK_DM_AGENT_TOOL.name } : {}),
      })
      if (refusal) return capabilityErrorResult(refusal)
    }
    const run = async () => executeSlackSendAsBot({
      approvedChannel,
      attribution: ctx.member && slackSendAsBotTarget(input.body) === "channel"
        ? await slackPostAttribution({ organizationId: ctx.organizationId, memberId: ctx.member.orgMembershipId, scopes: ctx.principal.scopes, agentName })
        : undefined,
      organizationId: ctx.organizationId,
      userId: ctx.principal.userId,
      memberId: ctx.member?.orgMembershipId ?? null,
      hasWriteScope: ctx.principal.scopes.has(DEN_MCP_WRITE_SCOPE),
      richEnabled: ctx.slackRichMessagesEnabled === true,
      body: input.body,
    })
    if (!ctx.audit) return run()
    try {
      return await runMcpServiceAction("slack_assistant.bot_message.send", ctx.audit, null, run, { result: toolResultStatus })
    } catch (error) {
      if (error instanceof AuditUnavailableError) return auditUnavailableToolResult()
      throw error
    }
  },
}

function slackUploadRun(ctx: CapabilityRegistryContext) {
  const runTokenId = headlessRunTokenId(ctx.principal.payload)
  if (!runTokenId || !ctx.member || !ctx.slackFileUploadsEnabled || ctx.agentExecution || ctx.limitedAgentRun
    || !ctx.principal.scopes.has(DEN_MCP_WRITE_SCOPE)) return null
  return { runTokenId, organizationId: ctx.organizationId, userId: ctx.principal.userId, orgMembershipId: ctx.member.orgMembershipId }
}

const slackUploadFilesSource: CapabilitySource = {
  kind: "slackUploadFiles",
  parseName: (name) => isSlackUploadFilesCapabilityName(name) ? { kind: "slackUploadFiles", name } : null,
  search: async (ctx, query) => {
    if (!(ctx.sourceFilter.api || ctx.sourceFilter.mcp) || ctx.limitedAgentRun || ctx.agentExecution
      || !ctx.member || !ctx.principal.scopes.has(DEN_MCP_WRITE_SCOPE)) return []
    const matches = searchSlackUploadFilesCapability(query, { enabled: ctx.slackFileUploadsEnabled === true })
    const run = slackUploadRun(ctx)
    if (matches.length && run && await (await import("../slack-uploads/thread-run.js")).slackFileThread(run)) {
      return matches.map((match) => ({
        ...match,
        summary: "Attach a generated file from this Slack conversation to the same thread as the requesting member.",
        argumentsSchema: { type: "object", properties: { fileId: { type: "string", minLength: 1, maxLength: 200 } }, required: ["fileId"], additionalProperties: false },
        hint: "Execute with fileId from list_saved_files. Ask for the exact confirmation before delivery. Only a confirmed Slack file receipt means it was attached.",
      }))
    }
    return matches.length > 0 && await ctx.hasSlackUploadConnection() ? matches : []
  },
  enumerate: () => Promise.resolve([]),
  execute: async (ctx, parsed, input) => {
    if (!parsedForKind(parsed, "slackUploadFiles")) return unknownCapabilityResult(input.name)
    const run = slackUploadRun(ctx)
    if (run && !input.requireReadOnly && normalizeToolRecord(input.body)?.fileId !== undefined) {
      const { uploadThreadFile } = await import("../slack-uploads/thread-run.js")
      const result = await uploadThreadFile(run, normalizeToolBody(input.body))
      return { content: textContent(JSON.stringify(result)), structuredContent: result, isError: !result.uploaded }
    }
    return { content: textContent(JSON.stringify(slackUploadFilesPreflight)), structuredContent: slackUploadFilesPreflight }
  },
}

const adminSource: CapabilitySource = {
  kind: "admin",
  parseName: (name) => {
    const toolName = parseAdminCapabilityName(name)
    return toolName ? { kind: "admin", name, toolName } : null
  },
  search: async (ctx, query, limit) => {
    if (!ctx.sourceFilter.admin) return []
    return searchAvailableAdminCapabilities(await ctx.resolvePlatformAdmin(), query, limit)
  },
  enumerate: async (ctx) => {
    const matches = await listAvailableAdminCapabilities(await ctx.resolvePlatformAdmin())
    return matches.flatMap((match) => {
      const toolName = parseAdminCapabilityName(match.name)
      if (!toolName) return []
      const parsed: Extract<ParsedCapability, { kind: "admin" }> = { kind: "admin", name: match.name, toolName }
      return [contentLeaf({
        namespace: "admin",
        toolName,
        capabilityName: match.name,
        description: match.summary,
        readOnly: false,
        authority: "den",
        input: isCodemodeJsonSchema(match.argumentsSchema) ? match.argumentsSchema : undefined,
        run: async (args) => {
          const result = await adminSource.execute(ctx, parsed, { name: match.name, body: args })
          if (result.isError) throw toolError(toolResultError(result))
          return toolResultValue(result)
        },
      })]
    })
  },
  execute: async (ctx, parsed, input) => {
    if (!parsedForKind(parsed, "admin") || !(await ctx.resolvePlatformAdmin())) {
      return unknownCapabilityResult(input.name)
    }
    const admin = { userId: ctx.principal.userId, credentialId: mcpPrincipalCredentialId(ctx.principal), scopes: ctx.principal.scopes }
    return (await executeAdminCapability(parsed.name, input.body, admin)) ?? unknownCapabilityResult(input.name)
  },
}

export const CAPABILITY_SOURCES: Record<CapabilitySourceKind, CapabilitySource> = {
  catalog: catalogSource,
  native: nativeSource,
  externalMcp: externalMcpSource,
  marketplace: marketplaceSource,
  builtinSkill: builtinSkillSource,
  remoteSession: remoteSessionSource,
  computers: computerSource,
  slackSendAsBot: slackSendAsBotSource,
  slackUploadFiles: slackUploadFilesSource,
  cloudCoding: cloudCodingSource,
  harnessFeedback: harnessFeedbackSource,
  admin: adminSource,
}

function offeredKinds(ctx: Pick<CapabilityRegistryContext, "sourceKinds">, kinds: readonly CapabilitySourceKind[]): readonly CapabilitySourceKind[] {
  const offered = ctx.sourceKinds
  return offered ? kinds.filter((kind) => offered.includes(kind)) : kinds
}

export function createCapabilityRegistry(sources: Record<CapabilitySourceKind, CapabilitySource>) {
  return {
    search: async (
      ctx: CapabilityRegistryContext,
      input: {
        query: string
        limit: number
        type?: SearchCapabilityType
      },
    ): Promise<{ matches: CapabilityMatch[]; externalCoverageHint?: string }> => {
      let externalCoverageHint: string | undefined
      const sourceFilter = searchCapabilitySourceFilter(input.type)
      const searchContext: CapabilitySearchContext = {
        ...ctx,
        sourceFilter,
        ...(input.type === "skills" ? { marketplaceObjectTypes: ["skill"] } : {}),
        reportExternalCoverage: (hint) => {
          externalCoverageHint = hint
        },
      }
      const matches = (await Promise.all(offeredKinds(ctx, CAPABILITY_SOURCE_KINDS).map((kind) => (
        sources[kind].search(searchContext, input.query, input.limit)
      )))).flat()
        .sort(compareCapabilityMatches)
        .slice(0, input.limit)
      const toolNames = matches.map(({ name }) => parseExternalCapabilityName(name)?.toolName ?? name)
      return {
        matches: matches.map((match, index) => {
          const hint = slackDeliveryHint(toolNames[index], toolNames)
          return hint ? { ...match, hint: [match.hint, hint].filter(Boolean).join(" ") } : match
        }),
        ...(externalCoverageHint ? { externalCoverageHint } : {}),
      }
    },
    execute: async (
      ctx: CapabilityRegistryContext,
      input: CapabilityExecuteInput,
    ): Promise<ExecuteCapabilityToolResult> => {
      for (const kind of offeredKinds(ctx, CAPABILITY_SOURCE_KINDS)) {
        const source = sources[kind]
        const parsed = source.parseName(input.name)
        if (!parsed) continue
        if (parsed.kind === "computers" && (!ctx.member || !await organizationFeatureEnabled(ctx.organizationId, "computers", { userId: ctx.principal.userId }))) {
          return unknownCapabilityResult(input.name)
        }
        const refusal = await personalAgentRunDispatchRefusal(ctx.principal.scopes, ctx.organizationId)
        if (refusal) return capabilityErrorResult(refusal)
        if (ctx.agentExecution && capabilityHasNoApprovalPath(parsed, ctx)) {
          return capabilityErrorResult(personalAgentPolicyRefusal(PERSONAL_AGENT_UNAPPROVABLE_WRITE))
        }
        const call = capabilityCallInput(
          input.arguments === undefined ? input : { ...input, arguments: normalizeToolBody(input.arguments) },
          HTTP_ARGUMENT_KINDS.has(kind),
        )
        return call.ok ? source.execute(ctx, parsed, call.input) : capabilityErrorResult(call.error)
      }
      return unknownCapabilityResult(input.name)
    },
    buildToolTree: async (ctx: CapabilityRegistryContext, required?: readonly RequiredCapability[]): Promise<BuiltCodemodeTools> => {
      const enumerated = await Promise.all(offeredKinds(ctx, SCRIPT_SOURCE_KINDS).map(async (kind) => {
        const result = await sources[kind].enumerate(ctx, required)
        return "excluded" in result ? [] : result
      }))
      const leaves = enumerated.flat().filter((leaf) => !ctx.agentExecution || !leaf.capabilityName.startsWith("admin:"))
      const namespaceTools = new Map<string, Map<string, Tool.Definition>>()
      for (const leaf of leaves) {
        const tools = namespaceTools.get(leaf.namespace) ?? new Map<string, Tool.Definition>()
        tools.set(leaf.toolName, leaf.definition)
        namespaceTools.set(leaf.namespace, tools)
      }
      return {
        tools: Object.fromEntries([...namespaceTools].map(([namespace, tools]) => [namespace, Object.fromEntries(tools)])),
        manifest: leaves.map(({ capabilityName, scriptPath, readOnly, authority }) => ({
          capabilityName,
          scriptPath,
          ...(readOnly === undefined ? {} : { readOnly }),
          ...(authority === undefined ? {} : { authority }),
        })),
      }
    },
  }
}

function capabilityHasNoApprovalPath(parsed: ParsedCapability, ctx: Pick<CapabilityRegistryContext, "agentCloudCodingEnabled" | "agentSlackDmEnabled">): boolean {
  if (parsed.kind === "admin") return true
  if (parsed.kind === "slackSendAsBot") return ctx.agentSlackDmEnabled !== true
  if (parsed.kind === "computers") return parsed.name !== "computers:list"
  if (parsed.kind === "cloudCoding") return ctx.agentCloudCodingEnabled === true ? false : parsed.action === "start"
  return parsed.kind === "remoteSession" && !["read", "list", "targets", "status", "attach"].includes(parsed.action)
}

const HTTP_ARGUMENT_KINDS: ReadonlySet<CapabilitySourceKind> = new Set(["catalog", "native"])

export const CAPABILITY_REGISTRY = createCapabilityRegistry(CAPABILITY_SOURCES)
export const searchCapabilityRegistry = CAPABILITY_REGISTRY.search
export const executeCapability = CAPABILITY_REGISTRY.execute
export const buildCapabilityToolTree = CAPABILITY_REGISTRY.buildToolTree

export async function liveArtifactConnectionFailure(
  context: CapabilityRegistryContext,
  missing: readonly { capabilityName: string }[],
) {
  const status = await nativeConnectionFailure(context, missing) ?? await externalConnectionFailure(context, missing)
  return status ? {
    connectionStatus: status,
    connectionCard: connectionActionPayloadFromStatus(status),
  } : null
}

async function nativeConnectionFailure(
  context: CapabilityRegistryContext,
  missing: readonly { capabilityName: string }[],
) {
  const ids = new Set(missing.flatMap((entry) => {
    const parsed = parseNativeCapabilityName(entry.capabilityName)
    return parsed ? [parsed.connectionId] : []
  }))
  if (!ids.size) return null
  const namespace = await context.resolveNamespaceContext()
  const connection = namespace.nativeProviderEntries.find((entry) => ids.has(entry.id) && !entry.connectedForMe)
  return connection ? connectionStatusMatch(connection, 1).connectionStatus ?? null : null
}

async function externalConnectionFailure(
  context: CapabilityRegistryContext,
  missing: readonly { capabilityName: string }[],
) {
  for (const entry of missing) {
    const parsed = parseExternalCapabilityName(entry.capabilityName)
    if (!parsed) continue
    const status = await unavailableExternalCapabilityStatus({
      organizationId: context.organizationId,
      member: context.member,
      connectionId: parsed.connectionId,
      toolName: parsed.toolName,
      redirectUriBase: context.redirectUriBase,
    })
    if (status) return status
  }
  return null
}
