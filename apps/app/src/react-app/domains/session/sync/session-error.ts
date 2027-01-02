import { isManagedGatewayTransport } from "./inference-error-transport";
import { GATEWAY_QUOTA_ADAPTER, PROVIDER_BUDGET_ERROR_CODE } from "@openwork/types/den/inference";
import { gatewayModelError, gatewayModelFailure, type GatewayModelError } from "@openwork/types/den/gateway";
import { gatewayModelCredentialSetId } from "@/app/lib/gateway-usable-model";
import type { GatewayModelAuthorization } from "@/app/types";
export { latestSessionErrorMessage } from "./transcript-reconcile";
import type { DispatchAction } from "@/components/chat/message-list-provider";
import type { UIMessage } from "ai";
import { autoAccessWallFromError, autoAccessWallSchema, autoWallCopy, canRetryAutoAccessWall, providerFailureEvidence, providerKeyErrorCode, type AutoAccessWall } from "@/app/lib/inference-access";
import { parseGatewayUsageError, gatewayUsageErrorEvidenceSchema, type GatewayUsageErrorEvidence } from "../../cloud/gateway-usage-state";
import { openWorkModelsLimitSchema, parseOpenWorkModelsLimitError, type OpenWorkModelsLimit } from "../../cloud/usage-limit-state";

import { describeOpencodeConfigError } from "@openwork/types/opencode-config-error";
import { GATEWAY_USAGE_LIMIT_ERROR_CODE, GATEWAY_USAGE_LIMIT_MESSAGE } from "@openwork/types/den/gateway-usage-limits";
import { safeStringify } from "../../../../app/utils";
import { normalizeErrorText } from "../../../../lib/error-text";

export type OpencodeSessionErrorKind = "aborted" | "provider-timeout" | "provider-incomplete" | "provider-unavailable" | "provider-access-denied" | "provider-credentials" | "rate-limited" | "gateway-usage-limit" | "provider-request-rejected" | "provider-request-too-large" | "provider-payment-required" | "provider-budget-exceeded" | "conversation-too-long" | "output-invalid" | "output-limit" | "attachment-unsupported" | "network-unavailable" | "provider-unreachable" | "provider-connection-dropped" | "model-unavailable" | "workspace-unavailable" | "free-model-limit" | "disk-full" | "database-error" | "gateway-auth-required" | "sandbox-trial-ended" | "gateway-provider-authentication-failed" | "gateway-provider-permission-denied" | "gateway-selection-required" | "session-group-assignment" | "config-invalid" | "generic";

export function sessionErrorAnalyticsProperties(
  kind: OpencodeSessionErrorKind,
  model?: { providerId?: string | null; modelId?: string | null },
) {
  return {
    error_kind: kind,
    provider_id: model?.providerId ?? null,
    model_id: model?.modelId ?? null,
  };
}

const reasonsByKind = {
  aborted: "interrupted", "provider-timeout": "provider_timeout", "provider-incomplete": "provider_incomplete",
  "provider-request-rejected": "request_rejected", "provider-request-too-large": "request_rejected",
  "provider-payment-required": "provider_payment_required",
  "provider-unavailable": "provider_unavailable", "provider-access-denied": "provider_access_denied",
  "provider-credentials": "provider_credentials", "rate-limited": "rate_limited", "gateway-usage-limit": "gateway_usage_limit", "provider-budget-exceeded": "provider_budget_exceeded",
  "conversation-too-long": "conversation_too_long", "output-invalid": "output_invalid", "output-limit": "output_limit",
  "attachment-unsupported": "attachment_unsupported", "network-unavailable": "network_unavailable",
  "provider-unreachable": "provider_unreachable", "provider-connection-dropped": "provider_connection_dropped",
  "model-unavailable": "model_unavailable", "workspace-unavailable": "workspace_unavailable", "free-model-limit": "free_model_limit",
  "disk-full": "disk_full", "database-error": "database_error", "gateway-auth-required": "gateway_auth_required",
  "sandbox-trial-ended": "sandbox_trial_ended", "gateway-provider-authentication-failed": "gateway_provider_authentication_failed",
  "gateway-provider-permission-denied": "gateway_provider_permission_denied", "gateway-selection-required": "gateway_selection_required",
  "session-group-assignment": "session_group_assignment", "config-invalid": "config_invalid", generic: "unknown",
} as const satisfies Record<OpencodeSessionErrorKind, string>;

type ManagedReason = typeof reasonsByKind[OpencodeSessionErrorKind] | "allowance_exhausted" | "auto_access_wall" | "gateway_failure" | "request_rejected"
  | "provider_not_found" | "provider_resource_gone" | "model_retired" | "provider_response_error";
type ReasonSource = "openwork_limit" | "access_wall" | "error_code" | "error_kind" | "provider_error_type" | "http_status" | "http_status_and_message" | "none";
type Responsible = "openwork" | "provider" | "user_account" | "user_action" | "unknown";

const upstreamCodes = {
  upstream_rate_limited: "rate_limited", upstream_quota_exhausted: "allowance_exhausted", upstream_access_denied: "provider_access_denied",
  upstream_timeout: "provider_timeout", upstream_unavailable: "provider_unavailable", upstream_unreachable: "provider_unreachable",
  upstream_incomplete: "provider_incomplete", upstream_interrupted: "provider_incomplete", upstream_malformed_stream: "provider_incomplete",
  upstream_malformed_response: "provider_incomplete", upstream_model_unavailable: "model_unavailable", upstream_request_rejected: "request_rejected",
  free_inference_upstream_error: "provider_unavailable", free_inference_upstream_unavailable: "provider_unavailable",
} as const satisfies Record<string, ManagedReason>;

const providerTypeReasons = {
  authentication_error: "provider_credentials", unauthenticated: "provider_credentials",
  rate_limit_error: "rate_limited", permission_error: "provider_access_denied", permission_denied: "provider_access_denied",
  overloaded_error: "provider_unavailable", server_error: "provider_unavailable", unavailable: "provider_unavailable",
  deadline_exceeded: "provider_timeout",
} as const satisfies Record<string, ManagedReason>;

function hasProviderTypeReason(value: string): value is keyof typeof providerTypeReasons {
  return Object.hasOwn(providerTypeReasons, value);
}

const normalizedCodes = {
  ...upstreamCodes,
  ...providerTypeReasons,
  openwork_gateway_key_rejected: "gateway_provider_authentication_failed",
  openwork_gateway_member_key_rejected: "gateway_provider_authentication_failed",
  openwork_gateway_out_of_credit: "provider_payment_required",
  openwork_gateway_member_out_of_credit: "provider_payment_required",
  openwork_gateway_sign_in_required: "gateway_auth_required",
  openwork_gateway_model_denied: "gateway_provider_permission_denied",
  [PROVIDER_BUDGET_ERROR_CODE]: "provider_budget_exceeded",
  [GATEWAY_USAGE_LIMIT_ERROR_CODE]: "gateway_usage_limit",
  openwork_gateway_accounting_unavailable: "gateway_failure", provider_misconfigured: "gateway_failure",
  provider_configuration_changed: "gateway_failure", provider_credential_retry: "gateway_failure", provider_token_mint_failed: "gateway_failure",
  bedrock_guardrail_policy_unavailable: "gateway_failure", gateway_selection_revoked: "gateway_selection_required",
  provider_credential_expired: "gateway_provider_authentication_failed", provider_credential_invalid: "gateway_provider_authentication_failed",
  provider_credential_missing: "gateway_provider_authentication_failed", openwork_models_allowance_reached: "allowance_exhausted",
  openwork_auth_required: "gateway_auth_required", gateway_selection_required: "gateway_selection_required",
  sandbox_trial_ended: "sandbox_trial_ended", provider_authentication_failed: "gateway_provider_authentication_failed",
  provider_permission_denied: "gateway_provider_permission_denied", desktop_update_required: "auto_access_wall",
  email_verification_required: "auto_access_wall", anonymous_limit_exceeded: "allowance_exhausted",
  free_allowance_exhausted: "allowance_exhausted", anonymous_new_identity_capped: "allowance_exhausted",
  anonymous_capacity_exceeded: "auto_access_wall", anonymous_unavailable: "auto_access_wall", free_auto_busy: "auto_access_wall",
  free_not_enrolled: "auto_access_wall", free_not_offered: "auto_access_wall", admin_disabled: "auto_access_wall",
  managed_models_disabled_for_dpa: "auto_access_wall", desktop_app_required: "auto_access_wall", model_sync_pending: "auto_access_wall",
  free_sandbox_ended: "auto_access_wall", free_disabled: "auto_access_wall", inference_disabled: "auto_access_wall",
  not_eligible: "auto_access_wall", member_free_policy_denied: "auto_access_wall", desktop_build_unverified: "auto_access_wall",
  free_member_unavailable: "auto_access_wall", managed_models_policy_unavailable: "auto_access_wall",
  request_log_unavailable: "auto_access_wall", free_principal_rejected: "auto_access_wall",
  invalid_api_key: "provider_credentials", api_key_expired: "provider_credentials", missing_api_key: "provider_credentials",
  ambiguous_api_key: "provider_credentials", context_length_exceeded: "conversation_too_long", model_not_found: "model_unavailable",
  rate_limit_exceeded: "rate_limited", insufficient_quota: "allowance_exhausted", request_cancelled: "interrupted",
  abort_err: "interrupted", econnreset: "provider_connection_dropped", econnrefused: "provider_unreachable", enotfound: "provider_unreachable",
  eai_again: "network_unavailable", etimedout: "provider_timeout", und_err_headers_timeout: "provider_timeout",
  enospc: "disk_full", edquot: "disk_full", sqlite_full: "disk_full", sqlite_ioerr: "database_error",
  sqlite_cantopen: "database_error", sqlite_corrupt: "database_error", opencode_config_invalid: "config_invalid",
} as const satisfies Record<string, ManagedReason>;

const genericStatusReasons: Partial<Record<number, { reason: ManagedReason; model?: ManagedReason }>> = {
  400: { reason: "request_rejected" }, 402: { reason: "provider_payment_required" },
  404: { reason: "provider_not_found", model: "model_unavailable" }, 410: { reason: "provider_resource_gone", model: "model_retired" },
  408: { reason: "provider_timeout" }, 504: { reason: "provider_timeout" },
  502: { reason: "provider_unavailable" }, 503: { reason: "provider_unavailable" },
};
const MESSAGE_NAMES_MISSING_MODEL = /(?<!\/)\bmodels?\b[^\n]{0,120}\b(not found|not exist|does not exist|unknown|unsupported|not supported|unavailable|deprecated|retired|decommissioned|no longer)\b|\b(unknown|invalid|unsupported|deprecated|retired) model\b|\bmodel_not_found\b/i;

const SAFE_PROVIDER_ERROR_TYPES = new Set([
  "invalid_request_error", "authentication_error", "permission_error", "permission_denied", "not_found_error", "not_found",
  "rate_limit_error", "api_error", "overloaded_error", "server_error", "insufficient_quota", "billing_error",
  "payment_required", "insufficient_credits", "credit_limit_exceeded", "model_not_found", "model_not_available",
  "model_deprecated", "context_length_exceeded", "invalid_argument", "failed_precondition", "resource_exhausted",
  "unavailable", "unauthenticated", "deadline_exceeded", "bad_request", "invalid_model", "unsupported_model",
  "content_filter", "content_policy_violation", "safety", "timeout",
]);
function providerErrorType(records: unknown[]): string | null {
  for (const record of records) {
    for (const key of ["type", "status", "code"]) {
      const value = recordValue(record, key);
      if (typeof value !== "string" || !value.trim()) continue;
      const normalized = value.trim().toLowerCase();
      return SAFE_PROVIDER_ERROR_TYPES.has(normalized) ? normalized : "other";
    }
  }
  return null;
}

type NormalizedCode = keyof typeof normalizedCodes;
function isNormalizedCode(code: string): code is NormalizedCode {
  return Object.hasOwn(normalizedCodes, code);
}
function knownCode(value: unknown, fromProviderBody = false): NormalizedCode | null {
  if (typeof value !== "string") return null;
  const code = value.trim().toLowerCase().replace(/^expired_api_key$/, "api_key_expired");
  if (!fromProviderBody && hasProviderTypeReason(code)) return null;
  return isNormalizedCode(code) ? code : null;
}

const transportKinds = {
  refused: "provider-unreachable", dns: "provider-unreachable", tls: "provider-unreachable",
  timeout: "provider-timeout", headers_timeout: "provider-timeout", connect_timeout: "provider-timeout",
  reset: "provider-connection-dropped", body_timeout: "provider-incomplete",
} as const satisfies Record<NonNullable<ReturnType<typeof providerFailureEvidence>["transportFailure"]>, OpencodeSessionErrorKind>;

function errorBody(value: string | null): unknown {
  if (!value || value.length > 16_384) return null;
  const start = value.indexOf("{");
  if (start < 0) return null;
  try { return JSON.parse(value.slice(start)); } catch { return null; }
}

function requestIssue(body: unknown) {
  const nested = recordValue(body, "error");
  const param = recordValue(nested, "param") ?? recordValue(body, "param");
  const message = typeof nested === "string" ? nested : recordValue(nested, "message") ?? recordValue(body, "message");
  if (typeof message === "string" && /\bdoes not support tools[.!]?$/i.test(message.trim())) return "tools";
  if (typeof param !== "string") return null;
  switch (param.split(/[.\[]/, 1)[0]) {
    case "tool_choice":
    case "parallel_tool_calls":
    case "tools": return "tools";
    case "max_completion_tokens":
    case "max_output_tokens":
    case "max_tokens": return "output_limit";
    case "response_format": return "response_format";
    case "temperature":
    case "top_p": return "sampling";
    default: return null;
  }
}

function requestAdvice(body: unknown): string {
  switch (requestIssue(body)) {
    case "tools": return "The provider rejected the tool settings for this chat. Choose a model that supports tools.";
    case "output_limit": return "The provider rejected the reply length setting. Choose a model with a larger output limit.";
    case "response_format": return "The provider rejected the requested response format. Choose a model that supports it.";
    case "sampling": return "The provider rejected the sampling settings. Check the model configuration or choose another model.";
    default: return "Edit your message or choose a model that supports the tools and files in this chat.";
  }
}

function runErrorResponsible(reason: ManagedReason, code: NormalizedCode | null, routeProvider: string | null | undefined): Responsible {
  if (["gateway_usage_limit", "gateway_failure", "gateway_auth_required", "sandbox_trial_ended", "gateway_selection_required", "auto_access_wall", "free_model_limit",
    "gateway_provider_authentication_failed", "gateway_provider_permission_denied", "session_group_assignment"].includes(reason)) return "openwork";
  if (code && Object.hasOwn(upstreamCodes, code) && (reason !== "rate_limited" || routeProvider === "openwork" || routeProvider === "openwork-free" || routeProvider?.startsWith("ipr_"))) return "provider";
  const managed = routeProvider === "openwork" || routeProvider === "openwork-free" || routeProvider?.startsWith("ipr_");
  const direct = routeProvider && !managed && !["ollama", "ollama-cloud", "lmstudio", "llama.cpp", "local", "opencode"].includes(routeProvider);
  if (["rate_limited", "allowance_exhausted", "provider_payment_required", "provider_credentials", "provider_access_denied"].includes(reason)) {
    return managed ? "openwork" : direct ? "user_account" : "unknown";
  }
  if (reason === "provider_unavailable") return managed ? "unknown" : direct ? "provider" : "unknown";
  if (["provider_timeout", "provider_incomplete", "provider_connection_dropped"].includes(reason) && direct) return "provider";
  return "unknown";
}

function dailyQuota(body: unknown) {
  const details = recordValue(recordValue(body, "error"), "details");
  return Array.isArray(details) && details.some(detail => {
    const violations = recordValue(detail, "violations");
    return recordValue(detail, "@type") === "type.googleapis.com/google.rpc.QuotaFailure"
      && Array.isArray(violations) && violations.some(item => {
        const id = recordValue(item, "quotaId");
        return typeof id === "string" && id.includes("PerDay");
      });
  });
}

export function taskRunErrorAnalytics(error: unknown, presentation: OpencodeSessionErrorPresentation,
  model?: { providerId: string; modelId: string }, routeModel = model) {
  const fields = sessionErrorFields(error, "");
  const body = errorBody(fields.responseBody) ?? errorBody(fields.message);
  const nested = recordValue(body, "error");
  const hasModelsLimit = Boolean(presentation.openworkModelsLimit);
  const wall = presentation.autoAccessWall ?? (routeModel?.providerId === "openwork-free"
    ? autoAccessWallFromError(error, { providerID: routeModel.providerId, modelID: routeModel.modelId }) : null);
  const error_code = hasModelsLimit ? "openwork_models_allowance_reached"
    : presentation.kind === "gateway-usage-limit" ? GATEWAY_USAGE_LIMIT_ERROR_CODE
    : presentation.kind === "gateway-auth-required" ? GATEWAY_AUTH_REQUIRED_ERROR_CODE
    : presentation.kind === "gateway-selection-required" ? "gateway_selection_required"
    : knownCode(wall?.code) ?? knownCode(recordValue(nested, "code"), true) ?? knownCode(recordValue(body, "code"), true) ?? knownCode(fields.code);
  const provider_error_type = providerErrorType([nested, body]);
  const typeReason = provider_error_type && hasProviderTypeReason(provider_error_type)
    ? providerTypeReasons[provider_error_type] : null;
  const status = fields.status ?? Number(/\bHTTP ([1-5]\d{2})\b/i.exec(fields.message ?? "")?.[1]);
  const transport = (!Number.isFinite(status) || status === 200) && fields.transportFailure && !typeReason
    && (presentation.kind === transportKinds[fields.transportFailure] || presentation.kind === "network-unavailable")
    ? fields.transportFailure : null;
  const byStatus = presentation.kind === "generic" || presentation.kind === "model-unavailable" ? genericStatusReasons[status] : undefined;
  const namesModel = Boolean(byStatus?.model) && MESSAGE_NAMES_MISSING_MODEL.test([fields.message, fields.responseBody].filter(Boolean).join("\n"));
  const [reason, reason_source]: [ManagedReason, ReasonSource] = hasModelsLimit || wall?.state === "limit" ? ["allowance_exhausted", "openwork_limit"]
    : wall && !(error_code && Object.hasOwn(upstreamCodes, error_code)) ? ["auto_access_wall", "access_wall"]
    : status === 413 && (!error_code || error_code === "rate_limit_exceeded") ? ["request_rejected", "http_status"]
    : status === 429 && presentation.kind === "rate-limited" && dailyQuota(body) && (!error_code || error_code === "rate_limit_exceeded") ? ["allowance_exhausted", "http_status_and_message"]
    : error_code ? [normalizedCodes[error_code], "error_code"]
    : transport ? [reasonsByKind[transportKinds[transport]], "error_code"]
    : status === 200 && provider_error_type === "invalid_request_error" && presentation.kind === "provider-request-rejected" ? ["request_rejected", "provider_error_type"]
    : status === 200 && provider_error_type === "api_error" && presentation.kind === "generic" ? ["provider_response_error", "provider_error_type"]
    : presentation.kind === "provider-request-rejected" && typeReason ? [typeReason, "provider_error_type"]
    : presentation.kind === "provider-request-rejected" || presentation.kind === "provider-payment-required" ? [reasonsByKind[presentation.kind], "http_status"]
    : status === 504 && presentation.kind === "provider-unavailable" ? ["provider_timeout", "http_status"]
    : byStatus && namesModel && byStatus.model ? [byStatus.model, "http_status_and_message"]
    : presentation.kind !== "generic" ? [reasonsByKind[presentation.kind], "error_kind"]
    : typeReason ? [typeReason, "provider_error_type"]
    : byStatus ? [byStatus.reason, "http_status"]
    : ["unknown", "none"];
  const responsible = hasModelsLimit || (wall && reason === "allowance_exhausted") ? "openwork"
    : runErrorResponsible(reason, error_code, routeModel?.providerId ?? model?.providerId);
  const requestId = fields.requestId ?? safeRequestId(recordValue(nested, "request_id"));
  return {
    ...sessionErrorAnalyticsProperties(presentation.kind, model), reason, reason_source, responsible, provider_error_type,
    error_code: error_code ?? (transport ? fields.transportCode : null),
    transport_failure: transport,
    http_status_source: fields.status === null && Number.isFinite(status) ? "message" : fields.statusSource,
    request_issue: reason !== "request_rejected" ? null : status === 413 ? "request_size" : status === 405 ? "endpoint" : requestIssue(body),
    http_status: Number.isInteger(status) && status >= 100 && status <= 599 ? status : null,
    gateway_request_id: requestId && /^[0-9a-f]{32}$/i.test(requestId) ? requestId : null,
  };
}

export type OpencodeSessionErrorPresentation = {
  kind: OpencodeSessionErrorKind;
  title: string;
  description: string | null;
  technicalDetails: string;
  recoveryPrompt: string | null;
  connectUrl?: string | null;
  gatewayAuthorization?: GatewayModelAuthorization;
  gatewayFailure?: GatewayModelError;
  failedModelId?: string;
  gatewayUsage?: GatewayUsageErrorEvidence;
  openworkModelsLimit?: OpenWorkModelsLimit;
  autoAccessWall?: AutoAccessWall;
  providerId?: string | null;
};

export const GATEWAY_AUTH_REQUIRED_ERROR_CODE = "openwork_auth_required";
export const GATEWAY_AUTH_REQUIRED_TITLE = "Sign in to keep using this model";

export const interruptedTaskRecoveryPrompt = [
  "Continue the interrupted task from the current state.",
  "First inspect the conversation and workspace to verify which actions already completed.",
  "Preserve completed work, do not repeat side effects, and finish only what remains.",
].join(" ");

function recordValue(value: unknown, key: string) {
  if (!value || typeof value !== "object") return undefined;
  return (value as Record<string, unknown>)[key];
}

function firstStringValue(records: unknown[], keys: string[]) {
  for (const record of records) {
    for (const key of keys) {
      const value = recordValue(record, key);
      if (typeof value === "string" && value.trim()) return value.trim();
    }
  }
  return null;
}

function firstNumberValue(records: unknown[], keys: string[]) {
  for (const record of records) {
    for (const key of keys) {
      const value = recordValue(record, key);
      if (typeof value === "number" && Number.isFinite(value)) return value;
    }
  }
  return null;
}

function defaultErrorMessage(name: string | null, fallback: string) {
  if (name === "ProviderAuthError") return "Provider authentication failed";
  if (name === "MessageOutputLengthError") return "The model reached its output limit before finishing";
  if (name === "StructuredOutputError") return "The model could not produce valid structured output";
  if (name === "ContextOverflowError") return "The conversation is too large for the model context window";
  if (name === "MessageAbortedError") return "The message was interrupted";
  return fallback;
}

function sessionErrorKind(
  name: string | null,
  message: string | null,
  code: string | null,
  responseBody: string | null,
  status: number | null,
): OpencodeSessionErrorKind {
  if (name === "SessionGroupAssignmentError") return "session-group-assignment";
  if (name === "ConfigInvalidError" || name === "ConfigJsonError" || code === "opencode_config_invalid") return "config-invalid";
  const searchable = [name, message, code, responseBody].filter(Boolean).join(" ");
  if (searchable.includes("gateway_selection_required")) return "gateway-selection-required";
  if (searchable.includes("openwork:desktop") && /\bECONNREFUSED\b/.test(searchable)
    && /127\.0\.0\.1|localhost|\[::1\]/.test(searchable)) return "workspace-unavailable";
  if (name === "APIError" && status === 413) return "provider-request-too-large";
  if (name === "APIError" && status === 402) return "provider-payment-required";
  if (name === "APIError" && status === 403) return "provider-access-denied";
  if (/\b(?:ENOSPC|EDQUOT|SQLITE_FULL)\b|no space left on device|database or disk is full|disk quota exceeded/i.test(searchable)) {
    return "disk-full";
  }
  if (/\bSqlError\b|\bSQLITE_(?:IOERR|CANTOPEN|CORRUPT)\b/i.test(searchable)) {
    return "database-error";
  }
  if (name === "MessageAbortedError") return "aborted";
  if (name === "TimeoutError" || code === "ETIMEDOUT" || /aborted due to timeout/i.test(searchable)) return "provider-timeout";
  if (name === "APIError" && (status === 404 || status === 410)
    && MESSAGE_NAMES_MISSING_MODEL.test([message, responseBody, code].filter(Boolean).join("\n"))) return "model-unavailable";
  if (name === "APIError" && status === 200) {
    const body = errorBody(responseBody) ?? errorBody(message);
    if (providerErrorType([recordValue(body, "error"), body]) === "invalid_request_error") return "provider-request-rejected";
    if (/^No (?:output|content) generated\b/i.test(message ?? "")) return "provider-incomplete";
    if (/^(?:JSON parsing failed|Invalid JSON response|Failed to parse JSON)\b/i.test(message ?? "")) return "output-invalid";
  }
  if (name === "ContextOverflowError") return "conversation-too-long";
  if (name === "StructuredOutputError") return "output-invalid";
  if (name === "MessageOutputLengthError") return "output-limit";
  if (/file part media type.*not supported/i.test(searchable)) return "attachment-unsupported";
  if (name === "ProviderAuthError" || (name === "APIError" && status === 401)) return "provider-credentials";
  const transport = [code, message].filter(Boolean).join(" ");
  if (/^Model unavailable:/i.test(message ?? "")) return "model-unavailable";
  const httpStatus = Number(/Provider request failed with HTTP (\d{3})\b/i.exec(message ?? "")?.[1] ?? NaN);
  if (Number.isFinite(httpStatus)) {
    if (status === null && httpStatus === 413) return "provider-request-too-large";
    if (httpStatus === 429) return "rate-limited";
    if (httpStatus === 401) return "provider-credentials";
    if (httpStatus === 402) return "provider-payment-required";
    if (httpStatus === 403) return "provider-access-denied";
    if (httpStatus >= 500 && httpStatus < 600) return "provider-unavailable";
  }
  if (name === "APIError" && /\bENOTFOUND\b|\bEAI_AGAIN\b|^fetch failed$/i.test(transport)) return "network-unavailable";
  if (/\bgetaddrinfo\s+(?:ENOTFOUND|EAI_AGAIN|ETIMEOUT)\b/i.test(transport)) return "network-unavailable";
  if (/\bConnectionRefused\b|\bECONNREFUSED\b|Unable to connect\. Is the computer able to access the url/i.test(transport)
    && !/127\.0\.0\.1|localhost|\[::1\]/.test(transport)) return "provider-unreachable";
  if (/\bECONNRESET\b|socket connection was closed unexpectedly|\bsocket hang up\b/i.test(transport)) return "provider-connection-dropped";
  if (
    name === "MessageAbortedError" ||
    code === "ABORT_ERR" ||
    /\b(?:message\s+)?abort(?:ed)?\b/i.test(searchable)
  ) {
    return "aborted";
  }
  if (
    name === "ProviderHeaderTimeoutError" ||
    code === "UND_ERR_HEADERS_TIMEOUT" ||
    /(?:response\s+)?headers?.{0,20}(?:timed?\s*out|timeout)/i.test(searchable)
  ) {
    return "provider-timeout";
  }
  if (/upstream_(?:incomplete|interrupted|malformed_stream|malformed_response|timeout)|connection reset by server/i.test(searchable)) return "provider-incomplete";
  if (/stream idle timeout|no chunks received|(?:response|stream) stalled|response stopped arriving|connection (?:lost|closed) mid-response/i.test(searchable)) return "provider-incomplete";
  if (/^Decode error \(\d{3} [A-Z]+ /i.test(message ?? "")) return "provider-incomplete";
  if (responseBody?.includes("FreeUsageLimitError") || message?.includes("FreeUsageLimitError")) {
    return "free-model-limit";
  }
  if ((name === "APIError" && (status === 400 || status === 405 || status === 422))
    || (status === null && (httpStatus === 400 || httpStatus === 405 || httpStatus === 422))) {
    const body = errorBody(responseBody) ?? errorBody(message);
    const providerCode = recordValue(recordValue(body, "error"), "code") ?? recordValue(body, "code") ?? code;
    if (providerCode === "context_length_exceeded") return "provider-request-too-large";
    return "provider-request-rejected";
  }
  if (name === "APIError" && (status === 429 || /^(?:too many requests|rate limit(?:ed| exceeded)?)[.!]?$/i.test(message ?? ""))) return "rate-limited";
  if (name === "APIError" && ((status !== null && status >= 500 && status < 600)
    || /^(?:internal server error|bad gateway|service unavailable|provider is overloaded)[.!]?$/i.test(message ?? ""))) return "provider-unavailable";
  return "generic";
}

function errorTitle(kind: OpencodeSessionErrorKind, fallback: string) {
  if (kind === "session-group-assignment") return "Couldn’t assign this conversation to its group";
  if (kind === "config-invalid") return "OpenCode can’t use a config file";
  if (kind === "disk-full") return "Storage error reported";
  if (kind === "database-error") return "OpenWork couldn’t access its saved data";
  if (kind === "aborted") return "Task interrupted";
  if (kind === "provider-timeout") return "Provider did not respond in time";
  if (kind === "provider-incomplete") return "The model response was interrupted";
  if (kind === "provider-unavailable") return "The model couldn’t respond";
  if (kind === "provider-access-denied") return "The provider denied this request";
  if (kind === "workspace-unavailable") return "Can’t reach this workspace";
  if (kind === "provider-credentials") return "Check your model connection";
  if (kind === "rate-limited") return "This model is receiving too many requests";
  if (kind === "provider-request-rejected") return "The provider rejected this request";
  if (kind === "provider-request-too-large") return "This request is too large for the model";
  if (kind === "provider-payment-required") return "Your model provider requires payment";
  if (kind === "provider-budget-exceeded") return "Your model provider’s spending budget has been reached";
  if (kind === "gateway-usage-limit") return "You’ve reached your AI Gateway usage limit";
  if (kind === "conversation-too-long") return "This conversation is too long for the model";
  if (kind === "output-invalid") return "The model couldn’t finish a usable response";
  if (kind === "output-limit") return "The response reached the model’s length limit";
  if (kind === "attachment-unsupported") return "This model can’t read an attached file";
  if (kind === "network-unavailable") return "Can’t reach the model service";
  if (kind === "provider-unreachable") return "Couldn’t reach the model provider";
  if (kind === "provider-connection-dropped") return "Connection to the model dropped";
  if (kind === "model-unavailable") return "This model isn’t available";
  if (kind === "free-model-limit") return "The free starter model is busy right now";
  if (kind === "gateway-auth-required") return GATEWAY_AUTH_REQUIRED_TITLE;
  if (kind === "sandbox-trial-ended") return "This sandbox trial has ended";
  if (kind === "gateway-provider-authentication-failed") return "The provider rejected its credential";
  if (kind === "gateway-provider-permission-denied") return "The provider denied access";
  if (kind === "gateway-selection-required") return "Choose a Gateway model group and credential set";
  return fallback;
}

function errorDescription(kind: OpencodeSessionErrorKind, gatewayAuth: GatewayAuthRequired | null) {
  if (kind === "session-group-assignment") return "Message not sent. Retry sending to finish assigning the group.";
  if (kind === "gateway-selection-required") return "More than one access rule can apply. Open the model picker and select the model with the group and credential set you want, then retry. No credential is selected automatically.";
  if (kind === "disk-full") {
    return "A storage limit was reported by the task runtime or a connected service. This does not necessarily mean your computer is full. Check the affected service or workspace before freeing local disk space.";
  }
  if (kind === "database-error") {
    return "Try again. If this keeps happening, check the available disk space on the device running this task and restart OpenWork. For a cloud workspace, contact its administrator.";
  }
  if (kind === "aborted") {
    return "OpenCode stopped before the task finished. Output and files already produced are kept.";
  }
  if (kind === "provider-timeout") {
    return "The provider connection timed out before a response began. Output and files already produced are kept.";
  }
  if (kind === "provider-incomplete") return "Some steps may have finished. Check before continuing.";
  if (kind === "provider-unavailable") return "Try again, or choose another model.";
  if (kind === "provider-access-denied") return "Choose another model or check your provider’s access settings.";
  if (kind === "workspace-unavailable") return "Check the connection, then try again.";
  if (kind === "provider-credentials") return "Update your connection in model settings.";
  if (kind === "rate-limited") return "Wait a moment, then try again or choose another model.";
  if (kind === "provider-request-too-large") return "The limit can include chat history, tools and files. Start a shorter chat, remove large files or choose another model.";
  if (kind === "provider-payment-required") return "Check your credits or billing with this provider, or choose a model from another provider.";
  if (kind === "provider-budget-exceeded") return "Check your usage or choose a model from another provider. Contact your admin if you need more budget.";
  if (kind === "gateway-usage-limit") return "Wait for your limit to reset, or ask your admin for more.";
  if (kind === "conversation-too-long") return "Start a new conversation with a shorter summary, or choose another model.";
  if (kind === "output-invalid") return "Try again. Check any completed steps before continuing.";
  if (kind === "output-limit") return "Ask for a shorter response or continue from the last completed section.";
  if (kind === "attachment-unsupported") return "Remove the attachment or choose a model that supports this file.";
  if (kind === "network-unavailable") return "Check your connection, then try again.";
  if (kind === "provider-unreachable") return "Try again, or choose another model.";
  if (kind === "provider-connection-dropped") return "Try again. Check any completed steps before continuing.";
  if (kind === "model-unavailable") return "Choose another model to continue.";
  if (kind === "free-model-limit") {
    return "Too many people are using the free model at once. Wait a few minutes and try again, or connect your own model provider in Settings → AI Providers to keep working.";
  }
  if (kind === "gateway-auth-required") {
    return gatewayAuth?.message ?? "Your sign-in for this provider is missing or was revoked. Connect it again, then retry.";
  }
  return null;
}

type GatewayAuthRequired = { authorization?: GatewayModelAuthorization; message: string | null };

function readGatewayAuthorization(cloudProviderId: unknown, credentialSetId: unknown): GatewayModelAuthorization | undefined {
  if (typeof cloudProviderId !== "string" || !/^ipr_[0-7][0-9a-hjkmnp-tv-z]{25}$/.test(cloudProviderId)
    || typeof credentialSetId !== "string" || !/^gcs_[0-7][0-9a-hjkmnp-tv-z]{25}$/.test(credentialSetId)) return undefined;
  return { cloudProviderId, credentialSetId };
}

function detectGatewayAuthRequired(error: unknown, fields: { message: string | null; code: string | null; responseBody: string | null }): GatewayAuthRequired | null {
  const haystack = [fields.message, fields.responseBody, safeStringify(error)].filter(Boolean).join("\n");
  if (!haystack.includes(GATEWAY_AUTH_REQUIRED_ERROR_CODE)) return null;
  for (const candidate of [fields.responseBody, fields.message]) {
    if (!candidate) continue;
    const start = candidate.indexOf("{");
    if (start < 0) continue;
    try {
      const parsed: unknown = JSON.parse(candidate.slice(start));
      const body = recordValue(parsed, "error");
      if (recordValue(body, "code") !== GATEWAY_AUTH_REQUIRED_ERROR_CODE) continue;
      return {
        authorization: readGatewayAuthorization(recordValue(body, "provider_id"), recordValue(body, "credential_set_id")),
        message: firstStringValue([body], ["message"]),
      };
    } catch {
    }
  }
  return {
    message: fields.code === GATEWAY_AUTH_REQUIRED_ERROR_CODE ? fields.message : null,
  };
}

function detectGatewayUsageLimitFromText(fields: ReturnType<typeof sessionErrorFields>): { providerLimit: boolean } | null {
  if (fields.status !== null && fields.status !== 429) return null;
  const message = fields.message ?? "";
  const text = [message, fields.responseBody].filter(Boolean).join("\n");
  if (text.length > 32_000) return null;
  const http429 = fields.status === 429 || /\bHTTP 429\b/.test(message);
  if (!(http429 && text.includes(GATEWAY_USAGE_LIMIT_ERROR_CODE)) && !text.includes(GATEWAY_USAGE_LIMIT_MESSAGE)) return null;
  return { providerLimit: text.includes(`${GATEWAY_USAGE_LIMIT_MESSAGE} for `) };
}

type GatewayProviderAuthFailure = {
  kind: "sandbox-trial-ended" | "gateway-provider-authentication-failed" | "gateway-provider-permission-denied";
  message: string | null;
};

function detectGatewayProviderAuthFailure(fields: ReturnType<typeof sessionErrorFields>): GatewayProviderAuthFailure | null {
  for (const candidate of [fields.responseBody, fields.message]) {
    if (!candidate || candidate.length > 16_384) continue;
    const start = candidate.indexOf("{");
    if (start < 0) continue;
    try {
      const parsed: unknown = JSON.parse(candidate.slice(start));
      const body = recordValue(parsed, "error");
      if (recordValue(body, "source") !== "openwork_gateway") continue;
      const code = recordValue(body, "code");
      if (code === "sandbox_trial_ended") return { kind: "sandbox-trial-ended", message: "Ask a platform admin to reopen this sandbox to use this model." };
      if (code !== "provider_authentication_failed" && code !== "provider_permission_denied") continue;
      return {
        kind: code === "provider_authentication_failed" ? "gateway-provider-authentication-failed" : "gateway-provider-permission-denied",
        message: firstStringValue([body], ["message"]),
      };
    } catch {}
  }
  return null;
}

export const UNEXPECTED_STOP_TITLE = "The task stopped before it finished";
const UNEXPECTED_STOP_DESCRIPTION = "Try again. Check any completed steps before continuing.";

export function looksLikeRawErrorText(text: string): boolean {
  return text.length > 200
    || /^(?:API Error|Error|[A-Z][A-Za-z]*(?:Error|Exception))\b/.test(text)
    || /[{}[\]<>]|\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b|\bE[A-Z]{4,}\b|\b(?:HTTP|status(?: code)?):?\s*[45]\d\d\b|\bat \S+:\d+/.test(text);
}

export function isSessionInterruption(kind?: OpencodeSessionErrorKind) {
  return kind === "aborted" || kind === "provider-timeout" || kind === "provider-incomplete";
}

export function sessionErrorRemediationFirst(kind: OpencodeSessionErrorKind): boolean {
  return kind !== "rate-limited" && kind !== "provider-unavailable" && kind !== "provider-unreachable";
}

function allowsRecoveryPrompt(kind: OpencodeSessionErrorKind, wall?: AutoAccessWall): boolean {
  return kind !== "provider-request-rejected" && kind !== "provider-request-too-large"
    && kind !== "session-group-assignment" && kind !== "provider-budget-exceeded" && (!wall || canRetryAutoAccessWall(wall));
}

export function legacyGatewaySelectionError(text: string) {
  return text.includes("gateway_selection_required") ? presentOpencodeSessionError(text) : null;
}

type SessionErrorAction = { label: string; testId?: string } & (
  { target: "model" } | { target: "connection"; request: DispatchAction }
);

export function sessionErrorAction({ kind, gatewayAuthorization, gatewayFailure }: OpencodeSessionErrorPresentation): SessionErrorAction | null {
  if (gatewayFailure === "openwork_gateway_member_key_rejected" || gatewayFailure === "openwork_gateway_sign_in_required") {
    return {
      label: gatewayFailure === "openwork_gateway_member_key_rejected" ? "Replace key" : "Sign in again",
      testId: "session-error-gateway-connect", target: "connection",
      request: gatewayAuthorization ? { target: "gateway", action: "connect", authorization: gatewayAuthorization }
        : { target: "settings", action: "open", section: "providers" },
    };
  }
  switch (kind) {
    case "gateway-selection-required":
      return { label: "Choose group and credential set", testId: "session-error-gateway-selection", target: "model" };
    case "gateway-auth-required":
    case "provider-credentials":
    case "free-model-limit":
      return {
        label: "Connect", testId: "session-error-gateway-connect", target: "connection",
        request: gatewayAuthorization ? { target: "gateway", action: "connect", authorization: gatewayAuthorization }
          : { target: "settings", action: "open", section: "providers" },
      };
    case "provider-access-denied":
    case "provider-unavailable":
    case "provider-unreachable":
    case "model-unavailable":
    case "rate-limited":
    case "gateway-usage-limit":
    case "provider-request-rejected":
    case "provider-request-too-large":
    case "provider-payment-required":
    case "provider-budget-exceeded":
    case "gateway-provider-authentication-failed":
    case "gateway-provider-permission-denied":
    case "sandbox-trial-ended":
    case "conversation-too-long":
    case "attachment-unsupported":
      return { label: "Change model", target: "model" };
    default:
      return null;
  }
}

function withAttachmentRecoveryHint(text: string) {
  if (!text.includes("file part media type") || !text.includes("not supported")) return text;
  return `${text}\nAn attached file in this conversation uses a format the model can't read. Revert the conversation to before the attachment was sent, or start a new session.`;
}

function withOpenAiTokenRefreshHint(text: string) {
  if (!/Token refresh failed:\s*401/i.test(text)) return text;
  return "OpenAI couldn’t renew the ChatGPT sign-in for this worker. Retry once. If it happens again, reconnect OpenAI under AI Providers → OpenAI → Sign in with ChatGPT.";
}

function normalizeSessionError(text: string) {
  return normalizeErrorText(withOpenAiTokenRefreshHint(withAttachmentRecoveryHint(text)), { cap: 500 }).display;
}

function safeRequestId(value: unknown) {
  return typeof value === "string" && /^[a-zA-Z0-9._:-]{1,128}$/.test(value) ? value : null;
}

function firstGatewayRequestId(records: unknown[]) {
  for (const record of records) {
    const body = firstStringValue([record], ["responseBody", "message", "body"]);
    if (typeof body === "string" && body.length <= 16_384) {
      try {
        const parsed: unknown = JSON.parse(body);
        const error = recordValue(parsed, "error");
        const requestId = safeRequestId(recordValue(error, "request_id"));
        if (requestId) return requestId;
      } catch {}
    }
    const headers = recordValue(record, "responseHeaders");
    if (headers instanceof Headers) {
      const requestId = safeRequestId(headers.get("x-openwork-request-id"));
      if (requestId) return requestId;
    } else if (headers && typeof headers === "object") {
      for (const [name, value] of Object.entries(headers)) {
        if (name.toLowerCase() !== "x-openwork-request-id") continue;
        const requestId = safeRequestId(value);
        if (requestId) return requestId;
      }
    }
  }
  return null;
}

function hasProviderBudgetMarker(error: unknown, responseBody: string | null, providerId: string | null | undefined): boolean {
  if (!providerId || !/^ipr_[0-7][0-9a-hjkmnp-tv-z]{25}$/.test(providerId) || !responseBody || responseBody.length > 16_384) return false;
  if (!isManagedGatewayTransport(providerId, error)) return false;
  try {
    const body = recordValue(JSON.parse(responseBody), "error");
    return recordValue(body, "code") === PROVIDER_BUDGET_ERROR_CODE && recordValue(body, "type") === "usage_limit_error"
      && recordValue(body, "source") === "openwork_gateway" && recordValue(body, "adapter") === GATEWAY_QUOTA_ADAPTER
      && recordValue(body, "provider_id") === providerId;
  } catch { return false; }
}

function sessionErrorFields(error: unknown, fallback: string) {
  const evidence = providerFailureEvidence(error);
  if (typeof error === "string") {
    return {
      name: null,
      message: error.trim() || fallback,
      ...evidence,
      provider: null,
      code: null,
      retries: null,
      responseBody: null,
      requestId: null,
    };
  }
  if (!error || typeof error !== "object") {
    return {
      name: null,
      message: fallback,
      ...evidence,
      provider: null,
      code: null,
      retries: null,
      responseBody: null,
      requestId: null,
    };
  }

  const data = recordValue(error, "data");
  const cause = recordValue(error, "cause");
  const causeData = recordValue(cause, "data");
  const records = [error, data, cause, causeData].filter(Boolean);
  return {
    name: firstStringValue(records, ["name", "type"]),
    message: firstStringValue(records, ["message", "detail", "reason", "error"]),
    ...evidence,
    provider: firstStringValue(records, ["providerID", "providerId", "provider"]),
    code: firstStringValue(records, ["code", "errorCode"])
      ?? providerKeyErrorCode(recordValue(recordValue(data, "metadata"), "providerKeyErrorCode")),
    retries: firstNumberValue(records, ["retries", "retryCount"]),
    responseBody: firstStringValue(records, ["responseBody", "body", "response"]),
    requestId: firstGatewayRequestId(records),
  };
}

function providerCredentialCopy(fields: ReturnType<typeof sessionErrorFields>) {
  const evidence: unknown[] = [fields.message, fields.code];
  const wrapped = /^Provider request failed with HTTP (?:401|403):\s*\{/i.test(fields.message ?? "");
  const body = fields.responseBody?.trimStart().startsWith("{") ? errorBody(fields.responseBody)
    : wrapped ? errorBody(fields.message) : null;
  for (const record of [body, recordValue(body, "error")]) {
    for (const key of ["message", "error_description", "code"]) evidence.push(recordValue(record, key));
  }
  const signals = evidence.filter((value): value is string => typeof value === "string" && value.length <= 256)
    .map((value) => value.trim().toLowerCase().replace(/[.!]$/, ""));
  if (signals.some((value) => ["token refresh failed: 401", "oauth token refresh failed", "oauth refresh failed"].includes(value))) {
    return { signIn: true, title: "Your provider sign-in couldn’t be renewed", description: "Sign in to your provider again in model settings." };
  }
  if (signals.some((value) => ["api key expired", "api key has expired"].includes(value) || providerKeyErrorCode(value) === "api_key_expired")) {
    return { title: "Your API key has expired", description: "Replace your API key in model settings." };
  }
  if (signals.some((value) => ["invalid api key", "api key is invalid"].includes(value) || providerKeyErrorCode(value) === "invalid_api_key")) {
    return { title: "Your API key wasn’t accepted", description: "Check or replace your API key in model settings." };
  }
  return null;
}

export function isProviderCredentialRejection(error: unknown): boolean {
  const fields = sessionErrorFields(error, "");
  const presentation = presentOpencodeSessionError(error);
  const credentialSignal = providerCredentialCopy(fields) !== null;
  if (presentation.kind !== "provider-credentials" && presentation.kind !== "generic") return false;
  if (presentation.autoAccessWall || presentation.gatewayUsage || presentation.openworkModelsLimit) return false;
  if (/\bOpenWork (?:Gateway|Models) (?:API )?key\b/i.test([fields.message, fields.responseBody].filter(Boolean).join(" "))) return false;
  if (fields.status === 429 || (fields.status !== null && fields.status >= 500)) return false;
  return (fields.name === "APIError" && fields.status === 401)
    || /Provider request failed with HTTP 401\b/i.test(fields.message ?? "")
    || credentialSignal;
}

function technicalErrorDetails(error: unknown, fallback: string, fields: ReturnType<typeof sessionErrorFields>) {
  const lines: string[] = [];
  if (fields.name) lines.push(`Error type: ${fields.name}`);
  if (fields.message) lines.push(`Message: ${fields.message}`);
  if (fields.status !== null) lines.push(`Status: ${fields.status}`);
  if (fields.provider) lines.push(`Provider: ${fields.provider}`);
  if (fields.code) lines.push(`Code: ${fields.code}`);
  if (fields.retries !== null) lines.push(`Retries: ${fields.retries}`);
  if (fields.responseBody && fields.responseBody !== fields.message) {
    lines.push(`Response: ${normalizeErrorText(fields.responseBody, { cap: 500 }).display}`);
  }
  if (fields.requestId) lines.push(`Request ID: ${fields.requestId}`);
  if (lines.length > 0) {
    return normalizeErrorText(lines.join("\n"), { cap: 1_500 }).display;
  }

  const serialized = safeStringify(error);
  return normalizeErrorText(serialized && serialized !== "{}" ? serialized : fallback, { cap: 1_500 }).display;
}

const gatewayFailureCopy = {
  openwork_gateway_key_rejected: ["gateway-provider-authentication-failed", "Key rejected", "An organization admin needs to replace this key."],
  openwork_gateway_member_key_rejected: ["gateway-provider-authentication-failed", "Key rejected", "Replace your key in AI Providers or change model."],
  openwork_gateway_out_of_credit: ["provider-payment-required", "Out of credit", "An organization admin needs to add credit to this provider account."],
  openwork_gateway_member_out_of_credit: ["provider-payment-required", "Out of credit", "Add credit to your provider account or change model."],
  openwork_gateway_sign_in_required: ["gateway-auth-required", "Your provider sign-in expired", "Sign in again or change model. Only your sign-in is affected."],
  openwork_gateway_model_denied: ["gateway-provider-permission-denied", "Model not available", "Change model or ask an organization admin for access."],
} as const satisfies Record<GatewayModelError, readonly [OpencodeSessionErrorKind, string, string]>;

export function presentOpencodeSessionError(
  error: unknown, fallback = "Session failed", failedModel?: { providerID?: string | null; modelID?: string | null },
): OpencodeSessionErrorPresentation {
  const wall = autoAccessWallFromError(error);
  if (wall) {
    const copy = autoWallCopy(wall, true);
    return { kind: "generic", title: copy.title, description: copy.detail, technicalDetails: "", recoveryPrompt: allowsRecoveryPrompt("generic", wall) ? interruptedTaskRecoveryPrompt : null, autoAccessWall: wall };
  }
  const fields = sessionErrorFields(error, fallback);
  const failure = gatewayModelFailure(error);
  if (failure) {
    const [kind, title, description] = gatewayFailureCopy[failure];
    const setId = gatewayModelCredentialSetId(failedModel?.modelID);
    const authorization = failure === "openwork_gateway_member_key_rejected" || failure === "openwork_gateway_sign_in_required"
      ? readGatewayAuthorization(failedModel?.providerID, setId) : undefined;
    return {
      kind, title, description, technicalDetails: `Error code: ${failure}`,
      recoveryPrompt: interruptedTaskRecoveryPrompt, gatewayFailure: failure,
      ...(setId && failedModel?.modelID ? { failedModelId: failedModel.modelID } : {}),
      ...(authorization ? { gatewayAuthorization: authorization } : {}),
    };
  }
  const gatewayAuth = detectGatewayAuthRequired(error, fields);
  const gatewayProviderAuth = detectGatewayProviderAuthFailure(fields);
  const gatewaySelection = safeStringify(error)?.includes("gateway_selection_required") === true;
  const gatewayUsage = parseGatewayUsageError(error);
  const openworkModelsLimit = gatewayUsage ? null : parseOpenWorkModelsLimitError(error);
  const providerBudget = fields.status === 429 && hasProviderBudgetMarker(error, fields.responseBody, failedModel?.providerID);
  const gatewayUsageLimit = openworkModelsLimit ? null : gatewayUsage ? { providerLimit: Boolean(gatewayUsage.details.provider) } : detectGatewayUsageLimitFromText(fields);
  const classified = gatewayProviderAuth?.kind ?? (gatewayAuth ? "gateway-auth-required" : gatewaySelection ? "gateway-selection-required" : openworkModelsLimit ? "generic" : providerBudget ? "provider-budget-exceeded" : gatewayUsageLimit ? "gateway-usage-limit" : sessionErrorKind(fields.name, fields.message, fields.code, fields.responseBody, fields.status));
  const credentialCopy = classified === "provider-credentials" || classified === "provider-access-denied"
    || (classified === "generic" && !openworkModelsLimit && (fields.status === null || fields.status === 401 || fields.status === 403))
    ? providerCredentialCopy(fields) : null;
  const embeddedError = classified === "generic" && !openworkModelsLimit && fields.status === 200
    ? errorBody(fields.responseBody) ?? errorBody(fields.message) : null;
  const embeddedType = providerErrorType([recordValue(embeddedError, "error"), embeddedError]);
  const transport = (classified === "generic" || classified === "network-unavailable") && !openworkModelsLimit
    && (fields.status === null || (fields.status === 200 && !embeddedType)) ? fields.transportFailure : null;
  const kind = credentialCopy ? "provider-credentials" : transport ? transportKinds[transport] : classified;
  const endpointRejected = kind === "provider-request-rejected" && (fields.status === 405
    || (fields.status === null && /Provider request failed with HTTP 405\b/i.test(fields.message ?? "")));
  const providerFailed = embeddedType === "api_error";
  const tooLarge = kind === "generic" && fields.status === 413;
  const dailyLimit = kind === "rate-limited" && dailyQuota(errorBody(fields.responseBody) ?? errorBody(fields.message));
  const fallbackTitle = normalizeSessionError(fields.message ?? defaultErrorMessage(fields.name, fallback));
  const canSignIn = kind === "gateway-auth-required" || (kind === "provider-credentials" && (!credentialCopy || credentialCopy.signIn));
  const unexpected = kind === "generic" && !openworkModelsLimit && looksLikeRawErrorText(fallbackTitle);
  const authorization = canSignIn
    ? gatewayAuth?.authorization ?? readGatewayAuthorization(failedModel?.providerID, gatewayModelCredentialSetId(failedModel?.modelID))
    : undefined;
  return {
    kind,
    title: providerFailed ? "The model service reported an error" : tooLarge ? "This request is too large for the model" : dailyLimit ? "This model’s daily limit has been reached" : openworkModelsLimit ? "Your workspace used its OpenWork Models allowance" : unexpected ? UNEXPECTED_STOP_TITLE : credentialCopy?.title ?? errorTitle(kind, fallbackTitle),
    description: gatewayProviderAuth?.message ?? gatewayAuth?.message ?? (authorization ? "Select Connect to sign in, then retry." : credentialCopy?.description)
      ?? (providerFailed ? "Check which steps finished before trying again." : null)
      ?? (endpointRejected ? "This endpoint doesn’t support the request method. Check your provider’s API address or choose another model." : null)
      ?? (kind === "provider-unreachable" && transport === "tls" ? "The provider’s certificate couldn’t be verified. Check the server address and certificate." : null)
      ?? (kind === "provider-request-rejected" ? requestAdvice(errorBody(fields.responseBody) ?? errorBody(fields.message)) : null)
      ?? (tooLarge ? "Try a shorter message, remove large attachments or choose another model." : null)
      ?? (dailyLimit ? "Choose another model or wait for the daily limit to reset." : null)
      ?? (gatewayUsageLimit?.providerLimit ? "Your limit for this provider is used up. Choose a model from another provider, or wait for it to reset." : null)
      ?? (kind === "config-invalid" ? describeOpencodeConfigError(error) ?? fields.message : null)
      ?? (unexpected ? UNEXPECTED_STOP_DESCRIPTION : errorDescription(kind, gatewayAuth)),
    technicalDetails: kind === "gateway-selection-required" ? "Error code: gateway_selection_required\nStatus: 409" : gatewayAuth ? "Error code: openwork_auth_required\nStatus: 401" : technicalErrorDetails(error, fallback, fields),
    recoveryPrompt: allowsRecoveryPrompt(kind) ? interruptedTaskRecoveryPrompt : null,
    ...(gatewayAuth ? { connectUrl: null } : {}),
    ...(authorization ? { gatewayAuthorization: authorization } : {}),
    ...(gatewayUsage ? { gatewayUsage, providerId: fields.provider } : {}),
    ...(openworkModelsLimit ? { openworkModelsLimit } : {}),
  };
}

export function describeOpencodeSessionError(error: unknown, fallback = "Session failed") {
  const presentation = presentOpencodeSessionError(error, fallback);
  return presentation.description
    ? `${presentation.title}\n${presentation.description}`
    : presentation.title;
}

export function sessionErrorPresentationFromUIMessage(message: UIMessage): OpencodeSessionErrorPresentation | null {
  const part = message.parts.find((candidate) => candidate.type === "text");
  if (!part || part.type !== "text") return null;
  const metadata = part.providerMetadata?.opencode;
  if (!metadata || typeof metadata !== "object") return null;
  const sessionError = "sessionError" in metadata
    ? (metadata as { sessionError?: unknown }).sessionError
    : null;
  if (!sessionError || typeof sessionError !== "object") return null;
  const candidate: Partial<OpencodeSessionErrorPresentation> = { ...sessionError };
  if (
    typeof candidate.kind !== "string" ||
    typeof candidate.title !== "string" ||
    !(typeof candidate.description === "string" || candidate.description === null) ||
    typeof candidate.technicalDetails !== "string" ||
    !(typeof candidate.recoveryPrompt === "string" || candidate.recoveryPrompt === null) ||
    !(candidate.connectUrl === undefined || candidate.connectUrl === null || typeof candidate.connectUrl === "string")
  ) {
    return null;
  }
  if (candidate.autoAccessWall !== undefined && !autoAccessWallSchema.safeParse(candidate.autoAccessWall).success) return null;
  if (candidate.gatewayUsage !== undefined && !gatewayUsageErrorEvidenceSchema.safeParse(candidate.gatewayUsage).success) return null;
  if (candidate.gatewayFailure !== undefined && !gatewayModelError(candidate.gatewayFailure)) return null;
  if (candidate.failedModelId !== undefined && !gatewayModelCredentialSetId(candidate.failedModelId)) return null;
  if (candidate.openworkModelsLimit !== undefined && !openWorkModelsLimitSchema.safeParse(candidate.openworkModelsLimit).success) return null;
  if (candidate.providerId !== undefined && candidate.providerId !== null && typeof candidate.providerId !== "string") return null;
  if (candidate.gatewayAuthorization !== undefined) {
    candidate.gatewayAuthorization = readGatewayAuthorization(candidate.gatewayAuthorization?.cloudProviderId, candidate.gatewayAuthorization?.credentialSetId);
  }
  candidate.recoveryPrompt = allowsRecoveryPrompt(candidate.kind, candidate.autoAccessWall)
    ? candidate.recoveryPrompt ?? interruptedTaskRecoveryPrompt : null;
  return candidate as OpencodeSessionErrorPresentation;
}
