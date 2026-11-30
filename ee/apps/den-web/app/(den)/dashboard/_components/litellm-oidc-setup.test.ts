import assert from "node:assert/strict";
import { test } from "node:test";
import type { GatewayLiteLlmSignInCheck } from "@openwork/types/den/gateway";
import { liteLlmOidcFailure, liteLlmOidcSetupSteps, liteLlmOidcSetupSummary, type LiteLlmOidcSetupInput } from "./litellm-oidc-setup";

const saved: LiteLlmOidcSetupInput = {
  issuer: "https://idp.example.test/oauth2/default",
  callbackUrl: "https://api.example.test/v1/inference-providers/oauth/callback",
  clientIdSaved: true,
  secretSaved: true,
  scope: "litellm",
  modelCount: 2,
  hasAccess: true,
  signedInCount: 0,
  check: null,
  timeZone: "UTC",
};

function check(fields: Partial<GatewayLiteLlmSignInCheck>): GatewayLiteLlmSignInCheck {
  return { at: "2026-11-29T15:04:00.000Z", memberId: "member_1", memberName: "Sam", outcome: "failed", step: null, code: null, httpStatus: null, ...fields };
}

function statuses(input: LiteLlmOidcSetupInput) {
  return Object.fromEntries(liteLlmOidcSetupSteps(input).map((step) => [step.id, step.status]));
}

test("a fresh provider lists what is still to do and claims nothing unchecked", () => {
  const steps = liteLlmOidcSetupSteps({ ...saved, issuer: "", clientIdSaved: false, secretSaved: false, scope: "", modelCount: 0, hasAccess: false });
  assert.deepEqual(steps.map((step) => [step.id, step.status]), [
    ["issuer", "current"], ["redirect-uri", "current"], ["client", "current"], ["scope", "current"],
    ["access", "current"], ["litellm", "current"], ["people", "waiting"],
  ]);
  assert.deepEqual(steps.find((step) => step.id === "redirect-uri")?.offers, ["copy-redirect-uri"]);
});

test("saved settings before anyone signs in are not shown as working", () => {
  const steps = liteLlmOidcSetupSteps(saved);
  assert.deepEqual(statuses(saved), { issuer: "done", "redirect-uri": "current", client: "done", scope: "current", access: "done", litellm: "current", people: "current" });
  assert.match(steps.find((step) => step.id === "client")?.description ?? "", /Not checked yet/);
  assert.equal(liteLlmOidcSetupSummary(steps), "3 of 7 steps done.");
});

test("people signed in before any check was saved still leave the settings to the next sign-in", () => {
  const input = { ...saved, signedInCount: 1 };
  const steps = liteLlmOidcSetupSteps(input);
  assert.deepEqual(statuses(input), { issuer: "done", "redirect-uri": "current", client: "done", scope: "current", access: "done", litellm: "current", people: "done" });
  for (const id of ["redirect-uri", "client", "scope", "litellm"]) {
    const description = steps.find((step) => step.id === id)?.description ?? "";
    assert.match(description, /The next sign-in checks it\./, id);
    assert.doesNotMatch(description, /first sign-in/, id);
  }
});

test("a verified sign-in proves every step", () => {
  const input = { ...saved, signedInCount: 1, check: check({ outcome: "verified" }) };
  const steps = liteLlmOidcSetupSteps(input);
  assert.ok(steps.every((step) => step.status === "done"));
  assert.equal(steps.at(-1)?.description, "1 person signed in. Sam signed in on Nov 29, 3:04 PM.");
  assert.equal(liteLlmOidcSetupSummary(steps), "Company SSO sign-in works.");
});

test("a rejected client secret fails the client step and proves the redirect URI", () => {
  const input = { ...saved, check: check({ step: "token_exchange", code: "oauth_invalid_client", httpStatus: 401 }) };
  const steps = liteLlmOidcSetupSteps(input);
  assert.deepEqual(statuses(input), { issuer: "done", "redirect-uri": "done", client: "failed", scope: "current", access: "done", litellm: "current", people: "waiting" });
  assert.match(steps.find((step) => step.id === "client")?.description ?? "", /client secret.*Sam tried on Nov 29, 3:04 PM\.$/);
  assert.equal(liteLlmOidcSetupSummary(steps), "1 step needs a fix.");
});

test("an access policy refusal at the identity provider fails the scope step only", () => {
  const input = { ...saved, check: check({ step: "identity_provider", code: "idp_access_denied" }) };
  assert.deepEqual(statuses(input), { issuer: "done", "redirect-uri": "done", client: "done", scope: "failed", access: "done", litellm: "current", people: "waiting" });
  // The identity provider redirected back, but the token endpoint never checked the secret.
  assert.equal(liteLlmOidcSetupSteps(input).find((step) => step.id === "client")?.title, "Client ID and secret saved");
});

test("a token LiteLLM cannot check proves the client but fails the scope", () => {
  const input = { ...saved, check: check({ step: "token_exchange", code: "oauth_access_token_not_jwt" }) };
  const steps = liteLlmOidcSetupSteps(input);
  assert.equal(steps.find((step) => step.id === "client")?.title, "Client ID and secret work");
  assert.equal(steps.find((step) => step.id === "scope")?.status, "failed");
});

test("an issuer outage before the redirect is a retry and proves nothing after it", () => {
  // The issuer answered when the admin saved, so an outage later is not a setting to fix.
  const input = { ...saved, check: check({ step: "identity_provider", code: "oauth_provider_unavailable" }) };
  assert.deepEqual(statuses(input), { issuer: "done", "redirect-uri": "current", client: "done", scope: "current", access: "done", litellm: "current", people: "current" });
  assert.match(liteLlmOidcSetupSteps(input).at(-1)?.description ?? "", /^Last try: OpenWork could not reach the issuer/);
});

test("an issuer that names itself differently fails the issuer step", () => {
  const input = { ...saved, check: check({ step: "identity_provider", code: "oauth_issuer_mismatch" }) };
  assert.equal(statuses(input).issuer, "failed");
});

test("LiteLLM rejecting the token proves the identity provider steps", () => {
  const input = { ...saved, signedInCount: 1, check: check({ outcome: "litellm_rejected", step: "litellm", code: "jwt_mismatch", httpStatus: 401 }) };
  const steps = liteLlmOidcSetupSteps(input);
  assert.deepEqual(statuses(input), { issuer: "done", "redirect-uri": "done", client: "done", scope: "done", access: "done", litellm: "failed", people: "done" });
  assert.match(steps.find((step) => step.id === "litellm")?.description ?? "", /JWT_PUBLIC_KEY_URL/);
});

test("an unreachable LiteLLM or an abandoned sign-in asks for a retry, not a fix", () => {
  const unreachable = liteLlmOidcSetupSteps({ ...saved, check: check({ outcome: "connected", step: "litellm", code: "litellm_unreachable" }) });
  assert.ok(unreachable.every((step) => step.status !== "failed"));
  assert.match(unreachable.find((step) => step.id === "litellm")?.description ?? "", /could not reach LiteLLM/);

  const abandoned = liteLlmOidcSetupSteps({ ...saved, check: check({ step: "identity_provider", code: "idp_no_code" }) });
  assert.ok(abandoned.every((step) => step.status !== "failed"));
  const people = abandoned.find((step) => step.id === "people");
  assert.equal(people?.status, "current");
  assert.equal(people?.description, "Last try: The person did not finish signing in. They can try again. Sam tried on Nov 29, 3:04 PM.");
});

test("people already signed in stay done when a later try fails", () => {
  const steps = liteLlmOidcSetupSteps({ ...saved, signedInCount: 3, check: check({ step: "identity_provider", code: "idp_temporarily_unavailable" }) });
  const people = steps.find((step) => step.id === "people");
  assert.equal(people?.status, "done");
  assert.match(people?.description ?? "", /^3 people signed in\. Last try: The identity provider was having trouble/);
});

test("no public API address blocks the redirect step until someone gets back", () => {
  assert.equal(statuses({ ...saved, callbackUrl: null })["redirect-uri"], "blocked");
});

test("every saved failure code maps to one step", () => {
  const codes = [
    "oauth_issuer_mismatch", "oauth_provider_unavailable", "oauth_identity_invalid", "oauth_identity_unavailable", "oauth_invalid_client",
    "oauth_invalid_grant", "oauth_token_exchange_failed", "oauth_token_response_invalid", "oauth_access_token_not_jwt", "oauth_refresh_token_required",
    "oauth_token_endpoint_unreachable", "oauth_token_endpoint_unavailable", "oauth_callback_failed", "access_changed",
    "idp_access_denied", "idp_invalid_scope", "idp_unauthorized_client", "idp_invalid_request", "idp_invalid_client", "idp_consent_required",
    "idp_login_required", "idp_interaction_required", "idp_unsupported_response_type", "idp_server_error", "idp_temporarily_unavailable", "idp_other", "idp_no_code",
  ];
  const fallback = liteLlmOidcFailure({ outcome: "failed", code: "not_a_code" })?.message;
  for (const code of codes) {
    const failure = liteLlmOidcFailure({ outcome: "failed", code });
    assert.ok(failure, code);
    // Only codes with no known cause fall back to the generic advice.
    assert.equal(failure.message === fallback, code === "idp_other" || code === "oauth_callback_failed", code);
  }
  assert.equal(liteLlmOidcFailure({ outcome: "verified", code: null }), null);
  assert.equal(liteLlmOidcFailure({ outcome: "missing_models", code: "missing_models" })?.step, "litellm");
});
