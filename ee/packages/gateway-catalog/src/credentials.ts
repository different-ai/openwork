import { liteLlmEntraScope, liteLlmOidcSettings } from "@openwork-ee/gateway-catalog/litellm"
import { GATEWAY_MEMBER_SIGN_IN_CREDENTIAL_KINDS, gatewayMemberSignInMethod } from "@openwork/types/den/inference"

const memberCredentialKinds = new Set<string>(Object.values(GATEWAY_MEMBER_SIGN_IN_CREDENTIAL_KINDS))

/** Describes a provider configuration, not whether a member has access or is signed in. */
export function describeMemberAuth(provider: { provider_id: string; settings: unknown }) {
  const method = gatewayMemberSignInMethod(provider.provider_id, {
    liteLlmEntraSignIn: liteLlmEntraScope(provider) !== null,
    liteLlmOidcSignIn: liteLlmOidcSettings(provider) !== null,
  })
  return method ? { method, credentialKind: GATEWAY_MEMBER_SIGN_IN_CREDENTIAL_KINDS[method] } : null
}

/** Only pass env names from the trusted catalog, never request bodies or stored custom config. */
export function inferenceCredentialEnvNames(trustedEnvNames: readonly string[]): string[] {
  const ranked = [...new Set(trustedEnvNames)].flatMap((name) => {
    if (!/^[A-Z][A-Z0-9_]*$/.test(name)
      || /(?:^|_)(?:RESOURCE|PROJECT|LOCATION|REGION|ACCOUNT|TENANT|ENDPOINT|URL|SETTINGS|INPUT|OUTPUT)(?:_|$)/.test(name)) return []
    const rank = /(?:^|_)API_KEY$/.test(name) ? 0
      : /(?:^|_)API_TOKEN$/.test(name) ? 1
        : /(?:^|_)BEARER_TOKEN$/.test(name) ? 2 : null
    return rank === null ? [] : [{ name, rank }]
  })
  return ranked.sort((left, right) => left.rank - right.rank).map(({ name }) => name)
}

/** Unknown fields, settings-only maps, and competing keys of the same rank fail closed. */
export function pickInferenceApiKeyFromMap(apiKeys: Record<string, string>, trustedEnvNames: readonly string[]): string | null {
  if (Object.keys(apiKeys).some((name) => !trustedEnvNames.includes(name))) return null
  const names = inferenceCredentialEnvNames(trustedEnvNames).filter((name) => apiKeys[name]?.trim())
  const first = names[0]
  if (!first) return null
  const suffix = first.endsWith("API_KEY") ? "API_KEY" : first.endsWith("API_TOKEN") ? "API_TOKEN" : "BEARER_TOKEN"
  if (names.filter((name) => name.endsWith(suffix)).length !== 1) return null
  return apiKeys[first]
}

/**
 * Whether a provider can hold a credential of this kind. `settings` is the
 * saved provider's settings: a member's Entra ID token belongs to Microsoft
 * Foundry, or to a LiteLLM provider in member Microsoft Entra sign-in mode, and
 * a company SSO token only to a LiteLLM provider in company SSO sign-in mode.
 */
export function isInferenceCredentialKindSupported(kind: string, providerId: string, settings?: unknown): boolean {
  if (memberCredentialKinds.has(kind)) {
    return describeMemberAuth({ provider_id: providerId, settings })?.credentialKind === kind
  }
  const vertex = providerId === "google-vertex" || providerId === "google-vertex-anthropic"
  const bedrock = providerId === "amazon-bedrock" || providerId === "amazon-bedrock-mantle"
  return !(((kind === "gcp_workload_identity" || kind === "gcp_service_account") && !vertex)
    || ((kind === "aws_assume_role" || kind === "aws_keys") && !bedrock)
    || (kind === "api_key_map" && vertex))
}
