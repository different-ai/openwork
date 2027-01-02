const INTERNAL_RESPONSE_HEADERS = new Set([
  "alt-svc",
  "cf-cache-status",
  "cf-ray",
  "rndr-id",
  "server",
  "via",
  "x-amzn-trace-id",
  "x-envoy-upstream-service-time",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-prefix",
  "x-forwarded-proto",
  "x-real-ip",
  "x-render-origin-server",
  "x-request-id",
  "x-vercel-id",
])
const SAFE_X_RESPONSE_HEADERS = new Set(["x-content-type-options", "x-robots-tag", "x-audit-next-cursor", "x-audit-snapshot-at", "x-audit-resource-scope", "x-openwork-work-wait", "x-config-automations-omitted"])
const CHAT_ALLOWANCE_HEADERS = new Set(["x-openwork-error-code", "x-openwork-usage-state", "x-should-retry",
  "x-openwork-limit-window-type", "x-openwork-limit-reset-at"])

function isInternalResponseHeader(name: string) {
  const normalized = name.toLowerCase()
  return !SAFE_X_RESPONSE_HEADERS.has(normalized)
    && (INTERNAL_RESPONSE_HEADERS.has(normalized) || normalized.startsWith("x-"))
}

function sanitizeExposeHeaders(headers: Headers) {
  const exposedHeaders = headers.get("access-control-expose-headers")
  if (!exposedHeaders) return

  const safeHeaders = exposedHeaders
    .split(",")
    .map((header) => header.trim())
    .filter((header) => header && !isInternalResponseHeader(header))
  if (safeHeaders.length > 0) {
    headers.set("access-control-expose-headers", safeHeaders.join(", "))
  } else {
    headers.delete("access-control-expose-headers")
  }
}

export function sanitizePublicResponseHeaders(headers: Headers, path?: string, status?: number) {
  const chatLimit = status === 429 && (path === "/v1/internal/cloud-chats/responses" || path === "/v1/internal/cloud-chats/chat/completions")
    && headers.get("x-openwork-usage-state") === "blocked"
  const internalHeaders: string[] = []
  headers.forEach((_value, name) => {
    if (isInternalResponseHeader(name) && !(chatLimit && CHAT_ALLOWANCE_HEADERS.has(name))) internalHeaders.push(name)
  })
  for (const name of internalHeaders) headers.delete(name)
  sanitizeExposeHeaders(headers)
}

export const ROBOTS_HEADER = "X-Robots-Tag"
export const NO_INDEX = "noindex, nofollow, noarchive"

export async function noIndex(c: { header: (name: string, value: string) => void }, next: () => Promise<void>) {
  await next()
  c.header(ROBOTS_HEADER, NO_INDEX)
}
