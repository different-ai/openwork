export const GATEWAY_LITELLM_SIGN_IN_OUTCOMES = ["verified", "connected", "litellm_rejected", "missing_models", "failed"] as const;
export type GatewayLiteLlmSignInOutcome = (typeof GATEWAY_LITELLM_SIGN_IN_OUTCOMES)[number];
export const GATEWAY_LITELLM_SIGN_IN_STEPS = ["identity_provider", "token_exchange", "identity", "litellm"] as const;
export type GatewayLiteLlmSignInStep = (typeof GATEWAY_LITELLM_SIGN_IN_STEPS)[number];

/**
 * The most recent member sign-in through a LiteLLM token sign-in provider.
 * `code` is a stable machine code (an OpenWork error code, `idp_<error>` from
 * the identity provider, or a LiteLLM rejection reason); no message text is
 * stored, so the admin screen words it.
 */
export interface GatewayLiteLlmSignInCheck {
  at: string;
  memberId: string;
  memberName: string | null;
  outcome: GatewayLiteLlmSignInOutcome;
  step: GatewayLiteLlmSignInStep | null;
  code: string | null;
  httpStatus: number | null;
}

/** The admin setup checklist steps for company SSO sign-in, in order. */
export const GATEWAY_LITELLM_SETUP_STEPS = ["issuer", "redirect-uri", "client", "scope", "access", "litellm", "people"] as const;
export type GatewayLiteLlmSetupStep = (typeof GATEWAY_LITELLM_SETUP_STEPS)[number];

const LITELLM_SIGN_IN_FIX_STEPS = new Map<string, GatewayLiteLlmSetupStep>([
  ["oauth_issuer_mismatch", "issuer"],
  ["idp_invalid_request", "client"], ["idp_unsupported_response_type", "client"], ["idp_invalid_client", "client"], ["idp_unauthorized_client", "client"], ["oauth_invalid_client", "client"],
  ["idp_invalid_scope", "scope"], ["idp_access_denied", "scope"], ["oauth_token_response_invalid", "scope"], ["oauth_token_exchange_failed", "scope"],
  ["oauth_access_token_not_jwt", "scope"], ["oauth_refresh_token_required", "scope"],
]);

/**
 * Which setup step a saved sign-in failure belongs to. `fix` means an
 * administrator has to change a setting; otherwise the person can try again.
 */
export function gatewayLiteLlmSignInFailure(check: Pick<GatewayLiteLlmSignInCheck, "outcome" | "code">): { step: GatewayLiteLlmSetupStep; fix: boolean } | null {
  if (check.outcome === "verified") return null;
  if (check.outcome === "missing_models" || check.outcome === "litellm_rejected") return { step: "litellm", fix: true };
  if (check.outcome === "connected") return { step: "litellm", fix: check.code === "litellm_invalid_url" };
  const step = check.code ? LITELLM_SIGN_IN_FIX_STEPS.get(check.code) : undefined;
  return step ? { step, fix: true } : { step: "people", fix: false };
}
