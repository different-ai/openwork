import { claimThreadDm, memberDmTarget } from "../slack-assistant/thread-draft.js"
import { personalAgentConnectorAccess } from "../personal-agents/connector-access.js"
import type { CapabilityUsageSource } from "@openwork-ee/den-db/schema"
import { observeConnectorCall } from "../capability-usage.js"
import { connectorResultFailure, connectorToolResultFailure, markConnectorFailure } from "../observability/connector-outcome.js"
import { and, eq, isNull } from "@openwork-ee/den-db/drizzle"
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js"
import { StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import {
  OPENWORK_CLOUD_MCP_CONNECTION_ACTION_KIND,
  OPENWORK_CLOUD_MCP_CONNECTION_ACTION_SOURCE,
  OPENWORK_CLOUD_MCP_CONNECTION_ACTION_VERSION,
} from "@openwork/types/den/mcp-connection-action"
import { normalizeDenTypeId, type DenTypeId } from "@openwork-ee/utils/typeid"
import {
  getExternalMcpConnection,
  listUsableExternalMcpConnections,
  memberCanUseExternalMcpConnection,
  type ExternalMcpConnectionRow,
} from "../capability-sources/external-mcp-connections.js"
import { callExternalMcpTool, callListedExternalMcpTool, listExternalMcpTools } from "../capability-sources/enterprise-mcp-client-adapter.js"
import {
  EXTERNAL_MCP_TOOL_LIFECYCLE_TIMEOUT_MS,
  createExternalMcpLifecycleDeadline,
  type ExternalMcpLifecycleDeadline,
} from "../capability-sources/external-mcp-lifecycle.js"
import {
  ExternalMcpDiagnosticError,
  externalMcpDiagnosticForLog,
  isToolScopeRefusal,
  safeExternalMcpEndpointForLog,
  type ExternalMcpDiagnostic,
} from "../capability-sources/external-mcp-diagnostics.js"
import { getConnectedAccount, getConnectedAccountForListing } from "../capability-sources/oauth-credentials.js"
import {
  evaluateToolPolicy,
  isToolDisabled,
} from "../capability-sources/external-mcp-tool-policy.js"
import { cache } from "../cache.js"
import { db } from "../db.js"
import { listTeamsForMember } from "../orgs.js"
import { memberApiKeyRejected, memberApiKeyUsable, usesMemberApiKey } from "../capability-sources/member-api-key.js"
import { openworkOrganizationConnectionsUrl, openworkYourConnectionsUrl } from "./connection-navigation.js"
import {
  externalMcpToolSchemaDigest,
  validateExternalMcpToolArguments,
  type ExternalMcpArgumentIssue,
} from "./external-mcp-tool-arguments.js"
import { compareCapabilityMatches, scoreText, tokenize } from "./search.js"
import {
  EXTERNAL_MCP_INPUT_MATCH_SCORE,
  EXTERNAL_MCP_SEARCH_CONNECTION_LIMIT,
  externalInputMatches,
  externalInputSearchTerms,
  scoreExternalTool,
  selectExternalMcpSearchConnections,
  type ExternalSearchQuery,
} from "./external-search-selection.js"
import { cachedOrganizationFeatureContext } from "../features.js"
import { markFeaturesUsed } from "../feature-usage.js"
import type { CapabilityMatch, CapabilityToolAnnotations } from "./search.js"
import { AGENT_SOURCE_BLOCKED_MESSAGE, agentMayUseExternalTool, agentReadAllowlist, type AgentReadAllowlist } from "./agent-read-sources.js"
import { AGENT_TOOL_WITHHELD_MESSAGE, connectionsWithheld, toolsWithheld, WORKBOT_CONNECTION_WITHHELD_MESSAGE } from "./workbot-turn-limits.js"
import { DEN_MCP_WRITE_SCOPE } from "./scopes.js"
import { automationRunId, personalAgentExecution } from "./workbot-turn-limits.js"
import { getInstallation, isSlackAssistantConnection, isSlackConnection } from "../slack-assistant/repository.js"
import { formatSlackMemberTables } from "../slack-assistant/rich-message.js"
import { toolPermissionRefusal, type ToolPermissionDispatchInput } from "../tool-permissions/dispatch.js"
import { evaluateToolPermission, loadApplicableToolPermissionRules } from "../tool-permissions/evaluate.js"
import { personalAgentCredentialMember } from "../personal-agents/shared-logins.js"
import {
  codemodeScriptPath,
  resolveCodemodeConnectionNamespaceContext,
  type CodemodeConnectionNamespaceContext,
} from "./codemode-namespaces.js"
import {
  getExternalToolsSearchCache,
  setExternalToolsSearchCache,
  type ExternalToolsSearchCacheKey,
} from "./external-tools-search-cache.js"
import { cachedExternalToolCatalog, forgetExternalToolCatalog, type ExternalToolCatalogKey } from "./external-tool-catalog-cache.js"
import { fingerprintReadinessIdentity } from "../capability-sources/external-mcp-readiness-identity.js"
import { externalMcpWriteIdentity } from "../capability-sources/external-mcp-write-identity.js"
import { withRequestReads } from "../request-reads.js"

const EXTERNAL_CAPABILITY_PREFIX = "mcp:"
export const EXTERNAL_MCP_SEARCH_CONCURRENCY = 8
export const EXTERNAL_MCP_SEARCH_MATCH_LIMIT = 20
const EXTERNAL_MCP_SEARCH_REQUEST_TIMEOUT_MS = 5_000
const EXTERNAL_MCP_SEARCH_LIFECYCLE_TIMEOUT_MS = 8_000

export function buildExternalCapabilityName(connectionId: string, toolName: string): string {
  return `${EXTERNAL_CAPABILITY_PREFIX}${connectionId}:${toolName}`
}

export function parseExternalCapabilityName(name: string): { connectionId: string; toolName: string } | null {
  if (!name.startsWith(EXTERNAL_CAPABILITY_PREFIX)) return null
  const rest = name.slice(EXTERNAL_CAPABILITY_PREFIX.length)
  const separatorIndex = rest.indexOf(":")
  if (separatorIndex <= 0) return null
  return {
    connectionId: rest.slice(0, separatorIndex),
    toolName: rest.slice(separatorIndex + 1),
  }
}

export type McpMemberIdentity = {
  userId?: string
  orgMembershipId: DenTypeId<"member">
  teamIds: DenTypeId<"team">[]
  includeOrgWide?: boolean
  withheldConnectionIds?: ReadonlySet<string>
  withheldTools?: ReadonlyMap<string, ReadonlySet<string>>
  personalAgentScopes?: ReadonlySet<string>
}

export async function resolveMcpMemberIdentity(input: {
  userId: string
  organizationId: string
}): Promise<McpMemberIdentity | null> {
  return (await resolveMcpMember(input))?.identity ?? null
}

export function mcpMemberForToken<T extends McpMemberIdentity>(member: T, scopes: ReadonlySet<string>): T {
  const withheldConnectionIds = connectionsWithheld(scopes)
  const withheldTools = toolsWithheld(scopes)
  const personalAgentScopes = personalAgentExecution(scopes) === undefined ? undefined : scopes
  if (!withheldConnectionIds && !withheldTools && !personalAgentScopes) return member
  return {
    ...member,
    ...(withheldConnectionIds ? { withheldConnectionIds } : {}),
    ...(withheldTools ? { withheldTools } : {}),
    ...(personalAgentScopes ? { personalAgentScopes } : {}),
  }
}

export function externalMcpToolWithheld(
  member: Pick<McpMemberIdentity, "withheldTools"> | null | undefined,
  connectionId: string,
  toolName: string,
): boolean {
  return member?.withheldTools?.get(connectionId)?.has(toolName) === true
}

export function externalMcpConnectionHold(
  connection: Pick<ExternalMcpConnectionRow, "id" | "name" | "oauthIssuerReviewRequiredAt">,
  member: Pick<McpMemberIdentity, "withheldConnectionIds">,
): { reason: "withheld_from_workbot" | "issuer_review"; message: string } | null {
  if (member.withheldConnectionIds?.has(connection.id)) {
    return { reason: "withheld_from_workbot", message: `"${connection.name}" ${WORKBOT_CONNECTION_WITHHELD_MESSAGE}` }
  }
  if (connection.oauthIssuerReviewRequiredAt) {
    return { reason: "issuer_review", message: `"${connection.name}" is blocked until an organization admin reviews its changed OAuth issuer.` }
  }
  return null
}

export async function resolveMcpMember(input: {
  userId: string
  organizationId: string
}): Promise<{ identity: McpMemberIdentity; teams: Awaited<ReturnType<typeof listTeamsForMember>> } | null> {
  const organizationId = normalizeDenTypeId("organization", input.organizationId)
  const member = await cache.org.membership({
    organizationId,
    userId: normalizeDenTypeId("user", input.userId),
  })
  if (!member) return null
  const teams = await listTeamsForMember({ organizationId, memberId: member.id })
  return { identity: { userId: input.userId, orgMembershipId: member.id, teamIds: teams.map((team) => team.id) }, teams }
}

function hasSharedCredential(connection: ExternalMcpConnectionRow): boolean {
  if (connection.oauthIssuerReviewRequiredAt) return false
  if (connection.authType === "oauth") return Boolean(connection.accessToken)
  if (connection.authType === "apikey") return Boolean(connection.apiKey)
  return true
}

function redirectUriFor(redirectUriBase: string, connectionId: string): string {
  return `${redirectUriBase}/v1/mcp-connections/${encodeURIComponent(connectionId)}/connect/callback`
}

type ExternalMcpTool = Awaited<ReturnType<typeof listExternalMcpTools>>[number]

export type ExternalCapabilityMatch = CapabilityMatch & {
  argumentsSchema?: unknown
  schemaDigest?: string
  invocation?: { argumentsField: "body" }
  kind?: "connection_status" | "mcp_app"
  status?: "needs_connection" | "error"
  hint?: string
  connectionStatus?: ExternalConnectionStatus
}

export type ExternalMcpAppLaunch = {
  connectionId: string
  toolName: string
  resourceUri: string
  arguments: Record<string, unknown>
}

export type ExternalConnectionStatus = {
  version: typeof OPENWORK_CLOUD_MCP_CONNECTION_ACTION_VERSION
  kind: typeof OPENWORK_CLOUD_MCP_CONNECTION_ACTION_KIND
  source: typeof OPENWORK_CLOUD_MCP_CONNECTION_ACTION_SOURCE
  layer: "mcp_connection" | "downstream_provider"
  connectionId: string
  connectionName: string
  authType: "oauth" | "apikey" | "none"
  credentialMode: "shared" | "per_member"
  state: "needs_connection" | "reauth_required" | "provider_error"
  errorCode: "not_connected" | "invalid_refresh_token" | "invalid_grant" | "unauthorized" | "provider_error"
  message: string
  actor: ExternalMcpDiagnostic["actionOwner"]
  action: {
    type: "connect" | "reconnect" | "update_credentials" | "inspect_connection" | "fix_provider" | "fix_network" | "contact_openwork"
    label: string
    surface: "openwork_your_connections" | "openwork_organization_connections" | "provider_admin_console" | "network_infrastructure" | "openwork_support"
    retry: "search_capabilities"
    url?: string
    askForKey?: ConnectionKeyRequest
  }
}

type ConnectionKeyRequest = {
  capability: typeof CONNECTION_KEY_REQUEST_CAPABILITY
  path: { connectionId: string }
  body: { scope: "shared" | "personal" }
}

export const CONNECTION_KEY_REQUEST_CAPABILITY = "postMcpConnectionsCredentialPrompt"
const ASK_FOR_KEY_HINT = "Ask the person for the key privately: execute connectionStatus.action.askForKey (its capability, path and body), then end your turn; OpenWork continues once the key is saved. Never request a key in chat or tool arguments."

function connectionKeyRequest(connection: ConnectionStatusIdentity): ConnectionKeyRequest {
  return {
    capability: CONNECTION_KEY_REQUEST_CAPABILITY,
    path: { connectionId: connection.id },
    body: { scope: usesMemberApiKey(connection) ? "personal" : "shared" },
  }
}

type ConnectionStatusIdentity = {
  id: string
  name: string
  authType: ExternalConnectionStatus["authType"]
  credentialMode: ExternalConnectionStatus["credentialMode"]
}

const ERROR_MESSAGE_LIMIT = 300
const LIVE_PROBE_HINT = "This is a live probe, not a cached result — repeating the same search without changing anything will return the same error."
const INVALID_REFRESH_TOKEN_PATTERN = /\binvalid[ _-]?refresh[ _-]?token\b/i
const INVALID_GRANT_PATTERN = /\binvalid[ _-]?grant\b/i
const UNAUTHORIZED_PATTERN = /\b(?:unauthori[sz]ed|invalid[ _-]?token|token (?:is )?expired|expired (?:access )?token)\b/i
const PROVIDER_ADMIN_ACTION_PATTERN = /\b(?:app (?:is )?not installed|admin(?:istrator)? (?:consent|approval)|approval required)\b/i

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function externalMcpAppResourceUri(tool: { _meta?: unknown }): string | null {
  const meta = isRecord(tool._meta) ? tool._meta : {}
  const ui = isRecord(meta.ui) ? meta.ui : {}
  const resourceUri = typeof ui.resourceUri === "string"
    ? ui.resourceUri
    : typeof meta["ui/resourceUri"] === "string"
      ? meta["ui/resourceUri"]
      : null
  return resourceUri?.startsWith("ui://") ? resourceUri : null
}

function cappedErrorMessage(message: string): string {
  return message.length > ERROR_MESSAGE_LIMIT ? `${message.slice(0, ERROR_MESSAGE_LIMIT)}...` : message
}

function parsedErrorMessage(value: unknown): string | null {
  if (!isRecord(value)) return null
  const nestedError = value.error
  if (isRecord(nestedError) && typeof nestedError.message === "string") {
    return typeof nestedError.code === "number"
      ? `${nestedError.message} (JSON-RPC ${nestedError.code})`
      : nestedError.message
  }
  if (typeof value.message === "string") return value.message
  if (typeof nestedError === "string") return nestedError
  return null
}

function errorCauseChain(error: unknown): unknown[] {
  const chain: unknown[] = []
  let current: unknown = error
  for (let depth = 0; depth < 6; depth += 1) {
    chain.push(current)
    if (!isRecord(current) || !("cause" in current) || current.cause === undefined) break
    current = current.cause
  }
  return chain
}

export function upstreamErrorMessage(error: unknown): string {
  const chain = errorCauseChain(error)
  const diagnosticError = chain.find((current) => current instanceof ExternalMcpDiagnosticError)
  if (diagnosticError instanceof ExternalMcpDiagnosticError) return diagnosticError.diagnostic.message
  for (const current of [...chain].reverse()) {
    const message = current instanceof Error ? current.message : String(current)
    const jsonStart = message.indexOf("{")
    if (jsonStart >= 0) {
      try {
        const parsed: unknown = JSON.parse(message.slice(jsonStart))
        const parsedMessage = parsedErrorMessage(parsed)
        if (parsedMessage) return parsedMessage
      } catch {
      }
    }
    if (message.trim()) return cappedErrorMessage(message)
  }
  return "Unknown MCP provider error."
}

export function externalMcpAuthErrorCode(
  error: unknown,
  message = upstreamErrorMessage(error),
): ExternalConnectionStatus["errorCode"] | null {
  const diagnosticError = errorCauseChain(error)
    .find((current) => current instanceof ExternalMcpDiagnosticError)
  if (diagnosticError instanceof ExternalMcpDiagnosticError) {
    if (diagnosticError.diagnostic.code === "MCP_OAUTH_INVALID_GRANT") return "invalid_grant"
    if (diagnosticError.diagnostic.code === "MCP_OAUTH_AUTHORIZATION_ID_REQUIRED") return "unauthorized"
    if (isToolScopeRefusal(diagnosticError.diagnostic)) return null
    if (
      diagnosticError.diagnostic.phase === "AUTH_TOKEN_ACQUISITION"
      || diagnosticError.diagnostic.phase === "AUTH_RESOURCE_VALIDATION"
      || diagnosticError.diagnostic.phase === "CONTINUITY_REFRESH"
    ) return "unauthorized"
  }
  if (INVALID_REFRESH_TOKEN_PATTERN.test(message)) return "invalid_refresh_token"
  if (INVALID_GRANT_PATTERN.test(message)) return "invalid_grant"
  if (
    errorCauseChain(error).some((current) => (
      current instanceof UnauthorizedError
      || (current instanceof StreamableHTTPError && (current.code === 401 || current.code === 403))
    ))
    || UNAUTHORIZED_PATTERN.test(message)
  ) return "unauthorized"
  return null
}

export function isExternalMcpAuthError(error: unknown): boolean {
  return externalMcpAuthErrorCode(error) !== null
}

export function externalConnectionErrorHint(
  connectionName: string,
  error: unknown,
  message = upstreamErrorMessage(error),
  credentialMode: ExternalMcpConnectionRow["credentialMode"] = "shared",
): string {
  if (error instanceof ExternalMcpDiagnosticError) {
    return `${error.diagnostic.message} Ask the named action owner to inspect this layer. ${error.diagnostic.operatorAction} Diagnostic reference: ${error.diagnostic.referenceId}. ${LIVE_PROBE_HINT}`
  }
  if (externalMcpAuthErrorCode(error, message)) {
    const destination = credentialMode === "per_member"
      ? "OpenWork Cloud -> Your Connections"
      : "the OpenWork Cloud dashboard -> Connections"
    return `The stored credential for "${connectionName}" is invalid or expired. Reconnect "${connectionName}" from ${destination}, then search again. OpenWork Cloud itself is still connected. ${LIVE_PROBE_HINT}`
  }
  if (PROVIDER_ADMIN_ACTION_PATTERN.test(message)) {
    return `The provider's server rejected the request for "${connectionName}": ${message}. A provider admin must fix it in the provider's own admin console, then search again. OpenWork Cloud itself is still connected. ${LIVE_PROBE_HINT}`
  }
  return `The downstream provider for "${connectionName}" returned an error: ${message}. Ask an org admin to inspect "${connectionName}" in the OpenWork Cloud dashboard -> Connections, then search again. OpenWork Cloud itself is still connected. ${LIVE_PROBE_HINT}`
}

function diagnosticConnectionAction(input: {
  connection: Pick<ExternalMcpConnectionRow, "authType">
  state: ExternalConnectionStatus["state"]
  diagnostic: ExternalMcpDiagnostic
}): Pick<ExternalConnectionStatus, "actor" | "action"> {
  const actor = input.diagnostic.actionOwner
  let type: ExternalConnectionStatus["action"]["type"]
  let surface: ExternalConnectionStatus["action"]["surface"]
  if (actor === "openwork") {
    type = "contact_openwork"
    surface = "openwork_support"
  } else if (actor === "network_admin") {
    type = "fix_network"
    surface = "network_infrastructure"
  } else if (actor === "provider_admin") {
    type = "fix_provider"
    surface = "provider_admin_console"
  } else if (actor === "member") {
    type = input.state === "needs_connection" ? "connect" : "reconnect"
    surface = "openwork_your_connections"
  } else {
    type = input.state === "reauth_required"
      ? input.connection.authType === "apikey" ? "update_credentials" : "reconnect"
      : "inspect_connection"
    surface = "openwork_organization_connections"
  }
  return {
    actor,
    action: {
      type,
      surface,
      label: input.diagnostic.operatorAction,
      retry: "search_capabilities",
    },
  }
}

function actionNavigationUrl(input: {
  connectionId: string
  surface: ExternalConnectionStatus["action"]["surface"]
}) {
  if (input.surface === "openwork_your_connections") return openworkYourConnectionsUrl(input.connectionId)
  if (input.surface === "openwork_organization_connections") return openworkOrganizationConnectionsUrl(input.connectionId)
  return undefined
}

function addConnectionActionUrl(input: {
  action: ExternalConnectionStatus["action"]
  connectionId: string
}): ExternalConnectionStatus["action"] {
  const url = actionNavigationUrl({ connectionId: input.connectionId, surface: input.action.surface })
  return url ? { ...input.action, url } : input.action
}

function relayableProviderConnectUrl(connectUrl: string | undefined, connectionUrl: string): string | undefined {
  if (!connectUrl) return undefined
  try {
    const candidate = new URL(connectUrl)
    const connection = new URL(connectionUrl)
    if (candidate.host !== connection.host) return undefined
    return candidate.protocol === "http:" || candidate.protocol === "https:" ? candidate.toString() : undefined
  } catch {
    return undefined
  }
}

function providerAuthorizationDiagnosticForConnection(input: {
  diagnostic: ExternalMcpDiagnostic
  connectionUrl: string
}): ExternalMcpDiagnostic {
  if (!input.diagnostic.connectUrl) return input.diagnostic
  const connectUrl = relayableProviderConnectUrl(input.diagnostic.connectUrl, input.connectionUrl)
  if (!connectUrl) {
    const diagnostic = { ...input.diagnostic }
    delete diagnostic.connectUrl
    return diagnostic
  }
  return connectUrl === input.diagnostic.connectUrl
    ? input.diagnostic
    : { ...input.diagnostic, connectUrl }
}

function providerAuthorizationConnectionStatus(input: {
  connection: Pick<ExternalMcpConnectionRow, "id" | "name" | "authType" | "credentialMode">
  diagnostic: ExternalMcpDiagnostic
  message: string
}): ExternalConnectionStatus {
  const status = buildExternalConnectionStatus({
    connection: input.connection,
    state: "needs_connection",
    errorCode: "not_connected",
    message: input.message,
    diagnostic: input.diagnostic,
    actionOwner: "member",
    layer: "downstream_provider",
  })
  return {
    ...status,
    actor: "member",
    action: {
      type: "connect",
      label: "Connect your provider account",
      surface: "openwork_your_connections",
      retry: "search_capabilities",
      ...(input.diagnostic.connectUrl ? { url: input.diagnostic.connectUrl } : {}),
    },
  }
}

export function memberCredentialGap(
  connection: ExternalMcpConnectionRow,
  account: Awaited<ReturnType<typeof getConnectedAccount>>,
): { message: string; status: ExternalConnectionStatus } | null {
  if (usesMemberApiKey(connection)) {
    if (memberApiKeyUsable(account)) return null
    const rejected = memberApiKeyRejected(account)
    const message = rejected
      ? `Your ${connection.name} key was rejected. Replace your own key in Connect or Your Connections. Never paste a key into chat or tool arguments.`
      : `Add your own ${connection.name} key in Connect or Your Connections. Never paste a key into chat or tool arguments.`
    return {
      message,
      status: buildExternalConnectionStatus({
        connection,
        state: rejected ? "reauth_required" : "needs_connection",
        errorCode: rejected ? "unauthorized" : "not_connected",
        message,
      }),
    }
  }
  if (account?.accessToken) return null
  const message = `You haven't connected your ${connection.name} account yet.`
  return { message, status: buildExternalConnectionStatus({ connection, state: "needs_connection", errorCode: "not_connected", message }) }
}

export function buildExternalConnectionStatus(input: {
  connection: ConnectionStatusIdentity
  state: ExternalConnectionStatus["state"]
  errorCode: ExternalConnectionStatus["errorCode"]
  message: string
  diagnostic?: ExternalMcpDiagnostic
  actionOwner?: "member" | "organization_admin"
  layer?: ExternalConnectionStatus["layer"]
}): ExternalConnectionStatus {
  const connectionName = input.connection.name
  const actionContract = {
    version: OPENWORK_CLOUD_MCP_CONNECTION_ACTION_VERSION,
    kind: OPENWORK_CLOUD_MCP_CONNECTION_ACTION_KIND,
    source: OPENWORK_CLOUD_MCP_CONNECTION_ACTION_SOURCE,
  } as const
  const diagnosticAction = input.diagnostic && input.state !== "reauth_required"
    ? diagnosticConnectionAction({ connection: input.connection, state: input.state, diagnostic: input.diagnostic })
    : null
  if (input.state === "provider_error") {
    const providerAdminAction = PROVIDER_ADMIN_ACTION_PATTERN.test(input.message)
    return {
      ...actionContract,
      layer: input.layer ?? (input.diagnostic ? "mcp_connection" : "downstream_provider"),
      connectionId: input.connection.id,
      connectionName,
      authType: input.connection.authType,
      credentialMode: input.connection.credentialMode,
      state: input.state,
      errorCode: input.errorCode,
      message: input.message,
      actor: diagnosticAction?.actor ?? (providerAdminAction ? "provider_admin" : "organization_admin"),
      action: diagnosticAction
        ? addConnectionActionUrl({ action: diagnosticAction.action, connectionId: input.connection.id })
        : addConnectionActionUrl({
          connectionId: input.connection.id,
          action: {
            type: providerAdminAction ? "fix_provider" : "inspect_connection",
            label: providerAdminAction
              ? `Fix ${connectionName} in the provider admin console`
              : `Inspect the ${connectionName} connection`,
            surface: providerAdminAction ? "provider_admin_console" : "openwork_organization_connections",
            retry: "search_capabilities",
          },
        }),
    }
  }

  const actor = input.actionOwner
    ?? (input.connection.credentialMode === "per_member" ? "member" : "organization_admin")
  const surface = actor === "member"
    ? "openwork_your_connections"
    : "openwork_organization_connections"
  const actionType = usesMemberApiKey(input.connection)
    ? "update_credentials"
    : input.state === "needs_connection"
    ? "connect"
    : input.connection.authType === "oauth"
      ? "reconnect"
      : input.connection.authType === "apikey"
        ? "update_credentials"
        : "inspect_connection"
  const actionVerb = actionType === "connect"
    ? "Connect"
    : actionType === "reconnect"
      ? "Reconnect"
      : actionType === "update_credentials"
        ? "Update credentials for"
        : "Inspect"
  return {
    ...actionContract,
    layer: input.layer ?? (input.diagnostic ? "mcp_connection" : "downstream_provider"),
    connectionId: input.connection.id,
    connectionName,
    authType: input.connection.authType,
    credentialMode: input.connection.credentialMode,
    state: input.state,
    errorCode: input.errorCode,
    message: input.message,
    actor: diagnosticAction?.actor ?? actor,
    action: diagnosticAction
      ? addConnectionActionUrl({ action: diagnosticAction.action, connectionId: input.connection.id })
      : addConnectionActionUrl({
        connectionId: input.connection.id,
        action: {
          type: actionType,
          label: `${actionVerb} ${connectionName}`,
          surface,
          retry: "search_capabilities",
          ...(input.connection.authType === "apikey" ? { askForKey: connectionKeyRequest(input.connection) } : {}),
        },
      }),
  }
}

function toolDiscoveryFailureStatus(connection: ConnectionStatusIdentity, error: unknown): ExternalConnectionStatus {
  const message = upstreamErrorMessage(error)
  const authErrorCode = externalMcpAuthErrorCode(error, message)
  return buildExternalConnectionStatus({
    connection,
    state: authErrorCode ? "reauth_required" : "provider_error",
    errorCode: authErrorCode ?? "provider_error",
    message,
    diagnostic: error instanceof ExternalMcpDiagnosticError ? error.diagnostic : undefined,
  })
}

function statusMatch(input: {
  connection: ExternalMcpConnectionRow
  score: number
  summary: string
  status: ExternalCapabilityMatch["status"]
  hint: string
  connectionStatus: ExternalConnectionStatus
}): ExternalCapabilityMatch {
  return {
    name: buildExternalCapabilityName(input.connection.id, "*"),
    method: "MCP",
    path: input.connection.url,
    score: input.score,
    summary: input.summary,
    pathParams: [],
    queryParams: [],
    hasBody: false,
    kind: "connection_status",
    status: input.status,
    hint: input.hint,
    connectionStatus: input.connectionStatus,
  }
}

export function mergeBoundedExternalCapabilityMatches(
  retained: ExternalCapabilityMatch[],
  candidates: readonly ExternalCapabilityMatch[],
  limit: number,
): ExternalCapabilityMatch[] {
  const boundedLimit = Number.isFinite(limit)
    ? Math.max(0, Math.min(Math.floor(limit), EXTERNAL_MCP_SEARCH_MATCH_LIMIT))
    : 0
  if (boundedLimit === 0) {
    retained.splice(0)
    return retained
  }
  for (const candidate of candidates) {
    retained.push(candidate)
    retained.sort(compareCapabilityMatches)
    if (retained.length > boundedLimit) retained.splice(boundedLimit)
  }
  return retained
}

export async function collectBoundedExternalMcpSearchMatches<T>(input: {
  connections: readonly T[]
  deadline: ExternalMcpLifecycleDeadline
  limit: number
  concurrency?: number
  probe: (connection: T, deadline: ExternalMcpLifecycleDeadline) => Promise<ExternalCapabilityMatch[]>
}): Promise<ExternalCapabilityMatch[]> {
  const retained: ExternalCapabilityMatch[] = []
  const boundedLimit = Number.isFinite(input.limit)
    ? Math.max(0, Math.min(Math.floor(input.limit), EXTERNAL_MCP_SEARCH_MATCH_LIMIT))
    : 0
  if (boundedLimit === 0 || input.connections.length === 0) return retained

  const concurrency = Math.max(1, Math.min(
    Math.floor(input.concurrency ?? EXTERNAL_MCP_SEARCH_CONCURRENCY),
    EXTERNAL_MCP_SEARCH_CONCURRENCY,
    input.connections.length,
  ))
  let nextIndex = 0
  let acceptingResults = true
  const worker = async () => {
    while (Date.now() < input.deadline.expiresAt) {
      const index = nextIndex
      nextIndex += 1
      if (index >= input.connections.length) return
      const candidates = await input.probe(input.connections[index]!, input.deadline)
      if (acceptingResults) mergeBoundedExternalCapabilityMatches(retained, candidates, boundedLimit)
    }
  }
  const workers = Promise.all(Array.from({ length: concurrency }, () => worker()))
  const remaining = Math.max(0, input.deadline.expiresAt - Date.now())
  let deadlineTimer: ReturnType<typeof setTimeout> | undefined
  const deadlineReached = new Promise<void>((resolve) => {
    deadlineTimer = setTimeout(resolve, remaining)
  })
  try {
    await Promise.race([workers, deadlineReached])
  } finally {
    acceptingResults = false
    if (deadlineTimer) clearTimeout(deadlineTimer)
    void workers.catch(() => undefined)
  }
  return retained
}

export type ExternalMcpSearchCoverage = {
  eligibleConnections: number
  probedConnections: number
  truncated: boolean
}

export function externalMcpSearchCoverageHint(coverage: ExternalMcpSearchCoverage): string | undefined {
  if (!coverage.truncated) return undefined
  return `External MCP search inspected ${coverage.probedConnections} of ${coverage.eligibleConnections} eligible connections. Results may be incomplete; narrow the query using a connection name and search again.`
}

export function externalToolsSearchCacheKey(connection: ExternalMcpConnectionRow, member: McpMemberIdentity): ExternalToolsSearchCacheKey | undefined {
  if (usesMemberApiKey(connection)) return undefined
  return {
    organizationId: connection.organizationId,
    connectionId: connection.id,
    updatedAt: connection.updatedAt,
    credentialMode: connection.credentialMode,
    ...(connection.credentialMode === "per_member" ? { orgMembershipId: member.orgMembershipId } : {}),
  }
}

export function cachedSearchTools(connection: ExternalMcpConnectionRow, member: McpMemberIdentity): ExternalMcpTool[] | undefined {
  if (connection.toolPolicy?.allDisabled) return undefined
  const key = externalToolsSearchCacheKey(connection, member)
  const cached = key ? getExternalToolsSearchCache(key) : undefined
  return cached?.outcome === "success" ? cached.tools.filter((tool) => !isToolDisabled(connection.toolPolicy, tool.name)) : undefined
}

export async function listExternalMcpToolsThroughSearchCache(input: {
  connection: ExternalMcpConnectionRow
  member: McpMemberIdentity
  redirectUriBase: string
  deadline: ExternalMcpLifecycleDeadline
  requestTimeoutMs?: number
}): Promise<ExternalMcpTool[]> {
  const { connection } = input
  const cacheKey = externalToolsSearchCacheKey(connection, input.member)
  const cached = cacheKey ? getExternalToolsSearchCache(cacheKey) : undefined
  if (cached?.outcome === "failure") throw cached.error
  if (cached?.outcome === "success") return cached.tools
  try {
    const tools = await listExternalMcpTools(
      connection,
      redirectUriFor(input.redirectUriBase, connection.id),
      connection.credentialMode === "per_member" ? { orgMembershipId: input.member.orgMembershipId } : undefined,
      undefined,
      input.deadline,
      input.requestTimeoutMs,
    )
    if (cacheKey) setExternalToolsSearchCache(cacheKey, { outcome: "success", tools })
    return tools
  } catch (error) {
    if (cacheKey) setExternalToolsSearchCache(cacheKey, { outcome: "failure", error })
    throw error
  }
}

const CONNECTION_CARD_HINT = "Execute this exact capability name once: it returns the live status, renders an actionable connection card for the member in compatible hosts, and includes the action to relay in text."

function externalToolMatch(
  connection: ExternalMcpConnectionRow,
  tool: ExternalMcpTool,
  score: number,
  scriptNamespace?: string,
): ExternalCapabilityMatch {
  const summary = tool.description ?? tool.title ?? tool.name
  const resourceUri = externalMcpAppResourceUri(tool)
  return {
    name: buildExternalCapabilityName(connection.id, tool.name),
    method: "MCP",
    path: connection.url,
    score,
    summary: `[${connection.name}] ${summary}`,
    pathParams: [],
    queryParams: [],
    hasBody: true,
    argumentsSchema: tool.inputSchema,
    schemaDigest: externalMcpToolSchemaDigest(tool.inputSchema),
    invocation: { argumentsField: "body" },
    readOnly: providerMarksReadOnly(tool.annotations),
    ...(tool.annotations ? { annotations: providerToolAnnotations(tool.annotations) } : {}),
    ...(resourceUri ? { kind: "mcp_app" as const, mcpApp: { resourceUri } } : {}),
    ...(scriptNamespace ? { scriptPath: codemodeScriptPath(scriptNamespace, tool.name) } : {}),
  }
}

async function probeExternalMcpConnection(input: {
  connection: ExternalMcpConnectionRow
  member: McpMemberIdentity
  query: ExternalSearchQuery
  redirectUriBase: string
  limit: number
  deadline: ExternalMcpLifecycleDeadline
  scriptNamespace?: string
  toolVisible?: (toolName: string) => boolean
  agent?: AgentReadAllowlist | null
  scopes?: ReadonlySet<string>
  rememberUnmatched?: (tools: readonly ExternalMcpTool[]) => void
}): Promise<ExternalCapabilityMatch[]> {
  const matches: ExternalCapabilityMatch[] = []
  const add = (match: ExternalCapabilityMatch) => {
    mergeBoundedExternalCapabilityMatches(matches, [match], input.limit)
  }
  const connection = input.connection
  if (connection.toolPolicy?.allDisabled) return matches
  if (connection.oauthIssuerReviewRequiredAt) {
    const nameTokens = tokenize(connection.name)
    const score = scoreText(nameTokens, nameTokens, input.query.tokens)
    if (score > 0) {
      const message = `${connection.name} is blocked until an organization admin reviews its changed OAuth issuer.`
      add(statusMatch({
        connection,
        score,
        summary: `[${connection.name}] OAuth provider settings changed and require administrator review.`,
        status: "error",
        hint: `Ask an org admin to open OpenWork Cloud -> Connectors, review the live OAuth issuer for "${connection.name}", and reconnect if requested. ${CONNECTION_CARD_HINT}`,
        connectionStatus: buildExternalConnectionStatus({
          connection,
          state: "reauth_required",
          errorCode: "unauthorized",
          message,
          actionOwner: "organization_admin",
        }),
      }))
    }
    return matches
  }
  const credentialMemberId = await personalAgentCredentialMember({
    scopes: input.scopes ?? input.member.personalAgentScopes, connection, actingMemberId: input.member.orgMembershipId,
  })
  if (connection.credentialMode === "per_member") {
    const account = await getConnectedAccountForListing({
      organizationId: connection.organizationId,
      orgMembershipId: credentialMemberId,
      providerId: connection.id,
    })
    const gap = memberCredentialGap(connection, account)
    if (gap) {
      const nameTokens = tokenize(connection.name)
      const score = scoreText(nameTokens, nameTokens, input.query.tokens)
      if (score > 0) {
        add(statusMatch({
          connection,
          score,
          summary: `[${connection.name}] ${gap.message}`,
          status: "needs_connection",
          hint: usesMemberApiKey(connection)
            ? `${ASK_FOR_KEY_HINT} Clients that cannot show the field: give the person connectionStatus.action.url. This is not an OAuth sign-in flow.`
            : `Ask the user to click Connect on the "${connection.name}" card in OpenWork desktop, then search again. In clients without inline connection controls, use OpenWork Cloud -> Your Connections. ${CONNECTION_CARD_HINT}`,
          connectionStatus: gap.status,
        }))
      }
      return matches
    }
  } else if (!hasSharedCredential(connection)) {
    const nameTokens = tokenize(connection.name)
    const score = scoreText(nameTokens, nameTokens, input.query.tokens)
    if (score > 0) {
      const message = `${connection.name} is not connected yet.`
      add(statusMatch({
        connection,
        score,
        summary: `[${connection.name}] Available to your organization, but an admin hasn't connected it yet.`,
        status: "needs_connection",
        hint: connection.authType === "apikey"
          ? `${ASK_FOR_KEY_HINT} Only owners and admins can enter the shared key; anyone else asks one to open connectionStatus.action.url.`
          : `Ask an org admin to open the OpenWork Cloud dashboard -> Connections and connect "${connection.name}", then search again. ${CONNECTION_CARD_HINT}`,
        connectionStatus: buildExternalConnectionStatus({ connection, state: "needs_connection", errorCode: "not_connected", message }),
      }))
    }
    return matches
  }

  let tools: Awaited<ReturnType<typeof listExternalMcpTools>>
  try {
    tools = await listExternalMcpToolsThroughSearchCache({
      connection,
      member: { ...input.member, orgMembershipId: credentialMemberId },
      redirectUriBase: input.redirectUriBase,
      deadline: input.deadline,
      requestTimeoutMs: EXTERNAL_MCP_SEARCH_REQUEST_TIMEOUT_MS,
    })
  } catch (error) {
    const message = upstreamErrorMessage(error)
    const diagnostic = error instanceof ExternalMcpDiagnosticError ? error.diagnostic : undefined
    const nameTokens = tokenize(connection.name)
    const score = scoreText(nameTokens, nameTokens, input.query.tokens)
    if (score > 0) {
      if (diagnostic) {
        console.error("external_mcp_capability_search_probe_failed", {
          connectionId: connection.id,
          organizationId: connection.organizationId,
          connectionEndpoint: safeExternalMcpEndpointForLog(connection.url),
          ...externalMcpDiagnosticForLog(error, diagnostic.referenceId, "MCP_TOOL_DISCOVERY"),
        })
      }
      add(statusMatch({
        connection,
        score,
        summary: `[${connection.name}] This connection is set up but returned an error (${message}).`,
        status: "error",
        hint: connection.authType === "apikey" && externalMcpAuthErrorCode(error, message)
          ? `The saved key for "${connection.name}" was rejected. ${ASK_FOR_KEY_HINT}`
          : `${externalConnectionErrorHint(connection.name, error, message, connection.credentialMode)} ${CONNECTION_CARD_HINT}`,
        connectionStatus: toolDiscoveryFailureStatus(connection, error),
      }))
    }
    return matches
  }

  const unmatched: ExternalMcpTool[] | undefined = input.rememberUnmatched ? [] : undefined
  for (const tool of tools) {
    if (isToolDisabled(connection.toolPolicy, tool.name) || input.toolVisible?.(tool.name) === false) continue
    if (externalMcpToolWithheld(input.member, connection.id, tool.name)) continue
    if (input.agent && !agentMayUseExternalTool(input.agent, connection, tool)) continue
    const score = scoreExternalTool(connection, tool, input.query)
    if (score > 0) add(externalToolMatch(connection, tool, score, input.scriptNamespace))
    else if (matches.length === 0) unmatched?.push(tool)
  }
  if (matches.length === 0 && unmatched?.length) input.rememberUnmatched?.(unmatched)
  return matches
}

export async function searchExternalCapabilities(input: {
  organizationId: string
  member: McpMemberIdentity | null
  query: string
  redirectUriBase: string
  limit?: number
  namespaceContext?: CodemodeConnectionNamespaceContext
  reportCoverage?: (coverage: ExternalMcpSearchCoverage) => void
  scopes?: ReadonlySet<string>
}): Promise<ExternalCapabilityMatch[]> {
  if (!input.member) return []
  const agent = input.scopes ? agentReadAllowlist(input.scopes) : null
  const queryTokens = tokenize(input.query)
  if (queryTokens.length === 0) return []
  const requestedLimit = input.limit ?? 5
  if (!Number.isFinite(requestedLimit) || requestedLimit <= 0) return []
  const limit = Math.min(Math.max(1, Math.trunc(requestedLimit)), EXTERNAL_MCP_SEARCH_MATCH_LIMIT)
  const deadline = createExternalMcpLifecycleDeadline(EXTERNAL_MCP_SEARCH_LIFECYCLE_TIMEOUT_MS)
  const namespaceContext = input.namespaceContext ?? await resolveCodemodeConnectionNamespaceContext({
    organizationId: input.organizationId,
    member: input.member,
  })
  const usable = namespaceContext?.externalMcpConnections ?? await listUsableExternalMcpConnections({
    organizationId: normalizeDenTypeId("organization", input.organizationId),
    orgMembershipId: input.member.orgMembershipId,
    teamIds: input.member.teamIds,
    withheldConnectionIds: input.member.withheldConnectionIds,
  })
  const access = await personalAgentConnectorAccess({ scopes: input.scopes ?? input.member.personalAgentScopes, organizationId: input.organizationId, memberId: input.member.orgMembershipId })
  const once = new Map<string, Set<string>>()
  const connections = (await Promise.all(usable.map(async (connection) => {
    if (agent && !agent.connectionIds.has(connection.id)) return null
    const state = access?.state(connection.id)
    if (state === "blocked") return null
    if (state === "off" && access) {
      const tools = await access.tools(connection.id)
      if (!tools.size) return null
      once.set(connection.id, tools)
    }
    return connection
  }))).filter((connection) => connection !== null)
  const scriptNamespaces = namespaceContext?.namespaces.externalMcp
  const member = input.member
  const name = input.query.trim()
  const qualified = parseExternalCapabilityName(name)
  const query = { tokens: queryTokens, exactName: (qualified?.toolName ?? name).toLowerCase(), connectionId: qualified?.connectionId }
  const selectedConnections = selectExternalMcpSearchConnections(connections, query, EXTERNAL_MCP_SEARCH_CONNECTION_LIMIT,
    (connection) => connection.credentialMode === "per_member" && (member.personalAgentScopes || (input.scopes && personalAgentExecution(input.scopes)))
      ? undefined : cachedSearchTools(connection, member))
  input.reportCoverage?.({
    eligibleConnections: connections.length,
    probedConnections: selectedConnections.length,
    truncated: selectedConnections.length < connections.length,
  })
  const inputTerms = externalInputSearchTerms(queryTokens)
  const unmatched: { connection: ExternalMcpConnectionRow; tools: readonly ExternalMcpTool[] }[] = []
  const ordinaryMatches = await collectBoundedExternalMcpSearchMatches({
    connections: selectedConnections,
    deadline,
    limit,
    probe: (connection, sharedDeadline) => probeExternalMcpConnection({
      connection,
      member,
      scopes: input.scopes,
      query,
      redirectUriBase: input.redirectUriBase,
      limit,
      deadline: sharedDeadline,
      scriptNamespace: scriptNamespaces?.get(connection.id),
      toolVisible: (name) => !access?.toolBlocked(connection.id, name) && (once.get(connection.id)?.has(name) ?? true),
      agent,
      rememberUnmatched: member.userId && inputTerms.size ? (tools) => unmatched.push({ connection, tools }) : undefined,
    }),
  })
  if (ordinaryMatches.length || !unmatched.length || !member.userId || Date.now() >= deadline.expiresAt) return ordinaryMatches
  const { features } = await cachedOrganizationFeatureContext(input.organizationId, member.userId)
  if (!features.toolInputSearch || Date.now() >= deadline.expiresAt) return ordinaryMatches

  const fallback: ExternalCapabilityMatch[] = []
  for (const { connection, tools } of unmatched) {
    if (Date.now() >= deadline.expiresAt) break
    for (const tool of tools) {
      if (Date.now() >= deadline.expiresAt) break
      if (!externalInputMatches(tool.inputSchema, inputTerms)) continue
      const match = externalToolMatch(connection, tool, EXTERNAL_MCP_INPUT_MATCH_SCORE, scriptNamespaces?.get(connection.id))
      mergeBoundedExternalCapabilityMatches(fallback, [match], limit)
    }
  }
  if (fallback.length) markFeaturesUsed({ organizationId: input.organizationId, memberId: member.orgMembershipId, keys: ["toolInputSearch"] })
  return fallback
}

export type ExternalMcpSchemaWarning =
  | {
      code: "arguments_schema_mismatch"
      message: string
      issues: ExternalMcpArgumentIssue[]
      suggestedAction: string
    }
  | {
      code: "arguments_schema_unavailable"
      message: string
      suggestedAction: string
    }
  | {
      code: "capability_schema_changed"
      message: string
      searchedSchemaDigest: string
      currentSchemaDigest: string
      suggestedAction: string
    }

export type ExternalMcpSchemaGuidance = {
  advisory: true
  providerCallAttempted: true
  message: string
  warnings: ExternalMcpSchemaWarning[]
}

export type ExternalCapabilityExecuteResult =
  | {
      ok: true
      result: Awaited<ReturnType<typeof callExternalMcpTool>>
      schemaGuidance?: ExternalMcpSchemaGuidance
      mcpApp?: ExternalMcpAppLaunch
    }
  | {
      ok: false
      error:
        | "unknown_capability"
        | "forbidden"
        | "connection_not_connected"
        | "needs_connection"
        | "connection_failed"
        | "provider_error"
        | "invalid_capability_arguments"
        | "policy_blocked"
        | "needs_approval"
        | "insufficient_mcp_scope"
        | "outcome_unknown"
      reason?: "provider_not_read_only" | "provider_destructive" | "provider_schema_changed"
      message: string
      requiredScope?: "mcp:read" | "mcp:write"
      referenceId?: string
      retryable?: boolean
      approvalUrl?: string
      providerError?: ExternalMcpProviderError
      connectionStatus?: ExternalConnectionStatus
      capability?: string
      issues?: ExternalMcpArgumentIssue[]
      schemaDigest?: string
      sameArgumentsRetryable?: false
      retry?: {
        action: "correct_arguments" | "search_capabilities"
        searchRequired: boolean
      }
      schemaGuidance?: ExternalMcpSchemaGuidance
    }

export type ExternalMcpProviderError = {
  jsonRpcCode?: number
  message?: string
  data?: string
}

function providerErrorFromDiagnostic(diagnostic: ExternalMcpDiagnostic): ExternalMcpProviderError | undefined {
  if (
    diagnostic.jsonRpcCode === undefined
    && !diagnostic.providerErrorMessage
    && !diagnostic.providerErrorData
  ) return undefined
  return {
    ...(diagnostic.jsonRpcCode === undefined ? {} : { jsonRpcCode: diagnostic.jsonRpcCode }),
    ...(diagnostic.providerErrorMessage ? { message: diagnostic.providerErrorMessage } : {}),
    ...(diagnostic.providerErrorData ? { data: diagnostic.providerErrorData } : {}),
  }
}

function diagnosticAgentMessage(diagnostic: ExternalMcpDiagnostic): string {
  return `${diagnostic.message} ${diagnostic.operatorAction} Diagnostic reference: ${diagnostic.referenceId}.`
}

function diagnosticAgentFields(diagnostic: ExternalMcpDiagnostic) {
  const providerError = providerErrorFromDiagnostic(diagnostic)
  return {
    referenceId: diagnostic.referenceId,
    retryable: diagnostic.retryable,
    ...(providerError ? { providerError } : {}),
  }
}

function invalidCapabilityArguments(input: {
  capability: string
  schemaDigest?: string
  issues?: ExternalMcpArgumentIssue[]
  diagnostic?: ExternalMcpDiagnostic
  schemaGuidance?: ExternalMcpSchemaGuidance
}): Exclude<ExternalCapabilityExecuteResult, { ok: true }> {
  return {
    ok: false,
    error: "invalid_capability_arguments",
    capability: input.capability,
    message: input.diagnostic
      ? diagnosticAgentMessage(input.diagnostic)
      : "The capability arguments do not match the remote MCP tool's advertised inputSchema.",
    issues: input.issues ?? [{
      path: "/",
      keyword: "schema_validation",
      message: "The remote MCP rejected these arguments as invalid. Correct them using the latest inputSchema.",
    }],
    ...(input.schemaDigest ? { schemaDigest: input.schemaDigest } : {}),
    sameArgumentsRetryable: false,
    retry: { action: "correct_arguments", searchRequired: false },
    ...(input.schemaGuidance ? { schemaGuidance: input.schemaGuidance } : {}),
    ...(input.diagnostic ? diagnosticAgentFields(input.diagnostic) : {}),
  }
}

function advisorySchemaGuidance(
  warnings: ExternalMcpSchemaWarning[],
): ExternalMcpSchemaGuidance | undefined {
  if (warnings.length === 0) return undefined
  return {
    advisory: true,
    providerCallAttempted: true,
    message: "OpenWork forwarded the call to the provider. These local schema checks are guidance only; use the provider result as the source of truth.",
    warnings,
  }
}

export type ExternalConnectionProbe =
  | { ok: true; connected: true; connection: { id: string; name: string } }
  | { ok: true; connected: false; status: ExternalConnectionStatus }
  | { ok: false; error: "forbidden" | "unknown_capability"; message: string }

export async function probeExternalConnectionStatus(input: {
  organizationId: string
  member: McpMemberIdentity | null
  connectionId: string
  live?: { redirectUriBase: string }
}): Promise<ExternalConnectionProbe> {
  if (!input.member) {
    return { ok: false, error: "forbidden", message: "No active org membership for this token." }
  }
  let connection: Awaited<ReturnType<typeof getExternalMcpConnection>>
  let connectionId: DenTypeId<"externalMcpConnection">
  try {
    connectionId = normalizeDenTypeId("externalMcpConnection", input.connectionId)
    connection = await getExternalMcpConnection({
      organizationId: normalizeDenTypeId("organization", input.organizationId),
      connectionId,
    })
  } catch {
    connection = null
    connectionId = input.connectionId as DenTypeId<"externalMcpConnection">
  }
  if (!connection || connection.kind !== "external_mcp") {
    return { ok: false, error: "unknown_capability", message: `No external MCP connection "${input.connectionId}" in this organization.` }
  }
  const canUse = await memberCanUseExternalMcpConnection({
    connectionId,
    orgMembershipId: input.member.orgMembershipId,
    teamIds: input.member.teamIds,
  })
  if (!canUse) {
    return { ok: false, error: "forbidden", message: `You have not been granted access to "${connection.name}".` }
  }
  const access = await personalAgentConnectorAccess({ scopes: input.member.personalAgentScopes, organizationId: input.organizationId, memberId: input.member.orgMembershipId })
  if (access && access.state(connection.id) !== "on") return { ok: false, error: "forbidden", message: "This connector is not on for this agent." }
  const credentialMemberId = await personalAgentCredentialMember({
    scopes: input.member.personalAgentScopes, connection, actingMemberId: input.member.orgMembershipId,
  })
  const account = connection.credentialMode === "per_member" && !connection.oauthIssuerReviewRequiredAt
    ? await getConnectedAccountForListing({ organizationId: connection.organizationId, orgMembershipId: credentialMemberId, providerId: connection.id })
    : null
  const stored = listedExternalConnectionStatus(connection, account)
  if (!input.live || !stored.connected) return stored
  try {
    await listExternalMcpToolsThroughSearchCache({
      connection,
      member: { ...input.member, orgMembershipId: credentialMemberId },
      redirectUriBase: input.live.redirectUriBase,
      deadline: createExternalMcpLifecycleDeadline(EXTERNAL_MCP_SEARCH_LIFECYCLE_TIMEOUT_MS),
      requestTimeoutMs: EXTERNAL_MCP_SEARCH_REQUEST_TIMEOUT_MS,
    })
    return stored
  } catch (error) {
    return { ok: true, connected: false, status: toolDiscoveryFailureStatus(connection, error) }
  }
}

export function listedExternalConnectionStatus(
  connection: ExternalMcpConnectionRow,
  account: Awaited<ReturnType<typeof getConnectedAccountForListing>>,
): Extract<ExternalConnectionProbe, { ok: true }> {
  if (connection.oauthIssuerReviewRequiredAt) {
    const message = `"${connection.name}" is blocked until an organization admin reviews its changed OAuth issuer.`
    return {
      ok: true,
      connected: false,
      status: buildExternalConnectionStatus({
        connection,
        state: "reauth_required",
        errorCode: "unauthorized",
        message,
        actionOwner: "organization_admin",
      }),
    }
  }
  if (connection.credentialMode === "per_member") {
    const gap = memberCredentialGap(connection, account)
    if (gap) return { ok: true, connected: false, status: gap.status }
  } else if (!hasSharedCredential(connection)) {
    const message = `"${connection.name}" is not connected yet.`
    return {
      ok: true,
      connected: false,
      status: buildExternalConnectionStatus({ connection, state: "needs_connection", errorCode: "not_connected", message }),
    }
  }
  return { ok: true, connected: true, connection: { id: connection.id, name: connection.name } }
}

export function providerMarksReadOnly(annotations: { readOnlyHint?: boolean; destructiveHint?: boolean } | undefined): boolean {
  return annotations?.readOnlyHint === true && annotations.destructiveHint !== true
}

function providerToolAnnotations(annotations: CapabilityToolAnnotations): CapabilityToolAnnotations {
  return Object.fromEntries((["title", "readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"] as const)
    .flatMap((key) => annotations[key] === undefined ? [] : [[key, annotations[key]]]))
}

type ExternalCapabilityFailure = Extract<ExternalCapabilityExecuteResult, { ok: false }>
type PreparedExternalCapability = {
  ok: true
  connection: NonNullable<Awaited<ReturnType<typeof getExternalMcpConnection>>>
  member: { orgMembershipId: DenTypeId<"member"> } | undefined
  catalogKey: ExternalToolCatalogKey
  writeIdentity?: string
}

async function prepareExternalCapability(input: {
  organizationId: string
  member: McpMemberIdentity | null
  connectionId: string
  toolName: string
  scopes?: ReadonlySet<string>
  bindWriteCredential?: boolean
}): Promise<PreparedExternalCapability | ExternalCapabilityFailure> {
  if (!input.member) {
    return { ok: false, error: "forbidden", message: "No active org membership for this token." }
  }

  let connection: Awaited<ReturnType<typeof getExternalMcpConnection>>
  let connectionId: DenTypeId<"externalMcpConnection">
  try {
    connectionId = normalizeDenTypeId("externalMcpConnection", input.connectionId)
    connection = await getExternalMcpConnection({
      organizationId: normalizeDenTypeId("organization", input.organizationId),
      connectionId,
    })
  } catch {
    connection = null
    connectionId = input.connectionId as DenTypeId<"externalMcpConnection">
  }
  if (!connection) {
    return { ok: false, error: "unknown_capability", message: `No external MCP connection "${input.connectionId}" in this organization.` }
  }
  if (connection.kind !== "external_mcp") {
    return { ok: false, error: "unknown_capability", message: `Connection "${input.connectionId}" is a native provider connector and does not expose MCP tools.` }
  }
  const hold = externalMcpConnectionHold(connection, input.member)
  if (hold?.reason === "withheld_from_workbot" && !input.member.personalAgentScopes) {
    return { ok: false, error: "forbidden", message: hold.message }
  }

  const canUse = await memberCanUseExternalMcpConnection({
    connectionId,
    orgMembershipId: input.member.orgMembershipId,
    teamIds: input.member.teamIds,
  })
  if (!canUse) {
    return { ok: false, error: "forbidden", message: `You have not been granted access to "${connection.name}".` }
  }

  if (!input.member.personalAgentScopes && externalMcpToolWithheld(input.member, connection.id, input.toolName)) {
    return {
      ok: false,
      error: "policy_blocked",
      capability: buildExternalCapabilityName(connectionId, input.toolName),
      message: `${input.toolName} ${AGENT_TOOL_WITHHELD_MESSAGE}`,
      sameArgumentsRetryable: false,
      retry: { action: "search_capabilities", searchRequired: true },
    }
  }

  const access = await personalAgentConnectorAccess({ scopes: input.scopes ?? input.member.personalAgentScopes, organizationId: input.organizationId, memberId: input.member.orgMembershipId })
  if (access) {
    const state = access.state(connection.id)
    if (state === "blocked" || access.toolBlocked(connection.id, input.toolName) || (state === "off" && !(await access.tools(connection.id)).has(input.toolName))) {
      return { ok: false, error: "policy_blocked", message: `${input.toolName} ${AGENT_TOOL_WITHHELD_MESSAGE}`, sameArgumentsRetryable: false }
    }
  }

  const policyDecision = evaluateToolPolicy(connection.toolPolicy, input.toolName)
  if (policyDecision.blocked) {
    return {
      ok: false,
      error: "policy_blocked",
      capability: buildExternalCapabilityName(connectionId, input.toolName),
      message: `${input.toolName} is disabled for your organization${policyDecision.disabledBy ? ` by ${policyDecision.disabledBy}` : ""}.`,
      sameArgumentsRetryable: false,
      retry: { action: "search_capabilities", searchRequired: true },
    }
  }

  if (hold?.reason === "issuer_review") {
    const message = hold.message
    if (input.bindWriteCredential) return { ok: false, error: "needs_approval", message }
    return markConnectorFailure<ExternalCapabilityFailure>({
      ok: false,
      error: "needs_connection",
      message,
      connectionStatus: buildExternalConnectionStatus({
        connection,
        state: "reauth_required",
        errorCode: "unauthorized",
        message,
        actionOwner: "organization_admin",
      }),
    }, "policy_block")
  }

  if (input.toolName === "*") {
    const message = `"${connection.name}" was surfaced as a connection status entry, not a callable tool. Fix the connection first (see the search hint), then search again for its real tools.`
    return {
      ok: false,
      error: "needs_connection",
      message,
      connectionStatus: buildExternalConnectionStatus({ connection, state: "needs_connection", errorCode: "not_connected", message }),
    }
  }

  let member: { orgMembershipId: DenTypeId<"member"> } | undefined
  let account: Awaited<ReturnType<typeof getConnectedAccount>> = null
  if (connection.credentialMode === "per_member") {
    const credentialMemberId = await personalAgentCredentialMember({
      scopes: input.scopes ?? input.member.personalAgentScopes, connection, actingMemberId: input.member.orgMembershipId,
    })
    account = await getConnectedAccount({
      organizationId: connection.organizationId,
      orgMembershipId: credentialMemberId,
      providerId: connection.id,
    })
    const gap = memberCredentialGap(connection, account)
    if (gap) {
      return {
        ok: false,
        error: "needs_connection",
        message: usesMemberApiKey(connection)
          ? `${gap.message} ${ASK_FOR_KEY_HINT}`
          : `${gap.message} Open OpenWork Cloud -> Your Connections and click Connect on "${connection.name}".`,
        connectionStatus: gap.status,
      }
    }
    member = { orgMembershipId: credentialMemberId }
  } else if (!hasSharedCredential(connection)) {
    const message = `"${connection.name}" is not connected yet.`
    return {
      ok: false,
      error: "connection_not_connected",
      message: connection.authType === "apikey" ? `${message} ${ASK_FOR_KEY_HINT}` : message,
      connectionStatus: buildExternalConnectionStatus({ connection, state: "needs_connection", errorCode: "not_connected", message }),
    }
  }
  return {
    ok: true,
    connection,
    member,
    writeIdentity: input.bindWriteCredential ? externalMcpWriteIdentity(connection, account) : undefined,
    catalogKey: {
      organizationId: connection.organizationId,
      connectionId: connection.id,
      updatedAt: connection.updatedAt,
      orgMembershipId: member?.orgMembershipId ?? input.member.orgMembershipId,
      credentialIdentity: fingerprintReadinessIdentity(connection, account),
    },
  }
}

export async function describeExternalCapability(input: {
  organizationId: string
  member: McpMemberIdentity | null
  connectionId: string
  toolName: string
  redirectUriBase: string
}): Promise<{ ok: true; inputSchema: Record<string, unknown>; readOnly: boolean; destructive: boolean } | ExternalCapabilityFailure> {
  const prepared = await prepareExternalCapability(input)
  if (!prepared.ok) return prepared
  const { connection, member } = prepared
  const deadline = createExternalMcpLifecycleDeadline(EXTERNAL_MCP_TOOL_LIFECYCLE_TIMEOUT_MS)
  let tools: Awaited<ReturnType<typeof listExternalMcpTools>>
  try {
    tools = await listExternalMcpTools(connection, redirectUriFor(input.redirectUriBase, connection.id), member, undefined, deadline)
  } catch {
    return { ok: false, error: "connection_failed", message: `"${connection.name}" did not list its tools. Try again in a moment.`, retryable: true }
  }
  const tool = tools.find((candidate) => candidate.name === input.toolName)
  if (!tool) {
    return {
      ok: false,
      error: "unknown_capability",
      capability: buildExternalCapabilityName(connection.id, input.toolName),
      message: `No current tool named "${input.toolName}" exists on "${connection.name}".`,
    }
  }
  return { ok: true, inputSchema: tool.inputSchema, readOnly: providerMarksReadOnly(tool.annotations), destructive: tool.annotations?.destructiveHint === true }
}

export async function unavailableExternalCapabilityStatus(input: {
  organizationId: string
  member: McpMemberIdentity | null
  connectionId: string
  toolName: string
  redirectUriBase: string
}): Promise<ExternalConnectionStatus | null> {
  const prepared = await prepareExternalCapability(input)
  if (!prepared.ok) return "connectionStatus" in prepared ? prepared.connectionStatus ?? null : null
  const { connection, member } = prepared
  const deadline = createExternalMcpLifecycleDeadline(EXTERNAL_MCP_SEARCH_LIFECYCLE_TIMEOUT_MS)
  try {
    const tools = await listExternalMcpTools(
      connection,
      redirectUriFor(input.redirectUriBase, connection.id),
      member,
      undefined,
      deadline,
      EXTERNAL_MCP_SEARCH_REQUEST_TIMEOUT_MS,
    )
    if (tools.some((tool) => tool.name === input.toolName)) return null
    return buildExternalConnectionStatus({
      connection,
      state: "provider_error",
      errorCode: "provider_error",
      message: `"${connection.name}" no longer offers the ${input.toolName} tool.`,
      actionOwner: "organization_admin",
    })
  } catch (error) {
    return toolDiscoveryFailureStatus(connection, error)
  }
}

export async function revalidateModuleRead(input: {
  organizationId: string; member: McpMemberIdentity; connectionId: string; toolName: string
  scopes: ReadonlySet<string>; redirectUriBase: string; approved: boolean; signal: AbortSignal
}) {
  const prepared = await prepareExternalCapability({ ...input, bindWriteCredential: true })
  if (!prepared.ok || !prepared.writeIdentity) return null
  const { connection, member } = prepared
  const deadline = createExternalMcpLifecycleDeadline(EXTERNAL_MCP_TOOL_LIFECYCLE_TIMEOUT_MS)
  const tools = await listExternalMcpTools(connection, redirectUriFor(input.redirectUriBase, connection.id), member, undefined,
    { ...deadline, signal: AbortSignal.any([deadline.signal, input.signal]) })
  const tool = tools.find(candidate => candidate.name === input.toolName)
  const allowlist = agentReadAllowlist(input.scopes)
  if (!tool || !providerMarksReadOnly(tool.annotations) || !allowlist || !agentMayUseExternalTool(allowlist, connection, tool)) return null
  const rules = await loadApplicableToolPermissionRules({
    mode: "ordinary", organizationId: input.organizationId, memberId: input.member.orgMembershipId,
    teamIds: input.member.teamIds, connectionId: connection.id, toolName: tool.name,
  })
  const access = evaluateToolPermission(rules.map(({ rule }) => rule), { kind: "ordinary" })
  if (access === "block" || (access === "ask" && !input.approved)) return null
  return { identity: prepared.writeIdentity, schema: externalMcpToolSchemaDigest(tool.inputSchema) }
}

export async function executeExternalCapability(input: {
  threadRun?: { runTokenId: string; userId: string; organizationId: DenTypeId<"organization"> }
  organizationId: string
  member: McpMemberIdentity | null
  scopes: ReadonlySet<string>
  connectionId: string
  toolName: string
  args: unknown
  schemaDigest?: string
  redirectUriBase: string
  requireReadOnly?: boolean
  refuseDestructive?: boolean
  requireSchemaMatch?: boolean
  preapprovedRead?: {
    signal: AbortSignal
    resolveMember: () => Promise<McpMemberIdentity | null>
    approvalFor?: (identity: string, schema: string) => ToolPermissionDispatchInput["moduleApproval"]
  }
  cloudWrite?: {
    signal: AbortSignal
    resolveMember: () => Promise<McpMemberIdentity | null>
    matchesTarget: (input: { connection: ExternalMcpConnectionRow; credentialIdentity: string; schemaDigest: string; annotations?: CapabilityToolAnnotations }) => boolean
  }
  browserApprovalUserId?: string
  usageSource: CapabilityUsageSource
}): Promise<ExternalCapabilityExecuteResult> {
  return observeConnectorCall({
    organizationId: input.organizationId,
    orgMembershipId: input.member?.orgMembershipId,
    connectionId: input.connectionId,
    toolName: input.toolName,
    source: input.usageSource,
  }, "external", () => executeExternalConnector(input), (result) => result.ok ? connectorToolResultFailure(result.result) : connectorResultFailure(result))
}

async function executeExternalConnector(input: Parameters<typeof executeExternalCapability>[0]): Promise<ExternalCapabilityExecuteResult> {
  const { cloudWrite, preapprovedRead } = input
  if (preapprovedRead && (cloudWrite || input.threadRun || personalAgentExecution(input.scopes) !== undefined)) {
    return { ok: false, error: "forbidden", message: "This read-only call cannot use an interactive execution context." }
  }
  preapprovedRead?.signal.throwIfAborted()
  const prepared = await prepareExternalCapability({ ...input, bindWriteCredential: Boolean(cloudWrite || preapprovedRead?.approvalFor) })
  preapprovedRead?.signal.throwIfAborted()
  if (!prepared.ok) return prepared
  const { connection, member, catalogKey, writeIdentity } = prepared
  let cloudWriteArmed = false
  let currentSchemaDigest: string | undefined
  let schemaGuidance: ExternalMcpSchemaGuidance | undefined
  const lifecycle = createExternalMcpLifecycleDeadline(EXTERNAL_MCP_TOOL_LIFECYCLE_TIMEOUT_MS)
  const signal = cloudWrite?.signal ?? preapprovedRead?.signal
  const deadline = signal ? { ...lifecycle, signal: AbortSignal.any([lifecycle.signal, signal]) } : lifecycle
  try {
    const redirectUri = redirectUriFor(input.redirectUriBase, connection.id)
    type ExternalMcpTool = Awaited<ReturnType<typeof listExternalMcpTools>>[number]
    type CheckedTool = { ok: true; tool: ExternalMcpTool; schemaWarnings: ExternalMcpSchemaWarning[] }
    const check = (tools: Awaited<ReturnType<typeof listExternalMcpTools>>): CheckedTool | ExternalCapabilityFailure => {
      const tool = tools.find((candidate) => candidate.name === input.toolName)
      if (!tool) {
        return {
          ok: false,
          error: "unknown_capability",
          capability: buildExternalCapabilityName(connection.id, input.toolName),
          message: `No current tool named "${input.toolName}" exists on "${connection.name}". Call search_capabilities again.`,
          sameArgumentsRetryable: false,
          retry: { action: "search_capabilities", searchRequired: true },
        }
      }

      const requiredScope = DEN_MCP_WRITE_SCOPE
      const agent = agentReadAllowlist(input.scopes)
      if (agent && !input.scopes.has(requiredScope)) {
        if (!agentMayUseExternalTool(agent, connection, tool)) {
          return { ok: false, error: "insufficient_mcp_scope", requiredScope, message: `${input.toolName}: ${AGENT_SOURCE_BLOCKED_MESSAGE}` }
        }
      } else if (!input.scopes.has(requiredScope)) {
        return {
          ok: false,
          error: "insufficient_mcp_scope",
          requiredScope,
          message: `${input.toolName} requires the ${requiredScope} scope.`,
        }
      }

      if ((input.requireReadOnly || preapprovedRead) && !providerMarksReadOnly(tool.annotations)) {
        return {
          ok: false,
          error: "policy_blocked",
          reason: "provider_not_read_only",
          capability: buildExternalCapabilityName(connection.id, input.toolName),
          message: `${input.toolName} is no longer marked read-only by its provider, so OpenWork blocked the call.`,
          sameArgumentsRetryable: false,
          retry: { action: "search_capabilities", searchRequired: true },
        }
      }

      if (input.refuseDestructive && tool.annotations?.destructiveHint === true) {
        return {
          ok: false,
          error: "policy_blocked",
          reason: "provider_destructive",
          capability: buildExternalCapabilityName(connection.id, input.toolName),
          message: `${input.toolName} is now marked destructive by its provider, so OpenWork blocked the call.`,
          sameArgumentsRetryable: false,
          retry: { action: "search_capabilities", searchRequired: true },
        }
      }

      const schemaDigest = externalMcpToolSchemaDigest(tool.inputSchema)
      currentSchemaDigest = schemaDigest
      if (cloudWrite) {
        if (providerMarksReadOnly(tool.annotations) || externalMcpAppResourceUri(tool)) {
          return { ok: false, error: "forbidden", message: "This tool is not available as a Cloud chat write." }
        }
        if (!writeIdentity || !cloudWrite.matchesTarget({ connection, credentialIdentity: writeIdentity, schemaDigest, annotations: tool.annotations })) {
          return { ok: false, error: "policy_blocked", reason: "provider_schema_changed", message: "This connector changed. Search again before approving the action." }
        }
        if (!validateExternalMcpToolArguments(tool.inputSchema, input.args).ok) return invalidCapabilityArguments({ capability: buildExternalCapabilityName(connection.id, tool.name) })
        return { ok: true, tool, schemaWarnings: [] }
      }
      if (input.requireSchemaMatch && input.schemaDigest && input.schemaDigest !== schemaDigest) {
        return {
          ok: false,
          error: "policy_blocked",
          reason: "provider_schema_changed",
          capability: buildExternalCapabilityName(connection.id, input.toolName),
          message: `${input.toolName} now takes different inputs than when this artifact was published, so OpenWork blocked the call. An editor can update the artifact to use the tool's current inputs.`,
          sameArgumentsRetryable: false,
          retry: { action: "search_capabilities", searchRequired: true },
        }
      }
      const schemaWarnings: ExternalMcpSchemaWarning[] = []
      if (input.schemaDigest && input.schemaDigest !== schemaDigest) {
        schemaWarnings.push({
          code: "capability_schema_changed",
          message: "The provider advertised a different capability schema after discovery, but OpenWork still forwarded the call.",
          searchedSchemaDigest: input.schemaDigest,
          currentSchemaDigest: schemaDigest,
          suggestedAction: "If the provider call failed, call search_capabilities again and retry with the latest inputSchema. Do not retry solely because of this warning when the provider call succeeded.",
        })
      }
      return { ok: true, tool, schemaWarnings }
    }

    const permissionRefusal = async (tool: ExternalMcpTool): Promise<ExternalCapabilityFailure | null> => {
      const refusal = await toolPermissionRefusal({ scopes: input.scopes, connection, tool, requirePreapproved: Boolean(preapprovedRead),
        moduleApproval: writeIdentity ? preapprovedRead?.approvalFor?.(writeIdentity, externalMcpToolSchemaDigest(tool.inputSchema)) : undefined,
        actingMemberId: input.member?.orgMembershipId, teamIds: input.member?.teamIds, browserApprovalUserId: input.browserApprovalUserId })
      return refusal ? { ok: false, capability: buildExternalCapabilityName(connection.id, input.toolName), ...refusal } : null
    }
    let forwardedArguments = isRecord(input.args) ? input.args : {}
    if (
      input.toolName === "slack_send_message"
      && typeof forwardedArguments.message === "string" && forwardedArguments.message.includes("|")
      && (input.usageSource === "automation" || automationRunId(input.scopes) || personalAgentExecution(input.scopes)?.kind === "run")
      && (isSlackConnection(connection) || isSlackAssistantConnection(connection, await getInstallation(connection.id)))
    ) {
      forwardedArguments = { ...forwardedArguments, message: formatSlackMemberTables(forwardedArguments.message) }
    }
    let checked: CheckedTool
    let providerCall: ReturnType<typeof callExternalMcpTool>
    const dm = input.threadRun && input.toolName === "slack_send_message" ? memberDmTarget(forwardedArguments) : null
    if (dm || cloudWrite || preapprovedRead || (input.requireReadOnly && personalAgentExecution(input.scopes) === undefined)) {
      let refusal: ExternalCapabilityFailure | undefined
      let passed!: (value: CheckedTool) => void
      let failed!: (cause: unknown) => void
      const checking = new Promise<CheckedTool>((resolve, reject) => { passed = resolve; failed = reject })
      providerCall = callListedExternalMcpTool({
        connection,
        redirectUri,
        toolName: input.toolName,
        args: forwardedArguments,
        member,
        lifecycleDeadline: deadline,
        singleDispatch: Boolean(cloudWrite || dm || preapprovedRead),
        beforeCall: async (tools) => {
          if (cloudWrite) {
            const current = await withRequestReads(async () => {
              const liveMember = await cloudWrite.resolveMember()
              return prepareExternalCapability({ ...input, member: liveMember, bindWriteCredential: true })
            })
            if (!current.ok || current.writeIdentity !== writeIdentity) {
              refusal = current.ok ? { ok: false, error: "forbidden", message: "The connector account changed." } : current
              throw new Error("OpenWork refused the call before it reached the provider.")
            }
          }
          const result = check(tools)
          if (!result.ok) {
            refusal = result
            throw new Error("OpenWork refused the call before it reached the provider.")
          }
          if (preapprovedRead) {
            const current = await withRequestReads(async () => {
              const liveMember = await preapprovedRead.resolveMember()
              return prepareExternalCapability({ ...input, bindWriteCredential: Boolean(preapprovedRead.approvalFor),
                member: liveMember?.orgMembershipId === input.member?.orgMembershipId ? liveMember : null })
            })
            if (!current.ok || current.writeIdentity !== writeIdentity || current.connection.url !== connection.url || current.connection.authType !== connection.authType ||
              current.connection.credentialMode !== connection.credentialMode || current.member?.orgMembershipId !== member?.orgMembershipId) {
              refusal = current.ok ? { ok: false, error: "forbidden", message: "The connector changed before dispatch." } : current
              throw new Error("OpenWork refused the call before it reached the provider.")
            }
          }
          const blocked = await (cloudWrite || preapprovedRead ? withRequestReads(() => permissionRefusal(result.tool)) : permissionRefusal(result.tool))
          if (blocked) {
            refusal = blocked
            throw new Error("OpenWork refused the call before it reached the provider.")
          }
          if (dm && input.threadRun && member) {
            const { slackRunOrigin } = await import("../slack-assistant/desktop-handoff.js")
            const origin = await slackRunOrigin(input.threadRun)
            if (origin) {
              const { checkFixedWindowRateLimit } = await import("../utils/rate-limit.js")
              const message = await claimThreadDm(origin.event, connection.id, dm, async (key) =>
                await checkFixedWindowRateLimit(key, 1, 86_400_000, Date.now()) === null)
              if (message) {
                refusal = { ok: false, error: "policy_blocked", message, sameArgumentsRetryable: false }
                throw new Error("Slack DM withheld before dispatch.")
              }
            }
          }
          if (cloudWrite || preapprovedRead) deadline.signal.throwIfAborted()
          if (cloudWrite) cloudWriteArmed = true
          passed(result)
        },
      })
      providerCall.catch(failed)
      try {
        checked = await checking
      } catch (error) {
        if (refusal) return refusal
        throw error
      }
    } else {
      const listTools = () => listExternalMcpTools(connection, redirectUri, member, undefined, deadline)
      const agentMember = personalAgentExecution(input.scopes) === undefined ? null : input.member
      let result = check(await (agentMember ? listTools() : cachedExternalToolCatalog(catalogKey, listTools)))
      if (!agentMember && !result.ok && result.error === "unknown_capability") {
        forgetExternalToolCatalog(catalogKey)
        result = check(await cachedExternalToolCatalog(catalogKey, listTools))
      }
      if (!result.ok) return result
      checked = result
      const refusal = await permissionRefusal(checked.tool)
      if (refusal) return refusal
      providerCall = callExternalMcpTool({
        connection,
        redirectUri,
        toolName: input.toolName,
        args: forwardedArguments,
        member,
        lifecycleDeadline: deadline,
      })
    }
    const { tool, schemaWarnings } = checked
    const validation = cloudWrite ? null : validateExternalMcpToolArguments(tool.inputSchema, input.args)
    if (validation && !validation.ok && validation.error === "invalid_arguments") {
      schemaWarnings.push({
        code: "arguments_schema_mismatch",
        message: "The arguments do not match the provider's advertised inputSchema, but OpenWork still forwarded the call because the provider may accept them.",
        issues: validation.issues,
        suggestedAction: "If the provider call failed, correct the listed issues and retry with changed arguments. Do not retry solely because of this warning when the provider call succeeded.",
      })
    } else if (validation && !validation.ok) {
      schemaWarnings.push({
        code: "arguments_schema_unavailable",
        message: validation.message,
        suggestedAction: "Use the provider result as the source of truth. If the call failed, the provider administrator may need to repair the advertised inputSchema.",
      })
    }

    schemaGuidance = advisorySchemaGuidance(schemaWarnings)
    const result = await providerCall
    const resourceUri = externalMcpAppResourceUri(tool)
    return {
      ok: true,
      result,
      ...(schemaGuidance ? { schemaGuidance } : {}),
      ...(resourceUri
        ? {
            mcpApp: {
              connectionId: connection.id,
              toolName: tool.name,
              resourceUri,
              arguments: forwardedArguments,
            },
          }
        : {}),
    }
  } catch (error) {
    forgetExternalToolCatalog(catalogKey)
    if (cloudWrite) return cloudWriteArmed
      ? { ok: false, error: "outcome_unknown", message: "The connector may have acted. Check it before trying again." }
      : { ok: false, error: "connection_failed", message: "The connector could not verify this action." }
    const message = upstreamErrorMessage(error)
    const authErrorCode = externalMcpAuthErrorCode(error, message)
    if (error instanceof ExternalMcpDiagnosticError) {
      const diagnostic = error.diagnostic.code === "MCP_PROVIDER_AUTH_REQUIRED"
        ? providerAuthorizationDiagnosticForConnection({ diagnostic: error.diagnostic, connectionUrl: connection.url })
        : error.diagnostic
      const log = externalMcpDiagnosticForLog(error, error.diagnostic.referenceId, "MCP_TOOL_EXECUTION")
      console.error("external_mcp_capability_execute_failed", {
        connectionId: connection.id,
        organizationId: connection.organizationId,
        connectionEndpoint: safeExternalMcpEndpointForLog(connection.url),
        ...log,
        diagnostic,
      })
      if (diagnostic.code === "MCP_INVALID_PARAMS" || diagnostic.code === "MCP_PROVIDER_INVALID_PARAMS") {
        return invalidCapabilityArguments({
          capability: buildExternalCapabilityName(connection.id, input.toolName),
          schemaDigest: currentSchemaDigest ?? input.schemaDigest,
          diagnostic,
          schemaGuidance,
        })
      }
      if (diagnostic.code === "MCP_PROVIDER_AUTH_REQUIRED") {
        const resultMessage = diagnosticAgentMessage(diagnostic)
        return {
          ok: false,
          error: "needs_connection",
          message: resultMessage,
          ...diagnosticAgentFields(diagnostic),
          connectionStatus: providerAuthorizationConnectionStatus({
            connection,
            diagnostic,
            message: resultMessage,
          }),
          ...(schemaGuidance ? { schemaGuidance } : {}),
        }
      }
      const result: ExternalCapabilityFailure = {
        ok: false,
        error: diagnostic.phase === "PROVIDER_EXECUTION" || diagnostic.phase === "PROVIDER_AUTHORIZATION"
          ? "provider_error"
          : "connection_failed",
        message: authErrorCode && connection.authType === "apikey"
          ? `${diagnosticAgentMessage(diagnostic)} ${ASK_FOR_KEY_HINT}`
          : diagnosticAgentMessage(diagnostic),
        ...diagnosticAgentFields(diagnostic),
        ...(schemaGuidance ? { schemaGuidance } : {}),
        ...(authErrorCode
          ? {
              connectionStatus: buildExternalConnectionStatus({
                connection,
                state: "reauth_required",
                errorCode: authErrorCode,
                message,
                diagnostic,
              }),
            }
          : {}),
      }
      if (diagnostic.code === "MCP_REQUEST_TIMEOUT" || diagnostic.code === "MCP_LIFECYCLE_DEADLINE") return markConnectorFailure(result, "timeout")
      if (diagnostic.phase === "MCP_TOOL_DISCOVERY" && !authErrorCode) return markConnectorFailure(result, "catalog_error")
      return result
    }
    if (authErrorCode) {
      return {
        ok: false,
        error: "connection_failed",
        message: connection.authType === "apikey" ? `${message} ${ASK_FOR_KEY_HINT}` : message,
        ...(schemaGuidance ? { schemaGuidance } : {}),
        connectionStatus: buildExternalConnectionStatus({
          connection,
          state: "reauth_required",
          errorCode: authErrorCode,
          message,
        }),
      }
    }
    throw error
  }
}
