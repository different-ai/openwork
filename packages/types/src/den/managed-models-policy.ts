export type ManagedModelsDenialCode =
  | "managed_models_disabled_for_dpa"
  | "managed_models_disabled_for_hipaa"
  | "managed_models_policy_unavailable"

export type ManagedModelsPolicy =
  | { allowed: true }
  | { allowed: false; code: ManagedModelsDenialCode; message: string }

export class ManagedModelsPolicyError extends Error {
  readonly code: ManagedModelsDenialCode
  readonly status: 403 | 503

  constructor(code: ManagedModelsDenialCode) {
    super(code === "managed_models_disabled_for_hipaa"
      ? "Company-provided models are disabled by the organization's HIPAA mode."
      : code === "managed_models_disabled_for_dpa"
      ? "Company-provided OpenWork Models are unavailable for this organization because a DPA is signed. Permitted customer-key providers and AI Gateway may still be used."
      : "Company-provided OpenWork Models policy could not be verified. Please try again later.")
    this.name = "ManagedModelsPolicyError"
    this.code = code
    this.status = code === "managed_models_policy_unavailable" ? 503 : 403
  }
}

export function readOrganizationMetadata(input: unknown): Record<string, unknown> {
  if (input === null || input === undefined) return {}
  const value: unknown = typeof input === "string" ? JSON.parse(input) : input
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Organization metadata must be a JSON object.")
  }
  return Object.fromEntries(Object.entries(value))
}

export function readHipaaMode(metadata: unknown): boolean {
  if (metadata === undefined) throw new Error("Organization policy is missing.")
  const record = readOrganizationMetadata(metadata)
  if (!("hipaaMode" in record)) return false
  if (typeof record.hipaaMode !== "boolean") throw new Error("Invalid restricted processing policy.")
  return record.hipaaMode
}

export function permitsRestrictedApiPath(path: string, method = "GET"): boolean {
  if (method === "GET" && /^\/v1\/inference-providers(?:\/[\w-]+\/connect)?$/.test(path)) return true
  if (path.includes("%") || path.includes("..") || path.includes("\\") || path.includes("//")) return false
  if (["/", "/health", "/ready", "/v1/me", "/v1/features", "/v1/org", "/v1/organizations", "/v1/bootstrap/workspace"].includes(path)) return true
  if (path.startsWith("/api/auth/") || path.startsWith("/v1/auth/")) return true
  if (/^\/v1\/admin\/(me|organizations(?:\/[\w-]+(?:\/(?:hipaa|capabilities|feature-usage))?)?)$/.test(path)) return true
  return /^\/v1\/org\/(?:members|teams|sso|billing|audit-logs|llm-providers|gateway|inference)(?:\/.*)?$/.test(path)
}

export function permitsStandardProcessing(metadata: unknown): boolean {
  try { return !readHipaaMode(metadata) } catch { return false }
}

export function permitsRestrictedUpstream(url: URL, approvedOrigin: string | undefined): boolean {
  return url.protocol === "https:" && !url.username && !url.password && url.origin === approvedOrigin
}

export function permitsGatewayRoute(metadata: unknown, organizationId: string, pinnedId?: string): boolean {
  try {
    return readHipaaMode(metadata) ? Boolean(organizationId && pinnedId === organizationId) : !pinnedId
  } catch { return false }
}

export function evaluateManagedModelsPolicy(metadata: unknown): ManagedModelsPolicy {
  let parsed: Record<string, unknown>
  try {
    if (readHipaaMode(metadata)) {
      const error = new ManagedModelsPolicyError("managed_models_disabled_for_hipaa")
      return { allowed: false, code: error.code, message: error.message }
    }
    parsed = readOrganizationMetadata(metadata)
    if ("dpaSigned" in parsed && typeof parsed.dpaSigned !== "boolean") {
      throw new Error("dpaSigned must be a boolean when present.")
    }
  } catch {
    const error = new ManagedModelsPolicyError("managed_models_policy_unavailable")
    return { allowed: false, code: error.code, message: error.message }
  }
  if (parsed.dpaSigned === true) {
    const error = new ManagedModelsPolicyError("managed_models_disabled_for_dpa")
    return { allowed: false, code: error.code, message: error.message }
  }
  return { allowed: true }
}

export function assertManagedModelsAllowed(metadata: unknown): void {
  const policy = evaluateManagedModelsPolicy(metadata)
  if (policy.allowed === false) throw new ManagedModelsPolicyError(policy.code)
}
