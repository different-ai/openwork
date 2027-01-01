import { z } from "zod";
import type {
  BudgetAuthority,
  GatewayAwsSsoSettings,
  InferenceProviderCredentialKind,
  InferenceProviderCredentialMode,
  InferenceProviderCredentialStatus,
  InferenceProviderStatus,
} from "@openwork/types/den/inference";
import type { GatewayCustomProviderStatus } from "@openwork/types/den/gateway-custom-providers";
import type { GatewayLiteLlmSignInCheck } from "@openwork/types/den/gateway-litellm-sign-in";

export {
  INFERENCE_PROVIDER_CREDENTIAL_KINDS as GATEWAY_PROVIDER_CREDENTIAL_KINDS,
  INFERENCE_PROVIDER_CREDENTIAL_MODES as GATEWAY_PROVIDER_CREDENTIAL_MODES,
  INFERENCE_PROVIDER_CREDENTIAL_STATUSES as GATEWAY_PROVIDER_CREDENTIAL_STATUSES,
  INFERENCE_PROVIDER_STATUSES as GATEWAY_PROVIDER_STATUSES,
  INFERENCE_REQUEST_OUTCOMES as GATEWAY_REQUEST_OUTCOMES,
  INFERENCE_REQUEST_PROTOCOLS as GATEWAY_REQUEST_PROTOCOLS,
  INFERENCE_REQUEST_ROUTES as GATEWAY_REQUEST_ROUTES,
  INFERENCE_ROLLUP_GRANULARITIES as GATEWAY_ROLLUP_GRANULARITIES,
  INFERENCE_USAGE_SOURCES as GATEWAY_USAGE_SOURCES,
  inferenceApiKeyMapSecretSchema as gatewayApiKeyMapSecretSchema,
  inferenceAwsKeysSecretSchema as gatewayAwsKeysSecretSchema,
  inferenceAwsSsoSecretSchema as gatewayAwsSsoSecretSchema,
  gatewayAwsSsoSettingsSchema,
  inferenceGcpServiceAccountSecretSchema as gatewayGcpServiceAccountSecretSchema,
  inferenceOauthTokenSecretSchema as gatewayOauthTokenSecretSchema,
  parseInferenceProviderSecret as parseGatewayProviderSecret,
} from "@openwork/types/den/inference";
export type {
  InferenceProviderCredentialKind as GatewayProviderCredentialKind,
  InferenceProviderCredentialMode as GatewayProviderCredentialMode,
  InferenceProviderCredentialStatus as GatewayProviderCredentialStatus,
  InferenceProviderStatus as GatewayProviderStatus,
  InferenceProviderSecret as GatewayProviderSecret,
  InferenceApiKeyMapSecret as GatewayApiKeyMapSecret,
  InferenceAwsKeysSecret as GatewayAwsKeysSecret,
  InferenceAwsSsoSecret as GatewayAwsSsoSecret,
  InferenceGcpServiceAccountSecret as GatewayGcpServiceAccountSecret,
  InferenceOauthTokenSecret as GatewayOauthTokenSecret,
  InferenceRequestOutcome as GatewayRequestOutcome,
  InferenceRequestProtocol as GatewayRequestProtocol,
  InferenceRequestRoute as GatewayRequestRoute,
  InferenceRollupGranularity as GatewayRollupGranularity,
  InferenceUsageSource as GatewayUsageSource,
} from "@openwork/types/den/inference";

/**
 * Result of sending one test prompt to a provider configuration before it is
 * saved. `message` is written for the admin and never contains the key.
 */
export type GatewayProviderTestResult =
  | { ok: true; model: string; status: number; code: null; message: null }
  | { ok: false; model: string; status: number | null; code: string; message: string };

export const GATEWAY_KEY_STATUSES = ["active", "revoked"] as const;
export type GatewayKeyStatus = (typeof GATEWAY_KEY_STATUSES)[number];
export type GatewayResourceStatus = InferenceProviderStatus;
export type GatewayCredentialStatus =
  | "ready"
  | "member_auth_required"
  | "org_credential_missing";

export type GatewayAudience =
  | { type: "organization" }
  | { type: "team"; teamId: string }
  | { type: "member"; memberId: string };

export const OPENAI_CYBER_PROGRAM = {
  id: "daybreak_blue",
  model: "gpt-6.3-astra",
  country: "US",
} as const;

const openAiProfileOptions = z.object({
  service_tier: z.enum(["default", "priority", "flex"]).optional(),
  reasoning: z.object({ effort: z.enum(["minimal", "low", "medium", "high", "xhigh", "max"]) }).strict().optional(),
  max_output_tokens: z.number().int().min(16).max(1_000_000).optional(),
  access_programs: z.object({ cyber: z.literal(OPENAI_CYBER_PROGRAM.id) }).strict().optional(),
}).strict().refine((options) => Object.values(options).some((value) => value !== undefined), "A profile requires at least one option.");

export const gatewayModelProfileSchema = z.object({
  model: z.string().trim().min(1).max(255),
  options: openAiProfileOptions,
}).strict();

export type GatewayModelProfile = z.infer<typeof gatewayModelProfileSchema>;

export function gatewayModelProfileError(providerId: string, profile: GatewayModelProfile, config?: Record<string, unknown>): string | null {
  if (providerId !== "openai" || !/^gpt-(?:[5-9]|\d{2,})(?:[.-]|$)/.test(profile.model)) return "Choose a supported OpenAI Responses text model.";
  const { access_programs, reasoning, max_output_tokens } = profile.options;
  if (access_programs && profile.model !== OPENAI_CYBER_PROGRAM.model) return "This access program is not supported for that model.";
  if (!config) return null;
  if (config.status === "deprecated") return "A deprecated model cannot be used for a profile.";
  if (config.type && config.type !== "chat") return "Choose a chat model for the Responses API.";
  const modalities = z.object({ output: z.array(z.string()) }).safeParse(config.modalities);
  if (modalities.success && !modalities.data.output.includes("text")) return "Choose a text output model.";
  if (reasoning) {
    const effort = z.object({ type: z.literal("effort"), values: z.array(z.string()) });
    const levels = Array.isArray(config.reasoning_options) ? config.reasoning_options.flatMap((entry) => effort.safeParse(entry).data?.values ?? []) : [];
    if (config.reasoning === false || (levels.length ? !levels.includes(reasoning.effort) : reasoning.effort === "max")) return "Unsupported reasoning effort for this model.";
  }
  const limit = z.object({ output: z.number().positive() }).safeParse(config.limit);
  if (max_output_tokens && limit.success && max_output_tokens > limit.data.output) return "The output cap exceeds this model's limit.";
  return null;
}

export function gatewayModelProfileConfig(config: Record<string, unknown>, profile?: GatewayModelProfile | null): Record<string, unknown> {
  if (!profile) return config;
  const projected = { ...config };
  const { reasoning, service_tier, max_output_tokens } = profile.options;
  if (reasoning) {
    delete projected.reasoning_options;
    delete projected.variants;
  }
  const experimental = z.looseObject({ modes: z.looseObject({ fast: z.unknown().optional() }) }).safeParse(config.experimental);
  if (service_tier && experimental.success) {
    delete experimental.data.modes.fast;
    projected.experimental = experimental.data;
  }
  if (max_output_tokens) {
    const limit = z.looseObject({}).safeParse(config.limit);
    projected.limit = { ...limit.data, output: max_output_tokens };
  }
  return projected;
}

export type GatewayModelGroupWrite =
  | {
      name: string;
      description?: string | null;
      profile: GatewayModelProfile;
      modelIds?: never;
      allModels?: never;
      status?: GatewayResourceStatus;
    }
  | {
      name: string;
      description?: string | null;
      modelIds: string[];
      allModels?: never;
      status?: GatewayResourceStatus;
    }
  | {
      name: string;
      description?: string | null;
      allModels: true;
      modelIds?: never;
      status?: GatewayResourceStatus;
    };

export interface GatewayModelGroup {
  id: string;
  profile?: GatewayModelProfile;
  name: string;
  description: string | null;
  status: GatewayResourceStatus;
  modelIds: string[];
}

export interface GatewayCredentialSetWrite {
  name: string;
  credentialMode: InferenceProviderCredentialMode;
  credential?: { kind: InferenceProviderCredentialKind; secret: string };
  apiKeys?: Record<string, string>;
  oauthClientId?: string;
  oauthClientSecret?: string;
  oauthTenantId?: string;
  awsSso?: GatewayAwsSsoSettings | null;
  status?: GatewayResourceStatus;
}

export const GATEWAY_CREDENTIAL_PROBLEMS = ["key_rejected", "out_of_credit", "sign_in_required"] as const;
export type GatewayCredentialProblem = (typeof GATEWAY_CREDENTIAL_PROBLEMS)[number];

export const GATEWAY_MODEL_ERRORS = {
  openwork_gateway_key_rejected: "Key rejected. Ask an organization admin to replace the key, or change model.",
  openwork_gateway_member_key_rejected: "Key rejected. Replace your key in AI Providers, or change model.",
  openwork_gateway_out_of_credit: "Out of credit. Ask an organization admin to add credit, or change model.",
  openwork_gateway_member_out_of_credit: "Out of credit. Add credit to your provider account, or change model.",
  openwork_gateway_sign_in_required: "Sign in again in AI Providers, or change model.",
  openwork_gateway_model_denied: "Model not available. Change model or ask an organization admin for access.",
} as const;
export type GatewayModelError = keyof typeof GATEWAY_MODEL_ERRORS;
export function gatewayModelError(code: unknown): code is GatewayModelError {
  return typeof code === "string" && Object.hasOwn(GATEWAY_MODEL_ERRORS, code);
}

function isErrorRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function gatewayModelFailure(value: unknown): GatewayModelError | null {
  const candidates: unknown[] = [value];
  for (let index = 0; index < candidates.length && index < 24; index++) {
    const item = candidates[index];
    if (typeof item === "string" && item.length <= 16_384 && item.includes("openwork_gateway")) {
      const start = item.indexOf("{");
      if (start >= 0) {
        try { candidates.push(JSON.parse(item.slice(start))); } catch {}
      }
      continue;
    }
    if (!isErrorRecord(item)) continue;
    if (item.source === "openwork_gateway" && gatewayModelError(item.code)) return item.code;
    for (const key of ["error", "data", "cause", "responseBody", "body", "message", "response"]) {
      if (item[key] != null && item[key] !== item) candidates.push(item[key]);
    }
  }
  return null;
}

export interface GatewayCredentialSet {
  problem?: GatewayCredentialProblem;
  id: string;
  name: string;
  createdAt?: string;
  createdBy?: { id: string; name: string | null; email: string | null } | null;
  credentialMode: InferenceProviderCredentialMode;
  status: GatewayResourceStatus;
  configured: boolean;
  credentialStatus: GatewayCredentialStatus;
  oauthClientId?: string | null;
  hasOauthClientSecret?: boolean;
  oauthTenantId?: string | null;
  awsSso?: GatewayAwsSsoSettings | null;
}

export interface GatewayAccessGrantWrite {
  profile?: true;
  modelGroupId: string;
  credentialSetId: string;
  audience: GatewayAudience;
}

export interface GatewayAccessGrant extends GatewayAccessGrantWrite {
  id: string;
}

export type GatewayModelGroupPatch = {
  profile?: GatewayModelProfile;
  name?: string;
  description?: string | null;
  modelIds?: string[];
  allModels?: true;
  status?: GatewayResourceStatus;
};
export type GatewayCredentialSetPatch = Partial<GatewayCredentialSetWrite>;
export type GatewayAccessGrantPatch = Partial<GatewayAccessGrantWrite>;

export interface GatewayAuthorizationRequest {
  credentialSetId: string;
  name: string;
  authUrl: string;
  models?: GatewayUsableModel[];
}

/** Selection hints only. Reauthorize every referenced row on every request. */
export interface GatewaySelection {
  modelGroupId?: string;
  credentialSetId?: string;
  accessGrantId?: string;
}

export const GATEWAY_GRANT_HEADER = "x-openwork-gateway-grant-id";
export const GATEWAY_REQUEST_MODEL_HEADER = "x-openwork-gateway-request-model";

export interface GatewaySelectionConflict {
  error: "gateway_selection_required";
  message: string;
  selections: Array<{
    modelGroupId: string;
    modelGroupName: string;
    credentialSetId: string;
    credentialSetName: string;
    accessGrantId: string;
  }>;
}

export interface GatewayUsableModel {
  problem?: GatewayCredentialProblem;
  credentialOwner?: "org" | "member";
  id: string;
  modelProfile?: true;
  name: string;
  config: Record<string, unknown> & { id: string };
  upstreamModelId: string;
  modelGroupId: string;
  modelGroupName: string;
  credentialSetId: string;
  credentialSetName: string;
}

export interface GatewayProviderMigration {
  llmProviderId: string;
  runtimeEnvNames: string[];
}

export interface GatewayProviderCredentialSummary {
  id: string;
  credentialSetId: string;
  subject: string;
  orgMembershipId: string | null;
  memberName: string | null;
  memberEmail: string | null;
  kind: InferenceProviderCredentialKind;
  status: InferenceProviderCredentialStatus;
  expiresAt: string | null;
  externalId?: string;
}

export interface GatewayProviderSummary {
  id: string;
  providerId: string;
  name: string;
  source: "openwork_gateway";
  credentialMode: InferenceProviderCredentialMode;
  credentialStatus: GatewayCredentialStatus;
  authUrl: string | null;
  status: GatewayResourceStatus;
  createdAt?: string;
  updatedAt: string;
  providerConfig: Record<string, unknown>;
  modelIds: string[];
  catalogWarning?: string;
  models: GatewayUsableModel[];
  modelAssignmentsComplete: boolean;
  pinnedModelIds: string[];
  authorizationRequests: GatewayAuthorizationRequest[];
  migration?: GatewayProviderMigration;
  access?: { allMembers: boolean; memberIds: string[]; teamIds: string[] };
  settings?: Record<string, unknown>;
  oauthClientId?: string | null;
  oauthCallbackUrl?: string;
  hasOauthClientSecret?: boolean;
  credentials?: GatewayProviderCredentialSummary[];
  credentialCounts?: GatewayProviderCredentialCounts;
  apiKey?: string;
  apiKeys?: Record<string, string>;
}

/**
 * LiteLLM provider state for management views. `org` uses one organization
 * key and OpenWork spend tracking; `member` uses each person's own LiteLLM
 * key (or, with keySource `entra`, their own Microsoft Entra sign-in), so
 * LiteLLM owns budgets and OpenWork does not price or limit usage.
 */
export type GatewayLiteLlmAttentionReason = "not_in_litellm" | "no_key_to_mirror" | "no_models" | "error";

export interface GatewayLiteLlmStatus {
  mode: InferenceProviderCredentialMode;
  keySource: "personal" | "issued" | "entra" | "oidc" | null;
  issueStrategy: "per_team" | "mirror" | null;
  mirrorFallback: "per_team" | "error" | null;
  issuedMemberCount: number;
  attentionCount: number;
  attention: Array<{ memberId: string; name: string | null; email: string | null; reason: GatewayLiteLlmAttentionReason }>;
  baseUrl: string | null;
  spendTracking: boolean;
  hasSyncKey: boolean;
  lastSyncedAt: string | null;
  lastSyncError: string | null;
  modelCount: number;
  teamCount: number;
  connectedMemberCount: number;
  entraScope?: string;
  oidcIssuer?: string;
  oidcScope?: string;
  signInCheck?: GatewayLiteLlmSignInCheck | null;
}

export * from "@openwork/types/den/gateway-litellm-sign-in";

export interface GatewayLiteLlmSyncResult {
  modelCount: number;
  groupCount: number;
  teamCount: number;
  members: { matched: number; rejected: number; unavailable: number; removed: number };
  warnings: string[];
  issued?: { people: number; keys: number; notInLiteLlm: number; noKeyToMirror: number; noModels: number; errors: number; removed: number };
}

/** Why OpenWork has no working TrueFoundry token for an allowed person yet. */
export type GatewayTrueFoundryAttentionReason = "not_in_truefoundry" | "user_inactive" | "token_limit" | "no_models" | "error";

const trueFoundryBudgetCounts = {
  enforce: z.number().int().nonnegative(), audit: z.number().int().nonnegative(), soft_enforce: z.number().int().nonnegative(),
};
export const trueFoundryBudgetPresenceSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("checked"), ...trueFoundryBudgetCounts }),
  z.object({ status: z.literal("partial"), ...trueFoundryBudgetCounts, unverified: z.number().int().nonnegative(), completeList: z.boolean() }),
  z.object({ status: z.literal("unavailable"), reason: z.enum(["denied", "timeout", "request_failed", "invalid_response", "key_missing"]) }),
]);
export type TrueFoundryBudgetPresence = z.infer<typeof trueFoundryBudgetPresenceSchema>;

export const gatewayTrueFoundryModelPricingSchema = z.object({
  modelId: z.string().min(1),
  status: z.enum(["priced", "target_dependent", "unpriced"]),
  source: z.enum(["public_catalog", "private_manifest", "mixed", "none"]),
  freshness: z.enum(["current", "cached", "expired", "unknown"]),
  reason: z.enum(["rate_missing", "private_unsupported", "route_unverified", "different_rates", "cache_expired"]).nullable(),
});
export type GatewayTrueFoundryModelPricing = z.infer<typeof gatewayTrueFoundryModelPricingSchema>;

export const gatewayTrueFoundryOpenWorkLimitsSchema = z.object({
  provider: z.boolean(),
  organization: z.boolean(),
  policies: z.array(z.object({ name: z.string().min(1), scope: z.enum(["provider", "organization"]) })).max(5).optional(),
  totalCount: z.number().int().nonnegative().optional(),
});
export type GatewayTrueFoundryOpenWorkLimits = z.infer<typeof gatewayTrueFoundryOpenWorkLimitsSchema>;

/**
 * TrueFoundry provider state for management views. Every person uses a
 * personal access token OpenWork created for their TrueFoundry user, so
 * TrueFoundry owns budgets. OpenWork prices and limits usage only when
 * trackUsageCosts is on, for models with public pricing.
 */
export interface GatewayTrueFoundryStatus {
  controlPlaneUrl: string | null;
  gatewayBaseUrl: string | null;
  createMissingUsers: boolean;
  trackUsageCosts: boolean;
  budgetAuthority: BudgetAuthority;
  activeOpenWorkLimits: GatewayTrueFoundryOpenWorkLimits;
  pricingCoverage?: GatewayTrueFoundryModelPricing[];
  hasAdminKey: boolean;
  lastSyncedAt: string | null;
  lastSyncError: string | null;
  discoveryWarning?: string | null;
  modelCount: number;
  availableModels: Array<{ id: string; name: string }>;
  selectedModelIds: string[] | null;
  activeMemberCount: number;
  createdUserCount: number;
  attentionCount: number;
  attention: Array<{ memberId: string; name: string | null; email: string | null; reason: GatewayTrueFoundryAttentionReason; message: string | null }>;
}

export interface GatewayTrueFoundrySyncResult {
  modelCount: number;
  people: number;
  tokensCreated: number;
  usersCreated: number;
  notInTrueFoundry: number;
  noModels: number;
  tokenLimit: number;
  errors: number;
  removed: number;
}

export interface GatewayProviderCredentialCounts {
  total: number;
  active: number;
  revoked: number;
  refreshFailed: number;
}

export interface GatewayProviderDetails extends GatewayProviderSummary {
  settings: Record<string, unknown>;
  modelGroups: GatewayModelGroup[];
  credentialSets: GatewayCredentialSet[];
  accessGrants: GatewayAccessGrant[];
  litellm?: GatewayLiteLlmStatus;
  truefoundry?: GatewayTrueFoundryStatus;
  custom?: GatewayCustomProviderStatus;
}

export interface GatewayProviderListResponse {
  inferenceProviders: GatewayProviderSummary[];
}

export interface GatewayProviderResponse {
  inferenceProvider: GatewayProviderSummary;
}

export interface GatewayProviderDetailsResponse {
  inferenceProvider: GatewayProviderDetails;
}

export interface GatewayProviderConnectSummary extends GatewayProviderSummary {
  apiKey: string;
  apiKeys: Record<string, string>;
}

export interface GatewayProviderConnectResponse {
  inferenceProvider: GatewayProviderConnectSummary;
}

export interface GatewayOauthStartRequest {
  credentialSetId?: string;
}

export interface GatewayDesktopOauthStartRequest extends GatewayOauthStartRequest {
  orgId: string;
}

export interface GatewayOauthStartResponse {
  authUrl: string;
}

export interface GatewayDesktopOauthStartResponse {
  authorizationUrl: string;
}
