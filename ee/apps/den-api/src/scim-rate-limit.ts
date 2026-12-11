import { AsyncLocalStorage } from "node:async_hooks"
import { createHmac } from "node:crypto"
import type { ScimProviderTable } from "@openwork-ee/den-db/schema"
import { env } from "./env.js"
import { requestClientIpKey } from "./request-client-ip.js"
import { checkFixedWindowRateLimit } from "./utils/rate-limit.js"

export const SCIM_RATE_LIMIT_WINDOW_MS = 60_000
export const SCIM_ORGANIZATION_RATE_LIMIT = 600
export const SCIM_INVALID_TOKEN_RATE_LIMIT = 20

export type ScimProviderRow = typeof ScimProviderTable.$inferSelect
const scimRequest = new AsyncLocalStorage<ScimProviderRow | null>()

export function hasScimRateLimitContext() {
  return scimRequest.getStore() !== undefined
}

export function getVerifiedScimProvider() {
  return scimRequest.getStore()
}

export function withScimRateLimitContext<T>(provider: ScimProviderRow | null, run: () => T): T {
  return scimRequest.run(provider, run)
}

export function checkScimRateLimit(headers: Headers, provider: ScimProviderRow | null) {
  const key = provider
    ? `scim:organization:${provider.organizationId}`
    : `scim:invalid:${createHmac("sha256", env.betterAuthSecret).update(requestClientIpKey(headers)).digest("hex")}`
  return checkFixedWindowRateLimit(
    key,
    provider ? SCIM_ORGANIZATION_RATE_LIMIT : SCIM_INVALID_TOKEN_RATE_LIMIT,
    SCIM_RATE_LIMIT_WINDOW_MS,
    Date.now(),
  )
}
