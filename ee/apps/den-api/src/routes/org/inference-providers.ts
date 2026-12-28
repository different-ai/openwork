import { checkStoredTrueFoundryBudgets } from "../../llm/truefoundry-budget-check.js"
import { readTrueFoundryOpenWorkLimits, readTrueFoundryLimitScopes, trueFoundryPricingCoverage } from "../../llm/truefoundry-settings.js"
import { randomBytes } from "node:crypto"
import { and, desc, eq, gt, inArray, isNull } from "@openwork-ee/den-db/drizzle"
import { AuthSessionTable, GatewayCredentialSetTable, GatewayModelGroupModelTable, GatewayModelGroupTable, GatewayProviderAccessTable, GatewayProviderCredentialTable, GatewayProviderModelTable, GatewayProviderOauthStateTable, GatewayProviderTable, LlmProviderAccessTable, LlmProviderMemberCredentialTable, LlmProviderModelTable, LlmProviderTable, MemberTable } from "@openwork-ee/den-db/schema"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { gatewayModelProfileSchema, gatewayTrueFoundryOpenWorkLimitsSchema, gatewayTrueFoundryModelPricingSchema, trueFoundryBudgetPresenceSchema, GATEWAY_LITELLM_SIGN_IN_OUTCOMES, GATEWAY_LITELLM_SIGN_IN_STEPS, gatewayLiteLlmSignInFailure, type GatewayLiteLlmSignInOutcome, type GatewayLiteLlmSignInStep, GATEWAY_PROVIDER_CREDENTIAL_KINDS, GATEWAY_PROVIDER_CREDENTIAL_MODES, GATEWAY_PROVIDER_CREDENTIAL_STATUSES, GATEWAY_PROVIDER_STATUSES, type GatewayAccessGrantWrite, type GatewayProviderConnectResponse, type GatewayProviderSummary } from "@openwork/types/den/gateway"
import { BUDGET_AUTHORITIES, vertexOAuthScope, GATEWAY_MEMBER_SIGN_IN_METHODS, gatewayAwsSsoSettingsSchema, gatewayMemberConnectionsResponseSchema, microsoftApiScopeError, microsoftTenantIdSchema, oidcApiScopeError, oidcIssuerSchema } from "@openwork/types/den/inference"
import type { Context, Hono, MiddlewareHandler } from "hono"
import { attributeAuditRequest, auditSessionUserAttribution } from "../../audit/request-capture.js"
import { sessionTokenMatches } from "../../session-token.js"
import type {} from "hono/request-id"
import { describeRoute, type DescribeRouteOptions } from "hono-openapi"
import { z } from "zod"
import { createPkcePair, OAuthTokenExchangeError, resolvePublicApiBaseUrl } from "../../capability-sources/generic-oauth.js"
import { connectCallbackPage } from "../../capability-sources/oauth-callback-page.js"
import { bindProviderGrantAuditTarget, loadProviderAudit, providerAuditMutation, providerAuditStep, providerRequestAuditContext, recordProviderAttempt, type ProviderAuditCapture } from "../../audit/provider.js"
import { recheckAuditEntitlement } from "../../audit/capture.js"
import { db } from "../../db.js"
import { env } from "../../env.js"
import { markFeaturesUsed } from "../../feature-usage.js"
import { gatewayManagementUnavailable, gatewayManagementUnavailableSchema } from "../../gateway-deployment.js"
import { ensureMemberGatewayKey } from "../../gateway-keys.js"
import { gatewayMemberConnections } from "../../llm/gateway-member-connections.js"
import { awsRoleRefusal, issueAwsExternalId } from "../../llm/gateway-aws-roles.js"
import { requestGatewayProviderTest } from "../../llm/gateway-provider-test.js"
import { checkRateLimit } from "../../utils/rate-limit.js"
import { GatewayWriteError, providerVertexAiScope, normalizeCredential, reusableAwsCredential, enableGatewayGroupModels, gatewayCatalog, effectiveGatewaySummaryGrants, gatewayGrantSummary, gatewaySummary, readGatewaySummaries, refreshGatewayCatalog, resolveGatewayCatalog, trustedProviderCatalog, validateGatewaySettings, writeGatewayGrant, writeGatewayGroup, writeGatewayModels, writeGatewaySet, type GatewayMemberId, type GatewayProvider, type GatewaySet, type GatewayTx } from "../../llm/gateway-matrix.js"
import { buildProviderConfigSnapshot, gatewayConfigurationError, gatewayModelConfigurationError, nonSecretProviderConfig, readProviderConfigNpm, upstreamBaseUrlSettingError } from "../../llm/inference-provider-config.js"
import { buildGoogleAuthorizeUrl, exchangeGoogleAuthorizationCode, googleOAuthClientBinding, googleOAuthNonce, readGoogleOAuthAttempt, revokeGoogleToken, verifyGoogleIdentity } from "../../llm/inference-provider-google-oauth.js"
import { buildMicrosoftAuthorizeUrl, exchangeMicrosoftAuthorizationCode, microsoftOAuthNonce, verifyMicrosoftIdentity } from "../../llm/inference-provider-microsoft-oauth.js"
import { buildOidcAuthorizeUrl, discoverOidcIssuer, exchangeOidcAuthorizationCode, oidcIssuerSetupError, oidcOAuthNonce, verifyOidcIdentity } from "../../llm/inference-provider-oidc-oauth.js"
import { organizationFeatureEnabled } from "../../features.js"
import { identityProviderErrorCode, identityProviderErrorMessage, memberSignInBinding, memberSignInBrand, memberSignInConfigurationError, type OAuthCallbackFailReason, providerMemberSignInMethod, providerMemberSignInScope, readAwsSsoSettings, type GatewayMemberSignInMethod } from "../../llm/gateway-member-sign-in.js"
import { awsSsoFetch, pollAwsSsoSignIn, readAwsSsoAttempt, startAwsSsoSignIn } from "../../llm/inference-provider-aws-sso.js"
import { AwsSsoError, logoutAwsSso, oidcUrlAllowed } from "@openwork-ee/gateway-upstreams"
import { effectiveGatewayGrants, lockMemberOAuthAuthorization, memberGatewayTeams, revokeUpstreamCredentials } from "../../llm/inference-provider-lifecycle.js"
import { isMigrationSourceLockConflict } from "../../llm/inference-provider-migration.js"
import { getModelsDevCatalogProviders, getModelsDevProvider } from "../../llm/models-dev.js"
import { LiteLlmError, createLiteLlmClient, liteLlmStaticModels, normalizeLiteLlmBaseUrl, verifyLiteLlmEntraToken } from "../../llm/litellm.js"
import { isLiteLlmEntraSignIn, isLiteLlmOidcSignIn, liteLlmCatalogProvider } from "../../llm/litellm-settings.js"
import { liteLlmMemberIssueStatus, provisionLiteLlmMember, pruneLiteLlmIssuedKeys, reconcileLiteLlmIssuedKeys, scheduleLiteLlmProvisioning } from "../../llm/litellm-issued.js"
import { applyLiteLlmSync, connectLiteLlmMemberKey, createLiteLlmEntraProvider, createLiteLlmOidcProvider, createLiteLlmProvider, liteLlmAdminKey, updateLiteLlmEntraProvider, updateLiteLlmOidcProvider, updateLiteLlmIssueSettings, disconnectLiteLlmMember, emptyEntraSettings, emptyOidcSettings, emptySettings, liteLlmEndpoints, liteLlmErrorResponse, liteLlmMemberSet, planLiteLlmCatalog, planLiteLlmSync, pruneLiteLlmAssignments, readLiteLlmSettings, recordLiteLlmSignInCheck, recordLiteLlmSyncError, replaceLiteLlmSyncKey, verifyLiteLlmKey } from "../../llm/litellm-sync.js"
import { appLogger } from "../../observability/logger.js"
import { isSupportedGatewayNpm, LITELLM_PROVIDER_ID, isLiteLlmProviderId, TRUEFOUNDRY_PROVIDER_ID, isTrueFoundryProviderId, publicTrueFoundryModelConfig } from "@openwork-ee/gateway-catalog"
import { TrueFoundryError, createTrueFoundryClient, normalizeTrueFoundryEndpoints } from "../../llm/truefoundry.js"
import { applyTrueFoundryCatalog, createTrueFoundryProvider, resetTrueFoundryMemberTokens, emptyTrueFoundrySettings, planTrueFoundryCatalog, planTrueFoundrySync, provisionTrueFoundryMember, pruneTrueFoundryMembers, readTrueFoundrySettings, reconcileTrueFoundryMembers, recordTrueFoundrySyncError, scheduleTrueFoundryProvisioning, trueFoundryCall, trueFoundryCatalogProvider, trueFoundryEndpoints, trueFoundryErrorResponse, trueFoundryMemberStatus, updateTrueFoundryBudgetAuthority, updateTrueFoundryCostTracking, updateTrueFoundryProvider } from "../../llm/truefoundry-sync.js"
import { decodeProviderCredential, readProviderEnvNames, runtimeProviderEnvNames } from "../../llm/provider-credentials.js"
import { jsonValidator, orgMemberRoute, paramValidator, publicRoute, queryValidator, userSessionRoute } from "../../middleware/index.js"
import { denTypeIdSchema, emptyResponse, forbiddenSchema, htmlResponse, invalidRequestSchema, jsonResponse, notFoundSchema, unauthorizedSchema } from "../../openapi.js"
import { readSignedSessionCookieToken } from "../../session.js"
import { resolvePermissionsForMember } from "../../permissions/resolve.js"
import { hasPermission, idParamSchema, orgAccessFailureStatus, permissionDeniedMessage, permissionFailureHeaders, requirePermission } from "./shared.js"
import type { OrgRouteVariables } from "./shared.js"
import { registerOrgGatewayUsageRoutes } from "./gateway-usage.js"
import { registerOrgGatewayUsageLimitRoutes } from "./gateway-usage-limits.js"
import { registerOrgProviderInventoryRoutes } from "./provider-inventory.js"
import { registerOrgDeviceProviderShareRoutes } from "./device-provider-share.js"
import { credentialPromptSchema } from "@openwork/types/den/credential-prompt"
import { GatewayProviderUsageLimitsError, GatewayUsageError, lockUsageOrganization } from "@openwork-ee/den-db/gateway-usage-limits"
import { GATEWAY_PROVIDER_HAS_USAGE_LIMITS, GATEWAY_PROVIDER_REMOVAL_LIMIT_ACTIONS, gatewayProviderHasUsageLimitsSchema, type GatewayProviderRemovalLimitChoice } from "@openwork/types/den/gateway-usage-limits"
import { credentialPromptResponseFields, gatewayCredentialShape, gatewayProviderCredentialPrompt, gatewayUpstreamDestination } from "../../credential-prompt.js"
import { GATEWAY_CUSTOM_PROVIDER_ID, gatewayCustomCreateRequestSchema, gatewayCustomDiscoverRequestSchema, gatewayCustomDiscoverResponseSchema, gatewayCustomProviderStatusSchema, gatewayCustomTestRequestSchema, gatewayCustomTestResponseSchema, gatewayCustomTestStep, gatewayCustomUpdateRequestSchema, isGatewayCustomProviderId, type GatewayCustomModel, type GatewayCustomProviderSettings, type GatewayCustomTestResponse } from "@openwork/types/den/gateway-custom-providers"
import { customCatalogUrl, discoverCustomProviderModels } from "../../llm/custom-provider-discovery.js"
import { checkCustomBaseUrl, customCatalogProvider, customProviderConfig, readCustomProviderSettings, sameCustomOrigin } from "../../llm/gateway-custom-provider.js"
import { normalizedBedrockGuardrailSettings, requireBedrockGuardrailWrite, gatewayProviderSettingsSchema, patchGatewayProvider, removeGatewayAccessGrant, removeGatewayCredentialSet, removeGatewayModelGroup, removeGatewayProvider } from "../../llm/gateway-provider-writes.js"

const paramsSchema = idParamSchema("inferenceProviderId", "inferenceProvider")
const groupParams = paramsSchema.extend(idParamSchema("groupId", "gatewayModelGroup").shape)
const setParams = paramsSchema.extend(idParamSchema("credentialSetId", "gatewayCredentialSet").shape)
const grantParams = paramsSchema.extend(idParamSchema("grantId", "inferenceProviderAccess").shape)
const nameSchema = z.string().trim().min(1).max(255)
const modelIdsSchema = z.array(nameSchema).max(500)
const pinnedModelIdsSchema = modelIdsSchema.refine((ids) => new Set(ids).size === ids.length, "Pinned models must be unique.")
const enableModelsSchema = z.object({ modelGroupId: denTypeIdSchema("gatewayModelGroup"), modelIds: modelIdsSchema.min(1) }).strict()
const modelManagementGroupSchema = z.object({ id: denTypeIdSchema("gatewayModelGroup"), name: z.string(), status: z.enum(GATEWAY_PROVIDER_STATUSES), modelIds: modelIdsSchema })
const modelManagementProviderSchema = z.object({ id: denTypeIdSchema("inferenceProvider"), name: z.string(), providerId: z.string(), status: z.enum(GATEWAY_PROVIDER_STATUSES), modelIds: modelIdsSchema, modelGroups: z.array(modelManagementGroupSchema) })
const credentialSchema = z.object({ kind: z.enum(GATEWAY_PROVIDER_CREDENTIAL_KINDS), secret: z.string().trim().min(1).max(65535) }).strict()
const apiKeysSchema = z.record(nameSchema, z.string().trim().max(65535))
const oauthFields = {
  oauthClientId: z.string().trim().max(255).optional(), oauthClientSecret: z.string().trim().max(4096).optional(),
  oauthTenantId: z.string().trim().max(64).optional().describe("Microsoft Foundry member sets: the Entra ID directory (tenant) ID. Empty string clears."),
  awsSso: gatewayAwsSsoSettingsSchema.nullable().optional().describe("Amazon Bedrock member sets: IAM Identity Center access portal URL, its region, the AWS account ID and the permission set name members get. null clears."),
}
const groupWriteFields = {
  name: nameSchema,
  profile: gatewayModelProfileSchema.optional(),
  description: z.string().max(10000).nullable().optional(),
  status: z.enum(GATEWAY_PROVIDER_STATUSES).optional(),
}
const groupMembershipWriteFields = { modelIds: modelIdsSchema.optional(), allModels: z.literal(true).optional() }
function exclusiveGroupMembership(input: { modelIds?: string[]; allModels?: true; profile?: unknown }, ctx: z.RefinementCtx) {
  if (input.profile && (input.modelIds !== undefined || input.allModels)) {
    ctx.addIssue({ code: "custom", message: "A profile defines its own membership. Omit modelIds and allModels." })
  } else if (input.modelIds !== undefined && input.allModels === true) {
    ctx.addIssue({ code: "custom", message: "Specify either modelIds or allModels, not both." })
  }
}
const groupCreateWrite = z.object({ ...groupWriteFields, ...groupMembershipWriteFields }).strict().superRefine((input, ctx) => {
  exclusiveGroupMembership(input, ctx)
  if (input.modelIds === undefined && input.allModels !== true && !input.profile) {
    ctx.addIssue({ code: "custom", message: "Specify modelIds, allModels: true, or a model profile." })
  }
})
const groupPatchWrite = z.object({ ...groupWriteFields, name: nameSchema.optional(), ...groupMembershipWriteFields }).strict().superRefine(exclusiveGroupMembership)
const setWrite = z.object({ name: nameSchema, credentialMode: z.enum(GATEWAY_PROVIDER_CREDENTIAL_MODES), credential: credentialSchema.optional(), apiKeys: apiKeysSchema.optional(), ...oauthFields, status: z.enum(GATEWAY_PROVIDER_STATUSES).optional() }).strict()
const audienceSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("organization") }).strict(),
  z.object({ type: z.literal("team"), teamId: denTypeIdSchema("team") }).strict(),
  z.object({ type: z.literal("member"), memberId: denTypeIdSchema("member") }).strict(),
])
const grantWrite = z.object({ modelGroupId: denTypeIdSchema("gatewayModelGroup"), credentialSetId: denTypeIdSchema("gatewayCredentialSet"), audience: audienceSchema, profile: z.literal(true).optional() }).strict()
const settingsSchema = gatewayProviderSettingsSchema
const legacyFields = { credentialMode: z.enum(GATEWAY_PROVIDER_CREDENTIAL_MODES).optional(), credential: credentialSchema.optional(), apiKeys: apiKeysSchema.optional(), ...oauthFields, allMembers: z.boolean().optional(), memberIds: z.array(denTypeIdSchema("member")).max(500).optional(), teamIds: z.array(denTypeIdSchema("team")).max(500).optional() }
const universeSchema = modelIdsSchema.describe("Provider universe policy: [] follows all supported catalog models; nonempty restricts to these IDs. Does not grant group membership.")
const reuseCredentialFromSchema = denTypeIdSchema("inferenceProvider").describe("Amazon Bedrock only: copy the organization AWS keys of another Amazon Bedrock provider in this organization, server-side. Mutually exclusive with credential and apiKeys.")
const createSchema = z.object({ name: nameSchema, providerId: nameSchema, modelIds: universeSchema.default([]), settings: settingsSchema.optional(), status: z.enum(GATEWAY_PROVIDER_STATUSES).optional(), ...legacyFields, reuseCredentialFrom: reuseCredentialFromSchema.optional(), shareFromDevice: z.literal(true).optional().describe("Atomically refuse if this organization already has an active provider for the catalog id. Requires an explicit shared API key and Everyone grant; no credential or audience mutation of existing providers.") }).strict().superRefine(singleCredential).superRefine((input, ctx) => {
  if (input.shareFromDevice && (input.credential?.kind !== "api_key" || input.allMembers !== true || input.credentialMode === "member" || input.status === "disabled")) {
    ctx.addIssue({ code: "custom", message: "Sharing a device provider needs a shared API key, active status and explicit Everyone access." })
  }
})
const patchSchema = z.object({ name: nameSchema.optional(), providerId: nameSchema.optional(), modelIds: universeSchema.optional(), pinnedModelIds: pinnedModelIdsSchema.optional(), settings: settingsSchema.optional(), status: z.enum(GATEWAY_PROVIDER_STATUSES).optional(), ...legacyFields }).strict().superRefine((input, ctx) => {
  singleCredential(input, ctx)
  if (input.pinnedModelIds !== undefined && Object.keys(input).length !== 1) {
    ctx.addIssue({ code: "custom", path: ["pinnedModelIds"], message: "Update pinned models separately from provider configuration." })
  }
})
const testConnectionSchema = z.object({ providerId: nameSchema, model: nameSchema, settings: settingsSchema.optional(), credential: credentialSchema.optional(), apiKeys: apiKeysSchema.optional(), reuseCredentialFrom: reuseCredentialFromSchema.optional() }).strict().superRefine(singleCredential)
const awsExternalIdSchema = z.object({ externalId: z.string() }).meta({ ref: "GatewayAwsExternalId" })
const testConnectionResultSchema = z.object({ ok: z.boolean(), model: z.string(), status: z.number().int().nullable(), code: z.string().nullable(), message: z.string().nullable() }).meta({ ref: "GatewayProviderTestResult" })
const TEST_CONNECTION_WINDOW_MS = 10 * 60_000
const oauthQuery = z.object({ credentialSetId: denTypeIdSchema("gatewayCredentialSet").optional(), redirectTo: z.string().trim().min(1).max(2048).optional() }).strict()
function singleCredential(input: { credential?: unknown; apiKeys?: unknown; reuseCredentialFrom?: unknown; credentialMode?: unknown }, ctx: z.RefinementCtx) {
  if (input.credential !== undefined && input.apiKeys !== undefined) ctx.addIssue({ code: "custom", message: "Provide credential or apiKeys, not both." })
  if (input.reuseCredentialFrom !== undefined && (input.credential !== undefined || input.apiKeys !== undefined || input.credentialMode === "member")) {
    ctx.addIssue({ code: "custom", message: "reuseCredentialFrom replaces credential and apiKeys and requires organization credentials." })
  }
}

const groupSchema = z.object({ name: nameSchema, description: z.string().nullable(), modelIds: modelIdsSchema, status: z.enum(GATEWAY_PROVIDER_STATUSES), id: denTypeIdSchema("gatewayModelGroup"), profile: gatewayModelProfileSchema.optional() }).strict()
const credentialStatus = z.enum(["ready", "member_auth_required", "org_credential_missing"])
const setSchema = z.object({ id: denTypeIdSchema("gatewayCredentialSet"), name: z.string(), createdAt: z.string().datetime().optional(), createdBy: z.object({ id: denTypeIdSchema("member"), name: z.string().nullable(), email: z.string().nullable() }).nullable().optional().describe("Who created the set. Omitted unless the caller holds Manage Gateway providers."), credentialMode: z.enum(GATEWAY_PROVIDER_CREDENTIAL_MODES), status: z.enum(GATEWAY_PROVIDER_STATUSES), configured: z.boolean(), credentialStatus, oauthClientId: z.string().nullable().optional(), hasOauthClientSecret: z.boolean().optional(), oauthTenantId: z.string().nullable().optional(), awsSso: gatewayAwsSsoSettingsSchema.nullable().optional() })
const grantSchema = grantWrite.extend({ id: denTypeIdSchema("inferenceProviderAccess") })
const modelSchema = z.object({ id: z.string(), name: z.string(), modelProfile: z.literal(true).optional(), config: z.object({ id: z.string() }).catchall(z.unknown()), upstreamModelId: z.string(), modelGroupId: denTypeIdSchema("gatewayModelGroup"), modelGroupName: z.string(), credentialSetId: denTypeIdSchema("gatewayCredentialSet"), credentialSetName: z.string() })
const summarySchema = z.object({
  modelIds: universeSchema, pinnedModelIds: z.array(z.string()).describe("Ordered catalog model IDs in management responses; only caller-usable gwm aliases in public list/connect responses. Pins never grant access."), catalogWarning: z.string().optional(),
  id: denTypeIdSchema("inferenceProvider"), providerId: z.string(), name: z.string(), source: z.literal("openwork_gateway"), credentialMode: z.enum(GATEWAY_PROVIDER_CREDENTIAL_MODES), credentialStatus, authUrl: z.string().nullable(), status: z.enum(GATEWAY_PROVIDER_STATUSES), createdAt: z.string().datetime().optional(), updatedAt: z.string().datetime(), providerConfig: z.record(z.string(), z.unknown()),
  models: z.array(modelSchema),
  modelAssignmentsComplete: z.boolean().describe("True only when models and authorizationRequests.models represent every effective active grant's model alias within the provider universe. False for credential, catalog, or model configuration omissions, even when aggregate credentialStatus is ready. Only true permits absence to establish model removal."),
  authorizationRequests: z.array(z.object({ credentialSetId: denTypeIdSchema("gatewayCredentialSet"), name: z.string(), authUrl: z.string(), models: z.array(modelSchema).optional() })),
  migration: z.object({ llmProviderId: denTypeIdSchema("llmProvider"), runtimeEnvNames: z.array(z.string()) }).optional(),
}).meta({ ref: "GatewayProviderSummary" })
const trueFoundryAttentionReason = z.enum(["not_in_truefoundry", "user_inactive", "token_limit", "no_models", "error"])
const trueFoundryStatusSchema = z.object({ controlPlaneUrl: z.string().nullable(), gatewayBaseUrl: z.string().nullable(), createMissingUsers: z.boolean(), trackUsageCosts: z.boolean().describe("Record known request costs in OpenWork."), budgetAuthority: z.enum(BUDGET_AUTHORITIES), pricingCoverage: z.array(gatewayTrueFoundryModelPricingSchema).optional(), activeOpenWorkLimits: gatewayTrueFoundryOpenWorkLimitsSchema.describe("Whether assigned, unarchived OpenWork spending limits are configured. The provider detail includes up to five names for callers with Manage Gateway providers."), hasAdminKey: z.boolean(), lastSyncedAt: z.string().datetime().nullable(), lastSyncError: z.string().nullable(), discoveryWarning: z.string().nullable().optional().describe("Why model pricing verification was degraded during the last successful TrueFoundry sync."), modelCount: z.number().int().describe("Models people are served."), availableModels: z.array(z.object({ id: z.string(), name: z.string() })).describe("Every chat model TrueFoundry listed at the last sync, picked or not."), selectedModelIds: z.array(z.string()).nullable().describe("Models an admin picked, or null when people get every TrueFoundry model."), activeMemberCount: z.number().int(), createdUserCount: z.number().int(), attentionCount: z.number().int(), attention: z.array(z.object({ memberId: denTypeIdSchema("member"), name: z.string().nullable(), email: z.string().nullable(), reason: trueFoundryAttentionReason, message: z.string().nullable() })) }).meta({ ref: "GatewayTrueFoundryStatus" })
const trueFoundryKeySchema = z.string().trim().min(1).max(8192)
const trueFoundryCreateMissingUsersSchema = z.boolean().describe("Create missing users in TrueFoundry: when an allowed person's OpenWork email is not a TrueFoundry user, add them to TrueFoundry (default member role, no invite email) and create their token. They get only TrueFoundry's default models until a TrueFoundry admin configures their teams and access.")
const trueFoundryTrackUsageCostsSchema = z.boolean().describe("Record known costs in OpenWork from the provider response or verified pricing. Off by default. OpenWork spending limits require cost tracking.")
const trueFoundryCreateSchema = z.object({ name: nameSchema.default("TrueFoundry"), controlPlaneUrl: z.string().trim().min(1).max(2048).describe("The address people open TrueFoundry at, e.g. https://acme.truefoundry.cloud."), gatewayUrl: z.string().trim().min(1).max(2048).optional().describe("The TrueFoundry AI Gateway base URL when it is not <controlPlaneUrl>/api/llm."), apiKey: trueFoundryKeySchema.describe("A TrueFoundry virtual account token with the tenant admin role. Write-only; never a personal access token."), createMissingUsers: trueFoundryCreateMissingUsersSchema.default(false), trackUsageCosts: trueFoundryTrackUsageCostsSchema.default(false), budgetAuthority: z.enum(BUDGET_AUTHORITIES).default("openwork"), acknowledgeOpenWorkBypass: z.literal(true).optional(), allMembers: z.boolean().optional(), memberIds: z.array(denTypeIdSchema("member")).max(500).optional(), teamIds: z.array(denTypeIdSchema("team")).max(500).optional() }).strict()
const trueFoundryModelPickSchema = z.array(z.string().trim().min(1).max(255)).min(1).max(500).nullable().describe("The TrueFoundry models people get: model ids from availableModels (\"Only the ones I pick\"), or null for every TrueFoundry model, including ones added later.")
const trueFoundrySyncResultSchema = z.object({ modelCount: z.number().int(), people: z.number().int(), tokensCreated: z.number().int(), usersCreated: z.number().int(), notInTrueFoundry: z.number().int(), noModels: z.number().int(), tokenLimit: z.number().int(), errors: z.number().int(), removed: z.number().int() })
const trueFoundryMemberStatusSchema = z.object({ status: z.string(), message: z.string().nullable(), ready: z.boolean() })
function logSignInRouteError(route: "start" | "browser_status" | "browser_start", requestId: string | undefined, error: unknown) {
  if (error instanceof GatewayWriteError || error instanceof OAuthTokenExchangeError) {
    appLogger.warn("gateway_sign_in_refused", { request_id: requestId, route, error_code: error.code, ...(error instanceof GatewayWriteError ? { http_status: error.status } : {}) })
    return
  }
  appLogger.error("gateway_sign_in_unexpected_error", { request_id: requestId, route, error })
}
const liteLlmSignInCheckSchema = z.object({
  at: z.string().datetime(),
  memberId: denTypeIdSchema("member"),
  memberName: z.string().nullable(),
  outcome: z.enum(GATEWAY_LITELLM_SIGN_IN_OUTCOMES).describe("verified: LiteLLM accepted the person's token and listed the models. connected: signed in, but LiteLLM could not be reached to check. litellm_rejected: LiteLLM refused the token. missing_models: LiteLLM accepted it but did not list some configured models. failed: sign-in did not finish."),
  step: z.enum(GATEWAY_LITELLM_SIGN_IN_STEPS).nullable().describe("Where a failed or rejected sign-in stopped: identity_provider (the identity provider refused), token_exchange, identity (the ID token did not verify) or litellm."),
  code: z.string().nullable().describe("A stable code: an OpenWork error code such as oauth_invalid_client, idp_<error> returned by the identity provider such as idp_access_denied, or a LiteLLM reason such as jwt_mismatch."),
  httpStatus: z.number().int().nullable(),
}).meta({ ref: "GatewayLiteLlmSignInCheck" })
const liteLlmStatusSchema = z.object({ mode: z.enum(GATEWAY_PROVIDER_CREDENTIAL_MODES), keySource: z.enum(["personal", "issued", "entra", "oidc"]).nullable(), issueStrategy: z.enum(["per_team", "mirror"]).nullable(), mirrorFallback: z.enum(["per_team", "error"]).nullable(), issuedMemberCount: z.number().int(), attentionCount: z.number().int(), attention: z.array(z.object({ memberId: denTypeIdSchema("member"), name: z.string().nullable(), email: z.string().nullable(), reason: z.enum(["not_in_litellm", "no_key_to_mirror", "no_models", "error"]) })), baseUrl: z.string().nullable(), spendTracking: z.boolean(), hasSyncKey: z.boolean(), lastSyncedAt: z.string().datetime().nullable(), lastSyncError: z.string().nullable(), modelCount: z.number().int(), teamCount: z.number().int(), connectedMemberCount: z.number().int(), entraScope: z.string().optional().describe("keySource entra: the API scope members' Microsoft access tokens are issued for. Only for callers who hold Manage Gateway providers."), oidcIssuer: z.string().optional().describe("keySource oidc: the issuer of the company identity provider members sign in with. Only for callers who hold Manage Gateway providers."), oidcScope: z.string().optional().describe("keySource oidc: the API scope members' access tokens are issued for. Only for callers who hold Manage Gateway providers."), signInCheck: liteLlmSignInCheckSchema.nullable().optional().describe("keySource entra or oidc: the most recent member sign-in and what happened, or null when nobody has signed in since the sign-in settings last changed. Only for callers who hold Manage Gateway providers.") }).meta({ ref: "GatewayLiteLlmStatus" })
const detailsSchema = summarySchema.extend({ litellm: liteLlmStatusSchema.optional(), truefoundry: trueFoundryStatusSchema.optional().describe("TrueFoundry providers: addresses, sync state and people OpenWork has no working token for. Never a key or token."), custom: gatewayCustomProviderStatusSchema.meta({ ref: "GatewayCustomProviderStatus" }).optional().describe("Custom OpenAI-compatible providers: address, models and whether a key is stored (never the key). Only for callers who hold Manage Gateway providers."), settings: z.record(z.string(), z.unknown()), modelGroups: z.array(groupSchema), credentialSets: z.array(setSchema), accessGrants: z.array(grantSchema), oauthCallbackUrl: z.string().optional(), credentials: z.array(z.object({ id: denTypeIdSchema("inferenceProviderCredential"), credentialSetId: denTypeIdSchema("gatewayCredentialSet"), subject: z.string(), orgMembershipId: denTypeIdSchema("member").nullable(), memberName: z.string().nullable(), memberEmail: z.string().nullable(), kind: z.enum(GATEWAY_PROVIDER_CREDENTIAL_KINDS), status: z.enum(GATEWAY_PROVIDER_CREDENTIAL_STATUSES), expiresAt: z.string().datetime().nullable(), externalId: z.string().optional().describe("The external ID the customer's trust policy must require. Only on an active cross-account Bedrock role.") })).optional().describe("Per-person credential rows. Only for callers who hold Manage Gateway providers."), credentialCounts: z.object({ total: z.number().int(), active: z.number().int(), revoked: z.number().int(), refreshFailed: z.number().int() }).optional().describe("Credential counts by status, returned instead of credentials to callers who may only view providers.") }).meta({ ref: "GatewayProviderDetails" })
const detailsResponse = z.object({ inferenceProvider: detailsSchema })
const connectResponse = z.object({ inferenceProvider: summarySchema.extend({ apiKey: z.string(), apiKeys: z.record(z.string(), z.string()) }) })
const gatewayErrorSchema = z.object({ error: z.string(), message: z.string().optional() })
const providerHasUsageLimitsSchema = gatewayProviderHasUsageLimitsSchema.meta({ ref: "GatewayProviderHasUsageLimits" })
const deleteProviderQuery = z.object({
  usageLimits: z.enum(GATEWAY_PROVIDER_REMOVAL_LIMIT_ACTIONS).optional().describe("What happens to active usage limits scoped to this provider. move: re-scope them to moveUsageLimitsTo. archive: archive them. Required when such limits exist."),
  moveUsageLimitsTo: denTypeIdSchema("inferenceProvider").optional().describe("With usageLimits=move: another active Gateway provider of this organization."),
}).superRefine((input, ctx) => {
  if (input.usageLimits === "move" && !input.moveUsageLimitsTo) ctx.addIssue({ code: "custom", path: ["moveUsageLimitsTo"], message: "Choose the provider the usage limits move to." })
  if (input.usageLimits !== "move" && input.moveUsageLimitsTo) ctx.addIssue({ code: "custom", path: ["moveUsageLimitsTo"], message: "moveUsageLimitsTo is only used with usageLimits=move." })
})
const liteLlmKeySchema = z.string().trim().min(1).max(4096)
const liteLlmModeSchema = z.enum(["org", "member", "issued"]).describe("org: one organization LiteLLM key for everyone, with OpenWork spend tracking. member: each person connects their own LiteLLM key. issued: OpenWork creates a LiteLLM key for each allowed person, found by their OpenWork email. In member and issued modes apiKey is a LiteLLM admin key and OpenWork spend tracking is off.")
const liteLlmIssueStrategySchema = z.enum(["per_team", "mirror"]).describe("issued mode. per_team: one key per LiteLLM team the person belongs to, or one key without a team when they are in none. mirror: a copy of their oldest active key (team, models, aliases, tags, expiry; never key-level budgets or rate limits).")
const liteLlmMirrorFallbackSchema = z.enum(["per_team", "error"]).describe("issued + mirror: for someone with no key to copy, create per-team keys, or report them and create nothing.")
const liteLlmKeyCreateSchema = z.object({ name: nameSchema.default("LiteLLM"), baseUrl: z.string().trim().min(1).max(2048).describe("LiteLLM proxy URL, with or without /v1."), mode: liteLlmModeSchema, issueStrategy: liteLlmIssueStrategySchema.optional(), mirrorFallback: liteLlmMirrorFallbackSchema.optional(), apiKey: liteLlmKeySchema.describe("Organization key (org mode) or admin key (member and issued modes). Write-only."), allMembers: z.boolean().optional(), memberIds: z.array(denTypeIdSchema("member")).max(500).optional(), teamIds: z.array(denTypeIdSchema("team")).max(500).optional() }).strict()
const liteLlmEntraFields = {
  oauthTenantId: z.string().trim().min(1).max(64).describe("Directory (tenant) ID of the Entra ID tenant, a GUID."),
  oauthClientId: z.string().trim().min(1).max(255).describe("Application (client) ID of the Entra app registration people sign in to."),
  oauthClientSecret: z.string().trim().min(1).max(4096).describe("A client secret of that app registration. Write-only."),
  oauthScope: z.string().trim().min(1).max(512).describe("One API scope that app registration exposes, for example api://<application-id>/access. LiteLLM must accept access tokens for it; Microsoft Graph and Azure Cognitive Services scopes are refused."),
  modelIds: z.array(z.string().trim().min(1).max(255)).min(1).max(500).describe("The LiteLLM model names people may use. OpenWork holds no LiteLLM key in this mode, so it cannot read them from the proxy."),
}
const liteLlmEntraCreateSchema = z.object({ name: nameSchema.default("LiteLLM"), baseUrl: z.string().trim().min(1).max(2048).describe("LiteLLM proxy URL, with or without /v1."), mode: z.literal("entra").describe("entra: the proxy accepts sign-in tokens instead of LiteLLM keys (LiteLLM JWT auth). Each allowed person signs in with Microsoft Entra ID, and their own access token is sent to LiteLLM. No LiteLLM key is stored, nothing is synced, and OpenWork spend tracking is off."), ...liteLlmEntraFields, allMembers: z.boolean().optional(), memberIds: z.array(denTypeIdSchema("member")).max(500).optional(), teamIds: z.array(denTypeIdSchema("team")).max(500).optional() }).strict()
const liteLlmOidcFields = {
  oidcIssuer: z.string().trim().min(1).max(2048).describe("Issuer URL of the authorization server people sign in with, exactly as its discovery document names it, for example https://example.okta.com/oauth2/default. OpenWork reads <oidcIssuer>/.well-known/openid-configuration. It must issue signed access tokens (JWTs) LiteLLM can check; Okta's org authorization server does not, so use a custom one."),
  oidcScope: z.string().trim().min(1).max(1024).describe("The API scopes that authorization server issues LiteLLM access tokens for, separated by spaces, for example litellm. OpenWork adds openid, profile and offline_access itself."),
}
const liteLlmOidcCreateSchema = z.object({ name: nameSchema.default("LiteLLM"), baseUrl: z.string().trim().min(1).max(2048).describe("LiteLLM proxy URL, with or without /v1."), mode: z.literal("oidc").describe("oidc: the proxy accepts sign-in tokens instead of LiteLLM keys (LiteLLM JWT auth), and people sign in with the company's own OpenID Connect identity provider, such as Okta. Each person signs in once on the identity provider's page; OpenWork then refreshes their token in the background. No LiteLLM key is stored, nothing is synced, and OpenWork spend tracking is off. Requires the SSO model sign-in feature."), oidcIssuer: liteLlmOidcFields.oidcIssuer, oauthClientId: z.string().trim().min(1).max(255).describe("Client ID of the OIDC web app people sign in to."), oauthClientSecret: liteLlmEntraFields.oauthClientSecret.describe("A client secret of that app. Write-only."), oidcScope: liteLlmOidcFields.oidcScope, modelIds: liteLlmEntraFields.modelIds, allMembers: z.boolean().optional(), memberIds: z.array(denTypeIdSchema("member")).max(500).optional(), teamIds: z.array(denTypeIdSchema("team")).max(500).optional() }).strict()
const liteLlmCreateSchema = z.discriminatedUnion("mode", [liteLlmKeyCreateSchema, liteLlmEntraCreateSchema, liteLlmOidcCreateSchema])
const liteLlmUpdateSchema = z.object({ apiKey: liteLlmKeySchema.optional(), issueStrategy: liteLlmIssueStrategySchema.optional(), mirrorFallback: liteLlmMirrorFallbackSchema.optional(), oauthTenantId: liteLlmEntraFields.oauthTenantId.optional(), oauthClientId: liteLlmEntraFields.oauthClientId.optional(), oauthClientSecret: liteLlmEntraFields.oauthClientSecret.optional(), oauthScope: liteLlmEntraFields.oauthScope.optional(), oidcIssuer: liteLlmOidcFields.oidcIssuer.optional(), oidcScope: liteLlmOidcFields.oidcScope.optional(), modelIds: liteLlmEntraFields.modelIds.optional() }).strict().refine((input) => Object.keys(input).length > 0, "Provide apiKey, issueStrategy or mirrorFallback.")
const liteLlmSyncResultSchema = z.object({ modelCount: z.number().int(), groupCount: z.number().int(), teamCount: z.number().int(), members: z.object({ matched: z.number().int(), rejected: z.number().int(), unavailable: z.number().int(), removed: z.number().int() }), warnings: z.array(z.string()), issued: z.object({ people: z.number().int(), keys: z.number().int(), notInLiteLlm: z.number().int(), noKeyToMirror: z.number().int(), noModels: z.number().int(), errors: z.number().int(), removed: z.number().int() }).optional() })
const liteLlmIssueStatusSchema = z.object({ status: z.string(), message: z.string().nullable(), keyCount: z.number().int() })
const liteLlmConnectResultSchema = z.object({ connected: z.literal(true), modelGroupId: denTypeIdSchema("gatewayModelGroup"), modelGroupName: z.string(), modelIds: z.array(z.string()) })

function route(summary: string, description: string, schema?: z.ZodType, status: 200 | 201 | 204 = 200, secret = false, metadata: Pick<DescribeRouteOptions, "security" | "responses"> & { "x-mcp"?: boolean; "x-mcp-search-aliases"?: string[] } = {}) {
  const options: DescribeRouteOptions & { "x-mcp"?: boolean; "x-mcp-search-aliases"?: string[] } = {
    ...metadata,
    "x-mcp": metadata["x-mcp"] ?? false, tags: ["Inference Providers"], summary, description,
    responses: { [status]: schema ? jsonResponse(summary, schema) : emptyResponse(summary), 400: jsonResponse("Invalid request or provider configuration.", z.union([invalidRequestSchema, gatewayErrorSchema])), 401: jsonResponse("Sign-in required.", unauthorizedSchema), 403: jsonResponse("Access denied or Gateway management disabled.", z.union([forbiddenSchema, gatewayManagementUnavailableSchema])), 404: jsonResponse("Resource not found.", notFoundSchema), 409: jsonResponse("Selection or resource conflict.", gatewayErrorSchema), ...metadata.responses },
    ...(secret ? { "x-mcp": false as const } : {}),
  }
  return describeRoute(options)
}

type Actor = NonNullable<OrgRouteVariables["organizationContext"]>
type GatewayManagementKey = "gateway_providers.view" | "gateway_providers.manage"
const VIEW: GatewayManagementKey = "gateway_providers.view"
const MANAGE: GatewayManagementKey = "gateway_providers.manage"
const managementRead: MiddlewareHandler<{ Variables: OrgRouteVariables }> = async (c, next) => {
  const permission = await requirePermission(c, VIEW)
  if (!permission.ok) return c.json(permission.response, orgAccessFailureStatus(permission.response), permissionFailureHeaders(permission.response))
  const unavailable = gatewayManagementUnavailable()
  if (unavailable) return c.json(unavailable, 403)
  await next()
}
const providerAuditRequests = new WeakMap<Request, { providerId: string; capture: ProviderAuditCapture | null }>()
const managementWrite: MiddlewareHandler<{ Variables: OrgRouteVariables }> = async (c, next) => {
  const actor = c.get("organizationContext")
  const step = providerAuditStep(c.req.method, c.req.routePath)
  const parsed = paramsSchema.safeParse({ inferenceProviderId: c.req.param("inferenceProviderId") })
  const providerId = parsed.success ? parsed.data.inferenceProviderId : createDenTypeId("inferenceProvider")
  const capture = actor && step && "auditCaptureEnabled" in env && env.auditCaptureEnabled === true
    ? await loadProviderAudit(db, true, providerRequestAuditContext({ organizationId: actor.organization.id, memberId: actor.currentMember.id, userId: actor.currentMember.userId, credentialId: c.get("apiKey")?.id, providerId, workflowStep: step, routeParams: { groupId: c.req.param("groupId"), credentialSetId: c.req.param("credentialSetId"), grantId: c.req.param("grantId") }, serverRequestId: c.get("requestId"), headers: c.req.raw.headers }), step)
    : null
  providerAuditRequests.set(c.req.raw, { providerId, capture })
  let status = 500
  try {
    const permission = await requirePermission(c, MANAGE)
    if (!permission.ok) {
      const failureStatus = orgAccessFailureStatus(permission.response)
      status = failureStatus
      return c.json(permission.response, failureStatus, permissionFailureHeaders(permission.response))
    }
    const unavailable = gatewayManagementUnavailable()
    if (unavailable) { status = 403; return c.json(unavailable, 403) }
    const agent = c.get("session")?.id === "mcp_internal"
    if (agent || c.get("apiKey")) {
      const body: unknown = await c.req.raw.clone().json().catch(() => null)
      const carriesKey = typeof body === "object" && body !== null
        && ["credential", "apiKeys", "apiKey", "oauthClientSecret"].some((key) => Object.getOwnPropertyDescriptor(body, key)?.value !== undefined)
      if (carriesKey) {
        status = 400
        return c.json({ error: "secure_entry_required", message: "Do not send keys through the agent or an API key. Leave the key out; the person adds it in a private field in OpenWork." }, 400)
      }
    }
    await next()
    status = c.res.status
  } finally {
    providerAuditRequests.delete(c.req.raw)
    await recordProviderAttempt(db, capture, status)
  }
}
const awsExternalIdAccess: MiddlewareHandler<{ Variables: OrgRouteVariables }> = async (c, next) => {
  const permission = await requirePermission(c, MANAGE)
  if (!permission.ok) return c.json(permission.response, orgAccessFailureStatus(permission.response), permissionFailureHeaders(permission.response))
  const unavailable = gatewayManagementUnavailable()
  if (unavailable) return c.json(unavailable, 403)
  await next()
}
const testConnectionAccess: MiddlewareHandler<{ Variables: OrgRouteVariables }> = async (c, next) => {
  const permission = await requirePermission(c, MANAGE)
  if (!permission.ok) return c.json(permission.response, orgAccessFailureStatus(permission.response), permissionFailureHeaders(permission.response))
  const unavailable = gatewayManagementUnavailable()
  if (unavailable) return c.json(unavailable, 403)
  if (c.get("session")?.id === "mcp_internal" || c.get("apiKey")) {
    return c.json({ error: "secure_entry_required", message: "Do not send keys through the agent or an API key. A person tests the key in a private field in OpenWork." }, 400)
  }
  await next()
}
async function pendingKeyPrompt(provider: GatewayProvider, setId: string | null) {
  const shape = gatewayCredentialShape(provider.provider_id, readProviderEnvNames(provider.provider_config))
  if (!setId || !shape) return null
  const [set] = await db.$primary.select({ mode: GatewayCredentialSetTable.credential_mode }).from(GatewayCredentialSetTable)
    .where(and(eq(GatewayCredentialSetTable.id, normalizeDenTypeId("gatewayCredentialSet", setId)), eq(GatewayCredentialSetTable.gateway_provider_id, provider.id)))
  if (set?.mode !== "org") return null
  const [credential] = await db.$primary.select({ status: GatewayProviderCredentialTable.status }).from(GatewayProviderCredentialTable)
    .where(and(eq(GatewayProviderCredentialTable.credential_set_id, normalizeDenTypeId("gatewayCredentialSet", setId)), eq(GatewayProviderCredentialTable.subject, "org")))
  if (credential?.status === "active") return null
  return credentialPromptResponseFields(gatewayProviderCredentialPrompt({
    inferenceProviderId: provider.id, credentialSetId: setId, name: provider.name, shape,
    destination: gatewayUpstreamDestination(provider.provider_id, provider.provider_config, provider.settings),
  }))
}
async function providerTransaction<T>(c: { req: { raw: Request; param: (key: string) => string | undefined }; get: (key: "organizationContext") => OrgRouteVariables["organizationContext"] }, mutate: (tx: GatewayTx, provider: GatewayProvider) => Promise<T>, options: { lockOrganization?: boolean } = {}): Promise<T> {
  const actor = c.get("organizationContext")
  const id = c.req.param("inferenceProviderId")
  if (!actor || !id) throw new GatewayWriteError(403, "forbidden")
  return db.transaction(async (tx) => {
    const capture = providerAuditRequests.get(c.req.raw)?.capture ?? null
    if (capture) await recheckAuditEntitlement(tx, actor.organization.id)
    if (options.lockOrganization) await lockUsageOrganization(tx, actor.organization.id)
    const provider = await getProvider(tx, actor, id, true)
    await requireLiveManage(tx, actor)
    return providerAuditMutation(tx, capture, () => mutate(tx, provider))
  })
}
async function requireLiveManage(tx: GatewayTx, actor: Actor) {
  if (!(await holdsLiveManage(tx, actor))) throw new GatewayWriteError(403, "forbidden", permissionDeniedMessage(MANAGE))
}
async function holdsLiveManage(tx: GatewayTx, actor: Actor) {
  const permissions = await resolvePermissionsForMember({ organizationId: actor.organization.id, memberId: actor.currentMember.id, database: tx })
  return permissions.has(MANAGE)
}
async function liveMember(database: GatewayTx | typeof db | typeof db.$primary, actor: Actor, lock: boolean) {
  const query = database.select().from(MemberTable).where(and(eq(MemberTable.id, actor.currentMember.id), eq(MemberTable.organizationId, actor.organization.id), isNull(MemberTable.removedAt)))
  const [member] = await (lock ? query.for("update") : query)
  if (!member?.userId) throw new GatewayWriteError(403, "forbidden")
  return member
}
async function getProvider(database: GatewayTx | typeof db | typeof db.$primary, actor: Actor, id: string, lock = false) {
  await liveMember(database, actor, lock)
  const query = database.select().from(GatewayProviderTable).where(and(eq(GatewayProviderTable.id, normalizeDenTypeId("inferenceProvider", id)), eq(GatewayProviderTable.organization_id, actor.organization.id)))
  const [provider] = await (lock ? query.for("update") : query)
  if (!provider) throw new GatewayWriteError(404, "inference_provider_not_found")
  return provider
}
function respond(c: { json: (body: unknown, status: 400 | 403 | 404 | 409) => Response }, error: unknown) {
  if (error instanceof GatewayWriteError) {
    return c.json({ error: error.code, message: error.message }, error.status)
  }
  throw error
}
function publicBase(request: Request) {
  if (env.apiPublicUrl) {
    const url = new URL(env.apiPublicUrl)
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error("invalid_api_public_url")
  }
  return resolvePublicApiBaseUrl(request, env.apiPublicUrl)
}
function oauthRedirect(value?: string): string | null {
  if (value === undefined) return null
  try {
    const url = new URL(value)
    if (!url.username && !url.password && (url.protocol === "openwork:" || ["https:", "http:"].includes(url.protocol) && env.publicUrlTrustedOrigins.includes(url.origin))) return url.toString()
  } catch {}
  throw new GatewayWriteError(400, "invalid_redirect")
}
function affectedRows(result: unknown): number {
  if (Array.isArray(result)) return affectedRows(result[0])
  if (typeof result !== "object" || result === null) return 0
  if ("rowsAffected" in result && typeof result.rowsAffected === "number") return result.rowsAffected
  if ("affectedRows" in result && typeof result.affectedRows === "number") return result.affectedRows
  return 0
}
async function touch(tx: GatewayTx, provider: GatewayProvider) {
  await tx.update(GatewayProviderTable).set({ updated_at: new Date() }).where(eq(GatewayProviderTable.id, provider.id))
}
async function defaultMatrix(tx: GatewayTx, provider: GatewayProvider, input: z.infer<typeof createSchema>, creatorId: GatewayMemberId, options: { awaitKey?: boolean } = {}) {
  const audiences: GatewayAccessGrantWrite["audience"][] = [
    ...(input.allMembers ? [{ type: "organization" as const }] : []),
    ...[...new Set(input.memberIds ?? [])].map((memberId) => ({ type: "member" as const, memberId })),
    ...[...new Set(input.teamIds ?? [])].map((teamId) => ({ type: "team" as const, teamId })),
  ]
  const hasCredentialInput = input.credential !== undefined || input.apiKeys !== undefined || input.credentialMode === "member" || input.oauthClientId !== undefined || input.oauthClientSecret !== undefined || input.oauthTenantId !== undefined || input.awsSso !== undefined
  const awaitKey = options.awaitKey === true && !hasCredentialInput && audiences.length > 0
    && gatewayCredentialShape(provider.provider_id, readProviderEnvNames(provider.provider_config)) !== null
  if (!hasCredentialInput && audiences.length && !awaitKey) throw new GatewayWriteError(400, "credential_required", "Configure credentials before granting initial provider access.")
  const set = hasCredentialInput || awaitKey
    ? await writeGatewaySet(tx, provider, { name: "Default credentials", credentialMode: input.credentialMode ?? "org", credential: input.credential, apiKeys: input.apiKeys, oauthClientId: input.oauthClientId, oauthClientSecret: input.oauthClientSecret, oauthTenantId: input.oauthTenantId, awsSso: input.awsSso }, { createdByOrgMembershipId: creatorId }, { awaitOrganizationKey: awaitKey })
    : null
  const models = await tx.select().from(GatewayProviderModelTable).where(eq(GatewayProviderModelTable.gateway_provider_id, provider.id))
  if (!models.length && audiences.length) throw new GatewayWriteError(400, "model_required", "No supported catalog models are available for the requested initial access grants.")
  const groupId = await writeGatewayGroup(tx, provider, { name: "All Allowed Models", modelIds: models.map((model) => model.model_id) })
  if (!set) return { groupId, setId: null }
  for (const audience of audiences) await writeGatewayGrant(tx, provider, { modelGroupId: groupId, credentialSetId: set.id, audience })
  return { groupId, setId: set.id }
}
async function selectOAuthSet(provider: GatewayProvider, memberId: GatewayMemberId, selected?: string): Promise<GatewaySet> {
  const sets = await db.select().from(GatewayCredentialSetTable).where(eq(GatewayCredentialSetTable.gateway_provider_id, provider.id))
  const groups = await db.select().from(GatewayModelGroupTable).where(eq(GatewayModelGroupTable.gateway_provider_id, provider.id))
  const rows = await db.select().from(GatewayProviderAccessTable).where(eq(GatewayProviderAccessTable.gateway_provider_id, provider.id))
  const teams = await memberGatewayTeams(db, provider.organization_id, memberId)
  const grants = effectiveGatewayGrants(rows.filter((grant) => groups.some((group) => group.id === grant.model_group_id && group.status === "active") && sets.some((set) => set.id === grant.credential_set_id && set.status === "active")), memberId, teams.map((team) => team.id))
  const candidates = sets.filter((set) => set.credential_mode === "member" && set.status === "active" && grants.some((grant) => grant.credential_set_id === set.id))
  const chosen = selected ? candidates.filter((set) => set.id === selected) : candidates
  if (!chosen.length) throw new GatewayWriteError(403, "forbidden", "No granted member credential set matches this selection.")
  if (chosen.length !== 1) throw new GatewayWriteError(409, "credential_set_required", "Specify credentialSetId when more than one member credential set is available.")
  return chosen[0]
}

function memberAttemptBinding(provider: GatewayProvider, set: GatewaySet, verifier: string): string | null {
  const method = providerMemberSignInMethod(provider)
  if (method) return memberSignInBinding(method, set, verifier, providerMemberSignInScope(provider))
  if (isLiteLlmProviderId(provider.provider_id)) return googleOAuthClientBinding(verifier, `litellm:${provider.id}`, set.id)
  if (isTrueFoundryProviderId(provider.provider_id)) return googleOAuthClientBinding(verifier, `truefoundry:${provider.id}`, set.id)
  return null
}

async function liteLlmEntraInput(input: { oauthTenantId?: string; oauthScope?: string; modelIds?: string[] }) {
  if (input.oauthTenantId !== undefined && !microsoftTenantIdSchema.safeParse(input.oauthTenantId).success) {
    throw new GatewayWriteError(400, "invalid_tenant_id", "Enter the Entra ID directory (tenant) ID, a GUID such as 00000000-0000-0000-0000-000000000000.")
  }
  const scopeError = input.oauthScope === undefined ? null : microsoftApiScopeError(input.oauthScope)
  if (scopeError) throw new GatewayWriteError(400, "invalid_scope", scopeError)
  const catalog = input.modelIds === undefined ? [] : await getModelsDevCatalogProviders().catch(() => [])
  const models = input.modelIds === undefined ? undefined : liteLlmStaticModels(input.modelIds, catalog)
  if (models && !models.length) throw new GatewayWriteError(400, "model_required", "Enter at least one LiteLLM model name. Wildcards such as openai/* are not model names.")
  return { tenantId: input.oauthTenantId?.toLowerCase(), scope: input.oauthScope, models }
}

async function requireSsoModelSignIn(organizationId: string) {
  if (!await organizationFeatureEnabled(organizationId, "ssoModelSignIn")) throw new GatewayWriteError(403, "feature_disabled", "Company SSO sign-in for models is not enabled for this organization.")
}

function oidcIssuerAllowed(issuer: string) {
  return oidcIssuerSchema.safeParse(issuer).success || (oidcUrlAllowed(issuer) && !new URL(issuer).search)
}

async function liteLlmOidcInput(input: { oidcIssuer?: string; oidcScope?: string; modelIds?: string[] }) {
  if (input.oidcIssuer !== undefined && !oidcIssuerAllowed(input.oidcIssuer)) {
    throw new GatewayWriteError(400, "invalid_issuer", "Enter the issuer URL of your identity provider, for example https://example.okta.com/oauth2/default.")
  }
  const scopeError = input.oidcScope === undefined ? null : oidcApiScopeError(input.oidcScope)
  if (scopeError) throw new GatewayWriteError(400, "invalid_scope", scopeError)
  const scope = input.oidcScope?.trim().split(/\s+/).join(" ")
  const catalog = input.modelIds === undefined ? [] : await getModelsDevCatalogProviders().catch(() => [])
  const models = input.modelIds === undefined ? undefined : liteLlmStaticModels(input.modelIds, catalog)
  if (models && !models.length) throw new GatewayWriteError(400, "model_required", "Enter at least one LiteLLM model name. Wildcards such as openai/* are not model names.")
  if (input.oidcIssuer !== undefined) {
    const issuerError = await oidcIssuerSetupError(input.oidcIssuer)
    if (issuerError) throw new GatewayWriteError(400, issuerError.code, issuerError.message)
  }
  return { issuer: input.oidcIssuer, scope, models }
}

async function liteLlmCall<T>(run: () => Promise<T>): Promise<T> {
  try { return await run() } catch (error) {
    if (error instanceof LiteLlmError) throw liteLlmErrorResponse(error)
    throw error
  }
}
function liteLlmAudiences(input: { allMembers?: boolean; memberIds?: string[]; teamIds?: string[] }): GatewayAccessGrantWrite["audience"][] {
  return [
    ...(input.allMembers ? [{ type: "organization" as const }] : []),
    ...[...new Set(input.memberIds ?? [])].map((memberId) => ({ type: "member" as const, memberId })),
    ...[...new Set(input.teamIds ?? [])].map((teamId) => ({ type: "team" as const, teamId })),
  ]
}

async function attributeMemberOAuthEntry(c: Context, input: { organizationId: string; userId: string; memberId: string }) {
  const attribution = auditSessionUserAttribution(input.userId, input.memberId)
  if (!attribution) return null
  const audited = await attributeAuditRequest(c, { organizationId: input.organizationId, ...attribution })
  return audited.ok ? null : audited.response
}

type BrowserSession = Pick<typeof AuthSessionTable.$inferSelect, "id" | "token" | "userId">
type OauthState = typeof GatewayProviderOauthStateTable.$inferSelect

async function loadBrowserSignInAttempt(c: Context, handle: string, method: GatewayMemberSignInMethod) {
  const cookieToken = await readSignedSessionCookieToken(c)
  const [session] = cookieToken ? await db.select().from(AuthSessionTable).where(and(sessionTokenMatches(cookieToken), gt(AuthSessionTable.expiresAt, new Date()))).limit(1) : []
  if (!session) return { response: c.json({ error: "browser_signin_required", message: "Sign in to OpenWork in this browser, then continue here." }, 401) }
  const [entry] = await db.$primary.select().from(GatewayProviderOauthStateTable).where(eq(GatewayProviderOauthStateTable.state, handle)).limit(1)
  const attempt = entry ? readGoogleOAuthAttempt(entry.code_verifier) : null
  if (!entry || !attempt || entry.used_at || entry.expires_at.getTime() <= Date.now()) throw new GatewayWriteError(400, "oauth_entry_expired", "This connection attempt expired or was already used. Start Connect again.")
  if (attempt.userId !== session.userId) throw new GatewayWriteError(403, "browser_account_mismatch", "Use the same OpenWork account that started Connect. Sign out in this browser and sign in with that account.")
  const [provider] = await db.select().from(GatewayProviderTable).where(eq(GatewayProviderTable.id, entry.gateway_provider_id))
  const [set] = await db.select().from(GatewayCredentialSetTable).where(eq(GatewayCredentialSetTable.id, entry.credential_set_id))
  if (!provider || !set || provider.status !== "active" || providerMemberSignInMethod(provider) !== method
    || attempt.clientBinding !== memberSignInBinding(method, set, attempt.verifier)) throw new GatewayWriteError(403, "oauth_configuration_changed", "Provider configuration changed. Start Connect again.")
  const auditBlocked = await attributeMemberOAuthEntry(c, { organizationId: provider.organization_id, userId: session.userId, memberId: entry.org_membership_id })
  if (auditBlocked) return { response: auditBlocked }
  return { entry, attempt, provider, set, session }
}

async function storeMemberCredential(input: {
  provider: GatewayProvider
  set: GatewaySet
  state: OauthState
  browserSession: BrowserSession
  userId: string
  claim?: boolean
  values: { kind: "oauth_google" | "oauth_azure" | "oauth_oidc" | "aws_sso"; secret: string; expires_at: Date; scopes: string | null }
}) {
  const { provider, set, state } = input
  return db.transaction(async (tx) => {
    if (!await lockMemberOAuthAuthorization(tx, provider, set, state.org_membership_id, input.userId)) return false
    const [liveSession] = await tx.select().from(AuthSessionTable).where(and(eq(AuthSessionTable.id, input.browserSession.id), eq(AuthSessionTable.token, input.browserSession.token), eq(AuthSessionTable.userId, input.browserSession.userId), gt(AuthSessionTable.expiresAt, new Date()))).for("update")
    if (!liveSession) return false
    const [current] = await tx.select().from(GatewayProviderOauthStateTable).where(eq(GatewayProviderOauthStateTable.id, state.id)).for("update")
    if (!current || current.expires_at.getTime() <= Date.now() || current.credential_set_id !== set.id || current.state !== state.state || current.code_verifier !== state.code_verifier || current.org_membership_id !== state.org_membership_id || current.gateway_provider_id !== provider.id || current.redirect_to !== state.redirect_to) return false
    if (input.claim ? current.used_at : !current.used_at) return false
    if (input.claim) await tx.update(GatewayProviderOauthStateTable).set({ used_at: new Date() }).where(eq(GatewayProviderOauthStateTable.id, state.id))
    const [existing] = await tx.select().from(GatewayProviderCredentialTable).where(and(eq(GatewayProviderCredentialTable.credential_set_id, set.id), eq(GatewayProviderCredentialTable.subject, state.org_membership_id))).for("update")
    const now = new Date()
    if (input.values.expires_at.getTime() <= now.getTime()) return false
    const values = { ...input.values, last_refreshed_at: now, refreshing_until: null, last_error: null, status: "active" as const, updated_at: now }
    if (existing) {
      if (existing.gateway_provider_id !== provider.id || existing.organization_id !== provider.organization_id || existing.org_membership_id !== state.org_membership_id) return false
      await tx.update(GatewayProviderCredentialTable).set(values).where(eq(GatewayProviderCredentialTable.id, existing.id))
    } else await tx.insert(GatewayProviderCredentialTable).values({ id: createDenTypeId("inferenceProviderCredential"), gateway_provider_id: provider.id, credential_set_id: set.id, organization_id: provider.organization_id, subject: state.org_membership_id, org_membership_id: state.org_membership_id, ...values })
    return true
  })
}

function awsSsoWriteError(error: unknown): unknown {
  if (!(error instanceof AwsSsoError)) return error
  if (error.transient) return new GatewayWriteError(409, "aws_sso_unavailable", error.message)
  if (error.code === "aws_sso_role_forbidden" || error.code === "aws_sso_access_denied") return new GatewayWriteError(403, error.code, error.message)
  if (error.code === "aws_sso_invalid_request") return new GatewayWriteError(400, error.code, "IAM Identity Center rejected the sign-in. Ask your administrator to check the AWS access portal URL and Identity Center region.")
  return new GatewayWriteError(400, error.code, error.message)
}

export function registerOrgInferenceProviderRoutes<T extends { Variables: OrgRouteVariables }>(app: Hono<T>) {
  registerOrgProviderInventoryRoutes(app)
  registerOrgDeviceProviderShareRoutes(app)
  registerCustomProviderRoutes(app)
  registerOrgGatewayUsageRoutes(app)
  registerOrgGatewayUsageLimitRoutes(app)
  app.get("/v1/inference-providers/model-management", route("List inference gateway providers and model groups for model enablement", "Read-only organization Gateway provider and group selection. Returns saved upstream model IDs, not picker aliases or credentials. An empty provider modelIds policy means all supported catalog models. Requires the View Gateway providers permission and Gateway management.", z.object({ inferenceProviders: z.array(modelManagementProviderSchema) }), 200, false, { "x-mcp": true, "x-mcp-search-aliases": ["find OpenAI provider model groups", "manage provider models", "choose model group to add models"] }), orgMemberRoute(), managementRead, async (c) => {
    try {
      const actor = c.get("organizationContext")
      await liveMember(db, actor, false)
      const providers = await db.select().from(GatewayProviderTable).where(eq(GatewayProviderTable.organization_id, actor.organization.id))
      const inferenceProviders = []
      for (const provider of providers) {
        const groups = await db.select().from(GatewayModelGroupTable).where(eq(GatewayModelGroupTable.gateway_provider_id, provider.id))
        const models = await db.select().from(GatewayProviderModelTable).where(eq(GatewayProviderModelTable.gateway_provider_id, provider.id))
        const links = groups.length ? await db.select().from(GatewayModelGroupModelTable).where(inArray(GatewayModelGroupModelTable.model_group_id, groups.map((group) => group.id))) : []
        inferenceProviders.push({ id: provider.id, name: provider.name, providerId: provider.provider_id, status: provider.status, modelIds: provider.model_ids,
          modelGroups: groups.filter((group) => !group.profile).map((group) => ({ id: group.id, name: group.name, status: group.status,
            modelIds: links.filter((link) => link.model_group_id === group.id).flatMap((link) => models.find((model) => model.id === link.gateway_provider_model_id)?.model_id ?? []) })) })
      }
      return c.json({ inferenceProviders })
    } catch (error) { return respond(c, error) }
  })

  app.get("/v1/inference-providers/:inferenceProviderId/available-models", route("List available upstream models for inference gateway provider", "Read-only trusted models.dev catalog for this provider, including models outside its current policy. Does not enable models or modify saved configuration; unsupported Gateway SDK models are excluded. Requires the View Gateway providers permission and Gateway management.", z.object({ models: z.array(z.object({ id: z.string(), name: z.string() })) }), 200, false, { "x-mcp": true, "x-mcp-search-aliases": ["find new OpenAI models", "available models to add to provider"] }), orgMemberRoute(), managementRead, paramValidator(paramsSchema), async (c) => {
    try {
      const provider = await getProvider(db, c.get("organizationContext"), c.req.valid("param").inferenceProviderId)
      const catalog = await trustedProviderCatalog(provider)
      if (!catalog || catalog.id !== provider.provider_id || catalog.npm !== readProviderConfigNpm(provider.provider_config)) throw new GatewayWriteError(409, "provider_catalog_changed")
      return c.json({ models: resolveGatewayCatalog(catalog, [], provider.provider_config).models.map((model) => ({ id: model.id, name: model.name })) })
    } catch (error) { return respond(c, error) }
  })

  app.post("/v1/inference-providers/:inferenceProviderId/enable-models", route("Add models to inference gateway provider group", "Add upstream catalog model IDs to one explicitly selected existing model group without removing other models or changing access grants. Empty provider modelIds policy stays unrestricted; nonempty policy widens. Repeated calls are idempotent. Requires the Manage Gateway providers permission and Gateway management; session callers must recently reauthenticate.", z.object({ inferenceProviderId: denTypeIdSchema("inferenceProvider"), modelGroupId: denTypeIdSchema("gatewayModelGroup"), modelIds: modelIdsSchema, groupModelIds: modelIdsSchema, addedModelIds: modelIdsSchema }), 200, false, { "x-mcp": true, "x-mcp-search-aliases": ["add model to OpenAI provider", "enable models in provider", "add Luna and Sol to model group"] }), orgMemberRoute(), managementWrite, paramValidator(paramsSchema), jsonValidator(enableModelsSchema), async (c) => {
    try {
      const actor = c.get("organizationContext")
      const params = c.req.valid("param")
      const input = c.req.valid("json")
      const before = await getProvider(db, actor, params.inferenceProviderId)
      const catalog = await trustedProviderCatalog(before)
      if (!catalog) throw new GatewayWriteError(409, "provider_catalog_unavailable")
      const result = await providerTransaction(c, async (tx, provider) => {
        return enableGatewayGroupModels(tx, provider, catalog, normalizeDenTypeId("gatewayModelGroup", input.modelGroupId), input.modelIds)
      })
      return c.json(result)
    } catch (error) { return respond(c, error) }
  })

  app.get("/v1/inference-providers/member-connections", route("List the caller's member sign-in connections", "Requires a signed-in user session and current organization membership, without an administrator gate. Returns independently selectable member credential sets (Google, AWS IAM Identity Center or Microsoft Entra ID sign-in) with current effective access, credential readiness, the signed-in account name and an opaque completed-authorization revision. Includes retained nonrevoked caller-owned credentials after grant loss or provider disablement for disconnection. Never returns another member's credentials, Google subject, OAuth client details or tokens. Readiness is not a Vertex IAM probe.", gatewayMemberConnectionsResponseSchema), orgMemberRoute(), userSessionRoute(), async (c) => {
    try {
      const actor = c.get("organizationContext")
      const userId = c.get("user")?.id
      if (!userId) throw new GatewayWriteError(403, "forbidden")
      c.header("Cache-Control", "no-store")
      return c.json(await gatewayMemberConnections({ organizationId: actor.organization.id, memberId: actor.currentMember.id, userId }))
    } catch (error) { return respond(c, error) }
  })
  app.get("/v1/inference-providers", route("List organization inference gateway providers", "Defaults to scope=usable: returns active providers granted to the caller through active model groups and credential sets, with usable model aliases and any member authorization requests. A granted provider can remain discoverable with no usable models. scope=manageable requires the View Gateway providers permission and enabled Gateway management, and returns provider details including disabled providers; credential secrets are never returned, and people's names and emails only to callers who also hold Manage Gateway providers.", z.object({ inferenceProviders: z.array(z.union([detailsSchema, summarySchema])) }), 200, false, { "x-mcp": true, "x-mcp-search-aliases": ["list AI Gateway providers"] }), orgMemberRoute(), queryValidator(z.object({ scope: z.enum(["usable", "manageable"]).default("usable") })), async (c) => {
    try {
    const actor = c.get("organizationContext")
    const manage = c.req.valid("query").scope === "manageable"
    if (manage) {
      const permission = await requirePermission(c, VIEW)
      if (!permission.ok) return c.json(permission.response, orgAccessFailureStatus(permission.response), permissionFailureHeaders(permission.response))
      const unavailable = gatewayManagementUnavailable()
      if (unavailable) return c.json(unavailable, 403)
    }
    await liveMember(db, actor, false)
    const managerDetails = manage && await hasPermission(c, MANAGE)
    const providers = (await db.select().from(GatewayProviderTable).where(eq(GatewayProviderTable.organization_id, actor.organization.id)).orderBy(desc(GatewayProviderTable.updated_at)))
      .filter((provider) => manage || provider.status === "active")
    const reads = await readGatewaySummaries({ identities: managerDetails, manage, memberId: actor.currentMember.id, organizationId: actor.organization.id, providers })
    const summaries: GatewayProviderSummary[] = []
    for (const provider of providers) {
      if (!manage) {
        if (!effectiveGatewaySummaryGrants(provider, actor.currentMember.id, reads).length) continue
        if (isLiteLlmProviderId(provider.provider_id)) scheduleLiteLlmProvisioning(provider, actor.currentMember.id)
        if (isTrueFoundryProviderId(provider.provider_id)) scheduleTrueFoundryProvisioning(provider, actor.currentMember.id)
      }
      summaries.push(await gatewaySummary(provider, actor.currentMember.id, publicBase(c.req.raw), manage, { managerDetails }, reads))
    }
    return c.json({ inferenceProviders: summaries })
    } catch (error) { return respond(c, error) }
  })

  app.get("/v1/inference-providers/:inferenceProviderId", route("Get inference gateway provider", "Returns management details for an organization provider, including public settings, model groups, credential-set status, access grants and credential metadata without secrets. The names and emails of credential-set creators, credential holders and LiteLLM people needing attention are only returned to callers who also hold Manage Gateway providers; otherwise createdBy is omitted and those fields are null. Requires the View Gateway providers permission and enabled Gateway management.", detailsResponse, 200, false, { "x-mcp": true, "x-mcp-search-aliases": ["inspect AI Gateway provider"] }), orgMemberRoute(), managementRead, paramValidator(paramsSchema), async (c) => {
    try {
      const actor = c.get("organizationContext")
      const provider = await getProvider(db, actor, c.req.valid("param").inferenceProviderId)
      const managerDetails = await hasPermission(c, MANAGE)
      c.header("cache-control", "private, no-store")
      const inferenceProvider = await gatewaySummary(provider, actor.currentMember.id, publicBase(c.req.raw), true, { managerDetails })
      if (managerDetails && inferenceProvider.truefoundry) {
        const settings = readTrueFoundrySettings(provider.settings)
        if (settings) inferenceProvider.truefoundry.pricingCoverage = trueFoundryPricingCoverage(settings)
        inferenceProvider.truefoundry.activeOpenWorkLimits = await readTrueFoundryOpenWorkLimits(provider)
      }
      return c.json({ inferenceProvider })
    } catch (error) { return respond(c, error) }
  })

  app.get("/v1/inference-providers/:inferenceProviderId/connect", route("Get inference gateway provider connect payload", "Returns the caller's provider summary plus their Gateway apiKey and an apiKeys map for the provider's runtime environment names, never upstream provider secrets. Requires an active provider and an effective grant through active model groups and credential sets; member authorization may still be required before models are usable.", connectResponse, 200, true), orgMemberRoute(), paramValidator(paramsSchema), async (c) => {
    try {
      const actor = c.get("organizationContext")
      const provider = await getProvider(db, actor, c.req.valid("param").inferenceProviderId)
      if (provider.status !== "active") throw new GatewayWriteError(404, "inference_provider_not_found")
      const reads = await readGatewaySummaries({ identities: false, manage: false, memberId: actor.currentMember.id, organizationId: provider.organization_id, providers: [provider] })
      if (!effectiveGatewaySummaryGrants(provider, actor.currentMember.id, reads).length) throw new GatewayWriteError(403, "forbidden")
      const summary = await gatewaySummary(provider, actor.currentMember.id, publicBase(c.req.raw), false, {}, reads)
      const apiKey = await ensureMemberGatewayKey({ organizationId: actor.organization.id, memberId: actor.currentMember.id })
      const apiKeys = Object.fromEntries(readProviderEnvNames(summary.providerConfig).map((name) => [name, apiKey]))
      const response: GatewayProviderConnectResponse = { inferenceProvider: { ...summary, apiKey, apiKeys } }
      return c.json(response)
    } catch (error) { return respond(c, error) }
  })

  app.post("/v1/inference-providers/aws-external-id", route("Create an external ID for a cross-account AWS role", "Returns a new external ID for one Amazon Bedrock cross-account role. Put it in the role's trust policy, then send it with the role ARN when testing or saving the provider. Only this organization can save it; external IDs OpenWork did not create are rejected. Nothing is stored until the provider is saved. Requires the Manage Gateway providers permission.", awsExternalIdSchema, 201), orgMemberRoute(), awsExternalIdAccess, async (c) => {
    try {
      c.header("Cache-Control", "no-store")
      const organizationId = c.get("organizationContext").organization.id
      if (!await organizationFeatureEnabled(organizationId, "gatewayCloudFederation")) throw new GatewayWriteError(403, "federation_disabled", "Federated inference credentials are disabled.")
      return c.json({ externalId: issueAwsExternalId(organizationId) }, 201)
    } catch (error) { return respond(c, error) }
  })

  app.post("/v1/inference-providers/test-connection", route("Test an inference gateway provider before adding it", "Sends one short test prompt through AI Gateway to the trusted catalog provider with an unsaved organization credential (credential, apiKeys, or reuseCredentialFrom for Amazon Bedrock), the destination settings and one catalog model. Nothing is stored and no usage is recorded. ok=false carries a message for the admin that never contains the key. May consume a few tokens on the provider account. Requires the Manage Gateway providers permission and enabled Gateway management; a person must send it, never the agent or an API key. Limited to 20 tests per member and 60 per organization every ten minutes.", testConnectionResultSchema, 200, true, { responses: { 429: jsonResponse("Too many tests. Try again later.", z.object({ error: z.literal("rate_limited"), retryAfterSeconds: z.number() })) } }), orgMemberRoute(), testConnectionAccess, jsonValidator(testConnectionSchema), async (c) => {
    try {
      c.header("Cache-Control", "no-store")
      const actor = c.get("organizationContext")
      const input = c.req.valid("json")
      for (const [key, limit] of [[`gateway-provider-test:member:${actor.currentMember.id}`, 20], [`gateway-provider-test:org:${actor.organization.id}`, 60]] as const) {
        const retryAfterSeconds = await checkRateLimit(key, limit, TEST_CONNECTION_WINDOW_MS, Date.now())
        if (retryAfterSeconds !== null) {
          c.header("Retry-After", String(retryAfterSeconds))
          return c.json({ error: "rate_limited" as const, retryAfterSeconds }, 429)
        }
      }
      const catalog = await gatewayCatalog(input.providerId, [input.model])
      const settings = Object.fromEntries(Object.entries(input.settings ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1].length > 0))
      await requireBedrockGuardrailWrite(actor.organization.id, input.settings)
      validateGatewaySettings(catalog.config, settings)
      await liveMember(db, actor, false)
      const now = new Date()
      const draft: GatewayProvider = { id: createDenTypeId("inferenceProvider"), organization_id: actor.organization.id, created_by_org_membership_id: actor.currentMember.id, provider_id: catalog.catalog.id, name: catalog.catalog.name, model_ids: [input.model], pinned_model_ids: [], provider_config: catalog.config, settings, credential_mode: "org", oauth_client_id: null, oauth_client_secret: null, status: "active", created_at: now, updated_at: now }
      const reuseFrom = input.reuseCredentialFrom
      const credential = reuseFrom === undefined
        ? normalizeCredential({ credential: input.credential, apiKeys: input.apiKeys }, draft)
        : await db.transaction((tx) => reusableAwsCredential(tx, draft, reuseFrom))
      if (!credential) throw new GatewayWriteError(400, "credential_required", "Paste a key to test.")
      const refusal = credential.kind === "aws_assume_role" ? await awsRoleRefusal(db.$primary, actor.organization.id, credential.secret) : null
      if (refusal) throw new GatewayWriteError(refusal.status, refusal.code, refusal.message)
      const signingSecret = env.dbEncryptionKey
      if (!signingSecret) throw new GatewayWriteError(409, "provider_test_unavailable", "Provider tests need DEN_DB_ENCRYPTION_KEY, shared with AI Gateway.")
      const gatewayKey = await ensureMemberGatewayKey({ organizationId: actor.organization.id, memberId: actor.currentMember.id })
      return c.json(await requestGatewayProviderTest({ providerId: draft.provider_id, model: input.model, settings, credential }, { baseUrl: env.gatewayProxyBaseUrl ?? env.gatewayPublicBaseUrl, key: gatewayKey, signingSecret, organizationId: actor.organization.id, memberId: actor.currentMember.id }))
    } catch (error) { return respond(c, error) }
  })

  app.post("/v1/inference-providers", route("Create inference gateway provider", "Creates an organization Gateway provider from the trusted catalog and returns its management details. Empty modelIds follows all supported catalog models; a nonempty list restricts the provider universe. Creates an initial model group; legacy credential and audience fields can also create a default credential set and grants. Agents never send keys: request access (allMembers, memberIds or teamIds) without a credential and the response carries credentialPrompt; a person then adds the shared API key in OpenWork. Requires the Manage Gateway providers permission and enabled Gateway management; session callers must recently reauthenticate.", detailsResponse.extend({ credentialPrompt: credentialPromptSchema.optional(), nextStep: z.string().optional() }), 201, false, { "x-mcp": true, "x-mcp-search-aliases": ["add AI gateway provider", "connect our AI gateway", "add OpenAI or Anthropic API provider"] }), orgMemberRoute(), managementWrite, jsonValidator(createSchema), async (c) => {
    try {
      const actor = c.get("organizationContext")
      const input = c.req.valid("json")
      let defaultSetId: string | null = null
      const catalog = await gatewayCatalog(input.providerId, input.modelIds)
      validateGatewaySettings(catalog.config, input.settings ?? {})
      const now = new Date()
      const provider: GatewayProvider = { id: normalizeDenTypeId("inferenceProvider", providerAuditRequests.get(c.req.raw)?.providerId ?? createDenTypeId("inferenceProvider")), organization_id: actor.organization.id, created_by_org_membership_id: actor.currentMember.id, provider_id: catalog.catalog.id, name: input.name, model_ids: [...new Set(input.modelIds)], pinned_model_ids: [], provider_config: catalog.config, settings: normalizedBedrockGuardrailSettings(input.settings ?? {}), credential_mode: input.credentialMode ?? "org", oauth_client_id: null, oauth_client_secret: null, status: input.status ?? "active", created_at: now, updated_at: now }
      await db.transaction(async (tx) => {
        if (input.shareFromDevice) {
          await lockUsageOrganization(tx, actor.organization.id)
          const [existing] = await tx.select({ id: GatewayProviderTable.id }).from(GatewayProviderTable)
            .where(and(eq(GatewayProviderTable.organization_id, actor.organization.id), eq(GatewayProviderTable.provider_id, input.providerId), eq(GatewayProviderTable.status, "active")))
            .limit(1).for("update")
          if (existing) throw new GatewayWriteError(409, "already_shared", "Your organization already has this provider.")
        }
        const capture = providerAuditRequests.get(c.req.raw)?.capture ?? null
        if (capture) await recheckAuditEntitlement(tx, actor.organization.id)
        const member = await liveMember(tx, actor, true)
        await requireLiveManage(tx, actor)
        await requireBedrockGuardrailWrite(actor.organization.id, input.settings, tx)
        await providerAuditMutation(tx, capture, async () => {
          await tx.insert(GatewayProviderTable).values(provider)
          await writeGatewayModels(tx, provider, catalog.models)
          const credential = input.reuseCredentialFrom === undefined ? input.credential : await reusableAwsCredential(tx, provider, input.reuseCredentialFrom)
          defaultSetId = (await defaultMatrix(tx, provider, { ...input, credential }, member.id, { awaitKey: true })).setId
        })
      })
      if (input.settings?.guardrailIdentifier !== undefined || input.settings?.guardrailVersion !== undefined) markFeaturesUsed({ organizationId: actor.organization.id, memberId: actor.currentMember.id, keys: ["bedrockGuardrails"] })
      const prompt = await pendingKeyPrompt(provider, defaultSetId)
      return c.json({ inferenceProvider: await gatewaySummary(provider, actor.currentMember.id, publicBase(c.req.raw), true, { managerDetails: await hasPermission(c, MANAGE), primary: true }), ...prompt }, 201)
    } catch (error) { return respond(c, error) }
  })

  app.patch("/v1/inference-providers/:inferenceProviderId", route("Update inference gateway provider", "Partially updates the provider name, model universe or status and returns management details. A pin-only PATCH with pinnedModelIds replaces the ordered catalog-model pins without changing models, groups, credentials or grants; duplicates and unknown models are rejected. Pins do not grant access. Provider identity and upstream destination are immutable; changing them requires a new provider. Legacy credential or audience fields are rejected with matrix_write_required: edit credential sets and access grants instead. Requires the Manage Gateway providers permission and enabled Gateway management; session callers must recently reauthenticate.", detailsResponse, 200, false, { "x-mcp": true }), orgMemberRoute(), managementWrite, paramValidator(paramsSchema), jsonValidator(patchSchema), async (c) => {
    try {
      const actor = c.get("organizationContext")
      const input = c.req.valid("json")
      if (input.credentialMode !== undefined || input.credential !== undefined || input.apiKeys !== undefined || input.oauthClientId !== undefined || input.oauthClientSecret !== undefined || input.oauthTenantId !== undefined || input.awsSso !== undefined || input.memberIds !== undefined || input.teamIds !== undefined || input.allMembers !== undefined) {
        throw new GatewayWriteError(409, "matrix_write_required", "Edit credential-sets and access-grants explicitly. Flat PATCH cannot replace the access matrix.")
      }
      const pinnedModelIds = input.pinnedModelIds
      if (pinnedModelIds !== undefined) {
        const provider = await db.transaction(async (tx) => {
          const existing = await getProvider(tx, actor, c.req.valid("param").inferenceProviderId, true)
          await requireLiveManage(tx, actor)
          const models = (await tx.select().from(GatewayProviderModelTable).where(eq(GatewayProviderModelTable.gateway_provider_id, existing.id)))
            .filter((model) => (!existing.model_ids.length || existing.model_ids.includes(model.model_id))
              && !gatewayModelConfigurationError(existing.provider_config, [model.model_config]))
          if (pinnedModelIds.some((id) => !models.some((model) => model.model_id === id))) {
            throw new GatewayWriteError(404, "model_not_found", "Pins accept configured catalog model IDs from this provider only.")
          }
          const updated_at = new Date()
          await tx.update(GatewayProviderTable).set({ pinned_model_ids: pinnedModelIds, updated_at }).where(eq(GatewayProviderTable.id, existing.id))
          return { ...existing, pinned_model_ids: pinnedModelIds, updated_at }
        })
        return c.json({ inferenceProvider: await gatewaySummary(provider, actor.currentMember.id, publicBase(c.req.raw), true, { managerDetails: await hasPermission(c, MANAGE), primary: true }) })
      }
      const before = await getProvider(db, actor, c.req.valid("param").inferenceProviderId)
      const trusted = await trustedProviderCatalog(before)
      const provider = await providerTransaction(c, async (tx, existing) => {
        if (input.modelIds?.length && existing.provider_id === "openai") {
          const groups = await tx.select({ profile: GatewayModelGroupTable.profile }).from(GatewayModelGroupTable)
            .where(eq(GatewayModelGroupTable.gateway_provider_id, existing.id))
          if (groups.some(({ profile }) => profile && !input.modelIds?.includes(profile.model))) {
            throw new GatewayWriteError(409, "model_profile_in_use", "Remove profiles that depend on this model before excluding it from the provider.")
          }
        }
        return patchGatewayProvider(tx, existing, trusted, input)
      })
      if (input.settings?.guardrailIdentifier !== undefined || input.settings?.guardrailVersion !== undefined) markFeaturesUsed({ organizationId: actor.organization.id, memberId: actor.currentMember.id, keys: ["bedrockGuardrails"] })
      return c.json({ inferenceProvider: await gatewaySummary(provider, actor.currentMember.id, publicBase(c.req.raw), true, { managerDetails: await hasPermission(c, MANAGE), primary: true }) })
    } catch (error) { return respond(c, error) }
  })

  app.get("/v1/inference-providers/:inferenceProviderId/models", route("List configured gateway catalog models", "Returns supported catalog models within the saved modelIds policy, independently of model-group membership or caller-usable aliases. Callers who also hold Manage Gateway providers and have recently signed in (or use an API key) first refresh the stored models from the catalog; MCP callers and everyone else get the stored models without writing any refresh. If catalog refresh is unavailable or incompatible, retains the saved configuration and returns catalogWarning. Requires the View Gateway providers permission and enabled Gateway management.", z.object({ modelIds: universeSchema, catalogWarning: z.string().optional(), models: z.array(z.object({ id: z.string(), name: z.string(), config: z.record(z.string(), z.unknown()) })) }), 200, false, { "x-mcp": true }), orgMemberRoute(), managementRead, paramValidator(paramsSchema), async (c) => {
    try {
      const actor = c.get("organizationContext")
      const mayManage = c.get("session")?.id !== "mcp_internal" && (await requirePermission(c, MANAGE)).ok
      const { provider, catalogWarning } = await refreshGatewayCatalog(
        await getProvider(db, actor, c.req.valid("param").inferenceProviderId),
        undefined,
        mayManage ? { mayWrite: (tx) => holdsLiveManage(tx, actor) } : { write: false },
      )
      const models = (await db.select().from(GatewayProviderModelTable).where(eq(GatewayProviderModelTable.gateway_provider_id, provider.id)))
        .filter((model) => (!provider.model_ids.length || provider.model_ids.includes(model.model_id)) && !gatewayModelConfigurationError(provider.provider_config, [model.model_config]))
      return c.json({ modelIds: provider.model_ids, ...(catalogWarning ? { catalogWarning } : {}), models: models.map((model) => ({ id: model.model_id, name: model.name, config: nonSecretProviderConfig(isTrueFoundryProviderId(provider.provider_id) ? publicTrueFoundryModelConfig(model.model_config) : model.model_config) })) })
    } catch (error) { return respond(c, error) }
  })

  app.get("/v1/inference-providers/:inferenceProviderId/model-groups", route("List gateway model groups", "Returns the provider's model groups, including disabled groups, with catalog model IDs in the current provider universe. Requires the View Gateway providers permission and enabled Gateway management.", z.object({ modelGroups: z.array(groupSchema) }), 200, false, { "x-mcp": true }), orgMemberRoute(), managementRead, paramValidator(paramsSchema), async (c) => {
    try {
      const actor = c.get("organizationContext")
      const provider = await getProvider(db, actor, c.req.valid("param").inferenceProviderId)
      const details = await gatewaySummary(provider, actor.currentMember.id, publicBase(c.req.raw), true, { managerDetails: await hasPermission(c, MANAGE) })
      return c.json({ modelGroups: details.modelGroups })
    } catch (error) { return respond(c, error) }
  })
  app.post("/v1/inference-providers/:inferenceProviderId/model-groups", route("Create gateway model group", "Creates a model group from explicit modelIds or allModels: true, which links every configured supported catalog model on the provider. Creating a group alone grants no access. Requires the Manage Gateway providers permission and enabled Gateway management; session callers must recently reauthenticate.", z.object({ modelGroup: groupSchema }), 201, false, { "x-mcp": true }), orgMemberRoute(), managementWrite, paramValidator(paramsSchema), jsonValidator(groupCreateWrite), async (c) => {
    try {
      const actor = c.get("organizationContext")
      await refreshGatewayCatalog(await getProvider(db, actor, c.req.valid("param").inferenceProviderId), providerAuditRequests.get(c.req.raw)?.capture ?? null)
      const result = await providerTransaction(c, async (tx, provider) => {
        const id = await writeGatewayGroup(tx, provider, c.req.valid("json"))
        await touch(tx, provider)
        return { provider, id }
      })
      const details = await gatewaySummary(result.provider, actor.currentMember.id, publicBase(c.req.raw), true, { managerDetails: await hasPermission(c, MANAGE), primary: true })
      const modelGroup = details.modelGroups.find((group) => group.id === result.id)
      if (!modelGroup) throw new GatewayWriteError(404, "model_group_not_found")
      if (modelGroup.profile) markFeaturesUsed({ organizationId: actor.organization.id, memberId: actor.currentMember.id, keys: ["gatewayModelProfiles"] })
      return c.json({ modelGroup }, 201)
    } catch (error) { return respond(c, error) }
  })
  app.patch("/v1/inference-providers/:inferenceProviderId/model-groups/:groupId", route("Update gateway model group", "Partially updates a group's name, description, status or model membership. Explicit modelIds replaces membership; allModels: true links every configured supported catalog model on the provider. Omitting both preserves membership. Requires the Manage Gateway providers permission and enabled Gateway management; session callers must recently reauthenticate.", z.object({ modelGroup: groupSchema }), 200, false, { "x-mcp": true }), orgMemberRoute(), managementWrite, paramValidator(groupParams), jsonValidator(groupPatchWrite), async (c) => {
    try {
      const actor = c.get("organizationContext")
      const params = c.req.valid("param")
      await refreshGatewayCatalog(await getProvider(db, actor, params.inferenceProviderId), providerAuditRequests.get(c.req.raw)?.capture ?? null)
      const result = await providerTransaction(c, async (tx, provider) => {
        const id = await writeGatewayGroup(tx, provider, c.req.valid("json"), normalizeDenTypeId("gatewayModelGroup", params.groupId))
        await touch(tx, provider)
        return { provider, id }
      })
      const details = await gatewaySummary(result.provider, actor.currentMember.id, publicBase(c.req.raw), true, { managerDetails: await hasPermission(c, MANAGE), primary: true })
      const modelGroup = details.modelGroups.find((group) => group.id === result.id)
      if (!modelGroup) throw new GatewayWriteError(404, "model_group_not_found")
      return c.json({ modelGroup })
    } catch (error) { return respond(c, error) }
  })
  app.delete("/v1/inference-providers/:inferenceProviderId/model-groups/:groupId", route("Delete gateway model group", "Deletes the group and its model links, returning an empty 204. Referencing access grants must be removed first or the operation returns model_group_in_use. Requires the Manage Gateway providers permission and enabled Gateway management; session callers must recently reauthenticate.", undefined, 204, false, { "x-mcp": true }), orgMemberRoute(), managementWrite, paramValidator(groupParams), async (c) => {
    try {
      const params = c.req.valid("param")
      await providerTransaction(c, async (tx, provider) => {
        await removeGatewayModelGroup(tx, provider, normalizeDenTypeId("gatewayModelGroup", params.groupId))
        await touch(tx, provider)
      })
      return c.body(null, 204)
    } catch (error) { return respond(c, error) }
  })

  app.get("/v1/inference-providers/:inferenceProviderId/credential-sets", route("List gateway credential sets", "Returns credential-set configuration status, creator metadata and OAuth client metadata without stored secrets. The creator (createdBy) is only returned to callers who also hold Manage Gateway providers. Member credential readiness is evaluated for the caller. Requires the View Gateway providers permission and enabled Gateway management.", z.object({ credentialSets: z.array(setSchema) }), 200, false, { "x-mcp": true, "x-mcp-search-aliases": ["inspect gateway credential status"] }), orgMemberRoute(), managementRead, paramValidator(paramsSchema), async (c) => {
    try {
      const actor = c.get("organizationContext")
      const provider = await getProvider(db, actor, c.req.valid("param").inferenceProviderId)
      const details = await gatewaySummary(provider, actor.currentMember.id, publicBase(c.req.raw), true, { managerDetails: await hasPermission(c, MANAGE) })
      return c.json({ credentialSets: details.credentialSets })
    } catch (error) { return respond(c, error) }
  })
  app.post("/v1/inference-providers/:inferenceProviderId/credential-sets", route("Create gateway credential set", "Creates an organization credential set with a supported shared credential, or a member set where each member signs in with their own account: a Google OAuth client (Vertex), an Entra ID tenant and app registration (Microsoft Foundry) or IAM Identity Center settings (Amazon Bedrock). Returns configuration status without secrets; access grants are created separately. Requires the Manage Gateway providers permission and enabled Gateway management; session callers must recently reauthenticate.", z.object({ credentialSet: setSchema }), 201), orgMemberRoute(), managementWrite, paramValidator(paramsSchema), jsonValidator(setWrite.superRefine(singleCredential)), async (c) => {
    try {
      const actor = c.get("organizationContext")
      const before = await getProvider(db, actor, c.req.valid("param").inferenceProviderId)
      const trusted = await trustedProviderCatalog(before)
      const result = await providerTransaction(c, async (tx, provider) => {
        if (!trusted || trusted.id !== provider.provider_id) throw new GatewayWriteError(400, "provider_requires_configuration")
        const set = await writeGatewaySet(tx, { ...provider, provider_config: { ...provider.provider_config, env: trusted.env } }, c.req.valid("json"), { createdByOrgMembershipId: actor.currentMember.id })
        await touch(tx, provider)
        return { provider, ...set }
      })
      const details = await gatewaySummary(result.provider, actor.currentMember.id, publicBase(c.req.raw), true, { managerDetails: await hasPermission(c, MANAGE), primary: true })
      const credentialSet = details.credentialSets.find((set) => set.id === result.id)
      if (!credentialSet) throw new GatewayWriteError(404, "credential_set_not_found")
      return c.json({ credentialSet }, 201)
    } catch (error) { return respond(c, error) }
  })
  app.patch("/v1/inference-providers/:inferenceProviderId/credential-sets/:credentialSetId", route("Update gateway credential set", "Partially updates a credential set and returns status without secrets. Omitted credential fields preserve stored credentials. Changing mode or OAuth client configuration, or disabling the set, invalidates pending sign-ins and revokes affected credentials; renaming alone does not. Requires the Manage Gateway providers permission and enabled Gateway management; session callers must recently reauthenticate.", z.object({ credentialSet: setSchema })), orgMemberRoute(), managementWrite, paramValidator(setParams), jsonValidator(setWrite.partial().superRefine(singleCredential)), async (c) => {
    try {
      const actor = c.get("organizationContext")
      const params = c.req.valid("param")
      const before = await getProvider(db, actor, params.inferenceProviderId)
      const trusted = await trustedProviderCatalog(before)
      const result = await providerTransaction(c, async (tx, provider) => {
        if (!trusted || trusted.id !== provider.provider_id) throw new GatewayWriteError(400, "provider_requires_configuration")
        const set = await writeGatewaySet(tx, { ...provider, provider_config: { ...provider.provider_config, env: trusted.env } }, c.req.valid("json"), normalizeDenTypeId("gatewayCredentialSet", params.credentialSetId))
        await touch(tx, provider)
        return { provider, ...set }
      })
      await revokeUpstreamCredentials(result.revoked)
      const details = await gatewaySummary(result.provider, actor.currentMember.id, publicBase(c.req.raw), true, { managerDetails: await hasPermission(c, MANAGE), primary: true })
      const credentialSet = details.credentialSets.find((set) => set.id === result.id)
      if (!credentialSet) throw new GatewayWriteError(404, "credential_set_not_found")
      return c.json({ credentialSet })
    } catch (error) { return respond(c, error) }
  })
  app.delete("/v1/inference-providers/:inferenceProviderId/credential-sets/:credentialSetId", route("Delete gateway credential set", "Deletes a credential set, its credentials and pending sign-ins, revokes applicable Google tokens, and returns an empty 204. Referencing grants must be removed first or the operation returns credential_set_in_use. Requires the Manage Gateway providers permission and enabled Gateway management; session callers must recently reauthenticate.", undefined, 204), orgMemberRoute(), managementWrite, paramValidator(setParams), async (c) => {
    try {
      const params = c.req.valid("param")
      const credentials = await providerTransaction(c, async (tx, provider) => {
        const rows = await removeGatewayCredentialSet(tx, provider, normalizeDenTypeId("gatewayCredentialSet", params.credentialSetId))
        await touch(tx, provider)
        return rows
      })
      await revokeUpstreamCredentials(credentials)
      return c.body(null, 204)
    } catch (error) { return respond(c, error) }
  })

  app.get("/v1/inference-providers/:inferenceProviderId/access-grants", route("List gateway access grants", "Returns all provider grants linking a model group and credential set to an organization, team or member audience. Requires the View Gateway providers permission and enabled Gateway management.", z.object({ accessGrants: z.array(grantSchema) }), 200, false, { "x-mcp": true }), orgMemberRoute(), managementRead, paramValidator(paramsSchema), async (c) => {
    try {
      const provider = await getProvider(db, c.get("organizationContext"), c.req.valid("param").inferenceProviderId)
      const rows = await db.select({ grant: GatewayProviderAccessTable, profile: GatewayModelGroupTable.profile }).from(GatewayProviderAccessTable)
        .leftJoin(GatewayModelGroupTable, and(eq(GatewayModelGroupTable.id, GatewayProviderAccessTable.model_group_id), eq(GatewayModelGroupTable.gateway_provider_id, provider.id)))
        .where(eq(GatewayProviderAccessTable.gateway_provider_id, provider.id))
      return c.json({ accessGrants: rows.map(({ grant, profile }) => gatewayGrantSummary(grant, Boolean(profile))) })
    } catch (error) { return respond(c, error) }
  })
  app.post("/v1/inference-providers/:inferenceProviderId/access-grants", route("Create gateway access grant", "Links a model group and credential set from this provider to an organization, team or member audience and returns the grant. An identical existing grant returns access_grant_exists. Requires the Manage Gateway providers permission and enabled Gateway management; session callers must recently reauthenticate.", z.object({ accessGrant: grantSchema }), 201, false, { "x-mcp": true }), orgMemberRoute(), managementWrite, paramValidator(paramsSchema), jsonValidator(grantWrite), async (c) => {
    try {
      const input = c.req.valid("json")
      bindProviderGrantAuditTarget(providerAuditRequests.get(c.req.raw)?.capture ?? null, input)
      const id = await providerTransaction(c, async (tx, provider) => {
        const id = await writeGatewayGrant(tx, provider, input)
        await touch(tx, provider)
        return id
      })
      return c.json({ accessGrant: { id, ...input } }, 201)
    } catch (error) { return respond(c, error) }
  })
  app.patch("/v1/inference-providers/:inferenceProviderId/access-grants/:grantId", route("Update gateway access grant", "Partially updates one grant's model group, credential set or audience, preserving omitted fields. Both resources must belong to this provider and a team or member must belong to this organization. Requires the Manage Gateway providers permission and enabled Gateway management; session callers must recently reauthenticate.", z.object({ accessGrant: grantSchema }), 200, false, { "x-mcp": true }), orgMemberRoute(), managementWrite, paramValidator(grantParams), jsonValidator(grantWrite.partial()), async (c) => {
    try {
      const input = c.req.valid("json")
      const params = c.req.valid("param")
      const accessGrant = await providerTransaction(c, async (tx, provider) => {
        const id = normalizeDenTypeId("inferenceProviderAccess", params.grantId)
        const [existing] = await tx.select({ grant: GatewayProviderAccessTable, profile: GatewayModelGroupTable.profile }).from(GatewayProviderAccessTable)
          .leftJoin(GatewayModelGroupTable, and(eq(GatewayModelGroupTable.id, GatewayProviderAccessTable.model_group_id), eq(GatewayModelGroupTable.gateway_provider_id, provider.id)))
          .where(and(eq(GatewayProviderAccessTable.id, id), eq(GatewayProviderAccessTable.gateway_provider_id, provider.id)))
        if (!existing) throw new GatewayWriteError(404, "access_grant_not_found")
        const sameTarget = input.modelGroupId === undefined || input.modelGroupId === existing.grant.model_group_id
        const merged = { ...gatewayGrantSummary(existing.grant, sameTarget && Boolean(existing.profile)), ...input }
        await writeGatewayGrant(tx, provider, merged, id)
        await pruneLiteLlmAssignments(tx, provider)
        if (isLiteLlmProviderId(provider.provider_id)) await pruneLiteLlmIssuedKeys(tx, provider)
        await pruneTrueFoundryMembers(tx, provider)
        await touch(tx, provider)
        return merged
      })
      return c.json({ accessGrant })
    } catch (error) { return respond(c, error) }
  })
  const accessGrantPath = "/v1/inference-providers/:inferenceProviderId/access-grants/:grantId"
  for (const path of [accessGrantPath, "/v1/inference-providers/:inferenceProviderId/access/:grantId"]) {
    app.delete(path, route("Remove inference provider access grant", "Deletes exactly the selected grant and returns an empty 204; the legacy /access/{grantId} URL has the same behavior. Other grants and member credentials are retained, and OAuth callbacks recheck remaining access. Requires the Manage Gateway providers permission and enabled Gateway management; session callers must recently reauthenticate.", undefined, 204, false, { "x-mcp": path === accessGrantPath }), orgMemberRoute(), managementWrite, paramValidator(grantParams), async (c) => {
      try {
        const params = c.req.valid("param")
        await providerTransaction(c, async (tx, provider) => {
          await removeGatewayAccessGrant(tx, provider, normalizeDenTypeId("inferenceProviderAccess", params.grantId))
          await touch(tx, provider)
        })
        return c.body(null, 204)
      } catch (error) { return respond(c, error) }
    })
  }

  app.delete("/v1/inference-providers/:inferenceProviderId", route("Delete inference gateway provider", "Deletes the provider, models, groups, credential sets, grants, credentials and pending sign-ins, and revokes applicable Google tokens. Returns an empty 204; historical request logs and usage rollups are retained. With active usage limits scoped to the provider, usageLimits must say what happens to them: move (to the active provider in moveUsageLimitsTo, same organization) or archive. Without it the request changes nothing and returns 409 provider_has_usage_limits listing those limits. Requires the Manage Gateway providers permission and enabled Gateway management; session callers must recently reauthenticate.", undefined, 204, false, { responses: { 409: jsonResponse("The provider has usage limits that need a choice, or another selection or resource conflict.", z.union([providerHasUsageLimitsSchema, gatewayErrorSchema])) } }), orgMemberRoute(), managementWrite, paramValidator(paramsSchema), queryValidator(deleteProviderQuery), async (c) => {
    try {
      const actor = c.get("organizationContext")
      const query = c.req.valid("query")
      const choice: GatewayProviderRemovalLimitChoice | undefined = query.usageLimits === "archive" ? { action: "archive" }
        : query.usageLimits === "move" && query.moveUsageLimitsTo ? { action: "move", providerId: query.moveUsageLimitsTo } : undefined
      const credentials = await providerTransaction(c, (tx, provider) => removeGatewayProvider(tx, provider, { organizationId: actor.organization.id, memberId: actor.currentMember.id }, choice), { lockOrganization: true })
      await revokeUpstreamCredentials(credentials)
      return c.body(null, 204)
    } catch (error) {
      if (error instanceof GatewayProviderUsageLimitsError) return c.json({ error: GATEWAY_PROVIDER_HAS_USAGE_LIMITS, message: error.message, usageLimits: error.usageLimits }, 409)
      if (error instanceof GatewayUsageError && error.status !== 503) return c.json({ error: error.code, message: error.message }, error.status)
      return respond(c, error)
    }
  })

  app.get("/v1/inference-providers/:inferenceProviderId/oauth/start", route("Begin sign-in for a member inference credential", "Starts a member's own Google, Microsoft or AWS sign-in (or LiteLLM key connection) for a granted member credential set. Requires a user session. Returns { authUrl } for Accept: application/json, otherwise redirects to the Den web /gateway/connect bridge. The ten-minute entry handle binds the initiating user, organization, provider, set, client configuration and allowlisted redirectTo. It is not authentication and cannot be used at the Google callback. The bridge must establish a matching signed-in browser session before browser-start creates Google state and PKCE.", z.object({ authUrl: z.string() }), 200, false, { security: [{ bearerAuth: [] }], responses: { 302: emptyResponse("Redirect to the Den browser connection page.") } }), orgMemberRoute(), userSessionRoute(), paramValidator(paramsSchema), queryValidator(oauthQuery), async (c) => {
    try {
      const actor = c.get("organizationContext")
      const provider = await getProvider(db, actor, c.req.valid("param").inferenceProviderId)
      if (provider.status !== "active") throw new GatewayWriteError(404, "inference_provider_not_found")
      const query = c.req.valid("query")
      const set = await selectOAuthSet(provider, actor.currentMember.id, query.credentialSetId)
      const signInMethod = providerMemberSignInMethod(provider)
      const signInScope = providerMemberSignInScope(provider)
      if (signInMethod === "oidc") await requireSsoModelSignIn(provider.organization_id)
      if (signInMethod || (!isLiteLlmProviderId(provider.provider_id) && !isTrueFoundryProviderId(provider.provider_id))) {
        const configurationError = signInMethod ? memberSignInConfigurationError(signInMethod, set, signInScope) : "This provider does not support member sign-in."
        if (configurationError) throw new GatewayWriteError(400, "oauth_client_required", `An administrator must finish this credential set's sign-in setup. ${configurationError}`)
      }
      const redirectTo = oauthRedirect(query.redirectTo)
      const verifier = randomBytes(32).toString("base64url")
      const state = `entry.${randomBytes(32).toString("base64url")}`
      const member = await liveMember(db, actor, false)
      const userId = c.get("user")?.id
      if (!userId || member.userId !== userId) throw new GatewayWriteError(403, "forbidden")
      const clientBinding = memberAttemptBinding(provider, set, verifier)
      if (!clientBinding) throw new GatewayWriteError(400, "oauth_client_required")
      const attempt = { verifier, userId, clientBinding }
      await db.transaction(async (tx) => {
        if (!await lockMemberOAuthAuthorization(tx, provider, set, actor.currentMember.id, userId)) throw new GatewayWriteError(403, "forbidden")
        await tx.insert(GatewayProviderOauthStateTable).values({ id: createDenTypeId("inferenceProviderOauthState"), gateway_provider_id: provider.id, credential_set_id: set.id, org_membership_id: actor.currentMember.id, state, code_verifier: JSON.stringify(attempt), redirect_to: redirectTo, expires_at: new Date(Date.now() + 600_000) })
      })
      c.header("Cache-Control", "no-store")
      c.header("Referrer-Policy", "no-referrer")
      const entryUrl = new URL("/gateway/connect", env.webUrl)
      entryUrl.searchParams.set("attempt", state)
      const authUrl = entryUrl.toString()
      appLogger.info("gateway_sign_in_started", { request_id: c.get("requestId"), provider_id: provider.id, set_id: set.id, member_id: actor.currentMember.id, method: signInMethod ?? provider.provider_id })
      if (c.req.header("accept")?.includes("application/json")) return c.json({ authUrl })
      return c.redirect(authUrl, 302)
    } catch (error) { logSignInRouteError("start", c.get("requestId"), error); return respond(c, error) }
  })

  app.get("/v1/inference-providers/oauth/browser-status", route("Check browser readiness for member sign-in", "Read-only check of a ten-minute entry handle and the live signed OpenWork browser cookie, never a bearer substitute. Returns sign_in_required without a live cookie, account_mismatch for another signed-in user without revealing identities, or ready only after validating the original member, provider, credential set, OAuth client configuration and current grants. Does not consume or rotate the entry, create Google state, exchange tokens or revoke credentials. Browser-start and callback independently repeat authorization checks.", z.object({ status: z.enum(["sign_in_required", "account_mismatch", "ready"]), method: z.enum([...GATEWAY_MEMBER_SIGN_IN_METHODS, "litellm_key", "litellm_issued", "truefoundry_issued"]).optional().describe("Present when ready. google and microsoft: continue with browser-start. aws_sso: start AWS device sign-in with browser-aws-start, then poll browser-aws-poll. litellm_key: submit the member's LiteLLM key to browser-litellm-key. litellm_issued: OpenWork creates the key; issue reports why it has not yet, and browser-litellm-check retries. truefoundry_issued: OpenWork creates the person's TrueFoundry key; truefoundry reports why it has not yet, and browser-truefoundry-check retries."), providerName: z.string().optional(), issue: liteLlmIssueStatusSchema.optional(), truefoundry: trueFoundryMemberStatusSchema.optional() }), 200, true, { security: [], responses: { 403: jsonResponse("Provider access or OAuth configuration changed.", gatewayErrorSchema) } }), publicRoute, async (c, next) => {
    c.header("Cache-Control", "no-store")
    c.header("Referrer-Policy", "no-referrer")
    await next()
  }, queryValidator(z.object({ attempt: z.string().regex(/^entry\.[A-Za-z0-9_-]{43}$/) }).strict()), async (c) => {
    try {
      const [entry] = await db.$primary.select().from(GatewayProviderOauthStateTable).where(eq(GatewayProviderOauthStateTable.state, c.req.valid("query").attempt)).limit(1)
      const attempt = entry ? readGoogleOAuthAttempt(entry.code_verifier) : null
      if (!entry || !attempt || entry.used_at || entry.expires_at.getTime() <= Date.now()) throw new GatewayWriteError(400, "oauth_entry_expired", "This connection attempt expired or was already used. Start Connect again.")
      const cookieToken = await readSignedSessionCookieToken(c)
      const [session] = cookieToken ? await db.select().from(AuthSessionTable).where(and(sessionTokenMatches(cookieToken), gt(AuthSessionTable.expiresAt, new Date()))).limit(1) : []
      const statusLog = appLogger.child({ request_id: c.get("requestId"), provider_id: entry.gateway_provider_id, set_id: entry.credential_set_id, member_id: entry.org_membership_id })
      if (!session) { statusLog.info("gateway_sign_in_browser_status", { status: "sign_in_required" }); return c.json({ status: "sign_in_required" }) }
      if (attempt.userId !== session.userId) { statusLog.warn("gateway_sign_in_browser_status", { status: "account_mismatch" }); return c.json({ status: "account_mismatch" }) }
      const [provider] = await db.select().from(GatewayProviderTable).where(eq(GatewayProviderTable.id, entry.gateway_provider_id))
      const [set] = await db.select().from(GatewayCredentialSetTable).where(eq(GatewayCredentialSetTable.id, entry.credential_set_id))
      if (!provider || !set || attempt.clientBinding !== memberAttemptBinding(provider, set, attempt.verifier)) throw new GatewayWriteError(403, "oauth_configuration_changed", "Provider configuration changed. Start Connect again.")
      oauthRedirect(entry.redirect_to ?? undefined)
      const signInMethod = providerMemberSignInMethod(provider)
      if (signInMethod === "oidc") await requireSsoModelSignIn(provider.organization_id)
      const liteLlmMode = isLiteLlmProviderId(provider.provider_id) && signInMethod === null ? readLiteLlmSettings(provider.settings)?.keySource ?? "personal" : null
      const method = isTrueFoundryProviderId(provider.provider_id) ? "truefoundry_issued" as const : liteLlmMode === "issued" ? "litellm_issued" as const : liteLlmMode ? "litellm_key" as const : signInMethod ?? "google"
      const auditBlocked = await attributeMemberOAuthEntry(c, { organizationId: provider.organization_id, userId: session.userId, memberId: entry.org_membership_id })
      if (auditBlocked) return auditBlocked
      const status = await db.transaction(async (tx) => {
        if (!await lockMemberOAuthAuthorization(tx, provider, set, entry.org_membership_id, attempt.userId)) throw new GatewayWriteError(403, "forbidden")
        const [liveSession] = await tx.select().from(AuthSessionTable).where(and(eq(AuthSessionTable.id, session.id), eq(AuthSessionTable.token, session.token), eq(AuthSessionTable.userId, session.userId), gt(AuthSessionTable.expiresAt, new Date()))).for("update")
        if (!liveSession) return "sign_in_required"
        const [current] = await tx.select().from(GatewayProviderOauthStateTable).where(eq(GatewayProviderOauthStateTable.id, entry.id)).for("update")
        if (!current || current.state !== entry.state || current.used_at || current.expires_at.getTime() <= Date.now() || current.code_verifier !== entry.code_verifier || current.gateway_provider_id !== provider.id || current.credential_set_id !== set.id || current.org_membership_id !== entry.org_membership_id || current.redirect_to !== entry.redirect_to) throw new GatewayWriteError(400, "oauth_entry_expired", "This connection attempt expired or was already used. Start Connect again.")
        return "ready"
      })
      const issue = status === "ready" && method === "litellm_issued" ? await liteLlmMemberIssueStatus(provider.id, entry.org_membership_id) : null
      const truefoundry = status === "ready" && method === "truefoundry_issued" ? await trueFoundryMemberStatus(provider.id, entry.org_membership_id) : null
      if (status !== "ready") statusLog.info("gateway_sign_in_browser_status", { status })
      return c.json(status === "ready" ? { status, method, providerName: provider.name, ...(issue ? { issue } : {}), ...(truefoundry ? { truefoundry } : {}) } : { status })
    } catch (error) { logSignInRouteError("browser_status", c.get("requestId"), error); return respond(c, error) }
  })

  app.get("/v1/inference-providers/oauth/browser-start", route("Continue member Google or Microsoft sign-in in a signed-in browser", "Consumes a ten-minute entry handle only with a live signed Den cookie for the initiating user. Rechecks the original member, provider, credential set and sign-in configuration, independent of the browser's active organization. Returns { authUrl } for JSON clients or redirects to Google or Microsoft. Bearer authentication alone is not accepted. AWS sign-in uses browser-aws-start instead.", z.object({ authUrl: z.string() }), 200, true, { security: [], responses: { 302: emptyResponse("Continue to Google or Microsoft.") } }), publicRoute, queryValidator(z.object({ attempt: z.string().regex(/^entry\.[A-Za-z0-9_-]{43}$/) }).strict()), async (c) => {
    c.header("Cache-Control", "no-store")
    c.header("Referrer-Policy", "no-referrer")
    try {
      const cookieToken = await readSignedSessionCookieToken(c)
      const [session] = cookieToken ? await db.select().from(AuthSessionTable).where(and(sessionTokenMatches(cookieToken), gt(AuthSessionTable.expiresAt, new Date()))).limit(1) : []
      if (!session) return c.json({ error: "browser_signin_required", message: "Sign in to OpenWork in this browser, then continue here." }, 401)
      const [entry] = await db.$primary.select().from(GatewayProviderOauthStateTable).where(eq(GatewayProviderOauthStateTable.state, c.req.valid("query").attempt)).limit(1)
      const attempt = entry ? readGoogleOAuthAttempt(entry.code_verifier) : null
      if (!entry || !attempt || entry.used_at || entry.expires_at.getTime() <= Date.now()) throw new GatewayWriteError(400, "oauth_entry_expired", "This connection attempt expired or was already used. Start Connect again.")
      if (attempt.userId !== session.userId) throw new GatewayWriteError(403, "browser_account_mismatch", "Use the same OpenWork account that started Connect. Sign out in this browser and sign in with that account.")
      const [provider] = await db.select().from(GatewayProviderTable).where(eq(GatewayProviderTable.id, entry.gateway_provider_id))
      const [set] = await db.select().from(GatewayCredentialSetTable).where(eq(GatewayCredentialSetTable.id, entry.credential_set_id))
      const method = provider ? providerMemberSignInMethod(provider) : null
      const signInScope = provider ? providerMemberSignInScope(provider) : null
      if (provider && isLiteLlmProviderId(provider.provider_id) && method === null) throw new GatewayWriteError(400, "litellm_key_required", "This provider uses your own LiteLLM key, not Google sign-in.")
      if (provider && isTrueFoundryProviderId(provider.provider_id)) throw new GatewayWriteError(400, "truefoundry_keys_managed", "OpenWork creates your TrueFoundry key for this provider; there is nothing to sign in to.")
      if (method === "aws_sso") throw new GatewayWriteError(400, "aws_device_sign_in_required", "This provider uses AWS sign-in. Start it from the connect page.")
      if (!provider || !set || !method || attempt.clientBinding !== memberSignInBinding(method, set, attempt.verifier, signInScope)) throw new GatewayWriteError(403, "oauth_configuration_changed", "Provider configuration changed. Start Connect again.")
      oauthRedirect(entry.redirect_to ?? undefined)
      if (method === "oidc") await requireSsoModelSignIn(provider.organization_id)
      const auditBlocked = await attributeMemberOAuthEntry(c, { organizationId: provider.organization_id, userId: session.userId, memberId: entry.org_membership_id })
      if (auditBlocked) return auditBlocked
      const discovery = method === "oidc" ? await discoverOidcIssuer(signInScope?.issuer ?? "").catch(async (error: unknown) => {
        if (!(error instanceof OAuthTokenExchangeError)) throw error
        if (isLiteLlmProviderId(provider.provider_id)) await recordLiteLlmSignInCheck(provider.id, { memberId: entry.org_membership_id, outcome: "failed", step: "identity_provider", code: error.code, httpStatus: null })
        throw new GatewayWriteError(409, error.code, error.message)
      }) : null
      const { verifier, challenge } = createPkcePair()
      const state = `${method}.${randomBytes(32).toString("base64url")}`
      const clientBinding = memberSignInBinding(method, set, verifier, signInScope)
      if (!clientBinding) throw new GatewayWriteError(403, "oauth_configuration_changed", "Provider configuration changed. Start Connect again.")
      const nextAttempt = { verifier, userId: attempt.userId, clientBinding }
      await db.transaction(async (tx) => {
        if (!await lockMemberOAuthAuthorization(tx, provider, set, entry.org_membership_id, attempt.userId)) throw new GatewayWriteError(403, "forbidden")
        const [liveSession] = await tx.select().from(AuthSessionTable).where(and(eq(AuthSessionTable.id, session.id), eq(AuthSessionTable.token, session.token), eq(AuthSessionTable.userId, session.userId), gt(AuthSessionTable.expiresAt, new Date()))).for("update")
        if (!liveSession) throw new GatewayWriteError(403, "browser_signin_required")
        const [current] = await tx.select().from(GatewayProviderOauthStateTable).where(eq(GatewayProviderOauthStateTable.id, entry.id)).for("update")
        if (!current || current.state !== entry.state || current.used_at || current.expires_at.getTime() <= Date.now() || current.code_verifier !== entry.code_verifier || current.gateway_provider_id !== provider.id || current.credential_set_id !== set.id || current.org_membership_id !== entry.org_membership_id || current.redirect_to !== entry.redirect_to) throw new GatewayWriteError(400, "oauth_entry_expired")
        await tx.update(GatewayProviderOauthStateTable).set({ state, code_verifier: JSON.stringify(nextAttempt), expires_at: new Date(Date.now() + 600_000) }).where(eq(GatewayProviderOauthStateTable.id, entry.id))
      })
      const redirectUri = `${publicBase(c.req.raw)}/v1/inference-providers/oauth/callback`
      const authUrl = discovery
        ? buildOidcAuthorizeUrl({ discovery, clientId: set.oauth_client_id ?? "", redirectUri, state, codeChallenge: challenge, nonce: oidcOAuthNonce(verifier, state), apiScope: signInScope?.scope ?? "" })
        : method === "microsoft"
        ? buildMicrosoftAuthorizeUrl({ tenantId: set.oauth_tenant_id ?? "", clientId: set.oauth_client_id ?? "", redirectUri, state, codeChallenge: challenge, nonce: microsoftOAuthNonce(verifier, state), apiScope: signInScope?.scope ?? null })
        : buildGoogleAuthorizeUrl({ clientId: set.oauth_client_id ?? "", redirectUri, state, codeChallenge: challenge, nonce: googleOAuthNonce(verifier, state), scope: vertexOAuthScope(await providerVertexAiScope(provider)) })
      appLogger.info("gateway_sign_in_redirected", { request_id: c.get("requestId"), provider_id: provider.id, set_id: set.id, member_id: entry.org_membership_id, method, authorize_host: new URL(authUrl).host })
      if (c.req.header("accept")?.includes("application/json")) return c.json({ authUrl })
      return c.redirect(authUrl, 302)
    } catch (error) { logSignInRouteError("browser_start", c.get("requestId"), error); return respond(c, error) }
  })

  app.get("/v1/inference-providers/oauth/callback", describeRoute({
    "x-mcp": false,
    tags: ["Authentication"], summary: "Google or Microsoft OAuth callback for a member inference credential",
    description: "Browser callback with no bearer-token or API-key authentication. The handler requires a signed Den session cookie backed by an unexpired live session for the same user who started Connect; OAuth state alone is not browser authentication. Validates single-use, unexpired state, rechecks current membership and active provider/group/set access before and after the PKCE exchange, verifies the ID token, and stores only that member's credential. Returns HTML on success or failure when no validated client redirect applies; otherwise redirects to the validated destination, with an error parameter on failure. Invalid query parameters return a JSON validation error.",
    security: [],
    responses: {
      200: htmlResponse("Connected."),
      302: emptyResponse("Validated client redirect on success or with an error parameter on failure."),
      400: { description: "Sign-in failed (HTML) or invalid callback query (JSON).", content: { ...htmlResponse("Sign-in failed.").content, ...jsonResponse("Invalid callback query.", invalidRequestSchema).content } },
    },
  }), publicRoute, queryValidator(z.object({ code: z.string().trim().min(1).max(4096).optional(), state: z.string().trim().min(1).max(255).optional(), error: z.string().trim().max(255).optional(), error_description: z.string().max(2048).optional() })), async (c) => {
    c.header("Cache-Control", "no-store")
    c.header("Referrer-Policy", "no-referrer")
    const query = c.req.valid("query")
    const requestId = c.get("requestId")
    const statePrefix = query.state?.split(".", 1)[0]
    const stateMethod: "google" | "microsoft" | "oidc" = statePrefix === "microsoft" ? "microsoft" : statePrefix === "oidc" ? "oidc" : "google"
    const brand = memberSignInBrand(stateMethod)
    let log = appLogger.child({ request_id: requestId, method: stateMethod })
    const fail = (reason: OAuthCallbackFailReason, message: string, redirectTo: string | null = null, code?: string, detail: Record<string, unknown> = {}) => {
      const adminMustFix = stateMethod === "oidc" && code !== undefined && gatewayLiteLlmSignInFailure({ outcome: "failed", code })?.fix === true
      log.warn("gateway_sign_in_failed", { reason, error_code: code ?? null, admin_must_fix: adminMustFix, ...detail })
      if (redirectTo) { const url = new URL(redirectTo); url.searchParams.set("error", message); if (code) url.searchParams.set("errorCode", code); return c.redirect(url.toString(), 302) }
      return c.html(connectCallbackPage({ ok: false, name: brand, message, referenceId: requestId, adminMustFix }), 400)
    }
    const cookieToken = await readSignedSessionCookieToken(c)
    const [browserSession] = cookieToken ? await db.select({ id: AuthSessionTable.id, token: AuthSessionTable.token, userId: AuthSessionTable.userId }).from(AuthSessionTable)
      .where(and(sessionTokenMatches(cookieToken), gt(AuthSessionTable.expiresAt, new Date()))).limit(1) : []
    const signInMessage = "Sign in to Den in this browser with the same OpenWork account that started Connect, then start Connect again."
    const expiredMessage = "This sign-in link has expired or was already used. Start Connect again."
    if (!browserSession) return fail("browser_session_missing", signInMessage)
    if (!query.state) return fail("state_missing", "Missing state.")
    if (!/^(?:google|microsoft|oidc)\.[A-Za-z0-9_-]{43}$/.test(query.state)) return fail("state_malformed", expiredMessage)
    const [state] = await db.select().from(GatewayProviderOauthStateTable).where(eq(GatewayProviderOauthStateTable.state, query.state)).limit(1)
    if (!state) return fail("state_not_found", expiredMessage)
    log = log.child({ provider_id: state.gateway_provider_id, set_id: state.credential_set_id, member_id: state.org_membership_id })
    const [initiator] = await db.select({ userId: MemberTable.userId }).from(MemberTable).where(eq(MemberTable.id, state.org_membership_id)).limit(1)
    const attempt = readGoogleOAuthAttempt(state.code_verifier)
    if (!attempt || !initiator?.userId || initiator.userId !== attempt.userId || attempt.userId !== browserSession.userId) return fail("account_mismatch", signInMessage)
    if (state.used_at || state.expires_at.getTime() <= Date.now()) return fail("state_expired", expiredMessage, null, undefined, { used: state.used_at !== null })
    const [provider] = await db.select().from(GatewayProviderTable).where(eq(GatewayProviderTable.id, state.gateway_provider_id))
    const [set] = await db.select().from(GatewayCredentialSetTable).where(eq(GatewayCredentialSetTable.id, state.credential_set_id))
    const signInScope = provider ? providerMemberSignInScope(provider) : null
    if (!provider || !set || providerMemberSignInMethod(provider) !== stateMethod || attempt.clientBinding !== memberSignInBinding(stateMethod, set, attempt.verifier, signInScope)) return fail("configuration_changed", "This credential set is no longer available.")
    const clientId = set.oauth_client_id ?? ""
    const clientSecret = set.oauth_client_secret ?? ""
    let redirectTo: string | null = null
    try { redirectTo = oauthRedirect(state.redirect_to ?? undefined) } catch { return fail("redirect_not_allowed", "The sign-in redirect is no longer allowed.") }
    const auditBlocked = await attributeMemberOAuthEntry(c, { organizationId: provider.organization_id, userId: attempt.userId, memberId: state.org_membership_id })
    if (auditBlocked) return auditBlocked
    if (stateMethod === "oidc" && !await organizationFeatureEnabled(provider.organization_id, "ssoModelSignIn")) return fail("feature_disabled", "Company SSO sign-in for models is not enabled for your organization.", redirectTo)
    const liteLlmSignIn = isLiteLlmProviderId(provider.provider_id)
    const recordCheck = (check: { outcome: GatewayLiteLlmSignInOutcome; step: GatewayLiteLlmSignInStep | null; code: string | null; httpStatus: number | null }) =>
      liteLlmSignIn ? recordLiteLlmSignInCheck(provider.id, { memberId: state.org_membership_id, ...check }) : Promise.resolve()
    const claimed = await db.transaction(async (tx) => {
      if (!await lockMemberOAuthAuthorization(tx, provider, set, state.org_membership_id, attempt.userId)) return false
      const [liveSession] = await tx.select().from(AuthSessionTable).where(and(eq(AuthSessionTable.id, browserSession.id), eq(AuthSessionTable.token, browserSession.token), eq(AuthSessionTable.userId, browserSession.userId), gt(AuthSessionTable.expiresAt, new Date()))).for("update")
      if (!liveSession) return false
      const [current] = await tx.select().from(GatewayProviderOauthStateTable).where(eq(GatewayProviderOauthStateTable.id, state.id)).for("update")
      if (!current || current.used_at || current.expires_at.getTime() <= Date.now() || current.credential_set_id !== set.id || current.state !== state.state || current.code_verifier !== state.code_verifier || current.org_membership_id !== state.org_membership_id || current.gateway_provider_id !== provider.id || current.redirect_to !== state.redirect_to) return false
      return affectedRows(await tx.update(GatewayProviderOauthStateTable).set({ used_at: new Date() }).where(and(eq(GatewayProviderOauthStateTable.id, state.id), isNull(GatewayProviderOauthStateTable.used_at)))) === 1
    })
    if (!claimed) return fail("claim_failed", "Provider access changed or the sign-in link was already used. Start Connect again.")
    if (query.error) {
      const idpCode = identityProviderErrorCode(query.error)
      await recordCheck({ outcome: "failed", step: "identity_provider", code: idpCode, httpStatus: null })
      return fail("idp_error", identityProviderErrorMessage(stateMethod, brand, idpCode), redirectTo, idpCode, { idp_error: query.error, idp_error_description: query.error_description?.slice(0, 300) })
    }
    if (!query.code) {
      await recordCheck({ outcome: "failed", step: "identity_provider", code: "idp_no_code", httpStatus: null })
      return fail("no_code", `${brand} did not return an authorization code.`, redirectTo, "idp_no_code")
    }
    const cleanupWarning = stateMethod === "google" ? " Cleanup revocation may affect existing Google connections using the same OAuth client, including your previous connection. You may need to reconnect those connections." : ""
    let issuedToken: string | null = null
    const redirectUri = `${publicBase(c.req.raw)}/v1/inference-providers/oauth/callback`
    let tokenSignInAccessToken: string | null = null
    let step: GatewayLiteLlmSignInStep = "token_exchange"
    try {
      const exchangeStartedAt = Date.now()
      let values: { kind: "oauth_google" | "oauth_azure" | "oauth_oidc"; secret: string; expires_at: Date; scopes: string | null }
      if (stateMethod === "microsoft") {
        const tenantId = set.oauth_tenant_id ?? ""
        const tokens = await exchangeMicrosoftAuthorizationCode({ tenantId, clientId, clientSecret, code: query.code, codeVerifier: attempt.verifier, redirectUri, apiScope: signInScope?.scope ?? null })
        step = "identity"
        const identity = await verifyMicrosoftIdentity({ idToken: tokens.idToken, tenantId, clientId, nonce: microsoftOAuthNonce(attempt.verifier, state.state) })
        tokenSignInAccessToken = signInScope !== null ? tokens.accessToken : null
        values = { kind: "oauth_azure", expires_at: new Date(exchangeStartedAt + tokens.expiresIn * 1000), scopes: tokens.scope,
          secret: JSON.stringify({ accessToken: tokens.accessToken, refreshToken: tokens.refreshToken, tokenType: "Bearer", microsoftIdentity: { ...identity, authorizationRevision: randomBytes(32).toString("base64url"), ...(signInScope === null ? {} : { scope: signInScope.scope }) } }) }
      } else if (stateMethod === "oidc") {
        const apiScope = signInScope?.scope ?? ""
        step = "identity_provider"
        const discovery = await discoverOidcIssuer(signInScope?.issuer ?? "")
        step = "token_exchange"
        const tokens = await exchangeOidcAuthorizationCode({ discovery, clientId, clientSecret, code: query.code, codeVerifier: attempt.verifier, redirectUri, apiScope })
        step = "identity"
        const identity = await verifyOidcIdentity({ idToken: tokens.idToken, discovery, clientId, nonce: oidcOAuthNonce(attempt.verifier, state.state) })
        tokenSignInAccessToken = tokens.accessToken
        values = { kind: "oauth_oidc", expires_at: new Date(exchangeStartedAt + tokens.expiresIn * 1000), scopes: tokens.scope,
          secret: JSON.stringify({ accessToken: tokens.accessToken, refreshToken: tokens.refreshToken, tokenType: "Bearer", oidcIdentity: { ...identity, scope: apiScope, authorizationRevision: randomBytes(32).toString("base64url") } }) }
      } else {
        const tokens = await exchangeGoogleAuthorizationCode({ clientId, clientSecret, code: query.code, codeVerifier: attempt.verifier, redirectUri, scope: vertexOAuthScope(await providerVertexAiScope(provider)) })
        issuedToken = tokens.refresh_token
        step = "identity"
        const googleIdentity = await verifyGoogleIdentity({ idToken: tokens.id_token, clientId, nonce: googleOAuthNonce(attempt.verifier, state.state) })
        values = { kind: "oauth_google", expires_at: new Date(exchangeStartedAt + tokens.expires_in * 1000), scopes: tokens.scope,
          secret: JSON.stringify({ accessToken: tokens.access_token, refreshToken: tokens.refresh_token, tokenType: tokens.token_type, googleIdentity: { ...googleIdentity, authorizationRevision: randomBytes(32).toString("base64url") } }) }
      }
      const stored = await storeMemberCredential({ provider, set, state, browserSession, userId: attempt.userId, values })
      if (!stored) {
        if (issuedToken) await revokeGoogleToken({ token: issuedToken })
        issuedToken = null
        await recordCheck({ outcome: "failed", step: null, code: "access_changed", httpStatus: null })
        return fail("access_changed", `Provider access changed during sign-in. Start Connect again.${cleanupWarning}`, redirectTo, "access_changed")
      }
      issuedToken = null
    } catch (error) {
      if (issuedToken) await revokeGoogleToken({ token: issuedToken })
      const known = error instanceof OAuthTokenExchangeError ? error : null
      const code = known?.code ?? "oauth_callback_failed"
      const httpStatus = known?.details.httpStatus ?? null
      if (!known) log.error("gateway_sign_in_unexpected_error", { step, error })
      await recordCheck({ outcome: "failed", step, code, httpStatus })
      const message = known ? known.message : `OpenWork could not finish ${brand} sign-in. Try Connect again.`
      return fail("sign_in_error", issuedToken ? `${message}${cleanupWarning}` : message, redirectTo, code, { step, http_status: httpStatus, provider_error: known?.details.providerOAuthError })
    }
    let callbackDetail: string | undefined
    let callbackWarning: string | undefined
    let outcome: GatewayLiteLlmSignInOutcome | null = null
    if (tokenSignInAccessToken !== null && liteLlmSignIn) {
      const upstreamBaseUrl = typeof provider.settings.upstreamBaseUrl === "string" ? provider.settings.upstreamBaseUrl : ""
      const configuredModels = readLiteLlmSettings(provider.settings)?.catalog.map((model) => model.id) ?? []
      const check = await verifyLiteLlmEntraToken({ baseUrl: upstreamBaseUrl, accessToken: tokenSignInAccessToken, configuredModels, account: stateMethod === "oidc" ? "company" : "microsoft" })
      const saved = check.outcome === "verified" ? { outcome: "verified" as const, step: null, code: null, httpStatus: null }
        : check.outcome === "rejected" ? { outcome: "litellm_rejected" as const, step: "litellm" as const, code: check.reason, httpStatus: check.status }
        : check.outcome === "missing_models" ? { outcome: "missing_models" as const, step: "litellm" as const, code: "missing_models", httpStatus: null }
        : { outcome: "connected" as const, step: "litellm" as const, code: `litellm_${check.reason}`, httpStatus: check.status }
      outcome = saved.outcome
      log.info("gateway_sign_in_litellm_check", {
        outcome: saved.outcome,
        reason: saved.code,
        http_status: saved.httpStatus,
        ...(check.outcome === "missing_models" ? { missing_count: check.missingModels.length } : {}),
        ...(check.outcome === "verified" ? { listed_count: check.listedCount } : {}),
      })
      await recordCheck(saved)
      if (check.outcome === "verified") callbackDetail = "Connection verified with LiteLLM."
      else if (check.outcome === "rejected" || check.outcome === "missing_models") callbackWarning = check.warning
    }
    log.info("gateway_sign_in_connected", { outcome, warned: callbackWarning !== undefined })
    if (redirectTo) {
      const destination = new URL(redirectTo)
      if (callbackWarning) destination.searchParams.set("warning", callbackWarning)
      return c.redirect(destination.toString(), 302)
    }
    return c.html(connectCallbackPage({ ok: true, name: set.name, ...(callbackDetail ? { detail: callbackDetail } : {}), ...(callbackWarning ? { warning: callbackWarning } : {}) }))
  })

  app.post("/v1/inference-providers/oauth/browser-aws-start", route("Start member AWS sign-in from a signed-in browser", "For Amazon Bedrock member credential sets. Consumes the ten-minute entry handle from oauth/start, with the signed-in browser session of the same user, and starts an IAM Identity Center device sign-in against the set's own Identity Center instance. Returns AWS's approval page and code to show the person, and a new attempt handle for browser-aws-poll. Bearer authentication alone is not accepted.", z.object({ attempt: z.string(), verificationUri: z.string(), verificationUriComplete: z.string(), userCode: z.string(), interval: z.number().int(), expiresIn: z.number().int() }), 200, true, { security: [] }), publicRoute, async (c, next) => {
    c.header("Cache-Control", "no-store")
    c.header("Referrer-Policy", "no-referrer")
    await next()
  }, jsonValidator(z.object({ attempt: z.string().regex(/^entry\.[A-Za-z0-9_-]{43}$/) }).strict()), async (c) => {
    try {
      const loaded = await loadBrowserSignInAttempt(c, c.req.valid("json").attempt, "aws_sso")
      if ("response" in loaded) return loaded.response
      const { entry, attempt, provider, set, session } = loaded
      const sso = readAwsSsoSettings(set.aws_sso)
      if (!sso) throw new GatewayWriteError(403, "oauth_configuration_changed", "Provider configuration changed. Start Connect again.")
      const started = await startAwsSsoSignIn({ sso }).catch((error: unknown) => { throw awsSsoWriteError(error) })
      const state = `aws_sso.${randomBytes(32).toString("base64url")}`
      const nextAttempt = { verifier: attempt.verifier, userId: attempt.userId, clientBinding: attempt.clientBinding, aws: started.aws }
      await db.transaction(async (tx) => {
        if (!await lockMemberOAuthAuthorization(tx, provider, set, entry.org_membership_id, attempt.userId)) throw new GatewayWriteError(403, "forbidden")
        const [liveSession] = await tx.select().from(AuthSessionTable).where(and(eq(AuthSessionTable.id, session.id), eq(AuthSessionTable.token, session.token), eq(AuthSessionTable.userId, session.userId), gt(AuthSessionTable.expiresAt, new Date()))).for("update")
        if (!liveSession) throw new GatewayWriteError(403, "browser_signin_required")
        const [current] = await tx.select().from(GatewayProviderOauthStateTable).where(eq(GatewayProviderOauthStateTable.id, entry.id)).for("update")
        if (!current || current.state !== entry.state || current.used_at || current.expires_at.getTime() <= Date.now() || current.code_verifier !== entry.code_verifier || current.gateway_provider_id !== provider.id || current.credential_set_id !== set.id || current.org_membership_id !== entry.org_membership_id) throw new GatewayWriteError(400, "oauth_entry_expired", "This connection attempt expired or was already used. Start Connect again.")
        await tx.update(GatewayProviderOauthStateTable).set({ state, code_verifier: JSON.stringify(nextAttempt), expires_at: new Date(Date.now() + Math.min(600, started.device.expiresIn) * 1000) }).where(eq(GatewayProviderOauthStateTable.id, entry.id))
      })
      return c.json({ attempt: state, verificationUri: started.device.verificationUri, verificationUriComplete: started.device.verificationUriComplete, userCode: started.device.userCode, interval: started.device.interval, expiresIn: Math.min(600, started.device.expiresIn) })
    } catch (error) { return respond(c, error) }
  })

  app.post("/v1/inference-providers/oauth/browser-aws-poll", route("Check a member AWS sign-in from a signed-in browser", "Polls the IAM Identity Center device sign-in started by browser-aws-start, at most once per AWS polling interval. pending: the person has not approved yet; retry after retryAfter seconds. connected: OpenWork checked that the sign-in gets credentials for the set's AWS account and permission set, and stored them as the member's own credential; the handle is consumed. Bearer authentication alone is not accepted.", z.object({ status: z.enum(["pending", "connected"]), retryAfter: z.number().int().optional(), accountName: z.string().nullable().optional() }), 200, true, { security: [] }), publicRoute, async (c, next) => {
    c.header("Cache-Control", "no-store")
    c.header("Referrer-Policy", "no-referrer")
    await next()
  }, jsonValidator(z.object({ attempt: z.string().regex(/^aws_sso\.[A-Za-z0-9_-]{43}$/) }).strict()), async (c) => {
    try {
      const loaded = await loadBrowserSignInAttempt(c, c.req.valid("json").attempt, "aws_sso")
      if ("response" in loaded) return loaded.response
      const { entry, provider, set, session } = loaded
      const pending = readAwsSsoAttempt(entry.code_verifier)
      const sso = readAwsSsoSettings(set.aws_sso)
      if (!pending || !sso) throw new GatewayWriteError(400, "oauth_entry_expired", "This connection attempt expired or was already used. Start Connect again.")
      const now = Date.now()
      if (pending.aws.nextPollAt > now) return c.json({ status: "pending" as const, retryAfter: Math.max(1, Math.ceil((pending.aws.nextPollAt - now) / 1000)) })
      const claimed = { ...pending, aws: { ...pending.aws, nextPollAt: now + pending.aws.interval * 1000 } }
      const claimedVerifier = JSON.stringify(claimed)
      const won = affectedRows(await db.update(GatewayProviderOauthStateTable).set({ code_verifier: claimedVerifier })
        .where(and(eq(GatewayProviderOauthStateTable.id, entry.id), eq(GatewayProviderOauthStateTable.state, entry.state), isNull(GatewayProviderOauthStateTable.used_at)))) === 1
      if (!won) return c.json({ status: "pending" as const, retryAfter: pending.aws.interval })
      const result = await pollAwsSsoSignIn({ sso, aws: pending.aws }).catch(async (error: unknown) => {
        if (error instanceof AwsSsoError && !error.transient) await db.update(GatewayProviderOauthStateTable).set({ used_at: new Date() }).where(eq(GatewayProviderOauthStateTable.id, entry.id))
        throw awsSsoWriteError(error)
      })
      if (result.kind === "pending") {
        if (!result.slowDown) return c.json({ status: "pending" as const, retryAfter: pending.aws.interval })
        const interval = Math.min(60, pending.aws.interval + 5)
        await db.update(GatewayProviderOauthStateTable).set({ code_verifier: JSON.stringify({ ...claimed, aws: { ...claimed.aws, interval, nextPollAt: Date.now() + interval * 1000 } }) })
          .where(and(eq(GatewayProviderOauthStateTable.id, entry.id), isNull(GatewayProviderOauthStateTable.used_at)))
        return c.json({ status: "pending" as const, retryAfter: interval })
      }
      const stored = await storeMemberCredential({ provider, set, state: { ...entry, code_verifier: claimedVerifier }, browserSession: session, userId: pending.userId, claim: true,
        values: { kind: "aws_sso", secret: JSON.stringify(result.secret), expires_at: result.expiresAt, scopes: "sso:account:access" } })
      if (!stored) {
        await logoutAwsSso({ region: sso.region, accessToken: result.secret.accessToken, fetchImpl: awsSsoFetch() })
        throw new GatewayWriteError(403, "forbidden", "Provider access changed during sign-in. Start Connect again.")
      }
      return c.json({ status: "connected" as const, accountName: result.secret.identity.userName })
    } catch (error) { return respond(c, error) }
  })

  app.delete("/v1/inference-providers/:inferenceProviderId/oauth", route("Disconnect the caller's member sign-in for an inference provider", "Immediately revokes and erases the caller's local credential and cancels pending sign-ins, even after inference grant loss or provider disablement. Requires current organization membership, not inference access. Specify credentialSetId when multiple sets exist. Google revocation is best effort with sanitized outcome telemetry and no retained retry tokens; revoking a Google grant can affect other connections using that grant. Returns an empty 204.", undefined, 204), orgMemberRoute(), paramValidator(paramsSchema), queryValidator(z.object({ credentialSetId: denTypeIdSchema("gatewayCredentialSet").optional() }).strict()), async (c) => {
    try {
      const actor = c.get("organizationContext")
      const provider = await getProvider(db, actor, c.req.valid("param").inferenceProviderId)
      if (isLiteLlmProviderId(provider.provider_id) && readLiteLlmSettings(provider.settings)?.keySource === "issued") throw new GatewayWriteError(409, "litellm_keys_managed", "OpenWork manages these LiteLLM keys. Ask your admin to remove your access instead.")
      if (isTrueFoundryProviderId(provider.provider_id)) throw new GatewayWriteError(409, "truefoundry_keys_managed", "OpenWork manages these TrueFoundry keys. Ask your admin to remove your access instead.")
      const selected = c.req.valid("query").credentialSetId
      const sets = await db.select().from(GatewayCredentialSetTable).where(eq(GatewayCredentialSetTable.gateway_provider_id, provider.id))
      const candidates = selected ? sets.filter((set) => set.id === selected) : sets.filter((set) => set.credential_mode === "member")
      if (!candidates.length) throw new GatewayWriteError(404, "credential_set_not_found")
      if (candidates.length !== 1) throw new GatewayWriteError(409, "credential_set_required")
      const set = candidates[0]
      const credentials = await db.transaction(async (tx) => {
        const member = await liveMember(tx, actor, true)
        if (member.userId !== c.get("user")?.id) throw new GatewayWriteError(403, "forbidden")
        await getProvider(tx, actor, provider.id, true)
        const [currentSet] = await tx.select().from(GatewayCredentialSetTable).where(and(eq(GatewayCredentialSetTable.id, set.id), eq(GatewayCredentialSetTable.gateway_provider_id, provider.id))).for("update")
        if (!currentSet) throw new GatewayWriteError(404, "credential_set_not_found")
        await tx.delete(GatewayProviderOauthStateTable).where(and(eq(GatewayProviderOauthStateTable.credential_set_id, set.id), eq(GatewayProviderOauthStateTable.org_membership_id, actor.currentMember.id)))
        const where = and(eq(GatewayProviderCredentialTable.credential_set_id, set.id), eq(GatewayProviderCredentialTable.gateway_provider_id, provider.id), eq(GatewayProviderCredentialTable.organization_id, actor.organization.id), eq(GatewayProviderCredentialTable.subject, actor.currentMember.id), eq(GatewayProviderCredentialTable.org_membership_id, actor.currentMember.id))
        const rows = await tx.select().from(GatewayProviderCredentialTable).where(where).for("update")
        await tx.update(GatewayProviderCredentialTable).set({ status: "revoked", secret: "{}", expires_at: null, scopes: null, refreshing_until: null, last_error: null, updated_at: new Date() }).where(where)
        if (isLiteLlmProviderId(provider.provider_id)) await disconnectLiteLlmMember(tx, provider, actor.currentMember.id)
        return rows.filter((row) => row.status !== "revoked")
      })
      await revokeUpstreamCredentials(credentials)
      return c.body(null, 204)
    } catch (error) { return respond(c, error) }
  })

  app.post("/v1/inference-providers/litellm", route("Create LiteLLM gateway provider", "Connects the organization's own LiteLLM proxy and syncs its models. mode=entra is for a proxy that accepts sign-in tokens instead of LiteLLM keys: it stores the Entra app registration (oauthTenantId, oauthClientId, write-only oauthClientSecret), one API scope (oauthScope) and the model list (modelIds), creates an \"All LiteLLM models\" group granted to the given audiences, reads nothing from the proxy, and each person then signs in with Microsoft through oauth/start. mode=oidc is the same for a proxy that validates the company's own OpenID Connect access tokens (JWT auth), when the organization has SSO model sign-in: it checks and stores the authorization server's issuer (oidcIssuer, whose discovery document must name exactly that issuer), the app people sign in through (oauthClientId, write-only oauthClientSecret), one or more API scopes (oidcScope) and modelIds, and each person signs in once with company SSO; 403 feature_disabled when the organization does not have it. mode=org stores one organization LiteLLM key used for everyone, creates an \"All LiteLLM models\" group granted to the given audiences, and keeps OpenWork spend tracking and limits on. mode=member stores a LiteLLM admin key used only to sync models and teams; each person then connects their own LiteLLM key, which picks the shared group matching that key's models. The given audiences are granted the empty \"Can connect a LiteLLM key\" group, and OpenWork spend tracking is off because LiteLLM budgets those keys. Keys are write-only. Requires the Manage Gateway providers permission and Gateway management; session callers must recently reauthenticate.", z.object({ inferenceProvider: detailsSchema, sync: liteLlmSyncResultSchema }), 201, true), orgMemberRoute(), managementWrite, jsonValidator(liteLlmCreateSchema), async (c) => {
    try {
      const actor = c.get("organizationContext")
      const input = c.req.valid("json")
      const endpoints = await liteLlmCall(async () => normalizeLiteLlmBaseUrl(input.baseUrl))
      const urlError = upstreamBaseUrlSettingError({ upstreamBaseUrl: endpoints.inferenceBaseUrl })
      if (urlError) throw new GatewayWriteError(400, "invalid_settings", urlError)
      if (input.mode === "oidc") {
        await requireSsoModelSignIn(actor.organization.id)
        const oidc = await liteLlmOidcInput(input)
        const now = new Date()
        const provider: GatewayProvider = { id: createDenTypeId("inferenceProvider"), organization_id: actor.organization.id, created_by_org_membership_id: actor.currentMember.id, provider_id: LITELLM_PROVIDER_ID, name: input.name, model_ids: [], pinned_model_ids: [], provider_config: buildProviderConfigSnapshot(liteLlmCatalogProvider({ settings: {} })), settings: { upstreamBaseUrl: endpoints.inferenceBaseUrl, litellm: emptyOidcSettings(input.oidcIssuer, oidc.scope ?? input.oidcScope) }, credential_mode: "member", oauth_client_id: null, oauth_client_secret: null, status: "active", created_at: now, updated_at: now }
        const sync = await db.transaction(async (tx) => {
          const member = await liveMember(tx, actor, true)
          await requireLiveManage(tx, actor)
          return createLiteLlmOidcProvider(tx, provider, { signIn: { clientId: input.oauthClientId, clientSecret: input.oauthClientSecret }, models: oidc.models ?? [], audiences: liteLlmAudiences(input), creatorId: member.id })
        })
        return c.json({ inferenceProvider: await gatewaySummary(provider, actor.currentMember.id, publicBase(c.req.raw), true, { managerDetails: await hasPermission(c, MANAGE), primary: true }), sync }, 201)
      }
      if (input.mode === "entra") {
        const entra = await liteLlmEntraInput(input)
        const now = new Date()
        const provider: GatewayProvider = { id: createDenTypeId("inferenceProvider"), organization_id: actor.organization.id, created_by_org_membership_id: actor.currentMember.id, provider_id: LITELLM_PROVIDER_ID, name: input.name, model_ids: [], pinned_model_ids: [], provider_config: buildProviderConfigSnapshot(liteLlmCatalogProvider({ settings: {} })), settings: { upstreamBaseUrl: endpoints.inferenceBaseUrl, litellm: emptyEntraSettings(input.oauthScope) }, credential_mode: "member", oauth_client_id: null, oauth_client_secret: null, status: "active", created_at: now, updated_at: now }
        const sync = await db.transaction(async (tx) => {
          const member = await liveMember(tx, actor, true)
          await requireLiveManage(tx, actor)
          return createLiteLlmEntraProvider(tx, provider, { signIn: { tenantId: input.oauthTenantId.toLowerCase(), clientId: input.oauthClientId, clientSecret: input.oauthClientSecret }, models: entra.models ?? [], audiences: liteLlmAudiences(input), creatorId: member.id })
        })
        return c.json({ inferenceProvider: await gatewaySummary(provider, actor.currentMember.id, publicBase(c.req.raw), true, { managerDetails: await hasPermission(c, MANAGE), primary: true }), sync }, 201)
      }
      if (input.mode !== "issued" && (input.issueStrategy !== undefined || input.mirrorFallback !== undefined)) throw new GatewayWriteError(400, "invalid_request", "issueStrategy and mirrorFallback apply to issued mode only.")
      const credentialMode = input.mode === "org" ? "org" as const : "member" as const
      const client = createLiteLlmClient(endpoints)
      const plan = await liteLlmCall(() => planLiteLlmCatalog(client, credentialMode, input.apiKey))
      const now = new Date()
      const issue = { keySource: input.mode === "issued" ? "issued" as const : "personal" as const, issueStrategy: input.issueStrategy ?? "per_team", mirrorFallback: input.mirrorFallback ?? "per_team" }
      const provider: GatewayProvider = { id: createDenTypeId("inferenceProvider"), organization_id: actor.organization.id, created_by_org_membership_id: actor.currentMember.id, provider_id: LITELLM_PROVIDER_ID, name: input.name, model_ids: [], pinned_model_ids: [], provider_config: buildProviderConfigSnapshot(liteLlmCatalogProvider({ settings: {} })), settings: { upstreamBaseUrl: endpoints.inferenceBaseUrl, litellm: emptySettings(credentialMode, "pending", issue) }, credential_mode: credentialMode, oauth_client_id: null, oauth_client_secret: null, status: "active", created_at: now, updated_at: now }
      const sync = await db.transaction(async (tx) => {
        const member = await liveMember(tx, actor, true)
        await requireLiveManage(tx, actor)
        const created = await createLiteLlmProvider(tx, provider, { name: input.name, mode: credentialMode, endpoints, apiKey: input.apiKey, audiences: liteLlmAudiences(input), creatorId: member.id }, plan)
        return created.result
      })
      const issued = issue.keySource === "issued" ? await liteLlmCall(() => reconcileLiteLlmIssuedKeys(provider, client)) : undefined
      return c.json({ inferenceProvider: await gatewaySummary(provider, actor.currentMember.id, publicBase(c.req.raw), true, { managerDetails: await hasPermission(c, MANAGE), primary: true }), sync: { ...sync, ...(issued ? { issued } : {}) } }, 201)
    } catch (error) { return respond(c, error) }
  })

  app.post("/v1/inference-providers/:inferenceProviderId/litellm/sync", route("Sync LiteLLM models and groups", "Reads the LiteLLM proxy with the stored organization key (org mode) or admin key (member mode) and refreshes the provider's models. A provider whose members sign in with Microsoft has no key to read the proxy with and answers 409 litellm_sync_unavailable; change its modelIds with PATCH instead. Org mode refreshes the \"All LiteLLM models\" group. Member mode refreshes team groups, re-checks every connected member key, moves members to the group matching their key's models, revokes keys LiteLLM rejects, and removes automatic grants of people who may no longer connect. A failed read keeps the last synced catalog and records the error. Requires the Manage Gateway providers permission and Gateway management.", z.object({ inferenceProvider: detailsSchema, sync: liteLlmSyncResultSchema }), 200, false, { "x-mcp": true, "x-mcp-search-aliases": ["sync litellm models", "refresh litellm model groups"] }), orgMemberRoute(), managementWrite, paramValidator(paramsSchema), async (c) => {
    try {
      const actor = c.get("organizationContext")
      const before = await getProvider(db, actor, c.req.valid("param").inferenceProviderId)
      if (!isLiteLlmProviderId(before.provider_id)) throw new GatewayWriteError(409, "litellm_not_configured", "Only LiteLLM providers can be synced.")
      const plan = await planLiteLlmSync(before).catch(async (error: unknown) => {
        if (error instanceof LiteLlmError) {
          await recordLiteLlmSyncError(before.id, error.message)
          throw liteLlmErrorResponse(error)
        }
        throw error
      })
      const result = await providerTransaction(c, async (tx, provider) => ({ provider, sync: await applyLiteLlmSync(tx, provider, plan) }))
      const issued = readLiteLlmSettings(result.provider.settings)?.keySource === "issued" ? await liteLlmCall(() => reconcileLiteLlmIssuedKeys(result.provider)) : undefined
      return c.json({ inferenceProvider: await gatewaySummary(result.provider, actor.currentMember.id, publicBase(c.req.raw), true, { managerDetails: await hasPermission(c, MANAGE), primary: true }), sync: { ...result.sync, ...(issued ? { issued } : {}) } })
    } catch (error) { return respond(c, error) }
  })

  app.patch("/v1/inference-providers/:inferenceProviderId/litellm", route("Update LiteLLM key or key creation", "Verifies and stores a new organization LiteLLM key (org mode) or LiteLLM admin key (member and issued modes), and in issued mode changes how keys are created, then syncs. Changing issueStrategy replaces existing created keys at that sync. For a provider whose members sign in with Microsoft: changes oauthTenantId, oauthClientId, oauthClientSecret, oauthScope and/or modelIds without contacting the proxy; with company SSO: oidcIssuer, oauthClientId, oauthClientSecret, oidcScope and/or modelIds, likewise; changing any sign-in setting revokes every member's token and cancels pending sign-ins, so people sign in again. The proxy URL and mode are fixed; create a new provider to change them. Keys are write-only. Requires the Manage Gateway providers permission and Gateway management; session callers must recently reauthenticate.", z.object({ inferenceProvider: detailsSchema, sync: liteLlmSyncResultSchema }), 200, true), orgMemberRoute(), managementWrite, paramValidator(paramsSchema), jsonValidator(liteLlmUpdateSchema), async (c) => {
    try {
      const actor = c.get("organizationContext")
      const input = c.req.valid("json")
      const before = await getProvider(db, actor, c.req.valid("param").inferenceProviderId)
      const settings = isLiteLlmProviderId(before.provider_id) ? readLiteLlmSettings(before.settings) : null
      if (!settings) throw new GatewayWriteError(409, "litellm_not_configured", "Only LiteLLM providers have a LiteLLM key.")
      if (isLiteLlmOidcSignIn(settings)) {
        await requireSsoModelSignIn(actor.organization.id)
        if (input.apiKey !== undefined || input.issueStrategy !== undefined || input.mirrorFallback !== undefined) throw new GatewayWriteError(409, "litellm_company_sign_in", "This provider uses company sign-in. It has no LiteLLM key or key creation settings.")
        if (input.oauthTenantId !== undefined || input.oauthScope !== undefined) throw new GatewayWriteError(409, "litellm_not_entra", "Only LiteLLM providers that use Microsoft sign-in take oauthTenantId and oauthScope. Use oidcIssuer and oidcScope.")
        const oidc = await liteLlmOidcInput(input)
        const result = await providerTransaction(c, async (tx, provider) => ({ provider, ...await updateLiteLlmOidcProvider(tx, provider, { issuer: oidc.issuer, clientId: input.oauthClientId, clientSecret: input.oauthClientSecret, scope: oidc.scope, models: oidc.models }) }))
        await revokeUpstreamCredentials(result.revoked)
        return c.json({ inferenceProvider: await gatewaySummary(result.provider, actor.currentMember.id, publicBase(c.req.raw), true, { managerDetails: await hasPermission(c, MANAGE), primary: true }), sync: result.sync })
      }
      if (input.oidcIssuer !== undefined || input.oidcScope !== undefined) throw new GatewayWriteError(409, "litellm_not_oidc", "Only LiteLLM providers that use company sign-in have these settings.")
      if (isLiteLlmEntraSignIn(settings)) {
        if (input.apiKey !== undefined || input.issueStrategy !== undefined || input.mirrorFallback !== undefined) throw new GatewayWriteError(409, "litellm_microsoft_sign_in", "This provider uses Microsoft sign-in. It has no LiteLLM key or key creation settings.")
        const entra = await liteLlmEntraInput(input)
        const result = await providerTransaction(c, async (tx, provider) => ({ provider, ...await updateLiteLlmEntraProvider(tx, provider, { tenantId: entra.tenantId, clientId: input.oauthClientId, clientSecret: input.oauthClientSecret, scope: entra.scope, models: entra.models }) }))
        await revokeUpstreamCredentials(result.revoked)
        return c.json({ inferenceProvider: await gatewaySummary(result.provider, actor.currentMember.id, publicBase(c.req.raw), true, { managerDetails: await hasPermission(c, MANAGE), primary: true }), sync: result.sync })
      }
      if (input.oauthTenantId !== undefined || input.oauthClientId !== undefined || input.oauthClientSecret !== undefined || input.oauthScope !== undefined || input.modelIds !== undefined) {
        throw new GatewayWriteError(409, "litellm_not_entra", "Only LiteLLM providers that use Microsoft sign-in have these settings.")
      }
      const issuedMode = settings.mode === "member" && settings.keySource === "issued"
      if (!issuedMode && (input.issueStrategy !== undefined || input.mirrorFallback !== undefined)) throw new GatewayWriteError(409, "litellm_not_issued", "Only providers where OpenWork creates keys have key creation settings.")
      const client = createLiteLlmClient(liteLlmEndpoints(before))
      const apiKey = input.apiKey
      if (apiKey !== undefined) await liteLlmCall(() => planLiteLlmCatalog(client, settings.mode, apiKey))
      await providerTransaction(c, async (tx, provider) => {
        if (apiKey !== undefined) await replaceLiteLlmSyncKey(tx, provider, apiKey)
        if (input.issueStrategy !== undefined || input.mirrorFallback !== undefined) await updateLiteLlmIssueSettings(tx, provider, { issueStrategy: input.issueStrategy, mirrorFallback: input.mirrorFallback })
      })
      const refreshed = await getProvider(db.$primary, actor, before.id)
      const plan = await liteLlmCall(() => planLiteLlmSync(refreshed, client))
      const result = await providerTransaction(c, async (tx, provider) => ({ provider, sync: await applyLiteLlmSync(tx, provider, plan) }))
      const issued = issuedMode ? await liteLlmCall(() => reconcileLiteLlmIssuedKeys(result.provider, client)) : undefined
      return c.json({ inferenceProvider: await gatewaySummary(result.provider, actor.currentMember.id, publicBase(c.req.raw), true, { managerDetails: await hasPermission(c, MANAGE), primary: true }), sync: { ...result.sync, ...(issued ? { issued } : {}) } })
    } catch (error) { return respond(c, error) }
  })

  app.put("/v1/inference-providers/:inferenceProviderId/litellm/member-key", route("Connect the caller's LiteLLM key", "Stores the caller's own LiteLLM key for a per-user LiteLLM provider after checking it with the LiteLLM proxy, and grants the shared model group whose models match what that key can reach. Requires a user session and an admin grant that lets the caller connect a key. Replacing the key re-matches the group. The key is write-only. Disconnect with DELETE /v1/inference-providers/{inferenceProviderId}/oauth.", liteLlmConnectResultSchema, 200, true), orgMemberRoute(), userSessionRoute(), paramValidator(paramsSchema), jsonValidator(z.object({ apiKey: liteLlmKeySchema, credentialSetId: denTypeIdSchema("gatewayCredentialSet").optional() }).strict()), async (c) => {
    try {
      const actor = c.get("organizationContext")
      const input = c.req.valid("json")
      const userId = c.get("user")?.id
      if (!userId) throw new GatewayWriteError(403, "forbidden")
      const provider = await getProvider(db, actor, c.req.valid("param").inferenceProviderId)
      if (provider.status !== "active" || !isLiteLlmProviderId(provider.provider_id)) throw new GatewayWriteError(404, "inference_provider_not_found")
      const set = await liteLlmMemberSet(db, provider, input.credentialSetId)
      const adminKey = await liteLlmAdminKey(provider)
      const verified = await liteLlmCall(() => verifyLiteLlmKey(createLiteLlmClient(liteLlmEndpoints(provider)), input.apiKey, adminKey))
      const assignment = await db.transaction(async (tx) => {
        if (!await lockMemberOAuthAuthorization(tx, provider, set, actor.currentMember.id, userId)) throw new GatewayWriteError(403, "forbidden", "Your admin has not given you access to connect a LiteLLM key.")
        return connectLiteLlmMemberKey(tx, provider, actor.currentMember.id, input.apiKey, verified)
      })
      if (assignment.kind !== "assigned") throw new GatewayWriteError(409, "litellm_no_shared_models")
      c.header("Cache-Control", "no-store")
      return c.json({ connected: true as const, modelGroupId: assignment.modelGroupId, modelGroupName: assignment.modelGroupName, modelIds: assignment.modelIds })
    } catch (error) { return respond(c, error) }
  })

  app.post("/v1/inference-providers/oauth/browser-litellm-key", route("Connect a LiteLLM key from a signed-in browser", "Completes a LiteLLM Connect started in the desktop app: the ten-minute entry handle from oauth/start plus the signed-in browser session of the same user. Checks the key with the LiteLLM proxy, stores it as the member's own credential and grants the matching shared model group. A rejected key keeps the handle usable so the person can retry; success consumes it. Bearer authentication alone is not accepted.", liteLlmConnectResultSchema, 200, true, { security: [] }), publicRoute, async (c, next) => {
    c.header("Cache-Control", "no-store")
    c.header("Referrer-Policy", "no-referrer")
    await next()
  }, jsonValidator(z.object({ attempt: z.string().regex(/^entry\.[A-Za-z0-9_-]{43}$/), apiKey: liteLlmKeySchema }).strict()), async (c) => {
    try {
      const input = c.req.valid("json")
      const cookieToken = await readSignedSessionCookieToken(c)
      const [session] = cookieToken ? await db.select().from(AuthSessionTable).where(and(sessionTokenMatches(cookieToken), gt(AuthSessionTable.expiresAt, new Date()))).limit(1) : []
      if (!session) return c.json({ error: "browser_signin_required", message: "Sign in to OpenWork in this browser, then continue here." }, 401)
      const [entry] = await db.$primary.select().from(GatewayProviderOauthStateTable).where(eq(GatewayProviderOauthStateTable.state, input.attempt)).limit(1)
      const attempt = entry ? readGoogleOAuthAttempt(entry.code_verifier) : null
      if (!entry || !attempt || entry.used_at || entry.expires_at.getTime() <= Date.now()) throw new GatewayWriteError(400, "oauth_entry_expired", "This connection attempt expired or was already used. Start Connect again.")
      if (attempt.userId !== session.userId) throw new GatewayWriteError(403, "browser_account_mismatch", "Use the same OpenWork account that started Connect. Sign out in this browser and sign in with that account.")
      const [provider] = await db.select().from(GatewayProviderTable).where(eq(GatewayProviderTable.id, entry.gateway_provider_id))
      const [set] = await db.select().from(GatewayCredentialSetTable).where(eq(GatewayCredentialSetTable.id, entry.credential_set_id))
      if (!provider || !set || !isLiteLlmProviderId(provider.provider_id) || attempt.clientBinding !== memberAttemptBinding(provider, set, attempt.verifier)) throw new GatewayWriteError(403, "oauth_configuration_changed", "Provider configuration changed. Start Connect again.")
      const tokenSignIn = providerMemberSignInMethod(provider)
      if (tokenSignIn !== null) throw new GatewayWriteError(409, tokenSignIn === "oidc" ? "litellm_company_sign_in" : "litellm_microsoft_sign_in", `This provider uses ${tokenSignIn === "oidc" ? "company" : "Microsoft"} sign-in, not a LiteLLM key.`)
      const auditBlocked = await attributeMemberOAuthEntry(c, { organizationId: provider.organization_id, userId: session.userId, memberId: entry.org_membership_id })
      if (auditBlocked) return auditBlocked
      const adminKey = await liteLlmAdminKey(provider)
      const verified = await liteLlmCall(() => verifyLiteLlmKey(createLiteLlmClient(liteLlmEndpoints(provider)), input.apiKey, adminKey))
      const assignment = await db.transaction(async (tx) => {
        if (!await lockMemberOAuthAuthorization(tx, provider, set, entry.org_membership_id, attempt.userId)) throw new GatewayWriteError(403, "forbidden", "Your admin has not given you access to connect a LiteLLM key.")
        const [liveSession] = await tx.select().from(AuthSessionTable).where(and(eq(AuthSessionTable.id, session.id), eq(AuthSessionTable.token, session.token), eq(AuthSessionTable.userId, session.userId), gt(AuthSessionTable.expiresAt, new Date()))).for("update")
        if (!liveSession) throw new GatewayWriteError(403, "browser_signin_required")
        const [current] = await tx.select().from(GatewayProviderOauthStateTable).where(eq(GatewayProviderOauthStateTable.id, entry.id)).for("update")
        if (!current || current.state !== entry.state || current.used_at || current.expires_at.getTime() <= Date.now() || current.code_verifier !== entry.code_verifier || current.gateway_provider_id !== provider.id || current.credential_set_id !== set.id || current.org_membership_id !== entry.org_membership_id) throw new GatewayWriteError(400, "oauth_entry_expired", "This connection attempt expired or was already used. Start Connect again.")
        const result = await connectLiteLlmMemberKey(tx, provider, entry.org_membership_id, input.apiKey, verified)
        await tx.update(GatewayProviderOauthStateTable).set({ used_at: new Date() }).where(and(eq(GatewayProviderOauthStateTable.id, entry.id), isNull(GatewayProviderOauthStateTable.used_at)))
        return result
      })
      if (assignment.kind !== "assigned") throw new GatewayWriteError(409, "litellm_no_shared_models")
      return c.json({ connected: true as const, modelGroupId: assignment.modelGroupId, modelGroupName: assignment.modelGroupName, modelIds: assignment.modelIds })
    } catch (error) { return respond(c, error) }
  })

  app.post("/v1/inference-providers/oauth/browser-litellm-check", route("Retry creating the caller's LiteLLM keys from a signed-in browser", "For LiteLLM providers where OpenWork creates each person's key. Uses the ten-minute entry handle from oauth/start plus the signed-in browser session of the same user to look the person up in LiteLLM by email again and create their keys. Returns the outcome; success consumes the handle. Bearer authentication alone is not accepted.", liteLlmIssueStatusSchema, 200, true, { security: [] }), publicRoute, async (c, next) => {
    c.header("Cache-Control", "no-store")
    c.header("Referrer-Policy", "no-referrer")
    await next()
  }, jsonValidator(z.object({ attempt: z.string().regex(/^entry\.[A-Za-z0-9_-]{43}$/) }).strict()), async (c) => {
    try {
      const input = c.req.valid("json")
      const cookieToken = await readSignedSessionCookieToken(c)
      const [session] = cookieToken ? await db.select().from(AuthSessionTable).where(and(sessionTokenMatches(cookieToken), gt(AuthSessionTable.expiresAt, new Date()))).limit(1) : []
      if (!session) return c.json({ error: "browser_signin_required", message: "Sign in to OpenWork in this browser, then continue here." }, 401)
      const [entry] = await db.$primary.select().from(GatewayProviderOauthStateTable).where(eq(GatewayProviderOauthStateTable.state, input.attempt)).limit(1)
      const attempt = entry ? readGoogleOAuthAttempt(entry.code_verifier) : null
      if (!entry || !attempt || entry.used_at || entry.expires_at.getTime() <= Date.now()) throw new GatewayWriteError(400, "oauth_entry_expired", "This connection attempt expired or was already used. Start Connect again.")
      if (attempt.userId !== session.userId) throw new GatewayWriteError(403, "browser_account_mismatch", "Use the same OpenWork account that started Connect. Sign out in this browser and sign in with that account.")
      const [provider] = await db.select().from(GatewayProviderTable).where(eq(GatewayProviderTable.id, entry.gateway_provider_id))
      const [set] = await db.select().from(GatewayCredentialSetTable).where(eq(GatewayCredentialSetTable.id, entry.credential_set_id))
      if (!provider || !set || provider.status !== "active" || !isLiteLlmProviderId(provider.provider_id) || attempt.clientBinding !== memberAttemptBinding(provider, set, attempt.verifier)) throw new GatewayWriteError(403, "oauth_configuration_changed", "Provider configuration changed. Start Connect again.")
      const auditBlocked = await attributeMemberOAuthEntry(c, { organizationId: provider.organization_id, userId: session.userId, memberId: entry.org_membership_id })
      if (auditBlocked) return auditBlocked
      await liteLlmCall(() => provisionLiteLlmMember(provider, entry.org_membership_id, { force: true }))
      const status = await liteLlmMemberIssueStatus(provider.id, entry.org_membership_id)
      if (status.keyCount > 0) await db.update(GatewayProviderOauthStateTable).set({ used_at: new Date() }).where(and(eq(GatewayProviderOauthStateTable.id, entry.id), isNull(GatewayProviderOauthStateTable.used_at)))
      return c.json(status)
    } catch (error) { return respond(c, error) }
  })

  app.post("/v1/inference-providers/truefoundry", route("Create TrueFoundry gateway provider", "Connects the organization's TrueFoundry AI Gateway with one TrueFoundry admin key (a virtual account token with the tenant admin role) and syncs its chat models. The given audiences are granted the empty \"Gets a TrueFoundry key\" group. For each allowed person, OpenWork finds their TrueFoundry user by OpenWork email (or, with createMissingUsers, adds them), creates one personal access token owned by that user, stores it as the person's own credential and grants the shared group matching the models that token can reach. TrueFoundry budgets and logs those tokens; OpenWork records known costs with trackUsageCosts enabled, and applies local spending limits only when budgetAuthority is openwork and cost tracking is enabled. Choosing provider budgets always requires acknowledgeOpenWorkBypass. With cost tracking off it is also required when any active default OpenWork limit exists. Keys are write-only. Requires the Manage Gateway providers permission and Gateway management; session callers must recently reauthenticate.", z.object({ inferenceProvider: detailsSchema, sync: trueFoundrySyncResultSchema }), 201, true), orgMemberRoute(), managementWrite, jsonValidator(trueFoundryCreateSchema), async (c) => {
    try {
      const actor = c.get("organizationContext")
      const input = c.req.valid("json")
      if (input.budgetAuthority === "provider" && !input.acknowledgeOpenWorkBypass) {
        throw new GatewayWriteError(400, "openwork_limit_bypass_requires_acknowledgement", "Confirm that OpenWork limits will not apply to this connection.")
      }
      const endpoints = await trueFoundryCall(async () => normalizeTrueFoundryEndpoints(input.controlPlaneUrl, input.gatewayUrl))
      const urlError = upstreamBaseUrlSettingError({ upstreamBaseUrl: endpoints.gatewayBaseUrl })
      if (urlError) throw new GatewayWriteError(400, "invalid_settings", urlError)
      const client = createTrueFoundryClient(endpoints)
      const discovery = await trueFoundryCall(() => planTrueFoundryCatalog(client, input.apiKey))
      const now = new Date()
      const provider: GatewayProvider = { id: createDenTypeId("inferenceProvider"), organization_id: actor.organization.id, created_by_org_membership_id: actor.currentMember.id, provider_id: TRUEFOUNDRY_PROVIDER_ID, name: input.name, model_ids: [], pinned_model_ids: [], provider_config: buildProviderConfigSnapshot(trueFoundryCatalogProvider({ settings: {} })), settings: { upstreamBaseUrl: endpoints.gatewayBaseUrl, truefoundry: emptyTrueFoundrySettings(endpoints.controlPlaneUrl, "pending", { createMissingUsers: input.createMissingUsers, trackUsageCosts: input.trackUsageCosts, budgetAuthority: input.budgetAuthority }) }, credential_mode: "member", oauth_client_id: null, oauth_client_secret: null, status: "active", created_at: now, updated_at: now }
      const needsAcknowledgement = !input.trackUsageCosts && !input.acknowledgeOpenWorkBypass
      await db.transaction(async (tx) => {
        if (needsAcknowledgement) await lockUsageOrganization(tx, actor.organization.id)
        const member = await liveMember(tx, actor, true)
        await requireLiveManage(tx, actor)
        if (needsAcknowledgement && (await readTrueFoundryLimitScopes(tx, actor.organization.id, [provider.id])).has(null)) {
          throw new GatewayWriteError(409, "openwork_limit_bypass_requires_acknowledgement", "Confirm that OpenWork spending limits will not stop requests on this connection.")
        }
        await createTrueFoundryProvider(tx, provider, { adminKey: input.apiKey, audiences: liteLlmAudiences(input), creatorId: member.id }, discovery)
      })
      const sync = await trueFoundryCall(() => reconcileTrueFoundryMembers(provider, client))
      return c.json({ inferenceProvider: await gatewaySummary(provider, actor.currentMember.id, publicBase(c.req.raw), true, { managerDetails: await hasPermission(c, MANAGE), primary: true }), sync }, 201)
    } catch (error) { return respond(c, error) }
  })

  app.post("/v1/inference-providers/:inferenceProviderId/truefoundry/sync", route("Sync TrueFoundry models and people", "Reads the tenant's chat models with the stored TrueFoundry admin key, then for every allowed person rechecks their token's models, creates a token for people who have none yet (adding missing TrueFoundry users when createMissingUsers is on), and deletes the tokens of people who lost access or left. A failed catalog read keeps the last synced models and records the error. Requires the Manage Gateway providers permission and Gateway management.", z.object({ inferenceProvider: detailsSchema, sync: trueFoundrySyncResultSchema }), 200, false, { "x-mcp": true, "x-mcp-search-aliases": ["sync truefoundry models", "refresh truefoundry keys"] }), orgMemberRoute(), managementWrite, paramValidator(paramsSchema), async (c) => {
    try {
      const actor = c.get("organizationContext")
      const before = await getProvider(db, actor, c.req.valid("param").inferenceProviderId)
      if (!isTrueFoundryProviderId(before.provider_id)) throw new GatewayWriteError(409, "truefoundry_not_configured", "Only TrueFoundry providers can be synced here.")
      const plan = await planTrueFoundrySync(before).catch(async (error: unknown) => {
        if (error instanceof TrueFoundryError) {
          await recordTrueFoundrySyncError(before.id, error.message)
          throw trueFoundryErrorResponse(error)
        }
        throw error
      })
      const provider = await providerTransaction(c, async (tx, locked) => { await applyTrueFoundryCatalog(tx, locked, plan); return locked })
      const sync = await trueFoundryCall(() => reconcileTrueFoundryMembers(provider))
      return c.json({ inferenceProvider: await gatewaySummary(provider, actor.currentMember.id, publicBase(c.req.raw), true, { managerDetails: await hasPermission(c, MANAGE), primary: true }), sync })
    } catch (error) { return respond(c, error) }
  })

  app.patch("/v1/inference-providers/:inferenceProviderId/truefoundry", route("Update TrueFoundry admin key, missing users, usage costs or models", "Verifies and stores a new TrueFoundry admin key, turns Create missing users in TrueFoundry or Track usage costs in OpenWork on or off, and/or sets which TrueFoundry models people get (modelIds), then syncs. A cost-tracking-only change uses the saved catalog without syncing members and returns null for sync. Disabling tracking under active OpenWork limits requires acknowledgeOpenWorkBypass. The addresses are fixed; create a new provider to change them. Keys are write-only. Requires the Manage Gateway providers permission and Gateway management; session callers must recently reauthenticate.", z.object({ inferenceProvider: detailsSchema, sync: trueFoundrySyncResultSchema.nullable() }), 200, true), orgMemberRoute(), managementWrite, paramValidator(paramsSchema), jsonValidator(z.object({ apiKey: trueFoundryKeySchema.optional(), createMissingUsers: trueFoundryCreateMissingUsersSchema.optional(), trackUsageCosts: trueFoundryTrackUsageCostsSchema.optional(), acknowledgeOpenWorkBypass: z.literal(true).optional(), modelIds: trueFoundryModelPickSchema.optional() }).strict().refine((input) => Object.keys(input).some((key) => key !== "acknowledgeOpenWorkBypass"), "Provide apiKey, createMissingUsers, trackUsageCosts or modelIds.")), async (c) => {
    try {
      const actor = c.get("organizationContext")
      const input = c.req.valid("json")
      const before = await getProvider(db, actor, c.req.valid("param").inferenceProviderId)
      if (!isTrueFoundryProviderId(before.provider_id) || !readTrueFoundrySettings(before.settings)) throw new GatewayWriteError(409, "truefoundry_not_configured", "Only TrueFoundry providers have a TrueFoundry key.")
      const costOnly = input.trackUsageCosts !== undefined && input.apiKey === undefined && input.createMissingUsers === undefined && input.modelIds === undefined
      async function requireLimitAcknowledgement(tx: GatewayTx, provider: GatewayProvider) {
        const settings = readTrueFoundrySettings(provider.settings)
        if (input.trackUsageCosts !== false || settings?.trackUsageCosts !== true || settings.budgetAuthority !== "openwork" || input.acknowledgeOpenWorkBypass) return
        if ((await readTrueFoundryLimitScopes(tx, actor.organization.id, [provider.id])).size) {
          throw new GatewayWriteError(409, "openwork_limit_bypass_requires_acknowledgement", "Confirm that disabling cost tracking will stop OpenWork from enforcing spending limits on this connection.")
        }
      }
      if (costOnly && input.trackUsageCosts !== undefined) {
        const trackUsageCosts = input.trackUsageCosts
        const provider = await providerTransaction(c, async (tx, locked) => {
          await requireLimitAcknowledgement(tx, locked)
          return updateTrueFoundryCostTracking(tx, locked, trackUsageCosts)
        }, { lockOrganization: !trackUsageCosts })
        return c.json({ inferenceProvider: await gatewaySummary(provider, actor.currentMember.id, publicBase(c.req.raw), true, { managerDetails: true, primary: true }), sync: null })
      }
      const client = createTrueFoundryClient(await trueFoundryCall(async () => trueFoundryEndpoints(before)))
      const apiKey = input.apiKey
      if (apiKey !== undefined) await trueFoundryCall(() => planTrueFoundryCatalog(client, apiKey))
      await providerTransaction(c, async (tx, provider) => {
        await requireLimitAcknowledgement(tx, provider)
        return updateTrueFoundryProvider(tx, provider, { adminKey: apiKey, createMissingUsers: input.createMissingUsers, trackUsageCosts: input.trackUsageCosts, modelIds: input.modelIds })
      }, { lockOrganization: input.trackUsageCosts === false })
      const refreshed = await getProvider(db.$primary, actor, before.id)
      const plan = await trueFoundryCall(() => planTrueFoundrySync(refreshed, client))
      const provider = await providerTransaction(c, async (tx, locked) => { await applyTrueFoundryCatalog(tx, locked, plan); return locked })
      const sync = await trueFoundryCall(() => reconcileTrueFoundryMembers(provider, client))
      return c.json({ inferenceProvider: await gatewaySummary(provider, actor.currentMember.id, publicBase(c.req.raw), true, { managerDetails: await hasPermission(c, MANAGE), primary: true }), sync })
    } catch (error) { return respond(c, error) }
  })

  app.post("/v1/inference-providers/:inferenceProviderId/truefoundry/budget-check", route("Check for TrueFoundry budget rules", "Advisory check when an administrator reviews delegation. Reads rules with the stored admin key without modifying the provider or verifying coverage. Only rule counts are returned.", trueFoundryBudgetPresenceSchema), orgMemberRoute(), managementWrite, paramValidator(paramsSchema), async (c) => {
    try {
      const actor = c.get("organizationContext")
      const provider = await getProvider(db.$primary, actor, c.req.valid("param").inferenceProviderId)
      if (!isTrueFoundryProviderId(provider.provider_id)) throw new GatewayWriteError(409, "truefoundry_not_configured", "Choose a TrueFoundry provider.")
      c.header("cache-control", "private, no-store")
      return c.json(await checkStoredTrueFoundryBudgets(provider))
    } catch (error) { return respond(c, error) }
  })

  app.patch("/v1/inference-providers/:inferenceProviderId/truefoundry/budget-authority", route("Set TrueFoundry budget enforcement", "Choose whether OpenWork hard spending limits can block requests on this connection. Choosing provider budgets requires acknowledgeOpenWorkBypass and does not verify or configure a TrueFoundry budget. Cost tracking is unchanged. This does not sync credentials or models. Requires the Manage Gateway providers permission and Gateway management; session callers must recently reauthenticate.", detailsResponse, 200, true), orgMemberRoute(), managementWrite, paramValidator(paramsSchema), jsonValidator(z.discriminatedUnion("budgetAuthority", [
    z.object({ budgetAuthority: z.literal("openwork") }).strict(),
    z.object({ budgetAuthority: z.literal("provider"), acknowledgeOpenWorkBypass: z.literal(true) }).strict(),
  ])), async (c) => {
    try {
      const actor = c.get("organizationContext")
      const { budgetAuthority } = c.req.valid("json")
      const provider = await providerTransaction(c, (tx, locked) => updateTrueFoundryBudgetAuthority(tx, locked, budgetAuthority))
      return c.json({ inferenceProvider: await gatewaySummary(provider, actor.currentMember.id, publicBase(c.req.raw), true, { managerDetails: true, primary: true }) })
    } catch (error) { return respond(c, error) }
  })

  app.post("/v1/inference-providers/:inferenceProviderId/truefoundry/members/:memberId/reset-tokens", route("Reset a person's TrueFoundry tokens", "For a person TrueFoundry refuses a new key because they hold its maximum number of personal access tokens (attention reason token_limit). TrueFoundry can't list or delete only the tokens OpenWork created, so this revokes every personal access token the person holds in TrueFoundry, including ones they made themselves for other tools, then creates a new OpenWork key for them and returns their status. Requires the Manage Gateway providers permission and Gateway management; session callers must recently reauthenticate.", trueFoundryMemberStatusSchema, 200, true), orgMemberRoute(), managementWrite, paramValidator(paramsSchema.extend({ memberId: denTypeIdSchema("member") })), async (c) => {
    try {
      const actor = c.get("organizationContext")
      const params = c.req.valid("param")
      const provider = await getProvider(db.$primary, actor, params.inferenceProviderId)
      if (!isTrueFoundryProviderId(provider.provider_id) || !readTrueFoundrySettings(provider.settings)) throw new GatewayWriteError(409, "truefoundry_not_configured", "Only TrueFoundry providers have TrueFoundry tokens.")
      return c.json(await resetTrueFoundryMemberTokens(provider, params.memberId))
    } catch (error) { return respond(c, error) }
  })

  app.post("/v1/inference-providers/oauth/browser-truefoundry-check", route("Retry creating the caller's TrueFoundry key from a signed-in browser", "For TrueFoundry providers. Uses the ten-minute entry handle from oauth/start plus the signed-in browser session of the same user to look the person up in TrueFoundry by email again (adding them when the provider creates missing users) and create their token. Returns the outcome; a ready token consumes the handle. Bearer authentication alone is not accepted.", trueFoundryMemberStatusSchema, 200, true, { security: [] }), publicRoute, async (c, next) => {
    c.header("Cache-Control", "no-store")
    c.header("Referrer-Policy", "no-referrer")
    await next()
  }, jsonValidator(z.object({ attempt: z.string().regex(/^entry\.[A-Za-z0-9_-]{43}$/) }).strict()), async (c) => {
    try {
      const input = c.req.valid("json")
      const cookieToken = await readSignedSessionCookieToken(c)
      const [session] = cookieToken ? await db.select().from(AuthSessionTable).where(and(sessionTokenMatches(cookieToken), gt(AuthSessionTable.expiresAt, new Date()))).limit(1) : []
      if (!session) return c.json({ error: "browser_signin_required", message: "Sign in to OpenWork in this browser, then continue here." }, 401)
      const [entry] = await db.$primary.select().from(GatewayProviderOauthStateTable).where(eq(GatewayProviderOauthStateTable.state, input.attempt)).limit(1)
      const attempt = entry ? readGoogleOAuthAttempt(entry.code_verifier) : null
      if (!entry || !attempt || entry.used_at || entry.expires_at.getTime() <= Date.now()) throw new GatewayWriteError(400, "oauth_entry_expired", "This connection attempt expired or was already used. Start Connect again.")
      if (attempt.userId !== session.userId) throw new GatewayWriteError(403, "browser_account_mismatch", "Use the same OpenWork account that started Connect. Sign out in this browser and sign in with that account.")
      const [provider] = await db.select().from(GatewayProviderTable).where(eq(GatewayProviderTable.id, entry.gateway_provider_id))
      const [set] = await db.select().from(GatewayCredentialSetTable).where(eq(GatewayCredentialSetTable.id, entry.credential_set_id))
      if (!provider || !set || provider.status !== "active" || !isTrueFoundryProviderId(provider.provider_id) || attempt.clientBinding !== memberAttemptBinding(provider, set, attempt.verifier)) throw new GatewayWriteError(403, "oauth_configuration_changed", "Provider configuration changed. Start Connect again.")
      const auditBlocked = await attributeMemberOAuthEntry(c, { organizationId: provider.organization_id, userId: session.userId, memberId: entry.org_membership_id })
      if (auditBlocked) return auditBlocked
      await trueFoundryCall(() => provisionTrueFoundryMember(provider, entry.org_membership_id, { force: true }))
      const status = await trueFoundryMemberStatus(provider.id, entry.org_membership_id)
      if (status.ready) await db.update(GatewayProviderOauthStateTable).set({ used_at: new Date() }).where(and(eq(GatewayProviderOauthStateTable.id, entry.id), isNull(GatewayProviderOauthStateTable.used_at)))
      return c.json(status)
    } catch (error) { return respond(c, error) }
  })

  app.post("/v1/inference-providers/migrate-from-llm-provider", route("Move an LLM provider to the inference gateway", "Atomically converts a supported shared models.dev LLM provider into a Gateway provider with its models, shared credential and audiences, then deletes the source. Returns Gateway management details; validation failure preserves the source. Per-member credentials and providers needing explicit Azure/Vertex configuration are rejected. Requires the Manage Gateway providers permission and enabled Gateway management; session callers must recently reauthenticate.", detailsResponse, 201), orgMemberRoute(), managementWrite, jsonValidator(z.object({ llmProviderId: denTypeIdSchema("llmProvider") }).strict()), async (c) => {
    try {
      const actor = c.get("organizationContext")
      const sourceId = normalizeDenTypeId("llmProvider", c.req.valid("json").llmProviderId)
      const [before] = await db.select({ providerId: LlmProviderTable.providerId }).from(LlmProviderTable)
        .where(and(eq(LlmProviderTable.id, sourceId), eq(LlmProviderTable.organizationId, actor.organization.id)))
      if (!before) throw new GatewayWriteError(409, "migration_source_unavailable")
      const trusted = await getModelsDevProvider(before.providerId)
      const provider = await db.transaction(async (tx) => {
        const member = await liveMember(tx, actor, true)
        await requireLiveManage(tx, actor)
        const [source] = await tx.select().from(LlmProviderTable).where(and(eq(LlmProviderTable.id, sourceId), eq(LlmProviderTable.organizationId, actor.organization.id))).for("update", { noWait: true }).catch((error: unknown) => {
          if (isMigrationSourceLockConflict(error)) throw new GatewayWriteError(409, "migration_in_progress")
          throw error
        })
        if (!source) throw new GatewayWriteError(409, "migration_source_unavailable")
        const invalid = (message: string) => new GatewayWriteError(400, "migration_requires_configuration", `${message} The source has been kept.`)
        const memberCredentials = await tx.select({ id: LlmProviderMemberCredentialTable.id }).from(LlmProviderMemberCredentialTable).where(eq(LlmProviderMemberCredentialTable.llmProviderId, source.id)).for("update")
        if (source.source !== "models_dev" || source.credentialMode === "per_member" || memberCredentials.length) throw invalid("Only shared models.dev providers can be converted.")
        const npm = readProviderConfigNpm(source.providerConfig)
        if (!isSupportedGatewayNpm(npm) || !trusted || trusted.id !== source.providerId || trusted.npm !== npm) throw invalid("The provider SDK does not match the trusted catalog.")
        if (["@ai-sdk/azure", "@ai-sdk/google-vertex", "@ai-sdk/google-vertex/anthropic", "@ai-sdk/amazon-bedrock", "@ai-sdk/amazon-bedrock/mantle"].includes(npm)) throw invalid("Azure/Vertex/Bedrock needs explicit gateway configuration.")
        const config = nonSecretProviderConfig(source.providerConfig)
        if (JSON.stringify(config) !== JSON.stringify(source.providerConfig) || gatewayConfigurationError(config, {})) throw invalid("Inline secrets or unresolved provider configuration cannot be migrated.")
        const options = typeof config.options === "object" && config.options !== null ? config.options : {}
        const base = "baseURL" in options ? options.baseURL : config.api
        if (base !== undefined) validateGatewaySettings(config, { upstreamBaseUrl: base })
        const models = await tx.select().from(LlmProviderModelTable).where(eq(LlmProviderModelTable.llmProviderId, source.id))
        const access = await tx.select().from(LlmProviderAccessTable).where(eq(LlmProviderAccessTable.llmProviderId, source.id))
        if (!models.length || models.some((model) => !trusted.models.some((entry) => entry.id === model.modelId))) throw invalid("All source models must belong to the provider catalog.")
        if (gatewayModelConfigurationError(config, models.map((model) => model.modelConfig)) || models.some((model) => JSON.stringify(nonSecretProviderConfig(model.modelConfig)) !== JSON.stringify(model.modelConfig))) throw invalid("Source model configuration cannot be migrated safely.")
        const decoded = decodeProviderCredential(source.apiKey)
        const credential = decoded.apiKeys ? { kind: "api_key_map" as const, secret: JSON.stringify(decoded.apiKeys) } : decoded.apiKey ? { kind: "api_key" as const, secret: decoded.apiKey } : null
        if (!credential) throw invalid("A shared credential is required.")
        const [creator] = await tx.select({ id: MemberTable.id }).from(MemberTable).where(and(eq(MemberTable.id, source.createdByOrgMembershipId), eq(MemberTable.organizationId, actor.organization.id), isNull(MemberTable.removedAt)))
        if (!creator || access.some((row) => row.orgMembershipId !== null && row.teamId !== null)) throw invalid("Source audiences or creator are invalid.")
        const now = new Date()
        const provider: GatewayProvider = { id: createDenTypeId("inferenceProvider"), organization_id: actor.organization.id, created_by_org_membership_id: source.createdByOrgMembershipId, provider_id: source.providerId, name: source.name, model_ids: models.map((model) => model.modelId), pinned_model_ids: [], provider_config: { ...config, env: trusted.env }, settings: { migration: { llmProviderId: source.id, runtimeEnvNames: runtimeProviderEnvNames(source) } }, credential_mode: "org", oauth_client_id: null, oauth_client_secret: null, status: "active", created_at: now, updated_at: now }
        await tx.insert(GatewayProviderTable).values(provider)
        await writeGatewayModels(tx, provider, models.map((model) => ({ id: model.modelId, name: model.name, config: model.modelConfig })))
        const matrix = await defaultMatrix(tx, provider, { name: source.name, providerId: source.providerId, modelIds: models.map((model) => model.modelId), credential }, member.id)
        if (!matrix.setId || !matrix.groupId) throw invalid("A shared credential and configured models are required.")
        for (const row of access) await writeGatewayGrant(tx, provider, { modelGroupId: matrix.groupId, credentialSetId: matrix.setId, audience: row.orgMembershipId ? { type: "member", memberId: row.orgMembershipId } : row.teamId ? { type: "team", teamId: row.teamId } : { type: "organization" } })
        await tx.delete(LlmProviderAccessTable).where(eq(LlmProviderAccessTable.llmProviderId, source.id))
        await tx.delete(LlmProviderModelTable).where(eq(LlmProviderModelTable.llmProviderId, source.id))
        await tx.delete(LlmProviderTable).where(eq(LlmProviderTable.id, source.id))
        return provider
      })
      return c.json({ inferenceProvider: await gatewaySummary(provider, actor.currentMember.id, publicBase(c.req.raw), true, { managerDetails: await hasPermission(c, MANAGE), primary: true }) }, 201)
    } catch (error) { return respond(c, error) }
  })
}

const customCreateSchema = gatewayCustomCreateRequestSchema.extend({ memberIds: z.array(denTypeIdSchema("member")).max(500).optional(), teamIds: z.array(denTypeIdSchema("team")).max(500).optional() })
const customDetailsResponse = detailsResponse
const rateLimitedSchema = z.object({ error: z.literal("rate_limited"), retryAfterSeconds: z.number() })
const providerIdSchema = denTypeIdSchema("inferenceProvider")

async function customRateLimit(actor: Actor, prefix: string): Promise<number | null> {
  for (const [key, limit] of [[`${prefix}:member:${actor.currentMember.id}`, 20], [`${prefix}:org:${actor.organization.id}`, 60]] as const) {
    const retryAfterSeconds = await checkRateLimit(key, limit, TEST_CONNECTION_WINDOW_MS, Date.now())
    if (retryAfterSeconds !== null) return retryAfterSeconds
  }
  return null
}

function customBaseUrl(input: string): string {
  const checked = checkCustomBaseUrl(input)
  if (!checked.ok) throw new GatewayWriteError(400, "invalid_base_url", checked.message)
  return checked.baseUrl
}

async function customProvider(database: GatewayTx | typeof db | typeof db.$primary, actor: Actor, id: string, lock = false): Promise<{ provider: GatewayProvider; settings: GatewayCustomProviderSettings; baseUrl: string }> {
  const parsed = providerIdSchema.safeParse(id)
  if (!parsed.success) throw new GatewayWriteError(404, "inference_provider_not_found")
  const provider = await getProvider(database, actor, parsed.data, lock)
  if (!isGatewayCustomProviderId(provider.provider_id)) throw new GatewayWriteError(409, "custom_not_configured", "Only custom OpenAI-compatible providers can be changed here.")
  const settings = readCustomProviderSettings(provider.settings)
  const baseUrl = typeof provider.settings.upstreamBaseUrl === "string" ? provider.settings.upstreamBaseUrl : null
  if (!settings || !baseUrl) throw new GatewayWriteError(409, "custom_settings_invalid", "This provider's saved settings can't be read. Remove it and add it again.")
  return { provider, settings, baseUrl }
}

async function customOrgSet(database: GatewayTx | typeof db | typeof db.$primary, provider: GatewayProvider): Promise<GatewaySet | null> {
  const sets = await database.select().from(GatewayCredentialSetTable).where(eq(GatewayCredentialSetTable.gateway_provider_id, provider.id))
  return sets.filter((set) => set.credential_mode === "org" && set.status === "active").sort((a, b) => a.created_at.getTime() - b.created_at.getTime() || a.id.localeCompare(b.id))[0] ?? null
}

async function customSavedKey(provider: GatewayProvider): Promise<string> {
  const set = await customOrgSet(db, provider)
  const [row] = set ? await db.select().from(GatewayProviderCredentialTable)
    .where(and(eq(GatewayProviderCredentialTable.credential_set_id, set.id), eq(GatewayProviderCredentialTable.subject, "org"), isNull(GatewayProviderCredentialTable.org_membership_id))) : []
  if (!row || row.status !== "active" || row.kind !== "api_key" || !row.secret.trim()) throw new GatewayWriteError(409, "custom_key_missing", "This provider has no saved API key. Enter the key.")
  return row.secret
}

async function customSavedKeyFor(actor: Actor, inferenceProviderId: string, baseUrl: string | null): Promise<{ key: string; baseUrl: string; discoverySource?: GatewayCustomProviderSettings["discoverySource"] }> {
  const saved = await customProvider(db, actor, inferenceProviderId)
  const target = baseUrl ?? saved.baseUrl
  if (!sameCustomOrigin(target, saved.baseUrl)) throw new GatewayWriteError(400, "api_key_required", "Enter the API key again to use a different address.")
  return { key: await customSavedKey(saved.provider), baseUrl: target, discoverySource: saved.settings.discoverySource }
}

function customSettings(baseUrl: string, models: GatewayCustomModel[], discovery: GatewayCustomProviderSettings["discovery"], discoverySource: GatewayCustomProviderSettings["discoverySource"]): Record<string, unknown> {
  if (discoverySource && !customCatalogUrl(baseUrl, discoverySource)) throw new GatewayWriteError(400, "invalid_request", "Use a public HTTPS model list URL or an origin approved by your operator.")
  const custom: GatewayCustomProviderSettings = { version: 1, catalog: models, discovery, ...(discoverySource ? { discoverySource } : {}) }
  return { upstreamBaseUrl: baseUrl, custom }
}

async function writeCustomModels(tx: GatewayTx, provider: GatewayProvider) {
  const catalog = customCatalogProvider(provider)
  if (!catalog) throw new GatewayWriteError(409, "custom_settings_invalid")
  const before = await tx.select().from(GatewayProviderModelTable).where(eq(GatewayProviderModelTable.gateway_provider_id, provider.id))
  const groups = await tx.select().from(GatewayModelGroupTable).where(eq(GatewayModelGroupTable.gateway_provider_id, provider.id))
  const links = groups.length ? await tx.select().from(GatewayModelGroupModelTable).where(inArray(GatewayModelGroupModelTable.model_group_id, groups.map((group) => group.id))) : []
  const fullGroups = groups.filter((group) => before.length > 0 && before.every((row) => links.some((link) => link.model_group_id === group.id && link.gateway_provider_model_id === row.id)))
  const resolved = resolveGatewayCatalog(catalog, provider.model_ids, provider.provider_config, false)
  await writeGatewayModels(tx, provider, resolved.models)
  for (const group of fullGroups) await writeGatewayGroup(tx, provider, { modelIds: resolved.models.map((model) => model.id) }, group.id)
}

function registerCustomProviderRoutes<T extends { Variables: OrgRouteVariables }>(app: Hono<T>) {

  app.post("/v1/inference-providers/custom/discover-models", route("Fetch models from a custom OpenAI-compatible provider", "Lists models from a configured discovery endpoint and JSON field paths (the inference key is sent only to the inference origin), from {baseUrl}/models, or chat services in system.ai from Unity Catalog for a Databricks MLflow gateway, with the provider API key (or, with inferenceProviderId, the saved key of that custom provider, only for its saved address's origin) and returns each model with suggested models.dev-style settings, matched against the models.dev OpenRouter catalog. status is detailed (OpenRouter-style entries), basic (ids only) or unavailable (with a reason). The address must be public HTTPS or approved by the operator. 10-second timeout, 5 MB and 500 models at most. Nothing is stored. Requires the Manage Gateway providers permission and enabled Gateway management; a person must send it, never the agent or an API key. Limited to 20 per member and 60 per organization every ten minutes.", gatewayCustomDiscoverResponseSchema.meta({ ref: "GatewayCustomDiscoverResponse" }), 200, true, { responses: { 429: jsonResponse("Too many requests. Try again later.", rateLimitedSchema) } }), orgMemberRoute(), testConnectionAccess, jsonValidator(gatewayCustomDiscoverRequestSchema), async (c) => {
    try {
      c.header("Cache-Control", "no-store")
      const actor = c.get("organizationContext")
      const input = c.req.valid("json")
      const retryAfterSeconds = await customRateLimit(actor, "gateway-custom-discover")
      if (retryAfterSeconds !== null) {
        c.header("Retry-After", String(retryAfterSeconds))
        return c.json({ error: "rate_limited" as const, retryAfterSeconds }, 429)
      }
      await liveMember(db, actor, false)
      const target = "apiKey" in input
        ? { key: input.apiKey, baseUrl: customBaseUrl(input.baseUrl), discoverySource: undefined }
        : await customSavedKeyFor(actor, input.inferenceProviderId, input.baseUrl === undefined ? null : customBaseUrl(input.baseUrl))
      const result = await discoverCustomProviderModels({ baseUrl: target.baseUrl, apiKey: target.key, discoverySource: input.discoverySource === undefined ? target.discoverySource : input.discoverySource }, {
        loadMatchCatalog: async () => (await getModelsDevProvider("openrouter"))?.models ?? [],
      })
      return c.json(result)
    } catch (error) { return respond(c, error) }
  })

  app.post("/v1/inference-providers/custom/test-connection", route("Test a custom OpenAI-compatible provider before saving it", "Sends one short test prompt through AI Gateway to {baseUrl}/chat/completions with the unsaved API key (or, with inferenceProviderId, the saved key of that custom provider, only for its saved address's origin) and the model settings on screen. Nothing is stored and no usage is recorded. ok=false carries a message for the admin that never contains the key, and step says which setup step the failure belongs to (connection: address or key; model: that model's id or settings; null: try again later). May consume a few tokens on the provider account. Requires the Manage Gateway providers permission and enabled Gateway management; a person must send it, never the agent or an API key. Shares the provider test limit of 20 tests per member and 60 per organization every ten minutes.", gatewayCustomTestResponseSchema.meta({ ref: "GatewayCustomTestResponse" }), 200, true, { responses: { 429: jsonResponse("Too many tests. Try again later.", rateLimitedSchema) } }), orgMemberRoute(), testConnectionAccess, jsonValidator(gatewayCustomTestRequestSchema), async (c) => {
    try {
      c.header("Cache-Control", "no-store")
      const actor = c.get("organizationContext")
      const input = c.req.valid("json")
      const retryAfterSeconds = await customRateLimit(actor, "gateway-provider-test")
      if (retryAfterSeconds !== null) {
        c.header("Retry-After", String(retryAfterSeconds))
        return c.json({ error: "rate_limited" as const, retryAfterSeconds }, 429)
      }
      const baseUrl = customBaseUrl(input.baseUrl)
      await liveMember(db, actor, false)
      const key = input.apiKey ?? (input.inferenceProviderId ? (await customSavedKeyFor(actor, input.inferenceProviderId, baseUrl)).key : null)
      if (!key) throw new GatewayWriteError(400, "credential_required", "Paste a key to test.")
      const signingSecret = env.dbEncryptionKey
      if (!signingSecret) throw new GatewayWriteError(409, "provider_test_unavailable", "Provider tests need DEN_DB_ENCRYPTION_KEY, shared with AI Gateway.")
      const gatewayKey = await ensureMemberGatewayKey({ organizationId: actor.organization.id, memberId: actor.currentMember.id })
      const result = await requestGatewayProviderTest(
        { providerId: GATEWAY_CUSTOM_PROVIDER_ID, model: input.model.id, settings: { upstreamBaseUrl: baseUrl }, credential: { kind: "api_key", secret: key }, customModel: input.model },
        { baseUrl: env.gatewayProxyBaseUrl ?? env.gatewayPublicBaseUrl, key: gatewayKey, signingSecret, organizationId: actor.organization.id, memberId: actor.currentMember.id },
      )
      const response: GatewayCustomTestResponse = result.ok
        ? { ok: true, model: result.model, status: result.status ?? 200, code: null, message: null, step: null }
        : { ok: false, model: result.model, status: result.status, code: result.code ?? "test_failed", message: result.message ?? "The test failed.",
          step: result.code === "gateway_unreachable" ? null : gatewayCustomTestStep({ status: result.status, code: result.code ?? "test_failed" }) }
      return c.json(response)
    } catch (error) { return respond(c, error) }
  })

  app.post("/v1/inference-providers/custom", route("Create custom OpenAI-compatible gateway provider", "Adds an OpenAI-compatible provider to AI Gateway with a name, its API address (public HTTPS or operator-approved; a trailing /chat/completions is removed), one API key and its models (models.dev-shaped settings, usually from discover-models). Creates the provider, an \"All Allowed Models\" group, an organization credential set with the key and grants to allMembers, memberIds and teamIds, and returns management details. Test with custom/test-connection first; this route does not call the provider. The key is write-only. Requires the Manage Gateway providers permission and enabled Gateway management; session callers must recently reauthenticate.", customDetailsResponse, 201, true), orgMemberRoute(), managementWrite, jsonValidator(customCreateSchema), async (c) => {
    try {
      const actor = c.get("organizationContext")
      const input = c.req.valid("json")
      const baseUrl = customBaseUrl(input.baseUrl)
      const now = new Date()
      const discovery = { status: input.discoveryStatus ?? "unavailable" as const, lastFetchedAt: input.discoveryStatus ? now.toISOString() : null, listedModelIds: input.discoveryStatus && input.discoveryStatus !== "unavailable" ? [...new Set(input.listedModelIds ?? [])] : [] }
      const provider: GatewayProvider = { id: createDenTypeId("inferenceProvider"), organization_id: actor.organization.id, created_by_org_membership_id: actor.currentMember.id, provider_id: GATEWAY_CUSTOM_PROVIDER_ID, name: input.name, model_ids: [], pinned_model_ids: [], provider_config: customProviderConfig(input.name), settings: customSettings(baseUrl, input.models, discovery, input.discoverySource ?? undefined), credential_mode: "org", oauth_client_id: null, oauth_client_secret: null, status: "active", created_at: now, updated_at: now }
      validateGatewaySettings(provider.provider_config, { upstreamBaseUrl: baseUrl })
      const catalog = customCatalogProvider(provider)
      if (!catalog) throw new GatewayWriteError(400, "invalid_request", "Check the model settings.")
      const models = resolveGatewayCatalog(catalog, [], provider.provider_config).models
      await db.transaction(async (tx) => {
        const member = await liveMember(tx, actor, true)
        await requireLiveManage(tx, actor)
        await tx.insert(GatewayProviderTable).values(provider)
        await writeGatewayModels(tx, provider, models)
        await defaultMatrix(tx, provider, { name: input.name, providerId: GATEWAY_CUSTOM_PROVIDER_ID, modelIds: [], credential: { kind: "api_key", secret: input.apiKey }, allMembers: input.allMembers, memberIds: input.memberIds, teamIds: input.teamIds }, member.id)
      })
      return c.json({ inferenceProvider: await gatewaySummary(provider, actor.currentMember.id, publicBase(c.req.raw), true, { managerDetails: await hasPermission(c, MANAGE), primary: true }) }, 201)
    } catch (error) { return respond(c, error) }
  })

  app.patch("/v1/inference-providers/:inferenceProviderId/custom", route("Update custom OpenAI-compatible gateway provider", "Changes a custom provider's name, API address, API key or models and returns management details. A new address on another host needs apiKey in the same request, so a saved key is never sent to a host it was not saved for. models replaces the model list: removed models leave every group, new ones join groups that held every model, and access grants are kept. The UI tests address, key and model id changes first; this route does not call the provider. The key is write-only. Requires the Manage Gateway providers permission and enabled Gateway management; session callers must recently reauthenticate.", customDetailsResponse, 200, true), orgMemberRoute(), managementWrite, paramValidator(paramsSchema), jsonValidator(gatewayCustomUpdateRequestSchema), async (c) => {
    try {
      const actor = c.get("organizationContext")
      const input = c.req.valid("json")
      const baseUrl = input.baseUrl === undefined ? null : customBaseUrl(input.baseUrl)
      const provider = await providerTransaction(c, async (tx, existing) => {
        const current = await customProvider(tx, actor, existing.id, true)
        if (baseUrl && input.apiKey === undefined && !sameCustomOrigin(baseUrl, current.baseUrl)) {
          throw new GatewayWriteError(400, "api_key_required", "Enter the API key again to use an address on another host.")
        }
        const now = new Date()
        const name = input.name ?? existing.name
        const models = input.models ?? current.settings.catalog
        const discovery = input.discoveryStatus
          ? { status: input.discoveryStatus, lastFetchedAt: now.toISOString(), listedModelIds: input.discoveryStatus === "unavailable" ? current.settings.discovery.listedModelIds : [...new Set(input.listedModelIds ?? [])] }
          : current.settings.discovery
        const modelIds = new Set(models.map((model) => model.id))
        const updated: GatewayProvider = {
          ...existing, name, provider_config: customProviderConfig(name),
          settings: { ...existing.settings, ...customSettings(baseUrl ?? current.baseUrl, models, discovery, input.discoverySource === undefined ? current.settings.discoverySource : input.discoverySource ?? undefined) },
          model_ids: input.models ? [] : existing.model_ids,
          pinned_model_ids: (existing.pinned_model_ids ?? []).filter((id) => modelIds.has(id)),
          updated_at: now,
        }
        validateGatewaySettings(updated.provider_config, { upstreamBaseUrl: baseUrl ?? current.baseUrl })
        await tx.update(GatewayProviderTable).set({ name: updated.name, provider_config: updated.provider_config, settings: updated.settings, model_ids: updated.model_ids, pinned_model_ids: updated.pinned_model_ids, updated_at: now }).where(eq(GatewayProviderTable.id, updated.id))
        if (input.models) await writeCustomModels(tx, updated)
        if (input.apiKey !== undefined) {
          const set = await customOrgSet(tx, updated)
          const credential = { kind: "api_key" as const, secret: input.apiKey }
          if (set) await writeGatewaySet(tx, updated, { credential }, set.id)
          else await writeGatewaySet(tx, updated, { name: "Default credentials", credentialMode: "org", credential }, { createdByOrgMembershipId: actor.currentMember.id })
        }
        return updated
      })
      return c.json({ inferenceProvider: await gatewaySummary(provider, actor.currentMember.id, publicBase(c.req.raw), true, { managerDetails: await hasPermission(c, MANAGE), primary: true }) })
    } catch (error) { return respond(c, error) }
  })
}
