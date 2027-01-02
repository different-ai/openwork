import { mintFederatedCredential, type FederationIdentity } from "./credentials/cloud-federation.js"
import { and, eq, isNull } from "@openwork-ee/den-db/drizzle"
import { GatewayProviderCredentialTable, GatewayProviderTable } from "@openwork-ee/den-db"
import { isInferenceCredentialKindSupported, pickInferenceApiKeyFromMap as pickApiKeyFromMap, liteLlmEntraScope, liteLlmOidcSettings } from "@openwork-ee/gateway-catalog"
export { pickInferenceApiKeyFromMap as pickApiKeyFromMap } from "@openwork-ee/gateway-catalog"
import { parseGatewayProviderSecret } from "@openwork/types/den/gateway"
import { vertexGrantMatches, vertexOAuthScope } from "@openwork/types/den/inference"
import type { GatewayAwsKeysSecret, GatewayProviderCredentialKind } from "@openwork/types/den/gateway"
import type { MintAwsRoleCredentials, MintGcpAccessToken } from "@openwork-ee/gateway-upstreams"
import { googleRenewalReason, type GoogleRenewalReason, hasRefreshToken, isAdminRepairableKind, isRefreshableCredentialKind, needsOauthRefresh } from "./credentials/oauth-refresh.js"
import type { RefreshMemberToken } from "./credentials/oauth-refresh.js"
import { loadGatewayAccessFromDb, sameGatewaySelection, selectGatewayGrant } from "./provider-access.js"
import type { GatewayAccessScope, GatewayGrantSelection } from "./provider-access.js"

export type GatewayProvider = Pick<
  typeof GatewayProviderTable.$inferSelect,
  "id" | "organization_id" | "provider_id" | "provider_config" | "settings" | "status"
>

export type GatewayCredential = Pick<
  typeof GatewayProviderCredentialTable.$inferSelect,
  "id" | "kind" | "secret" | "expires_at" | "status"
> & Partial<Pick<typeof GatewayProviderCredentialTable.$inferSelect, "last_error" | "scopes" | "secretRevision" | "health_problem">>

export type GatewayCredentialLookup = {
  scope: GatewayAccessScope
  selection: GatewayGrantSelection
  subject: string
  consistency?: "primary"
}
export type LoadProviderCredential = (input: GatewayCredentialLookup) => Promise<GatewayCredential | null>

type CredentialId = GatewayCredential["id"]

type MaterializedCredential =
  | { kind: "secret"; credentialId: CredentialId; credentialKind: GatewayProviderCredentialKind; secret: string }
  | { kind: "aws_keys"; credentialId: CredentialId; credentialKind: "aws_keys" | "aws_sso" | "aws_assume_role"; awsKeys: GatewayAwsKeysSecret; attributionEmail?: string }
  | { kind: "auth_required"; credentialId: CredentialId | null; reason: "missing" | "expired" | "inactive" | "refresh_failed"; googleReason?: GoogleRenewalReason }
  | { kind: "configuration_required"; credentialId: CredentialId }
  | { kind: "org_credential_missing" }
  | { kind: "org_credential_expired"; credentialId: CredentialId }
  | { kind: "invalid_secret"; credentialId: CredentialId; message: string }
  | { kind: "token_mint_failed"; credentialId: CredentialId; message: string }
  | { kind: "access_denied"; credentialId: CredentialId; message: string }
  | { kind: "retry"; credentialId: CredentialId; reason: "refresh_busy" | "refresh_unavailable" | "credential_changed" }

export type ResolvedUpstreamCredential =
  | (Extract<MaterializedCredential, { kind: "secret" | "aws_keys" }> & { isCurrent: () => Promise<boolean>; secretRevision?: string | null; problem?: GatewayCredential["health_problem"] })
  | Exclude<MaterializedCredential, { kind: "secret" | "aws_keys" }>

export const ORG_CREDENTIAL_SUBJECT = "org"

function isExpired(credential: GatewayCredential, now: Date) {
  if (credential.expires_at === null) return isRefreshableCredentialKind(credential.kind)
  return !Number.isFinite(credential.expires_at.getTime()) || credential.expires_at.getTime() <= now.getTime()
}

function parseSecret(credential: GatewayCredential) {
  try {
    return parseGatewayProviderSecret(credential.kind, credential.secret)
  } catch {
    return { kind: "invalid_secret" as const, credentialId: credential.id, message: "Credential secret is invalid" }
  }
}

type ParsedSecret = Exclude<ReturnType<typeof parseSecret>, { kind: "invalid_secret" }>

async function materialize(
  credential: GatewayCredential,
  parsed: ParsedSecret,
  input: { identity: FederationIdentity; envNames: string[]; now: Date; mintGcpAccessToken?: MintGcpAccessToken; mintAwsRoleCredentials?: MintAwsRoleCredentials; set: GatewayGrantSelection["row"]["credentialSet"]; apiScope: string | null; apiIssuer: string | null; vertexAiScope: boolean },
): Promise<MaterializedCredential> {
  switch (parsed.kind) {
    case "api_key":
      return { kind: "secret", credentialId: credential.id, credentialKind: parsed.kind, secret: parsed.apiKey }
    case "api_key_map": {
      const secret = pickApiKeyFromMap(parsed.apiKeys, input.envNames)
      if (!secret) {
        return { kind: "invalid_secret", credentialId: credential.id, message: "api_key_map has no unambiguous trusted credential field" }
      }
      return { kind: "secret", credentialId: credential.id, credentialKind: parsed.kind, secret }
    }
    case "oauth_google":
      if (!vertexGrantMatches(input.vertexAiScope, credential.scopes)) {
        return input.set.credential_mode === "member" ? { kind: "auth_required", credentialId: credential.id, reason: "inactive" } : { kind: "org_credential_missing" }
      }
      return { kind: "secret", credentialId: credential.id, credentialKind: parsed.kind, secret: parsed.token.accessToken }
    case "oauth_azure": {
      const identity = parsed.token.microsoftIdentity
      if (input.apiScope !== null && (input.set.credential_mode !== "member" || !identity
        || identity.tenantId.toLowerCase() !== input.set.oauth_tenant_id?.toLowerCase()
        || identity.clientId !== input.set.oauth_client_id || identity.scope !== input.apiScope)) {
        return { kind: "auth_required", credentialId: credential.id, reason: "inactive" }
      }
      return { kind: "secret", credentialId: credential.id, credentialKind: parsed.kind, secret: parsed.token.accessToken }
    }
    case "oauth_oidc": {
      const identity = parsed.token.oidcIdentity
      if (input.set.credential_mode !== "member" || !identity || input.apiIssuer === null || identity.issuer !== input.apiIssuer
        || identity.clientId !== input.set.oauth_client_id || identity.scope !== input.apiScope) {
        return { kind: "auth_required", credentialId: credential.id, reason: "inactive" }
      }
      return { kind: "secret", credentialId: credential.id, credentialKind: parsed.kind, secret: parsed.token.accessToken }
    }
    case "aws_assume_role":
    case "gcp_workload_identity": {
      if (input.set.credential_mode !== "org") return { kind: "invalid_secret", credentialId: credential.id, message: "Federation requires an organization credential set." }
      const lease = await mintFederatedCredential(parsed, input.identity, vertexOAuthScope(input.vertexAiScope))
      if (lease.kind === "error") return { kind: "token_mint_failed", credentialId: credential.id, message: lease.message }
      if (lease.kind === "aws_keys") return { kind: "aws_keys", credentialId: credential.id, credentialKind: "aws_assume_role", awsKeys: lease.awsKeys, attributionEmail: lease.attributionEmail }
      return { kind: "secret", credentialId: credential.id, credentialKind: "gcp_workload_identity", secret: lease.secret }
    }
    case "aws_keys":
      return { kind: "aws_keys", credentialId: credential.id, credentialKind: parsed.kind, awsKeys: parsed.awsKeys }
    case "aws_sso": {
      if (input.set.credential_mode !== "member" || JSON.stringify(input.set.aws_sso) !== JSON.stringify(parsed.awsSso.sso)) {
        return { kind: "auth_required", credentialId: credential.id, reason: "inactive" }
      }
      if (!input.mintAwsRoleCredentials) return { kind: "token_mint_failed", credentialId: credential.id, message: "AWS role credentials are not configured" }
      const minted = await input.mintAwsRoleCredentials({ credentialId: credential.id, awsSso: parsed.awsSso, now: input.now })
      switch (minted.kind) {
        case "credentials":
          return { kind: "aws_keys", credentialId: credential.id, credentialKind: parsed.kind, awsKeys: minted.awsKeys }
        case "auth_required":
          return { kind: "auth_required", credentialId: credential.id, reason: "expired" }
        case "forbidden":
          return { kind: "access_denied", credentialId: credential.id, message: minted.message }
        case "retry":
          return { kind: "retry", credentialId: credential.id, reason: "refresh_unavailable" }
        case "error":
          return { kind: "token_mint_failed", credentialId: credential.id, message: minted.message }
      }
    }
    case "gcp_service_account": {
      if (!input.mintGcpAccessToken) {
        return { kind: "token_mint_failed", credentialId: credential.id, message: "service-account token minting is not configured" }
      }
      const minted = await input.mintGcpAccessToken({ credentialId: credential.id, serviceAccount: parsed.serviceAccount, now: input.now, scope: vertexOAuthScope(input.vertexAiScope) })
      if (minted.kind === "error") return { kind: "token_mint_failed", credentialId: credential.id, message: minted.message }
      return { kind: "secret", credentialId: credential.id, credentialKind: parsed.kind, secret: minted.accessToken }
    }
  }
}

export async function resolveUpstreamCredential(input: {
  provider: GatewayProvider
  vertexAiScope?: boolean
  scope: GatewayAccessScope
  selection: GatewayGrantSelection
  envNames: string[]
  loadProviderCredential: LoadProviderCredential
  refreshMemberToken?: RefreshMemberToken
  mintGcpAccessToken?: MintGcpAccessToken
  mintAwsRoleCredentials?: MintAwsRoleCredentials
  now?: Date
  clock?: () => Date
}): Promise<ResolvedUpstreamCredential> {
  const started = performance.now()
  const initialTime = input.now?.getTime()
  const clock = input.clock ?? (() => initialTime === undefined ? new Date() : new Date(initialTime + Math.floor(performance.now() - started)))
  const set = input.selection.row.credentialSet
  const subject = set.credential_mode === "member" ? input.scope.orgMembershipId : ORG_CREDENTIAL_SUBJECT
  const inactive = (credentialId: CredentialId | null): ResolvedUpstreamCredential => set.credential_mode === "member"
    ? { kind: "auth_required", credentialId, reason: "inactive" } : { kind: "org_credential_missing" }
  if (input.provider.status !== "active" || set.status !== "active") return inactive(null)
  const lookup: GatewayCredentialLookup = { scope: input.scope, selection: input.selection, subject,
    consistency: liteLlmEntraScope(input.provider) !== null || liteLlmOidcSettings(input.provider) !== null ? "primary" : undefined }
  let credential = await input.loadProviderCredential(lookup)
  if (!credential) return set.credential_mode === "member" ? { kind: "auth_required", credentialId: null, reason: "missing" } : { kind: "org_credential_missing" }
  if (set.credential_mode === "member" && credential.kind === "oauth_google" && credential.status === "refresh_failed") {
    return { kind: "auth_required", credentialId: credential.id, reason: "refresh_failed", ...googleRenewalReason(credential) }
  }
  if (credential.status !== "active") return inactive(credential.id)
  if (isAdminRepairableKind(credential.kind) && credential.last_error === "invalid_client") return { kind: "configuration_required", credentialId: credential.id }
  let parsed = parseSecret(credential)
  if (parsed.kind === "invalid_secret") return parsed

  if (!isInferenceCredentialKindSupported(parsed.kind, input.provider.provider_id, input.provider.settings)) {
    return { kind: "invalid_secret", credentialId: credential.id, message: "Credential kind is not supported by this provider" }
  }

  if (isRefreshableCredentialKind(credential.kind) && (credential.expires_at === null || !Number.isFinite(credential.expires_at.getTime()))) {
    return set.credential_mode === "member"
      ? { kind: "auth_required", credentialId: credential.id, reason: "expired" }
      : { kind: "org_credential_expired", credentialId: credential.id }
  }

  const refreshKind = credential.kind
  const oidc = liteLlmOidcSettings(input.provider)
  const apiScope = oidc?.scope ?? liteLlmEntraScope(input.provider)
  const apiIssuer = oidc?.issuer ?? null
  if (set.credential_mode === "member" && isRefreshableCredentialKind(refreshKind) && parsed.kind === refreshKind && input.refreshMemberToken
    && needsOauthRefresh(credential, hasRefreshToken(parsed), clock())) {
    const outcome = await input.refreshMemberToken({ credential: { ...credential, kind: refreshKind }, provider: { ...set, api_scope: apiScope, api_issuer: apiIssuer }, authorization: lookup, subject, now: clock(), clock })
    if (outcome.kind === "auth_required") return { ...outcome, credentialId: credential.id, reason: "refresh_failed" }
    if (outcome.kind === "refreshed") {
      credential = outcome.credential
      parsed = parseSecret(credential)
      if (parsed.kind === "invalid_secret") return parsed
    } else {
      return { ...outcome, credentialId: credential.id }
    }
  }

  if (isExpired(credential, clock())) return set.credential_mode === "member"
    ? { kind: "auth_required", credentialId: credential.id, reason: "expired" }
    : { kind: "org_credential_expired", credentialId: credential.id }
  const result = await materialize(credential, parsed, { identity: input.scope, envNames: input.envNames, now: clock(), mintGcpAccessToken: input.mintGcpAccessToken, mintAwsRoleCredentials: input.mintAwsRoleCredentials, set, apiScope, apiIssuer, vertexAiScope: input.vertexAiScope ?? false })
  const snapshot = credential
  const isCurrent = async () => {
    const current = await input.loadProviderCredential(lookup)
    return current !== null && current.status === "active" && current.id === snapshot.id && current.kind === snapshot.kind
      && current.secret === snapshot.secret && current.secretRevision === snapshot.secretRevision && current.expires_at?.getTime() === snapshot.expires_at?.getTime()
      && (current.last_error ?? null) === (snapshot.last_error ?? null) && (current.scopes ?? null) === (snapshot.scopes ?? null)
      && (!isAdminRepairableKind(current.kind) || current.last_error !== "invalid_client")
      && !isExpired(current, clock())
  }
  if (!await isCurrent()) {
    return { kind: "retry", credentialId: credential.id, reason: "credential_changed" }
  }
  return result.kind === "secret" || result.kind === "aws_keys" ? {
    ...result, isCurrent, ...(snapshot.secretRevision !== undefined ? { secretRevision: snapshot.secretRevision, problem: snapshot.health_problem } : {}),
  } : result
}

export const loadProviderCredentialFromDb: LoadProviderCredential = async (input) => {
  const { db } = await import("./db.js")
  const authorized = selectGatewayGrant(await loadGatewayAccessFromDb(input.scope, input.consistency), input.selection.requestedModel, input.selection.row.grant.id)
  if (authorized.kind !== "selected" || !sameGatewaySelection(input.selection, authorized.selection)) return null
  const set = authorized.selection.row.credentialSet
  if (input.subject !== (set.credential_mode === "member" ? input.scope.orgMembershipId : ORG_CREDENTIAL_SUBJECT)) return null
  const table = GatewayProviderCredentialTable
  const [row] = await db.$primary
    .select({
      id: table.id,
      kind: table.kind,
      secret: table.secret,
      secretRevision: table.secretRevision,
      health_problem: table.health_problem,
      expires_at: table.expires_at,
      status: table.status,
      last_error: table.last_error,
      scopes: table.scopes,
    })
    .from(table)
    .where(and(
      eq(table.gateway_provider_id, input.scope.gatewayProviderId), eq(table.credential_set_id, set.id),
      eq(table.organization_id, input.scope.organizationId), eq(table.subject, input.subject),
      set.credential_mode === "member" ? eq(table.org_membership_id, input.scope.orgMembershipId) : isNull(table.org_membership_id),
    ))
    .limit(1)
  return row ?? null
}
