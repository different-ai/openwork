import { isDeepStrictEqual } from "node:util"
import { and, eq, isNotNull, isNull, or, sql } from "@openwork-ee/den-db/drizzle"
import {
  GatewayApiKeyTable, GatewayKeyTable, GatewayProviderAccessTable, GatewayProviderTable, GatewayCredentialSetTable,
  GatewayModelGroupTable, GatewayModelGroupModelTable, GatewayProviderModelTable,
  MemberTable, TeamTable, TeamMemberTable,
} from "@openwork-ee/den-db"
import { isDenTypeId } from "@openwork-ee/utils/typeid"
import { createGatewayModelAlias, parseGatewayModelAlias, isTrueFoundryProviderId, publicTrueFoundryModelConfig } from "@openwork-ee/gateway-catalog"
import { gatewayModelProfileConfig, gatewayModelProfileError, gatewayModelProfileSchema, type GatewaySelectionConflict, type GatewayUsableModel } from "@openwork/types/den/gateway"
import { AUTO_ROUTER_PROVIDER_ID, autoRouterModelId, autoRouterModelName } from "@openwork/types/den/auto-router"
import type { GatewayContext } from "./middleware/gateway-auth.js"
import { modelProfilesEnabled, ssoModelSignInEnabled } from "./features.js"
import { gatewayLog } from "./log.js"
import { withCredentialHealth } from "./credential-health.js"

export type GatewayAccessScope = GatewayContext & { gatewayProviderId: typeof GatewayProviderTable.$inferSelect.id }
export type GatewayAccessRow = {
  grant: typeof GatewayProviderAccessTable.$inferSelect
  group: typeof GatewayModelGroupTable.$inferSelect
  credentialSet: typeof GatewayCredentialSetTable.$inferSelect
  model: typeof GatewayProviderModelTable.$inferSelect | null
}
export type LoadGatewayAccess = (scope: GatewayAccessScope, consistency?: "primary") => Promise<GatewayAccessRow[]>
export type GatewayAccessProvider = Pick<typeof GatewayProviderTable.$inferSelect, "id" | "provider_id" | "name"> & { litellmKeySource: string | null }
export type GatewayMemberAccessRow = GatewayAccessRow & { provider: GatewayAccessProvider; problem?: GatewayUsableModel["problem"] }
export type LoadMemberGatewayAccess = (scope: GatewayContext) => Promise<GatewayMemberAccessRow[]>
type AccessDb = Pick<typeof import("./db.js").db, "select">

export async function loadGatewayAccess(scope: GatewayAccessScope, executor: AccessDb): Promise<GatewayAccessRow[]> {
  return enabledAccess(scope.organizationId, await gatewayAccessQuery(scope, executor))
}

export async function loadMemberGatewayAccess(scope: GatewayContext, executor: AccessDb): Promise<GatewayMemberAccessRow[]> {
  return enabledAccess(scope.organizationId, await gatewayAccessQuery({ ...scope, gatewayProviderId: undefined }, executor))
}

async function enabledAccess(organizationId: string, rows: GatewayMemberAccessRow[]) {
  const visible = await withoutDisabledSignIn(organizationId, rows)
  if (!visible.some((row) => row.group.profile != null)) return visible
  const enabled = await modelProfilesEnabled(organizationId).catch(() => false)
  return visible.filter(({ group, model, provider }) => {
    if (group.profile == null) return true
    if (!enabled || !model) return false
    const profile = gatewayModelProfileSchema.safeParse(group.profile)
    return profile.success && profile.data.model === model.model_id && !gatewayModelProfileError(provider.provider_id, profile.data, model.model_config)
  })
}

export async function withoutDisabledSignIn<T extends { provider: GatewayAccessProvider }>(organizationId: string, rows: T[], enabled = ssoModelSignInEnabled): Promise<T[]> {
  if (!rows.some((row) => row.provider.litellmKeySource === "oidc")) return rows
  if (await enabled(organizationId)) return rows
  const kept = rows.filter((row) => row.provider.litellmKeySource !== "oidc")
  gatewayLog.info("gateway_sso_sign_in_rows_hidden", { organization_id: organizationId, hidden: rows.length - kept.length, reason: "feature_disabled" })
  return kept
}

export const loadMemberGatewayAccessFromDb: LoadMemberGatewayAccess = async (scope) => {
  const rows = await loadMemberGatewayAccess(scope, (await import("./db.js")).db)
  return withCredentialHealth(scope, rows).catch(() => rows)
}

function callerKeyActive(scope: GatewayContext) {
  if (scope.keySource === "api_key") {
    const keys = GatewayApiKeyTable
    return sql`exists (select 1 from ${keys} where ${keys.id} = ${scope.gatewayKeyId}
      and ${keys.org_membership_id} = ${MemberTable.id} and ${keys.organization_id} = ${MemberTable.organizationId}
      and ${keys.status} = 'active' and ${keys.revoked_at} is null
      and (${keys.expires_at} is null or ${keys.expires_at} > current_timestamp(3)))`
  }
  const keys = GatewayKeyTable
  return sql`exists (select 1 from ${keys} where ${keys.id} = ${scope.gatewayKeyId}
    and ${keys.org_membership_id} = ${MemberTable.id} and ${keys.organization_id} = ${MemberTable.organizationId}
    and ${keys.status} = 'active' and ${keys.revoked_at} is null)`
}

function gatewayAccessQuery(scope: GatewayContext & { gatewayProviderId: GatewayAccessScope["gatewayProviderId"] | undefined }, executor: AccessDb) {
  const grants = GatewayProviderAccessTable
  const groups = GatewayModelGroupTable
  const sets = GatewayCredentialSetTable
  const models = GatewayProviderModelTable
  const links = GatewayModelGroupModelTable
  const provider = {
    id: GatewayProviderTable.id, provider_id: GatewayProviderTable.provider_id, name: GatewayProviderTable.name,
    litellmKeySource: sql`json_unquote(json_extract(${GatewayProviderTable.settings}, '$.litellm.keySource'))`
      .mapWith((value: unknown) => typeof value === "string" ? value : null),
  }
  return executor.select({ grant: grants, group: groups, credentialSet: sets, model: models, provider })
    .from(MemberTable)
    .innerJoin(GatewayProviderTable, eq(GatewayProviderTable.organization_id, MemberTable.organizationId))
    .innerJoin(grants, eq(grants.gateway_provider_id, GatewayProviderTable.id))
    .innerJoin(groups, and(eq(groups.id, grants.model_group_id), eq(groups.gateway_provider_id, GatewayProviderTable.id)))
    .innerJoin(sets, and(eq(sets.id, grants.credential_set_id), eq(sets.gateway_provider_id, GatewayProviderTable.id)))
    .leftJoin(links, eq(links.model_group_id, groups.id))
    .leftJoin(models, and(eq(models.id, links.gateway_provider_model_id), eq(models.gateway_provider_id, GatewayProviderTable.id),
      sql`(JSON_LENGTH(${GatewayProviderTable.model_ids}) = 0 OR JSON_CONTAINS(${GatewayProviderTable.model_ids}, JSON_QUOTE(${models.model_id})))`))
    .where(and(
      eq(MemberTable.id, scope.orgMembershipId), eq(MemberTable.organizationId, scope.organizationId), isNull(MemberTable.removedAt), isNotNull(MemberTable.userId),
      callerKeyActive(scope),
      scope.gatewayProviderId === undefined ? undefined : eq(GatewayProviderTable.id, scope.gatewayProviderId),
      eq(GatewayProviderTable.status, "active"), eq(groups.status, "active"), eq(sets.status, "active"),
      or(
        and(eq(grants.org_membership_id, MemberTable.id), isNull(grants.team_id), eq(grants.audience_key, sql`concat('member:', ${MemberTable.id})`)),
        and(isNull(grants.org_membership_id), isNull(grants.team_id), eq(grants.audience_key, "organization")),
        and(isNull(grants.org_membership_id), eq(grants.audience_key, sql`concat('team:', ${grants.team_id})`),
          sql`exists (select 1 from ${TeamMemberTable} inner join ${TeamTable} on ${TeamTable.id} = ${TeamMemberTable.teamId}
            where ${TeamMemberTable.orgMembershipId} = ${MemberTable.id} and ${TeamTable.id} = ${grants.team_id}
            and ${TeamTable.organizationId} = ${MemberTable.organizationId})`),
      ),
    ))
}

export const loadGatewayAccessFromDb: LoadGatewayAccess = async (scope, consistency) => {
  const { db } = await import("./db.js")
  return loadGatewayAccess(scope, consistency === "primary" ? db.$primary : db)
}

export type GatewayGrantSelection = {
  row: GatewayAccessRow
  requestedModel: string | null
  upstreamModel: string | null
}
export type GatewaySelectionResult =
  | { kind: "selected"; selection: GatewayGrantSelection }
  | { kind: "denied"; code: "invalid_gateway_selection" | "model_access_denied" | "provider_access_denied" }
  | { kind: "conflict"; conflict: GatewaySelectionConflict }

export function sameGatewaySelection(expected: GatewayGrantSelection, current: GatewayGrantSelection) {
  const a = expected.row
  const b = current.row
  return a.grant.id === b.grant.id && a.grant.audience_key === b.grant.audience_key
    && a.group.id === b.group.id && a.credentialSet.id === b.credentialSet.id
    && isDeepStrictEqual(a.group.profile, b.group.profile)
    && expected.upstreamModel === current.upstreamModel
    && (expected.requestedModel === null || a.model?.id === b.model?.id)
    && a.credentialSet.credential_mode === b.credentialSet.credential_mode
    && a.credentialSet.oauth_client_id === b.credentialSet.oauth_client_id
    && a.credentialSet.oauth_client_secret === b.credentialSet.oauth_client_secret
    && (a.credentialSet.oauth_tenant_id ?? null) === (b.credentialSet.oauth_tenant_id ?? null)
    && JSON.stringify(a.credentialSet.aws_sso ?? null) === JSON.stringify(b.credentialSet.aws_sso ?? null)
    && a.credentialSet.updated_at.getTime() === b.credentialSet.updated_at.getTime()
}

export function selectGatewayGrant(rows: GatewayAccessRow[], requestedModel: string | null, accessGrantId: string | null): GatewaySelectionResult {
  const alias = parseGatewayModelAlias(requestedModel)
  if ((requestedModel?.startsWith("gwm_") && !alias) || (accessGrantId !== null && !isDenTypeId("inferenceProviderAccess", accessGrantId))) {
    return { kind: "denied", code: "invalid_gateway_selection" }
  }
  const candidates = rows.filter((row) => (!accessGrantId || row.grant.id === accessGrantId)
    && (alias ? row.group.id === alias.modelGroupId && row.credentialSet.id === alias.credentialSetId && row.model?.id === alias.gatewayProviderModelId
      : row.group.profile == null && (requestedModel === null || row.model?.model_id === requestedModel)))
  if (!candidates.length) return { kind: "denied", code: requestedModel === null ? "provider_access_denied" : "model_access_denied" }
  const priority = (row: GatewayAccessRow) => row.grant.org_membership_id !== null ? 3 : row.grant.team_id !== null ? 2 : 1
  const highest = candidates.reduce((highest, row) => Math.max(highest, priority(row)), 0)
  const winners = requestedModel === null && accessGrantId === null ? candidates : candidates.filter((row) => priority(row) === highest)
  winners.sort((a, b) => a.grant.id < b.grant.id ? -1 : a.grant.id > b.grant.id ? 1 : 0)
  if (new Set(winners.map((row) => row.credentialSet.id)).size > 1) {
    return { kind: "conflict", conflict: {
      error: "gateway_selection_required",
      message: "Select a model group and credential set, or supply an authorized x-openwork-gateway-grant-id.",
      selections: [...new Map(winners.map((row) => [row.grant.id, {
        modelGroupId: row.group.id, modelGroupName: row.group.name, credentialSetId: row.credentialSet.id,
        credentialSetName: row.credentialSet.name, accessGrantId: row.grant.id,
      }])).values()],
    } }
  }
  const row = winners.find((row) => priority(row) === highest)
  if (!row) return { kind: "denied", code: "provider_access_denied" }
  return { kind: "selected", selection: { row, requestedModel, upstreamModel: requestedModel === null ? null : row.model?.model_id ?? null } }
}

export function accessibleGatewayModels(rows: GatewayAccessRow[], providerId?: string) {
  const models = new Map<string, GatewayUsableModel & { object: "model"; created: number; owned_by: string }>()
  for (const row of rows) {
    if (!row.model) continue
    const id = createGatewayModelAlias({ modelGroupId: row.group.id, credentialSetId: row.credentialSet.id, gatewayProviderModelId: row.model.id })
    const name = row.group.profile ? row.group.name : `${row.model.name} (${row.group.name} / ${row.credentialSet.name})`
    const { openworkPersistent: _untrusted, ...config } = providerId && isTrueFoundryProviderId(providerId)
      ? publicTrueFoundryModelConfig(row.model.model_config) : gatewayModelProfileConfig(row.model.model_config, row.group.profile)
    models.set(id, { id, object: "model", created: 0, owned_by: row.model.gateway_provider_id,
      name, upstreamModelId: row.model.model_id, ...(row.group.profile ? { modelProfile: true } : {}),
      config: { ...config, id, name },
      modelGroupId: row.group.id, modelGroupName: row.group.name, credentialSetId: row.credentialSet.id, credentialSetName: row.credentialSet.name })
  }
  return [...models.values()].sort((a, b) => a.id.localeCompare(b.id))
}

export type GatewayListedModel = {
  id: string
  object: "model"
  created: number
  owned_by: string
  name: string
  openwork: {
    provider_id: string
    provider_name: string
    upstream_model_id: string
    model_profile?: true
    smart_router?: true
  }
}

export function listGatewayModels(rows: GatewayMemberAccessRow[], smartRouters: readonly { id: string; routerName: string }[] = []): { object: "list"; data: GatewayListedModel[] } {
  const models = new Map<string, GatewayListedModel>()
  for (const row of rows) {
    if (!row.model || row.model.gateway_provider_id !== row.provider.id) continue
    const id = createGatewayModelAlias({ modelGroupId: row.group.id, credentialSetId: row.credentialSet.id, gatewayProviderModelId: row.model.id })
    models.set(id, {
      id,
      object: "model",
      created: Math.floor(row.model.created_at.getTime() / 1000),
      owned_by: row.provider.provider_id,
      name: row.group.profile ? row.group.name : `${row.model.name} (${row.group.name} / ${row.credentialSet.name})`,
      openwork: { provider_id: row.provider.id, provider_name: row.provider.name, upstream_model_id: row.model.model_id, ...(row.group.profile ? { model_profile: true } : {}) },
    })
  }
  const data = [...models.values()].sort((a, b) =>
    a.openwork.provider_name.localeCompare(b.openwork.provider_name) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
  for (const router of smartRouters) {
    const id = autoRouterModelId(router.id)
    data.push({
      id,
      object: "model",
      created: 0,
      owned_by: "openwork",
      name: autoRouterModelName(router.routerName),
      openwork: { provider_id: AUTO_ROUTER_PROVIDER_ID, provider_name: "OpenWork", upstream_model_id: id, smart_router: true },
    })
  }
  return { object: "list", data }
}
