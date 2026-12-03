import { z } from "zod"
import { eq, inArray } from "@openwork-ee/den-db/drizzle"
import { AuthUserTable, GatewayCredentialSetTable, GatewayLiteLlmIssuedKeyTable, GatewayProviderCredentialTable, MemberTable } from "@openwork-ee/den-db/schema"
import { LITELLM_ADMIN_CREDENTIAL_SUBJECT, LITELLM_DOC_URL, LITELLM_ENTRA_KEY_SOURCE, LITELLM_ENV, LITELLM_OIDC_KEY_SOURCE, LITELLM_NPM, LITELLM_PROVIDER_ID, LITELLM_PROVIDER_NAME, isLiteLlmProviderId, liteLlmSpendTrackingEnabled } from "@openwork-ee/gateway-catalog"
import { GATEWAY_LITELLM_SIGN_IN_OUTCOMES, GATEWAY_LITELLM_SIGN_IN_STEPS, type GatewayLiteLlmSignInCheck, type GatewayLiteLlmStatus } from "@openwork/types/den/gateway"
import { isDenTypeId } from "@openwork-ee/utils/typeid"
import { db } from "../db.js"
import { normalizeLiteLlmBaseUrl } from "./litellm.js"
import type { ModelsDevProvider } from "./models-dev.js"

const storedModelSchema = z.object({ id: z.string().min(1).max(255), name: z.string().min(1).max(255), config: z.record(z.string(), z.unknown()) })
const signInCheckSchema = z.object({
  at: z.string().min(1).max(64),
  memberId: z.string().min(1).max(255),
  outcome: z.enum(GATEWAY_LITELLM_SIGN_IN_OUTCOMES),
  step: z.enum(GATEWAY_LITELLM_SIGN_IN_STEPS).nullable(),
  code: z.string().regex(/^[a-z0-9_]{1,64}$/).nullable(),
  httpStatus: z.number().int().min(100).max(599).nullable(),
})
export type LiteLlmSignInCheck = z.infer<typeof signInCheckSchema>
const settingsSchema = z.object({
  version: z.literal(1),
  mode: z.enum(["org", "member"]),
  credentialSetId: z.string().min(1),
  catalog: z.array(storedModelSchema).max(500),
  teams: z.array(z.object({ id: z.string().min(1), alias: z.string().nullable(), modelSetKey: z.string().nullable() })).max(1000),
  groups: z.record(z.string(), z.string()),
  members: z.record(z.string(), z.object({ grantId: z.string().nullable(), groupId: z.string(), teamId: z.string().nullable(), matchedAt: z.string() })),
  lastSyncedAt: z.string().nullable(),
  lastSyncError: z.string().nullable(),
  keySource: z.enum(["personal", "issued", LITELLM_ENTRA_KEY_SOURCE, LITELLM_OIDC_KEY_SOURCE]).default("personal"),
  entraScope: z.string().min(1).max(512).optional(),
  oidcIssuer: z.string().min(1).max(2048).optional(),
  oidcScope: z.string().min(1).max(1024).optional(),
  issueStrategy: z.enum(["per_team", "mirror"]).default("per_team"),
  mirrorFallback: z.enum(["per_team", "error"]).default("per_team"),
  teamSets: z.record(z.string(), z.string()).default({}),
  signInCheck: signInCheckSchema.nullable().catch(null).default(null),
}).refine((settings) => settings.keySource !== LITELLM_ENTRA_KEY_SOURCE || (settings.mode === "member" && settings.entraScope !== undefined), "Microsoft Entra sign-in needs member mode and an API scope.")
  .refine((settings) => settings.keySource !== LITELLM_OIDC_KEY_SOURCE || (settings.mode === "member" && settings.oidcIssuer !== undefined && settings.oidcScope !== undefined), "Company sign-in needs member mode, an issuer and an API scope.")
export type LiteLlmSettings = z.infer<typeof settingsSchema>

export function isLiteLlmEntraSignIn(settings: LiteLlmSettings | null): settings is LiteLlmSettings & { entraScope: string } {
  return settings?.mode === "member" && settings.keySource === LITELLM_ENTRA_KEY_SOURCE && settings.entraScope !== undefined
}

export function isLiteLlmOidcSignIn(settings: LiteLlmSettings | null): settings is LiteLlmSettings & { oidcIssuer: string; oidcScope: string } {
  return settings?.mode === "member" && settings.keySource === LITELLM_OIDC_KEY_SOURCE && settings.oidcIssuer !== undefined && settings.oidcScope !== undefined
}

export function isLiteLlmTokenSignInSettings(settings: LiteLlmSettings | null) {
  return isLiteLlmEntraSignIn(settings) || isLiteLlmOidcSignIn(settings)
}

export function readLiteLlmSettings(settings: Record<string, unknown>): LiteLlmSettings | null {
  const parsed = settingsSchema.safeParse(settings.litellm)
  return parsed.success ? parsed.data : null
}

export function liteLlmCatalogProvider(provider: { settings: Record<string, unknown> }): ModelsDevProvider {
  return {
    id: LITELLM_PROVIDER_ID, name: LITELLM_PROVIDER_NAME, npm: LITELLM_NPM, env: [...LITELLM_ENV], doc: LITELLM_DOC_URL, api: null,
    config: { id: LITELLM_PROVIDER_ID, name: LITELLM_PROVIDER_NAME, npm: LITELLM_NPM, env: [...LITELLM_ENV], doc: LITELLM_DOC_URL },
    models: readLiteLlmSettings(provider.settings)?.catalog ?? [],
  }
}

const ATTENTION_STATUSES = ["not_in_litellm", "no_key_to_mirror", "no_models", "error"] as const

export type LiteLlmStatusMember = {
  id: typeof MemberTable.$inferSelect.id
  name: string | null
  email: string | null
}

export type LiteLlmStatusCredentialRow = {
  credentialSetId: typeof GatewayCredentialSetTable.$inferSelect.id
  subject: string
  status: string
  memberId: typeof MemberTable.$inferSelect.id | null
}

export type LiteLlmStatusIssuedKeyRow = {
  memberId: typeof GatewayLiteLlmIssuedKeyTable.$inferSelect.org_membership_id
  slot: string
  status: string
}

export type LiteLlmStatusPreloaded = {
  setIds: readonly typeof GatewayCredentialSetTable.$inferSelect.id[]
  credentials: readonly LiteLlmStatusCredentialRow[]
  issuedRows?: readonly LiteLlmStatusIssuedKeyRow[]
  people?: readonly LiteLlmStatusMember[]
}

export function liteLlmStatusLookupMemberIds(
  settings: LiteLlmSettings,
  issuedRows: readonly Pick<LiteLlmStatusIssuedKeyRow, "memberId" | "slot" | "status">[],
): Array<typeof MemberTable.$inferSelect.id> {
  const attentionRows = issuedRows.filter((row) => row.slot === "member" && ATTENTION_STATUSES.some((status) => status === row.status))
  const tokenSignIn = isLiteLlmEntraSignIn(settings) || isLiteLlmOidcSignIn(settings)
  const check = tokenSignIn ? settings.signInCheck : null
  const checkMemberId = check && isDenTypeId("member", check.memberId) ? check.memberId : null
  return [...attentionRows.slice(0, 50).map((row) => row.memberId), ...(checkMemberId ? [checkMemberId] : [])]
}

export async function liteLlmStatus(
  provider: { id: typeof GatewayCredentialSetTable.$inferSelect.gateway_provider_id; provider_id: string; settings: Record<string, unknown> },
  primary = false,
  preloaded?: LiteLlmStatusPreloaded,
): Promise<GatewayLiteLlmStatus | undefined> {
  const settings = isLiteLlmProviderId(provider.provider_id) ? readLiteLlmSettings(provider.settings) : null
  if (!settings) return undefined
  const reader = primary ? db.$primary : db
  let credentials: ReadonlyArray<Pick<LiteLlmStatusCredentialRow, "subject" | "status" | "memberId">>
  if (preloaded) {
    const setIds = new Set(preloaded.setIds)
    credentials = setIds.size ? preloaded.credentials.filter((row) => setIds.has(row.credentialSetId)) : []
  } else {
    const set = await reader.select().from(GatewayCredentialSetTable).where(eq(GatewayCredentialSetTable.gateway_provider_id, provider.id))
    credentials = set.length ? await reader.select({ subject: GatewayProviderCredentialTable.subject, status: GatewayProviderCredentialTable.status, memberId: GatewayProviderCredentialTable.org_membership_id })
      .from(GatewayProviderCredentialTable).where(inArray(GatewayProviderCredentialTable.credential_set_id, set.map((row) => row.id))) : []
  }
  const syncSubject = settings.mode === "org" ? "org" : LITELLM_ADMIN_CREDENTIAL_SUBJECT
  let baseUrl: string | null = null
  try { baseUrl = typeof provider.settings.upstreamBaseUrl === "string" ? normalizeLiteLlmBaseUrl(provider.settings.upstreamBaseUrl).adminBaseUrl : null } catch { baseUrl = null }
  const issued = settings.mode === "member" && settings.keySource === "issued"
  const entra = isLiteLlmEntraSignIn(settings)
  const oidc = isLiteLlmOidcSignIn(settings)
  const issuedRows = issued
    ? preloaded?.issuedRows !== undefined
      ? preloaded.issuedRows
      : await reader.select({ memberId: GatewayLiteLlmIssuedKeyTable.org_membership_id, slot: GatewayLiteLlmIssuedKeyTable.slot, status: GatewayLiteLlmIssuedKeyTable.status })
          .from(GatewayLiteLlmIssuedKeyTable).where(eq(GatewayLiteLlmIssuedKeyTable.gateway_provider_id, provider.id))
    : []
  const attentionRows = issuedRows.filter((row) => row.slot === "member" && ATTENTION_STATUSES.some((status) => status === row.status))
  const tokenSignIn = entra || oidc
  const check = tokenSignIn ? settings.signInCheck : null
  const checkMemberId = check && isDenTypeId("member", check.memberId) ? check.memberId : null
  const lookupIds = [...attentionRows.slice(0, 50).map((row) => row.memberId), ...(checkMemberId ? [checkMemberId] : [])]
  const people = preloaded?.people !== undefined
    ? preloaded.people
    : lookupIds.length
      ? await reader.select({ id: MemberTable.id, name: AuthUserTable.name, email: AuthUserTable.email }).from(MemberTable)
          .innerJoin(AuthUserTable, eq(AuthUserTable.id, MemberTable.userId)).where(inArray(MemberTable.id, lookupIds))
      : []
  const signInCheck: GatewayLiteLlmSignInCheck | null = check
    ? { ...check, memberName: people.find((entry) => entry.id === check.memberId)?.name ?? null }
    : null
  return {
    mode: settings.mode,
    keySource: settings.mode === "member" ? settings.keySource : null,
    issueStrategy: issued ? settings.issueStrategy : null,
    mirrorFallback: issued ? settings.mirrorFallback : null,
    issuedMemberCount: new Set(issuedRows.filter((row) => row.slot !== "member" && row.status === "active").map((row) => row.memberId)).size,
    attentionCount: attentionRows.length,
    attention: attentionRows.slice(0, 50).flatMap((row) => {
      const person = people.find((entry) => entry.id === row.memberId)
      const reason = ATTENTION_STATUSES.find((status) => status === row.status)
      return person && reason ? [{ memberId: row.memberId, name: person.name, email: person.email, reason }] : []
    }),
    baseUrl,
    spendTracking: liteLlmSpendTrackingEnabled(settings.mode),
    hasSyncKey: !entra && !oidc && credentials.some((row) => row.subject === syncSubject && row.memberId === null && row.status === "active"),
    lastSyncedAt: settings.lastSyncedAt,
    lastSyncError: settings.lastSyncError,
    modelCount: settings.catalog.length,
    teamCount: settings.teams.length,
    connectedMemberCount: settings.mode === "member" ? new Set(credentials.filter((row) => row.memberId !== null && row.status === "active").map((row) => row.memberId)).size : 0,
    ...(entra ? { entraScope: settings.entraScope } : {}),
    ...(oidc ? { oidcIssuer: settings.oidcIssuer, oidcScope: settings.oidcScope } : {}),
    ...(tokenSignIn ? { signInCheck } : {}),
  }
}
