import { VERTEX_OAUTH_SCOPE } from "@openwork/types/den/inference"
import { and, eq, isNull, sql } from "@openwork-ee/den-db/drizzle"
import { GatewayProviderCredentialTable, GatewayProviderTable, MemberTable } from "@openwork-ee/den-db"
import { AwsSsoError, refreshAwsSsoToken, type FetchLike, createInferenceEgressFetch, classifyMicrosoftTokenError, classifyOidcTokenError, fetchOidcDiscovery, isMicrosoftAccessTokenForApp, isOidcAccessTokenFromIssuer, microsoftRefreshScopes, microsoftTokenUrl, OidcDiscoveryError, readMicrosoftTokens, readOidcTokens } from "@openwork-ee/gateway-upstreams"
import { liteLlmEntraScope, liteLlmOidcSettings } from "@openwork-ee/gateway-catalog"
import { parseGatewayProviderSecret, type GatewayProviderCredentialKind } from "@openwork/types/den/gateway"
import { loadGatewayAccess, sameGatewaySelection, selectGatewayGrant } from "../provider-access.js"
import type { GatewayCredentialLookup } from "../provider-credentials.js"
import { gatewayLog } from "../log.js"

export const GOOGLE_OAUTH_TOKEN_URL = "https://oauth2.googleapis.com/token"
export const REFRESH_WINDOW_MS = 60_000
export const GOOGLE_OAUTH_MAX_EXPIRES_IN_SECONDS = 86_400
const GOOGLE_INFERENCE_SCOPES = new Set([VERTEX_OAUTH_SCOPE, "https://www.googleapis.com/auth/cloud-platform"])
const LOCK_MS = 30_000
const TOKEN_REQUEST_TIMEOUT_MS = 15_000

export const REFRESHABLE_CREDENTIAL_KINDS = ["oauth_google", "oauth_azure", "oauth_oidc", "aws_sso"] as const
export type RefreshableCredentialKind = (typeof REFRESHABLE_CREDENTIAL_KINDS)[number]
export function isRefreshableCredentialKind(kind: GatewayProviderCredentialKind): kind is RefreshableCredentialKind {
  return REFRESHABLE_CREDENTIAL_KINDS.some((entry) => entry === kind)
}

type CredentialRow = typeof GatewayProviderCredentialTable.$inferSelect
type CredentialSnapshot = Pick<CredentialRow, "id" | "secret" | "expires_at" | "status"> & Partial<Pick<CredentialRow, "last_error" | "scopes">> & { kind: RefreshableCredentialKind }
export type OauthCredentialRow = CredentialSnapshot & Pick<CredentialRow,
  "gateway_provider_id" | "credential_set_id" | "organization_id" | "subject" | "org_membership_id" | "updated_at" | "last_refreshed_at" | "refreshing_until"> & { secret_revision: string }
export type OauthClient = { id: string; oauth_client_id: string | null; oauth_client_secret: string | null; oauth_tenant_id?: string | null; api_scope?: string | null; api_issuer?: string | null }
export type RefreshScope = { credentialId: CredentialRow["id"]; provider: OauthClient; subject: string; authorization: GatewayCredentialLookup }
export type RefreshLock = { scope: RefreshScope; credential: OauthCredentialRow }

export type OauthRefreshStore = {
  tryAcquireRefreshLock(input: { scope: RefreshScope; credential: OauthCredentialRow; now: Date; until: Date }): Promise<RefreshLock | null>
  reloadCredential(scope: RefreshScope): Promise<OauthCredentialRow | null>
  saveRefreshedToken(input: { lock: RefreshLock; secret: string; expiresAt: Date; now: Date }): Promise<boolean>
  recordRefreshFailure(input: { lock: RefreshLock; error: string | null; permanent: boolean; now: Date }): Promise<boolean>
}

export type GoogleRenewalReason = "invalid_rapt" | "invalid_grant"

export function googleRenewalReason(row: Pick<CredentialRow, "kind" | "status"> & { last_error?: string | null }): { googleReason?: GoogleRenewalReason } {
  if (row.kind === "oauth_google" && row.status === "refresh_failed"
    && (row.last_error === "invalid_rapt" || row.last_error === "invalid_grant")) return { googleReason: row.last_error }
  return {}
}

export type OauthRefreshOutcome =
  | { kind: "refreshed"; credential: OauthCredentialRow }
  | { kind: "auth_required"; googleReason?: GoogleRenewalReason }
  | { kind: "configuration_required" }
  | { kind: "retry"; reason: "refresh_busy" | "refresh_unavailable" | "credential_changed" }

export type RefreshMemberToken = (input: {
  credential: CredentialSnapshot
  provider: OauthClient
  authorization: GatewayCredentialLookup
  subject: string
  now: Date
  clock?: () => Date
}) => Promise<OauthRefreshOutcome>

const providerIdsByKind: Record<RefreshableCredentialKind, readonly string[]> = {
  oauth_google: ["google-vertex", "google-vertex-anthropic"],
  oauth_azure: ["microsoft-foundry"],
  oauth_oidc: [],
  aws_sso: ["amazon-bedrock", "amazon-bedrock-mantle"],
}

export function providerHoldsRefreshableKind(provider: { provider_id: string; settings: unknown }, kind: RefreshableCredentialKind) {
  return providerIdsByKind[kind].includes(provider.provider_id) || (kind === "oauth_azure" && liteLlmEntraScope(provider) !== null)
    || (kind === "oauth_oidc" && liteLlmOidcSettings(provider) !== null)
}

export function isAdminRepairableKind(kind: GatewayProviderCredentialKind) {
  return kind === "oauth_google" || kind === "oauth_azure" || kind === "oauth_oidc"
}

function isTokenMaterial(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 16_384 && /^[\x21-\x7e]+$/.test(value)
}

type RefreshResult =
  | { kind: "refreshed"; secret: string; expiresIn: number }
  | { kind: "failed"; error: string; permanent: boolean }

type RefreshProtocol = (input: { secret: string; scopes?: string | null; client: OauthClient; fetchToken: FetchLike; requestedAt: Date }) => Promise<RefreshResult>

const unavailable: RefreshResult = { kind: "failed", error: "token_endpoint_unavailable", permanent: false }

const refreshGoogle: RefreshProtocol = async ({ secret, scopes, client, fetchToken }) => {
  const parsed = parseGatewayProviderSecret("oauth_google", secret)
  if (parsed.kind !== "oauth_google" || !isTokenMaterial(parsed.token.refreshToken)) return { kind: "failed", error: "invalid_token_secret", permanent: true }
  const narrowed = scopes?.split(/\s+/).includes(VERTEX_OAUTH_SCOPE)
  const stored: unknown = JSON.parse(secret)
  const googleIdentity: unknown = typeof stored === "object" && stored !== null && "googleIdentity" in stored ? stored.googleIdentity : undefined
  let response: Response
  let body: unknown
  try {
    response = await fetchToken(GOOGLE_OAUTH_TOKEN_URL, {
      method: "POST", redirect: "error",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: parsed.token.refreshToken, client_id: client.oauth_client_id ?? "", client_secret: client.oauth_client_secret ?? "" }),
      signal: AbortSignal.timeout(TOKEN_REQUEST_TIMEOUT_MS),
    })
    body = await response.json()
  } catch { return unavailable }
  const record: Record<string, unknown> = typeof body === "object" && body !== null ? { ...body } : {}
  if (!response.ok) {
    const transient = response.status === 429 || response.status >= 500
    const invalidClient = !transient && record.error === "invalid_client"
    const permanent = !transient && record.error === "invalid_grant"
    const error = invalidClient ? "invalid_client" : permanent
      ? record.error_subtype === "invalid_rapt" ? "invalid_rapt" : "invalid_grant"
      : "token_endpoint_unavailable"
    return { kind: "failed", error, permanent }
  }
  if (!isTokenMaterial(record.access_token) || !/^[A-Za-z0-9._~+\/-]+=*$/.test(record.access_token)
    || typeof record.token_type !== "string" || record.token_type.toLowerCase() !== "bearer"
    || typeof record.expires_in !== "number" || !Number.isInteger(record.expires_in) || record.expires_in <= 0 || record.expires_in > GOOGLE_OAUTH_MAX_EXPIRES_IN_SECONDS
    || (record.scope !== undefined && (typeof record.scope !== "string" || !record.scope.split(/\s+/).some(scope => GOOGLE_INFERENCE_SCOPES.has(scope))))
    || (narrowed && typeof record.scope === "string" && (!record.scope.split(/\s+/).includes(VERTEX_OAUTH_SCOPE)
      || record.scope.split(/\s+/).some(scope => !["openid", "email", "https://www.googleapis.com/auth/userinfo.email", VERTEX_OAUTH_SCOPE].includes(scope))))
    || (record.refresh_token !== undefined && !isTokenMaterial(record.refresh_token))) {
    return { kind: "failed", error: "invalid_token_response", permanent: false }
  }
  return { kind: "refreshed", expiresIn: record.expires_in, secret: JSON.stringify({
    accessToken: record.access_token,
    refreshToken: typeof record.refresh_token === "string" ? record.refresh_token : parsed.token.refreshToken,
    tokenType: "Bearer",
    ...(googleIdentity === undefined ? {} : { googleIdentity }),
  }) }
}

const refreshMicrosoft: RefreshProtocol = async ({ secret, client, fetchToken }) => {
  const parsed = parseGatewayProviderSecret("oauth_azure", secret)
  const refreshToken = parsed.kind === "oauth_azure" ? parsed.token.refreshToken : undefined
  if (parsed.kind !== "oauth_azure" || !refreshToken || refreshToken.length > 32_768 || !/^[\x21-\x7e]+$/.test(refreshToken)) return { kind: "failed", error: "invalid_token_secret", permanent: true }
  const identity = parsed.token.microsoftIdentity
  const apiScope = client.api_scope ?? null
  if (!identity || identity.tenantId.toLowerCase() !== client.oauth_tenant_id?.toLowerCase() || identity.clientId !== client.oauth_client_id
    || (identity.scope ?? null) !== apiScope) {
    return { kind: "failed", error: "invalid_token_secret", permanent: true }
  }
  let response: Response
  let body: unknown
  try {
    response = await fetchToken(microsoftTokenUrl(identity.tenantId), {
      method: "POST", redirect: "error",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken, client_id: client.oauth_client_id ?? "", client_secret: client.oauth_client_secret ?? "", scope: microsoftRefreshScopes(apiScope) }),
      signal: AbortSignal.timeout(TOKEN_REQUEST_TIMEOUT_MS),
    })
    body = await response.json()
  } catch { return unavailable }
  if (!response.ok) {
    const error = classifyMicrosoftTokenError(response.status, body)
    return { kind: "failed", error: error === "token_exchange_failed" ? "token_endpoint_unavailable" : error, permanent: error === "invalid_grant" }
  }
  const tokens = readMicrosoftTokens(body, apiScope)
  if (!tokens) return { kind: "failed", error: "invalid_token_response", permanent: false }
  if (apiScope !== null && !isMicrosoftAccessTokenForApp(tokens.accessToken, client.oauth_client_id ?? "")) return { kind: "failed", error: "invalid_token_response", permanent: true }
  return { kind: "refreshed", expiresIn: tokens.expiresIn, secret: JSON.stringify({
    accessToken: tokens.accessToken, refreshToken: tokens.refreshToken ?? refreshToken, tokenType: "Bearer", microsoftIdentity: identity,
  }) }
}

const refreshOidc: RefreshProtocol = async ({ secret, client, fetchToken }) => {
  const parsed = parseGatewayProviderSecret("oauth_oidc", secret)
  const refreshToken = parsed.kind === "oauth_oidc" ? parsed.token.refreshToken : undefined
  if (parsed.kind !== "oauth_oidc" || !refreshToken || refreshToken.length > 32_768 || !/^[\x21-\x7e]+$/.test(refreshToken)) return { kind: "failed", error: "invalid_token_secret", permanent: true }
  const identity = parsed.token.oidcIdentity
  if (!identity || !client.api_issuer || !client.api_scope || identity.issuer !== client.api_issuer
    || identity.clientId !== client.oauth_client_id || identity.scope !== client.api_scope) {
    return { kind: "failed", error: "invalid_token_secret", permanent: true }
  }
  let tokenEndpoint: string
  try {
    tokenEndpoint = (await fetchOidcDiscovery(identity.issuer, fetchToken)).tokenEndpoint
  } catch (error) {
    if (error instanceof OidcDiscoveryError && error.code === "oidc_discovery_invalid") return { kind: "failed", error: "issuer_invalid", permanent: false }
    return unavailable
  }
  let response: Response
  let body: unknown
  try {
    response = await fetchToken(tokenEndpoint, {
      method: "POST", redirect: "error",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken, client_id: client.oauth_client_id ?? "", client_secret: client.oauth_client_secret ?? "" }),
      signal: AbortSignal.timeout(TOKEN_REQUEST_TIMEOUT_MS),
    })
    body = await response.json()
  } catch { return unavailable }
  if (!response.ok) {
    const error = classifyOidcTokenError(response.status, body)
    return { kind: "failed", error: error === "token_exchange_failed" ? "token_endpoint_unavailable" : error, permanent: error === "invalid_grant" }
  }
  const tokens = readOidcTokens(body, identity.scope)
  if (!tokens) return { kind: "failed", error: "invalid_token_response", permanent: false }
  if (!isOidcAccessTokenFromIssuer(tokens.accessToken, identity.issuer)) return { kind: "failed", error: "invalid_token_response", permanent: true }
  return { kind: "refreshed", expiresIn: tokens.expiresIn, secret: JSON.stringify({
    accessToken: tokens.accessToken, refreshToken: tokens.refreshToken ?? refreshToken, tokenType: "Bearer", oidcIdentity: identity,
  }) }
}

const refreshAwsSso: RefreshProtocol = async ({ secret, fetchToken, requestedAt }) => {
  const parsed = parseGatewayProviderSecret("aws_sso", secret)
  if (parsed.kind !== "aws_sso") return { kind: "failed", error: "invalid_token_secret", permanent: true }
  const value = parsed.awsSso
  if (value.clientSecretExpiresAt * 1000 <= requestedAt.getTime()) return { kind: "failed", error: "client_expired", permanent: true }
  try {
    const tokens = await refreshAwsSsoToken({ region: value.sso.region, client: { clientId: value.clientId, clientSecret: value.clientSecret, clientSecretExpiresAt: value.clientSecretExpiresAt },
      refreshToken: value.refreshToken, fetchImpl: fetchToken, signal: AbortSignal.timeout(TOKEN_REQUEST_TIMEOUT_MS) })
    return { kind: "refreshed", expiresIn: tokens.expiresIn, secret: JSON.stringify({ ...value, accessToken: tokens.accessToken, refreshToken: tokens.refreshToken ?? value.refreshToken }) }
  } catch (error) {
    if (!(error instanceof AwsSsoError) || error.transient) return unavailable
    if (error.code === "aws_sso_invalid_response") return { kind: "failed", error: "invalid_token_response", permanent: false }
    return { kind: "failed", error: error.code === "aws_sso_invalid_client" ? "client_expired" : "invalid_grant", permanent: true }
  }
}

const protocols: Record<RefreshableCredentialKind, RefreshProtocol> = {
  oauth_google: refreshGoogle,
  oauth_azure: refreshMicrosoft,
  oauth_oidc: refreshOidc,
  aws_sso: refreshAwsSso,
}

export function needsOauthRefresh(credential: { expires_at: Date | null }, hasRefreshToken: boolean, now: Date) {
  return credential.expires_at !== null && hasRefreshToken
    && credential.expires_at.getTime() - now.getTime() <= REFRESH_WINDOW_MS
}

export function hasRefreshToken(secret: ReturnType<typeof parseGatewayProviderSecret>) {
  return secret.kind === "aws_sso" ? Boolean(secret.awsSso.refreshToken)
    : secret.kind === "oauth_google" || secret.kind === "oauth_azure" || secret.kind === "oauth_oidc" ? Boolean(secret.token.refreshToken) : false
}

export function sameOauthVersion(a: OauthCredentialRow, b: OauthCredentialRow) {
  return a.id === b.id && a.gateway_provider_id === b.gateway_provider_id && a.credential_set_id === b.credential_set_id
    && a.organization_id === b.organization_id && a.subject === b.subject
    && a.org_membership_id === b.org_membership_id && a.kind === b.kind
    && a.status === "active" && b.status === "active" && a.secret === b.secret
    && (a.last_error ?? null) === (b.last_error ?? null)
    && a.secret_revision === b.secret_revision
    && a.updated_at.getTime() === b.updated_at.getTime()
    && a.last_refreshed_at?.getTime() === b.last_refreshed_at?.getTime()
    && a.expires_at?.getTime() === b.expires_at?.getTime()
    && a.refreshing_until?.getTime() === b.refreshing_until?.getTime()
}

function canReuseOauthToken(credential: OauthCredentialRow, now: Date) {
  const expiresAt = credential.expires_at?.getTime() ?? NaN
  const refreshedAt = credential.last_refreshed_at?.getTime() ?? NaN
  const usableLifetime = expiresAt - refreshedAt
  const refreshWindow = refreshedAt <= now.getTime() && usableLifetime > 0
    ? Math.min(REFRESH_WINDOW_MS, usableLifetime / 2) : REFRESH_WINDOW_MS
  return Number.isFinite(expiresAt) && expiresAt - now.getTime() > refreshWindow
}

export function createOauthRefresher(deps: {
  tokenFetch?: typeof fetch
  store: OauthRefreshStore
  sleep?: (ms: number) => Promise<void>
  pollMs?: number
  waitMs?: number
}): RefreshMemberToken {
  const fetchToken = deps.tokenFetch ?? createInferenceEgressFetch({ allowedOrigins: new Set() })
  const fetchIssuerToken = deps.tokenFetch ?? createInferenceEgressFetch()
  const sleep = deps.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const pollMs = Math.max(1, deps.pollMs ?? 250)
  const attempts = Math.ceil((deps.waitMs ?? 5_000) / pollMs)

  const refresh: RefreshMemberToken = async (input) => {
    const started = performance.now()
    const clock = input.clock ?? (() => new Date(input.now.getTime() + Math.floor(performance.now() - started)))
    const scope = { credentialId: input.credential.id, provider: input.provider, subject: input.subject, authorization: input.authorization }
    const row = await deps.store.reloadCredential(scope)
    if (!row || row.status !== "active") return { kind: "auth_required", ...(row && googleRenewalReason(row)) }
    if (isAdminRepairableKind(row.kind) && row.last_error === "invalid_client") return { kind: "configuration_required" }
    if (!row.expires_at || !Number.isFinite(row.expires_at.getTime())) return { kind: "auth_required" }
    if (canReuseOauthToken(row, clock())) return { kind: "refreshed", credential: row }
    const latest = async (reason: "refresh_busy" | "refresh_unavailable" | "credential_changed"): Promise<OauthRefreshOutcome> => {
      const winner = await deps.store.reloadCredential(scope)
      if (!winner || winner.status !== "active") return { kind: "auth_required", ...(winner && googleRenewalReason(winner)) }
      if (isAdminRepairableKind(winner.kind) && winner.last_error === "invalid_client") return { kind: "configuration_required" }
      if (!winner.expires_at || !Number.isFinite(winner.expires_at.getTime())) return { kind: "auth_required" }
      const now = clock()
      const refreshed = winner.secret_revision !== row.secret_revision && winner.last_error == null
        && winner.refreshing_until === null && winner.last_refreshed_at !== null
        && Number.isFinite(winner.last_refreshed_at.getTime()) && winner.last_refreshed_at <= now
      if (canReuseOauthToken(winner, now) || (refreshed && winner.expires_at > now)) return { kind: "refreshed", credential: winner }
      return { kind: "retry", reason }
    }
    if (row.secret !== input.credential.secret) return { kind: "retry", reason: "credential_changed" }
    if (row.kind !== input.credential.kind) return { kind: "retry", reason: "credential_changed" }
    if (isAdminRepairableKind(row.kind) && (!input.provider.oauth_client_id || !input.provider.oauth_client_secret)) return { kind: "configuration_required" }
    const acquiredAt = clock()
    const lock = await deps.store.tryAcquireRefreshLock({ scope, credential: row, now: acquiredAt, until: new Date(acquiredAt.getTime() + LOCK_MS) })
    if (!lock) {
      for (let attempt = 0; attempt < attempts; attempt++) {
        const outcome = await latest("refresh_busy")
        if (outcome.kind !== "retry") return outcome
        await sleep(pollMs)
      }
      return latest("refresh_busy")
    }

    const current = await deps.store.reloadCredential(scope)
    if (!current || !sameOauthVersion(current, lock.credential)) return latest("credential_changed")
    let refreshable: boolean
    try {
      const parsed = parseGatewayProviderSecret(current.kind, current.secret)
      if (parsed.kind !== current.kind) throw new Error("Unsupported credential")
      if (parsed.kind === "oauth_google" && parsed.token.refreshToken !== undefined && !isTokenMaterial(parsed.token.refreshToken)) throw new Error("Invalid refresh token")
      refreshable = hasRefreshToken(parsed)
    } catch {
      await deps.store.recordRefreshFailure({ lock, error: "invalid_token_secret", permanent: true, now: clock() })
      return latest("credential_changed")
    }
    if (!needsOauthRefresh(current, refreshable, clock())) {
      await deps.store.recordRefreshFailure({ lock, error: null, permanent: false, now: clock() })
      return latest("credential_changed")
    }
    const requestedAt = clock()
    if (!current.refreshing_until || current.refreshing_until <= requestedAt) return latest("refresh_busy")
    const result = await protocols[current.kind]({ secret: current.secret, scopes: current.scopes, client: input.provider, fetchToken: current.kind === "oauth_oidc" ? fetchIssuerToken : fetchToken, requestedAt })
      .catch((): RefreshResult => ({ kind: "failed", error: "invalid_token_secret", permanent: true }))
    const logFields = { provider_id: current.gateway_provider_id, set_id: current.credential_set_id, member_id: current.org_membership_id, kind: current.kind }
    if (result.kind === "failed") {
      gatewayLog.warn("gateway_token_refresh_failed", { ...logFields, error_code: result.error, permanent: result.permanent })
      await deps.store.recordRefreshFailure({ lock, error: result.error, permanent: result.permanent, now: clock() })
      return latest("refresh_unavailable")
    }
    const expiresAt = new Date(requestedAt.getTime() + result.expiresIn * 1000)
    if (!Number.isFinite(expiresAt.getTime()) || expiresAt <= clock()) {
      gatewayLog.warn("gateway_token_refresh_failed", { ...logFields, error_code: "invalid_token_expiry", permanent: false })
      await deps.store.recordRefreshFailure({ lock, error: "invalid_token_expiry", permanent: false, now: clock() })
      return latest("refresh_unavailable")
    }
    const secret = result.secret
    const saved = await deps.store.saveRefreshedToken({ lock, secret, expiresAt, now: clock() })
    gatewayLog.info("gateway_token_refreshed", { ...logFields, saved, expires_in_s: result.expiresIn })
    return latest("credential_changed")
  }
  return (input) => refresh(input).catch((error: unknown): OauthRefreshOutcome => {
    gatewayLog.error("gateway_token_refresh_unexpected_error", { provider_id: input.authorization.scope.gatewayProviderId, kind: input.credential.kind, error_name: error instanceof Error ? error.name : typeof error })
    return { kind: "retry", reason: "refresh_unavailable" }
  })
}

type Db = Pick<typeof import("../db.js").db, "select" | "update">

function affectedRows(result: unknown): number {
  if (Array.isArray(result)) return affectedRows(result[0])
  if (typeof result !== "object" || result === null) return 0
  if ("rowsAffected" in result && typeof result.rowsAffected === "number") return result.rowsAffected
  if ("affectedRows" in result && typeof result.affectedRows === "number") return result.affectedRows
  return 0
}

export function createDbOauthRefreshStore(db: Db): OauthRefreshStore {
  const table = GatewayProviderCredentialTable
  const where = (scope: RefreshScope) => and(eq(table.id, scope.credentialId),
    eq(table.gateway_provider_id, scope.authorization.scope.gatewayProviderId),
    eq(table.credential_set_id, scope.authorization.selection.row.credentialSet.id),
    eq(table.subject, scope.subject), eq(table.org_membership_id, scope.authorization.scope.orgMembershipId))

  async function currentRow(scope: RefreshScope): Promise<OauthCredentialRow | null> {
    const authorization = scope.authorization
    if (scope.subject !== authorization.scope.orgMembershipId || scope.subject !== authorization.subject) return null
    const [member] = await db.select().from(MemberTable).where(eq(MemberTable.id, authorization.scope.orgMembershipId))
    if (!member || member.removedAt || !member.userId) return null
    const [provider] = await db.select().from(GatewayProviderTable).where(eq(GatewayProviderTable.id, authorization.scope.gatewayProviderId))
    if (!provider || provider.status !== "active"
      || provider.organization_id !== member.organizationId) return null
    const access = selectGatewayGrant(await loadGatewayAccess(authorization.scope, db), authorization.selection.requestedModel, authorization.selection.row.grant.id)
    if (access.kind !== "selected" || !sameGatewaySelection(authorization.selection, access.selection)) return null
    const set = access.selection.row.credentialSet
    if (set.credential_mode !== "member" || set.id !== scope.provider.id
      || set.oauth_client_id !== scope.provider.oauth_client_id || set.oauth_client_secret !== scope.provider.oauth_client_secret
      || (set.oauth_tenant_id ?? null) !== (scope.provider.oauth_tenant_id ?? null)
      || (liteLlmOidcSettings(provider)?.scope ?? liteLlmEntraScope(provider)) !== (scope.provider.api_scope ?? null)
      || (liteLlmOidcSettings(provider)?.issuer ?? null) !== (scope.provider.api_issuer ?? null)) return null
    const [result] = await db.select({ credential: table, secret_revision: sql<string>`sha2(${table.secret}, 256)` })
      .from(table).where(where(scope))
    const row = result?.credential
    if (!row || !isRefreshableCredentialKind(row.kind) || !providerHoldsRefreshableKind(provider, row.kind) || row.organization_id !== provider.organization_id) return null
    return { ...row, kind: row.kind, secret_revision: result.secret_revision }
  }

  async function writeIfUnchanged(scope: RefreshScope, expected: OauthCredentialRow, values: Partial<typeof table.$inferInsert>) {
    const result = await db.update(table).set(values).where(and(where(scope),
      eq(table.status, "active"),
      eq(table.updated_at, expected.updated_at),
      expected.refreshing_until ? eq(table.refreshing_until, expected.refreshing_until) : isNull(table.refreshing_until),
      sql`sha2(${table.secret}, 256) = ${expected.secret_revision}`))
    return affectedRows(result) === 1
  }

  const nextVersion = (row: OauthCredentialRow, now: Date) => new Date(Math.max(now.getTime(), row.updated_at.getTime() + 1))
  return {
    async reloadCredential(scope) {
      return currentRow(scope)
    },
    async tryAcquireRefreshLock(input) {
      const row = await currentRow(input.scope)
      if (!row || (isAdminRepairableKind(row.kind) && row.last_error === "invalid_client") || !sameOauthVersion(row, input.credential)
        || (row.refreshing_until && row.refreshing_until.getTime() >= input.now.getTime())) return null
      const updated_at = nextVersion(row, input.now)
      if (!await writeIfUnchanged(input.scope, row, { refreshing_until: input.until, updated_at })) return null
      return { scope: input.scope, credential: { ...row, refreshing_until: input.until, updated_at } }
    },
    async saveRefreshedToken(input) {
      const row = await currentRow(input.lock.scope)
      if (!row || !sameOauthVersion(row, input.lock.credential) || !row.refreshing_until || row.refreshing_until <= input.now) return false
      return writeIfUnchanged(input.lock.scope, row, { secret: input.secret, expires_at: input.expiresAt, last_refreshed_at: input.now,
        secretRevision: crypto.randomUUID(), health_problem: null, health_observed_at: null,
        updated_at: nextVersion(row, input.now), refreshing_until: null, last_error: null })
    },
    async recordRefreshFailure(input) {
      const row = await currentRow(input.lock.scope)
      if (!row || !sameOauthVersion(row, input.lock.credential) || !row.refreshing_until || row.refreshing_until <= input.now) return false
      return writeIfUnchanged(input.lock.scope, row, { refreshing_until: null, last_error: input.error, updated_at: nextVersion(row, input.now),
        ...(input.permanent ? { status: "refresh_failed" } : {}) })
    },
  }
}
