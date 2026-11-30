import { isDeepStrictEqual } from "node:util"
import { GatewayCredentialSetTable, GatewayProviderCredentialTable, GatewayProviderTable } from "@openwork-ee/den-db/schema"
import { liteLlmEntraScope, liteLlmOidcSettings } from "@openwork-ee/gateway-catalog"
import { GATEWAY_MEMBER_SIGN_IN_CREDENTIAL_KINDS, gatewayAwsSsoSettingsSchema, gatewayMemberSignInMethod, microsoftTenantIdSchema, type GatewayAwsSsoSettings, type GatewayMemberSignInMethod, type InferenceProviderSecret } from "@openwork/types/den/inference"
import { googleOAuthClientBinding } from "./inference-provider-google-oauth.js"

type CredentialSet = Pick<typeof GatewayCredentialSetTable.$inferSelect, "id" | "oauth_client_id" | "oauth_client_secret" | "oauth_tenant_id" | "aws_sso">
type Credential = Pick<typeof GatewayProviderCredentialTable.$inferSelect, "kind" | "expires_at" | "last_error">
type SignInProvider = Pick<typeof GatewayProviderTable.$inferSelect, "provider_id" | "settings">

export type { GatewayMemberSignInMethod }

export type MemberSignInScope = { scope: string; issuer: string | null }

export function providerMemberSignInScope(provider: SignInProvider): MemberSignInScope | null {
  const entra = liteLlmEntraScope(provider)
  if (entra !== null) return { scope: entra, issuer: null }
  const oidc = liteLlmOidcSettings(provider)
  return oidc ? { scope: oidc.scope, issuer: oidc.issuer } : null
}

export function sameMemberSignInScope(a: MemberSignInScope | null, b: MemberSignInScope | null) {
  return (a?.scope ?? null) === (b?.scope ?? null) && (a?.issuer ?? null) === (b?.issuer ?? null)
}

export function providerMemberSignInMethod(provider: SignInProvider): GatewayMemberSignInMethod | null {
  return gatewayMemberSignInMethod(provider.provider_id, { liteLlmEntraSignIn: liteLlmEntraScope(provider) !== null, liteLlmOidcSignIn: liteLlmOidcSettings(provider) !== null })
}

export function memberSignInCredentialKind(method: GatewayMemberSignInMethod) {
  return GATEWAY_MEMBER_SIGN_IN_CREDENTIAL_KINDS[method]
}

export function readAwsSsoSettings(value: unknown): GatewayAwsSsoSettings | null {
  const parsed = gatewayAwsSsoSettingsSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}

export function memberSignInConfigurationError(method: GatewayMemberSignInMethod, set: Omit<CredentialSet, "id">, scope: MemberSignInScope | null = null): string | null {
  switch (method) {
    case "google":
      return set.oauth_client_id?.trim() && set.oauth_client_secret?.trim() ? null : "Member credential sets require a non-empty Google OAuth client ID and secret."
    case "microsoft": {
      const product = scope === null ? "Microsoft Foundry" : "LiteLLM"
      if (!set.oauth_tenant_id || !microsoftTenantIdSchema.safeParse(set.oauth_tenant_id).success) return `${product} member sets require the Entra ID directory (tenant) ID, a GUID.`
      return set.oauth_client_id?.trim() && set.oauth_client_secret?.trim() ? null : `${product} member sets require the Entra ID application (client) ID and a client secret.`
    }
    case "aws_sso":
      return readAwsSsoSettings(set.aws_sso) ? null : "Amazon Bedrock member sets require the AWS access portal URL, IAM Identity Center region, AWS account ID and permission set name."
    case "oidc":
      if (!scope?.issuer) return "LiteLLM company sign-in requires the identity provider's issuer URL and API scope."
      return set.oauth_client_id?.trim() && set.oauth_client_secret?.trim() ? null : "LiteLLM company sign-in requires the OIDC app's client ID and client secret."
  }
}

export function memberSignInExtraneousFields(method: GatewayMemberSignInMethod | null, set: Omit<CredentialSet, "id">): string | null {
  if (method !== "microsoft" && set.oauth_tenant_id) return "Only Microsoft Foundry member sets take an Entra ID tenant."
  if (method !== "aws_sso" && set.aws_sso) return "Only Amazon Bedrock member sets take IAM Identity Center settings."
  if (method === "aws_sso" && (set.oauth_client_id || set.oauth_client_secret)) return "Amazon Bedrock sets register their own IAM Identity Center client; remove the OAuth client."
  return null
}

export function sameMemberSignInConfiguration(a: Omit<CredentialSet, "id">, b: Omit<CredentialSet, "id">) {
  return a.oauth_client_id === b.oauth_client_id && a.oauth_client_secret === b.oauth_client_secret
    && (a.oauth_tenant_id ?? null) === (b.oauth_tenant_id ?? null) && isDeepStrictEqual(a.aws_sso ?? null, b.aws_sso ?? null)
}

export function memberSignInBinding(method: GatewayMemberSignInMethod, set: CredentialSet, verifier: string, scope: MemberSignInScope | null = null): string | null {
  if (memberSignInConfigurationError(method, set, scope)) return null
  switch (method) {
    case "google":
      return googleOAuthClientBinding(verifier, set.oauth_client_id ?? "", set.oauth_client_secret ?? "")
    case "microsoft": {
      const tenant = set.oauth_tenant_id?.toLowerCase()
      return googleOAuthClientBinding(verifier, scope === null ? `microsoft:${tenant}:${set.oauth_client_id}` : `microsoft:${JSON.stringify([tenant, set.oauth_client_id, scope.scope])}`, set.oauth_client_secret ?? "")
    }
    case "aws_sso":
      return googleOAuthClientBinding(verifier, `aws_sso:${JSON.stringify(readAwsSsoSettings(set.aws_sso))}`, set.id)
    case "oidc":
      return googleOAuthClientBinding(verifier, `oidc:${JSON.stringify([scope?.issuer, set.oauth_client_id, scope?.scope])}`, set.oauth_client_secret ?? "")
  }
}

export function memberSignInCredentialUsable(method: GatewayMemberSignInMethod, set: Omit<CredentialSet, "id">, credential: Credential, parsed: InferenceProviderSecret, now = Date.now(), scope: MemberSignInScope | null = null): boolean {
  if (memberSignInConfigurationError(method, set, scope)) return false
  const expiry = credential.expires_at?.getTime()
  if (expiry === undefined || !Number.isFinite(expiry)) return false
  switch (method) {
    case "google":
      return parsed.kind === "oauth_google" && credential.last_error !== "invalid_client" && Boolean(parsed.token.refreshToken)
    case "microsoft":
      return parsed.kind === "oauth_azure" && credential.last_error !== "invalid_client" && Boolean(parsed.token.refreshToken)
        && parsed.token.microsoftIdentity?.tenantId.toLowerCase() === set.oauth_tenant_id?.toLowerCase()
        && parsed.token.microsoftIdentity?.clientId === set.oauth_client_id
        && (parsed.token.microsoftIdentity?.scope ?? null) === (scope?.scope ?? null)
    case "aws_sso":
      return parsed.kind === "aws_sso" && isDeepStrictEqual(parsed.awsSso.sso, readAwsSsoSettings(set.aws_sso))
        && parsed.awsSso.clientSecretExpiresAt * 1000 > now
    case "oidc":
      return parsed.kind === "oauth_oidc" && credential.last_error !== "invalid_client" && Boolean(parsed.token.refreshToken)
        && parsed.token.oidcIdentity?.issuer === scope?.issuer
        && parsed.token.oidcIdentity?.clientId === set.oauth_client_id
        && parsed.token.oidcIdentity?.scope === scope?.scope
  }
}

export function memberSignInBrand(method: GatewayMemberSignInMethod) {
  return method === "google" ? "Google" : method === "microsoft" ? "Microsoft" : method === "oidc" ? "Company SSO" : "AWS"
}

export type OAuthCallbackFailReason =
  | "browser_session_missing" | "state_missing" | "state_malformed" | "state_not_found" | "account_mismatch" | "state_expired"
  | "configuration_changed" | "redirect_not_allowed" | "feature_disabled" | "claim_failed" | "idp_error" | "no_code"
  | "access_changed" | "sign_in_error"

const IDENTITY_PROVIDER_ERRORS = [
  "access_denied", "invalid_scope", "unauthorized_client", "invalid_request", "invalid_client", "consent_required", "login_required",
  "interaction_required", "unsupported_response_type", "server_error", "temporarily_unavailable",
] as const
type IdentityProviderErrorCode = `idp_${(typeof IDENTITY_PROVIDER_ERRORS)[number] | "other"}`

export function identityProviderErrorCode(error: string): IdentityProviderErrorCode {
  return `idp_${IDENTITY_PROVIDER_ERRORS.find((known) => known === error) ?? "other"}`
}

export function identityProviderErrorMessage(method: GatewayMemberSignInMethod, brand: string, code: IdentityProviderErrorCode) {
  if (method !== "oidc") return code === "idp_access_denied" ? `${brand} access was denied.` : `${brand} sign-in stopped with an error. Start Connect again.`
  switch (code) {
    case "idp_access_denied": return "Your company sign-in did not let you in. Ask your administrator to assign you to the OpenWork app in your identity provider, then Connect again."
    case "idp_invalid_scope": return "Your company sign-in refused the access OpenWork asked for. An administrator must allow the API scope on the authorization server and its access policy, then you can Connect again."
    case "idp_unauthorized_client":
    case "idp_invalid_client": return "Your company sign-in does not allow this app to sign you in. An administrator must check the app's client ID and that it allows the authorization code grant."
    case "idp_invalid_request":
    case "idp_unsupported_response_type": return "Your company sign-in rejected the request. An administrator must check the app's sign-in settings in your identity provider."
    case "idp_consent_required":
    case "idp_login_required":
    case "idp_interaction_required": return "Your company sign-in needs you to finish signing in. Start Connect again."
    case "idp_server_error":
    case "idp_temporarily_unavailable": return "Your company sign-in is having trouble right now. Try Connect again later."
    default: return "Your company sign-in stopped with an error. Start Connect again, or ask your administrator."
  }
}
