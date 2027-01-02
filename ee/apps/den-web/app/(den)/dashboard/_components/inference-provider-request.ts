import { gatewayTrueFoundryModelPricingSchema, gatewayTrueFoundryOpenWorkLimitsSchema } from "@openwork/types/den/gateway";
import { BUDGET_AUTHORITIES } from "@openwork/types/den/inference";
import { isSupportedGatewayNpm, MICROSOFT_FOUNDRY_PROVIDER_ID } from "@openwork-ee/gateway-catalog";
import { AWS_EXTERNAL_ID_PATTERN, bedrockGuardrailSettingsError, gatewayMemberSignInMethod, gatewayModelConfigurationError } from "@openwork/types/den/inference";
import type {
  GatewayAwsSsoSettings,
  GatewayMemberSignInMethod,
  InferenceProviderCredentialKind,
  InferenceProviderCredentialMode,
  InferenceProviderStatus,
} from "@openwork/types/den/inference";
import type {
  GatewayAccessGrant,
  GatewayAccessGrantWrite,
  GatewayAuthorizationRequest,
  GatewayCredentialSet,
  GatewayCredentialSetWrite,
  GatewayLiteLlmStatus,
  GatewayModelGroup,
  GatewayModelGroupPatch,
  GatewayModelGroupWrite,
  GatewayTrueFoundryStatus,
  GatewayUsableModel,
} from "@openwork/types/den/gateway";
import { gatewayCustomProviderStatusSchema, type GatewayCustomProviderStatus } from "@openwork/types/den/gateway-custom-providers";
import { GATEWAY_LITELLM_SIGN_IN_OUTCOMES, GATEWAY_LITELLM_SIGN_IN_STEPS } from "@openwork/types/den/gateway-litellm-sign-in";
import { z } from "zod";

export type InferenceCredentialStatus = "ready" | "member_auth_required" | "org_credential_missing";

export type DenInferenceProviderCredential = {
  credentialSetId: string | null;
  subject: string;
  orgMembershipId: string | null;
  memberName: string | null;
  memberEmail: string | null;
  kind: InferenceProviderCredentialKind;
  status: string;
  expiresAt: string | null;
  externalId?: string;
};

export type DenInferenceProvider = {
  id: string;
  providerId: string;
  name: string;
  credentialMode: InferenceProviderCredentialMode;
  status: InferenceProviderStatus;
  updatedAt: string | null;
  providerConfig: Record<string, unknown>;
  modelIds: string[] | null;
  catalogWarning: string | null;
  settings: Record<string, string>;
  models: Array<{ id: string; name: string; config: Record<string, unknown> } & Partial<Pick<GatewayUsableModel, "upstreamModelId" | "modelGroupId" | "modelGroupName" | "credentialSetId" | "credentialSetName">>>;
  credentialStatus: InferenceCredentialStatus;
  access: { allMembers: boolean; memberIds: string[]; teamIds: string[] } | null;
  credentials: DenInferenceProviderCredential[] | null;
  oauthClientId: string | null;
  hasOauthClientSecret: boolean;
  oauthCallbackUrl: string | null;
  modelGroups: GatewayModelGroup[] | null;
  credentialSets: GatewayCredentialSet[] | null;
  accessGrants: GatewayAccessGrant[] | null;
  authorizationRequests: GatewayAuthorizationRequest[];
  litellm: GatewayLiteLlmStatus | null;
  truefoundry: GatewayTrueFoundryStatus | null;
  custom: GatewayCustomProviderStatus | null;
};

export type DenInferenceProviderDetails = DenInferenceProvider & {
  catalogModels: Array<{ id: string; name: string; config: Record<string, unknown> }>;
  modelGroups: GatewayModelGroup[];
  credentialSets: GatewayCredentialSet[];
  accessGrants: GatewayAccessGrant[];
};

const resourceStatusSchema = z.enum(["active", "disabled"]);
const modelGroupSchema: z.ZodType<GatewayModelGroup> = z.object({
  id: z.string(), name: z.string(), description: z.string().nullable(),
  status: resourceStatusSchema, modelIds: z.array(z.string()),
});
const credentialSetSchema: z.ZodType<GatewayCredentialSet> = z.object({
  problem: z.enum(["key_rejected", "out_of_credit", "sign_in_required"]).optional(),
  id: z.string(), name: z.string(), credentialMode: z.enum(["org", "member"]),
  status: resourceStatusSchema, configured: z.boolean(),
  credentialStatus: z.enum(["ready", "member_auth_required", "org_credential_missing"]),
  oauthClientId: z.string().nullable().optional(), hasOauthClientSecret: z.boolean().optional(),
  oauthTenantId: z.string().nullable().optional(),
  awsSso: z.object({ startUrl: z.string(), region: z.string(), accountId: z.string(), roleName: z.string() }).nullable().optional(),
  createdAt: z.string().optional(),
  createdBy: z.object({ id: z.string(), name: z.string().nullable(), email: z.string().nullable() }).nullable().optional(),
});
const accessGrantSchema: z.ZodType<GatewayAccessGrant> = z.object({
  id: z.string(), modelGroupId: z.string(), credentialSetId: z.string(),
  audience: z.discriminatedUnion("type", [
    z.object({ type: z.literal("organization") }),
    z.object({ type: z.literal("team"), teamId: z.string() }),
    z.object({ type: z.literal("member"), memberId: z.string() }),
  ]),
});
const liteLlmStatusSchema: z.ZodType<GatewayLiteLlmStatus> = z.object({
  mode: z.enum(["org", "member"]),
  keySource: z.enum(["personal", "issued", "entra", "oidc"]).nullable().catch(null),
  issueStrategy: z.enum(["per_team", "mirror"]).nullable().catch(null),
  mirrorFallback: z.enum(["per_team", "error"]).nullable().catch(null),
  issuedMemberCount: z.number().catch(0),
  attentionCount: z.number().catch(0),
  attention: z.array(z.object({ memberId: z.string(), name: z.string().nullable(), email: z.string().nullable(), reason: z.enum(["not_in_litellm", "no_key_to_mirror", "no_models", "error"]) })).catch([]),
  baseUrl: z.string().nullable(), spendTracking: z.boolean(), hasSyncKey: z.boolean(),
  lastSyncedAt: z.string().nullable(), lastSyncError: z.string().nullable(),
  modelCount: z.number(), teamCount: z.number(), connectedMemberCount: z.number(),
  entraScope: z.string().optional().catch(undefined),
  oidcIssuer: z.string().optional().catch(undefined),
  oidcScope: z.string().optional().catch(undefined),
  signInCheck: z.object({
    at: z.string(), memberId: z.string(), memberName: z.string().nullable(),
    outcome: z.enum(GATEWAY_LITELLM_SIGN_IN_OUTCOMES), step: z.enum(GATEWAY_LITELLM_SIGN_IN_STEPS).nullable(),
    code: z.string().nullable(), httpStatus: z.number().nullable(),
  }).nullable().optional().catch(null),
});
const trueFoundryStatusSchema: z.ZodType<GatewayTrueFoundryStatus> = z.object({
  controlPlaneUrl: z.string().nullable(), gatewayBaseUrl: z.string().nullable(),
  createMissingUsers: z.boolean().catch(false), trackUsageCosts: z.boolean().catch(false), hasAdminKey: z.boolean(),
  budgetAuthority: z.enum(BUDGET_AUTHORITIES).default("openwork"),
  activeOpenWorkLimits: gatewayTrueFoundryOpenWorkLimitsSchema.default({ provider: false, organization: false }),
  pricingCoverage: z.array(gatewayTrueFoundryModelPricingSchema).optional(),
  lastSyncedAt: z.string().nullable(), lastSyncError: z.string().nullable(), discoveryWarning: z.string().nullable().optional(),
  modelCount: z.number(),
  availableModels: z.array(z.object({ id: z.string(), name: z.string() })).catch([]),
  selectedModelIds: z.array(z.string()).nullable().catch(null),
  activeMemberCount: z.number().catch(0), createdUserCount: z.number().catch(0), attentionCount: z.number().catch(0),
  attention: z.array(z.object({ memberId: z.string(), name: z.string().nullable(), email: z.string().nullable(), reason: z.enum(["not_in_truefoundry", "user_inactive", "token_limit", "no_models", "error"]), message: z.string().nullable() })).catch([]),
});
const authorizationRequestSchema: z.ZodType<GatewayAuthorizationRequest> = z.object({
  credentialSetId: z.string(), name: z.string(), authUrl: z.string(),
});

export { isSupportedGatewayNpm };

export function isGoogleVertexNpm(npm: string | null): boolean {
  return npm === "@ai-sdk/google-vertex" || npm === "@ai-sdk/google-vertex/anthropic";
}

export function getNewInferenceProviderSettings(npm: string | null): Record<string, string> {
  return isGoogleVertexNpm(npm) ? { location: "global", googleScope: "vertex-ai" } : {};
}

export function isAzureNpm(npm: string | null): boolean {
  return npm === "@ai-sdk/azure";
}

export function isAmazonBedrockNpm(npm: string | null): boolean {
  return npm === "@ai-sdk/amazon-bedrock" || npm === "@ai-sdk/amazon-bedrock/mantle";
}

export { MICROSOFT_FOUNDRY_PROVIDER_ID };

export function isMicrosoftFoundryProvider(providerId: string | null): boolean {
  return providerId === MICROSOFT_FOUNDRY_PROVIDER_ID;
}

export function isGatewayOnlyNpm(npm: string | null, providerId: string | null = null): boolean {
  return npm === "@ai-sdk/amazon-bedrock/mantle" || isMicrosoftFoundryProvider(providerId);
}

export function isAwsRegion(value: string): boolean {
  return value.length <= 32 && /^[a-z]{2}(?:-[a-z]+)+-\d{1,2}$/.test(value);
}

export type AwsKeysInput = { accessKeyId: string; secretAccessKey: string; sessionToken: string };

export function getAwsKeysError(keys: AwsKeysInput): string | null {
  const accessKeyId = keys.accessKeyId.trim();
  const secretAccessKey = keys.secretAccessKey.trim();
  if (!accessKeyId && !secretAccessKey && !keys.sessionToken.trim()) return null;
  if (!accessKeyId || !secretAccessKey) return "Enter both the AWS access key ID and secret access key.";
  if (/\s/.test(accessKeyId) || /\s/.test(secretAccessKey)) return "AWS access keys cannot contain spaces.";
  return null;
}

export function getMemberSignInMethod(providerId: string): GatewayMemberSignInMethod | null {
  return gatewayMemberSignInMethod(providerId);
}

export function supportsMemberCredentialMode(providerId: string): boolean {
  return getMemberSignInMethod(providerId) !== null;
}

export function getMemberSignInBrand(method: GatewayMemberSignInMethod): string {
  return method === "google" ? "Google" : method === "microsoft" ? "Microsoft" : method === "oidc" ? "Company SSO" : "AWS";
}

export const MEMBER_SIGN_IN_DOC_URLS: Record<GatewayMemberSignInMethod, string> = {
  google: "https://openworklabs.com/docs/ai-gateway/google-agent-platform",
  aws_sso: "https://openworklabs.com/docs/ai-gateway/amazon-bedrock",
  microsoft: "https://openworklabs.com/docs/ai-gateway/microsoft-foundry",
  oidc: "https://openworklabs.com/docs/ai-gateway/litellm-company-sso",
};

export type AwsSsoInput = GatewayAwsSsoSettings;
export const EMPTY_AWS_SSO: AwsSsoInput = { startUrl: "", region: "", accountId: "", roleName: "" };

export function getAwsSsoError(input: AwsSsoInput): string | null {
  let url: URL | null = null;
  try { url = new URL(input.startUrl.trim()); } catch { url = null; }
  if (!url || url.protocol !== "https:" || url.search || url.hash || !/\.(?:awsapps\.com|app\.aws)$/i.test(url.hostname)) {
    return "Enter the AWS access portal URL, for example https://d-xxxxxxxxxx.awsapps.com/start.";
  }
  if (!isAwsRegion(input.region.trim())) return "Enter the IAM Identity Center region, for example us-east-1.";
  if (!/^\d{12}$/.test(input.accountId.trim())) return "Enter the 12-digit AWS account ID where Bedrock is enabled.";
  if (!/^[\w+=,.@-]{1,32}$/.test(input.roleName.trim())) return "Enter the permission set name, for example BedrockInference.";
  return null;
}

export function trimAwsSso(input: AwsSsoInput): AwsSsoInput {
  return { startUrl: input.startUrl.trim(), region: input.region.trim(), accountId: input.accountId.trim(), roleName: input.roleName.trim() };
}

export function isMicrosoftTenantId(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.trim());
}

export function getOauthCallbackPath() {
  return "/v1/inference-providers/oauth/callback";
}

export function getRequiredSettingKeys(npm: string | null, providerId: string | null = null): string[] {
  if (isMicrosoftFoundryProvider(providerId)) return ["resourceName"];
  if (isGoogleVertexNpm(npm)) return ["project", "location"];
  if (isAzureNpm(npm)) return ["resourceName"];
  if (isAmazonBedrockNpm(npm)) return ["region"];
  return [];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asStringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

function asJsonRecord(value: unknown): Record<string, unknown> {
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      return isRecord(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
  return isRecord(value) ? value : {};
}

function asCredentialMode(value: unknown): InferenceProviderCredentialMode | null {
  return value === "org" || value === "member" ? value : null;
}

function asStatus(value: unknown): InferenceProviderStatus | null {
  return value === "active" || value === "disabled" ? value : null;
}

function asCredentialStatus(value: unknown): InferenceCredentialStatus {
  return value === "ready" || value === "member_auth_required" ? value : "org_credential_missing";
}

function asCredentialKind(value: unknown): InferenceProviderCredentialKind | null {
  return value === "aws_assume_role" || value === "gcp_workload_identity" || value === "api_key" || value === "api_key_map" || value === "aws_keys" || value === "gcp_service_account"
    || value === "oauth_google" || value === "oauth_azure" || value === "aws_sso"
    ? value
    : null;
}

function asCredential(value: unknown): DenInferenceProviderCredential | null {
  if (!isRecord(value)) return null;
  const subject = asString(value.subject);
  const kind = asCredentialKind(value.kind);
  const status = asString(value.status);
  if (!subject || !kind || !status) return null;
  return {
    subject,
    credentialSetId: asString(value.credentialSetId),
    orgMembershipId: asString(value.orgMembershipId),
    memberName: asString(value.memberName),
    memberEmail: asString(value.memberEmail),
    kind,
    status,
    expiresAt: asString(value.expiresAt),
    ...(typeof value.externalId === "string" ? { externalId: value.externalId } : {}),
  };
}

function readCustomStatus(value: unknown): GatewayCustomProviderStatus | null {
  if (value === undefined || value === null) return null;
  const parsed = gatewayCustomProviderStatusSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function asInferenceProvider(value: unknown): DenInferenceProvider | null {
  if (!isRecord(value)) return null;
  const id = asString(value.id);
  const providerId = asString(value.providerId);
  const name = asString(value.name);
  const credentialMode = asCredentialMode(value.credentialMode);
  const status = asStatus(value.status);
  if (!id || !providerId || !name || !credentialMode || !status) return null;

  const settings = Object.fromEntries(
    Object.entries(asJsonRecord(value.settings)).flatMap(([key, entry]) =>
      typeof entry === "string" ? [[key, entry] as const] : [],
    ),
  );

  return {
    id,
    providerId,
    name,
    credentialMode,
    status,
    updatedAt: asString(value.updatedAt),
    providerConfig: asJsonRecord(value.providerConfig),
    modelIds: value.modelIds === undefined ? null : z.array(z.string()).parse(value.modelIds),
    catalogWarning: asString(value.catalogWarning),
    settings,
    models: Array.isArray(value.models)
      ? value.models.flatMap((model) => {
          if (!isRecord(model)) return [];
          const modelId = asString(model.id);
          const modelName = asString(model.name);
          return modelId && modelName ? [{
            id: modelId, name: modelName, config: asJsonRecord(model.config),
            upstreamModelId: asString(model.upstreamModelId) ?? undefined,
            modelGroupId: asString(model.modelGroupId) ?? undefined,
            modelGroupName: asString(model.modelGroupName) ?? undefined,
            credentialSetId: asString(model.credentialSetId) ?? undefined,
            credentialSetName: asString(model.credentialSetName) ?? undefined,
          }] : [];
        })
      : [],
    credentialStatus: asCredentialStatus(value.credentialStatus),
    access: isRecord(value.access)
      ? {
          allMembers: value.access.allMembers === true,
          memberIds: asStringList(value.access.memberIds),
          teamIds: asStringList(value.access.teamIds),
        }
      : null,
    credentials: Array.isArray(value.credentials)
      ? value.credentials.map(asCredential).filter((entry): entry is DenInferenceProviderCredential => entry !== null)
      : null,
    oauthClientId: asString(value.oauthClientId),
    hasOauthClientSecret: value.hasOauthClientSecret === true,
    oauthCallbackUrl: asString(value.oauthCallbackUrl),
    modelGroups: value.modelGroups === undefined ? null : z.array(modelGroupSchema).parse(value.modelGroups),
    credentialSets: value.credentialSets === undefined ? null : z.array(credentialSetSchema).parse(value.credentialSets),
    accessGrants: value.accessGrants === undefined ? null : z.array(accessGrantSchema).parse(value.accessGrants),
    authorizationRequests: value.authorizationRequests === undefined ? [] : z.array(authorizationRequestSchema).parse(value.authorizationRequests),
    litellm: value.litellm === undefined ? null : liteLlmStatusSchema.parse(value.litellm),
    truefoundry: value.truefoundry === undefined ? null : trueFoundryStatusSchema.parse(value.truefoundry),
    custom: readCustomStatus(value.custom),
  };
}

export function readInferenceProviderFromPayload(payload: unknown): DenInferenceProvider | null {
  return isRecord(payload) ? asInferenceProvider(payload.inferenceProvider) : null;
}

export function readInferenceProviderDetails(payload: unknown, catalogPayload: unknown): DenInferenceProviderDetails | null {
  const provider = readInferenceProviderFromPayload(payload);
  if (!provider?.modelGroups || !provider.credentialSets || !provider.accessGrants) return null;
  const catalog = z.object({ catalogWarning: z.string().optional(), models: z.array(z.object({ id: z.string(), name: z.string(), config: z.record(z.string(), z.unknown()) })) }).parse(catalogPayload);
  return { ...provider, catalogWarning: provider.catalogWarning ?? catalog.catalogWarning ?? null, catalogModels: catalog.models, modelGroups: provider.modelGroups, credentialSets: provider.credentialSets, accessGrants: provider.accessGrants };
}

export function readInferenceProvidersFromPayload(payload: unknown): DenInferenceProvider[] {
  return isRecord(payload) && Array.isArray(payload.inferenceProviders)
    ? payload.inferenceProviders.map(asInferenceProvider).filter((entry): entry is DenInferenceProvider => entry !== null)
    : [];
}

export function getCredentialModeLabel(mode: InferenceProviderCredentialMode) {
  return mode === "member" ? "Each member signs in" : "Organization key";
}

export function getCredentialStatusLabel(provider: Pick<DenInferenceProvider, "credentialMode" | "credentialStatus">) {
  if (provider.credentialMode === "member") return "Members authorize individually";
  return provider.credentialStatus === "ready" ? "Ready" : "Org credential missing";
}

export function getCredentialStatusTone(
  provider: Pick<DenInferenceProvider, "credentialMode" | "credentialStatus">,
): "success" | "warning" | "info" {
  if (provider.credentialMode === "member") return "info";
  return provider.credentialStatus === "ready" ? "success" : "warning";
}

export function getCredentialKindLabel(kind: InferenceProviderCredentialKind) {
  switch (kind) {
    case "api_key":
      return "API key";
    case "api_key_map":
      return "API keys (per env)";
    case "aws_assume_role":
      return "Cross-account IAM role";
    case "gcp_workload_identity":
      return "Workload identity federation";
    case "gcp_service_account":
      return "Google service account";
    case "aws_keys":
      return "AWS keys";
    case "oauth_google":
      return "Google OAuth";
    case "oauth_azure":
      return "Microsoft sign-in";
    case "aws_sso":
      return "AWS sign-in";
  }
}

export function getProviderStatusLabel(status: InferenceProviderStatus) {
  return status === "active" ? "Active" : "Disabled";
}

export const GATEWAY_PAGE_DESCRIPTION =
  "Your organization's provider keys stay on the server. People pick models in the app; you decide who can use which ones.";

export type GatewayAudienceNames = {
  organization: string | null;
  teamName: (teamId: string) => string | undefined;
  memberName: (memberId: string) => string | undefined;
};

export function describeGatewayAccess(
  provider: Pick<DenInferenceProvider, "accessGrants">,
  names: GatewayAudienceNames,
): string {
  const { allMembers, teamIds, memberIds } = accessFromGrants(provider.accessGrants);
  if (allMembers) return names.organization ? `Everyone in ${names.organization}` : "Everyone";
  const labels = [
    ...teamIds.map((id) => names.teamName(id) ?? "A team"),
    ...memberIds.map((id) => names.memberName(id) ?? "A person"),
  ];
  return labels.length ? labels.join(", ") : "No one has access yet";
}

export function accessFromGrants(grants: GatewayAccessGrant[] | null | undefined): {
  allMembers: boolean;
  memberIds: string[];
  teamIds: string[];
} {
  const list = grants ?? [];
  return {
    allMembers: list.some((grant) => grant.audience.type === "organization"),
    teamIds: list.flatMap((grant) => (grant.audience.type === "team" ? [grant.audience.teamId] : [])),
    memberIds: list.flatMap((grant) => (grant.audience.type === "member" ? [grant.audience.memberId] : [])),
  };
}

export function filterSupportedGatewayCatalogModels<T extends { config: Record<string, unknown> }>(
  providerConfig: Record<string, unknown>,
  models: readonly T[],
): T[] {
  return models.filter((model) => gatewayModelConfigurationError(providerConfig, [model.config]) === null);
}

export type GatewayResourceWrite =
  | { resource: "model-groups"; body: GatewayModelGroupWrite | GatewayModelGroupPatch }
  | { resource: "credential-sets"; body: GatewayCredentialSetWrite | Pick<GatewayCredentialSetWrite, "credential" | "apiKeys"> }
  | { resource: "access-grants"; body: GatewayAccessGrantWrite };

export function replacementKeyRequest(input: Pick<GatewayCredentialSetWrite, "credential" | "apiKeys">): GatewayResourceWrite {
  if (input.credential?.secret.trim()) {
    return { resource: "credential-sets", body: { credential: { kind: input.credential.kind, secret: input.credential.secret.trim() } } };
  }
  if (input.apiKeys && Object.values(input.apiKeys).some(value => value.trim())) {
    return { resource: "credential-sets", body: { apiKeys: input.apiKeys } };
  }
  throw new Error("Enter the new key.");
}

const savedResourceKeys = {
  "model-groups": "modelGroup",
  "credential-sets": "credentialSet",
  "access-grants": "accessGrant",
};

export function readSavedGatewayResourceId(resource: GatewayResourceWrite["resource"], payload: unknown): string | null {
  const saved = isRecord(payload) ? payload[savedResourceKeys[resource]] : null;
  return isRecord(saved) ? asString(saved.id) : null;
}

export function readIssuedAwsExternalId(payload: unknown): string | null {
  const externalId = isRecord(payload) ? asString(payload.externalId) : null;
  return externalId && AWS_EXTERNAL_ID_PATTERN.test(externalId) ? externalId : null;
}

export type InferenceProviderFormInput = {
  name: string;
  providerId: string;
  modelIds: string[];
  credentialMode: InferenceProviderCredentialMode;
  status: InferenceProviderStatus;
  settings: Record<string, string>;
  previousSettings?: Record<string, string>;
  envNames: string[];
  apiKey: string;
  apiKeyValues: Record<string, string>;
  serviceAccountJson: string;
  federation?: { kind: "aws_assume_role" | "gcp_workload_identity"; target: string; externalId?: string };
  awsKeys?: AwsKeysInput;
  reuseCredentialFrom?: string | null;
  oauthClientId: string;
  oauthClientSecret: string;
  oauthTenantId?: string;
  awsSso?: AwsSsoInput;
  access: { allMembers: boolean; memberIds: string[]; teamIds: string[] };
};

export type InferenceProviderRequestBody = {
  name: string;
  providerId: string;
  modelIds: string[];
  credentialMode: InferenceProviderCredentialMode;
  status: InferenceProviderStatus;
  settings?: Record<string, string>;
  credential?: { kind: InferenceProviderCredentialKind; secret: string };
  apiKeys?: Record<string, string>;
  reuseCredentialFrom?: string;
  oauthClientId?: string;
  oauthClientSecret?: string;
  oauthTenantId?: string;
  awsSso?: AwsSsoInput;
  allMembers: boolean;
  memberIds: string[];
  teamIds: string[];
};

export function bedrockGuardrailPatch(settings: Record<string, string>, previous: Record<string, string>, enabled: boolean): { guardrailIdentifier: string; guardrailVersion: string } | undefined {
  if (!enabled) return undefined;
  const guardrailIdentifier = (settings.guardrailIdentifier ?? "").trim();
  const guardrailVersion = (settings.guardrailVersion ?? "").trim();
  if (guardrailIdentifier === (previous.guardrailIdentifier ?? "") && guardrailVersion === (previous.guardrailVersion ?? "")) return undefined;
  return { guardrailIdentifier, guardrailVersion };
}

export function googleScopePatch(settings: Record<string, string>, savedScope: string): { googleScope: "vertex-ai" | "cloud-platform" } | undefined {
  const googleScope = settings.googleScope;
  if ((googleScope !== "vertex-ai" && googleScope !== "cloud-platform") || googleScope === savedScope) return undefined;
  return { googleScope };
}

function trimmedSettings(settings: Record<string, string>) {
  return Object.fromEntries(
    Object.entries(settings).flatMap(([key, value]) => {
      const trimmed = value.trim();
      return trimmed ? [[key, trimmed] as const] : [];
    }),
  );
}

export function buildInferenceProviderRequestBody(input: InferenceProviderFormInput): InferenceProviderRequestBody {
  const body: InferenceProviderRequestBody = {
    name: input.name.trim(),
    providerId: input.providerId,
    modelIds: [...new Set(input.modelIds)],
    credentialMode: input.credentialMode,
    status: input.status,
    settings: trimmedSettings(input.settings),
    allMembers: input.access.allMembers,
    memberIds: input.access.allMembers ? [] : [...new Set(input.access.memberIds)],
    teamIds: input.access.allMembers ? [] : [...new Set(input.access.teamIds)],
  };
  if (input.previousSettings && JSON.stringify(trimmedSettings(input.settings)) === JSON.stringify(trimmedSettings(input.previousSettings))) {
    delete body.settings;
  }

  if (input.credentialMode === "member") {
    const method = gatewayMemberSignInMethod(input.providerId);
    if (method === "aws_sso") {
      if (input.awsSso) body.awsSso = trimAwsSso(input.awsSso);
      return body;
    }
    body.oauthClientId = input.oauthClientId.trim();
    const oauthClientSecret = input.oauthClientSecret.trim();
    if (oauthClientSecret) {
      body.oauthClientSecret = oauthClientSecret;
    }
    if (method === "microsoft" && input.oauthTenantId !== undefined) body.oauthTenantId = input.oauthTenantId.trim().toLowerCase();
    return body;
  }

  if (input.federation) {
    const { kind, target, externalId } = input.federation;
    if (target.trim()) body.credential = { kind, secret: JSON.stringify(kind === "aws_assume_role" ? { roleArn: target.trim(), externalId } : { serviceAccountEmail: target.trim() }) };
    return body;
  }
  const serviceAccountJson = input.serviceAccountJson.trim();
  if (serviceAccountJson) {
    body.credential = { kind: "gcp_service_account", secret: serviceAccountJson };
    return body;
  }

  if (input.reuseCredentialFrom) {
    body.reuseCredentialFrom = input.reuseCredentialFrom;
    return body;
  }

  if (input.awsKeys) {
    const accessKeyId = input.awsKeys.accessKeyId.trim();
    const secretAccessKey = input.awsKeys.secretAccessKey.trim();
    const sessionToken = input.awsKeys.sessionToken.trim();
    if (accessKeyId && secretAccessKey) {
      body.credential = { kind: "aws_keys", secret: JSON.stringify({ accessKeyId, secretAccessKey, ...(sessionToken ? { sessionToken } : {}) }) };
    }
    return body;
  }

  if (input.envNames.length > 1) {
    const entries = input.envNames
      .map((envName) => [envName, (input.apiKeyValues[envName] ?? "").trim()] as const)
      .filter(([, value]) => value.length > 0);
    if (entries.length > 0) {
      body.apiKeys = Object.fromEntries(entries);
    }
    return body;
  }

  const apiKey = input.apiKey.trim();
  if (apiKey) {
    body.credential = { kind: "api_key", secret: apiKey };
  }
  return body;
}

type MatrixSyncInput = {
  provider: Pick<DenInferenceProviderDetails, "id" | "modelGroups" | "credentialSets" | "accessGrants">;
  allowAllModels: boolean;
  modelIds: string[];
  credentialMode: InferenceProviderCredentialMode;
  credentialBody: Pick<InferenceProviderRequestBody, "credential" | "apiKeys" | "oauthClientId" | "oauthClientSecret" | "oauthTenantId" | "awsSso">;
  access: InferenceProviderFormInput["access"];
  saveResource: (id: string | null, input: GatewayResourceWrite) => Promise<string>;
  deleteResource: (resource: "access-grants", id: string) => Promise<void>;
};

export async function syncInferenceProviderMatrix({
  provider, allowAllModels, modelIds, credentialMode, credentialBody, access, saveResource, deleteResource,
}: MatrixSyncInput): Promise<void> {
  type Audience = GatewayAccessGrantWrite["audience"];
  const desired: Audience[] = [
    ...[...new Set(access.teamIds)].map((teamId): Audience => ({ type: "team", teamId })),
    ...[...new Set(access.memberIds)].map((memberId): Audience => ({ type: "member", memberId })),
  ];
  if (access.allMembers) desired.unshift({ type: "organization" });

  const existingGroup = provider.modelGroups[0] ?? null;
  let groupId = existingGroup?.id ?? null;
  if (allowAllModels || modelIds.length > 0) {
    const groupDetails: Pick<GatewayModelGroupWrite, "name" | "description" | "status"> = {
      name: existingGroup?.name ?? "All Allowed Models",
      description: existingGroup?.description ?? null,
      status: "active",
    };
    const body: GatewayModelGroupWrite = allowAllModels
      ? { ...groupDetails, allModels: true }
      : { ...groupDetails, modelIds: [...new Set(modelIds)] };
    groupId = await saveResource(groupId, { resource: "model-groups", body });
  }
  if (!groupId && desired.length > 0) {
    throw new Error("Could not save the provider's model group before granting access.");
  }

  const existingSet = provider.credentialSets[0] ?? null;
  let setId = existingSet?.id ?? null;
  const { credential, apiKeys, oauthClientId, oauthClientSecret, oauthTenantId, awsSso } = credentialBody;
  const hasCredentialWrite = Boolean(credential || apiKeys || credentialMode === "member" || (existingSet && existingSet.credentialMode !== credentialMode));
  if (hasCredentialWrite) {
    const body: GatewayCredentialSetWrite = {
      name: existingSet?.name ?? "Default credentials",
      credentialMode,
      status: "active",
      ...(credential ? { credential } : {}),
      ...(apiKeys ? { apiKeys } : {}),
      ...(oauthClientId !== undefined ? { oauthClientId } : {}),
      ...(oauthClientSecret !== undefined ? { oauthClientSecret } : {}),
      ...(oauthTenantId !== undefined ? { oauthTenantId } : {}),
      ...(awsSso !== undefined ? { awsSso } : {}),
    };
    setId = await saveResource(setId, { resource: "credential-sets", body });
  }
  if (!setId) {
    if (desired.length > 0) throw new Error("Paste a key or configure sign-in before sharing these models.");
    return;
  }
  if (!groupId) return;

  const key = (audience: Audience) => audience.type === "organization" ? "organization"
    : audience.type === "team" ? `team:${audience.teamId}` : `member:${audience.memberId}`;
  const existing = provider.accessGrants.filter((grant) => grant.modelGroupId === groupId && grant.credentialSetId === setId);
  const desiredKeys = new Set(desired.map(key));
  const existingKeys = new Set(existing.map((grant) => key(grant.audience)));
  for (const grant of existing) {
    if (!desiredKeys.has(key(grant.audience))) await deleteResource("access-grants", grant.id);
  }
  for (const audience of desired) {
    if (!existingKeys.has(key(audience))) {
      await saveResource(null, { resource: "access-grants", body: { audience, modelGroupId: groupId, credentialSetId: setId } });
    }
  }
}

export function validateInferenceProviderForm(input: {
  npm: string | null;
  name: string;
  providerId: string;
  modelIds: string[];
  settings: Record<string, string>;
  serviceAccountJson: string;
  federation?: { kind: "aws_assume_role" | "gcp_workload_identity"; target: string; externalId?: string };
  credentialMode: InferenceProviderCredentialMode;
  oauthClientId: string;
  oauthClientSecret: string;
  hasOauthClientSecret: boolean;
  awsKeys?: AwsKeysInput;
  oauthTenantId?: string;
  awsSso?: AwsSsoInput;
}): string | null {
  if (!input.providerId) return "Select a provider.";
  if (!isSupportedGatewayNpm(input.npm)) {
    return "This provider cannot be routed through the OpenWork gateway yet. Pick another provider, or add it under Bring your Own Keys.";
  }
  if (!input.name.trim()) return "Give the provider a name.";
  if (input.modelIds.length === 0) return "Select at least one model.";
  for (const key of getRequiredSettingKeys(input.npm, input.providerId)) {
    if (!(input.settings[key] ?? "").trim()) {
      return `${getSettingLabel(key, input.providerId)} is required for this provider.`;
    }
  }
  if (isAmazonBedrockNpm(input.npm) && !isAwsRegion((input.settings.region ?? "").trim())) {
    return "Enter an AWS region code such as us-east-1.";
  }
  const guardrailError = bedrockGuardrailSettingsError(input.providerId, trimmedSettings(input.settings));
  if (guardrailError) return guardrailError;
  const awsKeysError = input.awsKeys ? getAwsKeysError(input.awsKeys) : null;
  if (awsKeysError) return awsKeysError;
  if (input.credentialMode === "member") {
    const method = getMemberSignInMethod(input.providerId);
    if (!method) {
      return "Each member signs in isn't available for this provider.";
    }
    if (method === "aws_sso") {
      const error = getAwsSsoError(input.awsSso ?? EMPTY_AWS_SSO);
      if (error) return error;
    } else {
      if (method === "microsoft" && !isMicrosoftTenantId(input.oauthTenantId ?? "")) {
        return "Enter the Microsoft Entra directory (tenant) ID.";
      }
      if (!input.oauthClientId.trim() || (!input.oauthClientSecret.trim() && !input.hasOauthClientSecret)) {
        return method === "microsoft"
          ? "Each member signs in requires your Entra application (client) ID and client secret."
          : "Each member signs in requires your Google OAuth client ID and client secret.";
      }
    }
  }
  const json = input.serviceAccountJson.trim();
  if (json) {
    try {
      const parsed: unknown = JSON.parse(json);
      if (!isRecord(parsed) || parsed.type !== "service_account") {
        return "The service account JSON should be the key file downloaded from Google Cloud (type: service_account).";
      }
    } catch {
      return "The service account JSON could not be parsed.";
    }
  }
  return null;
}

export function getReusableAwsKeyProviders(
  providers: Pick<DenInferenceProvider, "id" | "name" | "status" | "credentialMode" | "credentialStatus" | "providerConfig" | "credentials">[],
): Array<{ id: string; name: string }> {
  return providers
    .filter((provider) => provider.status === "active" && provider.credentialMode === "org" && provider.credentialStatus === "ready"
      && provider.credentials?.filter(row => row.subject === "org" && row.status === "active" && (row.kind === "aws_keys" || row.kind === "api_key")).length === 1
      && isAmazonBedrockNpm(typeof provider.providerConfig.npm === "string" ? provider.providerConfig.npm : null))
    .map((provider) => ({ id: provider.id, name: provider.name }));
}

export function getSettingLabel(key: string, providerId: string | null = null) {
  if (key === "resourceName" && isMicrosoftFoundryProvider(providerId)) return "Foundry resource name";
  switch (key) {
    case "project":
      return "Google Cloud project";
    case "location":
      return "Region";
    case "resourceName":
      return "Azure resource name";
    case "region":
      return "AWS region";
    default:
      return key;
  }
}

export function buildMigrateFromLlmProviderBody(llmProviderId: string): { llmProviderId: string } {
  return { llmProviderId };
}
