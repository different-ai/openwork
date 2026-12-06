import { AsyncLocalStorage } from "node:async_hooks"
import { randomUUID } from "node:crypto"
import type { MiddlewareHandler } from "hono"
import { appLogger } from "../../observability/logger.js"

const logger = appLogger.child({ component: "auth" })
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const methods = {
  "/api/auth/sign-up/email": "POST",
  "/api/auth/sign-in/email": "POST",
  "/api/auth/sign-in/social": "POST",
  "/api/auth/callback/google": "GET",
  "/api/auth/callback/github": "GET",
  "/api/auth/email-otp/verify-email": "POST",
  "/api/auth/email-otp/send-verification-otp": "POST",
  "/v1/auth/login-options": "GET",
  "/v1/orgs/sso/resolve": "GET",
} as const

type Endpoint = keyof typeof methods

const reasons = {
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
  user_already_exists: "account_already_exists",
  user_already_exists_use_another_email: "account_already_exists",
  user_not_found: "account_not_found",
  account_already_linked_to_different_user: "account_already_linked",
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
} as const

type AuthReason = typeof reasons[keyof typeof reasons] | "missing_redirect" | "unknown"
const attemptScope = new AsyncLocalStorage<{ endpoint: Endpoint; attemptId: string; reason?: AuthReason }>()

function uuid(value: unknown): string | undefined {
  return typeof value === "string" && UUID.test(value) ? value : undefined
}

const reasonsByCode = new Map<string, AuthReason>(Object.entries(reasons))

function reasonFromCode(code: unknown): AuthReason | undefined {
  return typeof code === "string" ? reasonsByCode.get(code.toLowerCase()) : undefined
}

function readProperty(body: unknown, key: string): unknown {
  return body && typeof body === "object" ? Object.getOwnPropertyDescriptor(body, key)?.value : undefined
}

export function setAuthAttemptReason(code: keyof typeof reasons) {
  const attempt = attemptScope.getStore()
  if (attempt) attempt.reason = reasons[code]
}

export function correlateSocialCallbackAttempt(id: unknown) {
  const attempt = attemptScope.getStore()
  const attemptId = uuid(id)
  if (attemptId && attempt?.endpoint.startsWith("/api/auth/callback/")) attempt.attemptId = attemptId
}

function isAttemptEndpoint(path: string): path is Endpoint {
  return Object.hasOwn(methods, path)
}

export function authAttemptEndpoint(method: string, path: string): Endpoint | undefined {
  const endpoint = path.replace(/\/+$/, "")
  return isAttemptEndpoint(endpoint) && methods[endpoint] === method ? endpoint : undefined
}

function locationError(response: Response) {
  const location = response.headers.get("location")
  try {
    return location && response.status >= 300 && response.status < 400
      ? new URL(location, "https://auth.invalid").searchParams.get("error") : null
  } catch {
    return null
  }
}

export async function authResponseReason(endpoint: Endpoint, response: Response): Promise<AuthReason | null> {
  const status = response.status
  if (endpoint.startsWith("/api/auth/callback/")) {
    const code = locationError(response)
    if (code !== null) {
      return code.toLowerCase() === "email_not_verified" ? "oauth_email_unavailable" : reasonFromCode(code) ?? "unknown"
    }
  }

  if (status < 400 && endpoint !== "/api/auth/sign-in/social") return null
  const body: unknown = response.headers.get("content-type")?.includes("application/json")
    ? await response.clone().json().catch(() => null)
    : null
  if (status < 400) {
    const url = readProperty(body, "url")
    return (typeof url === "string" && url.trim()) || response.headers.get("location")?.trim() ? null : "missing_redirect"
  }
  return reasonFromCode(readProperty(body, "error")) ?? reasonFromCode(readProperty(body, "code"))
    ?? (status === 429 ? "rate_limited" : status >= 500 ? "server_error" : "unknown")
}

export function createAuthAttemptObserver(log = logger.info): MiddlewareHandler {
  return async (c, next) => {
    const endpoint = authAttemptEndpoint(c.req.method, c.req.path)
    if (!endpoint) return next()

    const attempt: NonNullable<ReturnType<typeof attemptScope.getStore>> = {
      endpoint, attemptId: uuid(c.req.header("X-Request-Id")) ?? randomUUID(),
    }
    await attemptScope.run(attempt, async () => {
      await next()
      const reason = attempt.reason ?? await authResponseReason(endpoint, c.res)
      log("auth attempt outcome", {
        endpoint,
        status: c.res.status,
        reason: reason ?? "success",
        attempt_id: attempt.attemptId,
      })
    })
  }
}

export const observeAuthAttempt = createAuthAttemptObserver()
