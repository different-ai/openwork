import assert from "node:assert/strict";
import { test } from "node:test";
import { GATEWAY_LITELLM_SETUP_STEPS, gatewayLiteLlmSignInFailure } from "../src/den/gateway-litellm-sign-in.ts";

const failed = (code: string | null) => gatewayLiteLlmSignInFailure({ outcome: "failed", code });

test("a verified sign-in has nothing to fix", () => {
  assert.equal(gatewayLiteLlmSignInFailure({ outcome: "verified", code: null }), null);
});

test("each setting an administrator must change points at the step that changes it", () => {
  const cases: Array<[string, (typeof GATEWAY_LITELLM_SETUP_STEPS)[number]]> = [
    ["oauth_issuer_mismatch", "issuer"],
    ["idp_invalid_request", "client"], ["idp_unsupported_response_type", "client"], ["idp_invalid_client", "client"],
    ["idp_unauthorized_client", "client"], ["oauth_invalid_client", "client"],
    ["idp_invalid_scope", "scope"], ["idp_access_denied", "scope"], ["oauth_token_response_invalid", "scope"],
    ["oauth_token_exchange_failed", "scope"], ["oauth_access_token_not_jwt", "scope"], ["oauth_refresh_token_required", "scope"],
  ];
  for (const [code, step] of cases) assert.deepEqual(failed(code), { step, fix: true }, code);
});

test("outages, abandoned or stale sign-ins and unknown errors are retries, not fixes", () => {
  for (const code of ["oauth_provider_unavailable", "oauth_identity_invalid", "oauth_invalid_grant", "oauth_token_endpoint_unavailable",
    "oauth_token_endpoint_unreachable", "idp_login_required", "idp_other", "something_new", null]) {
    assert.deepEqual(failed(code), { step: "people", fix: false }, String(code));
  }
});

test("LiteLLM refusing the token or listing no models is a LiteLLM setting", () => {
  assert.deepEqual(gatewayLiteLlmSignInFailure({ outcome: "litellm_rejected", code: "jwt_invalid" }), { step: "litellm", fix: true });
  assert.deepEqual(gatewayLiteLlmSignInFailure({ outcome: "missing_models", code: null }), { step: "litellm", fix: true });
  // Signed in, but LiteLLM could not be asked: a wrong URL is a setting, anything else a retry.
  assert.deepEqual(gatewayLiteLlmSignInFailure({ outcome: "connected", code: "litellm_invalid_url" }), { step: "litellm", fix: true });
  assert.deepEqual(gatewayLiteLlmSignInFailure({ outcome: "connected", code: "litellm_unreachable" }), { step: "litellm", fix: false });
});
