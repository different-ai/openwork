import assert from "node:assert/strict";
import test from "node:test";
import {
  AUTH_ENDPOINTS, authFailure, classifyAuthFailure, classifySocialCallbackFailure, createAuthAttemptTracker, createLoginLookup, createPrimaryAuthCatch,
  clearSocialAttempt, readSocialAttempt, rememberSocialAttempt, requestAuthAttempt,
} from "./auth-attempt";

const uuid = /^\p{ASCII_Hex_Digit}{8}-\p{ASCII_Hex_Digit}{4}-4\p{ASCII_Hex_Digit}{3}-[89ab]\p{ASCII_Hex_Digit}{3}-\p{ASCII_Hex_Digit}{12}$/iu;

function harness() {
  const events: { event: string; properties: Record<string, unknown> }[] = [];
  const tracker = createAuthAttemptTracker((event, properties) => events.push({ event, properties }));
  return { tracker, events };
}

test("classifies Den policy and Better Auth response codes without exposing private account outcomes", () => {
  for (const reason of ["password_too_short", "password_too_long", "password_missing_uppercase", "password_missing_lowercase",
    "password_missing_special_character", "password_missing_digit", "password_too_weak", "password_compromised"]) {
    assert.deepEqual(classifyAuthFailure(400, { error: reason }), { reason, responsible: "user_action", status: 400 });
  }
  const cases = [
    [503, { error: "password_screening_unavailable" }, "password_screening_unavailable", "openwork"],
    [400, { code: "INVALID_EMAIL" }, "invalid_email", "user_action"],
    [401, { code: "INVALID_EMAIL_OR_PASSWORD" }, "invalid_credentials", "user_action"],
    [403, { code: "EMAIL_NOT_VERIFIED" }, "verification_required", "user_account"],
    [403, { error: "single_org_sso_required" }, "sso_required", "user_account"],
    [403, { error: "email_domain_restricted" }, "domain_not_allowed", "user_account"],
    [400, { code: "INVALID_OTP" }, "invalid_verification_code", "user_action"],
    [400, { code: "OTP_EXPIRED" }, "verification_code_expired", "user_action"],
    [403, { code: "TOO_MANY_ATTEMPTS" }, "verification_attempts_exhausted", "user_action"],
    [429, { error: "login_locked" }, "locked_out", "user_account"],
    [429, "Too many requests", "rate_limited", "unknown"],
    [500, "Upstream failed", "server_error", "openwork"],
    [422, { code: "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL" }, "unknown", "unknown"],
    [400, { code: "USER_NOT_FOUND" }, "unknown", "unknown"],
    [400, { error: "unexpected.example/token", code: "constructor" }, "unknown", "unknown"],
  ] as const;
  for (const [status, payload, reason, responsible] of cases) {
    assert.deepEqual(classifyAuthFailure(status, payload), { reason, responsible, status });
  }
});

test("links requests to the form impression and retries, and uses the actual follow-on endpoint", async () => {
  const { tracker, events } = harness();
  tracker.formShown("sign-up");
  const signup = tracker.prepare("sign-up", "email", AUTH_ENDPOINTS.signUp);
  await requestAuthAttempt(tracker, signup, async (headers) => {
    assert.equal(new Headers(headers).get("X-Request-Id"), signup.attempt_id);
    return { response: new Response(null, { status: 400 }), payload: { error: "password_too_short" } };
  }, "den_auth_submitted");
  const followOn = tracker.prepare("sign-up", "email", AUTH_ENDPOINTS.signIn);
  await requestAuthAttempt(tracker, followOn, async () => ({
    response: new Response(null, { status: 401 }), payload: { code: "INVALID_EMAIL_OR_PASSWORD" },
  }));
  assert.match(signup.attempt_id, uuid);
  assert.match(signup.journey_id, uuid);
  assert.notEqual(signup.attempt_id, followOn.attempt_id);
  assert.deepEqual(events, [
    { event: "den_auth_form_shown", properties: { mode: "sign-up", journey_id: signup.journey_id } },
    { event: "den_auth_submitted", properties: signup },
    { event: "den_auth_failed", properties: { ...signup, reason: "password_too_short", responsible: "user_action", status: 400 } },
    { event: "den_auth_request_submitted", properties: followOn },
    { event: "den_auth_failed", properties: { ...followOn, reason: "invalid_credentials", responsible: "user_action", status: 401 } },
  ]);
  assert.equal(signup.journey_id, followOn.journey_id);
  tracker.reset();
  assert.notEqual(tracker.prepare("sign-in", "email", AUTH_ENDPOINTS.signIn).journey_id, followOn.journey_id);
});

test("retains the legacy verification failure filter for every OTP HTTP rejection", async () => {
  const { tracker, events } = harness();
  const cases = [
    [400, "INVALID_OTP", "invalid_verification_code", "user_action"],
    [400, "OTP_EXPIRED", "verification_code_expired", "user_action"],
    [403, "TOO_MANY_ATTEMPTS", "verification_attempts_exhausted", "user_action"],
    [400, "UNRECOGNIZED", "unknown", "unknown"],
    [429, null, "rate_limited", "unknown"],
    [503, null, "server_error", "openwork"],
  ] as const;
  for (const [status, code, failure_reason, responsible] of cases) {
    const attempt = tracker.prepare("sign-up", "email", AUTH_ENDPOINTS.verify);
    await requestAuthAttempt(tracker, attempt, async () => ({ response: new Response(null, { status }), payload: { code } }), "den_auth_verification_submitted");
    assert.deepEqual(events.slice(-2), [
      { event: "den_auth_verification_submitted", properties: attempt },
      { event: "den_auth_failed", properties: { ...attempt, reason: "verification_failed", failure_reason, responsible, status } },
    ]);
  }
});

test("primary flow separates SSO throttles from network errors exactly once", async () => {
  const { tracker, events } = harness();
  const preparePrimary = () => tracker.prepare("sign-up", "email", AUTH_ENDPOINTS.signUp);
  const primary = preparePrimary();
  const preflight = tracker.prepare("sign-up", "email", AUTH_ENDPOINTS.ssoResolve);
  const followOn = tracker.prepare("sign-up", "email", AUTH_ENDPOINTS.signIn);

  for (const attempt of [preflight, primary, followOn]) {
    events.length = 0;
    const primaryCatch = createPrimaryAuthCatch(tracker);
    await assert.rejects(requestAuthAttempt(tracker, attempt, async () => { throw new TypeError("Network failure"); },
      undefined, true, primaryCatch.start(attempt)));
    primaryCatch.emit(preparePrimary);
    assert.deepEqual(events.filter(({ event }) => event === "den_auth_failed"), [
      { event: "den_auth_failed", properties: { ...attempt, reason: "network_error", responsible: "unknown" } },
    ]);
  }

  events.length = 0;
  const primaryCatch = createPrimaryAuthCatch(tracker);
  await requestAuthAttempt(tracker, primary, async () => ({ response: new Response(null, { status: 400 }), payload: { error: "password_too_short" } }),
    "den_auth_submitted", true, primaryCatch.start(primary));
  assert.deepEqual(events.filter(({ event }) => event === "den_auth_failed"), [
    { event: "den_auth_failed", properties: { ...primary, reason: "password_too_short", status: 400, responsible: "user_action" } },
  ]);

  events.length = 0;
  await requestAuthAttempt(tracker, preflight, async () => ({ response: new Response(null, { status: 429 }), payload: null }),
    undefined, true, primaryCatch.start(preflight));
  primaryCatch.emit(preparePrimary);
  assert.deepEqual(events.filter(({ event }) => event === "den_auth_failed"), [
    { event: "den_auth_failed", properties: { ...preflight, reason: "rate_limited", status: 429, responsible: "unknown" } },
  ]);

  events.length = 0;
  await requestAuthAttempt(tracker, primary, async () => ({ response: new Response(null), payload: null }),
    "den_auth_submitted", true, primaryCatch.start(primary));
  primaryCatch.emit(preparePrimary);
  assert.deepEqual(events.filter(({ event }) => event === "den_auth_failed"), [
    { event: "den_auth_failed", properties: { ...primary, reason: "network_error", responsible: "unknown" } },
  ]);
});

test("reports the verification denominator, verification network failure, and resend refusal", async () => {
  const { tracker, events } = harness();
  const verify = tracker.prepare("sign-up", "email", AUTH_ENDPOINTS.verify);
  await assert.rejects(requestAuthAttempt(tracker, verify, async () => { throw new TypeError("Sensitive network detail"); }, "den_auth_verification_submitted"));
  const resend = tracker.prepare("sign-up", "email", AUTH_ENDPOINTS.resend);
  await requestAuthAttempt(tracker, resend, async () => ({ response: new Response(null, { status: 429 }), payload: null }), "den_auth_verification_resend_submitted");
  assert.deepEqual(events, [
    { event: "den_auth_verification_submitted", properties: verify },
    { event: "den_auth_failed", properties: { ...verify, reason: "network_error", responsible: "unknown" } },
    { event: "den_auth_verification_resend_submitted", properties: resend },
    { event: "den_auth_failed", properties: { ...resend, reason: "rate_limited", responsible: "unknown", status: 429 } },
  ]);
});

test("separates social start and callback attempts and restores the journey on callback", async () => {
  const { tracker, events } = harness();
  const social = tracker.prepare("sign-in", "github", AUTH_ENDPOINTS.socialStart);
  await requestAuthAttempt(tracker, social, async (headers) => {
    assert.equal(new Headers(headers).has("X-Request-Id"), false);
    return { response: new Response(null, { status: 404 }), payload: { code: "PROVIDER_NOT_FOUND" } };
  }, "den_auth_submitted", false);
  tracker.fail(social, authFailure("missing_redirect", 200));
  const callback = tracker.prepare("sign-in", "github", "/api/auth/callback/github");
  const storage = new Map<string, string>();
  const sessionStorage: Storage = {
    get length() { return storage.size; },
    key: (index) => [...storage.keys()][index] ?? null,
    clear: () => storage.clear(),
    setItem: (key, value) => { storage.set(key, value); },
    getItem: (key) => storage.get(key) ?? null,
    removeItem: (key) => { storage.delete(key); },
  };
  rememberSocialAttempt(sessionStorage, callback);
  const pending = readSocialAttempt(sessionStorage);
  assert.ok(pending);
  assert.deepEqual(pending, callback);
  clearSocialAttempt(sessionStorage);
  assert.equal(readSocialAttempt(sessionStorage), null);
  assert.notEqual(social.attempt_id, callback.attempt_id);
  const reloaded = harness();
  reloaded.tracker.resume(pending);
  reloaded.tracker.submitted(pending);
  reloaded.tracker.fail(pending, classifySocialCallbackFailure("access_denied"));
  assert.deepEqual(events.slice(1).map(({ properties }) => properties.reason), ["provider_unavailable", "missing_redirect"]);
  assert.deepEqual(reloaded.events, [
    { event: "den_auth_request_submitted", properties: callback },
    { event: "den_auth_failed", properties: { ...callback, reason: "oauth_denied", responsible: "user_action" } },
  ]);
  assert.equal(reloaded.tracker.prepare("sign-in", "github", AUTH_ENDPOINTS.socialStart).journey_id, social.journey_id);
  assert.equal(classifySocialCallbackFailure("account_already_linked_to_different_user").reason, "unknown");
});

test("lookup shares only matching pending requests and releases failures", async () => {
  const lookup = createLoginLookup<number>();
  let calls = 0;
  const load = async () => ++calls;
  assert.deepEqual(await Promise.all([lookup("a", load), lookup("a", load), lookup("b", load)]), [1, 1, 2]);
  await assert.rejects(lookup("a", async () => { throw new Error("offline"); }));
  assert.equal(await lookup("a", load), 3);
});
