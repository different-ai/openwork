import { createHash } from "node:crypto"
import { observeSignInRegistration } from "../../mcp-registration/sign-in.js"
import { mcpRegistrationStatusByPreset } from "../../mcp-registration/status.js"
import type { Context, Hono } from "hono"
import { bodyLimit } from "hono/body-limit"
import { streamSSE } from "hono/streaming"
import { streamMcpDiscovery } from "./mcp-discovery-stream.js"
import { organizationFeatureEnabled } from "../../features.js"
import type { RequestIdVariables } from "hono/request-id"
import { describeRoute, type DescribeRouteOptions } from "hono-openapi"
import { z } from "zod"
import {
  discoverConnectionRequirements,
  manualOAuthEndpointsSchema,
  manualOAuthState,
  ENTERPRISE_MCP_REQUESTED_SCOPES_LIMIT,
  EnterpriseMcpOAuthContractError,
  selectRecoverableAuthorizationServerIssuer,
  validateMcpAuthorizationResponseIssuer,
} from "@openwork/mcp-enterprise-client"
import { and, eq, inArray, isNull, sql } from "@openwork-ee/den-db/drizzle"
import {
  ConnectedAccountTable,
  ConfigObjectTable,
  PluginConfigObjectTable,
  PluginTable,
  type ExternalMcpOAuthConfiguration,
  type ExternalMcpReadinessCheck,
  type ExternalMcpReadinessFailure,
  type ExternalMcpToolPolicy,
} from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId, type DenTypeId } from "@openwork-ee/utils/typeid"
import { attributeOAuthCallbackMember } from "../../audit/request-capture.js"
import { cache, type CachedOrgMember } from "../../cache.js"
import { latestConfigObjectVersions } from "../../config-object-versions.js"
import { db } from "../../db.js"
import { loadPermissionSubject, resolveMemberPermissions } from "../../permissions/resolve.js"
import { withPrimaryReads } from "../../read-routing.js"
import { requestReadFor } from "../../request-reads.js"
import { env } from "../../env.js"
import { recordWorkbotConnection } from "../../workbot/telemetry.js"
import { connectionRemovalLink, memberSignInLink } from "../../agent-links.js"
import { appLogger } from "../../observability/logger.js"
import { automaticOAuthSetupDenial, oauthScopeSelectionChanged } from "../../capability-sources/external-mcp-oauth-setup-guard.js"
import {
  jsonValidator,
  orgMemberRoute,
  orgPermissionRoute,
  paramValidator,
  publicRoute,
  queryValidator,
  resolveMemberTeamsMiddleware,
} from "../../middleware/index.js"
import { memberPermissionsForOrganizationContext } from "../../middleware/member-permissions.js"
import type { PermissionKey } from "@openwork/types/den/permissions"
import { forbiddenSchema, htmlResponse, invalidRequestSchema, jsonResponse, okSchema, unauthorizedSchema } from "../../openapi.js"
import { createOAuthStateToken, verifyOAuthStateToken } from "../../capability-sources/generic-oauth.js"
import { matchesLegacyExternalMcpOAuthStateIdentityBinding } from "../../capability-sources/external-mcp-oauth-state-identity.js"
import { externalMcpUrlCredentialProblems } from "../../capability-sources/external-mcp-url-credentials.js"
import {
  EXTERNAL_MCP_REQUEST_HEADERS_LIMIT,
  externalMcpRequestHeaderNames,
  resolveRequestHeaderUpdate,
  serializeExternalMcpRequestHeaders,
  validateExternalMcpRequestHeaders,
  withExternalMcpRequestHeaders,
} from "../../capability-sources/external-mcp-request-headers.js"
import {
  abandonLegacyExternalMcpAuth,
  abandonExternalMcpAuth,
  completeLegacyExternalMcpAuth,
  connectExternalMcp,
  completeExternalMcpAuth,
  inspectExternalMcpToolCall,
  listExternalMcpTools,
} from "../../capability-sources/external-mcp-client-runtime.js"
import {
  adoptRegisteredSharedExternalMcpOAuthCallback,
  confirmExternalMcpIssuerReview,
  createExternalMcpConnection,
  deleteExternalMcpConnection,
  disconnectExternalMcpConnection,
  disconnectExternalMcpMemberAccount,
  externalMcpIdentityBinding,
  isSdkRegisteredOAuthClient,
  getExternalMcpConnection,
  getExternalMcpConnectionByExternalKey,
  listActiveExternalMcpConnectionBindings,
  listDirectExternalMcpConnectionAccess,
  listDirectExternalMcpConnectionAccessByConnection,
  listExternalMcpConnections,
  listRetiredPluginOwnedExternalMcpConnectionIds,
  listVisibleExternalMcpConnections,
  markExternalMcpConnectionConnected,
  markExternalMcpOAuthIssuerReviewRequired,
  memberCanUseExternalMcpConnection,
  normalizeExternalMcpIdentityUrl,
  repairExternalMcpIssuerConfiguration,
  replaceExternalMcpConnectionAccess,
  setExternalMcpConnectionToolPolicy,
  setExternalMcpSharedApiKey,
  updateExternalMcpConnection,
  upsertConnectedAccountForExternalMcpIdentity,
  type ExternalMcpAccessInput,
  type ExternalMcpConnectionRow,
} from "../../capability-sources/external-mcp-connections.js"
import { normalizeEntraTenantId } from "../../capability-sources/oauth-tenant.js"
import { evaluateToolPolicy } from "../../capability-sources/external-mcp-tool-policy.js"
import { credentialPromptSchema, type CredentialPrompt } from "@openwork/types/den/credential-prompt"
import { openworkCloudMcpConnectionActionSchema } from "@openwork/types/den/mcp-connection-action"
import { credentialPromptResponseFields, mcpConnectionKeyPrompt, mcpConnectionMemberKeyPrompt, mcpConnectionSharedSwitchPrompt } from "../../credential-prompt.js"
import { usesMemberApiKey, validMemberApiKey } from "../../capability-sources/member-api-key.js"
import { buildExternalConnectionStatus, externalMcpAppResourceUri, memberCredentialGap, type ExternalConnectionStatus } from "../../mcp/external-capabilities.js"
import { EXECUTE_CAPABILITY_TOOL_NAME, SEARCH_CAPABILITIES_TOOL_NAME } from "../../mcp/search.js"
import { listNativeProviderUsableEntries } from "../../capability-sources/native-provider-connections.js"
import { getNativeOAuthProvider } from "../../capability-sources/provider-registry.js"
import { connectCallbackPage, connectConfirmationPage } from "../../capability-sources/oauth-callback-page.js"
import {
  OAUTH_CALLBACK_CONFIRMATION_PARAM,
  OAUTH_CALLBACK_OTHER_ACCOUNT_MESSAGE,
  checkOAuthCallbackStarter,
  createOAuthCallbackConfirmation,
  loadOAuthCallbackStarter,
  oauthCallbackConfirmationResponse,
  oauthCallbackSessionUserId,
} from "../../capability-sources/oauth-callback-starter.js"
import { workbotConnectReturn, workbotCallbackReturn } from "../../workbot/connect-return.js"
import { getConnectedAccount, getConnectedAccountsForListing, getOrgOAuthClient, getOrgOAuthClientFromPrimary, getOrgOAuthClients, upsertOrgOAuthClient, type ConnectedAccountRow, type OrgOAuthClientRow } from "../../capability-sources/oauth-credentials.js"
import { assertPublicUrl, createGuardedFetch, createRealmSafeFetch } from "../../capability-sources/url-guard.js"
import {
  externalMcpCallbackUrl,
  externalMcpCompatibleCallbackUrl,
  externalMcpClientMetadataUrl,
  externalMcpSharedCallbackUrl,
  externalMcpSharedCallbackUrlIfConfigured,
} from "../../capability-sources/external-mcp-oauth-contract.js"
import type { MemberTeamSummary } from "../../orgs.js"
import {
  externalMcpPresetForResponse,
  externalMcpPresetListResponseSchema,
  externalMcpPresetResponseSchema,
  externalMcpPresetsForCatalog,
} from "../../capability-sources/external-mcp-presets.js"
import {
  MAX_RESOLVE_QUERY_LENGTH,
  classifyResolveQuery,
  discoveryQualifiesAsMcp,
  matchPresetForQuery,
  resolveCandidateUrls,
  suggestConnectionName,
} from "../../capability-sources/external-mcp-resolve.js"
import {
  externalMcpOAuthConfigurationDefaults,
  externalMcpPresetOAuthClient,
  pluginMcpRequiresPreRegisteredOAuthClient,
  requiredPluginMcpAuthType,
  existingPluginMcpAuthTypeCompatible,
  matchExternalMcpPresetForUrl,
} from "../../capability-sources/external-mcp-auth-policy.js"
import {
  EXTERNAL_MCP_DIAGNOSTIC_PHASES,
  externalMcpDiagnosticForLog,
  externalMcpDiagnosticForResponse,
  externalMcpOAuthCallbackError,
  externalMcpProviderSettingsLink,
  safeExternalMcpEndpointForLog,
  type ExternalMcpDiagnostic,
} from "../../capability-sources/external-mcp-diagnostics.js"
import {
  diagnoseExternalMcpToolCall,
  externalMcpToolCallInspectionForError,
} from "../../capability-sources/external-mcp-tool-inspection.js"
import { ensureFreshPrivilegedSession } from "../../privileged-session.js"
import { captureConnectorAdded, captureProductEvent, connectorForAnalytics } from "../../product-analytics.js"
import { resolvePluginArchPluginRoles, type PluginArchActorContext } from "./plugin-system/access.js"
import {
  hasPermission,
  idParamSchema,
  orgAccessFailureStatus,
  permissionDeniedResponse,
  permissionFailureHeaders,
  requirePermission,
} from "./shared.js"
import type { OrgRouteVariables } from "./shared.js"
import { beginNativeProviderConnect } from "./oauth-providers.js"
import { createExternalMcpLifecycleDeadline } from "../../capability-sources/external-mcp-client.js"
import {
  READINESS_FAILURE_REASONS,
  failedReadinessFields,
  promoteMemberReadiness,
  readinessFailureForDiagnostic,
  readinessFingerprint,
  recordFailedConnectAttempt,
  rotateReadinessCredentialBinding,
  saveReadinessCheck,
  storedOrganizationReadiness,
  visibleReadiness,
} from "../../capability-sources/external-mcp-readiness.js"
import type { VisibleReadiness } from "../../capability-sources/external-mcp-readiness-identity.js"
import { sandboxConnectionToolCatalog } from "../../sandbox-connection-catalog.js"

const connectionParamsSchema = idParamSchema("connectionId", "externalMcpConnection")
const logger = appLogger.child({ component: "mcp_connections" })

const PROXY_GATEWAY_TOOL_NAMES = new Set([SEARCH_CAPABILITIES_TOOL_NAME, EXECUTE_CAPABILITY_TOOL_NAME])

const CONNECT_MCP_APP_HOST_NAME_PREFIX = "openwork-app-host-connect-"

export function connectMcpAppHostServerName(connectionId: string): string {
  const digest = createHash("sha256").update(connectionId).digest("hex").slice(0, 12)
  return `${CONNECT_MCP_APP_HOST_NAME_PREFIX}${digest}`
}

export function projectedMcpToolName(serverName: string, toolName: string): string {
  const sanitize = (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, "_")
  return `${sanitize(serverName)}_${sanitize(toolName)}`
}

export function mcpToolVisibleToApp(tool: { _meta?: unknown }): boolean {
  const meta = isRecord(tool._meta) ? tool._meta : {}
  const ui = isRecord(meta.ui) ? meta.ui : {}
  if (ui.visibility === undefined) return true
  return Array.isArray(ui.visibility)
    && ui.visibility.every((entry) => entry === "model" || entry === "app")
    && ui.visibility.includes("app")
}

export function mcpToolRequiresInput(tool: { inputSchema?: unknown }): boolean {
  return mcpToolRequiredInputKeys(tool).length > 0
}

export function mcpToolRequiredInputKeys(tool: { inputSchema?: unknown }): string[] {
  const schema: unknown = tool.inputSchema
  if (!isRecord(schema) || !Array.isArray(schema.required)) return []
  return schema.required.filter((key): key is string => typeof key === "string" && key.length > 0)
}
const MANUAL_MCP_TOOL_REQUEST_MAX_BYTES = 1024 * 1024
const externalMcpDiscoveryFetch = env.allowPrivateMcpUrls ? createRealmSafeFetch() : createGuardedFetch()

const MCP_RESOLVE_PROBE_TIMEOUT_MS = 8_000

const accessInputSchema = z.object({
  orgWide: z.boolean().optional().default(false),
  memberIds: z.array(z.string().trim().min(1)).max(200).optional().default([]),
  teamIds: z.array(z.string().trim().min(1)).max(200).optional().default([]),
}).meta({ ref: "ExternalMcpConnectionAccessInput" })

const externalKeySchema = z.string()
  .regex(/^[a-z0-9][a-z0-9._-]{0,127}$/)
  .meta({ description: "Client-chosen stable identifier, unique per organization. Immutable." })

const externalKeyParamsSchema = z.object({
  externalKey: externalKeySchema,
})

const externalMcpUrlSchema = z.string().trim().url().max(2048).superRefine((value, context) => {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    context.addIssue({ code: "custom", message: "MCP URLs must use HTTP or HTTPS." })
  }
  if (url.protocol === "http:" && !env.allowPrivateMcpUrls) {
    context.addIssue({ code: "custom", message: "Hosted MCP connections must use HTTPS." })
  }
  if (url.hash) {
    context.addIssue({ code: "custom", message: "MCP URLs must not contain a fragment." })
  }
  for (const message of externalMcpUrlCredentialProblems(value)) context.addIssue({ code: "custom", message })
})

const requestHeaderNameSchema = z.string().trim().min(1).max(256)
const requestHeaderValueSchema = z.string().min(1).max(8192)
const requestHeadersInputSchema = z.array(z.object({
  name: requestHeaderNameSchema,
  value: requestHeaderValueSchema,
})).max(EXTERNAL_MCP_REQUEST_HEADERS_LIMIT)
const requestHeadersUpdateSchema = z.array(z.object({
  name: requestHeaderNameSchema,
  value: requestHeaderValueSchema.optional(),
})).max(EXTERNAL_MCP_REQUEST_HEADERS_LIMIT)

const discoverConnectionBodySchema = z.object({
  url: externalMcpUrlSchema,
  requestHeaders: requestHeadersInputSchema.optional()
    .describe("Sent only to the MCP server URL itself during discovery, never to sign-in or metadata addresses. Not stored."),
}).meta({ ref: "ExternalMcpRequirementsDiscoveryInput" })

const requirementsDiscoveryResponseSchema = z.object({
  publishedSignInAddresses: z.array(manualOAuthEndpointsSchema.extend({ advertisedIssuer: z.string(), metadataIssuer: z.string() })).optional().describe("Settings-view-only unverified suggestions; never applied until an administrator saves manual sign-in settings."),
  status: z.enum(["ready", "manual_action_required", "unsupported", "unreachable"]),
  server: z.object({
    url: z.string(),
    protocolVersion: z.string().optional(),
    initialize: z.enum(["succeeded", "authentication_required", "failed"]),
  }),
  authentication: z.object({
    kind: z.enum(["none", "oauth", "manual_bearer", "unknown"]),
    resource: z.string().optional(),
    protectedResourceMetadataUrl: z.string().optional(),
    authorizationServers: z.array(z.object({
      issuer: z.string(),
      authorizationEndpoint: z.string().optional(),
      tokenEndpoint: z.string().optional(),
      registrationEndpoint: z.string().optional(),
      clientIdMetadataDocumentSupported: z.boolean(),
      scopesSupported: z.array(z.string()).optional(),
      grantTypesSupported: z.array(z.string()).optional(),
      codeChallengeMethodsSupported: z.array(z.string()).optional(),
      tokenEndpointAuthMethodsSupported: z.array(z.string()).optional(),
    })),
    requiredScopes: z.array(z.string()),
    resourceScopesSupported: z.array(z.string()).optional().describe("Protected-resource scope advertisement, separate from the authentication challenge's required scopes."),
    recommendedScopes: z.array(z.string()),
    refreshSupport: z.enum(["supported", "not_advertised", "unknown"]),
    availableRegistrationMethods: z.array(z.enum(["pre_registered", "client_metadata", "dynamic"])),
    recommendedRegistrationMethod: z.enum(["client_metadata", "dynamic", "pre_registered"]),
  }),
  tools: z.object({
    visibility: z.enum(["available_without_auth", "requires_auth", "unavailable"]),
    count: z.number().int().nonnegative().optional(),
    items: z.array(z.object({
      name: z.string(),
      readOnlyHint: z.boolean().optional(),
      destructiveHint: z.boolean().optional(),
      openWorldHint: z.boolean().optional(),
    })).optional(),
  }),
  manualRequirements: z.array(z.object({
    code: z.string(),
    label: z.string(),
    reason: z.string(),
    required: z.boolean(),
  })),
  warnings: z.array(z.object({ code: z.string(), message: z.string() })),
}).meta({ ref: "ExternalMcpRequirementsDiscovery" })

function requirementsForCaller(requirements: Awaited<ReturnType<typeof discoverConnectionRequirements>>, canViewSettings: boolean) {
  if (canViewSettings) return requirements
  const { publishedSignInAddresses: _published, ...memberRequirements } = requirements
  return memberRequirements
}

const requirementsDiscoveryFailedSchema = z.object({
  error: z.literal("requirements_discovery_failed"),
  message: z.string(),
}).meta({ ref: "ExternalMcpRequirementsDiscoveryFailedError" })

const issuerReviewBodySchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("preview") }),
  z.object({
    action: z.literal("confirm"),
    expectedUpdatedAt: z.string().datetime(),
    authorizationServerIssuer: z.string().trim().url(),
  }),
]).meta({ ref: "ExternalMcpIssuerReviewInput" })

const issuerReviewResponseSchema = z.object({
  currentIssuer: z.string().nullable(),
  advertisedIssuers: z.array(z.string()),
  reviewRequired: z.boolean(),
  issuerChanged: z.boolean().optional(),
  reconnectionRequired: z.boolean().optional(),
  updatedAt: z.string().datetime().optional(),
}).meta({ ref: "ExternalMcpIssuerReviewResponse" })

const clientMetadataResponseSchema = z.object({
  client_id: z.string(),
  client_name: z.literal("OpenWork"),
  application_type: z.literal("web"),
  redirect_uris: z.array(z.string()).length(1),
  grant_types: z.tuple([z.literal("authorization_code"), z.literal("refresh_token")]),
  response_types: z.tuple([z.literal("code")]),
  token_endpoint_auth_method: z.literal("none"),
}).meta({ ref: "ExternalMcpClientMetadata" })

const REQUEST_SELECTED_SCOPES_ONLY_DESCRIPTION = "When true, sign-in asks for requestedScopes alone, leaving out any others the server's sign-in challenge names. Needs at least one requested scope. People who already signed in keep their current access until they sign in again."
const REQUEST_SELECTED_SCOPES_ONLY_NEEDS_SCOPES = "List the scopes to request before asking for only those."

const createExternalConnectionBodySchema = z.object({
  kind: z.literal("external_mcp").optional(),
  name: z.string().trim().min(1).max(255),
  externalKey: externalKeySchema.optional(),
  url: externalMcpUrlSchema,
  authType: z.enum(["oauth", "apikey", "none"]),
  credentialMode: z.enum(["shared", "per_member"]).optional().default("shared"),
  exposeDirectly: z.boolean().optional().default(false),
  apiKey: z.string().trim().min(1).max(4096).optional(),
  apiKeyAuthScheme: z.enum(["bearer", "token"]).optional(),
  requestHeaders: requestHeadersInputSchema.optional()
    .describe("Sent with every request to the MCP server alongside OpenWork's own sign-in. Values are stored encrypted and never returned. Up to four."),
  oauthClient: z.object({
    clientId: z.string().trim().min(1).max(512),
    clientSecret: z.string().trim().min(1).max(4096).optional(),
    tokenEndpointAuthMethod: z.enum(["client_secret_basic", "client_secret_post"]).optional(),
  }).optional(),
  manualOAuthEndpoints: manualOAuthEndpointsSchema.nullable().optional().describe("Administrator-pinned authorization and token URLs. Both required; null restores strict discovery. Changing them clears saved sign-ins."),
  authorizationServerIssuer: z.string().trim().url().max(2048).nullable().optional(),
  requestedScopes: z.array(z.string().trim().min(1).max(255)).max(ENTERPRISE_MCP_REQUESTED_SCOPES_LIMIT).optional(),
  requestSelectedScopesOnly: z.boolean().optional().describe(REQUEST_SELECTED_SCOPES_ONLY_DESCRIPTION),
  access: accessInputSchema.optional().default({ orgWide: true, memberIds: [], teamIds: [] }),
})

const upsertExternalConnectionBodySchema = createExternalConnectionBodySchema
  .omit({ externalKey: true })
  .meta({ ref: "ExternalMcpConnectionByKeyUpsertInput" })

const createNativeProviderConnectionBodySchema = z.object({
  kind: z.literal("native_provider"),
  nativeProviderKey: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(255),
  oauthClient: z.object({
    clientId: z.string().trim().min(1).max(512),
    clientSecret: z.string().trim().min(1).max(4096).optional(),
    features: z.array(z.string().trim().min(1).max(128)).optional(),
  }),
})

const createConnectionBodySchema = z.union([
  createNativeProviderConnectionBodySchema,
  createExternalConnectionBodySchema,
])

const updateConnectionBodySchema = z.object({
  expectedUpdatedAt: z.string().datetime(),
  name: z.string().trim().min(1).max(255),
  url: externalMcpUrlSchema,
  authType: z.enum(["oauth", "apikey", "none"]),
  credentialMode: z.enum(["shared", "per_member"]),
  exposeDirectly: z.boolean().optional(),
  apiKey: z.string().trim().min(1).max(4096).optional(),
  apiKeyAuthScheme: z.enum(["bearer", "token"]).optional(),
  requestHeaders: requestHeadersUpdateSchema.optional()
    .describe("Omitted keeps the stored headers. An array replaces them; an entry without value keeps the stored value of the header with that name. An empty array removes them all. Values are never returned."),
  oauthClient: z.object({
    clientId: z.string().trim().min(1).max(512),
    clientSecret: z.string().trim().min(1).max(4096).optional(),
    tokenEndpointAuthMethod: z.enum(["client_secret_basic", "client_secret_post"]).optional(),
  }).optional(),
  manualOAuthEndpoints: manualOAuthEndpointsSchema.nullable().optional().describe("Administrator-pinned authorization and token URLs. Both required; null restores strict discovery. Changing them clears saved sign-ins."),
  authorizationServerIssuer: z.string().trim().url().max(2048).nullable().optional(),
  requestedScopes: z.array(z.string().trim().min(1).max(255)).max(ENTERPRISE_MCP_REQUESTED_SCOPES_LIMIT).optional(),
  requestSelectedScopesOnly: z.boolean().optional().describe(`${REQUEST_SELECTED_SCOPES_ONLY_DESCRIPTION} Omitted keeps the stored value.`),
  access: accessInputSchema,
})

const replaceAccessBodySchema = z.object({
  access: accessInputSchema,
})

const connectionNotFoundSchema = z.object({
  error: z.literal("connection_not_found"),
  message: z.string(),
}).meta({ ref: "ExternalMcpConnectionNotFoundError" })

const connectionConflictSchema = z.object({
  error: z.literal("connection_conflict"),
  message: z.string(),
}).meta({ ref: "ExternalMcpConnectionConflictError" })

const externalKeyExistsSchema = z.object({
  error: z.literal("external_key_exists"),
  message: z.string(),
}).meta({ ref: "ExternalMcpConnectionExternalKeyExistsError" })

const marketplaceManagedSchema = z.object({
  error: z.literal("marketplace_managed"),
  message: z.string(),
}).meta({ ref: "ExternalMcpConnectionMarketplaceManagedError" })

const connectionUpdateConflictSchema = z.union([
  connectionConflictSchema,
  marketplaceManagedSchema,
]).meta({ ref: "ExternalMcpConnectionUpdateConflictError" })

const accessSummarySchema = z.object({
  orgWide: z.boolean(),
  memberIds: z.array(z.string()),
  teamIds: z.array(z.string()),
}).meta({ ref: "ExternalMcpConnectionAccessSummary" })

const requiredBySchema = z.object({
  pluginId: z.string(),
  name: z.string(),
}).meta({ ref: "ExternalMcpConnectionRequiredBy" })

const connectionReadinessSchema = z.object({
  status: z.enum(["ready", "could_not_verify"]),
  checkedAt: z.string().datetime(),
  lastSuccessfulAt: z.string().datetime().nullable(),
  reason: z.string().nullable(),
  failure: z.enum(["sign_in_required", "sign_in_rejected", "setup_required", "provider_setup_required", "unavailable", "timed_out", "settings_changed", "tools_unreadable"]).nullable().optional()
    .describe("Why the check did not pass. sign_in_* means a person must sign in again; provider_setup_required means a setting in the service's own app must change first; the others are not sign-in problems. Null when Ready or for checks recorded before this field existed. Also set when the caller's last sign-in came back to Den but did not connect."),
  referenceId: z.string().optional()
    .describe("Diagnostic reference of the failed check or sign-in, for support."),
  providerSettingsUrl: z.string().url().optional()
    .describe("A validated link to the service's settings page where the named setting is changed. Only with provider_setup_required."),
}).meta({ ref: "ExternalMcpConnectionReadiness" })

const READINESS_CHECK_BATCH_LIMIT = 50

const readinessChecksBodySchema = z.object({
  connectionIds: z.array(z.string().min(1).max(64)).min(1).max(READINESS_CHECK_BATCH_LIMIT),
}).meta({ ref: "ExternalMcpReadinessChecksRequest" })

const readinessChecksResponseSchema = z.object({
  results: z.array(z.object({
    connectionId: z.string(),
    outcome: z.enum(["copied_from_member", "checked", "already_checked", "not_checkable", "not_found"])
      .describe("copied_from_member: a member's Ready check was copied to the connector. checked: a check ran and was recorded (Ready or not). not_checkable: nobody with a working sign-in has checked it and the caller cannot check it themselves."),
  })),
}).meta({ ref: "ExternalMcpReadinessChecksResponse" })

const connectionResponseSchema = z.object({
  readiness: connectionReadinessSchema.nullable().optional()
    .describe("The calling member's own last check. Null means never checked for them (or the settings or their sign-in changed since)."),
  organizationReadiness: connectionReadinessSchema.nullable().optional()
    .describe("scope=manageable only. Whether the connector itself works: for shared connections the shared credential's check; for per-member connections the latest Ready check any member recorded for the current settings, otherwise the caller's own check. Null means nobody has checked it yet."),
  id: z.string(),
  name: z.string(),
  externalKey: z.string().nullable(),
  url: z.string(),
  authType: z.enum(["oauth", "apikey", "none"]),
  credentialMode: z.enum(["shared", "per_member"]),
  apiKeyAuthScheme: z.enum(["bearer", "token"]),
  requestHeaderNames: z.array(z.string()),
  exposeDirectly: z.boolean(),
  connected: z.boolean(),
  connectedAt: z.string().datetime().nullable(),
  connectedMemberIds: z.array(z.string()).optional(),
  toolPolicySummary: z.object({
    allDisabled: z.boolean(),
    disabledToolCount: z.number().int().nonnegative(),
  }).optional(),
  createdByName: z.string().nullable().optional(),
  createdByYou: z.boolean().optional(),
  createdByOrgMembershipId: z.string().nullable().optional(),
  canRemove: z.boolean().optional(),
  createdAt: z.string().datetime().optional(),
  updatedAt: z.string().datetime().optional(),
  connectedForMe: z.boolean(),
  reauthorizeSupported: z.boolean().describe("Starting a sign-in never clears or reuses the saved one."),
  needsReconnect: z.boolean().optional(),
  credentialHealth: z.enum(["unknown", "ready", "reconnect_required"]).optional(),
  credentialHealthReason: z.enum([
    "authorization_rejected",
    "credential_expired",
    "post_authorization_validation_failed",
  ]).nullable().optional(),
  credentialHealthCheckedAt: z.string().datetime().nullable().optional(),
  issuerReviewRequired: z.boolean().optional(),
  reconnectActionOwner: z.enum(["member", "organization_admin"]).nullable().optional(),
  missingFeatures: z.array(z.string()).optional(),
  externalAccountId: z.string().nullable().optional(),
  grantedScopes: z.array(z.string()).optional(),
  tenantId: z.string().nullable().optional(),
  requiredBy: z.array(requiredBySchema),
  identityManagedBy: z.array(requiredBySchema).optional(),
  requiredAuthType: z.enum(["oauth", "apikey", "none"]).nullable().optional(),
  authPolicyConfirmed: z.boolean().optional(),
  authTypeMismatch: z.boolean().optional(),
  oauthClientConfigured: z.boolean().optional(),
  oauthClientRequired: z.boolean().optional(),
  setupRequired: z.boolean().optional(),
  access: accessSummarySchema.nullable(),
  oauthClientId: z.string().nullable().optional(),
  oauthClientHasSecret: z.boolean().optional().describe("Whether a client secret is configured. Only returned with explicit connection-settings view permission; never the secret itself."),
  manualOAuthEndpoints: manualOAuthEndpointsSchema.nullable().optional().describe("Only returned with explicit connection-settings view permission; omitted from usable member listings, including for the connection creator."),
  oauthCallbackUrl: z.string().nullable().optional(),
  oauthSharedCallbackUrl: z.string().nullable().optional(),
  oauthClientMetadataUrl: z.string().nullable().optional(),
  oauthCallbackMode: z.enum(["shared-v1", "isolated-v1", "legacy-v1"]).nullable().optional(),
  oauthRegistrationSource: z.enum(["pre-registered", "client-metadata", "dynamic"]).nullable().optional(),
  authorizationServerIssuer: z.string().nullable().optional(),
  requestedScopes: z.array(z.string()).optional(),
  requestSelectedScopesOnly: z.boolean().optional().describe("Whether sign-in asks for requestedScopes alone, leaving out any others the server's sign-in challenge names."),
}).meta({ ref: "ExternalMcpConnectionResponse" })

const connectionDeleteByKeyResponseSchema = z.object({
  ok: z.literal(true),
  deleted: z.boolean(),
}).meta({ ref: "ExternalMcpConnectionDeleteByKeyResponse" })

type AgentDescribeRouteOptions = DescribeRouteOptions & { "x-mcp": true; "x-mcp-search-aliases": string[] }
const describeAgentRoute = (options: AgentDescribeRouteOptions) => describeRoute(options)

const removalRequestBodySchema = z.object({
  expectedName: z.string().trim().min(1).max(255).describe("The connection's exact name, as getMcpConnections lists it. Nothing is prepared when it does not match."),
  detachFromPlugins: z.boolean().optional().describe("The user agreed it may be removed from plugins that need it. Send true only after telling the user which plugins use it."),
}).strict().meta({ ref: "ExternalMcpConnectionRemovalRequestBody" })

const removalRequestResponseSchema = z.object({
  status: z.literal("confirmation_required"),
  connection: z.object({ id: z.string(), name: z.string(), url: z.string() }),
  requiredBy: z.array(requiredBySchema),
  handoff: z.object({
    action: z.literal("open_link"),
    url: z.string(),
    instructions: z.string(),
  }),
}).meta({ ref: "ExternalMcpConnectionRemovalRequestResponse" })

const removeConnectionConflictSchema = z.object({
  error: z.enum(["connection_name_mismatch", "connection_in_use"]),
  message: z.string(),
  connection: z.object({ id: z.string(), name: z.string() }),
  requiredBy: z.array(requiredBySchema).optional(),
}).meta({ ref: "ExternalMcpConnectionRemovalConflict" })

const connectionListResponseSchema = z.object({
  connections: z.array(connectionResponseSchema),
}).meta({ ref: "ExternalMcpConnectionListResponse" })

const connectionToolAnnotationsSchema = z.object({
  title: z.string().optional(),
  readOnlyHint: z.boolean().optional(),
  destructiveHint: z.boolean().optional(),
  idempotentHint: z.boolean().optional(),
  openWorldHint: z.boolean().optional(),
}).meta({ ref: "ExternalMcpConnectionToolAnnotations" })

const connectionToolSchema = z.object({
  name: z.string(),
  title: z.string().optional(),
  description: z.string().optional(),
  inputSchema: z.record(z.string(), z.unknown()),
  outputSchema: z.record(z.string(), z.unknown()).optional(),
  annotations: connectionToolAnnotationsSchema.optional(),
}).meta({ ref: "ExternalMcpConnectionTool" })

const connectionToolPolicySchema = z.object({
  allDisabled: z.boolean(),
  disabledTools: z.array(z.string()),
  updatedBy: z.string().nullable(),
  updatedAt: z.string().datetime().nullable(),
}).meta({ ref: "ExternalMcpConnectionToolPolicy" })

const connectionToolPolicyInputSchema = z.object({
  allDisabled: z.boolean(),
  disabledTools: z.array(z.string().trim().min(1).max(255)).max(500),
}).meta({ ref: "ExternalMcpConnectionToolPolicyInput" })

const connectionToolPolicyResponseSchema = z.object({
  policy: connectionToolPolicySchema,
}).meta({ ref: "ExternalMcpConnectionToolPolicyResponse" })

const connectionToolListQuerySchema = z.object({
  fallback: z.literal("catalog").optional(),
})

const connectionToolListResponseSchema = z.object({
  tools: z.array(connectionToolSchema),
  policy: connectionToolPolicySchema,
  source: z.enum(["live", "catalog"]).optional(),
}).meta({ ref: "ExternalMcpConnectionToolListResponse" })

const connectionToolListBadRequestSchema = invalidRequestSchema.extend({
  details: invalidRequestSchema.shape.details.optional(),
}).meta({ ref: "ExternalMcpConnectionToolListBadRequest" })

const connectionMcpAppSchema = z.object({
  serverName: z.string(),
  connectionId: z.string(),
  toolName: z.string(),
  projectedToolName: z.string(),
  resourceUri: z.string(),
  title: z.string().nullable(),
  description: z.string().nullable(),
  requiresInput: z.boolean(),
  requiredInputKeys: z.array(z.string()),
  requiresApproval: z.boolean(),
}).meta({ ref: "ExternalMcpConnectionMcpApp" })

const connectionMcpAppListResponseSchema = z.object({
  apps: z.array(connectionMcpAppSchema),
}).meta({ ref: "ExternalMcpConnectionMcpAppListResponse" })

const runConnectionToolBodySchema = z.object({
  toolName: z.string().trim().min(1).max(255),
  arguments: z.record(z.string(), z.unknown()),
}).meta({ ref: "ExternalMcpConnectionToolRunInput" })

const connectionToolInspectionHeaderSchema = z.object({
  name: z.string(),
  value: z.string(),
  redacted: z.boolean(),
}).meta({ ref: "ExternalMcpConnectionToolInspectionHeader" })

const connectionToolInspectionBodySchema = z.object({
  text: z.string(),
  bytes: z.number().int().nonnegative(),
  truncated: z.boolean(),
  unavailable: z.boolean().optional(),
}).meta({ ref: "ExternalMcpConnectionToolInspectionBody" })

const connectionToolInspectionRequestSchema = z.object({
  method: z.string(),
  url: z.string(),
  startedAt: z.string().datetime(),
  headers: z.array(connectionToolInspectionHeaderSchema),
  body: connectionToolInspectionBodySchema,
}).meta({ ref: "ExternalMcpConnectionToolInspectionRequest" })

const connectionToolInspectionResponseSchema = z.object({
  status: z.number().int().min(100).max(599),
  statusText: z.string(),
  durationMs: z.number().nonnegative(),
  headers: z.array(connectionToolInspectionHeaderSchema),
  body: connectionToolInspectionBodySchema,
}).meta({ ref: "ExternalMcpConnectionToolInspectionResponse" })

const connectionToolInspectionDiagnosisSchema = z.object({
  status: z.enum(["succeeded", "failed"]),
  layer: z.enum(["openwork", "network", "mcp_connection", "remote_http", "mcp_tool"]),
  summary: z.string(),
}).meta({ ref: "ExternalMcpConnectionToolInspectionDiagnosis" })

const connectionToolInspectionSchema = z.object({
  request: connectionToolInspectionRequestSchema.optional(),
  response: connectionToolInspectionResponseSchema.optional(),
  diagnosis: connectionToolInspectionDiagnosisSchema,
}).meta({ ref: "ExternalMcpConnectionToolInspection" })

const connectionToolRunResponseSchema = z.object({
  referenceId: z.string(),
  durationMs: z.number().nonnegative(),
  result: z.unknown(),
  inspection: connectionToolInspectionSchema,
}).meta({ ref: "ExternalMcpConnectionToolRunResponse" })

const connectionNotReadySchema = z.object({
  error: z.literal("connection_not_ready"),
  message: z.string(),
  connectionStatus: openworkCloudMcpConnectionActionSchema.extend({
    message: z.string(),
    action: openworkCloudMcpConnectionActionSchema.shape.action.extend({
      label: z.string(),
      url: z.string().url().optional(),
    }),
  }).optional(),
}).meta({ ref: "ExternalMcpConnectionNotReadyError" })

const connectionToolPolicyBlockedSchema = z.object({
  error: z.literal("policy_blocked"),
  message: z.string(),
  disabledBy: z.string().nullable(),
  disabledAt: z.string().datetime().nullable(),
}).meta({ ref: "ExternalMcpConnectionToolPolicyBlockedError" })

const connectionToolRunForbiddenSchema = z.union([
  forbiddenSchema,
  connectionToolPolicyBlockedSchema,
]).meta({ ref: "ExternalMcpConnectionToolRunForbiddenError" })

const connectionCreatedResponseSchema = connectionResponseSchema.extend({
  links: z.object({
    yourConnections: z.string(),
    signIn: z.string().describe("Browser link where the person signs in to this connection. Give it to the user when you cannot show a sign-in card."),
    oauthCallback: z.string(),
  }),
  credentialPrompt: credentialPromptSchema.optional(),
  nextStep: z.string().optional(),
}).meta({ ref: "ExternalMcpConnectionCreatedResponse" })

const connectionUpdatedResponseSchema = connectionResponseSchema.extend({
  updatedAt: z.string().datetime(),
  identityManagedBy: z.array(requiredBySchema),
  identityChanged: z.boolean(),
  reconnectionRequired: z.boolean(),
  credentialPrompt: credentialPromptSchema.optional(),
  nextStep: z.string().optional(),
}).meta({ ref: "ExternalMcpConnectionUpdatedResponse" })

const credentialPromptRequestBodySchema = z.object({
  scope: z.enum(["shared", "personal"]).optional(),
}).strict()

const credentialPromptRequestResponseSchema = z.object({
  connectionId: z.string(),
  scope: z.enum(["shared", "personal"]),
  credentialPrompt: credentialPromptSchema,
  nextStep: z.string(),
}).meta({ ref: "ExternalMcpConnectionCredentialPromptResponse" })

function memberConnectLinks(connection: ExternalMcpConnectionRow) {
  const yourConnections = new URL("/dashboard/your-connections", env.betterAuthUrl)
  yourConnections.searchParams.set("connectionId", connection.id)
  return {
    yourConnections: yourConnections.toString(),
    signIn: memberSignInLink(connection),
    oauthCallback: connection.kind === "native_provider" && connection.nativeProviderKey
      ? nativeProviderCallbackUrl(connection.nativeProviderKey)
      : callbackRedirectUriWithClient(connection, null),
  }
}

function nativeProviderCallbackUrl(nativeProviderKey: string) {
  const baseUrl = env.apiPublicUrl ?? env.betterAuthUrl
  return new URL(`/v1/oauth-providers/${encodeURIComponent(nativeProviderKey)}/connect/callback`, baseUrl).toString()
}

export function isAgentOAuthClientConnection(input: { oauthClient?: unknown; sessionId?: string | null }) {
  return Boolean(input.oauthClient) && input.sessionId === "mcp_internal"
}

const listConnectionsQuerySchema = z.object({
  scope: z.enum(["usable", "manageable"]).optional().default("usable"),
})

const resolveConnectionBodySchema = z.object({
  query: z.string().min(1).max(MAX_RESOLVE_QUERY_LENGTH),
}).meta({ ref: "ExternalMcpResolveInput" })

const resolveConnectionResponseSchema = z.object({
  resolution: z.enum(["preset", "discovered", "not_found"]),
  attempted: z.array(z.string()),
  reason: z.string().optional(),
  preset: externalMcpPresetResponseSchema.optional(),
  match: z.object({
    url: z.string(),
    suggestedName: z.string(),
    discovery: requirementsDiscoveryResponseSchema,
  }).optional(),
}).meta({ ref: "ExternalMcpResolveResult" })

const connectStartResponseSchema = z.object({
  status: z.enum(["connected", "needs_auth"]),
  authorizeUrl: z.string().nullable(),
}).meta({ ref: "ExternalMcpConnectStartResponse" })

const externalMcpDiagnosticSchema = z.object({
  referenceId: z.string(),
  phase: z.enum(EXTERNAL_MCP_DIAGNOSTIC_PHASES),
  category: z.string(),
  code: z.string(),
  highestPassed: z.enum(["configured", "reachable", "authorized", "protocol_ready", "catalog_ready", "operation_ready"]),
  retryable: z.boolean(),
  actionOwner: z.enum(["openwork", "network_admin", "provider_admin", "organization_admin", "member"]),
  operatorAction: z.string(),
  message: z.string(),
  httpStatus: z.number().int().min(100).max(599).optional(),
  operationPhase: z.enum(EXTERNAL_MCP_DIAGNOSTIC_PHASES).optional(),
  outbound: z.object({
    origin: z.string(),
    pathHash: z.string(),
  }).optional(),
  providerRequestId: z.string().optional(),
  providerStatus: z.number().int().optional(),
  providerCode: z.string().optional(),
  payloadBytes: z.number().int().optional(),
  jsonRpcCode: z.number().int().optional(),
  connectUrl: z.string().url().optional(),
  providerSettingsUrl: z.string().url().optional(),
}).meta({ ref: "ExternalMcpDiagnostic" })

const connectionToolListFailedSchema = z.object({
  error: z.literal("tool_catalog_failed"),
  message: z.string(),
  diagnostic: externalMcpDiagnosticSchema,
}).meta({ ref: "ExternalMcpConnectionToolListFailedError" })

const connectionToolRunFailedSchema = z.object({
  error: z.literal("tool_execution_failed"),
  message: z.string(),
  diagnostic: externalMcpDiagnosticSchema,
  inspection: connectionToolInspectionSchema,
}).meta({ ref: "ExternalMcpConnectionToolRunFailedError" })

const connectionToolRequestTooLargeSchema = z.object({
  error: z.literal("payload_too_large"),
  message: z.string(),
}).meta({ ref: "ExternalMcpConnectionToolRequestTooLargeError" })

const connectStartFailedSchema = z.object({
  error: z.literal("oauth_handshake_failed"),
  message: z.string(),
  diagnostic: externalMcpDiagnosticSchema,
  callbackUrl: z.string().optional(),
}).meta({ ref: "ExternalMcpConnectStartFailedError" })

const oauthConfigurationRequiredSchema = z.object({
  error: z.literal("mcp_oauth_configuration_required"),
  message: z.string(),
  callbackUrl: z.string(),
  clientMetadataUrl: z.string(),
  manualRequirements: z.array(z.string()),
}).meta({ ref: "ExternalMcpOAuthConfigurationRequiredError" })

const oauthIssuerMismatchSchema = z.object({
  error: z.literal("mcp_oauth_issuer_mismatch"),
  message: z.string(),
  diagnostic: externalMcpDiagnosticSchema.optional(),
}).meta({ ref: "ExternalMcpOAuthIssuerMismatchError" })

const connectStartConflictSchema = z.union([
  oauthConfigurationRequiredSchema,
  oauthIssuerMismatchSchema,
]).meta({ ref: "ExternalMcpConnectStartConflictError" })

const connectionValidationFailedSchema = z.object({
  error: z.literal("connection_validation_failed"),
  message: z.string(),
  diagnostic: externalMcpDiagnosticSchema,
}).meta({ ref: "ExternalMcpConnectionValidationFailedError" })

function isConnectionConnected(row: ExternalMcpConnectionRow): boolean {
  if (row.credentialMode === "per_member") {
    return true
  }
  return Boolean(row.accessToken || row.apiKey || (row.authType === "none" && row.connectedAt))
}

async function connectedAccountStatesForConnections(input: {
  organizationId: DenTypeId<"organization">
  providerIds: Array<DenTypeId<"externalMcpConnection">>
}): Promise<Map<string, { connected: boolean; connectedAt: Date | null; connectedMemberIds: string[] }>> {
  const states = new Map<string, { connected: boolean; connectedAt: Date | null; connectedMemberIds: string[] }>()
  if (input.providerIds.length === 0) return states
  const rows = await db
    .select({
      providerId: ConnectedAccountTable.providerId,
      orgMembershipId: ConnectedAccountTable.orgMembershipId,
      hasAccessToken: sql<boolean>`${ConnectedAccountTable.accessToken} IS NOT NULL AND ${ConnectedAccountTable.accessToken} <> ''`,
      connectedAt: ConnectedAccountTable.connectedAt,
    })
    .from(ConnectedAccountTable)
    .where(and(
      eq(ConnectedAccountTable.organizationId, input.organizationId),
      inArray(ConnectedAccountTable.providerId, input.providerIds),
    ))
  const membersByProvider = new Map<string, Set<string>>()
  for (const providerId of input.providerIds) {
    states.set(providerId, { connected: false, connectedAt: null, connectedMemberIds: [] })
    membersByProvider.set(providerId, new Set())
  }
  for (const row of rows) {
    const state = states.get(row.providerId)
    if (!state || !row.hasAccessToken) continue
    state.connected = true
    if (row.orgMembershipId) membersByProvider.get(row.providerId)?.add(row.orgMembershipId)
    if (!state.connectedAt || row.connectedAt.getTime() > state.connectedAt.getTime()) state.connectedAt = row.connectedAt
  }
  for (const [providerId, members] of membersByProvider) {
    const state = states.get(providerId)
    if (state) state.connectedMemberIds = [...members].sort()
  }
  return states
}

type ExternalMcpToolCredentialContext =
  | { ok: true; member?: { orgMembershipId: DenTypeId<"member"> } }
  | { ok: false; message: string; connectionStatus: ExternalConnectionStatus }

async function resolveExternalMcpToolCredential(
  connection: ExternalMcpConnectionRow,
  orgMembershipId: DenTypeId<"member">,
): Promise<ExternalMcpToolCredentialContext> {
  if (connection.oauthIssuerReviewRequiredAt) {
    const message = "A workspace admin must review this MCP connection's changed OAuth issuer before its tools can be used."
    return {
      ok: false,
      message,
      connectionStatus: buildExternalConnectionStatus({
        connection, state: "reauth_required", errorCode: "unauthorized", message, actionOwner: "organization_admin",
      }),
    }
  }
  if (connection.credentialMode === "per_member") {
    const account = await getConnectedAccount({
      organizationId: connection.organizationId,
      orgMembershipId,
      providerId: connection.id,
    })
    const gap = memberCredentialGap(connection, account)
    return gap
      ? { ok: false, message: "Connect your account before using this MCP's tools.", connectionStatus: gap.status }
      : { ok: true, member: { orgMembershipId } }
  }

  if (isConnectionConnected(connection)) return { ok: true }
  const message = "Connect this MCP before using its tools."
  return {
    ok: false,
    message,
    connectionStatus: buildExternalConnectionStatus({ connection, state: "needs_connection", errorCode: "not_connected", message }),
  }
}

async function checkConnectionReadiness(connection: ExternalMcpConnectionRow, memberId: DenTypeId<"member">, requestId: string) {
  const account = connection.credentialMode === "per_member" ? await getConnectedAccount({
    organizationId: connection.organizationId, orgMembershipId: memberId, providerId: connection.id,
  }) : null
  const fingerprint = readinessFingerprint(connection, account)
  let status: "ready" | "could_not_verify" = "could_not_verify"
  let reason: string | null = null
  let failure: ExternalMcpReadinessFailure | null = null
  let failedFields: ReturnType<typeof failedReadinessFields> | null = null
  const credential = await resolveExternalMcpToolCredential(connection, memberId)
  if (!credential.ok) {
    failure = connection.credentialMode === "per_member" ? "sign_in_required" : "setup_required"
    reason = READINESS_FAILURE_REASONS[failure]
  } else {
    try {
      await listExternalMcpTools(connection, await callbackRedirectUri(connection), credential.member, requestId, createExternalMcpLifecycleDeadline(10_000), 10_000)
      status = "ready"
    } catch (error) {
      const diagnostic = externalMcpDiagnosticForResponse(error, requestId, "MCP_TOOL_DISCOVERY")
      failure = readinessFailureForDiagnostic(diagnostic)
      failedFields = failedReadinessFields(diagnostic, failure)
      reason = failedFields.reason
      logger.warn("external_mcp_readiness_check_failed", {
        connection_id: connection.id,
        request_id: requestId,
        phase: "MCP_TOOL_DISCOVERY",
        category: diagnostic.category,
        http_status: diagnostic.httpStatus ?? null,
      })
    }
  }
  const current = await getExternalMcpConnection({ organizationId: connection.organizationId, connectionId: connection.id }, db.$primary)
  const currentAccount = connection.credentialMode === "per_member" ? await getConnectedAccount({
    organizationId: connection.organizationId, orgMembershipId: memberId, providerId: connection.id,
  }) : null
  if (!current || readinessFingerprint(current, currentAccount) !== fingerprint) {
    status = "could_not_verify"
    failure = "settings_changed"
    reason = READINESS_FAILURE_REASONS[failure]
    failedFields = null
  }
  const checkedAt = new Date().toISOString()
  const previous = visibleReadiness(connection.credentialMode === "per_member" ? account?.readinessCheck ?? null : connection.readinessCheck, fingerprint)
  const lastSuccessfulAt = status === "ready" ? checkedAt : previous?.lastSuccessfulAt ?? null
  const check: ExternalMcpReadinessCheck = { status, checkedAt, lastSuccessfulAt, reason, failure, ...failedFields, fingerprint }
  await saveReadinessCheck(connection, memberId, check)
  return visibleReadiness(check, fingerprint) ?? { status, checkedAt, lastSuccessfulAt, reason, failure }
}

const READINESS_CHECK_CONCURRENCY = 4

async function refreshUncheckedReadiness(connections: ExternalMcpConnectionRow[], memberId: DenTypeId<"member">, requestId: string) {
  const unchecked = connections.filter((connection) => connection.kind === "external_mcp" && !storedOrganizationReadiness(connection))
  const promoted = await promoteMemberReadiness(unchecked)
  const toProbe: ExternalMcpConnectionRow[] = []
  for (const connection of unchecked) {
    if (promoted.has(connection.id)) continue
    if (connection.credentialMode === "per_member") {
      const account = await getConnectedAccount({ organizationId: connection.organizationId, orgMembershipId: memberId, providerId: connection.id })
      if (visibleReadiness(account?.readinessCheck ?? null, readinessFingerprint(connection, account))) continue
    }
    if ((await resolveExternalMcpToolCredential(connection, memberId)).ok) toProbe.push(connection)
  }
  const checked = new Set<string>()
  let next = 0
  await Promise.all(Array.from({ length: Math.min(READINESS_CHECK_CONCURRENCY, toProbe.length) }, async () => {
    for (let connection = toProbe[next++]; connection; connection = toProbe[next++]) {
      try {
        await checkConnectionReadiness(connection, memberId, requestId)
        checked.add(connection.id)
      } catch (error) {
        logger.warn("external_mcp_readiness_refresh_failed", { connection_id: connection.id, request_id: requestId, error: error instanceof Error ? error.name : "unknown" })
      }
    }
  }))
  return { promoted: new Set(promoted.keys()), checked }
}

type ConnectionRequiredBy = {
  pluginId: string
  name: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function oauthAuthorizationServerMetadata(connection: ExternalMcpConnectionRow): Record<string, unknown> | undefined {
  const manual = connection.oauthConfiguration?.manualOAuthEndpoints
  if (manual) return manualOAuthState(manual, connection.url).authorizationServerMetadata
  const discovery = connection.oauthConfiguration?.discovery
  if (!isRecord(discovery) || !isRecord(discovery.authorizationServerMetadata)) return undefined
  return discovery.authorizationServerMetadata
}

function usesPinnedSharedOAuthCallback(connection: ExternalMcpConnectionRow): boolean {
  const metadata = oauthAuthorizationServerMetadata(connection)
  return connection.oauthConfiguration?.callbackMode === "shared-v1"
    && metadata !== undefined
    && metadata.authorization_response_iss_parameter_supported !== true
}

function authorizationResponseIssuerRequired(connection: ExternalMcpConnectionRow): boolean | undefined {
  const metadata = oauthAuthorizationServerMetadata(connection)
  return metadata === undefined
    ? undefined
    : metadata.authorization_response_iss_parameter_supported === true
}

function parseJsonObject(value: string | null): Record<string, unknown> | null {
  if (!value) return null
  try {
    const parsed: unknown = JSON.parse(value)
    return isRecord(parsed) ? parsed : null
  } catch {
    return null
  }
}

function tokenEndpointAuthMethod(value: unknown): "client_secret_basic" | "client_secret_post" | undefined {
  return value === "client_secret_basic" || value === "client_secret_post" ? value : undefined
}

function organizationMembers(context: PluginArchActorContext["organizationContext"]) {
  return cache.org.members(context.organization.id)
}

function resolveCreatorName(members: readonly CachedOrgMember[], memberId: string): string | null {
  const member = members.find((entry) => entry.id === memberId)
  return member?.user.name.trim() || member?.user.email || null
}

function resolvePolicyEditorLabel(members: readonly CachedOrgMember[], memberId: string): string | null {
  const member = members.find((entry) => entry.id === memberId)
  return member?.user.name.trim() || null
}

function toToolPolicyResponse(
  policy: ExternalMcpToolPolicy | null | undefined,
  options: { includeAttribution: boolean },
) {
  return {
    allDisabled: policy?.allDisabled ?? false,
    disabledTools: policy?.disabledTools ?? [],
    updatedBy: options.includeAttribution ? policy?.updatedByName ?? null : null,
    updatedAt: policy?.updatedAt ?? null,
  }
}

function legacyExternalMcpConnectionIdsFromPayload(payload: Record<string, unknown> | null): string[] {
  const ids = new Set<string>()
  const collect = (value: unknown) => {
    if (!isRecord(value)) return
    if (value.openworkManaged !== "den_external_mcp") return
    if (typeof value.externalMcpConnectionId === "string" && value.externalMcpConnectionId.trim()) {
      ids.add(value.externalMcpConnectionId.trim())
    }
  }

  collect(payload)
  if (payload) {
    for (const key of ["mcpServers", "mcp"]) {
      const container = payload[key]
      if (!isRecord(container)) continue
      for (const value of Object.values(container)) collect(value)
    }
  }
  return [...ids]
}

async function legacyRequiredByForConnections(input: {
  connectionIds: string[]
  organizationId: DenTypeId<"organization">
}) {
  if (input.connectionIds.length === 0) return []
  const connectionIdSet = new Set(input.connectionIds)
  const rows = await db
    .select({
      configObjectId: ConfigObjectTable.id,
      pluginId: PluginTable.id,
      pluginName: PluginTable.name,
    })
    .from(PluginConfigObjectTable)
    .innerJoin(ConfigObjectTable, eq(PluginConfigObjectTable.configObjectId, ConfigObjectTable.id))
    .innerJoin(PluginTable, eq(PluginConfigObjectTable.pluginId, PluginTable.id))
    .where(and(
      eq(PluginConfigObjectTable.organizationId, input.organizationId),
      isNull(PluginConfigObjectTable.removedAt),
      eq(ConfigObjectTable.organizationId, input.organizationId),
      eq(ConfigObjectTable.objectType, "mcp"),
      eq(ConfigObjectTable.status, "active"),
      isNull(ConfigObjectTable.deletedAt),
      eq(PluginTable.organizationId, input.organizationId),
      eq(PluginTable.status, "active"),
      isNull(PluginTable.deletedAt),
    ))
  const versions = await latestConfigObjectVersions(rows.map((row) => row.configObjectId), input.organizationId)
  const requiredBy: Array<{ connectionId: string; pluginId: DenTypeId<"plugin">; pluginName: string }> = []
  for (const row of rows) {
    const version = versions.get(row.configObjectId)
    const payload = version?.normalizedPayloadJson ?? parseJsonObject(version?.rawSourceText ?? null)
    for (const connectionId of legacyExternalMcpConnectionIdsFromPayload(payload)) {
      if (connectionIdSet.has(connectionId)) {
        requiredBy.push({ connectionId, pluginId: row.pluginId, pluginName: row.pluginName })
      }
    }
  }
  return requiredBy
}

async function requiredByForConnections(input: {
  context: PluginArchActorContext
  includeAllPluginNames: boolean
  rows: ExternalMcpConnectionRow[]
}): Promise<{
  requiredBy: Map<string, ConnectionRequiredBy[]>
  identityManagedBy: Map<string, ConnectionRequiredBy[]>
  requiredAuthTypes: Map<string, Set<"apikey" | "none" | "oauth">>
}> {
  const connectionIds = input.rows.map((row) => row.id)
  if (connectionIds.length === 0) return { requiredBy: new Map(), identityManagedBy: new Map(), requiredAuthTypes: new Map() }

  const organizationId = input.context.organizationContext.organization.id
  const [bindingRows, legacyRows] = await Promise.all([
    listActiveExternalMcpConnectionBindings({ organizationId, connectionIds }),
    legacyRequiredByForConnections({ connectionIds, organizationId }),
  ])
  const candidatePluginIds = new Set<DenTypeId<"plugin">>([
    ...bindingRows.map((row) => row.pluginId),
    ...legacyRows.map((row) => row.pluginId),
  ])

  const visiblePluginIds = new Set<string>(input.includeAllPluginNames
    ? candidatePluginIds
    : (await resolvePluginArchPluginRoles(input.context, [...candidatePluginIds])).keys())

  const grouped = new Map<string, Map<string, string>>()
  const identityManaged = new Map<string, Map<string, string>>()
  const requiredAuthTypes = new Map<string, Set<"apikey" | "none" | "oauth">>()
  for (const row of bindingRows) {
    if (!visiblePluginIds.has(row.pluginId)) continue
    let plugins = grouped.get(row.connectionId)
    if (!plugins) {
      plugins = new Map()
      grouped.set(row.connectionId, plugins)
    }
    plugins.set(row.pluginId, row.pluginName)
    if (row.connectionOwnedByPlugin) {
      let identityPlugins = identityManaged.get(row.connectionId)
      if (!identityPlugins) {
        identityPlugins = new Map()
        identityManaged.set(row.connectionId, identityPlugins)
      }
      identityPlugins.set(row.pluginId, row.pluginName)
    }
    if (row.requiredAuthType) {
      const values = requiredAuthTypes.get(row.connectionId) ?? new Set()
      values.add(row.requiredAuthType)
      requiredAuthTypes.set(row.connectionId, values)
    }
  }
  for (const row of legacyRows) {
    if (!visiblePluginIds.has(row.pluginId)) continue
    let plugins = grouped.get(row.connectionId)
    if (!plugins) {
      plugins = new Map()
      grouped.set(row.connectionId, plugins)
    }
    plugins.set(row.pluginId, row.pluginName)
  }

  const result = new Map<string, ConnectionRequiredBy[]>()
  for (const [connectionId, plugins] of grouped) {
    result.set(connectionId, [...plugins].map(([pluginId, name]) => ({ pluginId, name })).sort((left, right) => left.name.localeCompare(right.name)))
  }
  const identityManagedResult = new Map<string, ConnectionRequiredBy[]>()
  for (const [connectionId, plugins] of identityManaged) {
    identityManagedResult.set(connectionId, [...plugins].map(([pluginId, name]) => ({ pluginId, name })).sort((left, right) => left.name.localeCompare(right.name)))
  }
  return { requiredBy: result, identityManagedBy: identityManagedResult, requiredAuthTypes }
}

function oauthRegistrationSourceForClient(
  oauthClient: Awaited<ReturnType<typeof getOrgOAuthClient>>,
): "pre-registered" | "client-metadata" | "dynamic" | null {
  const registrationSource = oauthClient?.extra?.enterpriseMcpRegistrationSource
  if (registrationSource === "dynamic" || registrationSource === "client-metadata" || registrationSource === "pre-registered") {
    return registrationSource
  }
  if (registrationSource === undefined && isRecord(oauthClient?.extra?.clientInformation)) {
    return "dynamic"
  }
  return oauthClient ? "pre-registered" : null
}

function registeredRedirectUriForClient(oauthClient: Awaited<ReturnType<typeof getOrgOAuthClient>>): string | null {
  const registeredRedirectUri = oauthClient?.extra?.registeredRedirectUri
  return typeof registeredRedirectUri === "string" ? registeredRedirectUri : null
}

function callbackRedirectUriWithClient(
  connection: ExternalMcpConnectionRow,
  oauthClient: Awaited<ReturnType<typeof getOrgOAuthClient>>,
) {
  if (connection.authType !== "oauth") return "http://127.0.0.1/unused-mcp-oauth-callback"
  return externalMcpCompatibleCallbackUrl({
    connectionId: connection.id,
    callbackMode: connection.oauthConfiguration?.callbackMode ?? "legacy-v1",
    createdAt: connection.createdAt,
    registeredRedirectUri: registeredRedirectUriForClient(oauthClient),
  })
}

async function callbackRedirectUri(connection: ExternalMcpConnectionRow) {
  const oauthClient = connection.authType === "oauth"
    ? await getOrgOAuthClient(connection.organizationId, connection.id)
    : null
  return callbackRedirectUriWithClient(connection, oauthClient)
}

type ConnectionResponseReads = {
  accounts: ReadonlyMap<string, ConnectedAccountRow | null>
  accountStates: ReadonlyMap<string, { connected: boolean; connectedAt: Date | null; connectedMemberIds: string[] }>
  grants: ReadonlyMap<string, Awaited<ReturnType<typeof listDirectExternalMcpConnectionAccess>>>
  oauthClients: ReadonlyMap<string, OrgOAuthClientRow | null>
}

async function readConnectionResponses(input: {
  callerOrgMembershipId: DenTypeId<"member">
  fresh?: boolean
  includeAccess: (row: ExternalMcpConnectionRow) => boolean
  organizationId: DenTypeId<"organization">
  rows: ExternalMcpConnectionRow[]
}): Promise<ConnectionResponseReads> {
  const accessRows = input.rows.filter(input.includeAccess)
  const oauthClientIds = input.rows.filter((row) => row.authType === "oauth" || input.includeAccess(row)).map((row) => row.id)
  const [accounts, accountStates, grants, oauthClients] = await Promise.all([
    getConnectedAccountsForListing({
      organizationId: input.organizationId,
      orgMembershipId: input.callerOrgMembershipId,
      providerIds: input.rows.filter((row) => row.credentialMode === "per_member").map((row) => row.id),
    }),
    connectedAccountStatesForConnections({
      organizationId: input.organizationId,
      providerIds: accessRows.filter((row) => row.credentialMode === "per_member").map((row) => row.id),
    }),
    listDirectExternalMcpConnectionAccessByConnection({
      organizationId: input.organizationId,
      connectionIds: accessRows.map((row) => row.id),
    }, input.fresh ? db.$primary : db),
    input.fresh
      ? Promise.all(oauthClientIds.map(async (id) => [id, await getOrgOAuthClientFromPrimary(input.organizationId, id)] as const)).then((entries) => new Map(entries))
      : getOrgOAuthClients(input.organizationId, oauthClientIds),
  ])
  return { accounts, accountStates, grants, oauthClients }
}

async function toConnectionResponse(
  row: ExternalMcpConnectionRow,
  options: {
    callerOrgMembershipId: DenTypeId<"member">
    callerCanRemoveAnyConnection?: boolean
    connectedAtForCaller?: boolean
    createdByName?: string | null
    includeAccess: boolean
    includeManualOAuthEndpoints?: boolean
    identityManagedBy: ConnectionRequiredBy[]
    requiredBy: ConnectionRequiredBy[]
    requiredAuthTypes: Set<"apikey" | "none" | "oauth">
    reads?: ConnectionResponseReads
    fresh?: boolean
  },
) {
  const reads = options.reads ?? await readConnectionResponses({
    callerOrgMembershipId: options.callerOrgMembershipId,
    fresh: options.fresh,
    includeAccess: () => options.includeAccess,
    organizationId: row.organizationId,
    rows: [row],
  })
  let connected = isConnectionConnected(row)
  let connectedAt = row.connectedAt
  let connectedMemberIds: string[] | undefined
  let connectedForMe = connected && row.credentialMode === "shared"
  let grantedScopes = row.scope?.split(/\s+/).filter(Boolean) ?? []
  let callerCredentialHealth = row.credentialHealth
  let readinessCheck = row.readinessCheck
  let fingerprint = readinessFingerprint(row)
  let callerExternalAccountId: string | null = null
  if (row.credentialMode === "per_member") {
    const account = reads.accounts.get(row.id) ?? null
    connectedForMe = Boolean(account?.accessToken) && (!usesMemberApiKey(row) || account?.tokenType === "api_key")
    callerExternalAccountId = account?.accessToken ? account.externalAccountId : null
    callerCredentialHealth = account?.credentialHealth ?? null
    readinessCheck = account?.readinessCheck ?? null
    fingerprint = readinessFingerprint(row, account)
    grantedScopes = account?.scopes ?? []
    const callerConnectedAt = account?.accessToken ? account.connectedAt : null
    if (options.includeAccess) {
      const accountState = reads.accountStates.get(row.id) ?? { connected: false, connectedAt: null, connectedMemberIds: [] }
      connected = accountState.connected
      connectedAt = options.connectedAtForCaller ? callerConnectedAt : accountState.connectedAt
      connectedMemberIds = accountState.connectedMemberIds
    } else {
      connected = connectedForMe
      connectedAt = callerConnectedAt
    }
  }

  let access: { orgWide: boolean; memberIds: string[]; teamIds: string[] } | null = null
  if (options.includeAccess) {
    const grants = reads.grants.get(row.id) ?? []
    access = {
      orgWide: grants.some((grant) => grant.orgWide),
      memberIds: grants.flatMap((grant) => (grant.orgMembershipId ? [grant.orgMembershipId] : [])),
      teamIds: grants.flatMap((grant) => (grant.teamId ? [grant.teamId] : [])),
    }
  }
  const oauthClient = row.authType === "oauth" || options.includeAccess
    ? reads.oauthClients.get(row.id) ?? null
    : null
  const oauthRegistrationSource = oauthRegistrationSourceForClient(oauthClient)
  const callbackMode = row.oauthConfiguration?.callbackMode ?? null
  const requiredAuthTypes = [...options.requiredAuthTypes]
  const presetRequiredAuthType = row.kind === "external_mcp"
    ? requiredPluginMcpAuthType({ declaredAuthType: null, url: row.url })
    : null
  if (requiredAuthTypes.length === 0 && presetRequiredAuthType) requiredAuthTypes.push(presetRequiredAuthType)
  const authPolicyConfirmed = options.identityManagedBy.length === 0 || requiredAuthTypes.length > 0
    || (row.kind === "external_mcp" && matchExternalMcpPresetForUrl(row.url) !== null)
  const authTypeMismatch = requiredAuthTypes.some((requiredAuthType) => !existingPluginMcpAuthTypeCompatible({ authType: row.authType, requiredAuthType }))
  const oauthClientRequired = row.kind === "external_mcp" && row.authType === "oauth" && pluginMcpRequiresPreRegisteredOAuthClient(row.url)
  const oauthClientConfigured = Boolean(oauthClient)
  const setupRequired = options.identityManagedBy.length > 0 && (
    !authPolicyConfirmed
    || authTypeMismatch
    || (oauthClientRequired && !oauthClientConfigured)
    || (!connected && (row.authType === "apikey" || row.authType === "none"))
  )
  const issuerReviewRequired = row.oauthIssuerReviewRequiredAt !== null
  const credentialReconnectRequired = callerCredentialHealth?.status === "reconnect_required"
  const needsReconnect = issuerReviewRequired || credentialReconnectRequired
  const reconnectActionOwner = issuerReviewRequired || (credentialReconnectRequired && row.credentialMode === "shared")
    ? "organization_admin"
    : credentialReconnectRequired
      ? "member"
      : null

  return {
    id: row.id,
    name: row.name,
    externalKey: row.externalKey,
    url: row.url,
    authType: row.authType,
    credentialMode: row.credentialMode,
    apiKeyAuthScheme: row.apiKeyAuthScheme,
    requestHeaderNames: row.kind === "external_mcp" ? externalMcpRequestHeaderNames(row.requestHeaders) : [],
    exposeDirectly: row.exposeDirectly,
    nativeProviderKey: row.kind === "native_provider" ? row.nativeProviderKey : null,
    externalAccountId: callerExternalAccountId,
    connected,
    connectedAt: connectedAt ? connectedAt.toISOString() : null,
    ...(options.includeAccess && connectedMemberIds ? { connectedMemberIds } : {}),
    ...(options.includeAccess ? {
      toolPolicySummary: {
        allDisabled: Boolean(row.toolPolicy?.allDisabled),
        disabledToolCount: row.toolPolicy?.disabledTools?.length ?? 0,
      },
      createdByName: options.createdByName ?? null,
      createdByYou: row.createdByOrgMembershipId === options.callerOrgMembershipId,
      createdByOrgMembershipId: row.createdByOrgMembershipId ?? null,
      canRemove: options.callerCanRemoveAnyConnection === true || row.createdByOrgMembershipId === options.callerOrgMembershipId,
    } : {}),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    connectedForMe,
    reauthorizeSupported: true,
    needsReconnect,
    credentialHealth: callerCredentialHealth?.status ?? "unknown",
    credentialHealthReason: callerCredentialHealth?.reason ?? null,
    credentialHealthCheckedAt: callerCredentialHealth?.checkedAt ?? null,
    ...(row.kind === "external_mcp"
      ? { readiness: visibleReadiness(readinessCheck, fingerprint) } : {}),
    ...(row.kind === "external_mcp" && options.includeAccess
      ? { organizationReadiness: storedOrganizationReadiness(row) ?? visibleReadiness(readinessCheck, fingerprint) } : {}),
    issuerReviewRequired,
    reconnectActionOwner,
    requiredBy: options.requiredBy,
    identityManagedBy: options.identityManagedBy,
    requiredAuthType: requiredAuthTypes.length === 1 ? requiredAuthTypes[0] : null,
    authPolicyConfirmed,
    authTypeMismatch,
    oauthClientConfigured,
    oauthClientRequired,
    setupRequired,
    access,
    ...(options.includeAccess ? {
      oauthClientId: oauthClient?.clientId ?? null,
      oauthCallbackUrl: row.authType === "oauth"
        ? row.kind === "native_provider" && row.nativeProviderKey
          ? nativeProviderCallbackUrl(row.nativeProviderKey)
          : callbackRedirectUriWithClient(row, oauthClient)
        : null,
      oauthSharedCallbackUrl: row.kind === "external_mcp" && row.authType === "oauth" ? externalMcpSharedCallbackUrl() : null,
      oauthClientMetadataUrl: row.kind === "external_mcp" && row.authType === "oauth" ? externalMcpClientMetadataUrl() : null,
      oauthCallbackMode: callbackMode,
      oauthRegistrationSource,
      ...(options.includeManualOAuthEndpoints ? { manualOAuthEndpoints: row.oauthConfiguration?.manualOAuthEndpoints ?? null, oauthClientHasSecret: Boolean(oauthClient?.clientSecret) } : {}),
      authorizationServerIssuer: row.oauthConfiguration?.authorizationServerIssuer ?? null,
      requestedScopes: row.oauthConfiguration?.requestedScopes ?? [],
      requestSelectedScopesOnly: row.oauthConfiguration?.requestSelectedScopesOnly === true,
      grantedScopes,
    } : {}),
  }
}

export type MemberUsableConnectionFacts = {
  id: string
  name: string
  url: string
  nativeProviderKey: string | null
  authType?: "oauth" | "apikey" | "none"
  credentialMode: "shared" | "per_member"
  createdAt?: string
  connected: boolean
  connectedAt: string | null
  connectedForMe: boolean
  reauthorizeSupported: boolean
  needsReconnect: boolean
  authPolicyConfirmed?: boolean
  authTypeMismatch?: boolean
  oauthClientConfigured?: boolean
  oauthClientRequired?: boolean
  setupRequired?: boolean
  issuerReviewRequired?: boolean
  reconnectActionOwner?: string | null
  readiness?: VisibleReadiness | null
}

export function listMemberUsableConnectionFacts(input: {
  context: PluginArchActorContext
}): Promise<MemberUsableConnectionFacts[]> {
  return requestReadFor(input.context, "member-usable-connection-facts", () => loadMemberUsableConnectionFacts(input))
}

async function loadMemberUsableConnectionFacts(input: {
  context: PluginArchActorContext
}): Promise<MemberUsableConnectionFacts[]> {
  const organization = input.context.organizationContext.organization
  const member = input.context.organizationContext.currentMember
  const teamIds = input.context.memberTeams.map((team) => team.id)
  const rows = await listVisibleExternalMcpConnections({
    organizationId: organization.id,
    orgMembershipId: member.id,
    teamIds,
  })
  const includeAccess = (row: ExternalMcpConnectionRow) => row.createdByOrgMembershipId === member.id
  const [provenance, members, reads, nativeEntries] = await Promise.all([
    requiredByForConnections({ context: input.context, includeAllPluginNames: false, rows }),
    organizationMembers(input.context.organizationContext),
    readConnectionResponses({ callerOrgMembershipId: member.id, includeAccess, organizationId: organization.id, rows }),
    listNativeProviderUsableEntries({
      organizationId: organization.id,
      orgMembershipId: member.id,
      teamIds,
    }),
  ])
  const connections = await Promise.all(rows.map((row) =>
    toConnectionResponse(row, {
      callerOrgMembershipId: member.id,
      connectedAtForCaller: true,
      createdByName: resolveCreatorName(members, row.createdByOrgMembershipId),
      includeAccess: includeAccess(row),
      requiredBy: provenance.requiredBy.get(row.id) ?? [],
      identityManagedBy: provenance.identityManagedBy.get(row.id) ?? [],
      requiredAuthTypes: provenance.requiredAuthTypes.get(row.id) ?? new Set(),
      reads,
    })))
  return [...nativeEntries.map((entry) => ({ ...entry, reauthorizeSupported: true })), ...connections]
}

function invalidMcpOAuthCallback(message: string): Response {
  return Response.json({ error: "invalid_request", message }, { status: 400 })
}

function mcpOAuthCallbackHtml(html: string, status = 200): Response {
  return new Response(html, {
    status,
    headers: { "content-type": "text/html; charset=UTF-8" },
  })
}

type ExternalMcpOAuthCallbackInput = {
  request: Request
  requestId: string
  scopedConnectionId?: string
  sessionUserId: string | null
  attribute?: (owner: { organizationId: string; memberId: string; userId: string | null }) => Promise<Response | null>
}

type AttributedOAuthCallback = {
  organizationId: string
  memberId: string
  userId: string | null
  connector: string
}

async function handleExternalMcpOAuthCallback(input: ExternalMcpOAuthCallbackInput): Promise<Response> {
  const attributed: { callback: AttributedOAuthCallback | null } = { callback: null }
  const report = (connected: boolean) => {
    const callback = attributed.callback
    if (!callback) return
    const actor = callback.userId ? { userId: callback.userId } : { memberId: callback.memberId }
    if (connected) {
      captureProductEvent({
        event: "den_connector_account_connected",
        organizationId: callback.organizationId,
        actor,
        properties: { connector: callback.connector, method: "oauth" },
      })
      return
    }
    captureProductEvent({
      event: "den_connector_account_connect_failed",
      organizationId: callback.organizationId,
      actor,
      properties: { connector: callback.connector, method: "oauth", reason: "callback_failed" },
    })
  }
  try {
    const response = await completeExternalMcpOAuthCallback(input, (callback) => { attributed.callback = callback })
    report(response.ok)
    return response
  } catch (error) {
    report(false)
    throw error
  }
}

async function completeExternalMcpOAuthCallback(
  input: ExternalMcpOAuthCallbackInput,
  onAttributed: (callback: AttributedOAuthCallback) => void,
): Promise<Response> {
  const url = new URL(input.request.url)
  const state = url.searchParams.get("state")
  if (!state) {
    return invalidMcpOAuthCallback("Missing state.")
  }

  const statePayload = verifyOAuthStateToken({ token: state, secret: env.betterAuthSecret })
  if (!statePayload) {
    return invalidMcpOAuthCallback("Invalid or expired state.")
  }

  const isScopedRoute = input.scopedConnectionId !== undefined
  const callbackMode = statePayload.version === 2 ? statePayload.callbackMode : "legacy-v1"
  if (!isScopedRoute && (statePayload.version !== 2 || callbackMode !== "shared-v1")) {
    return invalidMcpOAuthCallback("This authorization callback must use the shared callback selected when authorization started.")
  }
  if (isScopedRoute && (
    statePayload.providerId !== input.scopedConnectionId
    || (statePayload.version === 2 && callbackMode !== "isolated-v1" && callbackMode !== "legacy-v1")
  )) {
    return invalidMcpOAuthCallback("Invalid or expired state.")
  }

  let connectionId: DenTypeId<"externalMcpConnection">
  try {
    connectionId = normalizeDenTypeId("externalMcpConnection", statePayload.providerId)
  } catch {
    return invalidMcpOAuthCallback("Invalid or expired state.")
  }
  const [connection, starter] = await Promise.all([
    getExternalMcpConnection({
      organizationId: statePayload.organizationId,
      connectionId,
    }, db.$primary),
    withPrimaryReads(() => loadOAuthCallbackStarter({ organizationId: statePayload.organizationId, orgMembershipId: statePayload.orgMembershipId })),
  ])
  if (!connection || !starter) {
    return invalidMcpOAuthCallback("Unknown authorization transaction.")
  }
  if (connection.kind !== "external_mcp") {
    return invalidMcpOAuthCallback("Native provider connectors do not use the external MCP OAuth callback.")
  }
  const completionPage = (result: Parameters<typeof connectCallbackPage>[0]) => connectCallbackPage({ ...result, serviceUrl: connection.url }, workbotCallbackReturn(statePayload.workbotReturn, statePayload.providerId))
  const member = connection.credentialMode === "per_member"
    ? { orgMembershipId: statePayload.orgMembershipId }
    : undefined
  const abandonAuthorization = statePayload.version === 2
    ? abandonExternalMcpAuth
    : abandonLegacyExternalMcpAuth
  const accessDenied = async () => {
    try {
      if (statePayload.version === 2) await abandonAuthorization(connection, state, member, input.requestId)
    } catch (error) {
      logger.error("external_mcp_connect_callback_access_cleanup_failed", {
        connection_id: connection.id,
        organization_id: statePayload.organizationId,
        ...externalMcpDiagnosticForLog(error, input.requestId, "AUTH_USER_OR_WORKLOAD"),
      })
    }
    return mcpOAuthCallbackHtml(completionPage({
      ok: false,
      name: connection.name,
      message: "You no longer have permission to connect this account. Ask your workspace admin for access, then start the sign-in again.",
    }), 403)
  }
  if (statePayload.binding === undefined
    || (statePayload.binding !== externalMcpIdentityBinding(connection)
      && !matchesLegacyExternalMcpOAuthStateIdentityBinding(connection, statePayload.binding))
    || callbackMode !== (connection.oauthConfiguration?.callbackMode ?? "legacy-v1")) {
    return invalidMcpOAuthCallback("This connection changed after authorization started. Start the connection flow again.")
  }
  const code = url.searchParams.get("code")
  const starterCheck = checkOAuthCallbackStarter({
    starterUserId: starter.userId,
    sessionUserId: input.sessionUserId,
    state,
    code: url.searchParams.has("error") ? null : code,
    confirmation: url.searchParams.get(OAUTH_CALLBACK_CONFIRMATION_PARAM),
    secret: env.betterAuthSecret,
  })
  if (starterCheck === "other_account") {
    logger.warn("external_mcp_connect_callback_other_account_refused", {
      connection_id: connection.id,
      organization_id: statePayload.organizationId,
    })
    return mcpOAuthCallbackHtml(completionPage({ ok: false, name: connection.name, message: OAUTH_CALLBACK_OTHER_ACCOUNT_MESSAGE }), 403)
  }
  if (starterCheck === "confirm" && code) {
    const responseIssuer = url.searchParams.get("iss")
    return oauthCallbackConfirmationResponse(connectConfirmationPage({
      name: connection.name,
      serviceUrl: connection.url,
      accountEmail: starter.email,
      organizationName: starter.organizationName,
      fields: {
        code,
        state,
        ...(responseIssuer !== null ? { iss: responseIssuer } : {}),
        confirm: createOAuthCallbackConfirmation({ state, code, secret: env.betterAuthSecret }),
      },
    }, workbotCallbackReturn(statePayload.workbotReturn, statePayload.providerId)))
  }
  const auditBlocked = await input.attribute?.({ organizationId: statePayload.organizationId, memberId: starter.memberId, userId: starter.userId })
  if (auditBlocked) return auditBlocked
  onAttributed({
    organizationId: statePayload.organizationId,
    memberId: starter.memberId,
    userId: starter.userId,
    connector: connectorForAnalytics(connection),
  })
  const recordConnectFailure = async (diagnostic: ExternalMcpDiagnostic) => {
    try {
      const current = await getExternalMcpConnection({ organizationId: connection.organizationId, connectionId: connection.id }, db.$primary)
      if (current) await recordFailedConnectAttempt({ connection: current, memberId: statePayload.orgMembershipId, diagnostic })
    } catch {
      logger.error("external_mcp_connect_callback_failure_record_failed", {
        connection_id: connection.id,
        organization_id: statePayload.organizationId,
        reference_id: diagnostic.referenceId,
      })
    }
  }
  const configuredIssuer = connection.oauthConfiguration?.authorizationServerIssuer ?? null
  const discovery = connection.oauthConfiguration?.discovery
  const currentResponseIssuerRequired = authorizationResponseIssuerRequired(connection)
  const autoSelectedIssuer = statePayload.version === 2
    && statePayload.authorizationServerIssuer === undefined
    && configuredIssuer !== null
    && isRecord(discovery)
    && discovery.authorizationServerUrl === configuredIssuer
    && (!isRecord(discovery.resourceMetadata)
      || !Array.isArray(discovery.resourceMetadata.authorization_servers)
      || discovery.resourceMetadata.authorization_servers.length <= 1)
  if (
    (statePayload.version === 2
      && (statePayload.authorizationServerIssuer ?? null)
        !== configuredIssuer
      && !autoSelectedIssuer)
    || (statePayload.version === 2
      && statePayload.authorizationResponseIssuerRequired !== undefined
      && statePayload.authorizationResponseIssuerRequired !== currentResponseIssuerRequired)
  ) {
    return invalidMcpOAuthCallback("This connection changed after authorization started. Start the connection flow again.")
  }

  const completeAuthorization = statePayload.version === 2
    ? completeExternalMcpAuth
    : completeLegacyExternalMcpAuth
  let validatedResponseIssuer: string | undefined
  if (statePayload.version === 2) {
    const responseIssuer = url.searchParams.has("iss")
      ? (url.searchParams.get("iss") ?? "")
      : undefined
    try {
      const usesPinnedSharedCallback = statePayload.authorizationResponseIssuerRequired === false
        && usesPinnedSharedOAuthCallback(connection)
      const validation = validateMcpAuthorizationResponseIssuer({
        expectedIssuer: connection.oauthConfiguration?.manualOAuthEndpoints
          ? new URL(connection.oauthConfiguration.manualOAuthEndpoints.authorizationEndpoint).origin
          : configuredIssuer,
        discoveryState: connection.oauthConfiguration?.manualOAuthEndpoints
          ? manualOAuthState(connection.oauthConfiguration.manualOAuthEndpoints, connection.url)
          : connection.oauthConfiguration?.discovery,
        responseIssuer,
        mixUpDefense: callbackMode === "isolated-v1"
          ? "distinct-redirect-uri"
          : callbackMode === "legacy-v1"
            ? "legacy"
            : usesPinnedSharedCallback
              ? "pinned-transaction"
              : "response-issuer",
      })
      validatedResponseIssuer = validation.ignoredResponseIssuer === undefined ? responseIssuer : undefined
      if (validation.ignoredResponseIssuer !== undefined) {
        logger.warn("external_mcp_connect_callback_untrusted_issuer_ignored", {
          connection_id: connection.id,
          organization_id: statePayload.organizationId,
          mix_up_defense: validation.defense,
        })
      }
    } catch (error) {
      try {
        await abandonAuthorization(connection, state, member, input.requestId)
      } catch (cleanupError) {
        logger.error("external_mcp_connect_callback_issuer_cleanup_failed", {
          connection_id: connection.id,
          organization_id: statePayload.organizationId,
          ...externalMcpDiagnosticForLog(cleanupError, input.requestId, "AUTH_ISSUER_DISCOVERY"),
        })
      }
      const diagnostic = externalMcpDiagnosticForResponse(error, input.requestId, "AUTH_ISSUER_DISCOVERY")
      await recordConnectFailure(diagnostic)
      logger.error("external_mcp_connect_callback_issuer_validation_failed", {
        connection_id: connection.id,
        organization_id: statePayload.organizationId,
        ...externalMcpDiagnosticForLog(error, input.requestId, "AUTH_ISSUER_DISCOVERY"),
      })
      return mcpOAuthCallbackHtml(completionPage({
        ok: false,
        name: connection.name,
        message: diagnostic.message,
        referenceId: diagnostic.referenceId,
      }), 400)
    }
  }
  const providerErrorCode = url.searchParams.get("error")
  if (providerErrorCode) {
    const callbackError = externalMcpOAuthCallbackError(input.requestId, providerErrorCode)
    try {
      await abandonAuthorization(connection, state, member, input.requestId)
    } catch (error) {
      logger.error("external_mcp_connect_callback_authorization_cleanup_failed", {
        connection_id: connection.id,
        organization_id: statePayload.organizationId,
        ...externalMcpDiagnosticForLog(error, input.requestId, "AUTH_USER_OR_WORKLOAD"),
      })
    }
    await recordConnectFailure(callbackError.diagnostic)
    logger.error("external_mcp_connect_callback_authorization_denied", {
      connection_id: connection.id,
      organization_id: statePayload.organizationId,
      ...externalMcpDiagnosticForLog(callbackError, input.requestId, "AUTH_USER_OR_WORKLOAD"),
    })
    return mcpOAuthCallbackHtml(completionPage({
      ok: false,
      name: connection.name,
      message: callbackError.diagnostic.message,
      referenceId: callbackError.diagnostic.referenceId,
    }), 400)
  }

  if (!code) {
    try {
      await abandonAuthorization(connection, state, member, input.requestId)
    } catch (error) {
      logger.error("external_mcp_connect_callback_missing_code_cleanup_failed", {
        connection_id: connection.id,
        organization_id: statePayload.organizationId,
        ...externalMcpDiagnosticForLog(error, input.requestId, "AUTH_USER_OR_WORKLOAD"),
      })
    }
    return invalidMcpOAuthCallback("Missing authorization code.")
  }
  const canComplete = await withPrimaryReads(async () => {
    const subject = await loadPermissionSubject({ organizationId: connection.organizationId, memberId: starter.memberId })
    if (!subject) return false
    const teamIds = subject.teams.map((team) => normalizeDenTypeId("team", team.id))
    const permissions = await resolveMemberPermissions({
      ...subject,
      adminTeamIds: subject.adminTeams.map((team) => team.id),
      teamIds,
    })
    if (permissions.has("connections.manage")) return true
    if (connection.credentialMode === "shared") return false
    return memberCanUseExternalMcpConnection({ connectionId: connection.id, orgMembershipId: subject.memberId, teamIds })
  })
  if (!canComplete) return accessDenied()
  try {
    await completeAuthorization(
      connection,
      code,
      await callbackRedirectUri(connection),
      member,
      input.requestId,
      state,
      validatedResponseIssuer,
    )
  } catch (error) {
    try {
      await abandonAuthorization(connection, state, member, input.requestId)
    } catch (cleanupError) {
      logger.error("external_mcp_connect_callback_token_cleanup_failed", {
        connection_id: connection.id,
        organization_id: statePayload.organizationId,
        ...externalMcpDiagnosticForLog(cleanupError, input.requestId, "AUTH_TOKEN_ACQUISITION"),
      })
    }
    const diagnostic = externalMcpDiagnosticForResponse(error, input.requestId, "AUTH_TOKEN_ACQUISITION")
    await recordConnectFailure(diagnostic)
    logger.error("external_mcp_connect_callback_token_exchange_failed", {
      connection_id: connection.id,
      organization_id: statePayload.organizationId,
      ...externalMcpDiagnosticForLog(error, input.requestId, "AUTH_TOKEN_ACQUISITION"),
    })
    const fixLink = externalMcpProviderSettingsLink(diagnostic)
    return mcpOAuthCallbackHtml(completionPage({
      ok: false,
      name: connection.name,
      message: diagnostic.message,
      referenceId: diagnostic.referenceId,
      ...(fixLink ? { fixLink } : {}),
    }), 400)
  }
  await rotateReadinessCredentialBinding(connection, statePayload.orgMembershipId)
  if (member) {
    const { bindSlackOAuthMember } = await import("../../slack-assistant/repository.js")
    try {
      await bindSlackOAuthMember(connection, member.orgMembershipId, undefined, { allowRelink: true })
    } catch {
      return mcpOAuthCallbackHtml(completionPage({ ok: false, name: connection.name, message: "Slack was connected for OpenWork, but not linked to the Slack assistant. Reconnect with your own account in this Slack workspace to try again." }), 400)
    }
  }
  const refreshedConnection = await getExternalMcpConnection({ organizationId: connection.organizationId, connectionId: connection.id }, db.$primary)
  const readiness = refreshedConnection ? await checkConnectionReadiness(refreshedConnection, statePayload.orgMembershipId, input.requestId) : null
  if (readiness?.status === "ready") void recordWorkbotConnection({ organizationId: statePayload.organizationId, memberId: statePayload.orgMembershipId }, {
    attemptId: statePayload.nonce, connectionId: connection.id, appId: "external_mcp",
  })
  return mcpOAuthCallbackHtml(completionPage({ ok: true, name: connection.name }))
}

export type McpConnectionOrganizationContext = NonNullable<OrgRouteVariables["organizationContext"]>
export type CreateExternalConnectionBody = z.infer<typeof createExternalConnectionBodySchema>
type ConnectionAccessInput = z.infer<typeof accessInputSchema>

async function callerHasPermission(payload: McpConnectionOrganizationContext, key: PermissionKey): Promise<boolean> {
  return (await memberPermissionsForOrganizationContext(payload)).has(key)
}

const ORG_WIDE_SHARE_DENIED_MESSAGE = "You can't make a connection available to everyone in the organization. Choose specific people or teams instead."

async function orgWideShareDenial(
  c: McpConnectionResponseContext,
  payload: McpConnectionOrganizationContext,
  input: { orgWide: boolean; existingConnectionId?: ExternalMcpConnectionRow["id"] },
): Promise<Response | null> {
  if (!input.orgWide) return null
  if (await callerHasPermission(payload, "sharing.share_org_wide")) return null
  if (input.existingConnectionId) {
    const grants = await listDirectExternalMcpConnectionAccess({
      organizationId: payload.organization.id,
      connectionId: input.existingConnectionId,
    })
    if (grants.some((grant) => grant.orgWide)) return null
  }
  const denied = { ...permissionDeniedResponse("sharing.share_org_wide"), message: ORG_WIDE_SHARE_DENIED_MESSAGE }
  return c.json(denied, 403, permissionFailureHeaders(denied))
}

function memberConnectionCreateDenial(body: z.infer<typeof createConnectionBodySchema>, options: { canShareOrgWide: boolean }): string | null {
  if (body.kind === "native_provider") return "Only workspace owners and admins can set up this service."
  if (body.externalKey) return "Only workspace owners and admins can add connections with a stable key."
  if (body.authType === "apikey" || body.apiKey !== undefined) return "Only workspace owners and admins can add a connection that uses a key."
  if ((body.requestHeaders?.length ?? 0) > 0) return "Only workspace owners and admins can add request headers."
  if (body.oauthClient) return "Only workspace owners and admins can add OAuth app credentials."
  if (body.authType === "oauth" && body.credentialMode !== "per_member") return "Connections you add sign each person in with their own account."
  if (body.access.orgWide && !options.canShareOrgWide) return "Only workspace owners and admins can share a connection with everyone."
  return null
}

function memberManagedAccess(access: ConnectionAccessInput, creatorId: string): ConnectionAccessInput {
  return {
    orgWide: false,
    memberIds: [...new Set([creatorId, ...access.memberIds])],
    teamIds: [...new Set(access.teamIds)],
  }
}
export type UpdateConnectionBody = z.infer<typeof updateConnectionBodySchema>
export type McpConnectionResponseContext = Pick<Context, "json">

export async function createExternalConnectionResponse(
  c: McpConnectionResponseContext,
  payload: McpConnectionOrganizationContext,
  body: CreateExternalConnectionBody,
  externalKey: string | undefined,
  responseStatus: 200 | 201,
  sessionId: string | null | undefined,
  requestId: string,
  apiKeyCaller = false,
  options: { preferredId?: ExternalMcpConnectionRow["id"] } = {},
): Promise<Response> {
  if (isAgentOAuthClientConnection({ oauthClient: body.oauthClient, sessionId })) {
    return c.json({ error: "invalid_request", message: "OAuth client credentials cannot be set from the agent. Add them in the OpenWork Cloud dashboard under Extensions." }, 400)
  }
  const machineCaller = sessionId === "mcp_internal" || apiKeyCaller
  if (machineCaller && body.apiKey !== undefined) {
    return c.json({ error: "secure_entry_required", message: "Do not send keys through the agent or an API key. Create the connection without apiKey; the person adds it in a private field in OpenWork." }, 400)
  }
  if (machineCaller && (body.requestHeaders?.length ?? 0) > 0) {
    return c.json({ error: "secure_entry_required", message: "Do not send request header values through the agent or an API key. Create the connection without requestHeaders; a person adds them in OpenWork." }, 400)
  }
  const requestHeaders = validateExternalMcpRequestHeaders(body.requestHeaders ?? [], body.authType)
  if (!requestHeaders.ok) return c.json({ error: "invalid_request", message: requestHeaders.message }, 400)
  const awaitingSharedKey = body.authType === "apikey" && body.credentialMode === "shared" && !body.apiKey
  if (body.oauthClient && body.authType !== "oauth") {
    return c.json({ error: "invalid_request", message: "oauthClient is only allowed when authType is oauth." }, 400)
  }
  if (body.apiKeyAuthScheme !== undefined && body.authType !== "apikey") {
    return c.json({ error: "invalid_request", message: "apiKeyAuthScheme is only allowed for API-key connections." }, 400)
  }
  if (body.apiKeyAuthScheme !== undefined && !(await callerHasPermission(payload, "connections.manage"))) {
    return c.json({ error: "forbidden", message: "Only workspace owners and admins can configure API-key transport." }, 403)
  }
  const orgWideDenied = await orgWideShareDenial(c, payload, { orgWide: body.access.orgWide })
  if (orgWideDenied) return orgWideDenied
  if (body.authType !== "oauth" && (body.authorizationServerIssuer !== undefined || (body.requestedScopes?.length ?? 0) > 0 || body.requestSelectedScopesOnly === true)) {
    return c.json({ error: "invalid_request", message: "OAuth issuer and scopes are only allowed when authType is oauth." }, 400)
  }
  if (body.credentialMode === "per_member" && (body.authType === "none" || body.apiKey !== undefined)) {
    return c.json({ error: "invalid_request", message: "Individual accounts require OAuth or a personal API key enrolled by each member. Do not supply a shared key." }, 400)
  }
  if (!env.allowPrivateMcpUrls) {
    try {
      await assertPublicUrl(body.url)
    } catch (error) {
      return c.json({ error: "invalid_request", message: error instanceof Error ? error.message : "URL not allowed." }, 400)
    }
  }

  if (body.manualOAuthEndpoints) {
    if (body.authType !== "oauth" || !body.oauthClient?.clientId) {
      return c.json({ error: "invalid_request", message: "Manual sign-in addresses require OAuth and a pre-registered client ID." }, 400)
    }
    if (!(await callerHasPermission(payload, "connections.manage"))) return c.json({ error: "forbidden", message: "Only workspace owners and admins can configure manual sign-in addresses." }, 403)
    if (!env.allowPrivateMcpUrls) {
      try { await Promise.all(Object.values(body.manualOAuthEndpoints).map((url) => assertPublicUrl(url))) }
      catch (error) { return c.json({ error: "invalid_request", message: error instanceof Error ? error.message : "URL not allowed." }, 400) }
    }
  }
  const oauthConfiguration = externalMcpOAuthConfigurationDefaults({
    url: body.url,
    authorizationServerIssuer: body.authorizationServerIssuer,
    requestedScopes: body.requestedScopes,
  })
  if (body.requestSelectedScopesOnly === true && oauthConfiguration.requestedScopes.length === 0) {
    return c.json({ error: "invalid_request", message: REQUEST_SELECTED_SCOPES_ONLY_NEEDS_SCOPES }, 400)
  }
  if (body.authType === "oauth" && !body.manualOAuthEndpoints) {
    const denial = await automaticOAuthSetupDenial({
      serverUrl: body.url,
      fetch: withExternalMcpRequestHeaders(externalMcpDiscoveryFetch, body.url, requestHeaders.headers),
    })
    if (denial) return c.json({ error: "invalid_request", message: denial }, 400)
  }
  const created = await createExternalMcpConnection({
    organizationId: payload.organization.id,
    name: body.name,
    externalKey,
    url: body.url,
    authType: body.authType,
    credentialMode: body.credentialMode,
    exposeDirectly: body.exposeDirectly,
    apiKey: body.apiKey ?? null,
    apiKeyAuthScheme: body.apiKeyAuthScheme ?? "bearer",
    requestHeaders: requestHeaders.headers,
    oauthConfiguration: body.authType === "oauth" ? {
      version: 1,
      ...oauthConfiguration,
      ...(body.requestSelectedScopesOnly === true ? { requestSelectedScopesOnly: true } : {}),
      ...(body.manualOAuthEndpoints ? { manualOAuthEndpoints: body.manualOAuthEndpoints } : {}),
    } : null,
    createdByOrgMembershipId: payload.currentMember.id,
    access: {
      orgWide: body.access.orgWide,
      memberIds: body.access.memberIds.map((id) => normalizeDenTypeId("member", id)),
      teamIds: body.access.teamIds.map((id) => normalizeDenTypeId("team", id)),
    },
    ...(options.preferredId ? { id: options.preferredId } : {}),
  })

  const oauthClient = body.authType === "oauth" ? body.oauthClient ?? externalMcpPresetOAuthClient(body.url) : undefined
  if (oauthClient) {
    const callbackMode = created.oauthConfiguration?.callbackMode ?? "legacy-v1"
    await upsertOrgOAuthClient({
      organizationId: payload.organization.id,
      providerId: created.id,
      clientId: oauthClient.clientId,
      clientSecret: "clientSecret" in oauthClient ? oauthClient.clientSecret ?? null : null,
      extra: {
        enterpriseMcpRegistrationSource: "pre-registered",
        registrationContractVersion: 2,
        registeredRedirectUri: externalMcpCallbackUrl({ connectionId: created.id, callbackMode }),
        authorizationServerIssuer: oauthConfiguration.authorizationServerIssuer ?? undefined,
        tokenEndpointAuthMethod: oauthClient.tokenEndpointAuthMethod,
      },
      createdByOrgMembershipId: payload.currentMember.id,
    })
  }

  if (body.authType !== "oauth" && body.credentialMode === "shared" && !awaitingSharedKey) {
    try {
      await connectExternalMcp(created, await callbackRedirectUri(created), undefined, undefined, requestId)
      if (body.authType === "none") {
        await markExternalMcpConnectionConnected(created.id)
      }
    } catch (error) {
      await deleteExternalMcpConnection({ organizationId: payload.organization.id, connectionId: created.id })
      const diagnostic = externalMcpDiagnosticForResponse(error, requestId, "MCP_INITIALIZE")
      logger.error("external_mcp_connection_validation_failed", {
        connection_id: created.id,
        organization_id: payload.organization.id,
        connection_endpoint: safeExternalMcpEndpointForLog(created.url),
        ...externalMcpDiagnosticForLog(error, requestId, "MCP_INITIALIZE"),
      })
      return c.json({
        error: "connection_validation_failed",
        message: `Could not validate "${created.name}": ${diagnostic.message} Reference: ${diagnostic.referenceId}.`,
        diagnostic,
      }, 502)
    }
  }

  let refreshed = await getExternalMcpConnection({ organizationId: payload.organization.id, connectionId: created.id }, db.$primary)
  if (refreshed && body.authType !== "oauth" && body.credentialMode === "shared" && !awaitingSharedKey) {
    await checkConnectionReadiness(refreshed, payload.currentMember.id, requestId)
    refreshed = await getExternalMcpConnection({ organizationId: payload.organization.id, connectionId: created.id }, db.$primary)
  }
  const response = await toConnectionResponse(refreshed ?? created, {
    fresh: true,
    callerOrgMembershipId: payload.currentMember.id,
    callerCanRemoveAnyConnection: await callerHasPermission(payload, "connections.delete"),
    createdByName: resolveCreatorName(await organizationMembers(payload), (refreshed ?? created).createdByOrgMembershipId),
    includeAccess: true,
    includeManualOAuthEndpoints: await callerHasPermission(payload, "connections.view"),
    requiredBy: [],
    identityManagedBy: [],
    requiredAuthTypes: new Set(),
  })
  const responseBody = {
    ...response,
    links: memberConnectLinks(refreshed ?? created),
    ...(awaitingSharedKey ? credentialPromptResponseFields(mcpConnectionKeyPrompt(created)) : {}),
  }
  captureConnectorAdded({ connection: created, userId: payload.currentMember.userId, source: "direct" })
  return responseStatus === 201 ? c.json(responseBody, 201) : c.json(responseBody)
}

export async function replaceExternalConnectionResponse(
  c: McpConnectionResponseContext,
  payload: McpConnectionOrganizationContext,
  body: UpdateConnectionBody,
  connection: ExternalMcpConnectionRow,
  canUpdateAnyConnection: boolean,
  session: OrgRouteVariables["session"],
  requestId: string,
): Promise<Response> {
  const apiKeyAuthScheme = body.authType === "apikey" ? body.apiKeyAuthScheme ?? connection.apiKeyAuthScheme : "bearer"
  const identityChanged = normalizeExternalMcpIdentityUrl(connection.url) !== normalizeExternalMcpIdentityUrl(body.url)
    || (Boolean(connection.oauthConfiguration?.manualOAuthEndpoints || body.manualOAuthEndpoints) && new URL(connection.url).href !== new URL(body.url).href)
    || connection.authType !== body.authType
    || connection.credentialMode !== body.credentialMode
    || connection.apiKeyAuthScheme !== apiKeyAuthScheme
  const oauthConfigurationDefaults = externalMcpOAuthConfigurationDefaults({
    url: body.url,
    authorizationServerIssuer: body.authorizationServerIssuer !== undefined
      ? body.authorizationServerIssuer
      : !identityChanged && connection.authType === "oauth"
        ? connection.oauthConfiguration?.authorizationServerIssuer ?? undefined
        : undefined,
    requestedScopes: body.requestedScopes
      ?? (!identityChanged && connection.authType === "oauth"
        && connection.oauthConfiguration?.requestedScopes.length
        ? connection.oauthConfiguration.requestedScopes
        : undefined),
  })
  const storedRequestSelectedScopesOnly = connection.authType === "oauth" && connection.oauthConfiguration?.requestSelectedScopesOnly === true
  const requestSelectedScopesOnly = body.authType === "oauth"
    && (body.requestSelectedScopesOnly
      ?? (!identityChanged && storedRequestSelectedScopesOnly && oauthConfigurationDefaults.requestedScopes.length > 0))
  if (requestSelectedScopesOnly && oauthConfigurationDefaults.requestedScopes.length === 0) {
    return c.json({ error: "invalid_request", message: REQUEST_SELECTED_SCOPES_ONLY_NEEDS_SCOPES }, 400)
  }
  const manualOAuthEndpoints = body.manualOAuthEndpoints === undefined
    ? (!identityChanged ? connection.oauthConfiguration?.manualOAuthEndpoints : undefined)
    : body.manualOAuthEndpoints ?? undefined
  if (body.manualOAuthEndpoints !== undefined) {
    if (body.authType !== "oauth") return c.json({ error: "invalid_request", message: "Manual sign-in addresses are only allowed for OAuth." }, 400)
    if (!(await callerHasPermission(payload, "connections.manage"))) return c.json({ error: "forbidden", message: "Only workspace owners and admins can configure manual sign-in addresses." }, 403)
  }
  if (manualOAuthEndpoints) {
    const savedClient = !body.oauthClient && !identityChanged ? await getOrgOAuthClient(payload.organization.id, connection.id) : null
    const client = body.oauthClient ?? savedClient
    if (savedClient && isSdkRegisteredOAuthClient(savedClient.extra)) return c.json({ error: "invalid_request", message: "Manual sign-in addresses require an administrator-supplied OAuth client, not an automatically registered app." }, 400)
    if (!client?.clientId) return c.json({ error: "invalid_request", message: "Manual sign-in addresses require a pre-registered client ID." }, 400)
    if (!env.allowPrivateMcpUrls) {
      try { await Promise.all(Object.values(manualOAuthEndpoints).map((url) => assertPublicUrl(url))) }
      catch (error) { return c.json({ error: "invalid_request", message: error instanceof Error ? error.message : "URL not allowed." }, 400) }
    }
  }
  const shouldWriteOAuthConfiguration = body.authType !== "oauth"
    || connection.authType !== "oauth"
    || connection.oauthConfiguration !== null
    || body.authorizationServerIssuer !== undefined
    || body.requestedScopes !== undefined
    || body.requestSelectedScopesOnly !== undefined
    || body.manualOAuthEndpoints !== undefined
  const oauthConfiguration: ExternalMcpOAuthConfiguration | null | undefined = !shouldWriteOAuthConfiguration
    ? undefined
    : body.authType === "oauth"
      ? {
          version: 1,
          authorizationServerIssuer: oauthConfigurationDefaults.authorizationServerIssuer,
          requestedScopes: oauthConfigurationDefaults.requestedScopes,
          ...(requestSelectedScopesOnly ? { requestSelectedScopesOnly: true } : {}),
          ...(manualOAuthEndpoints ? { manualOAuthEndpoints } : {}),
          ...(body.manualOAuthEndpoints === undefined && !identityChanged && connection.authType === "oauth" && connection.oauthConfiguration?.discovery
            ? { discovery: connection.oauthConfiguration.discovery }
            : {}),
          callbackMode: (connection.authType === "oauth" ? connection.oauthConfiguration?.callbackMode : undefined)
            ?? (connection.authType === "oauth" ? "legacy-v1" : "shared-v1"),
        }
      : null
  const marketplaceOwnedFieldsChanged = connection.url !== body.url
    || connection.authType !== body.authType
    || connection.credentialMode !== body.credentialMode
    || body.apiKey !== undefined
    || connection.apiKeyAuthScheme !== apiKeyAuthScheme
    || body.authorizationServerIssuer !== undefined
    || body.requestedScopes !== undefined
    || (body.requestSelectedScopesOnly !== undefined && body.requestSelectedScopesOnly !== storedRequestSelectedScopesOnly)
    || body.manualOAuthEndpoints !== undefined
  const activeBindings = await listActiveExternalMcpConnectionBindings({
    organizationId: payload.organization.id,
    connectionIds: [connection.id],
  })
  if (activeBindings.length > 0 && marketplaceOwnedFieldsChanged) {
    const owners = [...new Set(activeBindings.map((binding) => binding.pluginName))].join(", ")
    return c.json({
      error: "marketplace_managed",
      message: `${owners || "A marketplace plugin"} owns this connection's server and authentication settings. Edit those values in the marketplace definition.`,
    }, 409)
  }

  const sessionId = session?.id
  if (sessionId === "mcp_internal" && (body.apiKey !== undefined || body.oauthClient !== undefined)) {
    return c.json({
      error: "invalid_request",
      message: "Connection credentials cannot be edited from the agent. Use the OpenWork Cloud dashboard under Connections.",
    }, 400)
  }
  if (body.apiKey !== undefined && body.authType !== "apikey") {
    return c.json({ error: "invalid_request", message: "apiKey is only allowed when authType is apikey." }, 400)
  }
  const requestHeaderUpdate = resolveRequestHeaderUpdate({
    stored: connection.requestHeaders,
    update: body.requestHeaders,
    authType: body.authType,
    serverChanged: normalizeExternalMcpIdentityUrl(connection.url) !== normalizeExternalMcpIdentityUrl(body.url),
  })
  if (!requestHeaderUpdate.ok) return c.json({ error: "invalid_request", message: requestHeaderUpdate.message }, 400)
  if (requestHeaderUpdate.changed && sessionId === "mcp_internal" && body.requestHeaders?.some((header) => header.value !== undefined)) {
    return c.json({
      error: "invalid_request",
      message: "Request header values cannot be edited from the agent. Use the OpenWork Cloud dashboard under Connections.",
    }, 400)
  }
  if (requestHeaderUpdate.changed && !(await callerHasPermission(payload, "connections.manage"))) {
    return c.json({ error: "forbidden", message: "Only workspace owners and admins can change request headers." }, 403)
  }
  if (body.apiKeyAuthScheme !== undefined && body.authType !== "apikey") {
    return c.json({ error: "invalid_request", message: "apiKeyAuthScheme is only allowed for API-key connections." }, 400)
  }
  if (body.apiKeyAuthScheme !== undefined && !(await callerHasPermission(payload, "connections.manage"))) {
    return c.json({ error: "forbidden", message: "Only workspace owners and admins can configure API-key transport." }, 403)
  }
  const orgWideDenied = await orgWideShareDenial(c, payload, { orgWide: body.access.orgWide, existingConnectionId: connection.id })
  if (orgWideDenied) return orgWideDenied
  if (body.oauthClient && body.authType !== "oauth") {
    return c.json({ error: "invalid_request", message: "oauthClient is only allowed when authType is oauth." }, 400)
  }
  const existingOAuthClient = body.oauthClient
    ? await getOrgOAuthClient(payload.organization.id, connection.id)
    : null
  const preservedTokenEndpointAuthMethod = body.oauthClient
    && existingOAuthClient?.clientId === body.oauthClient.clientId
    ? tokenEndpointAuthMethod(existingOAuthClient.extra?.tokenEndpointAuthMethod)
    : undefined
  if (body.authType !== "oauth" && (
    body.authorizationServerIssuer !== undefined
    || body.requestedScopes !== undefined
    || body.requestSelectedScopesOnly === true
  )) {
    return c.json({ error: "invalid_request", message: "OAuth issuer and scopes are only allowed when authType is oauth." }, 400)
  }
  if (body.credentialMode === "per_member" && (body.authType === "none" || body.apiKey !== undefined)) {
    return c.json({ error: "invalid_request", message: "Individual accounts require OAuth or a personal API key enrolled by each member. Do not supply a shared key." }, 400)
  }

  const apiKey = body.authType === "apikey"
    ? body.apiKey ?? (!identityChanged && connection.authType === "apikey" ? connection.apiKey : null)
    : null
  const awaitingSharedKey = body.authType === "apikey" && body.credentialMode === "shared" && !apiKey
    && connection.authType === "apikey" && connection.credentialMode === "shared" && !connection.apiKey
  if (body.authType === "apikey" && body.credentialMode === "shared" && !apiKey && !awaitingSharedKey) {
    return c.json({
      error: "invalid_request",
      message: usesMemberApiKey(connection)
        ? "Nothing was changed. Switching to one shared key needs a person to enter it: call postMcpConnectionsCredentialPrompt with this connectionId and scope shared."
        : identityChanged
          ? "A replacement apiKey is required when changing an API-key connection's identity."
          : "This API-key connection has no saved key; provide a replacement apiKey.",
    }, 400)
  }

  if (!env.allowPrivateMcpUrls) {
    try {
      await assertPublicUrl(body.url)
    } catch (error) {
      return c.json({ error: "invalid_request", message: error instanceof Error ? error.message : "URL not allowed." }, 400)
    }
  }

  const oauthClientChanged = body.oauthClient !== undefined && (
    body.oauthClient.clientId !== existingOAuthClient?.clientId
    || (body.oauthClient.clientSecret !== undefined && body.oauthClient.clientSecret !== existingOAuthClient?.clientSecret)
    || (body.oauthClient.tokenEndpointAuthMethod !== undefined && body.oauthClient.tokenEndpointAuthMethod !== tokenEndpointAuthMethod(existingOAuthClient?.extra?.tokenEndpointAuthMethod))
  )
  const automaticOAuthIdentityChanged = identityChanged || connection.url !== body.url || requestHeaderUpdate.changed || oauthClientChanged
    || (body.authorizationServerIssuer !== undefined && body.authorizationServerIssuer !== (connection.oauthConfiguration?.authorizationServerIssuer ?? null))
    || (body.requestedScopes !== undefined && oauthScopeSelectionChanged(connection.oauthConfiguration?.requestedScopes ?? [], body.requestedScopes))
    || Boolean(connection.oauthConfiguration?.manualOAuthEndpoints && !manualOAuthEndpoints)
  if (body.authType === "oauth" && !manualOAuthEndpoints && automaticOAuthIdentityChanged) {
    const denial = await automaticOAuthSetupDenial({
      serverUrl: body.url,
      fetch: withExternalMcpRequestHeaders(externalMcpDiscoveryFetch, body.url, requestHeaderUpdate.headers),
    })
    if (denial) return c.json({ error: "invalid_request", message: denial }, 400)
  }

  const shouldValidate = body.authType !== "oauth"
    && body.credentialMode === "shared"
    && !awaitingSharedKey
    && (identityChanged || connection.url !== body.url || body.apiKey !== undefined || requestHeaderUpdate.changed)
  let validatedAt: Date | undefined
  if (shouldValidate) {
    const proposedConnection: ExternalMcpConnectionRow = {
      ...connection,
      name: body.name,
      url: body.url,
      authType: body.authType,
      credentialMode: body.credentialMode,
      oauthConfiguration: oauthConfiguration ?? connection.oauthConfiguration,
      apiKey,
      apiKeyAuthScheme,
      requestHeaders: serializeExternalMcpRequestHeaders(requestHeaderUpdate.headers),
      accessToken: identityChanged ? null : connection.accessToken,
      refreshToken: identityChanged ? null : connection.refreshToken,
      tokenType: identityChanged ? null : connection.tokenType,
      scope: identityChanged ? null : connection.scope,
      expiresAt: identityChanged ? null : connection.expiresAt,
      pendingCodeVerifier: identityChanged ? null : connection.pendingCodeVerifier,
      connectedAt: identityChanged ? null : connection.connectedAt,
    }
    try {
      await connectExternalMcp(
        proposedConnection,
        await callbackRedirectUri(proposedConnection),
        undefined,
        undefined,
        requestId,
      )
      validatedAt = new Date()
    } catch (error) {
      const diagnostic = externalMcpDiagnosticForResponse(error, requestId, "MCP_INITIALIZE")
      logger.error("external_mcp_connection_update_validation_failed", {
        connection_id: connection.id,
        organization_id: payload.organization.id,
        connection_endpoint: safeExternalMcpEndpointForLog(body.url),
        ...externalMcpDiagnosticForLog(error, requestId, "MCP_INITIALIZE"),
      })
      return c.json({
        error: "connection_validation_failed",
        message: `Could not validate "${body.name}": ${diagnostic.message} Reference: ${diagnostic.referenceId}.`,
        diagnostic,
      }, 502)
    }
  }

  const result = await updateExternalMcpConnection({
    organizationId: payload.organization.id,
    connectionId: connection.id,
    expectedUpdatedAt: new Date(body.expectedUpdatedAt),
    name: body.name,
    url: body.url,
    authType: body.authType,
    credentialMode: body.credentialMode,
    ...(body.exposeDirectly !== undefined ? { exposeDirectly: body.exposeDirectly } : {}),
    ...(body.apiKey !== undefined ? { apiKey: body.apiKey } : {}),
    apiKeyAuthScheme,
    ...(requestHeaderUpdate.changed ? { requestHeaders: requestHeaderUpdate.headers } : {}),
    ...(body.oauthClient ? {
      oauthClient: {
        ...body.oauthClient,
        extra: {
          enterpriseMcpRegistrationSource: "pre-registered",
          registrationContractVersion: 2,
          registeredRedirectUri: externalMcpCallbackUrl({
            connectionId: connection.id,
            callbackMode: oauthConfiguration?.callbackMode
              ?? connection.oauthConfiguration?.callbackMode
              ?? (connection.authType === "oauth" ? "legacy-v1" : "shared-v1"),
          }),
          authorizationServerIssuer: oauthConfiguration?.authorizationServerIssuer ?? undefined,
          tokenEndpointAuthMethod: body.oauthClient.tokenEndpointAuthMethod ?? preservedTokenEndpointAuthMethod,
        },
      },
    } : {}),
    ...(oauthConfiguration !== undefined ? { oauthConfiguration } : {}),
    access: {
      orgWide: body.access.orgWide,
      memberIds: body.access.memberIds.map((id) => normalizeDenTypeId("member", id)),
      teamIds: body.access.teamIds.map((id) => normalizeDenTypeId("team", id)),
    },
    updatedByOrgMembershipId: payload.currentMember.id,
    ...(canUpdateAnyConnection ? {} : { createdByOrgMembershipId: payload.currentMember.id }),
    ...(validatedAt ? { validatedAt } : {}),
  })
  if (result.status === "not_found") {
    return c.json({ error: "connection_not_found", message: "Unknown connection." }, 404)
  }
  if (result.status === "conflict") {
    return c.json({
      error: "connection_conflict",
      message: "This connection changed after you opened it. Close the dialog, review the latest settings, and try again.",
    }, 409)
  }
  if (result.status === "marketplace_managed") {
    return c.json({
      error: "marketplace_managed",
      message: "A marketplace plugin now owns this connection's server and authentication settings. Reload before editing.",
    }, 409)
  }

  const context = { memberTeams: [], organizationContext: payload, session } satisfies PluginArchActorContext
  const provenance = await requiredByForConnections({
    context,
    includeAllPluginNames: true,
    rows: [result.connection],
  })
  const response = await toConnectionResponse(result.connection, {
    fresh: true,
    callerOrgMembershipId: payload.currentMember.id,
    callerCanRemoveAnyConnection: await callerHasPermission(payload, "connections.delete"),
    createdByName: resolveCreatorName(await organizationMembers(payload), result.connection.createdByOrgMembershipId),
    includeAccess: true,
    includeManualOAuthEndpoints: await callerHasPermission(payload, "connections.view"),
    requiredBy: provenance.requiredBy.get(result.connection.id) ?? [],
    identityManagedBy: provenance.identityManagedBy.get(result.connection.id) ?? [],
    requiredAuthTypes: provenance.requiredAuthTypes.get(result.connection.id) ?? new Set(),
  })
  return c.json({
    ...response,
    identityChanged: result.identityChanged,
    reconnectionRequired: result.reconnectionRequired,
    ...(awaitingSharedKey ? credentialPromptResponseFields(mcpConnectionKeyPrompt(result.connection)) : {}),
  })
}

async function switchToSharedApiKey(
  c: McpConnectionResponseContext,
  payload: McpConnectionOrganizationContext,
  input: { connectionId: ExternalMcpConnectionRow["id"]; apiKey: string; expectedUpdatedAt: Date; requestId: string },
): Promise<Response> {
  const { connectionId, apiKey, expectedUpdatedAt, requestId } = input
  const connection = await getExternalMcpConnection({ organizationId: payload.organization.id, connectionId })
  if (!connection) return c.json({ error: "connection_not_found", message: "Unknown connection." }, 404)
  if (connection.updatedAt.getTime() !== expectedUpdatedAt.getTime() || connection.kind !== "external_mcp" || !usesMemberApiKey(connection)) {
    return c.json({ error: "connection_conflict", message: "This connection changed after the request. Ask the agent to check it again." }, 409)
  }
  const canUpdateAnyConnection = await callerHasPermission(payload, "connections.update")
  if (!canUpdateAnyConnection && connection.createdByOrgMembershipId !== payload.currentMember.id) {
    return c.json({ error: "forbidden", message: "Only the workspace owner, people allowed to edit any connection, or the connection creator can change how this connection signs in." }, 403)
  }
  const proposed: ExternalMcpConnectionRow = { ...connection, credentialMode: "shared", apiKey, connectedAt: null }
  try {
    await connectExternalMcp(proposed, await callbackRedirectUri(proposed), undefined, undefined, requestId)
  } catch (error) {
    logger.warn("external_mcp_shared_key_rejected", { connection_id: connectionId, request_id: requestId })
    const diagnostic = externalMcpDiagnosticForResponse(error, requestId, "MCP_INITIALIZE")
    const rejected = diagnostic.httpStatus === 401 || diagnostic.httpStatus === 403
    return c.json({
      error: rejected ? "credential_rejected" : "connection_validation_failed",
      message: rejected ? `${connection.name} did not accept this key.` : `Could not reach ${connection.name} to check this key.`,
    }, rejected ? 400 : 502)
  }
  const result = await updateExternalMcpConnection({
    organizationId: payload.organization.id,
    connectionId,
    expectedUpdatedAt,
    name: connection.name,
    url: connection.url,
    authType: "apikey",
    credentialMode: "shared",
    apiKey,
    apiKeyAuthScheme: connection.apiKeyAuthScheme,
    access: directAccessInput(await listDirectExternalMcpConnectionAccess({ organizationId: payload.organization.id, connectionId }, db.$primary)),
    updatedByOrgMembershipId: payload.currentMember.id,
    ...(canUpdateAnyConnection ? {} : { createdByOrgMembershipId: payload.currentMember.id }),
    validatedAt: new Date(),
  })
  if (result.status === "not_found") return c.json({ error: "connection_not_found", message: "Unknown connection." }, 404)
  if (result.status === "marketplace_managed") {
    return c.json({ error: "marketplace_managed", message: "A marketplace plugin manages this connection's key. Change it in the marketplace definition." }, 409)
  }
  if (result.status === "conflict") {
    return c.json({ error: "connection_conflict", message: "This connection changed after the request. Ask the agent to check it again." }, 409)
  }
  const readiness = await checkConnectionReadiness(result.connection, payload.currentMember.id, requestId)
  return c.json({ ok: true, connectionId, readiness: { status: readiness.status, checkedAt: readiness.checkedAt } })
}

async function memberMayEnterOwnApiKey(payload: McpConnectionOrganizationContext, connectionId: ExternalMcpConnectionRow["id"], teams: MemberTeamSummary[]): Promise<boolean> {
  const directGrants = await listDirectExternalMcpConnectionAccess({ organizationId: payload.organization.id, connectionId })
  if (!directGrants.some((grant) => grant.orgWide || grant.orgMembershipId === payload.currentMember.id || teams.some((team) => team.id === grant.teamId))) return false
  return memberCanUseExternalMcpConnection({ connectionId, orgMembershipId: payload.currentMember.id, teamIds: teams.map((team) => team.id) })
}

function directAccessInput(grants: Awaited<ReturnType<typeof listDirectExternalMcpConnectionAccess>>) {
  return {
    orgWide: grants.some((grant) => grant.orgWide),
    memberIds: [...new Set(grants.flatMap((grant) => grant.orgMembershipId ? [grant.orgMembershipId] : []))],
    teamIds: [...new Set(grants.flatMap((grant) => grant.teamId ? [grant.teamId] : []))],
  }
}

export async function deleteExternalConnection(
  c: McpConnectionResponseContext,
  payload: McpConnectionOrganizationContext,
  connection: ExternalMcpConnectionRow,
): Promise<{ deleted: boolean; response?: Response }> {
  const canDeleteAnyConnection = await callerHasPermission(payload, "connections.delete")
  if (!canDeleteAnyConnection && connection.createdByOrgMembershipId !== payload.currentMember.id) {
    return {
      deleted: false,
      response: c.json({
        error: "forbidden",
        message: "Only the workspace owner, people allowed to remove any connection, or the connection creator can remove this MCP connection.",
      }, 403),
    }
  }

  const deleted = canDeleteAnyConnection
    ? await deleteExternalMcpConnection({
        organizationId: payload.organization.id,
        connectionId: connection.id,
      })
    : await deleteExternalMcpConnection({
        organizationId: payload.organization.id,
        connectionId: connection.id,
        createdByOrgMembershipId: payload.currentMember.id,
      })
  return { deleted }
}

export type CreateNativeProviderConnectionBody = z.infer<typeof createNativeProviderConnectionBodySchema>

export async function createNativeProviderConnectionResponse(
  c: McpConnectionResponseContext,
  payload: McpConnectionOrganizationContext,
  body: CreateNativeProviderConnectionBody,
  options: {
    preferredId?: ExternalMcpConnectionRow["id"]
    externalKey?: string
    access?: ExternalMcpAccessInput
    tenantId?: string
  } = {},
): Promise<Response> {
  const access = options.access ?? { orgWide: true, memberIds: [], teamIds: [] }
  const orgWideDenied = await orgWideShareDenial(c, payload, { orgWide: access.orgWide })
  if (orgWideDenied) return orgWideDenied
  const provider = getNativeOAuthProvider(body.nativeProviderKey)
  if (!provider) {
    return c.json({ error: "invalid_request", message: `"${body.nativeProviderKey}" is not a known native OAuth provider.` }, 400)
  }
  const unknownFeatures = (body.oauthClient.features ?? []).filter((feature) => !Object.hasOwn(provider.optionalFeatures ?? {}, feature))
  if (unknownFeatures.length > 0) {
    return c.json({ error: "invalid_request", message: `Unknown optional feature(s): ${unknownFeatures.join(", ")}.` }, 400)
  }
  const tenantId = options.tenantId === undefined ? null : normalizeEntraTenantId(options.tenantId)
  if (options.tenantId !== undefined && (!provider.tenantIdExtraKey || !tenantId)) {
    return c.json({
      error: "invalid_request",
      message: provider.tenantIdExtraKey
        ? "A valid Microsoft Entra tenant ID (GUID) or verified tenant domain is required."
        : `tenantId is not supported for "${provider.providerId}".`,
    }, 400)
  }
  if (options.externalKey) {
    const existing = await getExternalMcpConnectionByExternalKey({ organizationId: payload.organization.id, externalKey: options.externalKey })
    if (existing) {
      return c.json({ error: "external_key_exists", message: `A connection with externalKey "${options.externalKey}" already exists (${existing.id}).` }, 409)
    }
  }
  const extra = {
    ...(body.oauthClient.features ? { features: body.oauthClient.features } : {}),
    ...(provider.tenantIdExtraKey && tenantId ? { [provider.tenantIdExtraKey]: tenantId } : {}),
  }
  const created = await createExternalMcpConnection({
    organizationId: payload.organization.id,
    name: body.name,
    ...(options.externalKey ? { externalKey: options.externalKey } : {}),
    url: provider.websiteUrl,
    authType: "oauth",
    kind: "native_provider",
    nativeProviderKey: provider.providerId,
    credentialMode: "per_member",
    createdByOrgMembershipId: payload.currentMember.id,
    access,
    ...(options.preferredId ? { id: options.preferredId } : {}),
  })
  await upsertOrgOAuthClient({
    organizationId: payload.organization.id,
    providerId: created.id,
    clientId: body.oauthClient.clientId,
    clientSecret: body.oauthClient.clientSecret ?? null,
    ...(Object.keys(extra).length > 0 ? { extra } : {}),
    createdByOrgMembershipId: payload.currentMember.id,
  })
  const response = await toConnectionResponse(created, {
    fresh: true,
    callerOrgMembershipId: payload.currentMember.id,
    callerCanRemoveAnyConnection: await callerHasPermission(payload, "connections.delete"),
    createdByName: resolveCreatorName(await organizationMembers(payload), created.createdByOrgMembershipId),
    includeAccess: true,
    requiredBy: [],
    identityManagedBy: [],
    requiredAuthTypes: new Set(),
  })
  captureConnectorAdded({ connection: created, userId: payload.currentMember.userId, source: "direct" })
  return c.json({ ...response, links: memberConnectLinks(created) })
}

export function registerMcpConnectionRoutes<T extends { Variables: OrgRouteVariables & RequestIdVariables }>(app: Hono<T>) {
  app.get(
    "/oauth/client-metadata.json",
    describeRoute({
      tags: ["Authentication"],
      security: [],
      summary: "OpenWork external MCP OAuth client metadata",
      description: "Public client metadata document for URL-based OAuth client registration. It contains no deployment secrets.",
      responses: {
        200: jsonResponse("Client metadata.", clientMetadataResponseSchema),
      },
    }),
    publicRoute,
    (c) => {
      c.header("Cache-Control", "public, max-age=300")
      const clientId = externalMcpClientMetadataUrl()
      return c.json({
        client_id: clientId,
        client_name: "OpenWork" as const,
        application_type: "web" as const,
        redirect_uris: [externalMcpSharedCallbackUrl()],
        grant_types: ["authorization_code", "refresh_token"] as const,
        response_types: ["code"] as const,
        token_endpoint_auth_method: "none" as const,
      })
    },
  )

  app.post(
    "/v1/mcp-connections/discover",
    describeRoute({
      "x-mcp": false,
      tags: ["Authentication"],
      summary: "Discover external MCP connection requirements",
      description: "Side-effect-free requirements discovery for any organization member, through the same guarded fetch as connection setup. It performs no client registration, credential write, or connection creation.",
      responses: {
        200: jsonResponse("Requirements discovery result.", requirementsDiscoveryResponseSchema),
        400: jsonResponse("Invalid request.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        502: jsonResponse("Requirements discovery failed.", requirementsDiscoveryFailedSchema),
      },
    }),
    orgMemberRoute(),
    jsonValidator(discoverConnectionBodySchema),
    async (c) => {
      const { url, requestHeaders } = c.req.valid("json")
      const discoveryHeaders = validateExternalMcpRequestHeaders(requestHeaders ?? [], "discover")
      if (!discoveryHeaders.ok) return c.json({ error: "invalid_request" as const, message: discoveryHeaders.message }, 400)
      try {
        const result = await discoverConnectionRequirements({
          serverUrl: url,
          fetch: withExternalMcpRequestHeaders(externalMcpDiscoveryFetch, url, discoveryHeaders.headers),
        })
        return c.json(requirementsForCaller(result, await hasPermission(c, "connections.view")))
      } catch (error) {
        return c.json({
          error: "requirements_discovery_failed" as const,
          message: error instanceof Error ? error.message : "MCP requirements discovery failed.",
        }, 502)
      }
    },
  )

  app.post(
    "/v1/mcp-connections/discover/stream",
    describeRoute({
      tags: ["Authentication"],
      summary: "Stream external MCP connection requirements checks",
      description: "Side-effect-free discovery with ordered SSE check events (aggregate server, resource and provider phases), followed by a result event containing the same requirements as /discover, or a safe error event. No client registration, credential writes or extra probes. Disconnecting cancels discovery.",
      ...{ "x-mcp": false },
      responses: {
        200: {
          description: "SSE check events contain JSON {id: server|resource|provider, status: running|passed|failed|skipped, httpStatus?: number, code?: authentication_required|not_required|issuer_mismatch|unavailable|unsupported}. A result event contains McpRequirementsDiscovery; an error event contains {message: 'The server check could not finish. Try again.'}.",
          content: { "text/event-stream": { schema: { type: "string" } } },
        },
        400: jsonResponse("Invalid request.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
      },
    }),
    orgMemberRoute(),
    jsonValidator(discoverConnectionBodySchema),
    async (c) => {
      const { url, requestHeaders } = c.req.valid("json")
      const discoveryHeaders = validateExternalMcpRequestHeaders(requestHeaders ?? [], "discover")
      if (!discoveryHeaders.ok) return c.json({ error: "invalid_request", message: discoveryHeaders.message }, 400)
      const canViewSettings = await hasPermission(c, "connections.view")
      const response = streamSSE(c, (stream) => streamMcpDiscovery({
        stream,
        signal: c.req.raw.signal,
        cancelStreamOnRequestAbort: true,
        discover: async (signal, onCheck) => requirementsForCaller(await discoverConnectionRequirements({
          serverUrl: url,
          fetch: withExternalMcpRequestHeaders(externalMcpDiscoveryFetch, url, discoveryHeaders.headers),
          signal,
          onCheck,
        }), canViewSettings),
      }))
      response.headers.set("Cache-Control", "no-store")
      return response
    },
  )

  app.post(
    "/v1/mcp-connections/:connectionId/oauth/issuer-review",
    describeRoute({
      "x-mcp": false,
      tags: ["Authentication"],
      summary: "Review a changed External MCP OAuth issuer",
      description: "Requires the Manage connections permission. Repeats live OAuth discovery and either previews the issuers currently advertised by the MCP resource or explicitly confirms one. Confirming an issuer also needs a recent sign-in and is not available to API keys. Confirmation never trusts an unadvertised issuer. Changing issuers invalidates issuer-bound OAuth clients and credentials so members reconnect cleanly.",
      responses: {
        200: jsonResponse("Issuer review result.", issuerReviewResponseSchema),
        400: jsonResponse("Invalid issuer review request.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        403: jsonResponse("The caller needs the Manage connections permission, and a recent interactive sign-in (not an API key) to confirm an issuer.", forbiddenSchema),
        404: jsonResponse("Unknown connection.", connectionNotFoundSchema),
        409: jsonResponse("The connection changed or the requested issuer is not currently advertised.", connectionConflictSchema),
        502: jsonResponse("Live OAuth discovery failed.", requirementsDiscoveryFailedSchema),
      },
    }),
    orgPermissionRoute("connections.manage"),
    paramValidator(connectionParamsSchema),
    jsonValidator(issuerReviewBodySchema),
    async (c) => {
      if (c.req.valid("json").action === "confirm") {
        if (c.get("apiKey")) {
          return c.json({ error: "forbidden", message: "Confirm an issuer from the dashboard; API keys can't do this." }, 403)
        }
        const fresh = ensureFreshPrivilegedSession(c)
        if (!fresh.ok) return c.json(fresh.response, orgAccessFailureStatus(fresh.response))
      }
      const payload = c.get("organizationContext")
      const { connectionId } = c.req.valid("param")
      const externalMcpConnectionId = normalizeDenTypeId("externalMcpConnection", connectionId)
      const connection = await getExternalMcpConnection({
        organizationId: payload.organization.id,
        connectionId: externalMcpConnectionId,
      })
      if (!connection) {
        return c.json({ error: "connection_not_found", message: "Unknown connection." }, 404)
      }
      if (connection.authType !== "oauth") {
        return c.json({ error: "invalid_request", message: "Issuer review is only available for OAuth MCP connections." }, 400)
      }

      let advertisedIssuers: string[]
      try {
        const discovery = await discoverConnectionRequirements({
          serverUrl: connection.url,
          fetch: externalMcpDiscoveryFetch,
        })
        advertisedIssuers = [...new Set(
          discovery.authentication.authorizationServers.map((server) => server.issuer),
        )]
      } catch (error) {
        return c.json({
          error: "requirements_discovery_failed" as const,
          message: error instanceof Error ? error.message : "MCP requirements discovery failed.",
        }, 502)
      }
      if (advertisedIssuers.length === 0) {
        return c.json({
          error: "connection_conflict" as const,
          message: "The MCP resource does not currently advertise an OAuth authorization server.",
        }, 409)
      }

      const body = c.req.valid("json")
      const currentIssuer = connection.oauthConfiguration?.authorizationServerIssuer ?? null
      if (body.action === "preview") {
        return c.json({
          currentIssuer,
          advertisedIssuers,
          reviewRequired: connection.oauthIssuerReviewRequiredAt !== null,
        })
      }
      if (!advertisedIssuers.includes(body.authorizationServerIssuer)) {
        return c.json({
          error: "connection_conflict" as const,
          message: "The selected issuer is not currently advertised by this MCP resource. Refresh the review before confirming.",
        }, 409)
      }

      const result = await confirmExternalMcpIssuerReview({
        organizationId: payload.organization.id,
        connectionId: externalMcpConnectionId,
        expectedUpdatedAt: new Date(body.expectedUpdatedAt),
        authorizationServerIssuer: body.authorizationServerIssuer,
      })
      if (result.status === "not_found") {
        return c.json({ error: "connection_not_found", message: "Unknown connection." }, 404)
      }
      if (result.status === "conflict") {
        return c.json({
          error: "connection_conflict" as const,
          message: "This connection changed while the issuer was being reviewed. Reload and review the current provider metadata again.",
        }, 409)
      }
      return c.json({
        currentIssuer: result.connection.oauthConfiguration?.authorizationServerIssuer ?? null,
        advertisedIssuers,
        reviewRequired: false,
        issuerChanged: result.issuerChanged,
        reconnectionRequired: result.reconnectionRequired,
        updatedAt: result.connection.updatedAt.toISOString(),
      })
    },
  )

  app.get(
    "/v1/mcp-connections/presets",
    describeRoute({
      "x-mcp": true,
      tags: ["Capability Sources"],
      summary: "List predefined External MCP Connection presets",
      description: "Common third-party MCP servers (Notion, Linear, Stripe, Slack, ...) an admin can add with one click, prefilled with a real name and URL. Presets that need a pre-registered OAuth app include oauthCallbackUrl, the redirect URL to register in it. registrationStatus says what OpenWork last learned about signing in to each provider (for example dynamic_refused: the provider only accepts apps it approved), and is absent until checked.",
      responses: {
        200: jsonResponse("Presets.", externalMcpPresetListResponseSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
      },
    }),
    orgMemberRoute(),
    async (c) => {
      const registration = await mcpRegistrationStatusByPreset()
      const oauthCallbackUrl = externalMcpSharedCallbackUrlIfConfigured()
      return c.json({
        presets: externalMcpPresetsForCatalog().map((preset) => externalMcpPresetForResponse(preset, {
          registrationStatus: registration.get(preset.presetId),
          oauthCallbackUrl,
        })),
      })
    },
  )

  app.post(
    "/v1/mcp-connections/resolve",
    describeRoute({
      "x-mcp": false,
      tags: ["Authentication"],
      summary: "Resolve a free-form query to an MCP server",
      description: "Admin-only, side-effect-free smart resolution for the add-connection flow. Accepts a URL, a bare host, or a product name (\"vercel\"), matches curated presets, probes bounded well-known endpoint candidates through the SSRF-guarded discovery fetch, and returns the winning URL with its requirements discovery. It performs no client registration, credential write, or connection creation.",
      responses: {
        200: jsonResponse("Resolution result (not_found is a successful outcome).", resolveConnectionResponseSchema),
        400: jsonResponse("Invalid request.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        403: jsonResponse("Only workspace owners and admins can resolve MCP servers.", forbiddenSchema),
      },
    }),
    orgPermissionRoute("connections.manage"),
    jsonValidator(resolveConnectionBodySchema),
    async (c) => {
      const { query } = c.req.valid("json")

      const presets = externalMcpPresetsForCatalog()

      const classification = classifyResolveQuery(query)
      if (classification.kind === "invalid") {
        return c.json({ resolution: "not_found" as const, attempted: [], reason: classification.reason })
      }

      const preset = matchPresetForQuery(query, presets)
      const candidates = preset ? [preset.url] : resolveCandidateUrls(classification)
      const guessed = !preset && classification.kind === "name"
      const probes = await Promise.all(candidates.map(async (candidateUrl) => {
        try {
          const discovery = await discoverConnectionRequirements({
            serverUrl: candidateUrl,
            fetch: externalMcpDiscoveryFetch,
            timeoutMs: MCP_RESOLVE_PROBE_TIMEOUT_MS,
          })
          return { url: candidateUrl, discovery }
        } catch {
          return null
        }
      }))
      const match = probes.find((probe) => probe !== null && discoveryQualifiesAsMcp(probe.discovery, { guessed })) ?? null
      const canViewSettings = match ? await hasPermission(c, "connections.view") : false

      if (preset) {
        return c.json({
          resolution: "preset" as const,
          attempted: candidates,
          preset,
          ...(match ? { match: { url: match.url, suggestedName: preset.displayName, discovery: requirementsForCaller(match.discovery, canViewSettings) } } : {}),
        })
      }
      if (!match) {
        return c.json({ resolution: "not_found" as const, attempted: candidates })
      }
      return c.json({
        resolution: "discovered" as const,
        attempted: candidates,
        match: { url: match.url, suggestedName: suggestConnectionName(match.url), discovery: requirementsForCaller(match.discovery, canViewSettings) },
      })
    },
  )

  app.get(
    "/v1/mcp-connections",
    describeRoute({
      "x-mcp": true,
      tags: ["Capability Sources"],
      summary: "List External MCP Connections",
      description: "scope=usable (default): connections the calling member has been granted (org-wide, direct, or via a team), with per-member connection status. scope=manageable: every org connection with access summaries — workspace owners and admins only. A connection a plugin created for its own MCP server is omitted while every plugin that owns it is archived or deleted; restoring the plugin lists it again.",
      responses: {
        200: jsonResponse("Connections.", connectionListResponseSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        403: jsonResponse("scope=manageable requires a workspace owner or admin.", forbiddenSchema),
      },
    }),
    orgMemberRoute(),
    resolveMemberTeamsMiddleware,
    queryValidator(listConnectionsQuerySchema),
    async (c) => {
      const payload = c.get("organizationContext")
      const { scope } = c.req.valid("query")
      const memberTeams: MemberTeamSummary[] = c.get("memberTeams") ?? []
      const context = { memberTeams, organizationContext: payload, session: c.get("session") } satisfies PluginArchActorContext

      if (scope === "manageable") {
        if (!(await hasPermission(c, "connections.view"))) {
          return c.json({ error: "forbidden", message: "Only workspace owners and admins can list all MCP connections." }, 403)
        }
        const allRows = await listExternalMcpConnections(payload.organization.id)
        const retiredIds = await listRetiredPluginOwnedExternalMcpConnectionIds({
          organizationId: payload.organization.id,
          connectionIds: allRows.map((row) => row.id),
        })
        const rows = allRows.filter((row) => !retiredIds.has(row.id))
        const [provenance, members, reads] = await Promise.all([
          requiredByForConnections({ context, includeAllPluginNames: true, rows }),
          organizationMembers(payload),
          readConnectionResponses({ callerOrgMembershipId: payload.currentMember.id, includeAccess: () => true, organizationId: payload.organization.id, rows }),
        ])
        const canRemoveAnyConnection = await callerHasPermission(payload, "connections.delete")
        const connections = await Promise.all(rows.map((row) =>
          toConnectionResponse(row, {
            callerOrgMembershipId: payload.currentMember.id,
            callerCanRemoveAnyConnection: canRemoveAnyConnection,
            createdByName: resolveCreatorName(members, row.createdByOrgMembershipId),
            includeAccess: true,
            includeManualOAuthEndpoints: true,
            requiredBy: provenance.requiredBy.get(row.id) ?? [],
            identityManagedBy: provenance.identityManagedBy.get(row.id) ?? [],
            requiredAuthTypes: provenance.requiredAuthTypes.get(row.id) ?? new Set(),
            reads,
          })))
        return c.json({ connections })
      }

      const connections = await listMemberUsableConnectionFacts({ context })
      return c.json({ connections })
    },
  )

  app.get(
    "/v1/mcp-connections/:connectionId/tool-policy",
    describeRoute({
      "x-mcp": true,
      tags: ["Capability Sources"],
      summary: "Get the tool policy for an External MCP Connection",
      description: "Returns the admin-managed tool policy for one connection: whether every tool is disabled, the individual tool names that are disabled, and who last changed it. Disabled tools are hidden from capability search and Code Mode and refused when called. Workspace owners and admins only.",
      responses: {
        200: jsonResponse("External MCP tool policy.", connectionToolPolicyResponseSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        403: jsonResponse("The caller must be a workspace owner or admin.", forbiddenSchema),
        404: jsonResponse("Unknown connection.", connectionNotFoundSchema),
      },
    }),
    orgPermissionRoute("connections.view"),
    paramValidator(connectionParamsSchema),
    async (c) => {
      const payload = c.get("organizationContext")
      const { connectionId } = c.req.valid("param")
      const connection = await getExternalMcpConnection({
        organizationId: payload.organization.id,
        connectionId: normalizeDenTypeId("externalMcpConnection", connectionId),
      })
      if (!connection) {
        return c.json({ error: "connection_not_found", message: "Unknown connection." }, 404)
      }
      return c.json({ policy: toToolPolicyResponse(connection.toolPolicy, { includeAttribution: true }) })
    },
  )

  app.put(
    "/v1/mcp-connections/:connectionId/tool-policy",
    describeRoute({
      "x-mcp": true,
      tags: ["Capability Sources"],
      summary: "Update the tool policy for an External MCP Connection",
      description: "Replaces the connection's tool policy with the full desired state: allDisabled plus the complete list of disabled tool names (duplicates are collapsed). The policy takes effect immediately for capability search, Code Mode, and tool execution and records the calling admin as its author.",
      responses: {
        200: jsonResponse("External MCP tool policy updated.", connectionToolPolicyResponseSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        403: jsonResponse("The caller must be a workspace owner or admin.", forbiddenSchema),
        404: jsonResponse("Unknown connection.", connectionNotFoundSchema),
      },
    }),
    orgPermissionRoute("connections.manage"),
    paramValidator(connectionParamsSchema),
    jsonValidator(connectionToolPolicyInputSchema),
    async (c) => {
      const payload = c.get("organizationContext")
      const { connectionId } = c.req.valid("param")
      const externalMcpConnectionId = normalizeDenTypeId("externalMcpConnection", connectionId)
      const connection = await getExternalMcpConnection({
        organizationId: payload.organization.id,
        connectionId: externalMcpConnectionId,
      })
      if (!connection) {
        return c.json({ error: "connection_not_found", message: "Unknown connection." }, 404)
      }

      const body = c.req.valid("json")
      const updatedByName = resolvePolicyEditorLabel(await organizationMembers(payload), payload.currentMember.id)
      const policy: ExternalMcpToolPolicy = {
        version: 1,
        allDisabled: body.allDisabled,
        disabledTools: [...new Set(body.disabledTools)],
        updatedByOrgMembershipId: payload.currentMember.id,
        ...(updatedByName ? { updatedByName } : {}),
        updatedAt: new Date().toISOString(),
      }
      await setExternalMcpConnectionToolPolicy(
        connection.id,
        payload.organization.id,
        policy,
      )
      return c.json({ policy: toToolPolicyResponse(policy, { includeAttribution: true }) })
    },
  )

  app.post(
    "/v1/mcp-connections/readiness-checks",
    describeRoute({
      "x-mcp": true,
      tags: ["Capability Sources"],
      summary: "Check connectors that have no stored status",
      description: "For an admin's connector list. For each listed connector with no stored status: copies any member's still-valid Ready check onto a per-member connector, otherwise checks it (initialize and tools/list, no tools executed) with the shared credential or the caller's own sign-in. Connectors that already have a status are left alone; use the per-connection check to re-check one. Requires connections.manage.",
      responses: {
        200: jsonResponse("What happened to each connector.", readinessChecksResponseSchema),
        400: jsonResponse("Invalid request.", invalidRequestSchema),
        401: jsonResponse("Sign in required.", unauthorizedSchema),
        403: jsonResponse("Connection management permission required.", forbiddenSchema),
      },
    }),
    orgPermissionRoute("connections.manage"),
    jsonValidator(readinessChecksBodySchema),
    async (c) => {
      const payload = c.get("organizationContext")
      const requested = new Set(c.req.valid("json").connectionIds)
      const rows = (await listExternalMcpConnections(payload.organization.id)).filter((row) => requested.has(row.id))
      const { promoted, checked } = await refreshUncheckedReadiness(rows, payload.currentMember.id, c.get("requestId"))
      return c.json({
        results: [...requested].map((connectionId) => {
          const row = rows.find((entry) => entry.id === connectionId)
          const outcome = !row || row.kind !== "external_mcp" ? "not_found" as const
            : promoted.has(connectionId) ? "copied_from_member" as const
            : checked.has(connectionId) ? "checked" as const
            : storedOrganizationReadiness(row) ? "already_checked" as const
            : "not_checkable" as const
          return { connectionId, outcome }
        }),
      })
    },
  )

  app.post(
    "/v1/mcp-connections/:connectionId/check",
    describeRoute({
      "x-mcp": true,
      tags: ["Capability Sources"],
      summary: "Check and record connection readiness",
      description: "Checks initialize and tools/list with Den-managed credentials, without executing tools. Stores the result and time. Requires connections.manage.",
      responses: {
        200: jsonResponse("Recorded readiness check.", z.object({ readiness: connectionReadinessSchema })),
        400: jsonResponse("This connection cannot be checked.", invalidRequestSchema),
        401: jsonResponse("Sign in required.", unauthorizedSchema),
        403: jsonResponse("Connection management permission required.", forbiddenSchema),
        404: jsonResponse("Unknown connection.", connectionNotFoundSchema),
        409: jsonResponse("Sign in or finish setup before checking.", connectionNotReadySchema),
      },
    }),
    orgPermissionRoute("connections.manage"),
    paramValidator(connectionParamsSchema),
    async (c) => {
      const payload = c.get("organizationContext")
      const connection = await getExternalMcpConnection({
        organizationId: payload.organization.id,
        connectionId: normalizeDenTypeId("externalMcpConnection", c.req.valid("param").connectionId),
      })
      if (!connection) return c.json({ error: "connection_not_found", message: "Unknown connection." }, 404)
      if (connection.kind !== "external_mcp") return c.json({ error: "invalid_request", message: "This connection does not support readiness checks." }, 400)
      const credential = await resolveExternalMcpToolCredential(connection, payload.currentMember.id)
      if (!credential.ok) return c.json({ error: "connection_not_ready", message: credential.message, connectionStatus: credential.connectionStatus }, 409)
      return c.json({ readiness: await checkConnectionReadiness(connection, payload.currentMember.id, c.get("requestId")) })
    },
  )

  app.get(
    "/v1/mcp-connections/:connectionId/tools",
    describeRoute({
      "x-mcp": true,
      tags: ["Capability Sources"],
      summary: "List tools exposed by an External MCP Connection",
      description: "Uses the Den-managed credential available to the calling member to read the live MCP tools/list catalog. Granted members can inspect connections available under Your Connections; workspace owners and admins can also inspect connections they manage. Credentials and tool calls are never returned. Use fallback=catalog to see the built-in tool list for a sandbox sample connection you have not connected yet.",
      responses: {
        200: jsonResponse("External MCP tool catalog.", connectionToolListResponseSchema),
        400: jsonResponse("The request is invalid or the connection is a native provider.", connectionToolListBadRequestSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        403: jsonResponse("The caller has not been granted access to this connection.", forbiddenSchema),
        404: jsonResponse("Unknown connection.", connectionNotFoundSchema),
        409: jsonResponse("The connection has no usable credential for this member.", connectionNotReadySchema),
        502: jsonResponse("The upstream MCP tool catalog could not be read.", connectionToolListFailedSchema),
      },
    }),
    orgMemberRoute(),
    resolveMemberTeamsMiddleware,
    paramValidator(connectionParamsSchema),
    queryValidator(connectionToolListQuerySchema),
    async (c) => {
      const payload = c.get("organizationContext")
      const { fallback } = c.req.valid("query")
      const { connectionId } = c.req.valid("param")
      const externalMcpConnectionId = normalizeDenTypeId("externalMcpConnection", connectionId)
      const connection = await getExternalMcpConnection({
        organizationId: payload.organization.id,
        connectionId: externalMcpConnectionId,
      }, fallback === "catalog" ? db.$primary : undefined)
      if (!connection) {
        return c.json({ error: "connection_not_found", message: "Unknown connection." }, 404)
      }
      if (connection.kind !== "external_mcp") {
        return c.json({ error: "invalid_request", message: "Native provider connectors do not expose an MCP tool catalog." }, 400)
      }

      const canViewAnyConnection = await hasPermission(c, "connections.view")
      if (!canViewAnyConnection) {
        const memberTeams: MemberTeamSummary[] = c.get("memberTeams") ?? []
        const canUse = await memberCanUseExternalMcpConnection({
          connectionId: connection.id,
          orgMembershipId: payload.currentMember.id,
          teamIds: memberTeams.map((team) => team.id),
        })
        if (!canUse) {
          return c.json({ error: "forbidden", message: `You have not been granted access to "${connection.name}".` }, 403)
        }
      }

      const credential = await resolveExternalMcpToolCredential(connection, payload.currentMember.id)
      if (!credential.ok) {
        if (
          fallback === "catalog"
          && connection.credentialMode === "per_member"
          && !connection.oauthIssuerReviewRequiredAt
          && credential.connectionStatus.state === "needs_connection"
        ) {
          const catalog = await sandboxConnectionToolCatalog({
            organizationId: payload.organization.id,
            externalKey: connection.externalKey,
            url: connection.url,
          })
          if (catalog) {
            return c.json({
              tools: catalog.map((tool) => ({
                name: tool.name,
                ...(tool.title ? { title: tool.title } : {}),
                ...(tool.description ? { description: tool.description } : {}),
                inputSchema: { type: "object" },
                annotations: { readOnlyHint: tool.readOnly },
              })),
              policy: toToolPolicyResponse(connection.toolPolicy, { includeAttribution: canViewAnyConnection }),
              source: "catalog",
            })
          }
        }
        return c.json({
          error: "connection_not_ready",
          message: credential.message,
          connectionStatus: credential.connectionStatus,
        }, 409)
      }

      try {
        const tools = await listExternalMcpTools(
          connection,
          await callbackRedirectUri(connection),
          credential.member,
          c.get("requestId"),
        )
        return c.json({
          tools: tools.map((tool) => ({
            name: tool.name,
            ...(tool.title ? { title: tool.title } : {}),
            ...(tool.description ? { description: tool.description } : {}),
            inputSchema: tool.inputSchema,
            ...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {}),
            ...(tool.annotations ? {
              annotations: {
                ...(tool.annotations.title ? { title: tool.annotations.title } : {}),
                ...(tool.annotations.readOnlyHint !== undefined ? { readOnlyHint: tool.annotations.readOnlyHint } : {}),
                ...(tool.annotations.destructiveHint !== undefined ? { destructiveHint: tool.annotations.destructiveHint } : {}),
                ...(tool.annotations.idempotentHint !== undefined ? { idempotentHint: tool.annotations.idempotentHint } : {}),
                ...(tool.annotations.openWorldHint !== undefined ? { openWorldHint: tool.annotations.openWorldHint } : {}),
              },
            } : {}),
          })),
          policy: toToolPolicyResponse(connection.toolPolicy, { includeAttribution: canViewAnyConnection }),
          ...(fallback === "catalog" ? { source: "live" } : {}),
        })
      } catch (error) {
        const diagnostic = externalMcpDiagnosticForResponse(error, c.get("requestId"), "MCP_TOOL_DISCOVERY")
        logger.error("external_mcp_tool_catalog_failed", {
          connection_id: connection.id,
          organization_id: payload.organization.id,
          connection_endpoint: safeExternalMcpEndpointForLog(connection.url),
          ...externalMcpDiagnosticForLog(error, c.get("requestId"), "MCP_TOOL_DISCOVERY"),
        })
        return c.json({
          error: "tool_catalog_failed",
          message: `Could not inspect "${connection.name}": ${diagnostic.message} Reference: ${diagnostic.referenceId}.`,
          diagnostic,
        }, 502)
      }
    },
  )

  app.get(
    "/v1/mcp-connections/:connectionId/mcp-apps",
    describeRoute({
      "x-mcp": true,
      tags: ["Capability Sources"],
      summary: "List MCP Apps exposed by an External MCP Connection",
      description: "Enumerates the connection's app-visible MCP App launch tools in the exact reference shape desktop dashboard tiles use. Admin-only.",
      responses: {
        200: jsonResponse("MCP Apps available from this connection.", connectionMcpAppListResponseSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        403: jsonResponse("Only workspace owners and admins can list connection MCP Apps.", forbiddenSchema),
        404: jsonResponse("Unknown connection.", connectionNotFoundSchema),
        409: jsonResponse("The connection has no usable credential for this member.", connectionNotReadySchema),
        502: jsonResponse("The upstream MCP tool catalog could not be read.", connectionToolListFailedSchema),
      },
    }),
    orgPermissionRoute("connections.view"),
    paramValidator(connectionParamsSchema),
    async (c) => {
      const payload = c.get("organizationContext")
      const { connectionId } = c.req.valid("param")
      const externalMcpConnectionId = normalizeDenTypeId("externalMcpConnection", connectionId)
      const connection = await getExternalMcpConnection({
        organizationId: payload.organization.id,
        connectionId: externalMcpConnectionId,
      })
      if (!connection) {
        return c.json({ error: "connection_not_found", message: "Unknown connection." }, 404)
      }
      if (connection.kind !== "external_mcp") {
        return c.json({ error: "invalid_request", message: "Native provider connectors do not expose MCP Apps." }, 400)
      }

      const credential = await resolveExternalMcpToolCredential(connection, payload.currentMember.id)
      if (!credential.ok) {
        return c.json({
          error: "connection_not_ready",
          message: credential.message,
          connectionStatus: credential.connectionStatus,
        }, 409)
      }

      try {
        const tools = await listExternalMcpTools(
          connection,
          await callbackRedirectUri(connection),
          credential.member,
          c.get("requestId"),
        )
        const serverName = connectMcpAppHostServerName(connection.id)
        const apps = tools.flatMap((tool) => {
          if (PROXY_GATEWAY_TOOL_NAMES.has(tool.name)) return []
          if (evaluateToolPolicy(connection.toolPolicy, tool.name).blocked) return []
          const resourceUri = externalMcpAppResourceUri(tool)
          if (!resourceUri || !mcpToolVisibleToApp(tool)) return []
          return [{
            serverName,
            connectionId: connection.id,
            toolName: tool.name,
            projectedToolName: projectedMcpToolName(serverName, tool.name),
            resourceUri,
            title: typeof tool.title === "string" && tool.title.trim() ? tool.title : tool.annotations?.title ?? null,
            description: typeof tool.description === "string" ? tool.description : null,
            requiresInput: mcpToolRequiresInput(tool),
            requiredInputKeys: mcpToolRequiredInputKeys(tool),
            requiresApproval: tool.annotations?.readOnlyHint !== true || tool.annotations?.destructiveHint === true,
          }]
        })
        return c.json({ apps })
      } catch (error) {
        const diagnostic = externalMcpDiagnosticForResponse(error, c.get("requestId"), "MCP_TOOL_DISCOVERY")
        logger.error("external_mcp_app_list_failed", {
          connection_id: connection.id,
          organization_id: payload.organization.id,
          connection_endpoint: safeExternalMcpEndpointForLog(connection.url),
          ...externalMcpDiagnosticForLog(error, c.get("requestId"), "MCP_TOOL_DISCOVERY"),
        })
        return c.json({
          error: "tool_catalog_failed",
          message: `Could not inspect "${connection.name}": ${diagnostic.message} Reference: ${diagnostic.referenceId}.`,
          diagnostic,
        }, 502)
      }
    },
  )

  app.post(
    "/v1/mcp-connections/:connectionId/tools/call",
    describeRoute({
      "x-mcp": false,
      tags: ["Authentication"],
      summary: "Manually run a tool from an External MCP Connection",
      description: "Workspace owner/admin diagnostic runner. Executes one named MCP tool with caller-supplied JSON arguments using the Den-managed shared credential or the calling admin's connected credential. Returns an ephemeral inspection of the actual tools/call HTTP request and response with credential and session headers redacted. The caller must already be granted access to the connection. Credentials, arguments, results, and inspection payloads are never written to logs.",
      responses: {
        200: jsonResponse("The MCP tool completed.", connectionToolRunResponseSchema),
        400: jsonResponse("Invalid tool name or arguments.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        403: jsonResponse("The caller must be a workspace owner/admin, have access, and be allowed by tool policy.", connectionToolRunForbiddenSchema),
        404: jsonResponse("Unknown connection.", connectionNotFoundSchema),
        409: jsonResponse("The connection has no usable credential for this member.", connectionNotReadySchema),
        413: jsonResponse("The tool arguments exceeded the request size limit.", connectionToolRequestTooLargeSchema),
        502: jsonResponse("The upstream MCP tool call failed.", connectionToolRunFailedSchema),
      },
    }),
    orgPermissionRoute("connections.manage"),
    resolveMemberTeamsMiddleware,
    bodyLimit({
      maxSize: MANUAL_MCP_TOOL_REQUEST_MAX_BYTES,
      onError: (c) => c.json({
        error: "payload_too_large",
        message: "Tool arguments must fit within 1 MB.",
      }, 413),
    }),
    paramValidator(connectionParamsSchema),
    jsonValidator(runConnectionToolBodySchema),
    async (c) => {
      const payload = c.get("organizationContext")
      const { connectionId } = c.req.valid("param")
      const { toolName, arguments: toolArguments } = c.req.valid("json")
      const externalMcpConnectionId = normalizeDenTypeId("externalMcpConnection", connectionId)
      const connection = await getExternalMcpConnection({
        organizationId: payload.organization.id,
        connectionId: externalMcpConnectionId,
      })
      if (!connection) {
        return c.json({ error: "connection_not_found", message: "Unknown connection." }, 404)
      }
      if (connection.kind !== "external_mcp") {
        return c.json({ error: "invalid_request", message: "Native provider connectors do not expose MCP tools." }, 400)
      }

      const memberTeams: MemberTeamSummary[] = c.get("memberTeams") ?? []
      const canUse = await memberCanUseExternalMcpConnection({
        connectionId: connection.id,
        orgMembershipId: payload.currentMember.id,
        teamIds: memberTeams.map((team) => team.id),
      })
      if (!canUse) {
        return c.json({ error: "forbidden", message: `You have not been granted access to "${connection.name}".` }, 403)
      }

      const credential = await resolveExternalMcpToolCredential(connection, payload.currentMember.id)
      if (!credential.ok) {
        return c.json({
          error: "connection_not_ready",
          message: credential.message,
          connectionStatus: credential.connectionStatus,
        }, 409)
      }

      const policyDecision = evaluateToolPolicy(connection.toolPolicy, toolName)
      if (policyDecision.blocked) {
        return c.json({
          error: "policy_blocked",
          message: `${toolName} is disabled for your organization.`,
          disabledBy: policyDecision.disabledBy ?? null,
          disabledAt: policyDecision.disabledAt ?? null,
        }, 403)
      }

      const startedAt = Date.now()
      try {
        const inspected = await inspectExternalMcpToolCall({
          connection,
          redirectUri: await callbackRedirectUri(connection),
          toolName,
          args: toolArguments,
          member: credential.member,
          diagnosticReferenceId: c.get("requestId"),
        })
        const durationMs = Date.now() - startedAt
        logger.info("external_mcp_manual_tool_succeeded", {
          connection_id: connection.id,
          organization_id: payload.organization.id,
          org_membership_id: payload.currentMember.id,
          duration_ms: durationMs,
          diagnostic_reference_id: c.get("requestId"),
        })
        return c.json({
          referenceId: c.get("requestId"),
          durationMs,
          result: inspected.result,
          inspection: {
            ...inspected.inspection,
            diagnosis: diagnoseExternalMcpToolCall({ inspection: inspected.inspection, succeeded: true }),
          },
        })
      } catch (error) {
        const diagnostic = externalMcpDiagnosticForResponse(error, c.get("requestId"), "MCP_TOOL_EXECUTION")
        const wireInspection = externalMcpToolCallInspectionForError(error)
        logger.error("external_mcp_manual_tool_failed", {
          connection_id: connection.id,
          organization_id: payload.organization.id,
          org_membership_id: payload.currentMember.id,
          connection_endpoint: safeExternalMcpEndpointForLog(connection.url),
          ...externalMcpDiagnosticForLog(error, c.get("requestId"), "MCP_TOOL_EXECUTION"),
        })
        return c.json({
          error: "tool_execution_failed",
          message: `Could not run "${toolName}" on "${connection.name}": ${diagnostic.message} Reference: ${diagnostic.referenceId}.`,
          diagnostic,
          inspection: {
            ...wireInspection,
            diagnosis: diagnoseExternalMcpToolCall({ inspection: wireInspection, succeeded: false, diagnostic }),
          },
        }, 502)
      }
    },
  )

  app.post(
    "/v1/mcp-connections",
    describeRoute({
      "x-mcp": true,
      tags: ["Capability Sources"],
      summary: "Register a new External MCP Connection for the org",
      description: "Owners and admins can register any server. Other members can add one for themselves: an OAuth server where each person signs in (credentialMode per_member) or a server with no sign-in, shared with specific members or teams but never org-wide; the caller is always kept in its access. Registers a third-party MCP server by name + URL and grants access (org-wide, teams, or members). Use GET /v1/mcp-connections/presets for known server URLs (Notion, Linear, Stripe, Sentry, Slack, Context7). For credentialMode per_member, each member connects their own account afterwards — give the user links.signIn (a one-click browser sign-in page for this connection) when you cannot show a sign-in card, and share links.yourConnections so teammates know where to sign in. For servers with pre-registered OAuth apps, whitelist links.oauthCallback. API-key and OAuth-client credentials cannot be created through the agent surface; use the dashboard.",
      responses: {
        200: jsonResponse("Connection created.", connectionCreatedResponseSchema),
        400: jsonResponse("Invalid request.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        403: jsonResponse("The caller cannot add this kind of connection.", forbiddenSchema),
        409: jsonResponse("The external key is already in use.", externalKeyExistsSchema),
        502: jsonResponse("The upstream MCP server could not be reached.", connectionValidationFailedSchema),
      },
    }),
    orgMemberRoute(),
    jsonValidator(createConnectionBodySchema),
    async (c) => {
      const payload = c.get("organizationContext")
      const parsedBody = c.req.valid("json")
      let body = parsedBody
      if (!(await hasPermission(c, "connections.manage"))) {
        const canShareOrgWide = await hasPermission(c, "sharing.share_org_wide")
        const denial = memberConnectionCreateDenial(parsedBody, { canShareOrgWide })
        if (denial || parsedBody.kind === "native_provider") {
          return c.json({ error: "forbidden", message: denial ?? "Only workspace owners and admins can set up this service." }, 403)
        }
        const memberAccess = memberManagedAccess(parsedBody.access, payload.currentMember.id)
        body = { ...parsedBody, access: canShareOrgWide ? { ...memberAccess, orgWide: parsedBody.access.orgWide } : memberAccess }
      }
      const sessionId = c.get("session")?.id
      if (body.kind === "native_provider") {
        if (isAgentOAuthClientConnection({ oauthClient: body.oauthClient, sessionId })) {
          return c.json({ error: "invalid_request", message: "OAuth client credentials cannot be set from the agent. Add them in the OpenWork Cloud dashboard under Extensions." }, 400)
        }
        return createNativeProviderConnectionResponse(c, payload, body)
      }
      if (body.externalKey) {
        const existing = await getExternalMcpConnectionByExternalKey({
          organizationId: payload.organization.id,
          externalKey: body.externalKey,
        })
        if (existing) {
          return c.json({
            error: "external_key_exists",
            message: `A connection with externalKey "${body.externalKey}" already exists (${existing.id}). Use PUT /v1/mcp-connections/by-key/${body.externalKey} to update it.`,
          }, 409)
        }
      }
      return createExternalConnectionResponse(c, payload, body, body.externalKey, 200, sessionId, c.get("requestId"), Boolean(c.get("apiKey")))
    },
  )

  app.put(
    "/v1/mcp-connections/by-key/:externalKey",
    describeRoute({
      "x-mcp": true,
      tags: ["Capability Sources"],
      summary: "Create or replace an External MCP Connection by stable key",
      description: "Declarative upsert; needs the Manage connections permission (owners and admins by default). Creates a connection when the organization has not used the key, otherwise replaces the keyed connection without changing its stable identity. Replacing a connection someone else created also needs Edit any connection, and making a connection org-wide needs Share with everyone.",
      parameters: [{
        name: "If-Match",
        in: "header",
        required: false,
        description: "Existing connection updatedAt timestamp required by the caller for conditional replacement.",
        schema: { type: "string", format: "date-time" },
      }],
      responses: {
        200: jsonResponse("Connection updated.", connectionUpdatedResponseSchema),
        201: jsonResponse("Connection created.", connectionCreatedResponseSchema),
        400: jsonResponse("Invalid request.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        403: jsonResponse("Only workspace owners and admins can upsert MCP connections.", forbiddenSchema),
        409: jsonResponse("The edit is stale or changes marketplace-owned identity fields.", connectionUpdateConflictSchema),
        502: jsonResponse("The proposed connection could not be validated.", connectionValidationFailedSchema),
      },
    }),
    orgPermissionRoute("connections.manage"),
    paramValidator(externalKeyParamsSchema),
    jsonValidator(upsertExternalConnectionBodySchema),
    async (c) => {
      const payload = c.get("organizationContext")

      const { externalKey } = c.req.valid("param")
      const body = c.req.valid("json")
      const connection = await getExternalMcpConnectionByExternalKey({
        organizationId: payload.organization.id,
        externalKey,
      })
      if (!connection) {
        return createExternalConnectionResponse(c, payload, body, externalKey, 201, c.get("session")?.id, c.get("requestId"), Boolean(c.get("apiKey")))
      }

      const freshSession = ensureFreshPrivilegedSession(c)
      if (!freshSession.ok) {
        return c.json(freshSession.response, 403)
      }
      const canUpdateAnyConnection = await hasPermission(c, "connections.update")
      if (!canUpdateAnyConnection && connection.createdByOrgMembershipId !== payload.currentMember.id) {
        return c.json({
          error: "forbidden",
          message: "Only the workspace owner, people allowed to edit any connection, or the connection creator can edit this MCP connection.",
        }, 403)
      }
      const ifMatch = c.req.header("If-Match")
      if (ifMatch !== undefined && ifMatch !== connection.updatedAt.toISOString()) {
        return c.json({
          error: "connection_conflict",
          message: "This connection changed after you opened it. Close the dialog, review the latest settings, and try again.",
        }, 409)
      }

      return replaceExternalConnectionResponse(c, payload, {
        expectedUpdatedAt: connection.updatedAt.toISOString(),
        name: body.name,
        url: body.url,
        authType: body.authType,
        credentialMode: body.credentialMode,
        exposeDirectly: body.exposeDirectly,
        ...(body.apiKey !== undefined ? { apiKey: body.apiKey } : {}),
        ...(body.apiKeyAuthScheme !== undefined ? { apiKeyAuthScheme: body.apiKeyAuthScheme } : {}),
        ...(body.requestHeaders !== undefined ? { requestHeaders: body.requestHeaders } : {}),
        ...(body.oauthClient !== undefined ? { oauthClient: body.oauthClient } : {}),
        ...(body.manualOAuthEndpoints !== undefined ? { manualOAuthEndpoints: body.manualOAuthEndpoints } : {}),
        ...(body.authorizationServerIssuer !== undefined ? { authorizationServerIssuer: body.authorizationServerIssuer } : {}),
        ...(body.requestedScopes !== undefined ? { requestedScopes: body.requestedScopes } : {}),
        ...(body.requestSelectedScopesOnly !== undefined ? { requestSelectedScopesOnly: body.requestSelectedScopesOnly } : {}),
        access: body.access,
      }, connection, canUpdateAnyConnection, c.get("session"), c.get("requestId"))
    },
  )

  app.delete(
    "/v1/mcp-connections/by-key/:externalKey",
    describeRoute({
      "x-mcp": false,
      tags: ["Authentication"],
      summary: "Remove an External MCP Connection by stable key",
      description: "Idempotently removes the connection identified by the organization-scoped stable key.",
      responses: {
        200: jsonResponse("Removal result.", connectionDeleteByKeyResponseSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        403: jsonResponse("Only the workspace owner (or anyone with the Remove any connection permission) or the connection creator can remove MCP connections.", forbiddenSchema),
      },
    }),
    orgMemberRoute(),
    paramValidator(externalKeyParamsSchema),
    async (c) => {
      const payload = c.get("organizationContext")
      const freshSession = ensureFreshPrivilegedSession(c)
      if (!freshSession.ok) {
        return c.json(freshSession.response, 403)
      }

      const { externalKey } = c.req.valid("param")
      const connection = await getExternalMcpConnectionByExternalKey({
        organizationId: payload.organization.id,
        externalKey,
      })
      if (!connection) return c.json({ ok: true, deleted: false })

      const result = await deleteExternalConnection(c, payload, connection)
      if (result.response) return result.response
      return c.json({ ok: true, deleted: result.deleted })
    },
  )

  app.put(
    "/v1/mcp-connections/:connectionId",
    describeRoute({
      "x-mcp": false,
      tags: ["Authentication"],
      summary: "Edit an External MCP Connection",
      description: "The workspace owner (or anyone with the Edit any connection permission) can edit any connection. Other org members can edit only connections they created. Making a connection org-wide needs the Share with everyone permission. Name and direct access changes preserve credentials. URL, authentication type, or credential-mode changes invalidate the old identity atomically. Secret fields are write-only optional replacements and are never returned. expectedUpdatedAt prevents stale edits.",
      responses: {
        200: jsonResponse("Connection updated.", connectionUpdatedResponseSchema),
        400: jsonResponse("Invalid request.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        403: jsonResponse("Only the workspace owner (or anyone with the Edit any connection permission) or the connection creator can edit MCP connections, and only people who can share with everyone can make a connection org-wide.", forbiddenSchema),
        404: jsonResponse("Unknown connection.", connectionNotFoundSchema),
        409: jsonResponse("The edit is stale or changes marketplace-owned identity fields.", connectionUpdateConflictSchema),
        502: jsonResponse("The proposed API-key or no-auth configuration could not be validated.", connectionValidationFailedSchema),
      },
    }),
    orgMemberRoute(),
    paramValidator(connectionParamsSchema),
    jsonValidator(updateConnectionBodySchema),
    async (c) => {
      const payload = c.get("organizationContext")
      const freshSession = ensureFreshPrivilegedSession(c)
      if (!freshSession.ok) {
        return c.json(freshSession.response, 403)
      }

      const { connectionId } = c.req.valid("param")
      const externalMcpConnectionId = normalizeDenTypeId("externalMcpConnection", connectionId)
      const connection = await getExternalMcpConnection({
        organizationId: payload.organization.id,
        connectionId: externalMcpConnectionId,
      })
      if (!connection) {
        return c.json({ error: "connection_not_found", message: "Unknown connection." }, 404)
      }

      const canUpdateAnyConnection = await hasPermission(c, "connections.update")
      if (!canUpdateAnyConnection && connection.createdByOrgMembershipId !== payload.currentMember.id) {
        return c.json({
          error: "forbidden",
          message: "Only the workspace owner, people allowed to edit any connection, or the connection creator can edit this MCP connection.",
        }, 403)
      }

      return replaceExternalConnectionResponse(
        c,
        payload,
        c.req.valid("json"),
        connection,
        canUpdateAnyConnection,
        c.get("session"),
        c.get("requestId"),
      )
    },
  )

  app.put(
    "/v1/mcp-connections/:connectionId/access",
    describeRoute({
      "x-mcp": true,
      tags: ["Capability Sources"],
      summary: "Replace who can use an External MCP Connection",
      description: "Owners, admins, and the member who added the connection. Full-replace semantics: send the complete desired access set (orgWide, or memberIds + teamIds). Team and member ids come from GET /v1/org. A non-admin creator cannot grant org-wide access and always keeps their own access.",
      responses: {
        200: jsonResponse("Access updated.", connectionResponseSchema),
        400: jsonResponse("Invalid request.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        403: jsonResponse("Only workspace owners, admins, or the member who added the connection can change its access, and only admins can grant org-wide access.", forbiddenSchema),
        404: jsonResponse("Unknown connection.", connectionNotFoundSchema),
      },
    }),
    orgMemberRoute(),
    paramValidator(connectionParamsSchema),
    jsonValidator(replaceAccessBodySchema),
    async (c) => {
      const payload = c.get("organizationContext")
      const { connectionId } = c.req.valid("param")
      const externalMcpConnectionId = normalizeDenTypeId("externalMcpConnection", connectionId)
      const connection = await getExternalMcpConnection({ organizationId: payload.organization.id, connectionId: externalMcpConnectionId })
      const canManageAnyConnection = await hasPermission(c, "connections.manage")
      if (!canManageAnyConnection && connection?.createdByOrgMembershipId !== payload.currentMember.id) {
        return c.json({ error: "forbidden", message: "Only workspace owners, admins, or the person who added this connection can change who can use it." }, 403)
      }
      if (!connection) {
        return c.json({ error: "connection_not_found", message: "Unknown connection." }, 404)
      }

      const requested = c.req.valid("json").access
      const canShareOrgWide = await hasPermission(c, "sharing.share_org_wide")
      if (!canShareOrgWide && requested.orgWide) {
        return c.json({ error: "forbidden", message: "Only workspace owners and admins can share a connection with everyone." }, 403)
      }
      const access = canManageAnyConnection
        ? requested
        : { ...memberManagedAccess(requested, payload.currentMember.id), orgWide: requested.orgWide }
      await replaceExternalMcpConnectionAccess({
        organizationId: payload.organization.id,
        connectionId: externalMcpConnectionId,
        access: {
          orgWide: access.orgWide,
          memberIds: access.memberIds.map((id) => normalizeDenTypeId("member", id)),
          teamIds: access.teamIds.map((id) => normalizeDenTypeId("team", id)),
        },
        createdByOrgMembershipId: payload.currentMember.id,
      })
      const provenance = await requiredByForConnections({
        context: { memberTeams: [], organizationContext: payload, session: c.get("session") },
        includeAllPluginNames: true,
        rows: [connection],
      })
      return c.json(await toConnectionResponse(connection, {
        fresh: true,
        callerOrgMembershipId: payload.currentMember.id,
        callerCanRemoveAnyConnection: await callerHasPermission(payload, "connections.delete"),
        createdByName: resolveCreatorName(await organizationMembers(payload), connection.createdByOrgMembershipId),
        includeAccess: true,
        includeManualOAuthEndpoints: await hasPermission(c, "connections.view"),
        requiredBy: provenance.requiredBy.get(connection.id) ?? [],
        identityManagedBy: provenance.identityManagedBy.get(connection.id) ?? [],
        requiredAuthTypes: provenance.requiredAuthTypes.get(connection.id) ?? new Set(),
      }))
    },
  )

  app.delete(
    "/v1/mcp-connections/:connectionId",
    describeRoute({
      "x-mcp": false,
      tags: ["Authentication"],
      summary: "Remove an External MCP Connection",
      description: "Permanently deletes the connection together with its access grants, stored shared and per-member accounts, OAuth client registration, and plugin MCP requirement bindings. The workspace owner (or anyone with the Remove any connection permission) can remove any connection; other members only the connections they created. Session callers must have signed in recently, within the organization's admin re-authentication window (2 hours unless it sets another; 403 reauth); API-key callers are exempt.",
      responses: {
        200: jsonResponse("The connection was removed.", okSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        403: jsonResponse("Only the workspace owner (or anyone with the Remove any connection permission) or the connection creator can remove MCP connections.", forbiddenSchema),
        404: jsonResponse("Unknown connection.", connectionNotFoundSchema),
      },
    }),
    orgMemberRoute(),
    paramValidator(connectionParamsSchema),
    async (c) => {
      const payload = c.get("organizationContext")
      const freshSession = ensureFreshPrivilegedSession(c)
      if (!freshSession.ok) {
        return c.json(freshSession.response, 403)
      }

      const { connectionId } = c.req.valid("param")
      const externalMcpConnectionId = normalizeDenTypeId("externalMcpConnection", connectionId)
      const connection = await getExternalMcpConnection({ organizationId: payload.organization.id, connectionId: externalMcpConnectionId })
      if (!connection) {
        return c.json({ error: "connection_not_found", message: "Unknown connection." }, 404)
      }

      const result = await deleteExternalConnection(c, payload, connection)
      if (result.response) return result.response
      if (!result.deleted) {
        return c.json({ error: "connection_not_found", message: "Unknown connection." }, 404)
      }
      return c.json({ ok: true })
    },
  )

  app.post(
    "/v1/mcp-connections/:connectionId/removal-request",
    describeAgentRoute({
      tags: ["Capability Sources"],
      operationId: "requestMcpConnectionRemoval",
      "x-mcp": true,
      "x-mcp-search-aliases": ["delete connection", "remove connection", "remove connector", "delete connector", "delete MCP connection", "remove MCP server"],
      summary: "Prepare removing an organization connection",
      description: "Prepares removing one organization connection (connector) from OpenWork and returns a link where the person confirms it. Nothing is removed by this call: the connection, who can use it, its stored accounts and OAuth app are deleted only when the person opens the link and confirms in OpenWork. It never deletes anything in the connected service. Only when the user explicitly asks to remove a connection: first list connections with getMcpConnections and pick the one whose name matches; if several could match, ask the user which one and do not guess. Send its exact name as expectedName. A connection that plugins need is refused unless detachFromPlugins is true, which you may send only after telling the user which plugins use it and they agree. Needs the Remove any connection permission, or having added the connection. Give the person handoff.url and handoff.instructions; afterwards, list connections with getMcpConnections to confirm it is gone.",
      responses: {
        200: jsonResponse("The removal is ready for the person to confirm in OpenWork.", removalRequestResponseSchema),
        400: jsonResponse("Invalid request.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        403: jsonResponse("The caller may not remove this connection.", forbiddenSchema),
        404: jsonResponse("Unknown connection.", connectionNotFoundSchema),
        409: jsonResponse("The name does not match this connection, or plugins need it.", removeConnectionConflictSchema),
      },
    }),
    orgMemberRoute(),
    paramValidator(connectionParamsSchema),
    jsonValidator(removalRequestBodySchema),
    async (c) => {
      const payload = c.get("organizationContext")
      const { connectionId } = c.req.valid("param")
      const body = c.req.valid("json")
      const connection = await getExternalMcpConnection({
        organizationId: payload.organization.id,
        connectionId: normalizeDenTypeId("externalMcpConnection", connectionId),
      })
      if (!connection) {
        return c.json({ error: "connection_not_found", message: "There is no connection with this ID in the organization. List connections with getMcpConnections and use an ID from there." }, 404)
      }

      const canRemoveAny = await callerHasPermission(payload, "connections.delete")
      if (!canRemoveAny && connection.createdByOrgMembershipId !== payload.currentMember.id) {
        return c.json({
          error: "forbidden",
          message: `You can't remove ${connection.name}. Only the person who added it, or someone with the Remove any connection permission, can. Ask an organization owner or admin to remove it.`,
        }, 403)
      }
      if (connection.name.trim() !== body.expectedName) {
        return c.json({
          error: "connection_name_mismatch",
          message: `This connection is named "${connection.name}", not "${body.expectedName}". Nothing was prepared. Check with the user which connection they mean.`,
          connection: { id: connection.id, name: connection.name },
        }, 409)
      }

      const provenance = await requiredByForConnections({
        context: { memberTeams: [], organizationContext: payload, session: c.get("session") },
        includeAllPluginNames: canRemoveAny,
        rows: [connection],
      })
      const requiredBy = provenance.requiredBy.get(connection.id) ?? []
      if (requiredBy.length > 0 && body.detachFromPlugins !== true) {
        return c.json({
          error: "connection_in_use",
          message: `${connection.name} is needed by these plugins: ${requiredBy.map((plugin) => plugin.name).join(", ")}. Removing it also removes it from them, so their skills lose this connection. Tell the user; only if they agree, call again with detachFromPlugins true. Otherwise remove or change those plugins first.`,
          connection: { id: connection.id, name: connection.name },
          requiredBy,
        }, 409)
      }

      const url = connectionRemovalLink(connection.id)
      return c.json({
        status: "confirmation_required" as const,
        connection: { id: connection.id, name: connection.name, url: connection.url },
        requiredBy,
        handoff: {
          action: "open_link" as const,
          url,
          instructions: `Open the link signed in to ${payload.organization.name} and choose Remove to remove ${connection.name}. Nothing is removed until you do.`,
        },
      })
    },
  )

  app.post(
    "/v1/mcp-connections/:connectionId/disconnect",
    describeRoute({
      "x-mcp": false,
      tags: ["Authentication"],
      summary: "Disconnect (clear credentials for) an External MCP Connection without removing it",
      description: "Needs the Disconnect any connection permission (owners and admins by default) and a recent sign-in. Signs out every shared or per-member account stored for this connection, while preserving the connection row, access grants, OAuth client configuration, and plugin bindings.",
      responses: {
        200: jsonResponse("Every stored account for the connection was signed out.", okSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        403: jsonResponse("Only workspace owners and admins can disconnect MCP connections.", forbiddenSchema),
        404: jsonResponse("Unknown connection.", connectionNotFoundSchema),
      },
    }),
    orgPermissionRoute("connections.disconnect"),
    paramValidator(connectionParamsSchema),
    async (c) => {
      const payload = c.get("organizationContext")

      const { connectionId } = c.req.valid("param")
      const externalMcpConnectionId = normalizeDenTypeId("externalMcpConnection", connectionId)
      const removed = await disconnectExternalMcpConnection({ organizationId: payload.organization.id, connectionId: externalMcpConnectionId })
      if (!removed) {
        return c.json({ error: "connection_not_found", message: "Unknown connection." }, 404)
      }
      return c.json({ ok: true })
    },
  )

  app.post(
    "/v1/mcp-connections/:connectionId/credential-prompt",
    describeRoute({
      "x-mcp": true,
      tags: ["Capability Sources"],
      summary: "Ask a person to enter the API key of an existing MCP connection",
      ...{ "x-mcp-search-aliases": ["add API key to connection", "enter connection key privately", "fix rejected connection key", "replace connector API key", "finish connector setup key", "switch connection to one shared key"] },
      description: "Shows the person a private field in OpenWork for an existing API-key connection, so the key never passes through you. Use it to finish a connection still waiting for its shared key, to let the caller add or replace their own key (scope personal), or to let an owner or admin replace each person's own key with one shared key (scope shared on a personal-key connection; its ID and access stay, and nothing changes until they save a key that works). Changes nothing by itself.",
      responses: {
        200: jsonResponse("A private field is shown to the person.", credentialPromptRequestResponseSchema),
        400: jsonResponse("This connection does not take this kind of key.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        403: jsonResponse("The caller cannot enter this key.", forbiddenSchema),
        404: jsonResponse("Unknown connection.", connectionNotFoundSchema),
        409: jsonResponse("A marketplace plugin manages this connection's key.", marketplaceManagedSchema),
      },
    }),
    orgMemberRoute(),
    resolveMemberTeamsMiddleware,
    paramValidator(connectionParamsSchema),
    jsonValidator(credentialPromptRequestBodySchema),
    async (c) => {
      const payload = c.get("organizationContext")
      const connectionId = normalizeDenTypeId("externalMcpConnection", c.req.valid("param").connectionId)
      const connection = await getExternalMcpConnection({ organizationId: payload.organization.id, connectionId })
      if (!connection) return c.json({ error: "connection_not_found", message: "Unknown connection." }, 404)
      if (connection.kind !== "external_mcp" || connection.authType !== "apikey") {
        return c.json({ error: "invalid_request", message: `${connection.name} does not use an API key. Use its connect action instead.` }, 400)
      }
      const personalKeys = usesMemberApiKey(connection)
      const scope = c.req.valid("json").scope ?? (personalKeys ? "personal" : "shared")
      const respond = (prompt: CredentialPrompt) => c.json({ connectionId, scope, ...credentialPromptResponseFields(prompt) })

      if (scope === "personal") {
        if (!personalKeys) {
          return c.json({ error: "invalid_request", message: `${connection.name} uses one shared organization key, so people can't add their own. An owner or admin can replace the shared key with scope shared.` }, 400)
        }
        if (!(await memberMayEnterOwnApiKey(payload, connectionId, c.get("memberTeams") ?? []))) {
          return c.json({ error: "forbidden", message: "You have not been granted access to this connection." }, 403)
        }
        return respond(mcpConnectionMemberKeyPrompt(connection))
      }

      if (!(await hasPermission(c, "connections.manage"))) {
        return c.json({ error: "forbidden", message: `Only workspace owners and admins can enter the shared key for ${connection.name}.` }, 403)
      }
      const bindings = await listActiveExternalMcpConnectionBindings({ organizationId: payload.organization.id, connectionIds: [connectionId] })
      if (bindings.length > 0) {
        return c.json({ error: "marketplace_managed", message: "A marketplace plugin manages this connection's key. Change it in the marketplace definition." }, 409)
      }
      if (!personalKeys) return respond(mcpConnectionKeyPrompt(connection))
      if (!(await hasPermission(c, "connections.update")) && connection.createdByOrgMembershipId !== payload.currentMember.id) {
        return c.json({ error: "forbidden", message: "Only the workspace owner, people allowed to edit any connection, or the connection creator can change how this connection signs in." }, 403)
      }
      const access = directAccessInput(await listDirectExternalMcpConnectionAccess({ organizationId: payload.organization.id, connectionId }))
      return respond(mcpConnectionSharedSwitchPrompt({
        connection,
        audience: { orgWide: access.orgWide, memberCount: access.memberIds.length, teamCount: access.teamIds.length },
      }))
    },
  )

  app.put(
    "/v1/mcp-connections/:connectionId/my-credential",
    describeRoute({ hide: true }),
    orgMemberRoute(),
    resolveMemberTeamsMiddleware,
    paramValidator(connectionParamsSchema),
    bodyLimit({ maxSize: 16_384 }),
    async (c) => {
      const session = c.get("session")
      if (!session || session.id === "mcp_internal" || c.get("apiKey")) {
        return c.json({ error: "forbidden", message: "Use the personal API-key form in Your Connections." }, 403)
      }
      const parsed = z.object({ apiKey: z.string().refine(validMemberApiKey) }).strict().safeParse(await c.req.json().catch(() => null))
      if (!parsed.success) return c.json({ error: "invalid_request", message: "Enter only your API key, without a prefix, spaces or control characters." }, 400)
      const payload = c.get("organizationContext")
      const connectionId = normalizeDenTypeId("externalMcpConnection", c.req.valid("param").connectionId)
      const connection = await getExternalMcpConnection({ organizationId: payload.organization.id, connectionId })
      if (!connection) return c.json({ error: "connection_not_found", message: "Unknown connection." }, 404)
      if (connection.kind !== "external_mcp" || !usesMemberApiKey(connection)) {
        return c.json({ error: "invalid_request", message: "This connection does not accept personal API keys." }, 400)
      }
      if (!(await memberMayEnterOwnApiKey(payload, connectionId, c.get("memberTeams") ?? []))) {
        return c.json({ error: "forbidden", message: "Personal API keys require a direct organization, team or member grant on this connection." }, 403)
      }
      const saved = await upsertConnectedAccountForExternalMcpIdentity({
        connection,
        orgMembershipId: payload.currentMember.id,
        changes: { accessToken: parsed.data.apiKey, tokenType: "api_key", refreshToken: null, expiresAt: null, scopes: null, pendingCodeVerifier: null, credentialHealth: null },
      })
      if (!saved) return c.json({ error: "conflict", message: "Connection settings changed. Reload and try again." }, 409)
      await checkConnectionReadiness(connection, payload.currentMember.id, c.get("requestId"))
      captureProductEvent({
        event: "den_connector_account_connected",
        organizationId: payload.organization.id,
        actor: { userId: payload.currentMember.userId },
        properties: { connector: connectorForAnalytics(connection), method: "apikey" },
      })
      return c.json({ ok: true })
    },
  )

  app.put(
    "/v1/mcp-connections/:connectionId/shared-credential",
    describeRoute({ hide: true }),
    orgPermissionRoute("connections.manage"),
    paramValidator(connectionParamsSchema),
    bodyLimit({ maxSize: 16_384, onError: (c) => c.json({ error: "invalid_request", message: "Enter only the API key." }, 400) }),
    async (c) => {
      c.header("Cache-Control", "no-store")
      const session = c.get("session")
      if (!session || session.id === "mcp_internal" || c.get("apiKey")) {
        return c.json({ error: "forbidden", message: "Only a person signed in to OpenWork can enter this key." }, 403)
      }
      const parsed = z.object({
        apiKey: z.string().refine(validMemberApiKey),
        expectedUpdatedAt: z.string().datetime().optional(),
      }).strict().safeParse(await c.req.json().catch(() => null))
      if (!parsed.success) return c.json({ error: "invalid_request", message: "Enter only the API key, without a prefix, spaces or control characters." }, 400)
      const payload = c.get("organizationContext")
      const connectionId = normalizeDenTypeId("externalMcpConnection", c.req.valid("param").connectionId)
      if (parsed.data.expectedUpdatedAt !== undefined) {
        const fresh = ensureFreshPrivilegedSession(c)
        if (!fresh.ok) return c.json(fresh.response, orgAccessFailureStatus(fresh.response))
        return switchToSharedApiKey(c, payload, { connectionId, apiKey: parsed.data.apiKey, expectedUpdatedAt: new Date(parsed.data.expectedUpdatedAt), requestId: c.get("requestId") })
      }
      const saved = await setExternalMcpSharedApiKey({ organizationId: payload.organization.id, connectionId, apiKey: parsed.data.apiKey })
      if (saved.status !== "saved") {
        if (saved.status === "not_found") return c.json({ error: "connection_not_found", message: "Unknown connection." }, 404)
        if (saved.status === "not_shared_api_key") return c.json({ error: "invalid_request", message: "This connection does not use a shared API key." }, 400)
        return c.json({ error: "marketplace_managed", message: "A marketplace plugin manages this connection's key. Change it in the marketplace definition." }, 409)
      }
      const requestId = c.get("requestId")
      try {
        await connectExternalMcp(saved.connection, await callbackRedirectUri(saved.connection), undefined, undefined, requestId)
      } catch (error) {
        await setExternalMcpSharedApiKey({ organizationId: payload.organization.id, connectionId, apiKey: saved.previousApiKey })
        logger.warn("external_mcp_shared_key_rejected", { connection_id: connectionId, request_id: requestId })
        const diagnostic = externalMcpDiagnosticForResponse(error, requestId, "MCP_INITIALIZE")
        const rejected = diagnostic.httpStatus === 401 || diagnostic.httpStatus === 403
        captureProductEvent({
          event: "den_connector_account_connect_failed",
          organizationId: payload.organization.id,
          actor: { userId: payload.currentMember.userId },
          properties: { connector: connectorForAnalytics(saved.connection), method: "apikey", reason: rejected ? "key_rejected" : "unreachable" },
        })
        return c.json({
          error: rejected ? "credential_rejected" : "connection_validation_failed",
          message: rejected ? `${saved.connection.name} did not accept this key.` : `Could not reach ${saved.connection.name} to check this key.`,
        }, rejected ? 400 : 502)
      }
      const readiness = await checkConnectionReadiness(saved.connection, payload.currentMember.id, requestId)
      captureProductEvent({
        event: "den_connector_account_connected",
        organizationId: payload.organization.id,
        actor: { userId: payload.currentMember.userId },
        properties: { connector: connectorForAnalytics(saved.connection), method: "apikey" },
      })
      return c.json({ ok: true, connectionId, readiness: { status: readiness.status, checkedAt: readiness.checkedAt } })
    },
  )

  app.post(
    "/v1/mcp-connections/:connectionId/disconnect-my-account",
    describeRoute({
      "x-mcp": false,
      tags: ["Authentication"],
      summary: "Disconnect the calling member's account for a per-member External MCP Connection",
      description: "Removes only the caller's connected account for this MCP connection. The org-level connection, access grants, OAuth client configuration, and other members' accounts are preserved.",
      responses: {
        200: jsonResponse("The caller's connected account was removed.", okSchema),
        400: jsonResponse("This connection does not use per-member credentials.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        404: jsonResponse("Unknown connection or nothing was connected.", connectionNotFoundSchema),
      },
    }),
    orgMemberRoute(),
    paramValidator(connectionParamsSchema),
    async (c) => {
      const payload = c.get("organizationContext")
      const { connectionId } = c.req.valid("param")
      const externalMcpConnectionId = normalizeDenTypeId("externalMcpConnection", connectionId)
      const result = await disconnectExternalMcpMemberAccount({
        organizationId: payload.organization.id,
        connectionId: externalMcpConnectionId,
        orgMembershipId: payload.currentMember.id,
      })
      if (result.status === "not_found") {
        return c.json({ error: "connection_not_found", message: "Unknown connection." }, 404)
      }
      if (result.status === "not_per_member") {
        return c.json({ error: "invalid_request", message: "Only per-member MCP connections can be disconnected from Your Connections." }, 400)
      }
      if (result.status === "not_connected") {
        return c.json({ error: "connection_not_found", message: "Nothing was connected." }, 404)
      }
      return c.json({ ok: true })
    },
  )

  app.get(
    "/v1/mcp-connections/:connectionId/connect/start",
    describeRoute({
      "x-mcp": false,
      tags: ["Authentication"],
      summary: "Begin the OAuth handshake for an External MCP Connection",
      description: "Runs RFC 9728 discovery, dynamic client registration if needed, and returns an authorize URL to redirect the admin's browser to.",
      responses: {
        200: jsonResponse("Authorize URL, or already connected.", connectStartResponseSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        404: jsonResponse("Unknown connection.", connectionNotFoundSchema),
        409: jsonResponse("The OAuth connection requires provider or issuer configuration before connecting.", connectStartConflictSchema),
        424: jsonResponse("OAuth handshake failed with the provider; the body carries the diagnostic.", connectStartFailedSchema),
      },
    }),
    orgMemberRoute(),
    resolveMemberTeamsMiddleware,
    paramValidator(connectionParamsSchema),
    async (c) => {
      const payload = c.get("organizationContext")
      const { connectionId } = c.req.valid("param")
      const externalMcpConnectionId = normalizeDenTypeId("externalMcpConnection", connectionId)
      let connection = await getExternalMcpConnection({ organizationId: payload.organization.id, connectionId: externalMcpConnectionId })
      if (!connection) {
        return c.json({ error: "connection_not_found", message: "Unknown connection." }, 404)
      }

      const callerIsAdmin = await hasPermission(c, "connections.manage")
      const memberTeams: MemberTeamSummary[] = c.get("memberTeams") ?? []
      if (connection.credentialMode === "shared") {
        const permission = await requirePermission(c, "connections.manage")
        if (!permission.ok) return c.json(permission.response, orgAccessFailureStatus(permission.response), permissionFailureHeaders(permission.response))
      } else {
        const canUse = await memberCanUseExternalMcpConnection({
          connectionId: externalMcpConnectionId,
          orgMembershipId: payload.currentMember.id,
          teamIds: memberTeams.map((team) => team.id),
        })
        if (!canUse && !callerIsAdmin) {
          return c.json({ error: "forbidden", message: "You have not been granted access to this connection." }, 403)
        }
      }

      if (connection.kind === "native_provider") {
        if (!connection.nativeProviderKey) {
          return c.json({ error: "invalid_request", message: "Native provider connector configuration is incomplete." }, 409)
        }
        const provider = getNativeOAuthProvider(connection.nativeProviderKey)
        if (!provider) {
          return c.json({ error: "invalid_request", message: "Native provider connector configuration is not supported." }, 409)
        }
        const started = await beginNativeProviderConnect({
          provider,
          credentialProviderId: connection.id,
          organizationId: payload.organization.id,
          orgMembershipId: payload.currentMember.id,
          request: c.req.raw,
          teamIds: memberTeams.map((team) => team.id),
        })
        if ("error" in started) {
          if (started.error === "forbidden") {
            return c.json({ error: "forbidden", message: "You have not been granted access to this connection." }, 403)
          }
          if (started.error === "client_configuration_invalid") {
            return c.json({ error: "invalid_request", message: started.message ?? "OAuth client configuration is incomplete." }, 400)
          }
          return c.json({ error: "connection_not_found", message: "This connector does not have an OAuth client configured." }, 404)
        }
        return c.json({ status: "needs_auth", authorizeUrl: started.authorizeUrl })
      }

      let issuerRepairHasCredentials = false
      try {
        const member = connection.credentialMode === "per_member"
          ? { orgMembershipId: payload.currentMember.id }
          : undefined
        if (connection.oauthConfiguration?.callbackMode !== "shared-v1") {
          const adopted = await adoptRegisteredSharedExternalMcpOAuthCallback({
            organizationId: payload.organization.id,
            connectionId: externalMcpConnectionId,
          })
          if (adopted) {
            connection = adopted
            logger.info("external_mcp_oauth_registered_shared_callback_adopted", {
              connection_id: connection.id,
              organization_id: payload.organization.id,
            })
          }
        }
        const beginAuthorization = async (target: ExternalMcpConnectionRow) => {
          const callbackMode = target.oauthConfiguration?.callbackMode ?? "legacy-v1"
          const responseIssuerRequired = authorizationResponseIssuerRequired(target)
          const signedState = createOAuthStateToken({
            organizationId: payload.organization.id,
            orgMembershipId: payload.currentMember.id,
            providerId: connectionId,
            binding: externalMcpIdentityBinding(target),
            version: 2,
            callbackMode,
            authorizationServerIssuer: target.oauthConfiguration?.authorizationServerIssuer ?? undefined,
            authorizationResponseIssuerRequired: responseIssuerRequired,
            workbotReturn: workbotConnectReturn(c.req.raw),
            secret: env.betterAuthSecret,
          })
          const result = await connectExternalMcp(
            target,
            await callbackRedirectUri(target),
            signedState,
            member,
            c.get("requestId"),
            { reauthorize: true },
          )
          return {
            result,
            signedState,
            authorizationServerIssuer: target.oauthConfiguration?.authorizationServerIssuer,
            authorizationResponseIssuerRequired: responseIssuerRequired,
          }
        }

        const beginAuthorizationWithConfigurationRefresh = async (target: ExternalMcpConnectionRow) => {
          try {
            const started = await beginAuthorization(target)
            connection = target
            return started
          } catch (error) {
            const diagnostic = externalMcpDiagnosticForResponse(error, c.get("requestId"), "AUTH_CLIENT_REGISTRATION")
            if (diagnostic.code !== "MCP_OAUTH_CONFIGURATION_CHANGED") throw error
            const refreshed = await getExternalMcpConnection({
              organizationId: payload.organization.id,
              connectionId: externalMcpConnectionId,
            }, db.$primary)
            if (!refreshed || externalMcpIdentityBinding(refreshed) !== externalMcpIdentityBinding(target)) {
              throw error
            }
            connection = refreshed
            logger.info("external_mcp_oauth_configuration_change_retried", {
              connection_id: refreshed.id,
              organization_id: payload.organization.id,
            })
            return beginAuthorization(refreshed)
          }
        }

        let started: Awaited<ReturnType<typeof beginAuthorization>>
        try {
          started = await beginAuthorizationWithConfigurationRefresh(connection)
        } catch (error) {
          const diagnostic = externalMcpDiagnosticForResponse(error, c.get("requestId"), "AUTH_RESOURCE_DISCOVERY")
          const configuredIssuer = connection.oauthConfiguration?.authorizationServerIssuer
          if (diagnostic.code !== "MCP_OAUTH_ISSUER_MISMATCH" || !configuredIssuer || connection.oauthConfiguration?.manualOAuthEndpoints) throw error

          let requirements: Awaited<ReturnType<typeof discoverConnectionRequirements>>
          try {
            requirements = await discoverConnectionRequirements({
              serverUrl: connection.url,
              fetch: externalMcpDiscoveryFetch,
            })
          } catch (discoveryError) {
            logger.warn("external_mcp_oauth_issuer_recovery_discovery_failed", {
              connection_id: connection.id,
              organization_id: payload.organization.id,
              ...externalMcpDiagnosticForLog(discoveryError, c.get("requestId"), "AUTH_RESOURCE_DISCOVERY"),
            })
            throw error
          }

          const replacementIssuer = selectRecoverableAuthorizationServerIssuer({
            selectedIssuer: configuredIssuer,
            requirements,
          })
          if (!replacementIssuer) {
            await markExternalMcpOAuthIssuerReviewRequired({
              organizationId: payload.organization.id,
              connectionId: externalMcpConnectionId,
              expectedIdentityBinding: externalMcpIdentityBinding(connection),
              expectedIssuer: configuredIssuer,
            })
            throw error
          }
          const repair = await repairExternalMcpIssuerConfiguration({
            organizationId: payload.organization.id,
            connectionId: externalMcpConnectionId,
            expectedIdentityBinding: externalMcpIdentityBinding(connection),
            expectedIssuer: configuredIssuer,
            replacementIssuer,
          })
          if (repair.status === "credentials_present") {
            issuerRepairHasCredentials = true
            throw error
          }
          if (repair.status === "repaired" || repair.status === "unchanged") {
            connection = repair.connection
          } else {
            const refreshed = await getExternalMcpConnection({
              organizationId: payload.organization.id,
              connectionId: externalMcpConnectionId,
            }, db.$primary)
            if (refreshed?.oauthConfiguration?.authorizationServerIssuer !== replacementIssuer) throw error
            connection = refreshed
          }
          logger.info("external_mcp_oauth_issuer_recovered", {
            connection_id: connection.id,
            organization_id: payload.organization.id,
            previous_authorization_server_issuer: configuredIssuer,
            authorization_server_issuer: replacementIssuer,
          })
          started = await beginAuthorizationWithConfigurationRefresh(connection)
        }
        if (started.result.status === "needs_auth" && connection.oauthConfiguration?.callbackMode === "shared-v1") {
          const discovered = await getExternalMcpConnection({
            organizationId: payload.organization.id,
            connectionId: externalMcpConnectionId,
          }, db.$primary)
          if (discovered) {
            const discoveredResponseIssuerRequired = authorizationResponseIssuerRequired(discovered)
            const signedBindingChanged = started.authorizationServerIssuer
              !== discovered.oauthConfiguration?.authorizationServerIssuer
              || started.authorizationResponseIssuerRequired !== discoveredResponseIssuerRequired
            if (signedBindingChanged) {
              await abandonExternalMcpAuth(discovered, started.signedState, member, c.get("requestId"))
              started = await beginAuthorizationWithConfigurationRefresh(discovered)
            } else {
              connection = discovered
            }
            if (usesPinnedSharedOAuthCallback(connection)) {
              logger.info("external_mcp_oauth_pinned_shared_callback_selected", {
                connection_id: connection.id,
                organization_id: payload.organization.id,
                authorization_server_issuer: connection.oauthConfiguration?.authorizationServerIssuer,
              })
            }
          }
        }

        const { result } = started
        observeSignInRegistration({ connection, reference: c.get("requestId") })
        if (result.status === "connected") {
          return c.json({ status: "connected" as const, authorizeUrl: null })
        }
        return c.json({ status: "needs_auth" as const, authorizeUrl: result.authorizeUrl })
      } catch (error) {
        const diagnostic = externalMcpDiagnosticForResponse(error, c.get("requestId"), "AUTH_RESOURCE_DISCOVERY")
        observeSignInRegistration({
          connection,
          diagnostic,
          reference: c.get("requestId"),
          reload: () => getExternalMcpConnection({ organizationId: payload.organization.id, connectionId: externalMcpConnectionId }, db.$primary),
        })
        logger.error("external_mcp_connect_start_oauth_handshake_failed", {
          connection_id: connection.id,
          organization_id: payload.organization.id,
          connection_endpoint: safeExternalMcpEndpointForLog(connection.url),
          ...externalMcpDiagnosticForLog(error, c.get("requestId"), "AUTH_RESOURCE_DISCOVERY"),
        })
        if (diagnostic.code === "MCP_OAUTH_CONFIGURATION_REQUIRED") {
          return c.json({
            error: "mcp_oauth_configuration_required",
            message: "This authorization server requires a pre-registered OAuth client before OpenWork can connect.",
            callbackUrl: await callbackRedirectUri(connection),
            clientMetadataUrl: externalMcpClientMetadataUrl(),
            manualRequirements: [
              "Create an OAuth application in the external provider.",
              "Allowlist the callback URL shown by OpenWork.",
              "Save the client ID and optional client secret in OpenWork.",
            ],
          }, 409)
        }
        if (diagnostic.code === "MCP_OAUTH_ISSUER_MISMATCH") {
          return c.json({
            error: "mcp_oauth_issuer_mismatch",
            message: issuerRepairHasCredentials
              ? "This connection's OAuth issuer changed. A workspace admin can review it under Settings → Authorization server selection."
              : diagnostic.message,
            diagnostic,
          }, 409)
        }
        return c.json({
          error: "oauth_handshake_failed",
          message: `Could not connect "${connection.name}": ${diagnostic.message} Reference: ${diagnostic.referenceId}.`,
          diagnostic,
          ...(diagnostic.code === "MCP_OAUTH_REDIRECT_URI_NOT_ALLOWED"
            ? { callbackUrl: await callbackRedirectUri(connection) }
            : {}),
        }, 424)
      }
    },
  )

  app.get(
    "/v1/mcp-connections/oauth/callback",
    describeRoute({
      "x-mcp": false,
      tags: ["Authentication"],
      security: [],
      summary: "Shared OAuth callback for External MCP Connections",
      description: "Deployment-wide callback. Organization, member, and connection routing are derived exclusively from signed state. The code is exchanged only for the person who started the connection: a browser signed in to OpenWork as someone else is refused, and a browser with no OpenWork session is first shown the account the connection belongs to and must confirm.",
      responses: {
        200: htmlResponse("Connected, or a confirmation page naming the account before anything is exchanged."),
        400: jsonResponse("Missing or invalid code/state.", invalidRequestSchema),
        403: htmlResponse("The browser is signed in to a different OpenWork account, or the person who started sign-in no longer has permission to connect."),
      },
    }),
    publicRoute,
    async (c) => handleExternalMcpOAuthCallback({
      request: c.req.raw,
      requestId: c.get("requestId"),
      sessionUserId: oauthCallbackSessionUserId(c),
      attribute: (owner) => attributeOAuthCallbackMember(c, owner),
    }),
  )

  app.get(
    "/v1/mcp-connections/:connectionId",
    describeRoute({
      "x-mcp": true,
      tags: ["Capability Sources"],
      summary: "Get an External MCP Connection",
      description: "Returns one manageable connection with its access summary. Workspace owners and admins only.",
      responses: {
        200: jsonResponse("Connection.", connectionResponseSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        403: jsonResponse("Only workspace owners and admins can view manageable MCP connections.", forbiddenSchema),
        404: jsonResponse("Unknown connection.", connectionNotFoundSchema),
      },
    }),
    orgPermissionRoute("connections.view"),
    paramValidator(connectionParamsSchema),
    async (c) => {
      const payload = c.get("organizationContext")

      const { connectionId } = c.req.valid("param")
      const connection = await getExternalMcpConnection({
        organizationId: payload.organization.id,
        connectionId: normalizeDenTypeId("externalMcpConnection", connectionId),
      })
      if (!connection) {
        return c.json({ error: "connection_not_found", message: "Unknown connection." }, 404)
      }

      const context = { memberTeams: [], organizationContext: payload, session: c.get("session") } satisfies PluginArchActorContext
      const provenance = await requiredByForConnections({
        context,
        includeAllPluginNames: true,
        rows: [connection],
      })
      return c.json(await toConnectionResponse(connection, {
        callerOrgMembershipId: payload.currentMember.id,
        callerCanRemoveAnyConnection: await callerHasPermission(payload, "connections.delete"),
        createdByName: resolveCreatorName(await organizationMembers(payload), connection.createdByOrgMembershipId),
        includeAccess: true,
        includeManualOAuthEndpoints: await hasPermission(c, "connections.view"),
        requiredBy: provenance.requiredBy.get(connection.id) ?? [],
        identityManagedBy: provenance.identityManagedBy.get(connection.id) ?? [],
        requiredAuthTypes: provenance.requiredAuthTypes.get(connection.id) ?? new Set(),
      }))
    },
  )

  app.get(
    "/v1/mcp-connections/:connectionId/connect/callback",
    describeRoute({
      "x-mcp": false,
      tags: ["Authentication"],
      security: [],
      summary: "OAuth callback for an External MCP Connection",
      description: "The external MCP server redirects here with code+state after the admin consents. Serves a small static HTML page — the admin's Den tab in the background polls connection status and never needs this response body. The code is exchanged only for the person who started the connection: a browser signed in to OpenWork as someone else is refused, and a browser with no OpenWork session must confirm the account first.",
      responses: {
        200: htmlResponse("Connected, or a confirmation page naming the account before anything is exchanged."),
        400: jsonResponse("Missing or invalid code/state.", invalidRequestSchema),
        403: htmlResponse("The browser is signed in to a different OpenWork account, or the person who started sign-in no longer has permission to connect."),
      },
    }),
    publicRoute,
    paramValidator(connectionParamsSchema),
    async (c) => handleExternalMcpOAuthCallback({
      request: c.req.raw,
      requestId: c.get("requestId"),
      scopedConnectionId: c.req.valid("param").connectionId,
      sessionUserId: oauthCallbackSessionUserId(c),
      attribute: (owner) => attributeOAuthCallbackMember(c, owner),
    }),
  )
}
