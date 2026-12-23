import type { AuthMode, SocialAuthProvider } from "./den-flow";

export const AUTH_ENDPOINTS = {
  signUp: "/api/auth/sign-up/email",
  signIn: "/api/auth/sign-in/email",
  socialStart: "/api/auth/sign-in/social",
  verify: "/api/auth/email-otp/verify-email",
  resend: "/api/auth/email-otp/send-verification-otp",
  loginOptions: "/v1/auth/login-options",
  ssoResolve: "/v1/orgs/sso/resolve",
} as const;

export type AuthEndpoint = typeof AUTH_ENDPOINTS[keyof typeof AUTH_ENDPOINTS] | `/api/auth/callback/${SocialAuthProvider}`;
export type AuthMethod = "email" | SocialAuthProvider;
export type AuthAttempt = {
  mode: AuthMode;
  method: AuthMethod;
  endpoint: AuthEndpoint;
  attempt_id: string;
  journey_id: string;
};

type Responsible = "openwork" | "provider" | "user_account" | "user_action" | "unknown";

const publicCodes = {
  password_too_short: "password_too_short",
  password_too_long: "password_too_long",
  password_missing_uppercase: "password_missing_uppercase",
  password_missing_lowercase: "password_missing_lowercase",
  password_missing_special_character: "password_missing_special_character",
  password_missing_digit: "password_missing_digit",
  password_too_weak: "password_too_weak",
  password_compromised: "password_compromised",
  password_screening_unavailable: "password_screening_unavailable",
  invalid_email: "invalid_email",
  validation_error: "invalid_request",
  invalid_request: "invalid_request",
  invalid_email_or_password: "invalid_credentials",
  invalid_password: "invalid_credentials",
  rate_limited: "rate_limited",
  login_locked: "locked_out",
  single_org_sso_required: "sso_required",
  sso_required: "sso_required",
  email_domain_restricted: "domain_not_allowed",
  single_org_signup_disabled: "signup_disabled",
  email_not_verified: "verification_required",
  invalid_otp: "invalid_verification_code",
  otp_expired: "verification_code_expired",
  too_many_attempts: "verification_attempts_exhausted",
  bot_verification_failed: "bot_verification_failed",
  invalid_origin: "invalid_origin",
  provider_not_found: "provider_unavailable",
  oauth_provider_not_found: "provider_unavailable",
  access_denied: "oauth_denied",
  server_error: "oauth_provider_error",
  temporarily_unavailable: "oauth_provider_error",
  unable_to_get_user_info: "oauth_provider_error",
  invalid_code: "oauth_provider_error",
  failed_to_get_user_info: "oauth_provider_error",
  invalid_callback_request: "oauth_invalid_callback",
  no_code: "oauth_invalid_callback",
  state_not_found: "oauth_invalid_callback",
  state_mismatch: "oauth_invalid_callback",
  state_expired: "oauth_invalid_callback",
  state_security_mismatch: "oauth_invalid_callback",
  state_invalid: "oauth_invalid_callback",
  email_not_found: "oauth_email_unavailable",
  email_does_not_match: "oauth_email_unavailable",
  failed_to_create_user: "server_error",
  failed_to_create_session: "server_error",
  no_callback_url: "server_error",
  internal_server_error: "server_error",
} as const;

type Reason = typeof publicCodes[keyof typeof publicCodes] | "unknown" | "network_error" | "missing_redirect" | "invalid_response";

const responsibility: Record<Reason, Responsible> = {
  password_too_short: "user_action",
  password_too_long: "user_action",
  password_missing_uppercase: "user_action",
  password_missing_lowercase: "user_action",
  password_missing_special_character: "user_action",
  password_missing_digit: "user_action",
  password_too_weak: "user_action",
  password_compromised: "user_action",
  password_screening_unavailable: "openwork",
  invalid_email: "user_action",
  invalid_request: "user_action",
  invalid_credentials: "user_action",
  rate_limited: "unknown",
  locked_out: "user_account",
  sso_required: "user_account",
  domain_not_allowed: "user_account",
  signup_disabled: "openwork",
  verification_required: "user_account",
  invalid_verification_code: "user_action",
  verification_code_expired: "user_action",
  verification_attempts_exhausted: "user_action",
  bot_verification_failed: "unknown",
  invalid_origin: "openwork",
  provider_unavailable: "openwork",
  oauth_denied: "user_action",
  oauth_provider_error: "provider",
  oauth_invalid_callback: "unknown",
  oauth_email_unavailable: "user_account",
  server_error: "openwork",
  missing_redirect: "openwork",
  invalid_response: "openwork",
  network_error: "unknown",
  unknown: "unknown",
};

const publicReasons = new Map<string, Reason>(Object.entries(publicCodes));

function findReason(code: unknown): Reason | undefined {
  return typeof code === "string" ? publicReasons.get(code.toLowerCase()) : undefined;
}

function readProperty(body: unknown, key: string): unknown {
  return body && typeof body === "object" ? Object.getOwnPropertyDescriptor(body, key)?.value : undefined;
}

type ClassifiedAuthFailure = { reason: Reason; responsible: Responsible; status?: number };
type LegacyAuthReason = "network_error" | "verification_failed";
export type AuthFailure = ClassifiedAuthFailure | (Omit<ClassifiedAuthFailure, "reason"> & {
  reason: LegacyAuthReason;
  failure_reason: Reason;
});

function withLegacyReason(failure: ClassifiedAuthFailure, reason: LegacyAuthReason): AuthFailure {
  return failure.reason === reason ? failure : { ...failure, reason, failure_reason: failure.reason };
}

export function authFailure(reason: Reason, status?: number): ClassifiedAuthFailure {
  return { reason, responsible: status !== undefined && status >= 500 ? "openwork" : responsibility[reason], ...(status === undefined ? {} : { status }) };
}

export function classifyAuthFailure(status: number, payload: unknown): ClassifiedAuthFailure {
  const reason = findReason(readProperty(payload, "error")) ?? findReason(readProperty(payload, "code"))
    ?? (status === 429 ? "rate_limited" : status >= 500 ? "server_error" : "unknown");
  return authFailure(reason, status);
}

export function classifySocialCallbackFailure(code: string): AuthFailure {
  return authFailure(code.toLowerCase() === "email_not_verified" ? "oauth_email_unavailable" : findReason(code) ?? "unknown");
}

type Capture = (event: string, properties: Record<string, unknown>) => void;
export type AuthSubmission = "den_auth_submitted" | "den_auth_request_submitted" | "den_auth_verification_submitted" | "den_auth_verification_resend_submitted";

export function createAuthAttemptTracker(capture: Capture, uuid = randomAuthId) {
  let journeyId: string | undefined;
  return {
    resume: (attempt: AuthAttempt) => { journeyId = attempt.journey_id; },
    reset: () => { journeyId = undefined; },
    formShown(mode: AuthMode) {
      capture("den_auth_form_shown", { mode, journey_id: journeyId ??= uuid() });
    },
    prepare(mode: AuthMode, method: AuthMethod, endpoint: AuthEndpoint): AuthAttempt {
      return { mode, method, endpoint, attempt_id: uuid(), journey_id: journeyId ??= uuid() };
    },
    submitted(attempt: AuthAttempt, event: AuthSubmission = "den_auth_request_submitted") {
      capture(event, attempt);
    },
    fail(attempt: AuthAttempt, failure: AuthFailure) {
      capture("den_auth_failed", { ...attempt, ...failure });
    },
  };
}

export function createPrimaryAuthCatch(tracker: ReturnType<typeof createAuthAttemptTracker>) {
  let latestAttempt: AuthAttempt | undefined;
  let caughtFailure: ClassifiedAuthFailure | undefined;
  return {
    start(attempt: AuthAttempt) {
      latestAttempt = attempt;
      caughtFailure = undefined;
      return (failure: ClassifiedAuthFailure) => {
        if (failure.reason === "network_error" || attempt.endpoint === AUTH_ENDPOINTS.ssoResolve) {
          caughtFailure = failure;
        } else {
          tracker.fail(attempt, failure);
        }
      };
    },
    setCaughtFailure(failure: ClassifiedAuthFailure) {
      caughtFailure = failure;
    },
    emit(fallback: () => AuthAttempt) {
      const failure = caughtFailure ?? authFailure("network_error");
      tracker.fail(latestAttempt ?? fallback(), latestAttempt?.endpoint === AUTH_ENDPOINTS.ssoResolve
        ? failure : withLegacyReason(failure, "network_error"));
    },
  };
}

export async function requestAuthAttempt<T extends { response: Response; payload: unknown }>(
  tracker: ReturnType<typeof createAuthAttemptTracker>,
  attempt: AuthAttempt,
  request: (headers: HeadersInit) => Promise<T>,
  event?: AuthSubmission,
  correlate = true,
  reportFailure = (failure: ClassifiedAuthFailure) => tracker.fail(attempt,
    attempt.endpoint === AUTH_ENDPOINTS.verify && failure.status !== undefined
      ? withLegacyReason(failure, "verification_failed") : failure),
): Promise<T> {
  tracker.submitted(attempt, event);
  let result: T;
  try {
    result = await request(correlate ? { "X-Request-Id": attempt.attempt_id } : {});
  } catch (error) {
    reportFailure(authFailure("network_error"));
    throw error;
  }
  if (!result.response.ok) {
    reportFailure(classifyAuthFailure(result.response.status, result.payload));
  }
  return result;
}

const PENDING_SOCIAL_ATTEMPT_KEY = "openwork:web:pending-social-attempt";
const SOCIAL_ATTEMPT_TTL_MS = 10 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function randomAuthId() {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function rememberSocialAttempt(storage: Storage, attempt: AuthAttempt) {
  try {
    storage.setItem(PENDING_SOCIAL_ATTEMPT_KEY, JSON.stringify({ ...attempt, expiresAt: Date.now() + SOCIAL_ATTEMPT_TTL_MS }));
  } catch {
  }
}

export function readSocialAttempt(storage: Storage): AuthAttempt | null {
  try {
    const value = JSON.parse(storage.getItem(PENDING_SOCIAL_ATTEMPT_KEY) ?? "null");
    if (!value || !(value.expiresAt >= Date.now()) || (value.mode !== "sign-in" && value.mode !== "sign-up")
      || (value.method !== "google" && value.method !== "github") || !UUID.test(value.attempt_id)
      || !UUID.test(value.journey_id)) return null;
    const method: SocialAuthProvider = value.method;
    return { mode: value.mode, method, endpoint: `/api/auth/callback/${method}`, attempt_id: value.attempt_id, journey_id: value.journey_id };
  } catch {
    return null;
  }
}

export function clearSocialAttempt(storage: Storage) {
  try {
    storage.removeItem(PENDING_SOCIAL_ATTEMPT_KEY);
  } catch {
  }
}

export function createLoginLookup<T>() {
  const pending = new Map<string, Promise<T>>();
  return (key: string, load: () => Promise<T>) => {
    const current = pending.get(key);
    if (current) return current;
    const request = load().finally(() => pending.delete(key));
    pending.set(key, request);
    return request;
  };
}
