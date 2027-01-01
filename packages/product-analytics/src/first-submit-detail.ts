const AUTO_ACCESS_CODES = [
  "desktop_update_required",
  "anonymous_unavailable",
  "anonymous_limit_exceeded",
  "anonymous_capacity_exceeded",
  "anonymous_new_identity_capped",
  "free_allowance_exhausted",
  "free_auto_busy",
  "free_not_enrolled",
  "free_not_offered",
  "admin_disabled",
  "not_eligible",
  "member_free_policy_denied",
  "managed_models_disabled_for_dpa",
  "desktop_build_unverified",
  "desktop_app_required",
  "email_verification_required",
  "free_sandbox_ended",
  "free_disabled",
  "inference_disabled",
  "free_principal_rejected",
  "free_member_unavailable",
  "managed_models_policy_unavailable",
  "request_log_unavailable",
  "free_inference_upstream_error",
  "free_inference_upstream_unavailable",
  "model_sync_pending",
] as const;

const FIRST_SUBMIT_DETAILS = [
  ...AUTO_ACCESS_CODES,
  "archive_held",
  "model_unavailable",
  "model_transition",
  "admission_unknown",
  "runtime",
  "remote_attachment",
  "draft_changed",
  "file_review",
  "attachment_upload_failed",
  "send_failed",
  "auto_access_limit",
  "auto_access_unavailable",
  "gateway_auth_required",
  "gateway_provider_authentication_failed",
  "gateway_provider_permission_denied",
  "provider_credentials",
  "provider_access_denied",
  "provider_payment_required",
  "request_rejected",
  "sandbox_trial_ended",
  "gateway_selection_required",
  "free_model_limit",
  "provider_unavailable",
  "model_retired",
  "allowance_exhausted",
  "gateway_usage_limit",
  "provider_budget_exceeded",
  "rate_limited",
  "attachment_unsupported",
  "network_unavailable",
  "provider_unreachable",
  "provider_timeout",
  "provider_connection_dropped",
  "unknown",
] as const;

export type FirstSubmitDetail = (typeof FIRST_SUBMIT_DETAILS)[number];

const autoAccessCodes: ReadonlySet<string> = new Set(AUTO_ACCESS_CODES);
const firstSubmitDetails: ReadonlySet<string> = new Set(FIRST_SUBMIT_DETAILS);

export function isFirstSubmitAutoAccessCode(value: unknown): value is (typeof AUTO_ACCESS_CODES)[number] {
  return typeof value === "string" && autoAccessCodes.has(value);
}

export function isFirstSubmitDetail(value: unknown): value is FirstSubmitDetail {
  return typeof value === "string" && firstSubmitDetails.has(value);
}
