import { createHash, timingSafeEqual } from "node:crypto"
import { and, eq, inArray } from "@openwork-ee/den-db/drizzle"
import { OrganizationTable, ScimGroupTable, ScimProviderTable, SsoConnectionTable, SsoProviderTable, TeamTable } from "@openwork-ee/den-db/schema"
import { isDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import type { ConfigApplyStep, ConfigFieldChange, ResolvedConfigSecret } from "@openwork/types/den/config-blobs"
import type { PermissionKey } from "@openwork/types/den/permissions"
import { makeSignature } from "better-auth/crypto"
import { z } from "zod"
import { auth } from "../../auth.js"
import { auditChangeCapture } from "../../audit/request-capture.js"
import { env } from "../../env.js"
import { normalizeOrganizationMetadata } from "../../organization-limits.js"
import { permissionDeniedMessage } from "../../permissions/effective.js"
import { resolvePermissionsForMember } from "../../permissions/resolve.js"
import { updateOrganizationAction } from "../../routes/org/core.js"
import { updateScimGroupMappingMode } from "../../routes/org/scim.js"
import { deleteConnection, disableConnection, enableConnection, registerConnection } from "../../routes/org/sso.js"
import {
  ADMIN_REAUTH_MINUTES,
  DEFAULT_ADMIN_REAUTH_MINUTES,
  DEFAULT_MAX_SESSION_LENGTH_DAYS,
  DEFAULT_SESSION_LENGTH_HOURS,
  MAX_SESSION_LENGTH_DAYS,
  readSessionSecuritySettings,
  SESSION_LENGTH_HOURS,
} from "../../session-security-settings.js"
import {
  deploymentSsoProviderId,
  SsoConnectionMustStayActiveError,
  getOrganizationSsoConnection,
  getSsoAcsUrl,
  getSsoMetadataUrl,
  getSsoOidcRedirectUrl,
  getSsoProviderForConnection,
  hasEnabledOrganizationSsoConnection,
  listOrganizationSsoConnections,
  renameOrganizationSsoConnection,
} from "../../sso.js"
import { isOrganizationSsoReady } from "@openwork-ee/den-sso"
import { ssoDomainVerificationRecordsFor } from "../../sso-domain-verification.js"
import { defaultSsoConnectionName, parseSsoDomains } from "../../sso-domains.js"
import { getSsoTestPresentation, ssoConnectionEnableBlocker } from "../../sso-test-lifecycle.js"
import { ConfigApplyItemError, defineConfigArea, type ConfigApplyOp, type ConfigApplyResult, type ConfigAreaContext, type ConfigItem, type ConfigPreflightInfo, type ConfigPreflightResult } from "../area.js"
import { configRegistrationActor } from "../../deployment-principal.js"
import { activateDeploymentSso, checkDeploymentSsoActivation, checkDeploymentSsoRotation, deploymentSsoActivationBlocker, deploymentSsoTrust } from "../deployment-sso.js"
import { ConfigApplyError, configRouteContext, expectRouteOk, isJsonObject, resolvedSecret, secretPlaceholder, specObject, specSecretSchema, type ConfigRouteContext, type JsonObject } from "./route-support.js"

const AREA = "settings.auth-security"
const SESSION_ITEM_NAME = "Sign-in and sessions"
const SCIM_ITEM_NAME = "SCIM provisioning"

type SsoConnection = typeof SsoConnectionTable.$inferSelect
type SsoProvider = typeof SsoProviderTable.$inferSelect

const sessionSpecSchema = z.object({
  kind: z.literal("session"),
  requireSso: z.boolean().default(false),
  restrictDomainToSso: z.boolean().default(false),
  sessionLengthHours: z.literal(SESSION_LENGTH_HOURS).default(DEFAULT_SESSION_LENGTH_HOURS),
  maxSessionLengthDays: z.literal(MAX_SESSION_LENGTH_DAYS).default(DEFAULT_MAX_SESSION_LENGTH_DAYS),
  adminReauthMinutes: z.literal(ADMIN_REAUTH_MINUTES).default(DEFAULT_ADMIN_REAUTH_MINUTES),
}).strict()

const oidcSpecSchema = z.object({
  clientId: z.string().trim().min(1).max(512),
  clientSecret: specSecretSchema,
  scopes: z.array(z.string().trim().min(1).max(200)).max(50).default([]),
  skipDiscovery: z.boolean().default(true),
  authorizationEndpoint: z.string().url().max(2048).nullable().default(null),
  tokenEndpoint: z.string().url().max(2048).nullable().default(null),
  jwksEndpoint: z.string().url().max(2048).nullable().default(null),
  userInfoEndpoint: z.string().url().max(2048).nullable().default(null),
  tokenEndpointAuthentication: z.enum(["client_secret_basic", "client_secret_post"]).nullable().default(null),
}).strict()

const samlSpecSchema = z.object({
  entryPoint: z.string().url().max(2048),
  cert: z.string().trim().min(1).max(20_000).nullable().default(null),
  audience: z.string().trim().min(1).max(2048).nullable().default(null),
}).strict()

const ssoSetupSchema = z.object({
  domainVerified: z.boolean(),
  testStatus: z.string().max(32),
  redirectUrl: z.string().max(4096).nullable(),
  acsUrl: z.string().max(4096).nullable(),
  metadataUrl: z.string().max(4096).nullable(),
}).strict()

const ssoConnectionSpecSchema = z.object({
  kind: z.literal("sso-connection"),
  protocol: z.enum(["oidc", "saml"]),
  issuer: z.string().url().max(2048),
  domains: z.array(z.string().trim().toLowerCase().min(1).max(253)).min(1).max(20),
  enabled: z.boolean().default(false),
  oidc: oidcSpecSchema.nullable().default(null),
  saml: samlSpecSchema.nullable().default(null),
  setup: ssoSetupSchema.optional(),
}).strict()

const scimGroupInfoSchema = z.object({
  displayName: z.string().max(255),
  team: z.string().max(255).nullable(),
}).strict()

const scimSpecSchema = z.object({
  kind: z.literal("scim"),
  groupMappingMode: z.enum(["metadata_only", "create_teams"]).default("metadata_only"),
  groups: z.array(scimGroupInfoSchema).max(2_000).optional(),
}).strict()

const ssoConnectionApplySchema = ssoConnectionSpecSchema.extend({
  oidc: oidcSpecSchema.extend({ clientSecret: z.unknown() }).nullable().default(null),
})

const authSecuritySpecSchema = z.discriminatedUnion("kind", [sessionSpecSchema, ssoConnectionSpecSchema, scimSpecSchema])

type SessionSpec = z.infer<typeof sessionSpecSchema>
type SsoConnectionSpec = z.infer<typeof ssoConnectionApplySchema>
type SessionField = Exclude<keyof SessionSpec, "kind">
const SESSION_FIELDS: readonly SessionField[] = ["requireSso", "restrictDomainToSso", "sessionLengthHours", "maxSessionLengthDays", "adminReauthMinutes"]

function specKind(spec: unknown): string | null {
  return isJsonObject(spec) && typeof spec.kind === "string" ? spec.kind : null
}

function normalizeIssuer(value: string): string {
  return value.trim().replace(/\/+$/, "").toLowerCase()
}

function sortedDomains(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string").map((entry) => entry.trim().toLowerCase()).sort() : []
}

function parseConfigJson(value: string | null): JsonObject | null {
  if (!value) return null
  try {
    const parsed: unknown = JSON.parse(value)
    return isJsonObject(parsed) ? parsed : null
  } catch {
    return null
  }
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null
}

function topField(path: string): string {
  const match = /^[^.[\]]+/.exec(path)
  return match ? match[0] : path
}

function changedTopFields(changes: readonly ConfigFieldChange[]): Set<string> {
  return new Set(changes.map((change) => topField(change.path)))
}

function parseSpec<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(specObject(value))
  if (parsed.success) return parsed.data
  const issue = parsed.error.issues[0]
  const field = issue?.path.filter((segment): segment is string | number => typeof segment !== "symbol").join(".")
  throw failure("invalid_spec", issue ? `${field || "spec"}: ${issue.message}` : "The setting is not valid.", field ? { field } : {})
}

function failure(code: string, message: string, options: { field?: string; step?: ConfigApplyStep; status?: number } = {}, stepsDone: ConfigApplyStep[] = []): ConfigApplyItemError {
  return new ConfigApplyItemError({ code, message, ...options }, stepsDone)
}

async function step<T>(stepsDone: ConfigApplyStep[], current: ConfigApplyStep, field: string | undefined, run: () => Promise<T>): Promise<T> {
  try {
    const result = await run()
    stepsDone.push(current)
    return result
  } catch (error) {
    if (error instanceof ConfigApplyItemError) throw error
    const code = error instanceof ConfigApplyError ? error.code : "apply_failed"
    const status = error instanceof ConfigApplyError ? error.status : undefined
    const message = error instanceof Error ? error.message : String(error)
    throw failure(code, message, { ...(field ? { field } : {}), step: current, ...(status ? { status } : {}) }, [...stepsDone])
  }
}

async function heldPermissions(ctx: ConfigAreaContext) {
  return resolvePermissionsForMember({
    organizationId: normalizeDenTypeId("organization", ctx.organizationId),
    memberId: normalizeDenTypeId("member", ctx.actor.memberId),
  })
}

async function requireActorPermission(ctx: ConfigAreaContext, key: PermissionKey) {
  if (!(await heldPermissions(ctx)).has(key)) throw failure("forbidden", permissionDeniedMessage(key), { status: 403 })
}

async function withActorAuthHeaders<T>(ctx: ConfigAreaContext, run: (headers: Headers) => Promise<T>): Promise<T> {
  const authContext = await auth.$context
  const userId = normalizeDenTypeId("user", ctx.actor.userId)
  const session = await configRegistrationActor.run(userId, () => authContext.internalAdapter.createSession(userId, true))
  try {
    const signature = await makeSignature(session.token, authContext.secret)
    const headers = new Headers({ cookie: `${authContext.authCookies.sessionToken.name}=${encodeURIComponent(`${session.token}.${signature}`)}` })
    return await run(headers)
  } finally {
    await authContext.internalAdapter.deleteSession(session.token).catch(() => undefined)
  }
}

type SessionState = { spec: SessionSpec; metadataRequireSso: boolean; metadataRestrictDomain: boolean }

async function readSessionState(ctx: ConfigAreaContext): Promise<SessionState> {
  const [row] = await ctx.db
    .select({ metadata: OrganizationTable.metadata })
    .from(OrganizationTable)
    .where(eq(OrganizationTable.id, normalizeDenTypeId("organization", ctx.organizationId)))
    .limit(1)
  if (!row) throw failure("organization_not_found", "The organization no longer exists.", { status: 404 })
  const metadata = normalizeOrganizationMetadata(row.metadata).metadata
  const settings = readSessionSecuritySettings(row.metadata)
  const requireSso = metadata.requireSso === true
  const restrictDomainToSso = metadata.restrictDomainToSso === true
  return {
    spec: { kind: "session", requireSso, restrictDomainToSso, ...settings },
    metadataRequireSso: requireSso,
    metadataRestrictDomain: restrictDomainToSso,
  }
}

function sessionItem(ctx: ConfigAreaContext, spec: SessionSpec): ConfigItem {
  return { id: ctx.organizationId, key: null, name: SESSION_ITEM_NAME, spec }
}

function portableAudience(value: unknown): string | null {
  const audience = stringOrNull(value)
  if (!audience) return null
  return normalizeIssuer(audience) === normalizeIssuer(env.betterAuthUrl) ? null : audience
}

function portableCertificate(value: unknown): string | null {
  const cert = stringOrNull(value)
  if (!cert || /PRIVATE KEY/i.test(cert)) return null
  return cert
}

function ssoConnectionItem(connection: SsoConnection, provider: SsoProvider | null): ConfigItem {
  const protocol = connection.kind === "saml" ? "saml" : "oidc"
  const oidcConfig = protocol === "oidc" ? parseConfigJson(provider?.oidcConfig ?? null) : null
  const samlConfig = protocol === "saml" ? parseConfigJson(provider?.samlConfig ?? null) : null
  const tokenAuth = oidcConfig?.tokenEndpointAuthentication
  const spec: SsoConnectionSpec = {
    kind: "sso-connection",
    protocol,
    issuer: connection.issuer,
    domains: parseSsoDomains(connection.domain).sort(),
    enabled: isOrganizationSsoReady({ connection, provider }),
    oidc: protocol === "oidc" ? {
      clientId: stringOrNull(oidcConfig?.clientId) ?? "",
      clientSecret: secretPlaceholder(AREA, connection.id, "oidc.clientSecret", Boolean(stringOrNull(oidcConfig?.clientSecret))),
      scopes: Array.isArray(oidcConfig?.scopes) ? oidcConfig.scopes.filter((scope): scope is string => typeof scope === "string") : [],
      skipDiscovery: typeof oidcConfig?.skipDiscovery === "boolean" ? oidcConfig.skipDiscovery : true,
      authorizationEndpoint: stringOrNull(oidcConfig?.authorizationEndpoint),
      tokenEndpoint: stringOrNull(oidcConfig?.tokenEndpoint),
      jwksEndpoint: stringOrNull(oidcConfig?.jwksEndpoint),
      userInfoEndpoint: stringOrNull(oidcConfig?.userInfoEndpoint),
      tokenEndpointAuthentication: tokenAuth === "client_secret_basic" || tokenAuth === "client_secret_post" ? tokenAuth : null,
    } : null,
    saml: protocol === "saml" ? {
      entryPoint: stringOrNull(samlConfig?.entryPoint) ?? connection.issuer,
      cert: portableCertificate(samlConfig?.cert),
      audience: portableAudience(samlConfig?.audience),
    } : null,
    setup: {
      domainVerified: provider?.domainVerified ?? false,
      testStatus: getSsoTestPresentation(connection).testStatus,
      redirectUrl: protocol === "oidc" ? getSsoOidcRedirectUrl(connection.providerId) : null,
      acsUrl: protocol === "saml" ? getSsoAcsUrl(connection.providerId) : null,
      metadataUrl: protocol === "saml" ? getSsoMetadataUrl(connection.providerId) : null,
    },
  }
  return { id: connection.id, key: null, name: connection.name?.trim() || defaultSsoConnectionName(connection.issuer), spec }
}

async function readSsoItems(ctx: ConfigAreaContext, ids: readonly string[] | null): Promise<ConfigItem[]> {
  const organizationId = normalizeDenTypeId("organization", ctx.organizationId)
  const connectionIds = ids === null ? null : ids.filter((id) => isDenTypeId("ssoConnection", id)).map((id) => normalizeDenTypeId("ssoConnection", id))
  const connections = connectionIds === null
    ? await listOrganizationSsoConnections(organizationId, ctx.db)
    : connectionIds.length === 0 ? [] : await ctx.db.select().from(SsoConnectionTable)
      .where(and(eq(SsoConnectionTable.organizationId, organizationId), inArray(SsoConnectionTable.id, connectionIds)))
  const items: ConfigItem[] = []
  for (const connection of connections) items.push(ssoConnectionItem(connection, await getSsoProviderForConnection(connection, ctx.db)))
  return items
}

async function readScimItem(ctx: ConfigAreaContext): Promise<ConfigItem | null> {
  const organizationId = normalizeDenTypeId("organization", ctx.organizationId)
  const [provider] = await ctx.db.select().from(ScimProviderTable).where(eq(ScimProviderTable.organizationId, organizationId)).limit(1)
  if (!provider) return null
  const groups = await ctx.db
    .select({ displayName: ScimGroupTable.displayName, team: TeamTable.name })
    .from(ScimGroupTable)
    .leftJoin(TeamTable, eq(TeamTable.id, ScimGroupTable.teamId))
    .where(and(eq(ScimGroupTable.organizationId, organizationId), eq(ScimGroupTable.providerId, provider.providerId)))
  return {
    id: provider.id,
    key: null,
    name: SCIM_ITEM_NAME,
    spec: {
      kind: "scim",
      groupMappingMode: provider.groupMappingMode === "create_teams" ? "create_teams" : "metadata_only",
      groups: groups
        .map((group) => ({ displayName: group.displayName, team: group.team ?? null }))
        .sort((left, right) => left.displayName.localeCompare(right.displayName)),
    },
  }
}

async function readItemsById(ctx: ConfigAreaContext, ids: readonly string[] | null): Promise<ConfigItem[]> {
  const wanted = ids === null ? null : new Set(ids)
  const items: ConfigItem[] = []
  if (!wanted || wanted.has(ctx.organizationId)) items.push(sessionItem(ctx, (await readSessionState(ctx)).spec))
  items.push(...await readSsoItems(ctx, ids))
  if (!wanted || ids?.some((id) => isDenTypeId("scimProvider", id))) {
    if ((await heldPermissions(ctx)).has("scim.view")) {
      const scim = await readScimItem(ctx)
      if (scim && (!wanted || wanted.has(scim.id))) items.push(scim)
    }
  }
  return items
}

async function wouldLockOut(ctx: ConfigAreaContext, connection: SsoConnection): Promise<string | null> {
  const state = await readSessionState(ctx)
  if (!state.metadataRequireSso && !state.metadataRestrictDomain) return null
  const organizationId = normalizeDenTypeId("organization", ctx.organizationId)
  let readyOthers = 0
  let thisReady = false
  for (const candidate of await listOrganizationSsoConnections(organizationId, ctx.db)) {
    const ready = isOrganizationSsoReady({ connection: candidate, provider: await getSsoProviderForConnection(candidate, ctx.db) })
    if (!ready) continue
    if (candidate.id === connection.id) thisReady = true
    else readyOthers += 1
  }
  if (!thisReady || readyOthers > 0) return null
  return "This is the organization's only working SSO connection and SSO is required: members could no longer sign in. Turn off \"Require SSO\" (and \"Restrict this domain to our SSO\") first, then import again."
}

async function applySession(ctx: ConfigAreaContext, op: Exclude<ConfigApplyOp, { kind: "delete" }>): Promise<ConfigApplyResult> {
  await requireActorPermission(ctx, "organization.update")
  const next = parseSpec(sessionSpecSchema, op.item.spec)
  const current = (await readSessionState(ctx)).spec
  const named = op.kind === "update" ? changedTopFields(op.changes) : new Set<string>(SESSION_FIELDS)
  const warnings: string[] = []
  const localId = ctx.organizationId
  const fields = SESSION_FIELDS.filter((field) => named.has(field) && current[field] !== next[field])

  if (fields.length === 0) return { localId, warnings, steps: [] }

  const steps: ConfigApplyStep[] = fields.map((field) => ({ action: "set", target: field, detail: String(next[field]) }))
  const enabling = fields.filter((field) => (field === "requireSso" || field === "restrictDomainToSso") && next[field] === true)
  if (enabling.length > 0 && !await hasEnabledOrganizationSsoConnection(normalizeDenTypeId("organization", ctx.organizationId))) {
    throw failure("sso_not_ready", "SSO can't be required yet: this organization has no enabled SSO connection with a verified domain. Set up, verify, test and enable a connection, then turn on \"Require SSO\".", { field: enabling[0], step: steps.find((entry) => entry.target === enabling[0]) })
  }

  if (enabling.length > 0) {
    throw failure("sso_session_required", "Requiring SSO must be turned on by an admin signed in through this organization's SSO, so nobody is locked out. Sign in with SSO and turn it on in Settings › Auth & Security; nothing was changed.", { field: enabling[0], status: 409 })
  }

  const { c, payload } = await configRouteContext(ctx)
  const input = {
    ...(fields.includes("requireSso") ? { requireSso: next.requireSso } : {}),
    ...(fields.includes("restrictDomainToSso") ? { restrictDomainToSso: next.restrictDomainToSso } : {}),
    ...(fields.includes("sessionLengthHours") ? { sessionLengthHours: next.sessionLengthHours } : {}),
    ...(fields.includes("maxSessionLengthDays") ? { maxSessionLengthDays: next.maxSessionLengthDays } : {}),
    ...(fields.includes("adminReauthMinutes") ? { adminReauthMinutes: next.adminReauthMinutes } : {}),
  }
  try {
    await expectRouteOk(await updateOrganizationAction(c, payload, input), "Update sign-in settings")
  } catch (error) {
    if (error instanceof ConfigApplyError && error.code === "sso_session_required") {
      throw failure(error.code, "Requiring SSO must be turned on by an admin signed in through this organization's SSO, so nobody is locked out. Sign in with SSO and turn it on in Settings › Auth & Security; nothing was changed.", { field: enabling[0] ?? "requireSso", status: 409 })
    }
    const code = error instanceof ConfigApplyError ? error.code : "apply_failed"
    throw failure(code, error instanceof Error ? error.message : String(error), { ...(steps[0] ? { step: steps[0] } : {}) })
  }
  return { localId, warnings, steps }
}

function registrationBody(spec: SsoConnectionSpec, name: string, clientSecret: string | null): { kind: "oidc" | "saml"; body: JsonObject } {
  const common = { issuer: spec.issuer, domains: spec.domains, name }
  if (spec.protocol === "saml") {
    if (!spec.saml) throw failure("invalid_spec", "A SAML connection needs its saml settings.", { field: "saml" })
    if (!spec.saml.cert) throw failure("needs_input", "Enter the identity provider's signing certificate (saml.cert).", { field: "saml.cert" })
    return {
      kind: "saml",
      body: { ...common, entryPoint: spec.saml.entryPoint, cert: spec.saml.cert, ...(spec.saml.audience ? { audience: spec.saml.audience } : {}) },
    }
  }
  const oidc = spec.oidc
  if (!oidc) throw failure("invalid_spec", "An OIDC connection needs its oidc settings.", { field: "oidc" })
  if (!clientSecret) throw failure("needs_input", "Enter the OIDC client secret for this connection.", { field: "oidc.clientSecret" })
  const optional = (key: string, value: string | null) => value ? { [key]: value } : {}
  return {
    kind: "oidc",
    body: {
      ...common,
      clientId: oidc.clientId,
      clientSecret,
      ...(oidc.scopes.length > 0 ? { scopes: oidc.scopes } : {}),
      skipDiscovery: oidc.skipDiscovery,
      ...optional("authorizationEndpoint", oidc.authorizationEndpoint),
      ...optional("tokenEndpoint", oidc.tokenEndpoint),
      ...optional("jwksEndpoint", oidc.jwksEndpoint),
      ...optional("userInfoEndpoint", oidc.userInfoEndpoint),
      ...optional("tokenEndpointAuthentication", oidc.tokenEndpointAuthentication),
    },
  }
}

function clientSecretFor(spec: SsoConnectionSpec, decision: ResolvedConfigSecret | null, stored: SsoProvider | null): string | null {
  if (spec.protocol !== "oidc") return null
  if (decision?.decision === "value") return decision.value
  if (decision?.decision === "unset") throw failure("invalid_spec", "An OIDC connection can't work without a client secret; enter one instead of unsetting it.", { field: "oidc.clientSecret" })
  return stringOrNull(parseConfigJson(stored?.oidcConfig ?? null)?.clientSecret)
}

function setupWarnings(connection: SsoConnection, provider: SsoProvider | null, wasEnabled: boolean, activating = false): string[] {
  const warnings: string[] = []
  const domains = parseSsoDomains(connection.domain)
  if (!activating && !provider?.domainVerified) {
    const records = ssoDomainVerificationRecordsFor(connection).map((record) => record.dnsName).join(", ")
    warnings.push(`Domain verification doesn't carry over: verify ${domains.join(", ")} for this organization (DNS TXT record${domains.length > 1 ? "s" : ""} ${records}) in Settings › Auth & Security.`)
  }
  if (connection.kind === "saml") {
    warnings.push(`Ask the identity provider admin to use this instance's SAML URLs: ACS ${getSsoAcsUrl(connection.providerId)}, metadata ${getSsoMetadataUrl(connection.providerId)}.`)
  } else {
    warnings.push(`Ask the identity provider admin to add this redirect URL to the OIDC app: ${getSsoOidcRedirectUrl(connection.providerId)}.`)
  }
  if (!activating) {
    warnings.push(wasEnabled
      ? "The connection was enabled in the source but starts disabled here: test it and enable it in Settings › Auth & Security."
      : "The connection is disabled until it is tested and enabled in Settings › Auth & Security.")
  }
  return warnings
}

async function register(ctx: ConfigAreaContext, route: ConfigRouteContext, kind: "oidc" | "saml", body: JsonObject, target: SsoConnection | null | undefined, primaryProviderId?: string, keepActive = false): Promise<SsoConnection> {
  let outcome: Awaited<ReturnType<typeof registerConnection>>
  try {
    outcome = await withActorAuthHeaders(ctx, (headers) => registerConnection({ kind, payload: route.payload, headers, capture: auditChangeCapture(route.c), body, target, ...(primaryProviderId === undefined ? {} : { primaryProviderId }), ...(keepActive ? { keepActive } : {}) }))
  } catch (error) {
    if (error instanceof SsoConnectionMustStayActiveError) throw new ConfigApplyError("sso_activation_failed", error.message)
    const unreported = "The SSO connection could not be saved."
    throw new ConfigApplyError("sso_registration_failed", deploymentSsoTrust() ? `${unreported} Check the identity provider's addresses and certificate.` : error instanceof Error ? error.message : unreported)
  }
  if (outcome.ok) return outcome.connection
  if (outcome.status === 402) throw new ConfigApplyError("plan_required", "SSO requires a Team or Enterprise plan.", 402)
  const detail = outcome.body.details[0]
  throw new ConfigApplyError("invalid_request", detail ? detail.message : "The SSO configuration was rejected.", 400)
}

async function loadConnection(ctx: ConfigAreaContext, id: string): Promise<SsoConnection> {
  if (!isDenTypeId("ssoConnection", id)) throw failure("not_found", "The SSO connection no longer exists.", { status: 404 })
  const [connection] = await ctx.db.select().from(SsoConnectionTable)
    .where(and(eq(SsoConnectionTable.organizationId, normalizeDenTypeId("organization", ctx.organizationId)), eq(SsoConnectionTable.id, normalizeDenTypeId("ssoConnection", id))))
    .limit(1)
  if (!connection) throw failure("not_found", "The SSO connection no longer exists.", { status: 404 })
  return connection
}

async function activateSsoForDeployment(connection: SsoConnection, route: ConfigRouteContext, steps: ConfigApplyStep[]): Promise<void> {
  await step(steps, { action: "set", target: "enabled", detail: "true" }, "enabled", async () => {
    const activation = await activateDeploymentSso(connection, auditChangeCapture(route.c))
    if (!activation.ok) throw new ConfigApplyError("sso_activation_failed", activation.message)
  })
}

async function refuseBlockedDeploymentActivation(): Promise<void> {
  const blocker = await deploymentSsoActivationBlocker()
  if (blocker) throw failure("sso_activation_failed", blocker, { field: "enabled" })
}

const FIRST_DEPLOYMENT_SSO_CONNECTION_ONLY = "The deployment activates only the first SSO connection: this organization already has a connection."

async function createSsoConnection(ctx: ConfigAreaContext, op: Extract<ConfigApplyOp, { kind: "create" }>): Promise<ConfigApplyResult> {
  const trust = deploymentSsoTrust()
  const spec = parseSpec(ssoConnectionApplySchema, op.item.spec)
  const raw = specObject(op.item.spec)
  const decision = spec.protocol === "oidc" && isJsonObject(raw.oidc) ? resolvedSecret(raw.oidc.clientSecret, "oidc.clientSecret") : null
  if (decision?.decision === "keep") throw failure("needs_input", "A new connection has no stored client secret to keep: enter the OIDC client secret.", { field: "oidc.clientSecret" })
  const { kind, body } = registrationBody(spec, op.item.name, clientSecretFor(spec, decision, null))
  const route = await configRouteContext(ctx)
  const existing = await listOrganizationSsoConnections(route.payload.organization.id, trust ? ctx.db.$primary : ctx.db)
  if (trust && spec.enabled && existing.length > 0) throw failure("sso_activation_failed", FIRST_DEPLOYMENT_SSO_CONNECTION_ONLY, { field: "enabled" })
  if (trust && spec.enabled) await refuseBlockedDeploymentActivation()
  const createStep: ConfigApplyStep = { action: "create", target: "connection", detail: `${kind.toUpperCase()} ${spec.domains.join(", ")}` }
  const steps: ConfigApplyStep[] = []
  const primaryProviderId = trust && existing.length === 0 ? deploymentSsoProviderId(route.payload.organization.slug) : undefined
  const connection = await step(steps, createStep, undefined, () => register(ctx, route, kind, body, existing.length === 0 ? undefined : null, primaryProviderId))
  if (trust && spec.enabled) {
    await activateSsoForDeployment(connection, route, steps)
    return { localId: connection.id, warnings: setupWarnings(connection, null, spec.enabled, true), steps }
  }
  const provider = await getSsoProviderForConnection(connection, ctx.db.$primary)
  return { localId: connection.id, warnings: setupWarnings(connection, provider, spec.enabled), steps }
}

const CONFIG_FIELDS = new Set(["protocol", "issuer", "domains", "oidc", "saml"])

function replacesSsoConfig(changed: ReadonlySet<string>, secretPaths: readonly string[]): boolean {
  return [...changed].some((field) => CONFIG_FIELDS.has(field)) || secretPaths.length > 0
}

const IDENTITY_FIELDS = ["protocol", "issuer", "domains", "enabled"]

function updatesCredentialsOnly(changed: ReadonlySet<string>, secretPaths: readonly string[]): boolean {
  return replacesSsoConfig(changed, secretPaths) && !IDENTITY_FIELDS.some((field) => changed.has(field))
}

async function refuseBlockedDeploymentRotation(connection: SsoConnection): Promise<void> {
  const rotation = await checkDeploymentSsoRotation(connection)
  if (!rotation.ok) throw failure("sso_activation_failed", rotation.message, { field: "oidc.clientSecret" })
}

async function updateSsoConnection(ctx: ConfigAreaContext, op: Extract<ConfigApplyOp, { kind: "update" }>): Promise<ConfigApplyResult> {
  const trust = deploymentSsoTrust()
  if (specKind(op.previous.spec) !== "sso-connection") throw failure("kind_mismatch", "This item is a different kind of setting on the target.", { field: "kind" })
  const spec = parseSpec(ssoConnectionApplySchema, op.item.spec)
  const raw = specObject(op.item.spec)
  const connection = await loadConnection(ctx, op.targetId)
  const route = await configRouteContext(ctx)
  const changed = changedTopFields(op.changes)
  const replaceConfig = replacesSsoConfig(changed, op.secretPaths)
  const rename = changed.has("name")
  const enabledChange = changed.has("enabled")
  const steps: ConfigApplyStep[] = []
  const warnings: string[] = []
  let updatedForEnable: SsoConnection | null = null

  const staysActive = Boolean(trust) && spec.enabled && updatesCredentialsOnly(changed, op.secretPaths)
  if (staysActive) await refuseBlockedDeploymentRotation(connection)
  else if (trust && spec.enabled && (replaceConfig || enabledChange)) await refuseBlockedDeploymentActivation()

  if (replaceConfig) {
    const lockOut = staysActive ? null : await wouldLockOut(ctx, connection)
    if (lockOut) throw failure("would_lock_out", lockOut, { field: [...changed].find((field) => CONFIG_FIELDS.has(field)) ?? "oidc.clientSecret", status: 409 })
    const stored = await getSsoProviderForConnection(connection, ctx.db)
    const decision = spec.protocol === "oidc" && isJsonObject(raw.oidc) ? resolvedSecret(raw.oidc.clientSecret, "oidc.clientSecret") : null
    const keepFromOtherProtocol = decision?.decision !== "value" && connection.kind !== spec.protocol
    if (spec.protocol === "oidc" && keepFromOtherProtocol) throw failure("needs_input", "The connection changes to OIDC: enter its client secret.", { field: "oidc.clientSecret" })
    const { kind, body } = registrationBody(spec, op.item.name, clientSecretFor(spec, decision, stored))
    const oldest = await getOrganizationSsoConnection(route.payload.organization.id, ctx.db)
    const isPrimary = oldest?.id === connection.id
    const replaceStep: ConfigApplyStep = { action: "update", target: "connection", detail: `configuration (${[...changed].filter((field) => CONFIG_FIELDS.has(field)).concat(op.secretPaths.length > 0 ? ["client secret"] : []).join(", ")})` }
    const updated = await step(steps, replaceStep, undefined, () => register(ctx, route, kind, body, isPrimary && !staysActive ? undefined : connection, undefined, staysActive))
    if (staysActive) {
      warnings.push("The connection stayed enabled with its new credentials. They are checked at the next sign-in.")
    } else if (trust && spec.enabled) {
      if (enabledChange) updatedForEnable = updated
      else await activateSsoForDeployment(updated, route, steps)
      warnings.push(...setupWarnings(updated, null, spec.enabled, true))
    } else {
      const provider = await getSsoProviderForConnection(updated, ctx.db.$primary)
      warnings.push(...setupWarnings(updated, provider, spec.enabled).filter((warning) => !warning.startsWith("The connection was enabled") && !warning.startsWith("The connection is disabled")))
      warnings.push("The new configuration disables the connection until it is tested again in Settings › Auth & Security.")
    }
    if (rename) steps.push({ action: "set", target: "name", detail: op.item.name })
  } else if (rename) {
    await step(steps, { action: "set", target: "name", detail: op.item.name }, "name", async () => {
      const renamed = await renameOrganizationSsoConnection(connection, op.item.name.trim() || null, auditChangeCapture(route.c))
      if (!renamed) throw new ConfigApplyError("not_found", "The SSO connection no longer exists.", 404)
    })
  }

  if (enabledChange) {
    const fresh = updatedForEnable ?? await loadConnection(ctx, connection.id)
    if (spec.enabled) {
      const enabled = await enableConnection(route.payload, fresh, auditChangeCapture(route.c))
      if (enabled.ok) steps.push({ action: "set", target: "enabled", detail: "true" })
      else if (trust) await activateSsoForDeployment(fresh, route, steps)
      else warnings.push(`The connection was not enabled: ${enabled.message}`)
    } else if (fresh.status === "enabled") {
      const lockOut = await wouldLockOut(ctx, fresh)
      if (lockOut) throw failure("would_lock_out", lockOut, { field: "enabled", status: 409 }, [...steps])
      await step(steps, { action: "set", target: "enabled", detail: "false" }, "enabled", async () => {
        const disabled = await disableConnection(route.payload, fresh, auditChangeCapture(route.c))
        if (!disabled.ok) throw new ConfigApplyError("not_found", "The SSO connection no longer exists.", 404)
      })
    }
  }
  return { localId: connection.id, warnings, steps }
}

async function deleteSsoConnection(ctx: ConfigAreaContext, op: Extract<ConfigApplyOp, { kind: "delete" }>): Promise<ConfigApplyResult> {
  const connection = await loadConnection(ctx, op.targetId)
  const lockOut = await wouldLockOut(ctx, connection)
  if (lockOut) throw failure("would_lock_out", lockOut, { status: 409 })
  const route = await configRouteContext(ctx)
  const deleteStep: ConfigApplyStep = { action: "delete", target: "connection" }
  await step([], deleteStep, undefined, () => deleteConnection(route.payload, connection, auditChangeCapture(route.c)))
  return { localId: connection.id, steps: [deleteStep] }
}

function scimSetupGuidance(mode: "create_teams" | "metadata_only"): string[] {
  return [
    "SCIM provisioning isn't set up here and its token can't be carried over: once an SSO connection is enabled, generate a SCIM token in Settings › Auth & Security and give it and the SCIM URL to the identity provider.",
    `Then set group mapping to "${mode === "create_teams" ? "Create teams from groups" : "Keep groups as metadata"}". The identity provider pushes its groups again; teams are created from them.`,
  ]
}

async function applyScim(ctx: ConfigAreaContext, op: Exclude<ConfigApplyOp, { kind: "delete" }>): Promise<ConfigApplyResult> {
  await requireActorPermission(ctx, "scim.manage")
  const next = parseSpec(scimSpecSchema, op.item.spec)
  const route = await configRouteContext(ctx)
  const [provider] = await ctx.db.select().from(ScimProviderTable).where(eq(ScimProviderTable.organizationId, route.payload.organization.id)).limit(1)
  if (!provider) {
    return { localId: op.item.sourceId ?? ctx.organizationId, warnings: scimSetupGuidance(next.groupMappingMode), steps: [] }
  }
  const current = provider.groupMappingMode === "create_teams" ? "create_teams" : "metadata_only"
  const named = op.kind === "update" ? changedTopFields(op.changes).has("groupMappingMode") : true
  if (!named || current === next.groupMappingMode) return { localId: provider.id, steps: [] }
  const modeStep: ConfigApplyStep = { action: "set", target: "groupMappingMode", detail: next.groupMappingMode }
  await step([], modeStep, "groupMappingMode", async () => {
    const updated = await updateScimGroupMappingMode({ payload: route.payload, connection: provider, mode: next.groupMappingMode, capture: auditChangeCapture(route.c) })
    if (!updated.ok) throw new ConfigApplyError("forbidden", permissionDeniedMessage(updated.permission), 403)
  })
  return { localId: provider.id, steps: [modeStep] }
}

function enabledSwitches(op: Exclude<ConfigApplyOp, { kind: "delete" }>): Array<"requireSso" | "restrictDomainToSso"> {
  const next = sessionSpecSchema.safeParse(op.item.spec)
  if (!next.success) return []
  const previous = op.kind === "update" ? sessionSpecSchema.safeParse(op.previous.spec) : null
  const named = op.kind === "update" ? changedTopFields(op.changes) : null
  return (["requireSso", "restrictDomainToSso"] as const).filter((field) => next.data[field]
    && (named === null || named.has(field))
    && !(previous?.success && previous.data[field]))
}

async function sessionPreflight(ctx: ConfigAreaContext, op: Exclude<ConfigApplyOp, { kind: "delete" }>): Promise<ConfigPreflightResult | null> {
  const switches = enabledSwitches(op)
  const organizationId = normalizeDenTypeId("organization", ctx.organizationId)
  if (switches.length === 0) return null
  if (!await hasEnabledOrganizationSsoConnection(organizationId)) {
    return { block: "SSO can't be required yet: this organization has no enabled SSO connection with a verified domain. Set up, verify, test and enable a connection first (a connection this import creates starts disabled), or skip this item and turn on \"Require SSO\" by hand later." }
  }
  return { block: "Requiring SSO must be turned on by an admin signed in through this organization's SSO, so nobody is locked out; an import can't. Skip this item (or set it to off) and turn it on in Settings › Auth & Security." }
}

async function ssoConnectionPreflight(ctx: ConfigAreaContext, op: Exclude<ConfigApplyOp, { kind: "delete" }>, info: ConfigPreflightInfo): Promise<ConfigPreflightResult | null> {
  const spec = ssoConnectionApplySchema.safeParse(op.item.spec)
  if (!spec.success) return null
  if (spec.data.protocol === "saml" && !spec.data.saml?.cert && op.kind === "create") {
    return { block: "Enter the identity provider's signing certificate (saml.cert) in the file, or skip this connection." }
  }
  if (spec.data.protocol === "oidc") {
    const decision = info.secrets.find((secret) => secret.field === "oidc.clientSecret")?.decision
    if (decision === "unset") return { block: "An OIDC connection can't work without a client secret: enter one instead of leaving it unset, or skip this connection." }
    if (op.kind === "create" && decision === "keep") return { block: "A new connection has no stored client secret to keep: enter the OIDC client secret." }
  }
  if (!spec.data.enabled) return null
  const trust = deploymentSsoTrust()
  if (trust) return deploymentSsoPreflight(ctx, op, spec.data)
  if (op.kind === "create") return { warnings: ["The connection is enabled in the source but will start disabled here: test it and enable it in Settings › Auth & Security."] }
  return ssoEnablePreflight(ctx, op)
}

async function deploymentSsoPreflight(ctx: ConfigAreaContext, op: Exclude<ConfigApplyOp, { kind: "delete" }>, spec: SsoConnectionSpec): Promise<ConfigPreflightResult | null> {
  const organizationId = normalizeDenTypeId("organization", ctx.organizationId)
  let existing: { connection: SsoConnection } | null = null
  if (op.kind === "create") {
    if (await getOrganizationSsoConnection(organizationId, ctx.db.$primary)) return { block: FIRST_DEPLOYMENT_SSO_CONNECTION_ONLY }
  } else {
    const changed = changedTopFields(op.changes)
    if (!changed.has("enabled") && !replacesSsoConfig(changed, op.secretPaths)) return null
    const connection = await loadConnection(ctx, op.targetId)
    if (updatesCredentialsOnly(changed, op.secretPaths)) {
      const rotation = await checkDeploymentSsoRotation(connection)
      return rotation.ok ? null : { block: rotation.message }
    }
    existing = { connection }
  }
  const [organization] = await ctx.db.$primary.select({ slug: OrganizationTable.slug }).from(OrganizationTable)
    .where(eq(OrganizationTable.id, organizationId)).limit(1)
  if (!organization) return { block: "The organization no longer exists." }
  const check = await checkDeploymentSsoActivation({
    organizationSlug: organization.slug,
    spec: { protocol: spec.protocol, domains: spec.domains },
    existing,
  })
  return check.ok ? { warnings: check.warnings } : { block: check.message }
}

async function ssoEnablePreflight(ctx: ConfigAreaContext, op: Extract<ConfigApplyOp, { kind: "update" }>): Promise<ConfigPreflightResult | null> {
  const changed = changedTopFields(op.changes)
  if (!changed.has("enabled")) return null
  if ([...changed].some((field) => CONFIG_FIELDS.has(field)) || op.secretPaths.length > 0) return null
  const connection = await loadConnection(ctx, op.targetId)
  const blocker = ssoConnectionEnableBlocker(connection, await getSsoProviderForConnection(connection, ctx.db))
  if (!blocker) return null
  if (changed.size === 1) return { skip: `An import can't enable this connection yet. ${blocker} Then enable it in Settings › Auth & Security, or import this file again.` }
  return { warnings: [`The connection will stay disabled. ${blocker}`] }
}

async function scimPreflight(ctx: ConfigAreaContext, op: Exclude<ConfigApplyOp, { kind: "delete" }>): Promise<ConfigPreflightResult | null> {
  const next = scimSpecSchema.safeParse(op.item.spec)
  if (!next.success) return null
  const [provider] = await ctx.db.select({ id: ScimProviderTable.id }).from(ScimProviderTable)
    .where(eq(ScimProviderTable.organizationId, normalizeDenTypeId("organization", ctx.organizationId))).limit(1)
  return provider ? null : { skip: scimSetupGuidance(next.data.groupMappingMode).join(" ") }
}

function sessionIrreversible(op: ConfigApplyOp): string[] {
  if (op.kind === "delete") return []
  const next = sessionSpecSchema.safeParse(op.item.spec)
  if (!next.success) return []
  const previous = op.kind === "update" ? sessionSpecSchema.safeParse(op.previous.spec) : null
  const before = previous?.success ? previous.data : null
  const out: string[] = []
  if ((next.data.requireSso && before?.requireSso !== true) || (next.data.restrictDomainToSso && before?.restrictDomainToSso !== true)) {
    out.push("Members signed in with a password or Google must sign in again with SSO to open the organization.")
  }
  if (!before || next.data.sessionLengthHours < before.sessionLengthHours || next.data.maxSessionLengthDays < before.maxSessionLengthDays) {
    out.push("Members' sign-ins longer than the new session limits end now; they must sign in again.")
  }
  return out
}

function ssoIrreversible(op: ConfigApplyOp): string[] {
  if (op.kind === "delete") return ["The SSO identities linked through this connection are removed; members link them again after SSO is set up anew."]
  if (op.kind === "create") return []
  const changed = changedTopFields(op.changes)
  const out: string[] = []
  if ([...changed].some((field) => CONFIG_FIELDS.has(field)) || op.secretPaths.length > 0) {
    out.push("The connection is disabled until its new configuration is tested; members can't sign in with it meanwhile.")
    out.push("Its domain verification may restart: the DNS record must be checked again unless another connection already verified the domains.")
  }
  return out
}

function scimIrreversible(op: ConfigApplyOp): string[] {
  if (op.kind !== "update" || !changedTopFields(op.changes).has("groupMappingMode")) return []
  return [
    "Teams created from SCIM groups lose their permission sets and Admin designation; an owner must set them again.",
    "Switching to \"Create teams from groups\" replaces those teams' members with the identity provider's group members.",
  ]
}

export const settingsAuthSecurityArea = defineConfigArea({
  key: AREA,
  label: "Auth & Security",
  path: ["Settings", "Auth & Security"],
  specVersion: 1,
  specSchema: authSecuritySpecSchema,
  dependsOn: [],
  deployments: ["cloud", "self_hosted"],
  viewPermission: "sso.view",
  managePermission: "sso.manage",
  tables: ["sso_connection", "sso_provider", "scim_provider"],
  naturalKeys: [
    { label: "setting", get: (item) => {
      const kind = specKind(item.spec)
      return kind === "session" || kind === "scim" ? kind : null
    } },
    { label: "issuer and domains", get: (item) => {
      if (specKind(item.spec) !== "sso-connection" || typeof item.spec.issuer !== "string") return null
      return `${String(item.spec.protocol)} ${normalizeIssuer(item.spec.issuer)} ${sortedDomains(item.spec.domains).join(",")}`
    } },
    { label: "issuer", get: (item) => specKind(item.spec) === "sso-connection" && typeof item.spec.issuer === "string" ? normalizeIssuer(item.spec.issuer) : null },
  ],
  secretFields: ["oidc.clientSecret"],
  informationalFields: ["setup", "groups"],
  transactional: false,
  externalEffects: true,
  protectedFromDelete: (item) => {
    const kind = specKind(item.spec)
    if (kind === "session") return "Sign-in settings can't be deleted."
    if (kind === "scim") return "Removing SCIM provisioning deprovisions the people and teams it manages: do it in Settings › Auth & Security."
    return null
  },
  async preflight(ctx, op, info) {
    if (op.kind === "delete") return null
    const kind = specKind(op.item.spec)
    if (kind === "session") return sessionPreflight(ctx, op)
    if (kind === "sso-connection") return ssoConnectionPreflight(ctx, op, info)
    if (kind === "scim") return scimPreflight(ctx, op)
    return null
  },

  irreversible(op) {
    const kind = specKind(op.kind === "delete" ? op.previous.spec : op.item.spec)
    if (kind === "session") return sessionIrreversible(op)
    if (kind === "scim") return scimIrreversible(op)
    if (kind === "sso-connection") return ssoIrreversible(op)
    return []
  },

  async exportItems(ctx) {
    return readItemsById(ctx, null)
  },

  async secretInPlace(ctx, target, field, value) {
    if (field !== "oidc.clientSecret" || !isDenTypeId("ssoConnection", target.id)) return false
    const connection = await loadConnection(ctx, target.id).catch(() => null)
    const stored = connection ? stringOrNull(parseConfigJson((await getSsoProviderForConnection(connection, ctx.db.$primary))?.oidcConfig ?? null)?.clientSecret) : null
    if (!stored) return false
    const digest = (text: string) => new Uint8Array(createHash("sha256").update(text, "utf8").digest())
    return timingSafeEqual(digest(stored), digest(value))
  },
  async readItems(ctx, ids) {
    return readItemsById(ctx, ids)
  },

  async apply(ctx, op): Promise<ConfigApplyResult> {
    const kind = specKind(op.kind === "delete" ? op.previous.spec : op.item.spec)
    if (op.kind === "update" && specKind(op.previous.spec) !== kind) {
      throw failure("kind_mismatch", "This item is a different kind of setting on the target: match it to an item of the same kind.", { field: "kind" })
    }
    if (kind === "session") {
      if (op.kind === "delete") throw failure("not_deletable", "Sign-in settings can't be deleted.")
      return applySession(ctx, op)
    }
    if (kind === "scim") {
      if (op.kind === "delete") throw failure("not_deletable", "SCIM provisioning can't be removed by an import.")
      return applyScim(ctx, op)
    }
    if (kind === "sso-connection") {
      await requireActorPermission(ctx, "sso.manage")
      if (op.kind === "create") return createSsoConnection(ctx, op)
      if (op.kind === "update") return updateSsoConnection(ctx, op)
      return deleteSsoConnection(ctx, op)
    }
    throw failure("invalid_spec", `Unknown kind of Auth & Security setting: ${kind ?? "missing"}.`, { field: "kind" })
  },
})
