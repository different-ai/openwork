import { z } from "zod";

export const BUDGET_AUTHORITIES = ["openwork", "provider"] as const;
export type BudgetAuthority = (typeof BUDGET_AUTHORITIES)[number];

export const GATEWAY_QUOTA_ADAPTER = "openwork_gateway_quota";
export const PROVIDER_BUDGET_ERROR_CODE = "provider_budget_exceeded";
export const PROVIDER_BUDGET_ERROR_MESSAGE = "Your organization's model provider spending budget has been reached. Check your usage or switch to another model.";
export const GATEWAY_EARLY_BUDGET_HEADER = "x-openwork-early-budget";
export const GATEWAY_EARLY_UPSTREAM_READY = ": openwork upstream ready";

function transportField(value: unknown, key: string): unknown {
  return value && typeof value === "object" ? Reflect.get(value, key) : undefined;
}

const URL_FIELDS = ["url", "requestUrl", "responseUrl"];
const ORIGIN_FIELDS = ["origin", "requestOrigin", "responseOrigin"];

function collectFields(records: readonly unknown[], keys: readonly string[], mappedPrefix: string): string[] {
  return [...new Set(records.flatMap((record) => {
    if (!record || typeof record !== "object") return [];
    const mappedKeys = Object.keys(record).filter((key) => key.startsWith(mappedPrefix));
    return [...keys, ...mappedKeys].map((key) => transportField(record, key)).filter((value): value is string => typeof value === "string");
  }))];
}

export function inferenceErrorTransport(error: unknown) {
  const cause = transportField(error, "cause");
  const records = [error, transportField(error, "data"), cause, transportField(cause, "data")].flatMap((record) =>
    [record, transportField(record, "metadata"), transportField(record, "request"), transportField(record, "response")]);
  return {
    urls: collectFields(records, URL_FIELDS, "openworkTransportUrl"),
    origins: collectFields(records, ORIGIN_FIELDS, "openworkTransportOrigin"),
  };
}

export function inferenceErrorTransportMetadata(error: unknown): Record<string, string> {
  const { urls, origins } = inferenceErrorTransport(error);
  return {
    ...Object.fromEntries(urls.map((url, index) => [`openworkTransportUrl${index}`, url])),
    ...Object.fromEntries(origins.map((origin, index) => [`openworkTransportOrigin${index}`, origin])),
  };
}

export const INFERENCE_USAGE_CONVERSION_FACTOR = 100_000_000;

function readOrganizationMetadata(input: unknown): Record<string, unknown> {
  if (input === null || input === undefined) return {};
  const value: unknown = typeof input === "string" ? JSON.parse(input) : input;
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("Organization metadata must be a JSON object.");
  return Object.fromEntries(Object.entries(value));
}

export const INFERENCE_WINDOW_TYPES = [
  "five_hour",
  "weekly",
  "monthly",
] as const;
export type InferenceWindowType = (typeof INFERENCE_WINDOW_TYPES)[number];

export const INFERENCE_TIERS = ["tier1", "tier2"] as const;
export type InferenceTier = (typeof INFERENCE_TIERS)[number];

export const INFERENCE_TIER_LIMITS: Record<
  InferenceTier,
  Record<InferenceWindowType, number>
> = {
  tier1: {
    five_hour: 100_000_000,
    weekly: 500_000_000,
    monthly: 1_000_000_000,
  },
  tier2: {
    five_hour: 150_000_000,
    weekly: 750_000_000,
    monthly: 1_500_000_000,
  },
} as const;

export const INFERENCE_RESET_STRATEGIES = [
  "anchored",
  "activity_based",
] as const;
export type InferenceResetStrategy =
  (typeof INFERENCE_RESET_STRATEGIES)[number];

export const INFERENCE_RESET_STRATEGY_BY_WINDOW_TYPE: Record<
  InferenceWindowType,
  InferenceResetStrategy
> = {
  five_hour: "activity_based",
  weekly: "anchored",
  monthly: "anchored",
} as const;

export const INFERENCE_WINDOW_DURATIONS_MS: Record<
  InferenceWindowType,
  number
> = {
  five_hour: 5 * 60 * 60 * 1000,
  weekly: 7 * 24 * 60 * 60 * 1000,
  monthly: 30 * 24 * 60 * 60 * 1000,
} as const;

export function isInferenceWindowType(value: unknown): value is InferenceWindowType {
  return typeof value === "string" && INFERENCE_WINDOW_TYPES.some((windowType) => windowType === value);
}

/**
 * The organization used its OpenWork Models allowance for one window. It lasts until that window resets, so it is
 * not a rate limit and clients must not retry it: the gateway answers 429 with these markers, `retry-after` and
 * `x-should-retry: false`. The body never names the organization and holds no digits, because engines retry any
 * error whose text mentions a 5xx/429 status or a rate limit.
 */
export const OPENWORK_MODELS_ALLOWANCE_ERROR_CODE = "openwork_models_allowance_reached";
export const OPENWORK_MODELS_ALLOWANCE_SOURCE = "openwork_models";
export const OPENWORK_MODELS_ALLOWANCE_MESSAGE = "Your workspace used its OpenWork Models allowance.";

export function openWorkModelsAllowanceErrorBody() {
  return {
    error: {
      message: OPENWORK_MODELS_ALLOWANCE_MESSAGE,
      type: "usage_limit_error",
      param: null,
      code: OPENWORK_MODELS_ALLOWANCE_ERROR_CODE,
      source: OPENWORK_MODELS_ALLOWANCE_SOURCE,
    },
  } as const;
}

export function hasOpenWorkModelsAllowanceHttpMarker(response: Pick<Response, "status" | "headers">): boolean {
  return response.status === 429
    && response.headers.get("X-OpenWork-Error-Code") === OPENWORK_MODELS_ALLOWANCE_ERROR_CODE
    && response.headers.get("X-OpenWork-Usage-State") === "blocked";
}

export const INFERENCE_MODEL_ALIASES = {
  "z-ai/glm-5.2": {
    upstreamModel: "z-ai/glm-5.2",
    displayName: "OpenWork: GLM-5.2",
    enabled: true,
    usageFactor: 1,
  },
  "moonshotai/kimi-k2.7-code": {
    upstreamModel: "moonshotai/kimi-k2.7-code",
    displayName: "OpenWork: Kimi K2.7 Code",
    enabled: true,
    usageFactor: 1,
  },
  "tencent/hy3-preview": {
    upstreamModel: "tencent/hy3-preview",
    displayName: "OpenWork: Hy3 preview",
    enabled: true,
    usageFactor: 1,
  },
  "moonshotai/kimi-k2.6": {
    upstreamModel: "moonshotai/kimi-k2.6",
    displayName: "OpenWork: Kimi K2.6",
    enabled: true,
    usageFactor: 1,
  },
  "deepseek/deepseek-v4-flash": {
    upstreamModel: "deepseek/deepseek-v4-flash",
    displayName: "OpenWork: DeepSeek V4 Flash",
    enabled: true,
    usageFactor: 1,
  },
  "minimax/minimax-m2.7": {
    upstreamModel: "minimax/minimax-m2.7",
    displayName: "OpenWork: MiniMax M2.7",
    enabled: true,
    usageFactor: 1,
  },
  "minimax/minimax-m3": {
    upstreamModel: "minimax/minimax-m3",
    displayName: "OpenWork: MiniMax-M3",
    enabled: true,
    usageFactor: 1,
  },
  "z-ai/glm-5.1": {
    upstreamModel: "z-ai/glm-5.1",
    displayName: "OpenWork: GLM-5.1",
    enabled: true,
    usageFactor: 1,
  },
  "moonshotai/kimi-k3": {
    upstreamModel: "moonshotai/kimi-k3",
    displayName: "OpenWork: Kimi K3",
    enabled: true,
    usageFactor: 1,
  },
  "openai/gpt-6-luna": {
    upstreamModel: "openai/gpt-6-luna",
    displayName: "OpenWork: GPT-6 Luna",
    enabled: true,
    usageFactor: 1,
  },
  "moonshotai/kimi-k3.1-pro": {
    upstreamModel: "moonshotai/kimi-k3.1-pro",
    displayName: "OpenWork: Kimi K3.1 Pro",
    enabled: true,
    usageFactor: 1,
  },
  "deepseek/deepseek-v4.1-flash": {
    upstreamModel: "deepseek/deepseek-v4.1-flash",
    displayName: "OpenWork: DeepSeek V4.1 Flash",
    enabled: true,
    usageFactor: 1,
  },
  "openai/gpt-6.1-terra": {
    upstreamModel: "openai/gpt-6.1-terra",
    displayName: "OpenWork: GPT-6.1 Terra",
    enabled: true,
    usageFactor: 1,
  },
} as const;

export type InferenceModelAlias = keyof typeof INFERENCE_MODEL_ALIASES;

export type InferenceOrganizationMetadata = {
  enabled: true;
  tier: InferenceTier;
};

export const INFERENCE_FREE_MODEL_ID = "openai/gpt-6-luna";
export const INFERENCE_FREE_ENV = {
  enabled: "INFERENCE_FREE_ENABLED",
  weeklyBudgetUsd: "INFERENCE_FREE_WEEKLY_BUDGET_USD",
  modelID: "INFERENCE_FREE_MODEL_ID",
} as const;

export type FreeInferenceConfig = {
  enabled: boolean;
  weeklyBudgetUsd: number;
  weeklyLimitAmount: number;
  modelID: typeof INFERENCE_FREE_MODEL_ID;
};

export function readFreeInferenceConfig(environment: Record<string, string | undefined>): FreeInferenceConfig {
  const enabled = environment[INFERENCE_FREE_ENV.enabled] ?? "false";
  if (!["true", "false", "1", "0"].includes(enabled)) throw new Error("Invalid INFERENCE_FREE_ENABLED");
  const budget = environment[INFERENCE_FREE_ENV.weeklyBudgetUsd] ?? "5";
  const weeklyBudgetUsd = Number(budget);
  const weeklyLimitAmount = Math.floor(weeklyBudgetUsd * INFERENCE_USAGE_CONVERSION_FACTOR);
  if (!budget.trim() || !Number.isFinite(weeklyBudgetUsd) || weeklyBudgetUsd < 0 || weeklyBudgetUsd > 100
    || !Number.isSafeInteger(weeklyLimitAmount)) throw new Error("Invalid INFERENCE_FREE_WEEKLY_BUDGET_USD");
  const modelID = environment[INFERENCE_FREE_ENV.modelID] ?? INFERENCE_FREE_MODEL_ID;
  if (modelID !== INFERENCE_FREE_MODEL_ID) throw new Error("Unapproved free model");
  return { enabled: enabled === "true" || enabled === "1", weeklyBudgetUsd: weeklyLimitAmount / INFERENCE_USAGE_CONVERSION_FACTOR, weeklyLimitAmount, modelID: INFERENCE_FREE_MODEL_ID };
}

export function freeInferenceWindow(now = new Date()) {
  const start = new Date(now);
  start.setUTCHours(0, 0, 0, 0);
  start.setUTCDate(start.getUTCDate() - (start.getUTCDay() + 6) % 7);
  return { start, end: new Date(start.getTime() + INFERENCE_WINDOW_DURATIONS_MS.weekly) };
}

export const INFERENCE_ACCESS_REASONS = [
  "admin_disabled", "not_eligible", "free_disabled", "accounting_unavailable",
  "free_allowance_exhausted", "upstream_unavailable",
] as const;
export type InferenceAccessReason = (typeof INFERENCE_ACCESS_REASONS)[number];
export type ManagedModelRecommendation = {
  modelID: string; displayName: string; providerName: string; summary: string;
  recommended: boolean; rank: number; capabilities: string[];
};
export type InferenceAccess = {
  kind: "paid" | "free" | "exhausted" | "unavailable";
  modelID: string | null;
  weeklyLimitUsd: number | null;
  usedUsd: number | null;
  remainingUsd: number | null;
  resetsAt: string | null;
  reason: InferenceAccessReason | null;
  reasonDetail?: "free_sandbox_ended";
  canUpgrade?: boolean;
  catalog?: ManagedModelRecommendation[];
  defaultPinned?: boolean;
};

export type FreeInferenceProviderSummary = {
  state: "available" | "disabled" | "unavailable";
  reason: InferenceAccessReason | null;
  reasonDetail?: "free_sandbox_ended";
  defaultPinned: boolean;
  modelGroup: { id: "free"; name: "Free" };
  catalog: ManagedModelRecommendation[];
  allowance: {
    usageScope: "organization";
    allowanceScope: "person";
    windowStartAt: string;
    resetsAt: string;
    weeklyLimitUsd: number;
    joinedMembers: number;
    eligibleMembers: number;
    exhaustedMembers: number | null;
    usedUsd: number | null;
    requestCount: number | null;
  };
};

export const freeAccessReasonDetailSchema = z.literal("free_sandbox_ended").optional().describe("The sandbox trial has ended. A platform admin can reopen it.");

export const freeInferenceProviderSummarySchema = z.object({
  state: z.enum(["available", "disabled", "unavailable"]), reasonDetail: freeAccessReasonDetailSchema, reason: z.union([z.enum(INFERENCE_ACCESS_REASONS), z.null()]),
  defaultPinned: z.boolean(), modelGroup: z.object({ id: z.literal("free"), name: z.literal("Free") }),
  catalog: z.array(z.object({ modelID: z.string(), displayName: z.string(), providerName: z.string(), summary: z.string(), recommended: z.boolean(), rank: z.number(), capabilities: z.array(z.string()) })),
  allowance: z.object({
    usageScope: z.literal("organization"), allowanceScope: z.literal("person"),
    windowStartAt: z.string().datetime(), resetsAt: z.string().datetime(), weeklyLimitUsd: z.number().finite().nonnegative(),
    joinedMembers: z.number().int().nonnegative(), eligibleMembers: z.number().int().nonnegative(), exhaustedMembers: z.number().int().nonnegative().nullable().describe("Current eligible members whose recorded weekly usage has reached their person-wide limit; not a probe of Gateway request headroom. Null when accounting cannot be verified."),
    usedUsd: z.number().finite().nonnegative().nullable(), requestCount: z.number().int().nonnegative().nullable(),
  }),
});

/** Auto is unpinned unless an organization admin pins it for everyone. */
export function freeInferenceDefaultPinned(metadata: unknown): boolean {
  const free = readOrganizationMetadata(metadata).inferenceFree;
  return typeof free === "object" && free !== null && "defaultPinned" in free && free.defaultPinned === true;
}

export function withFreeInferenceDefaultPinned(metadata: Record<string, unknown>, defaultPinned: boolean): Record<string, unknown> {
  const free = metadata.inferenceFree;
  return { ...metadata, inferenceFree: { ...(typeof free === "object" && free !== null && !Array.isArray(free) ? free : {}), defaultPinned } };
}

export function managedModelCatalog(): ManagedModelRecommendation[] {
  return [{ modelID: INFERENCE_FREE_MODEL_ID, displayName: "OpenWork Free", providerName: "OpenWork",
    summary: "Free model with a usage limit", recommended: true, rank: 1, capabilities: ["tools"] }];
}

/**
 * Stripe states in which an organization is still paying, or still being collected, for OpenWork Models
 * (a trial counts). Reporting only, for the free Auto usage report's "subscribed" column: free Auto serves
 * these organizations too, from each member's free allowance, and never bills them.
 */
export const INFERENCE_LIVE_SUBSCRIPTION_STATUSES = ["active", "trialing", "past_due", "incomplete"] as const;
export function inferenceSubscriptionLive(status: string | null | undefined): boolean {
  return (INFERENCE_LIVE_SUBSCRIPTION_STATUSES as readonly string[]).includes(status ?? "");
}

/** Subscribed organizations use paid OpenWork Models; free Auto is only for unsubscribed members. */
export function inferenceSubscribed(metadata: unknown): boolean {
  const inference = readOrganizationMetadata(metadata).inference;
  return typeof inference === "object" && inference !== null && "enabled" in inference && inference.enabled === true;
}

export function freeInferenceOrganizationAllowed(metadata: unknown): boolean {
  const parsed = readOrganizationMetadata(metadata);
  const inference = parsed.inference;
  const free = parsed.inferenceFree;
  if (typeof inference === "object" && inference !== null && "enabled" in inference && inference.enabled === false) return false;
  if (typeof free === "object" && free !== null && "offerAllowed" in free && free.offerAllowed === false) return false;
  return true;
}

export function freeInferenceAccess(input: {
  config: FreeInferenceConfig;
  reason?: InferenceAccessReason | null;
  bucket?: { used_amount: number } | null;
  now?: Date;
}): InferenceAccess {
  const limit = input.config.weeklyLimitAmount;
  const used = input.bucket?.used_amount ?? 0;
  const valid = [limit, used].every((amount) => Number.isSafeInteger(amount) && amount >= 0);
  const remaining = Math.max(0, limit - used);
  const reason = input.reason ?? (!input.config.enabled ? "free_disabled" : !valid
    ? "accounting_unavailable" : remaining === 0 ? "free_allowance_exhausted" : null);
  return { kind: reason === null ? "free" : reason === "free_allowance_exhausted" ? "exhausted" : "unavailable",
    modelID: input.config.modelID, weeklyLimitUsd: valid ? limit / INFERENCE_USAGE_CONVERSION_FACTOR : null,
    usedUsd: valid ? used / INFERENCE_USAGE_CONVERSION_FACTOR : null,
    remainingUsd: valid ? remaining / INFERENCE_USAGE_CONVERSION_FACTOR : null, resetsAt: freeInferenceWindow(input.now).end.toISOString(),
    reason, canUpgrade: false, catalog: managedModelCatalog() };
}

export const INFERENCE_PROVIDER_CREDENTIAL_MODES = ["org", "member"] as const;
export type InferenceProviderCredentialMode =
  (typeof INFERENCE_PROVIDER_CREDENTIAL_MODES)[number];

export const INFERENCE_PROVIDER_STATUSES = ["active", "disabled"] as const;
export type InferenceProviderStatus = (typeof INFERENCE_PROVIDER_STATUSES)[number];

export const INFERENCE_PROVIDER_CREDENTIAL_KINDS = [
  "api_key",
  "api_key_map",
  "aws_keys",
  "gcp_service_account",
  "oauth_google",
  "oauth_azure",
  "aws_sso",
  "oauth_oidc",
  "aws_assume_role",
  "gcp_workload_identity",
] as const;
export type InferenceProviderCredentialKind =
  (typeof INFERENCE_PROVIDER_CREDENTIAL_KINDS)[number];

export const INFERENCE_PROVIDER_CREDENTIAL_STATUSES = [
  "active",
  "revoked",
  "refresh_failed",
] as const;
export type InferenceProviderCredentialStatus =
  (typeof INFERENCE_PROVIDER_CREDENTIAL_STATUSES)[number];

export const INFERENCE_REQUEST_ROUTES = ["openwork_openrouter", "org_provider", "openwork_free"] as const;
export type InferenceRequestRoute = (typeof INFERENCE_REQUEST_ROUTES)[number];

export const INFERENCE_REQUEST_PROTOCOLS = [
  "openai_chat",
  "openai_responses",
  "anthropic_messages",
  "google_generate_content",
  "bedrock_converse",
  "passthrough",
] as const;
export type InferenceRequestProtocol = (typeof INFERENCE_REQUEST_PROTOCOLS)[number];

export const INFERENCE_REQUEST_OUTCOMES = [
  "ok",
  "upstream_error",
  "upstream_unreachable",
  "client_aborted",
  "rejected",
] as const;
export type InferenceRequestOutcome = (typeof INFERENCE_REQUEST_OUTCOMES)[number];

export const INFERENCE_USAGE_SOURCES = ["stream", "json", "missing"] as const;
export type InferenceUsageSource = (typeof INFERENCE_USAGE_SOURCES)[number];

export const INFERENCE_ROLLUP_GRANULARITIES = ["hour", "day"] as const;
export type InferenceRollupGranularity = (typeof INFERENCE_ROLLUP_GRANULARITIES)[number];

export const inferenceApiKeyMapSecretSchema = z
  .record(z.string(), z.string())
  .refine((value) => Object.keys(value).length > 0, {
    message: "api_key_map must contain at least one entry",
  });
export type InferenceApiKeyMapSecret = z.infer<typeof inferenceApiKeyMapSecretSchema>;

export const bedrockGuardrailIdentifierSchema = z.string().trim().max(2048).regex(/^(?:[a-z0-9]{1,64}|arn:aws(?:-[a-z0-9-]+)?:bedrock:[a-z0-9-]{1,20}:[0-9]{12}:guardrail\/[a-z0-9]{1,64})$/, "Enter a Bedrock guardrail ID or ARN.");
export const bedrockGuardrailVersionSchema = z.string().trim().regex(/^(?:DRAFT|[1-9][0-9]{0,7})$/, "Enter DRAFT or a positive guardrail version with up to 8 digits.");

export function bedrockGuardrailSettingsPaired(settings: { guardrailIdentifier?: string; guardrailVersion?: string }): boolean {
  return (settings.guardrailIdentifier === undefined && settings.guardrailVersion === undefined)
    || (settings.guardrailIdentifier !== undefined && settings.guardrailVersion !== undefined
      && Boolean(settings.guardrailIdentifier) === Boolean(settings.guardrailVersion));
}

export const bedrockGuardrailSettingsSchema = z.object({
  guardrailIdentifier: z.union([bedrockGuardrailIdentifierSchema, z.literal("")]).optional(),
  guardrailVersion: z.union([bedrockGuardrailVersionSchema, z.literal("")]).optional(),
}).refine(bedrockGuardrailSettingsPaired, {
  message: "Enter both the guardrail ID or ARN and its version, or leave both empty.",
  path: ["guardrailVersion"],
});
export type BedrockGuardrailSettings = z.infer<typeof bedrockGuardrailSettingsSchema>;

export const VERTEX_OAUTH_SCOPE = "https://www.googleapis.com/auth/aiplatform";
export const GOOGLE_CLOUD_PLATFORM_SCOPE = "https://www.googleapis.com/auth/cloud-platform";

/** The Google scope Gateway requests for Vertex: the Vertex AI scope once the organization is limited to it, otherwise Google Cloud. */
export function vertexOAuthScope(limited: boolean): string {
  return limited ? VERTEX_OAUTH_SCOPE : GOOGLE_CLOUD_PLATFORM_SCOPE;
}

/** Whether a stored Google grant fits the scope its organization requests. Only a grant recorded with the Vertex AI scope alone counts as limited. */
export function vertexGrantMatches(limited: boolean, scopes: string | null | undefined): boolean {
  const granted = scopes ? scopes.split(/\s+/) : [];
  return limited === (granted.includes(VERTEX_OAUTH_SCOPE) && !granted.includes(GOOGLE_CLOUD_PLATFORM_SCOPE));
}

export const vertexScopeSettingSchema = z.enum(["vertex-ai", "cloud-platform"]);
export type VertexScopeSetting = z.infer<typeof vertexScopeSettingSchema>;

/** A Vertex provider's own scope choice: true for the Vertex AI scope, false for Google Cloud (legacy), undefined when the provider has none and follows its organization. */
export function vertexScopeSetting(settings: Record<string, unknown>): boolean | undefined {
  if (settings.googleScope === "vertex-ai") return true;
  if (settings.googleScope === "cloud-platform") return false;
  return undefined;
}

export const gatewayProviderSettingsSchema = z.object({
  project: z.string().trim().max(255).optional(),
  location: z.string().trim().max(63).optional(),
  resourceName: z.string().trim().max(63).optional(),
  apiVersion: z.string().trim().max(64).optional(),
  region: z.string().trim().max(63).optional(),
  upstreamBaseUrl: z.string().trim().max(2048).optional(),
  googleScope: vertexScopeSettingSchema.optional(),
  persistentReasoning: z.enum(["enabled", "disabled"]).optional(),
  ...bedrockGuardrailSettingsSchema.shape,
}).strict().refine(bedrockGuardrailSettingsPaired, {
  message: "Enter both the guardrail ID or ARN and its version, or leave both empty.",
  path: ["guardrailVersion"],
});
export type GatewayProviderSettings = z.infer<typeof gatewayProviderSettingsSchema>;

export function bedrockGuardrailSettingsError(providerId: string, settings: Record<string, unknown>): string | null {
  if (settings.guardrailIdentifier === undefined && settings.guardrailVersion === undefined) return null;
  if (providerId !== "amazon-bedrock") return "Guardrails are only supported for Amazon Bedrock providers.";
  const parsed = bedrockGuardrailSettingsSchema.safeParse(settings);
  return parsed.success ? null : parsed.error.issues[0]?.message ?? "Invalid Bedrock guardrail settings.";
}

export const inferenceAwsKeysSecretSchema = z.object({
  accessKeyId: z.string().min(1),
  secretAccessKey: z.string().min(1),
  sessionToken: z.string().min(1).optional(),
  region: z.string().min(1).optional(),
});
export type InferenceAwsKeysSecret = z.infer<typeof inferenceAwsKeysSecretSchema>;

export const inferenceGcpServiceAccountSecretSchema = z.looseObject({
  client_email: z.string().min(1),
  private_key: z.string().min(1),
  token_uri: z.string().min(1),
});
export type InferenceGcpServiceAccountSecret = z.infer<
  typeof inferenceGcpServiceAccountSecretSchema
>;

const authorizationRevisionSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

/** A Microsoft Entra ID directory (tenant) ID. Only the GUID form: the token issuer names it. */
export const microsoftTenantIdSchema = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

const MICROSOFT_API_SCOPE_EXAMPLE = "api://<application-id>/access";
const MICROSOFT_GRAPH_APPLICATION_IDS = ["00000003-0000-0000-c000-000000000000", "00000002-0000-0000-c000-000000000000"];
const MICROSOFT_GRAPH_HOSTS = ["graph.microsoft.com", "graph.microsoft.us", "dod-graph.microsoft.us", "microsoftgraph.chinacloudapi.cn", "graph.windows.net"];
const MICROSOFT_COGNITIVE_SERVICES_HOSTS = ["cognitiveservices.azure.com", "cognitiveservices.azure.us", "cognitiveservices.azure.cn"];

/**
 * Why a value cannot be the API scope of a LiteLLM provider with member
 * Microsoft Entra sign-in, or null when it can. The scope must be one scope of
 * the organization's own app registration (`api://<application-id>/<scope>`):
 * LiteLLM validates the token's issuer and audience, and it cannot validate a
 * token for Microsoft Graph or another Microsoft service.
 */
export function microsoftApiScopeError(value: string): string | null {
  const scope = value.trim();
  if (!scope) return `Enter the API scope of your Entra app registration, for example ${MICROSOFT_API_SCOPE_EXAMPLE}.`;
  if (scope.length > 512 || !/^[\x21-\x7e]+$/.test(scope)) return `Enter one API scope without spaces, for example ${MICROSOFT_API_SCOPE_EXAMPLE}.`;
  const lower = scope.toLowerCase();
  if (["openid", "profile", "email", "offline_access"].includes(lower)) {
    return `OpenWork adds ${lower} itself. Enter the API scope your app registration exposes, for example ${MICROSOFT_API_SCOPE_EXAMPLE}.`;
  }
  const graph = `That is a Microsoft Graph scope, and LiteLLM cannot validate Microsoft Graph tokens. Use a scope your own app registration exposes, for example ${MICROSOFT_API_SCOPE_EXAMPLE}.`;
  const incomplete = `Enter the application ID URI followed by the scope name, for example ${MICROSOFT_API_SCOPE_EXAMPLE}.`;
  const separator = lower.lastIndexOf("/");
  if (separator < 0) return graph;
  if (separator === lower.length - 1) return incomplete;
  const resource = lower.slice(0, separator);
  if (MICROSOFT_GRAPH_APPLICATION_IDS.some((id) => resource === id || resource === `api://${id}`)) return graph;
  const authority = /^[a-z][a-z0-9+.-]*:\/\/([^/?#@]+)(?:\/.*)?$/.exec(resource)?.[1];
  if (!authority) return incomplete;
  const host = authority.replace(/:\d+$/, "");
  if (MICROSOFT_GRAPH_HOSTS.includes(host)) return graph;
  if (MICROSOFT_COGNITIVE_SERVICES_HOSTS.includes(host)) {
    return `That is the Azure Cognitive Services scope, which Microsoft Foundry uses. LiteLLM needs a scope your own app registration exposes, for example ${MICROSOFT_API_SCOPE_EXAMPLE}.`;
  }
  return null;
}

export const inferenceOauthTokenSecretSchema = z.object({
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1).optional(),
  tokenType: z.string().min(1).optional(),
  googleIdentity: z.object({
    subject: z.string().min(1).max(255),
    email: z.email(),
    emailVerified: z.literal(true),
    clientId: z.string().min(1),
    authorizationRevision: authorizationRevisionSchema.optional(),
  }).optional(),
  microsoftIdentity: z.object({
    tenantId: microsoftTenantIdSchema,
    objectId: z.string().min(1).max(255),
    userName: z.string().min(1).max(320).nullable(),
    clientId: z.string().min(1),
    authorizationRevision: authorizationRevisionSchema,
    scope: z.string().min(1).max(512).optional(),
  }).optional(),
  oidcIdentity: z.object({
    issuer: z.string().min(1).max(2048),
    subject: z.string().min(1).max(255),
    userName: z.string().min(1).max(320).nullable(),
    clientId: z.string().min(1),
    scope: z.string().min(1).max(1024),
    authorizationRevision: authorizationRevisionSchema,
  }).optional(),
});
export type InferenceOauthTokenSecret = z.infer<typeof inferenceOauthTokenSecretSchema>;

/**
 * The issuer of a LiteLLM provider with company SSO (OpenID Connect) member
 * sign-in: an https URL without credentials, query or fragment. The token's
 * `iss` must equal it exactly, so it is stored without a trailing slash only
 * when the administrator typed none.
 */
export const oidcIssuerSchema = z.string().trim().max(2048).refine((value) => {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash;
  } catch { return false; }
}, { message: "Enter the issuer URL of your identity provider, for example https://example.okta.com/oauth2/default." });

/**
 * Why a value cannot be the API scopes requested for LiteLLM with company SSO
 * sign-in, or null when it can. One or more space-separated scopes; OpenWork
 * adds openid and offline_access itself.
 */
export function oidcApiScopeError(value: string): string | null {
  const scopes = value.trim().split(/\s+/).filter(Boolean);
  if (scopes.length === 0) return "Enter the scope your identity provider issues for LiteLLM, for example litellm.";
  if (value.trim().length > 1024 || scopes.some((scope) => !/^[\x21\x23-\x5b\x5d-\x7e]+$/.test(scope))) return "Enter scopes separated by spaces, without quotes or backslashes.";
  const reserved = scopes.find((scope) => ["openid", "offline_access"].includes(scope.toLowerCase()));
  if (reserved) return `OpenWork adds ${reserved.toLowerCase()} itself. Enter only the scope LiteLLM needs.`;
  return null;
}

/** AWS account IDs are 12 digits. */
export const awsAccountIdSchema = z.string().regex(/^\d{12}$/);
/** IAM Identity Center permission-set names: 1-32 characters from [\w+=,.@-]. */
export const awsPermissionSetNameSchema = z.string().regex(/^[\w+=,.@-]{1,32}$/);
/**
 * The AWS access portal URL, e.g. https://d-xxxxxxxxxx.awsapps.com/start, a custom
 * awsapps.com subdomain, or an account instance's https://ssoins-….portal.<region>.app.aws.
 * It is only ever sent to IAM Identity Center, never fetched.
 */
export const awsSsoStartUrlSchema = z.string().max(2048).refine((value) => {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash && !url.port
      && /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:awsapps\.com|app\.aws)$/i.test(url.hostname);
  } catch { return false; }
}, { message: "Use the AWS access portal URL, for example https://d-xxxxxxxxxx.awsapps.com/start." });
const awsRegionSchema = z.string().max(32).regex(/^[a-z]{2}(?:-[a-z]+)+-\d{1,2}$/);

/**
 * Non-secret IAM Identity Center settings of a member credential set: everyone
 * who signs in through the set gets credentials for this account and permission set.
 */
export const gatewayAwsSsoSettingsSchema = z.object({
  startUrl: awsSsoStartUrlSchema,
  region: awsRegionSchema,
  accountId: awsAccountIdSchema,
  roleName: awsPermissionSetNameSchema,
}).strict();
export type GatewayAwsSsoSettings = z.infer<typeof gatewayAwsSsoSettingsSchema>;

/**
 * Only HTTPS links on AWS-owned hosts may be shown as the place to approve an
 * IAM Identity Center device sign-in. Den API checks AWS's answer with this and
 * the browser connect page checks Den's answer with the same rule.
 */
export function isAwsSsoVerificationUrl(value: string): boolean {
  let url: URL;
  try { url = new URL(value); } catch { return false; }
  return url.protocol === "https:" && !url.username && !url.password && !url.port
    && /(?:^|\.)(?:amazonaws\.com|amazonaws\.com\.cn|awsapps\.com|awsapps\.cn|app\.aws|api\.aws|signin\.aws|aws\.amazon\.com)$/i.test(url.hostname);
}

/**
 * Member IAM Identity Center sign-in (Amazon Bedrock). The token, the OIDC client
 * it was issued to, and the account and permission set it was approved for.
 */
export const inferenceAwsSsoSecretSchema = z.object({
  accessToken: z.string().min(1).max(16_384),
  refreshToken: z.string().min(1).max(16_384),
  clientId: z.string().min(1).max(4096),
  clientSecret: z.string().min(1).max(16_384),
  clientSecretExpiresAt: z.number().int().positive(),
  sso: gatewayAwsSsoSettingsSchema,
  identity: z.object({
    arn: z.string().min(1).max(2048),
    userName: z.string().min(1).max(320).nullable(),
    authorizationRevision: authorizationRevisionSchema,
  }),
});
export type InferenceAwsSsoSecret = z.infer<typeof inferenceAwsSsoSecretSchema>;

/** Synthetic catalog provider for Claude on Microsoft Foundry (the Anthropic API on `<resource>.services.ai.azure.com`). */
export const MICROSOFT_FOUNDRY_PROVIDER_ID = "microsoft-foundry";

/** How a person signs in to a Gateway provider in a member credential set. */
export const GATEWAY_MEMBER_SIGN_IN_METHODS = ["google", "aws_sso", "microsoft", "oidc"] as const;
export type GatewayMemberSignInMethod = (typeof GATEWAY_MEMBER_SIGN_IN_METHODS)[number];

/** The member credential kind each sign-in method stores. */
export const GATEWAY_MEMBER_SIGN_IN_CREDENTIAL_KINDS = {
  google: "oauth_google",
  aws_sso: "aws_sso",
  microsoft: "oauth_azure",
  oidc: "oauth_oidc",
} as const satisfies Record<GatewayMemberSignInMethod, InferenceProviderCredentialKind>;

/**
 * The sign-in a provider supports for member credential sets, or null when
 * members cannot sign in. LiteLLM has its own per-person keys, except in its
 * member Microsoft Entra sign-in mode (`liteLlmEntraSignIn`), where each person
 * signs in with Microsoft and their own access token is sent to the proxy, and
 * its company SSO mode (`liteLlmOidcSignIn`), where they sign in with the
 * organization's OpenID Connect identity provider.
 */
export function gatewayMemberSignInMethod(providerId: string, options: { liteLlmEntraSignIn?: boolean; liteLlmOidcSignIn?: boolean } = {}): GatewayMemberSignInMethod | null {
  if (providerId === "google-vertex" || providerId === "google-vertex-anthropic") return "google";
  if (providerId === "amazon-bedrock" || providerId === "amazon-bedrock-mantle") return "aws_sso";
  if (providerId === MICROSOFT_FOUNDRY_PROVIDER_ID) return "microsoft";
  if (providerId === "litellm" && options.liteLlmEntraSignIn === true) return "microsoft";
  if (providerId === "litellm" && options.liteLlmOidcSignIn === true) return "oidc";
  return null;
}

export const gatewayMemberConnectionsResponseSchema = z.object({
  connections: z.array(z.object({
    providerId: z.string(),
    signInMethod: z.enum(GATEWAY_MEMBER_SIGN_IN_METHODS).default("google"),
    credentialSetId: z.string(),
    providerName: z.string(),
    name: z.string(),
    ready: z.boolean(),
    hasAccess: z.boolean(),
    hasCredential: z.boolean(),
    configurationRequired: z.boolean().default(false),
    authorizationRevision: z.string().nullable(),
    accountEmail: z.string().nullable(),
  })),
});
export type GatewayMemberConnectionsResponse = z.infer<typeof gatewayMemberConnectionsResponseSchema>;

export const AWS_EXTERNAL_ID_PATTERN = /^owx_[a-z0-9]{32}$/;
const AWS_EXTERNAL_ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

/** A new unguessable external ID for one provider's cross-account role. */
export function generateAwsExternalId(): string {
  const bytes = new Uint8Array(32);
  let id = "";
  while (id.length < 32) {
    globalThis.crypto.getRandomValues(bytes);
    for (const byte of bytes) if (byte < 252 && id.length < 32) id += AWS_EXTERNAL_ID_ALPHABET[byte % 36];
  }
  return `owx_${id}`;
}

export const awsAssumeRoleSchema = z.object({
  roleArn: z.string().max(2048).regex(/^arn:aws:iam::\d{12}:role\/(?:[\w+=,.@-]+\/)*[\w+=,.@-]+$/),
  externalId: z.string().regex(AWS_EXTERNAL_ID_PATTERN),
}).strict();
export const gcpWorkloadIdentitySchema = z.object({
  serviceAccountEmail: z.string().max(254).regex(/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/),
}).strict();

export type InferenceProviderSecret =
  | { kind: "aws_assume_role"; roleArn: string; externalId: string }
  | { kind: "gcp_workload_identity"; serviceAccountEmail: string }
  | { kind: "api_key"; apiKey: string }
  | { kind: "api_key_map"; apiKeys: InferenceApiKeyMapSecret }
  | { kind: "aws_keys"; awsKeys: InferenceAwsKeysSecret }
  | { kind: "gcp_service_account"; serviceAccount: InferenceGcpServiceAccountSecret }
  | { kind: "oauth_google"; token: InferenceOauthTokenSecret }
  | { kind: "oauth_azure"; token: InferenceOauthTokenSecret }
  | { kind: "oauth_oidc"; token: InferenceOauthTokenSecret }
  | { kind: "aws_sso"; awsSso: InferenceAwsSsoSecret };

function parseJsonSecret(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error("Inference provider secret is not valid JSON");
  }
}

/**
 * Parse a decrypted `inference_provider_credentials.secret` value by kind.
 * Throws on malformed input; never logs the raw value.
 */
export function parseInferenceProviderSecret(
  kind: InferenceProviderCredentialKind,
  raw: string,
): InferenceProviderSecret {
  switch (kind) {
    case "aws_assume_role":
      return { kind, ...awsAssumeRoleSchema.parse(parseJsonSecret(raw)) };
    case "gcp_workload_identity":
      return { kind, ...gcpWorkloadIdentitySchema.parse(parseJsonSecret(raw)) };
    case "api_key":
      return { kind, apiKey: raw.trim() };
    case "api_key_map":
      return { kind, apiKeys: inferenceApiKeyMapSecretSchema.parse(parseJsonSecret(raw)) };
    case "aws_keys":
      return { kind, awsKeys: inferenceAwsKeysSecretSchema.parse(parseJsonSecret(raw)) };
    case "gcp_service_account":
      return {
        kind,
        serviceAccount: inferenceGcpServiceAccountSecretSchema.parse(parseJsonSecret(raw)),
      };
    case "oauth_google":
    case "oauth_azure":
    case "oauth_oidc":
      return { kind, token: inferenceOauthTokenSecretSchema.parse(parseJsonSecret(raw)) };
    case "aws_sso":
      return { kind, awsSso: inferenceAwsSsoSecretSchema.parse(parseJsonSecret(raw)) };
  }
}

function isGatewayJsonRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Rejects catalog values that still carry unresolved env/template placeholders. */
export function hasUnresolvedGatewayTemplate(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasUnresolvedGatewayTemplate);
  if (isGatewayJsonRecord(value)) return Object.values(value).some(hasUnresolvedGatewayTemplate);
  if (typeof value !== "string") return false;
  let decoded = value;
  for (let pass = 0; pass < 4; pass++) {
    if (/[{}]|\$\(|\$[A-Za-z_][A-Za-z0-9_]*|<[A-Z_][A-Z0-9_]*>|%[A-Z_][A-Z0-9_]*%|process\.env\./.test(decoded)) return true;
    try {
      const next = decodeURIComponent(decoded);
      if (next === decoded) return false;
      decoded = next;
    } catch { return true; }
  }
  return /%|[{}]|\$/.test(decoded);
}

/**
 * Shared compatibility predicate used by both den-api and den-web: rejects models
 * that override the provider's SDK package (e.g. third-party models under Vertex)
 * or require unresolved template variables.
 */
export function gatewayModelConfigurationError(config: Record<string, unknown>, models: Record<string, unknown>[]): string | null {
  const npm = typeof config.npm === "string" && config.npm.trim() ? config.npm : null;
  for (const model of models) {
    const provider = isGatewayJsonRecord(model.provider) ? model.provider : {};
    if ([model.npm, provider.npm].some((override) => override !== undefined && override !== npm)) {
      return "Selected models override the provider SDK. Use a separate gateway provider with the matching SDK.";
    }
    if (hasUnresolvedGatewayTemplate({ provider, options: model.options })) {
      return "Model configuration contains unresolved environment/template dependencies.";
    }
  }
  return null;
}

export type GatewayCatalogModel = { id: string; name: string; config: Record<string, unknown> };

function releaseDate(model: GatewayCatalogModel): string {
  const value = model.config.release_date;
  return typeof value === "string" && /^\d{4}-\d{2}(-\d{2})?$/.test(value) ? value : "";
}

export function sortModelsNewestFirst<T extends GatewayCatalogModel>(models: readonly T[]): T[] {
  return [...models].sort((left, right) => releaseDate(right).localeCompare(releaseDate(left)) || left.name.localeCompare(right.name));
}

export function canAnswerTestPrompt(model: GatewayCatalogModel): boolean {
  const type = model.config.type;
  return model.config.status !== "deprecated" && (type === undefined || type === "chat" || type === "text");
}

export function pickTestModel(models: readonly GatewayCatalogModel[], picked: readonly string[] | null): string | null {
  const candidates = picked === null ? models : models.filter((model) => picked.includes(model.id));
  return (candidates.find(canAnswerTestPrompt) ?? candidates[0])?.id ?? null;
}
