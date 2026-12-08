import { isDeepStrictEqual } from "node:util"
import { randomUUID } from "node:crypto"
import { and, asc, eq, inArray, isNull, or } from "@openwork-ee/den-db/drizzle"
import {
  SlackAssistantInstallationTable,
  SlackAssistantIdentityTable,
  SlackAssistantThreadTable,
  SlackAssistantEventTable,
  SlackAssistantOAuthStateTable,
  SlackAssistantRunTokenTable,
  SlackAssistantDesktopHandoffTable,
  ConnectedAccountTable,
  ConfigObjectAccessGrantTable,
  ConfigObjectTable,
  ConfigObjectVersionTable,
  ExternalMcpConnectionAccessGrantTable,
  ExternalMcpConnectionTable,
  type ExternalMcpOAuthConfiguration,
  type ExternalMcpToolPolicy,
  type ExternalMcpReadinessCheck,
  MarketplaceAccessGrantTable,
  MarketplacePluginTable,
  MarketplaceTable,
  MemberTable,
  OrgOAuthClientTable,
  OrganizationTable,
  PluginAccessGrantTable,
  PluginConfigObjectTable,
  PluginMcpRequirementBindingTable,
  PluginTable,
  TeamMemberTable,
  TeamTable,
} from "@openwork-ee/den-db/schema"
import { createDenTypeId, normalizeDenTypeId, type DenTypeId } from "@openwork-ee/utils/typeid"
import { latestConfigObjectVersions } from "../config-object-versions.js"
import { db } from "../db.js"
import { requestRead } from "../request-reads.js"
import { env } from "../env.js"
import { memberApiKeyUsable, usesMemberApiKey, validMemberApiKey } from "./member-api-key.js"
import { declaredPluginMcpAuthType, existingPluginMcpAuthTypeCompatible, requiredPluginMcpAuthType } from "./external-mcp-auth-policy.js"
import { isExternalMcpSharedCallbackRedirectUri } from "./external-mcp-oauth-contract.js"
import {
  createExternalMcpIdentityBinding,
  normalizeExternalMcpIdentityUrl,
  type ExternalMcpOAuthStateIdentitySource,
} from "./external-mcp-oauth-state-identity.js"
import { normalizeConnectedAccountScopes, normalizeOAuthClientExtra } from "./oauth-credentials.js"
import { fingerprintOrganizationReadinessIdentity, fingerprintReadinessIdentity } from "./external-mcp-readiness-identity.js"
import { withExternalMcpCreationRetry } from "./external-mcp-creation-retry.js"
import {
  parseStoredExternalMcpRequestHeaders,
  sameExternalMcpRequestHeaders,
  serializeExternalMcpRequestHeaders,
  type ExternalMcpRequestHeader,
} from "./external-mcp-request-headers.js"

export { normalizeExternalMcpIdentityUrl } from "./external-mcp-oauth-state-identity.js"

export function externalMcpIdentityBinding(source: ExternalMcpOAuthStateIdentitySource): string {
  return createExternalMcpIdentityBinding(source, env.betterAuthSecret)
}

export type ExternalMcpConnectionRow = typeof ExternalMcpConnectionTable.$inferSelect
export type ExternalMcpConnectionAccessGrantRow = typeof ExternalMcpConnectionAccessGrantTable.$inferSelect
export type ActiveExternalMcpConnectionBinding = {
  connectionId: DenTypeId<"externalMcpConnection">
  requiredAuthType: "apikey" | "none" | "oauth" | null
  connectionOwnedByPlugin: boolean
  pluginId: DenTypeId<"plugin">
  pluginName: string
}

type OrganizationId = DenTypeId<"organization">
type OrgMembershipId = DenTypeId<"member">
type TeamId = DenTypeId<"team">
type ExternalMcpConnectionId = DenTypeId<"externalMcpConnection">
type PluginMcpRequirementBindingId = DenTypeId<"pluginMcpRequirementBinding">
type PluginId = DenTypeId<"plugin">
type ConfigObjectId = DenTypeId<"configObject">
type ExternalMcpOAuthConfigurationInput = Omit<ExternalMcpOAuthConfiguration, "callbackMode"> & {
  callbackMode?: ExternalMcpOAuthConfiguration["callbackMode"]
}

function unique<TValue extends string>(values: TValue[]): TValue[] {
  return [...new Set(values)]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function isSdkRegisteredOAuthClient(extra: Record<string, unknown> | null): boolean {
  const source = extra?.enterpriseMcpRegistrationSource
  return source === "dynamic"
    || source === "client-metadata"
    || (source === undefined && isRecord(extra?.clientInformation))
}

function readString(value: unknown) {
  return typeof value === "string" ? value.trim() : ""
}

function parseJsonRecord(value: string | null): Record<string, unknown> | null {
  if (!value) return null
  try {
    const parsed: unknown = JSON.parse(value)
    return isRecord(parsed) ? parsed : null
  } catch {
    return null
  }
}

function versionServerSpec(version: typeof ConfigObjectVersionTable.$inferSelect): Record<string, unknown> {
  return version.normalizedPayloadJson ?? parseJsonRecord(version.rawSourceText) ?? {}
}

function marketplaceMcpServerEntries(spec: Record<string, unknown>, fallbackName: string): { config: Record<string, unknown>; name: string }[] {
  const entries: { config: Record<string, unknown>; name: string }[] = []
  for (const key of ["mcp", "mcpServers"]) {
    const container = spec[key]
    if (!isRecord(container)) continue
    for (const [name, config] of Object.entries(container)) {
      if (isRecord(config)) entries.push({ name, config })
    }
  }
  if (entries.length === 0 && (readString(spec.url) || readString(spec.command))) {
    entries.push({ name: fallbackName, config: spec })
  }
  return entries
}

function grantFilter(input: { orgMembershipId: OrgMembershipId; teamIds: TeamId[]; includeOrgWide?: boolean }) {
  const includeOrgWide = input.includeOrgWide !== false
  if (!includeOrgWide) {
    return input.teamIds.length > 0
      ? or(
          eq(ExternalMcpConnectionAccessGrantTable.orgMembershipId, input.orgMembershipId),
          inArray(ExternalMcpConnectionAccessGrantTable.teamId, input.teamIds),
        )
      : eq(ExternalMcpConnectionAccessGrantTable.orgMembershipId, input.orgMembershipId)
  }
  return input.teamIds.length > 0
    ? or(
        eq(ExternalMcpConnectionAccessGrantTable.orgWide, true),
        eq(ExternalMcpConnectionAccessGrantTable.orgMembershipId, input.orgMembershipId),
        inArray(ExternalMcpConnectionAccessGrantTable.teamId, input.teamIds),
      )
    : or(
        eq(ExternalMcpConnectionAccessGrantTable.orgWide, true),
        eq(ExternalMcpConnectionAccessGrantTable.orgMembershipId, input.orgMembershipId),
      )
}

async function directlyUsableExternalMcpConnections(input: {
  organizationId: OrganizationId
  orgMembershipId: OrgMembershipId
  teamIds: TeamId[]
  connectionIds?: ExternalMcpConnectionId[]
  includeOrgWide?: boolean
}) {
  const key = `usable-external-mcp-connections:${input.organizationId}:${input.orgMembershipId}:${input.includeOrgWide === false ? "explicit" : "all"}:${[...input.teamIds].sort().join(",")}:${input.connectionIds ? [...input.connectionIds].sort().join(",") : "*"}`
  return requestRead(key, async () => {
    const rows = await db
      .selectDistinct({ connection: ExternalMcpConnectionTable })
      .from(ExternalMcpConnectionTable)
      .innerJoin(
        ExternalMcpConnectionAccessGrantTable,
        eq(ExternalMcpConnectionAccessGrantTable.externalMcpConnectionId, ExternalMcpConnectionTable.id),
      )
      .where(and(
        eq(ExternalMcpConnectionTable.organizationId, input.organizationId),
        input.connectionIds && inArray(ExternalMcpConnectionTable.id, input.connectionIds),
        isNull(ExternalMcpConnectionAccessGrantTable.pluginMcpRequirementBindingId),
        grantFilter(input),
      ))
    return rows.map((row) => row.connection)
  })
}

function resourceGrantFilters(input: { orgMembershipId: OrgMembershipId; teamIds: TeamId[]; includeOrgWide?: boolean }) {
  const includeOrgWide = input.includeOrgWide !== false
  const configObjectAccess = input.teamIds.length > 0
    ? or(
        ...(includeOrgWide ? [eq(ConfigObjectAccessGrantTable.orgWide, true)] : []),
        eq(ConfigObjectAccessGrantTable.orgMembershipId, input.orgMembershipId),
        inArray(ConfigObjectAccessGrantTable.teamId, input.teamIds),
      )
    : includeOrgWide
      ? or(
          eq(ConfigObjectAccessGrantTable.orgWide, true),
          eq(ConfigObjectAccessGrantTable.orgMembershipId, input.orgMembershipId),
        )
      : eq(ConfigObjectAccessGrantTable.orgMembershipId, input.orgMembershipId)
  const pluginAccess = input.teamIds.length > 0
    ? or(
        ...(includeOrgWide ? [eq(PluginAccessGrantTable.orgWide, true)] : []),
        eq(PluginAccessGrantTable.orgMembershipId, input.orgMembershipId),
        inArray(PluginAccessGrantTable.teamId, input.teamIds),
      )
    : includeOrgWide
      ? or(
          eq(PluginAccessGrantTable.orgWide, true),
          eq(PluginAccessGrantTable.orgMembershipId, input.orgMembershipId),
        )
      : eq(PluginAccessGrantTable.orgMembershipId, input.orgMembershipId)
  const marketplaceAccess = input.teamIds.length > 0
    ? or(
        ...(includeOrgWide ? [eq(MarketplaceAccessGrantTable.orgWide, true)] : []),
        eq(MarketplaceAccessGrantTable.orgMembershipId, input.orgMembershipId),
        inArray(MarketplaceAccessGrantTable.teamId, input.teamIds),
      )
    : includeOrgWide
      ? or(
          eq(MarketplaceAccessGrantTable.orgWide, true),
          eq(MarketplaceAccessGrantTable.orgMembershipId, input.orgMembershipId),
        )
      : eq(MarketplaceAccessGrantTable.orgMembershipId, input.orgMembershipId)
  return { configObjectAccess, pluginAccess, marketplaceAccess }
}

async function accessiblePluginMcpBindingKeys(input: {
  bindings: Array<{ configObjectId: ConfigObjectId; id: PluginMcpRequirementBindingId; pluginId: PluginId }>
  organizationId: OrganizationId
  orgMembershipId: OrgMembershipId
  teamIds: TeamId[]
  includeOrgWide?: boolean
}) {
  const configObjectIds = unique(input.bindings.map((binding) => binding.configObjectId))
  const pluginIds = unique(input.bindings.map((binding) => binding.pluginId))
  const filters = resourceGrantFilters(input)
  const configObjectGrantRows = configObjectIds.length === 0
    ? []
    : await db
      .select({ configObjectId: ConfigObjectAccessGrantTable.configObjectId })
      .from(ConfigObjectAccessGrantTable)
      .where(and(
        eq(ConfigObjectAccessGrantTable.organizationId, input.organizationId),
        inArray(ConfigObjectAccessGrantTable.configObjectId, configObjectIds),
        isNull(ConfigObjectAccessGrantTable.removedAt),
        filters.configObjectAccess,
      ))
  const pluginGrantRows = pluginIds.length === 0
    ? []
    : await db
      .select({ pluginId: PluginAccessGrantTable.pluginId })
      .from(PluginAccessGrantTable)
      .where(and(
        eq(PluginAccessGrantTable.organizationId, input.organizationId),
        inArray(PluginAccessGrantTable.pluginId, pluginIds),
        isNull(PluginAccessGrantTable.removedAt),
        filters.pluginAccess,
      ))
  const marketplaceMembershipRows = pluginIds.length === 0
    ? []
    : await db
      .select({ marketplaceId: MarketplacePluginTable.marketplaceId, pluginId: MarketplacePluginTable.pluginId })
      .from(MarketplacePluginTable)
      .innerJoin(MarketplaceTable, eq(MarketplacePluginTable.marketplaceId, MarketplaceTable.id))
      .where(and(
        eq(MarketplacePluginTable.organizationId, input.organizationId),
        inArray(MarketplacePluginTable.pluginId, pluginIds),
        isNull(MarketplacePluginTable.removedAt),
        eq(MarketplaceTable.organizationId, input.organizationId),
        eq(MarketplaceTable.status, "active"),
        isNull(MarketplaceTable.deletedAt),
      ))
  const marketplaceIds = unique(marketplaceMembershipRows.map((row) => row.marketplaceId))
  const marketplaceGrantRows = marketplaceIds.length === 0
    ? []
    : await db
      .select({ marketplaceId: MarketplaceAccessGrantTable.marketplaceId })
      .from(MarketplaceAccessGrantTable)
      .where(and(
        eq(MarketplaceAccessGrantTable.organizationId, input.organizationId),
        inArray(MarketplaceAccessGrantTable.marketplaceId, marketplaceIds),
        isNull(MarketplaceAccessGrantTable.removedAt),
        filters.marketplaceAccess,
      ))
  const accessibleConfigObjectIds = new Set(configObjectGrantRows.map((row) => row.configObjectId))
  const accessiblePluginIds = new Set(pluginGrantRows.map((row) => row.pluginId))
  const accessibleMarketplaceIds = new Set(marketplaceGrantRows.map((row) => row.marketplaceId))
  const marketplaceAccessiblePluginIds = new Set(
    marketplaceMembershipRows.flatMap((row) => accessibleMarketplaceIds.has(row.marketplaceId) ? [row.pluginId] : []),
  )

  const bindingIds = new Set<PluginMcpRequirementBindingId>()
  for (const binding of input.bindings) {
    if (
      accessibleConfigObjectIds.has(binding.configObjectId)
      || accessiblePluginIds.has(binding.pluginId)
      || marketplaceAccessiblePluginIds.has(binding.pluginId)
    ) {
      bindingIds.add(binding.id)
    }
  }
  return bindingIds
}

async function sourcedUsableExternalMcpConnections(input: {
  organizationId: OrganizationId
  orgMembershipId: OrgMembershipId
  teamIds: TeamId[]
  connectionIds?: ExternalMcpConnectionId[]
  includeAuthMismatches?: boolean
  includeOrgWide?: boolean
}) {
  const rows = await db
    .selectDistinct({
      binding: PluginMcpRequirementBindingTable,
      configObjectTitle: ConfigObjectTable.title,
      connection: ExternalMcpConnectionTable,
    })
    .from(ExternalMcpConnectionTable)
    .innerJoin(
      ExternalMcpConnectionAccessGrantTable,
      eq(ExternalMcpConnectionAccessGrantTable.externalMcpConnectionId, ExternalMcpConnectionTable.id),
    )
    .innerJoin(
      PluginMcpRequirementBindingTable,
      and(
        eq(PluginMcpRequirementBindingTable.id, ExternalMcpConnectionAccessGrantTable.pluginMcpRequirementBindingId),
        eq(PluginMcpRequirementBindingTable.externalMcpConnectionId, ExternalMcpConnectionAccessGrantTable.externalMcpConnectionId),
      ),
    )
    .innerJoin(PluginTable, eq(PluginTable.id, PluginMcpRequirementBindingTable.pluginId))
    .innerJoin(ConfigObjectTable, eq(ConfigObjectTable.id, PluginMcpRequirementBindingTable.configObjectId))
    .innerJoin(PluginConfigObjectTable, and(
      eq(PluginConfigObjectTable.pluginId, PluginMcpRequirementBindingTable.pluginId),
      eq(PluginConfigObjectTable.configObjectId, PluginMcpRequirementBindingTable.configObjectId),
    ))
    .where(and(
      eq(ExternalMcpConnectionTable.organizationId, input.organizationId),
      input.connectionIds && inArray(ExternalMcpConnectionTable.id, input.connectionIds),
      grantFilter(input),
      eq(PluginMcpRequirementBindingTable.organizationId, input.organizationId),
      eq(PluginTable.organizationId, input.organizationId),
      eq(PluginTable.status, "active"),
      isNull(PluginTable.deletedAt),
      eq(ConfigObjectTable.organizationId, input.organizationId),
      eq(ConfigObjectTable.objectType, "mcp"),
      eq(ConfigObjectTable.status, "active"),
      isNull(ConfigObjectTable.deletedAt),
      eq(PluginConfigObjectTable.organizationId, input.organizationId),
      isNull(PluginConfigObjectTable.removedAt),
    ))
  if (rows.length === 0) return []

  const versions = await latestConfigObjectVersions(unique(rows.map((row) => row.binding.configObjectId)), input.organizationId)
  const accessibleBindingIds = await accessiblePluginMcpBindingKeys({
    bindings: rows.map((row) => ({
      configObjectId: row.binding.configObjectId,
      id: row.binding.id,
      pluginId: row.binding.pluginId,
    })),
    organizationId: input.organizationId,
    orgMembershipId: input.orgMembershipId,
    teamIds: input.teamIds,
    includeOrgWide: input.includeOrgWide,
  })

  return rows.flatMap((row) => {
    if (!accessibleBindingIds.has(row.binding.id)) return []
    const version = versions.get(row.binding.configObjectId)
    if (!version) return []
    const entry = marketplaceMcpServerEntries(versionServerSpec(version), row.configObjectTitle)
      .find((candidate) => candidate.name === row.binding.serverName)
    const declaredUrl = readString(entry?.config.url)
    if (!declaredUrl) return []
    const requiredAuthType = entry
      ? requiredPluginMcpAuthType({ declaredAuthType: declaredPluginMcpAuthType(entry.config), url: declaredUrl })
      : null
    if (!input.includeAuthMismatches && !existingPluginMcpAuthTypeCompatible({
      authType: row.connection.authType,
      requiredAuthType,
    })) return []
    return normalizeExternalMcpIdentityUrl(row.connection.url) === normalizeExternalMcpIdentityUrl(declaredUrl)
      ? [row.connection]
      : []
  })
}

export async function listExternalMcpConnections(organizationId: OrganizationId): Promise<ExternalMcpConnectionRow[]> {
  return db
    .select()
    .from(ExternalMcpConnectionTable)
    .where(eq(ExternalMcpConnectionTable.organizationId, organizationId))
    .orderBy(asc(ExternalMcpConnectionTable.createdAt), asc(ExternalMcpConnectionTable.id))
}

export async function getExternalMcpConnection(input: {
  organizationId: OrganizationId
  connectionId: ExternalMcpConnectionId
}, database: typeof db.$primary = db): Promise<ExternalMcpConnectionRow | null> {
  const rows = await database
    .select()
    .from(ExternalMcpConnectionTable)
    .where(and(
      eq(ExternalMcpConnectionTable.organizationId, input.organizationId),
      eq(ExternalMcpConnectionTable.id, input.connectionId),
    ))
    .limit(1)
  return rows[0] ?? null
}

export async function getExternalMcpConnectionByExternalKey(input: {
  organizationId: OrganizationId
  externalKey: string
}): Promise<ExternalMcpConnectionRow | null> {
  const rows = await db
    .select()
    .from(ExternalMcpConnectionTable)
    .where(and(
      eq(ExternalMcpConnectionTable.organizationId, input.organizationId),
      eq(ExternalMcpConnectionTable.externalKey, input.externalKey),
    ))
    .limit(1)
  return rows[0] ?? null
}

export async function setExternalMcpConnectionToolPolicy(
  connectionId: ExternalMcpConnectionId,
  organizationId: OrganizationId,
  policy: ExternalMcpToolPolicy,
): Promise<void> {
  await db
    .update(ExternalMcpConnectionTable)
    .set({ toolPolicy: policy })
    .where(and(
      eq(ExternalMcpConnectionTable.organizationId, organizationId),
      eq(ExternalMcpConnectionTable.id, connectionId),
    ))
}

export async function listActiveExternalMcpConnectionBindings(input: {
  organizationId: OrganizationId
  connectionIds: ExternalMcpConnectionId[]
}): Promise<ActiveExternalMcpConnectionBinding[]> {
  if (input.connectionIds.length === 0) return []
  return db
    .select({
      connectionId: PluginMcpRequirementBindingTable.externalMcpConnectionId,
      requiredAuthType: PluginMcpRequirementBindingTable.requiredAuthType,
      connectionOwnedByPlugin: PluginMcpRequirementBindingTable.connectionOwnedByPlugin,
      pluginId: PluginTable.id,
      pluginName: PluginTable.name,
    })
    .from(PluginMcpRequirementBindingTable)
    .innerJoin(PluginTable, eq(PluginMcpRequirementBindingTable.pluginId, PluginTable.id))
    .where(and(
      eq(PluginMcpRequirementBindingTable.organizationId, input.organizationId),
      inArray(PluginMcpRequirementBindingTable.externalMcpConnectionId, input.connectionIds),
      eq(PluginTable.organizationId, input.organizationId),
      eq(PluginTable.status, "active"),
      isNull(PluginTable.deletedAt),
    ))
}

export async function listRetiredPluginOwnedExternalMcpConnectionIds(input: {
  organizationId: OrganizationId
  connectionIds: ExternalMcpConnectionId[]
}): Promise<Set<ExternalMcpConnectionId>> {
  if (input.connectionIds.length === 0) return new Set()
  const rows = await db
    .select({
      connectionId: PluginMcpRequirementBindingTable.externalMcpConnectionId,
      connectionOwnedByPlugin: PluginMcpRequirementBindingTable.connectionOwnedByPlugin,
      pluginDeletedAt: PluginTable.deletedAt,
      pluginStatus: PluginTable.status,
    })
    .from(PluginMcpRequirementBindingTable)
    .innerJoin(PluginTable, eq(PluginMcpRequirementBindingTable.pluginId, PluginTable.id))
    .where(and(
      eq(PluginMcpRequirementBindingTable.organizationId, input.organizationId),
      inArray(PluginMcpRequirementBindingTable.externalMcpConnectionId, input.connectionIds),
      eq(PluginTable.organizationId, input.organizationId),
    ))
  const ownedByPlugin = new Set<ExternalMcpConnectionId>()
  const requiredByActivePlugin = new Set<ExternalMcpConnectionId>()
  for (const row of rows) {
    if (row.connectionOwnedByPlugin) ownedByPlugin.add(row.connectionId)
    if (row.pluginStatus === "active" && row.pluginDeletedAt === null) requiredByActivePlugin.add(row.connectionId)
  }
  return new Set([...ownedByPlugin].filter((connectionId) => !requiredByActivePlugin.has(connectionId)))
}

export type ExternalMcpAccessInput = {
  orgWide: boolean
  memberIds: OrgMembershipId[]
  teamIds: TeamId[]
}

export async function createExternalMcpConnection(input: {
  organizationId: OrganizationId
  name: string
  externalKey?: string | null
  url: string
  authType: "oauth" | "apikey" | "none"
  kind?: "external_mcp" | "native_provider"
  nativeProviderKey?: string | null
  credentialMode: "shared" | "per_member"
  exposeDirectly?: boolean
  apiKey?: string | null
  apiKeyAuthScheme?: "bearer" | "token"
  requestHeaders?: ExternalMcpRequestHeader[]
  oauthConfiguration?: ExternalMcpOAuthConfigurationInput | null
  createdByOrgMembershipId: OrgMembershipId
  access: ExternalMcpAccessInput
  id?: ExternalMcpConnectionId
}): Promise<ExternalMcpConnectionRow> {
  const id = input.id ?? createDenTypeId("externalMcpConnection")
  const oauthConfiguration: ExternalMcpOAuthConfiguration | null = input.authType === "oauth" && input.kind !== "native_provider"
    ? {
        ...(input.oauthConfiguration ?? {
          version: 1,
          authorizationServerIssuer: null,
          requestedScopes: [],
        }),
        callbackMode: "shared-v1",
      }
    : null
  const connection = {
    id,
    organizationId: input.organizationId,
    name: input.name,
    externalKey: input.externalKey ?? null,
    url: input.url,
    authType: input.authType,
    kind: input.kind ?? "external_mcp",
    nativeProviderKey: input.nativeProviderKey ?? null,
    credentialMode: input.credentialMode,
    exposeDirectly: input.exposeDirectly ?? false,
    apiKey: input.apiKey ?? null,
    readinessCredentialBinding: input.authType === "apikey" && input.apiKey ? randomUUID() : null,
    apiKeyAuthScheme: input.apiKeyAuthScheme ?? "bearer",
    requestHeaders: serializeExternalMcpRequestHeaders(input.requestHeaders ?? []),
    oauthConfiguration,
    createdByOrgMembershipId: input.createdByOrgMembershipId,
  } satisfies typeof ExternalMcpConnectionTable.$inferInsert
  const grants = accessGrantRows({
    organizationId: input.organizationId,
    connectionId: id,
    access: input.access,
    createdByOrgMembershipId: input.createdByOrgMembershipId,
  })
  await withExternalMcpCreationRetry(() => db.transaction(async (tx) => {
    await tx.insert(ExternalMcpConnectionTable).values(connection)
    if (grants.length > 0) await tx.insert(ExternalMcpConnectionAccessGrantTable).values(grants)
  }))
  const created = await getExternalMcpConnection({ organizationId: input.organizationId, connectionId: id }, db.$primary)
  if (!created) throw new Error("Failed to create external MCP connection.")
  return created
}

export async function adoptRegisteredSharedExternalMcpOAuthCallback(input: {
  organizationId: OrganizationId
  connectionId: ExternalMcpConnectionId
}): Promise<ExternalMcpConnectionRow | null> {
  return db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(ExternalMcpConnectionTable)
      .where(and(
        eq(ExternalMcpConnectionTable.organizationId, input.organizationId),
        eq(ExternalMcpConnectionTable.id, input.connectionId),
      ))
      .limit(1)
      .for("update")
    const connection = rows[0]
    if (!connection || connection.authType !== "oauth" || !connection.oauthConfiguration) return null
    if (connection.oauthConfiguration.callbackMode === "shared-v1") return null

    const clients = await tx
      .select({ extra: OrgOAuthClientTable.extra })
      .from(OrgOAuthClientTable)
      .where(and(
        eq(OrgOAuthClientTable.organizationId, input.organizationId),
        eq(OrgOAuthClientTable.providerId, input.connectionId),
      ))
      .limit(1)
    const clientExtra = normalizeOAuthClientExtra(clients[0]?.extra)
    const registeredRedirectUri = clientExtra?.registeredRedirectUri
    if (
      clientExtra?.enterpriseMcpRegistrationSource !== "pre-registered"
      || typeof registeredRedirectUri !== "string"
      || !isExternalMcpSharedCallbackRedirectUri(registeredRedirectUri)
    ) {
      return null
    }

    const oauthConfiguration: ExternalMcpOAuthConfiguration = { ...connection.oauthConfiguration, callbackMode: "shared-v1" }
    const updatedAt = new Date(Math.max(Date.now(), connection.updatedAt.getTime() + 1))
    await tx
      .update(ExternalMcpConnectionTable)
      .set({ oauthConfiguration, updatedAt })
      .where(and(
        eq(ExternalMcpConnectionTable.organizationId, input.organizationId),
        eq(ExternalMcpConnectionTable.id, input.connectionId),
      ))
    return { ...connection, oauthConfiguration, updatedAt }
  })
}

export type RepairExternalMcpOAuthIssuerResult =
  | { status: "repaired" | "unchanged"; connection: ExternalMcpConnectionRow }
  | { status: "not_found" | "conflict" | "credentials_present" }

export async function repairExternalMcpIssuerConfiguration(input: {
  organizationId: OrganizationId
  connectionId: ExternalMcpConnectionId
  expectedIdentityBinding: string
  expectedIssuer: string
  replacementIssuer: string
  allowCredentialInvalidation: boolean
}): Promise<RepairExternalMcpOAuthIssuerResult> {
  return db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(ExternalMcpConnectionTable)
      .where(and(
        eq(ExternalMcpConnectionTable.organizationId, input.organizationId),
        eq(ExternalMcpConnectionTable.id, input.connectionId),
      ))
      .limit(1)
      .for("update")
    const connection = rows[0]
    if (!connection) return { status: "not_found" }
    if (
      connection.authType !== "oauth"
      || !connection.oauthConfiguration
      || externalMcpIdentityBinding(connection) !== input.expectedIdentityBinding
    ) return { status: "conflict" }

    const currentIssuer = connection.oauthConfiguration.authorizationServerIssuer
    if (currentIssuer === input.replacementIssuer) {
      return { status: "unchanged", connection }
    }
    if (currentIssuer !== input.expectedIssuer) return { status: "conflict" }

    const accounts = await tx
      .select({ id: ConnectedAccountTable.id })
      .from(ConnectedAccountTable)
      .where(and(
        eq(ConnectedAccountTable.organizationId, input.organizationId),
        eq(ConnectedAccountTable.providerId, input.connectionId),
      ))
      .limit(1)
      .for("update")
    const sharedCredentialPresent = Boolean(
      connection.accessToken
      || connection.refreshToken
      || connection.pendingCodeVerifier
      || connection.connectedAt,
    )
    if (!input.allowCredentialInvalidation && (sharedCredentialPresent || accounts.length > 0)) {
      if (!connection.oauthIssuerReviewRequiredAt) {
        const updatedAt = new Date(Math.max(Date.now(), connection.updatedAt.getTime() + 1))
        await tx
          .update(ExternalMcpConnectionTable)
          .set({
            oauthIssuerReviewRequiredAt: new Date(),
            updatedAt,
          })
          .where(and(
            eq(ExternalMcpConnectionTable.organizationId, input.organizationId),
            eq(ExternalMcpConnectionTable.id, input.connectionId),
          ))
      }
      return { status: "credentials_present" }
    }

    const clients = await tx
      .select()
      .from(OrgOAuthClientTable)
      .where(and(
        eq(OrgOAuthClientTable.organizationId, input.organizationId),
        eq(OrgOAuthClientTable.providerId, input.connectionId),
      ))
      .limit(1)
      .for("update")
    const client = clients[0]
    const clientExtra = normalizeOAuthClientExtra(client?.extra)
    if (client && isSdkRegisteredOAuthClient(clientExtra)) {
      await tx.delete(OrgOAuthClientTable).where(eq(OrgOAuthClientTable.id, client.id))
    } else if (client) {
      await tx
        .update(OrgOAuthClientTable)
        .set({
          extra: {
            ...(clientExtra ?? {}),
            authorizationServerIssuer: input.replacementIssuer,
          },
        })
        .where(eq(OrgOAuthClientTable.id, client.id))
    }

    await tx.delete(ConnectedAccountTable).where(and(
      eq(ConnectedAccountTable.organizationId, input.organizationId),
      eq(ConnectedAccountTable.providerId, input.connectionId),
    ))
    const { discovery: _discovery, ...configuration } = connection.oauthConfiguration
    const repairedConfiguration: ExternalMcpOAuthConfiguration = {
      ...configuration,
      authorizationServerIssuer: input.replacementIssuer,
    }
    const updatedAt = new Date(Math.max(Date.now(), connection.updatedAt.getTime() + 1))
    await tx
      .update(ExternalMcpConnectionTable)
      .set({
        oauthConfiguration: repairedConfiguration,
        accessToken: null,
        refreshToken: null,
        tokenType: null,
        scope: null,
        expiresAt: null,
        pendingCodeVerifier: null,
        connectedAt: null,
        credentialHealth: null,
        oauthIssuerReviewRequiredAt: null,
        updatedAt,
      })
      .where(and(
        eq(ExternalMcpConnectionTable.organizationId, input.organizationId),
        eq(ExternalMcpConnectionTable.id, input.connectionId),
      ))

    return {
      status: "repaired",
      connection: {
        ...connection,
        oauthConfiguration: repairedConfiguration,
        accessToken: null,
        refreshToken: null,
        tokenType: null,
        scope: null,
        expiresAt: null,
        pendingCodeVerifier: null,
        connectedAt: null,
        credentialHealth: null,
        oauthIssuerReviewRequiredAt: null,
        updatedAt,
      },
    }
  })
}

export async function markExternalMcpOAuthIssuerReviewRequired(input: {
  organizationId: OrganizationId
  connectionId: ExternalMcpConnectionId
  expectedIdentityBinding: string
  expectedIssuer: string
}): Promise<boolean> {
  return db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(ExternalMcpConnectionTable)
      .where(and(
        eq(ExternalMcpConnectionTable.organizationId, input.organizationId),
        eq(ExternalMcpConnectionTable.id, input.connectionId),
      ))
      .limit(1)
      .for("update")
    const connection = rows[0]
    if (
      !connection
      || connection.authType !== "oauth"
      || !connection.oauthConfiguration
      || externalMcpIdentityBinding(connection) !== input.expectedIdentityBinding
      || connection.oauthConfiguration.authorizationServerIssuer !== input.expectedIssuer
    ) return false
    if (connection.oauthIssuerReviewRequiredAt) return true

    await tx
      .update(ExternalMcpConnectionTable)
      .set({
        oauthIssuerReviewRequiredAt: new Date(),
        updatedAt: new Date(Math.max(Date.now(), connection.updatedAt.getTime() + 1)),
      })
      .where(and(
        eq(ExternalMcpConnectionTable.organizationId, input.organizationId),
        eq(ExternalMcpConnectionTable.id, input.connectionId),
      ))
    return true
  })
}

export async function listExternalMcpConnectionAccess(input: {
  organizationId: OrganizationId
  connectionId: ExternalMcpConnectionId
}): Promise<ExternalMcpConnectionAccessGrantRow[]> {
  return db
    .select()
    .from(ExternalMcpConnectionAccessGrantTable)
    .where(and(
      eq(ExternalMcpConnectionAccessGrantTable.organizationId, input.organizationId),
      eq(ExternalMcpConnectionAccessGrantTable.externalMcpConnectionId, input.connectionId),
    ))
}

export async function listDirectExternalMcpConnectionAccess(input: {
  organizationId: OrganizationId
  connectionId: ExternalMcpConnectionId
}, database: typeof db.$primary = db): Promise<ExternalMcpConnectionAccessGrantRow[]> {
  return database
    .select()
    .from(ExternalMcpConnectionAccessGrantTable)
    .where(and(
      eq(ExternalMcpConnectionAccessGrantTable.organizationId, input.organizationId),
      eq(ExternalMcpConnectionAccessGrantTable.externalMcpConnectionId, input.connectionId),
      isNull(ExternalMcpConnectionAccessGrantTable.pluginMcpRequirementBindingId),
      eq(ExternalMcpConnectionAccessGrantTable.sourceKey, "direct"),
    ))
}

export async function listDirectExternalMcpConnectionAccessByConnection(input: {
  organizationId: OrganizationId
  connectionIds: ExternalMcpConnectionId[]
}, database: typeof db.$primary = db): Promise<Map<ExternalMcpConnectionId, ExternalMcpConnectionAccessGrantRow[]>> {
  const grants = new Map<ExternalMcpConnectionId, ExternalMcpConnectionAccessGrantRow[]>()
  if (input.connectionIds.length === 0) return grants
  const rows = await database
    .select()
    .from(ExternalMcpConnectionAccessGrantTable)
    .where(and(
      eq(ExternalMcpConnectionAccessGrantTable.organizationId, input.organizationId),
      inArray(ExternalMcpConnectionAccessGrantTable.externalMcpConnectionId, input.connectionIds),
      isNull(ExternalMcpConnectionAccessGrantTable.pluginMcpRequirementBindingId),
      eq(ExternalMcpConnectionAccessGrantTable.sourceKey, "direct"),
    ))
    .orderBy(
      asc(ExternalMcpConnectionAccessGrantTable.externalMcpConnectionId),
      asc(ExternalMcpConnectionAccessGrantTable.orgMembershipId),
      asc(ExternalMcpConnectionAccessGrantTable.sourceKey),
      asc(ExternalMcpConnectionAccessGrantTable.id),
    )
  for (const row of rows) {
    const existing = grants.get(row.externalMcpConnectionId)
    if (existing) existing.push(row)
    else grants.set(row.externalMcpConnectionId, [row])
  }
  return grants
}

function accessGrantRows(input: {
  access: ExternalMcpAccessInput
  bindingId?: PluginMcpRequirementBindingId
  connectionId: ExternalMcpConnectionId
  createdByOrgMembershipId: OrgMembershipId
  organizationId: OrganizationId
}) {
  const rows: (typeof ExternalMcpConnectionAccessGrantTable.$inferInsert)[] = []
  const sourceKey = input.bindingId ?? "direct"
  if (input.access.orgWide) {
    rows.push({
      id: createDenTypeId("externalMcpConnectionAccessGrant"),
      organizationId: input.organizationId,
      externalMcpConnectionId: input.connectionId,
      pluginMcpRequirementBindingId: input.bindingId ?? null,
      sourceKey,
      orgWide: true,
      createdByOrgMembershipId: input.createdByOrgMembershipId,
    })
    return rows
  }

  for (const memberId of new Set(input.access.memberIds)) {
    rows.push({
      id: createDenTypeId("externalMcpConnectionAccessGrant"),
      organizationId: input.organizationId,
      externalMcpConnectionId: input.connectionId,
      pluginMcpRequirementBindingId: input.bindingId ?? null,
      sourceKey,
      orgMembershipId: memberId,
      createdByOrgMembershipId: input.createdByOrgMembershipId,
    })
  }
  for (const teamId of new Set(input.access.teamIds)) {
    rows.push({
      id: createDenTypeId("externalMcpConnectionAccessGrant"),
      organizationId: input.organizationId,
      externalMcpConnectionId: input.connectionId,
      pluginMcpRequirementBindingId: input.bindingId ?? null,
      sourceKey,
      teamId,
      createdByOrgMembershipId: input.createdByOrgMembershipId,
    })
  }
  return rows
}

export async function replaceExternalMcpConnectionAccess(input: {
  organizationId: OrganizationId
  connectionId: ExternalMcpConnectionId
  access: ExternalMcpAccessInput
  createdByOrgMembershipId: OrgMembershipId
}): Promise<void> {
  await db.transaction(async (tx) => {
    const connections = await tx.select().from(ExternalMcpConnectionTable).where(and(
      eq(ExternalMcpConnectionTable.organizationId, input.organizationId),
      eq(ExternalMcpConnectionTable.id, input.connectionId),
    )).limit(1).for("update")
    const connection = connections[0]
    if (!connection) return
    const existing = await tx.select().from(ExternalMcpConnectionAccessGrantTable).where(and(
      eq(ExternalMcpConnectionAccessGrantTable.externalMcpConnectionId, input.connectionId),
      isNull(ExternalMcpConnectionAccessGrantTable.pluginMcpRequirementBindingId),
      eq(ExternalMcpConnectionAccessGrantTable.sourceKey, "direct"),
    ))
    if (sameAccess(existing, input.access)) return
    await writeDirectAccessDiff(tx, existing, input)
    if (usesMemberApiKey(connection)) {
      await pruneUnreachableMemberApiKeys(tx, { organizationId: input.organizationId, connectionId: input.connectionId })
      await tx.update(ExternalMcpConnectionTable).set({ updatedAt: new Date(Math.max(Date.now(), connection.updatedAt.getTime() + 1)) }).where(eq(ExternalMcpConnectionTable.id, connection.id))
    }
  })
}

export async function replaceExternalMcpConnectionAccessForPluginBinding(input: {
  organizationId: OrganizationId
  connectionId: ExternalMcpConnectionId
  bindingId: PluginMcpRequirementBindingId
  access: ExternalMcpAccessInput
  createdByOrgMembershipId: OrgMembershipId
}): Promise<void> {
  await db
    .delete(ExternalMcpConnectionAccessGrantTable)
    .where(eq(ExternalMcpConnectionAccessGrantTable.pluginMcpRequirementBindingId, input.bindingId))

  const rows = accessGrantRows(input)
  if (rows.length > 0) {
    await db.insert(ExternalMcpConnectionAccessGrantTable).values(rows)
  }
}

async function writeDirectAccessDiff(tx: ExternalMcpTransaction, existing: ExternalMcpConnectionAccessGrantRow[], input: {
  organizationId: OrganizationId
  connectionId: ExternalMcpConnectionId
  access: ExternalMcpAccessInput
  createdByOrgMembershipId: OrgMembershipId
}): Promise<void> {
  const wanted = accessGrantRows(input)
  const keyOf = (row: { orgWide?: boolean | null; orgMembershipId?: string | null; teamId?: string | null }) =>
    row.orgWide ? "org" : row.orgMembershipId ? `member:${row.orgMembershipId}` : row.teamId ? `team:${row.teamId}` : "none"
  const wantedKeys = new Set(wanted.map(keyOf))
  const kept = new Set<string>()
  const removed = existing.filter((row) => {
    const key = keyOf(row)
    if (!wantedKeys.has(key) || kept.has(key)) return true
    kept.add(key)
    return false
  }).map((row) => row.id)
  if (removed.length > 0) await tx.delete(ExternalMcpConnectionAccessGrantTable).where(inArray(ExternalMcpConnectionAccessGrantTable.id, removed))
  const added = wanted.filter((row) => !kept.has(keyOf(row)))
  if (added.length > 0) await tx.insert(ExternalMcpConnectionAccessGrantTable).values(added)
}

function directAccessKeys(rows: ExternalMcpConnectionAccessGrantRow[]): Set<string> {
  return new Set(rows.flatMap((row) => {
    if (row.orgWide) return ["org"]
    if (row.orgMembershipId) return [`member:${row.orgMembershipId}`]
    if (row.teamId) return [`team:${row.teamId}`]
    return []
  }))
}

function requestedAccessKeys(access: ExternalMcpAccessInput): Set<string> {
  if (access.orgWide) return new Set(["org"])
  return new Set([
    ...access.memberIds.map((id) => `member:${id}`),
    ...access.teamIds.map((id) => `team:${id}`),
  ])
}

function sameAccess(rows: ExternalMcpConnectionAccessGrantRow[], access: ExternalMcpAccessInput): boolean {
  const current = directAccessKeys(rows)
  const requested = requestedAccessKeys(access)
  return rows.length === current.size
    && current.size === requested.size
    && [...current].every((key) => requested.has(key))
}

export type UpdateExternalMcpConnectionInput = {
  organizationId: OrganizationId
  connectionId: ExternalMcpConnectionId
  expectedUpdatedAt: Date
  name: string
  url: string
  authType: "oauth" | "apikey" | "none"
  credentialMode: "shared" | "per_member"
  exposeDirectly?: boolean
  apiKey?: string
  apiKeyAuthScheme?: "bearer" | "token"
  requestHeaders?: ExternalMcpRequestHeader[]
  oauthClient?: {
    clientId: string
    clientSecret?: string
    extra?: Record<string, unknown>
  }
  oauthConfiguration?: ExternalMcpOAuthConfiguration | null
  access: ExternalMcpAccessInput
  updatedByOrgMembershipId: OrgMembershipId
  createdByOrgMembershipId?: OrgMembershipId
  validatedAt?: Date
}

export type UpdateExternalMcpConnectionResult =
  | { status: "not_found" }
  | { status: "conflict" }
  | { status: "marketplace_managed" }
  | {
    status: "updated"
    connection: ExternalMcpConnectionRow
    identityChanged: boolean
    reconnectionRequired: boolean
  }

export type SetSharedApiKeyResult =
  | { status: "saved"; connection: ExternalMcpConnectionRow; previousApiKey: string | null }
  | { status: "not_found" | "not_shared_api_key" | "marketplace_managed" }

export async function setExternalMcpSharedApiKey(input: {
  organizationId: OrganizationId
  connectionId: ExternalMcpConnectionId
  apiKey: string | null
}): Promise<SetSharedApiKeyResult> {
  return db.transaction(async (tx) => {
    const [existing] = await tx.select().from(ExternalMcpConnectionTable)
      .where(and(eq(ExternalMcpConnectionTable.organizationId, input.organizationId), eq(ExternalMcpConnectionTable.id, input.connectionId)))
      .limit(1).for("update")
    if (!existing) return { status: "not_found" }
    if (existing.kind !== "external_mcp" || existing.authType !== "apikey" || existing.credentialMode !== "shared") return { status: "not_shared_api_key" }
    const bindings = await tx.select({ id: PluginMcpRequirementBindingTable.id })
      .from(PluginMcpRequirementBindingTable)
      .innerJoin(PluginTable, eq(PluginMcpRequirementBindingTable.pluginId, PluginTable.id))
      .where(and(
        eq(PluginMcpRequirementBindingTable.organizationId, input.organizationId),
        eq(PluginMcpRequirementBindingTable.externalMcpConnectionId, input.connectionId),
        eq(PluginTable.status, "active"),
        isNull(PluginTable.deletedAt),
      ))
      .limit(1)
    if (bindings.length > 0) return { status: "marketplace_managed" }
    const changes = {
      apiKey: input.apiKey,
      readinessCredentialBinding: input.apiKey ? randomUUID() : null,
      readinessCheck: null,
      updatedAt: new Date(Math.max(Date.now(), existing.updatedAt.getTime() + 1)),
    }
    await tx.update(ExternalMcpConnectionTable).set(changes).where(eq(ExternalMcpConnectionTable.id, existing.id))
    return { status: "saved", connection: { ...existing, ...changes }, previousApiKey: existing.apiKey }
  })
}

export async function updateExternalMcpConnection(
  input: UpdateExternalMcpConnectionInput,
): Promise<UpdateExternalMcpConnectionResult> {
  return db.transaction(async (tx) => {
    const ownershipConditions = input.createdByOrgMembershipId === undefined
      ? []
      : [eq(ExternalMcpConnectionTable.createdByOrgMembershipId, input.createdByOrgMembershipId)]
    const rows = await tx
      .select()
      .from(ExternalMcpConnectionTable)
      .where(and(
        eq(ExternalMcpConnectionTable.organizationId, input.organizationId),
        eq(ExternalMcpConnectionTable.id, input.connectionId),
        ...ownershipConditions,
      ))
      .limit(1)
      .for("update")
    const existing = rows[0]
    if (!existing) return { status: "not_found" }
    if (existing.updatedAt.getTime() !== input.expectedUpdatedAt.getTime()) {
      return { status: "conflict" }
    }
    const apiKeyAuthScheme = input.apiKeyAuthScheme ?? existing.apiKeyAuthScheme
    const apiKeyAuthSchemeChanged = existing.apiKeyAuthScheme !== apiKeyAuthScheme
    if (
      input.authType === "oauth"
      && input.oauthConfiguration?.callbackMode === "legacy-v1"
      && existing.oauthConfiguration?.callbackMode === "shared-v1"
    ) {
      return { status: "conflict" }
    }

    const activeBindings = await tx
      .select({ id: PluginMcpRequirementBindingTable.id })
      .from(PluginMcpRequirementBindingTable)
      .innerJoin(PluginTable, eq(PluginMcpRequirementBindingTable.pluginId, PluginTable.id))
      .where(and(
        eq(PluginMcpRequirementBindingTable.organizationId, input.organizationId),
        eq(PluginMcpRequirementBindingTable.externalMcpConnectionId, input.connectionId),
        eq(PluginTable.organizationId, input.organizationId),
        eq(PluginTable.status, "active"),
        isNull(PluginTable.deletedAt),
      ))
      .for("update")
    const oauthConfigurationChanged = input.oauthConfiguration !== undefined
      && !isDeepStrictEqual(existing.oauthConfiguration, input.oauthConfiguration)
    const marketplaceOwnedFieldsChanged = existing.url !== input.url
      || existing.authType !== input.authType
      || existing.credentialMode !== input.credentialMode
      || input.apiKey !== undefined
      || apiKeyAuthSchemeChanged
      || oauthConfigurationChanged
    if (activeBindings.length > 0 && marketplaceOwnedFieldsChanged) {
      return { status: "marketplace_managed" }
    }

    const identityChanged = normalizeExternalMcpIdentityUrl(existing.url) !== normalizeExternalMcpIdentityUrl(input.url)
      || (Boolean(existing.oauthConfiguration?.manualOAuthEndpoints || input.oauthConfiguration?.manualOAuthEndpoints) && new URL(existing.url).href !== new URL(input.url).href)
      || existing.authType !== input.authType
      || existing.credentialMode !== input.credentialMode
      || apiKeyAuthSchemeChanged
    const issuerChanged = input.oauthConfiguration !== undefined
      && existing.oauthConfiguration?.authorizationServerIssuer !== input.oauthConfiguration?.authorizationServerIssuer
    const callbackModeChanged = input.oauthConfiguration !== undefined
      && existing.oauthConfiguration?.callbackMode !== input.oauthConfiguration?.callbackMode
    const directGrants = await tx
      .select()
      .from(ExternalMcpConnectionAccessGrantTable)
      .where(and(
        eq(ExternalMcpConnectionAccessGrantTable.organizationId, input.organizationId),
        eq(ExternalMcpConnectionAccessGrantTable.externalMcpConnectionId, input.connectionId),
        isNull(ExternalMcpConnectionAccessGrantTable.pluginMcpRequirementBindingId),
        eq(ExternalMcpConnectionAccessGrantTable.sourceKey, "direct"),
      ))
      .for("update")
    const accessChanged = !sameAccess(directGrants, input.access)

    const clientRows = await tx
      .select()
      .from(OrgOAuthClientTable)
      .where(and(
        eq(OrgOAuthClientTable.organizationId, input.organizationId),
        eq(OrgOAuthClientTable.providerId, input.connectionId),
      ))
      .limit(1)
      .for("update")
    const existingClient = clientRows[0]
    const existingClientExtra = normalizeOAuthClientExtra(existingClient?.extra)
    const clientWasSdkRegistered = isSdkRegisteredOAuthClient(existingClientExtra)
    const manualEndpointsChanged = input.oauthConfiguration !== undefined
      && !isDeepStrictEqual(existing.oauthConfiguration?.manualOAuthEndpoints, input.oauthConfiguration?.manualOAuthEndpoints)
    const clientRegistrationInvalidated = identityChanged
      || issuerChanged
      || ((callbackModeChanged || manualEndpointsChanged) && clientWasSdkRegistered)
    const credentialsInvalidated = identityChanged || issuerChanged || callbackModeChanged || manualEndpointsChanged
    const clientIdChanged = Boolean(input.oauthClient && existingClient?.clientId !== input.oauthClient.clientId)
    const clientSecretChanged = Boolean(
      input.oauthClient?.clientSecret !== undefined
      && existingClient?.clientSecret !== input.oauthClient.clientSecret,
    )
    const clientExtraChanged = input.oauthClient?.extra !== undefined
      && !isDeepStrictEqual(existingClientExtra, normalizeOAuthClientExtra(input.oauthClient.extra))
    const oauthClientChanged = identityChanged
      ? Boolean(existingClient || input.oauthClient)
      : Boolean(input.oauthClient && (!existingClient || clientIdChanged || clientSecretChanged || clientExtraChanged))
    const apiKeyChanged = input.apiKey !== undefined && existing.apiKey !== input.apiKey
    const exposeDirectlyChanged = input.exposeDirectly !== undefined && existing.exposeDirectly !== input.exposeDirectly
    const requestHeadersChanged = input.requestHeaders !== undefined
      && !sameExternalMcpRequestHeaders(parseStoredExternalMcpRequestHeaders(existing.requestHeaders), input.requestHeaders)
    const rowFieldsChanged = existing.name !== input.name
      || existing.url !== input.url
      || existing.authType !== input.authType
      || existing.credentialMode !== input.credentialMode
      || exposeDirectlyChanged
      || requestHeadersChanged
      || apiKeyChanged
      || apiKeyAuthSchemeChanged
      || identityChanged
      || oauthConfigurationChanged
    const changed = rowFieldsChanged || accessChanged || oauthClientChanged

    if (!changed) {
      return {
        status: "updated",
        connection: existing,
        identityChanged: false,
        reconnectionRequired: false,
      }
    }

    const changedAt = new Date(Math.max(Date.now(), existing.updatedAt.getTime() + 1))
    if (credentialsInvalidated) {
      await tx.delete(ConnectedAccountTable).where(and(
        eq(ConnectedAccountTable.organizationId, input.organizationId),
        eq(ConnectedAccountTable.providerId, input.connectionId),
      ))
      if (clientRegistrationInvalidated) {
        await tx.delete(OrgOAuthClientTable).where(and(
          eq(OrgOAuthClientTable.organizationId, input.organizationId),
          eq(OrgOAuthClientTable.providerId, input.connectionId),
        ))
      }
      await tx
        .update(ExternalMcpConnectionTable)
        .set({
          name: input.name,
          url: input.url,
          authType: input.authType,
          credentialMode: input.credentialMode,
          apiKeyAuthScheme,
          ...(input.exposeDirectly !== undefined ? { exposeDirectly: input.exposeDirectly } : {}),
          oauthConfiguration: input.authType === "oauth" ? input.oauthConfiguration ?? null : null,
          apiKey: input.authType === "apikey" ? input.apiKey ?? null : null,
          ...(input.requestHeaders !== undefined ? { requestHeaders: serializeExternalMcpRequestHeaders(input.requestHeaders) } : {}),
          readinessCredentialBinding: randomUUID(),
          readinessCheck: null,
          accessToken: null,
          refreshToken: null,
          tokenType: null,
          scope: null,
          expiresAt: null,
          pendingCodeVerifier: null,
          credentialHealth: null,
          ...(identityChanged || issuerChanged || manualEndpointsChanged ? { oauthIssuerReviewRequiredAt: null } : {}),
          connectedAt: input.authType === "none" ? input.validatedAt ?? changedAt : null,
          updatedAt: changedAt,
        })
        .where(and(
          eq(ExternalMcpConnectionTable.organizationId, input.organizationId),
          eq(ExternalMcpConnectionTable.id, input.connectionId),
        ))
    } else {
      await tx
        .update(ExternalMcpConnectionTable)
        .set({
          name: input.name,
          url: input.url,
          authType: input.authType,
          credentialMode: input.credentialMode,
          apiKeyAuthScheme,
          ...(input.exposeDirectly !== undefined ? { exposeDirectly: input.exposeDirectly } : {}),
          ...(input.apiKey !== undefined ? { apiKey: input.apiKey, readinessCredentialBinding: randomUUID(), readinessCheck: null } : {}),
          ...(requestHeadersChanged && input.requestHeaders !== undefined
            ? { requestHeaders: serializeExternalMcpRequestHeaders(input.requestHeaders), readinessCheck: null }
            : {}),
          ...(input.oauthConfiguration !== undefined ? { oauthConfiguration: input.oauthConfiguration } : {}),
          ...(input.authType === "none" && input.validatedAt ? { connectedAt: input.validatedAt } : {}),
          updatedAt: changedAt,
        })
        .where(and(
          eq(ExternalMcpConnectionTable.organizationId, input.organizationId),
          eq(ExternalMcpConnectionTable.id, input.connectionId),
        ))
    }

    if (requestHeadersChanged && !credentialsInvalidated) {
      await tx.update(ConnectedAccountTable).set({ readinessCheck: null }).where(and(
        eq(ConnectedAccountTable.organizationId, input.organizationId),
        eq(ConnectedAccountTable.providerId, input.connectionId),
      ))
    }

    if (accessChanged) {
      await writeDirectAccessDiff(tx, directGrants, {
        organizationId: input.organizationId,
        connectionId: input.connectionId,
        access: input.access,
        createdByOrgMembershipId: input.updatedByOrgMembershipId,
      })
      if (usesMemberApiKey(existing)) {
        await pruneUnreachableMemberApiKeys(tx, { organizationId: input.organizationId, connectionId: input.connectionId })
      }
    }

    if (input.authType === "oauth" && input.oauthClient) {
      if (clientRegistrationInvalidated || !existingClient) {
        await tx.insert(OrgOAuthClientTable).values({
          id: createDenTypeId("orgOAuthClient"),
          organizationId: input.organizationId,
          providerId: input.connectionId,
          clientId: input.oauthClient.clientId,
          clientSecret: input.oauthClient.clientSecret ?? null,
          extra: input.oauthClient.extra ?? null,
          createdByOrgMembershipId: input.updatedByOrgMembershipId,
        })
      } else if (oauthClientChanged) {
        await tx
          .update(OrgOAuthClientTable)
          .set({
            clientId: input.oauthClient.clientId,
            ...(input.oauthClient.clientSecret !== undefined
              ? { clientSecret: input.oauthClient.clientSecret }
              : clientIdChanged
                ? { clientSecret: null }
                : {}),
            ...(clientIdChanged ? { extra: null } : {}),
            ...(input.oauthClient.extra !== undefined ? { extra: input.oauthClient.extra } : {}),
          })
          .where(and(
            eq(OrgOAuthClientTable.organizationId, input.organizationId),
            eq(OrgOAuthClientTable.id, existingClient.id),
          ))
      }
    }

    const updatedRows = await tx
      .select()
      .from(ExternalMcpConnectionTable)
      .where(and(
        eq(ExternalMcpConnectionTable.organizationId, input.organizationId),
        eq(ExternalMcpConnectionTable.id, input.connectionId),
      ))
      .limit(1)
    const updated = updatedRows[0]
    if (!updated) throw new Error("External MCP connection disappeared during update.")
    return {
      status: "updated",
      connection: updated,
      identityChanged,
      reconnectionRequired: (credentialsInvalidated && input.authType === "oauth")
        || (input.authType === "apikey" && input.credentialMode === "per_member" && (credentialsInvalidated || accessChanged)),
    }
  })
}

export type ConfirmExternalMcpIssuerReviewResult =
  | { status: "not_found" }
  | { status: "conflict" }
  | {
    status: "confirmed"
    connection: ExternalMcpConnectionRow
    issuerChanged: boolean
    reconnectionRequired: boolean
  }

export async function confirmExternalMcpIssuerReview(input: {
  organizationId: OrganizationId
  connectionId: ExternalMcpConnectionId
  expectedUpdatedAt: Date
  authorizationServerIssuer: string
}): Promise<ConfirmExternalMcpIssuerReviewResult> {
  return db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(ExternalMcpConnectionTable)
      .where(and(
        eq(ExternalMcpConnectionTable.organizationId, input.organizationId),
        eq(ExternalMcpConnectionTable.id, input.connectionId),
      ))
      .limit(1)
      .for("update")
    const existing = rows[0]
    if (!existing) return { status: "not_found" }
    if (existing.updatedAt.getTime() !== input.expectedUpdatedAt.getTime()) {
      return { status: "conflict" }
    }
    if (existing.authType !== "oauth" || !existing.oauthConfiguration) {
      return { status: "conflict" }
    }

    const issuerChanged = existing.oauthConfiguration.authorizationServerIssuer
      !== input.authorizationServerIssuer
    const changedAt = new Date(Math.max(Date.now(), existing.updatedAt.getTime() + 1))
    if (issuerChanged) {
      await tx.delete(ConnectedAccountTable).where(and(
        eq(ConnectedAccountTable.organizationId, input.organizationId),
        eq(ConnectedAccountTable.providerId, input.connectionId),
      ))
      await tx.delete(OrgOAuthClientTable).where(and(
        eq(OrgOAuthClientTable.organizationId, input.organizationId),
        eq(OrgOAuthClientTable.providerId, input.connectionId),
      ))
    }

    const { discovery: _discovery, ...configuration } = existing.oauthConfiguration
    await tx
      .update(ExternalMcpConnectionTable)
      .set({
        oauthConfiguration: {
          ...configuration,
          authorizationServerIssuer: input.authorizationServerIssuer,
        },
        oauthIssuerReviewRequiredAt: null,
        ...(issuerChanged
          ? {
              accessToken: null,
              refreshToken: null,
              tokenType: null,
              scope: null,
              expiresAt: null,
              pendingCodeVerifier: null,
              connectedAt: null,
              credentialHealth: null,
            }
          : {}),
        updatedAt: changedAt,
      })
      .where(and(
        eq(ExternalMcpConnectionTable.organizationId, input.organizationId),
        eq(ExternalMcpConnectionTable.id, input.connectionId),
      ))

    const updatedRows = await tx
      .select()
      .from(ExternalMcpConnectionTable)
      .where(and(
        eq(ExternalMcpConnectionTable.organizationId, input.organizationId),
        eq(ExternalMcpConnectionTable.id, input.connectionId),
      ))
      .limit(1)
    const connection = updatedRows[0]
    if (!connection) throw new Error("External MCP connection disappeared during issuer review.")
    return {
      status: "confirmed",
      connection,
      issuerChanged,
      reconnectionRequired: issuerChanged,
    }
  })
}

export async function listUsableExternalMcpConnections(input: {
  organizationId: OrganizationId
  orgMembershipId: OrgMembershipId
  teamIds: TeamId[]
  connectionIds?: ExternalMcpConnectionId[]
  withheldConnectionIds?: ReadonlySet<string>
  includeOrgWide?: boolean
}): Promise<ExternalMcpConnectionRow[]> {
  if (input.connectionIds?.length === 0) return []
  const directConnections = await directlyUsableExternalMcpConnections(input)
  const sourcedConnections = await sourcedUsableExternalMcpConnections(input)
  const usable = await withoutRetiredPluginOwnedConnections(input.organizationId, directConnections, sourcedConnections)
  const withheld = input.withheldConnectionIds
  return withheld?.size ? usable.filter((connection) => !withheld.has(connection.id)) : usable
}

async function withoutRetiredPluginOwnedConnections(
  organizationId: OrganizationId,
  ...groups: ExternalMcpConnectionRow[][]
): Promise<ExternalMcpConnectionRow[]> {
  const byId = new Map<ExternalMcpConnectionId, ExternalMcpConnectionRow>()
  for (const group of groups) {
    for (const connection of group) {
      if (connection.kind === "external_mcp") byId.set(connection.id, connection)
    }
  }
  const retired = await listRetiredPluginOwnedExternalMcpConnectionIds({
    organizationId,
    connectionIds: [...byId.keys()],
  })
  return [...byId.values()].filter((connection) => !retired.has(connection.id))
}

function staticExternalMcpConnectionReadiness(connection: ExternalMcpConnectionRow): boolean | null {
  if (connection.oauthIssuerReviewRequiredAt) return false
  if (connection.authType === "none") return true
  if (connection.credentialMode === "shared") {
    if (connection.authType === "oauth") return Boolean(connection.accessToken)
    if (connection.authType === "apikey") return Boolean(connection.apiKey)
    return false
  }
  if (connection.authType !== "oauth" && connection.authType !== "apikey") return false
  return null
}

export async function externalMcpConnectionReadyForMember(
  connection: ExternalMcpConnectionRow,
  orgMembershipId: OrgMembershipId,
  readAccount: typeof readConnectedAccountForExternalMcpIdentity = readConnectedAccountForExternalMcpIdentity,
): Promise<boolean> {
  const direct = staticExternalMcpConnectionReadiness(connection)
  if (direct !== null) return direct
  const account = await readAccount({ connection, orgMembershipId })
  if (!account.current) return false
  return usesMemberApiKey(connection) ? memberApiKeyUsable(account.value) : Boolean(account.value?.accessToken)
}

export async function listReadyExternalMcpConnections(input: {
  organizationId: OrganizationId
  orgMembershipId: OrgMembershipId
  teamIds: TeamId[]
}): Promise<ExternalMcpConnectionRow[]> {
  const usable = await listUsableExternalMcpConnections(input)
  return readyExternalMcpConnectionsForMember(usable, input.orgMembershipId)
}

export async function readyExternalMcpConnectionsForMember(
  connections: ExternalMcpConnectionRow[],
  orgMembershipId: OrgMembershipId,
  readAccount?: typeof readConnectedAccountForExternalMcpIdentity,
): Promise<ExternalMcpConnectionRow[]> {
  if (readAccount) {
    const readiness = await Promise.all(connections.map(async (connection) => ({
      connection,
      ready: await externalMcpConnectionReadyForMember(connection, orgMembershipId, readAccount),
    })))
    return readiness.flatMap(({ connection, ready }) => ready ? [connection] : [])
  }

  const perMemberByOrg = new Map<OrganizationId, ExternalMcpConnectionRow[]>()
  for (const connection of connections) {
    if (staticExternalMcpConnectionReadiness(connection) !== null) continue
    const group = perMemberByOrg.get(connection.organizationId)
    if (group) group.push(connection)
    else perMemberByOrg.set(connection.organizationId, [connection])
  }

  const readyPerMemberIds = new Set<ExternalMcpConnectionId>()
  for (const [organizationId, orgConnections] of perMemberByOrg) {
    const expectedById = new Map(orgConnections.map((connection) => [connection.id, connection]))
    const rows = await db.$primary
      .select({
        providerId: ConnectedAccountTable.providerId,
        accessToken: ConnectedAccountTable.accessToken,
        tokenType: ConnectedAccountTable.tokenType,
        credentialHealth: ConnectedAccountTable.credentialHealth,
        connection: {
          id: ExternalMcpConnectionTable.id,
          organizationId: ExternalMcpConnectionTable.organizationId,
          url: ExternalMcpConnectionTable.url,
          authType: ExternalMcpConnectionTable.authType,
          credentialMode: ExternalMcpConnectionTable.credentialMode,
          apiKeyAuthScheme: ExternalMcpConnectionTable.apiKeyAuthScheme,
          oauthIssuerReviewRequiredAt: ExternalMcpConnectionTable.oauthIssuerReviewRequiredAt,
        },
      })
      .from(ConnectedAccountTable)
      .innerJoin(
        ExternalMcpConnectionTable,
        and(
          eq(ExternalMcpConnectionTable.id, ConnectedAccountTable.providerId),
          eq(ExternalMcpConnectionTable.organizationId, ConnectedAccountTable.organizationId),
        ),
      )
      .where(and(
        eq(ConnectedAccountTable.organizationId, organizationId),
        eq(ConnectedAccountTable.orgMembershipId, orgMembershipId),
        inArray(ConnectedAccountTable.providerId, [...expectedById.keys()]),
      ))

    for (const row of rows) {
      const expected = expectedById.get(row.connection.id)
      if (!expected) continue
      if (row.connection.oauthIssuerReviewRequiredAt || !sameExternalMcpIdentity(row.connection, expected)) continue
      const ready = usesMemberApiKey(expected)
        ? memberApiKeyUsable(row)
        : Boolean(row.accessToken)
      if (ready) readyPerMemberIds.add(expected.id)
    }
  }

  return connections.filter((connection) => {
    const direct = staticExternalMcpConnectionReadiness(connection)
    return direct !== null ? direct : readyPerMemberIds.has(connection.id)
  })
}

export async function listUsableNativeProviderConnections(input: {
  organizationId: OrganizationId
  orgMembershipId: OrgMembershipId
  teamIds: TeamId[]
}): Promise<ExternalMcpConnectionRow[]> {
  const directConnections = await directlyUsableExternalMcpConnections(input)
  return directConnections.filter((connection) => connection.kind === "native_provider")
}

export async function listVisibleExternalMcpConnections(input: {
  organizationId: OrganizationId
  orgMembershipId: OrgMembershipId
  teamIds: TeamId[]
}): Promise<ExternalMcpConnectionRow[]> {
  const directConnections = await directlyUsableExternalMcpConnections(input)
  const sourcedConnections = await sourcedUsableExternalMcpConnections({ ...input, includeAuthMismatches: true })
  return withoutRetiredPluginOwnedConnections(input.organizationId, directConnections, sourcedConnections)
}

export async function memberCanUseExternalMcpConnection(input: {
  connectionId: ExternalMcpConnectionId
  orgMembershipId: OrgMembershipId
  teamIds: TeamId[]
}): Promise<boolean> {
  const rows = await db
    .select({ kind: ExternalMcpConnectionTable.kind, organizationId: ExternalMcpConnectionTable.organizationId })
    .from(ExternalMcpConnectionTable)
    .where(eq(ExternalMcpConnectionTable.id, input.connectionId))
    .limit(1)
  const connection = rows[0]
  if (!connection) return false
  if (connection.kind === "native_provider") {
    const usable = await listUsableNativeProviderConnections({
      organizationId: connection.organizationId,
      orgMembershipId: input.orgMembershipId,
      teamIds: input.teamIds,
    })
    return usable.some((row) => row.id === input.connectionId)
  }
  const usable = await listUsableExternalMcpConnections({
    organizationId: connection.organizationId,
    orgMembershipId: input.orgMembershipId,
    teamIds: input.teamIds,
  })
  return usable.some((row) => row.id === input.connectionId)
}

export async function deleteExternalMcpConnection(input: {
  organizationId: OrganizationId
  connectionId: ExternalMcpConnectionId
  createdByOrgMembershipId?: OrgMembershipId
}): Promise<boolean> {
  return db.transaction(async (tx) => {
    const ownershipConditions = input.createdByOrgMembershipId === undefined
      ? []
      : [eq(ExternalMcpConnectionTable.createdByOrgMembershipId, input.createdByOrgMembershipId)]
    const rows = await tx
      .select({ id: ExternalMcpConnectionTable.id })
      .from(ExternalMcpConnectionTable)
      .where(and(
        eq(ExternalMcpConnectionTable.organizationId, input.organizationId),
        eq(ExternalMcpConnectionTable.id, input.connectionId),
        ...ownershipConditions,
      ))
      .limit(1)
      .for("update")
    const existing = rows[0]
    if (!existing) return false
    await tx.delete(ExternalMcpConnectionAccessGrantTable).where(
      eq(ExternalMcpConnectionAccessGrantTable.externalMcpConnectionId, existing.id),
    )
    await tx.delete(ConnectedAccountTable).where(and(
      eq(ConnectedAccountTable.organizationId, input.organizationId),
      eq(ConnectedAccountTable.providerId, existing.id),
    ))
    await tx.delete(OrgOAuthClientTable).where(and(
      eq(OrgOAuthClientTable.organizationId, input.organizationId),
      eq(OrgOAuthClientTable.providerId, existing.id),
    ))
    await tx.delete(PluginMcpRequirementBindingTable).where(and(
      eq(PluginMcpRequirementBindingTable.organizationId, input.organizationId),
      eq(PluginMcpRequirementBindingTable.externalMcpConnectionId, existing.id),
    ))
    for (const table of [
      SlackAssistantIdentityTable,
      SlackAssistantThreadTable,
      SlackAssistantEventTable,
      SlackAssistantOAuthStateTable,
      SlackAssistantRunTokenTable,
      SlackAssistantDesktopHandoffTable,
      SlackAssistantInstallationTable,
    ]) {
      await tx.delete(table).where(eq(table.connectionId, existing.id))
    }
    await tx.delete(ExternalMcpConnectionTable).where(eq(ExternalMcpConnectionTable.id, existing.id))
    return true
  })
}

export async function deleteExternalMcpConnectionIfUnreferenced(input: {
  organizationId: OrganizationId
  connectionId: ExternalMcpConnectionId
}): Promise<boolean> {
  return db.transaction(async (tx) => {
    const rows = await tx
      .select({ id: ExternalMcpConnectionTable.id })
      .from(ExternalMcpConnectionTable)
      .where(and(
        eq(ExternalMcpConnectionTable.organizationId, input.organizationId),
        eq(ExternalMcpConnectionTable.id, input.connectionId),
      ))
      .limit(1)
      .for("update")
    const existing = rows[0]
    if (!existing) return false

    const [binding] = await tx
      .select({ id: PluginMcpRequirementBindingTable.id })
      .from(PluginMcpRequirementBindingTable)
      .where(and(
        eq(PluginMcpRequirementBindingTable.organizationId, input.organizationId),
        eq(PluginMcpRequirementBindingTable.externalMcpConnectionId, existing.id),
      ))
      .limit(1)
    const [directAccess] = await tx
      .select({ id: ExternalMcpConnectionAccessGrantTable.id })
      .from(ExternalMcpConnectionAccessGrantTable)
      .where(and(
        eq(ExternalMcpConnectionAccessGrantTable.organizationId, input.organizationId),
        eq(ExternalMcpConnectionAccessGrantTable.externalMcpConnectionId, existing.id),
        isNull(ExternalMcpConnectionAccessGrantTable.pluginMcpRequirementBindingId),
        eq(ExternalMcpConnectionAccessGrantTable.sourceKey, "direct"),
      ))
      .limit(1)
    if (binding || directAccess) return false

    await tx.delete(ExternalMcpConnectionAccessGrantTable).where(eq(ExternalMcpConnectionAccessGrantTable.externalMcpConnectionId, existing.id))
    await tx.delete(ConnectedAccountTable).where(and(
      eq(ConnectedAccountTable.organizationId, input.organizationId),
      eq(ConnectedAccountTable.providerId, existing.id),
    ))
    await tx.delete(OrgOAuthClientTable).where(and(
      eq(OrgOAuthClientTable.organizationId, input.organizationId),
      eq(OrgOAuthClientTable.providerId, existing.id),
    ))
    for (const table of [
      SlackAssistantIdentityTable,
      SlackAssistantThreadTable,
      SlackAssistantEventTable,
      SlackAssistantOAuthStateTable,
      SlackAssistantRunTokenTable,
      SlackAssistantDesktopHandoffTable,
      SlackAssistantInstallationTable,
    ]) {
      await tx.delete(table).where(eq(table.connectionId, existing.id))
    }
    await tx.delete(ExternalMcpConnectionTable).where(eq(ExternalMcpConnectionTable.id, existing.id))
    return true
  })
}

type ExternalMcpIdentityRead<TValue> =
  | { current: false }
  | { current: true; value: TValue | null }

type ExternalMcpTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0]

type ExternalMcpIdentityFields = Pick<
  ExternalMcpConnectionRow,
  "id" | "organizationId" | "url" | "authType" | "credentialMode" | "apiKeyAuthScheme"
>

function sameExternalMcpIdentity(
  current: ExternalMcpIdentityFields,
  expected: ExternalMcpIdentityFields,
): boolean {
  return current.id === expected.id
    && current.organizationId === expected.organizationId
    && normalizeExternalMcpIdentityUrl(current.url) === normalizeExternalMcpIdentityUrl(expected.url)
    && current.authType === expected.authType
    && current.credentialMode === expected.credentialMode
    && current.apiKeyAuthScheme === expected.apiKeyAuthScheme
}

async function readExternalMcpConnectionForIdentity(
  connection: ExternalMcpConnectionRow,
): Promise<ExternalMcpConnectionRow | null> {
  const rows = await db.$primary
    .select()
    .from(ExternalMcpConnectionTable)
    .where(and(
      eq(ExternalMcpConnectionTable.organizationId, connection.organizationId),
      eq(ExternalMcpConnectionTable.id, connection.id),
    ))
    .limit(1)
  return rows[0] ?? null
}

async function lockExternalMcpIdentity(
  tx: ExternalMcpTransaction,
  expected: ExternalMcpConnectionRow,
): Promise<ExternalMcpConnectionRow | null> {
  const rows = await tx
    .select()
    .from(ExternalMcpConnectionTable)
    .where(and(
      eq(ExternalMcpConnectionTable.organizationId, expected.organizationId),
      eq(ExternalMcpConnectionTable.id, expected.id),
    ))
    .limit(1)
    .for("update")
  const current = rows[0]
  return current && sameExternalMcpIdentity(current, expected) ? current : null
}

export async function readOrgOAuthClientForExternalMcpIdentity(
  connection: ExternalMcpConnectionRow,
): Promise<ExternalMcpIdentityRead<typeof OrgOAuthClientTable.$inferSelect>> {
  const beforeClientRead = await readExternalMcpConnectionForIdentity(connection)
  if (!beforeClientRead || !sameExternalMcpIdentity(beforeClientRead, connection)) return { current: false }
  const rows = await db.$primary
    .select()
    .from(OrgOAuthClientTable)
    .where(and(
      eq(OrgOAuthClientTable.organizationId, connection.organizationId),
      eq(OrgOAuthClientTable.providerId, connection.id),
    ))
    .limit(1)
  const afterClientRead = await readExternalMcpConnectionForIdentity(connection)
  if (!afterClientRead || !sameExternalMcpIdentity(afterClientRead, connection)) return { current: false }
  const value = rows[0]
    ? { ...rows[0], extra: normalizeOAuthClientExtra(rows[0].extra) }
    : null
  return { current: true, value }
}

export async function upsertOrgOAuthClientForExternalMcpIdentity(input: {
  connection: ExternalMcpConnectionRow
  clientId: string
  clientSecret?: string | null
  extra?: Record<string, unknown> | null
}): Promise<boolean> {
  return db.transaction(async (tx) => {
    if (!await lockExternalMcpIdentity(tx, input.connection)) return false
    const rows = await tx
      .select()
      .from(OrgOAuthClientTable)
      .where(and(
        eq(OrgOAuthClientTable.organizationId, input.connection.organizationId),
        eq(OrgOAuthClientTable.providerId, input.connection.id),
      ))
      .limit(1)
      .for("update")
    const existing = rows[0]
    if (existing) {
      await tx
        .update(OrgOAuthClientTable)
        .set({
          clientId: input.clientId,
          ...(input.clientSecret !== undefined ? { clientSecret: input.clientSecret } : {}),
          ...(input.extra !== undefined ? { extra: input.extra } : {}),
        })
        .where(eq(OrgOAuthClientTable.id, existing.id))
      return true
    }
    await tx.insert(OrgOAuthClientTable).values({
      id: createDenTypeId("orgOAuthClient"),
      organizationId: input.connection.organizationId,
      providerId: input.connection.id,
      clientId: input.clientId,
      clientSecret: input.clientSecret ?? null,
      extra: input.extra ?? null,
      createdByOrgMembershipId: input.connection.createdByOrgMembershipId,
    })
    return true
  })
}

export async function deleteOrgOAuthClientForExternalMcpIdentity(
  connection: ExternalMcpConnectionRow,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    if (!await lockExternalMcpIdentity(tx, connection)) return false
    await tx.delete(OrgOAuthClientTable).where(and(
      eq(OrgOAuthClientTable.organizationId, connection.organizationId),
      eq(OrgOAuthClientTable.providerId, connection.id),
    ))
    return true
  })
}

export type ExternalMcpConnectedAccountChanges = {
  externalAccountId?: string | null
  scopes?: string[] | null
  accessToken?: string | null
  refreshToken?: string | null
  tokenType?: string | null
  expiresAt?: Date | null
  pendingCodeVerifier?: string | null
  credentialHealth?: (typeof ConnectedAccountTable.$inferSelect)["credentialHealth"]
}

function connectedAccountChanges(input: ExternalMcpConnectedAccountChanges) {
  return {
    ...(input.externalAccountId !== undefined ? { externalAccountId: input.externalAccountId } : {}),
    ...(input.scopes !== undefined ? { scopes: input.scopes } : {}),
    ...(input.accessToken !== undefined ? { accessToken: input.accessToken } : {}),
    ...(input.refreshToken !== undefined ? { refreshToken: input.refreshToken } : {}),
    ...(input.tokenType !== undefined ? { tokenType: input.tokenType } : {}),
    ...(input.expiresAt !== undefined ? { expiresAt: input.expiresAt } : {}),
    ...(input.pendingCodeVerifier !== undefined ? { pendingCodeVerifier: input.pendingCodeVerifier } : {}),
    ...(input.credentialHealth !== undefined ? { credentialHealth: input.credentialHealth } : {}),
  }
}

export async function readConnectedAccountForExternalMcpIdentity(input: {
  connection: ExternalMcpConnectionRow
  orgMembershipId: OrgMembershipId
}): Promise<ExternalMcpIdentityRead<typeof ConnectedAccountTable.$inferSelect>> {
  const beforeAccountRead = await readExternalMcpConnectionForIdentity(input.connection)
  if (!beforeAccountRead || !sameExternalMcpIdentity(beforeAccountRead, input.connection)) return { current: false }
  const rows = await db.$primary
    .select()
    .from(ConnectedAccountTable)
    .where(and(
      eq(ConnectedAccountTable.organizationId, input.connection.organizationId),
      eq(ConnectedAccountTable.orgMembershipId, input.orgMembershipId),
      eq(ConnectedAccountTable.providerId, input.connection.id),
    ))
    .limit(1)
  const afterAccountRead = await readExternalMcpConnectionForIdentity(input.connection)
  if (!afterAccountRead || !sameExternalMcpIdentity(afterAccountRead, input.connection)) return { current: false }
  const value = rows[0]
    ? { ...rows[0], scopes: normalizeConnectedAccountScopes(rows[0].scopes) }
    : null
  return { current: true, value }
}

type ExternalMcpDatabase = typeof db | ExternalMcpTransaction

export async function memberApiKeyReachesMember(database: ExternalMcpDatabase, input: {
  connection: Pick<ExternalMcpConnectionRow, "id" | "organizationId">
  orgMembershipId: OrgMembershipId
  lockMember?: boolean
}): Promise<boolean> {
  const memberQuery = database.select({ id: MemberTable.id, sponsorMemberId: MemberTable.sponsorMemberId }).from(MemberTable).where(and(
    eq(MemberTable.id, input.orgMembershipId),
    eq(MemberTable.organizationId, input.connection.organizationId),
    isNull(MemberTable.removedAt),
    eq(MemberTable.isSetupAgent, false),
  )).limit(1)
  const members = input.lockMember ? await memberQuery.for("update") : await memberQuery
  const member = members[0]
  if (!member) return false
  if (member.sponsorMemberId && member.sponsorMemberId !== member.id) {
    if (!await memberApiKeyReachesMember(database, { ...input, orgMembershipId: member.sponsorMemberId })) return false
  }
  const teams = await database.select({ id: TeamTable.id }).from(TeamMemberTable)
    .innerJoin(TeamTable, eq(TeamTable.id, TeamMemberTable.teamId))
    .where(and(eq(TeamTable.organizationId, input.connection.organizationId), eq(TeamMemberTable.orgMembershipId, input.orgMembershipId)))
  const grants = await database.select({ id: ExternalMcpConnectionAccessGrantTable.id }).from(ExternalMcpConnectionAccessGrantTable).where(and(
    eq(ExternalMcpConnectionAccessGrantTable.organizationId, input.connection.organizationId),
    eq(ExternalMcpConnectionAccessGrantTable.externalMcpConnectionId, input.connection.id),
    isNull(ExternalMcpConnectionAccessGrantTable.pluginMcpRequirementBindingId),
    grantFilter({ orgMembershipId: input.orgMembershipId, teamIds: teams.map((team) => team.id), includeOrgWide: !member.sponsorMemberId }),
  )).limit(1)
  return Boolean(grants[0])
}

export async function pruneUnreachableMemberApiKeys(tx: ExternalMcpTransaction, input: {
  organizationId: OrganizationId
  orgMembershipIds?: OrgMembershipId[]
  connectionId?: ExternalMcpConnectionId
}): Promise<void> {
  if (input.orgMembershipIds?.length === 0) return
  const keys = await tx.select({
    id: ConnectedAccountTable.id,
    orgMembershipId: ConnectedAccountTable.orgMembershipId,
    providerId: ConnectedAccountTable.providerId,
  }).from(ConnectedAccountTable).where(and(
    eq(ConnectedAccountTable.organizationId, input.organizationId),
    eq(ConnectedAccountTable.tokenType, "api_key"),
    input.orgMembershipIds ? inArray(ConnectedAccountTable.orgMembershipId, input.orgMembershipIds) : undefined,
    input.connectionId ? eq(ConnectedAccountTable.providerId, input.connectionId) : undefined,
  ))
  const unreachable: (typeof keys)[number]["id"][] = []
  for (const key of keys) {
    const reaches = await memberApiKeyReachesMember(tx, {
      connection: { id: normalizeDenTypeId("externalMcpConnection", key.providerId), organizationId: input.organizationId },
      orgMembershipId: key.orgMembershipId,
    })
    if (!reaches) unreachable.push(key.id)
  }
  if (unreachable.length > 0) await tx.delete(ConnectedAccountTable).where(inArray(ConnectedAccountTable.id, unreachable))
}

export async function resolveMemberApiKey(connection: ExternalMcpConnectionRow, orgMembershipId: OrgMembershipId) {
  if (!usesMemberApiKey(connection)) {
    throw new Error("This connection does not accept personal API keys.")
  }
  if (!await memberApiKeyReachesMember(db, { connection, orgMembershipId })) {
    throw new Error("Connection access is not available.")
  }
  const account = await readConnectedAccountForExternalMcpIdentity({ connection, orgMembershipId })
  if (!account.current || !account.value?.accessToken || !memberApiKeyUsable(account.value) || !validMemberApiKey(account.value.accessToken)) {
    throw new Error("Connect your personal API key in Your Connections.")
  }
  return { key: account.value.accessToken, accountId: account.value.id, updatedAt: account.value.updatedAt }
}

export async function memberApiKeyStillCurrent(
  connection: ExternalMcpConnectionRow,
  orgMembershipId: OrgMembershipId,
  resolved: Awaited<ReturnType<typeof resolveMemberApiKey>>,
): Promise<boolean> {
  const account = await readConnectedAccountForExternalMcpIdentity({ connection, orgMembershipId })
  return account.current
    && account.value?.id === resolved.accountId
    && account.value.updatedAt.getTime() === resolved.updatedAt.getTime()
    && account.value.accessToken === resolved.key
    && memberApiKeyUsable(account.value)
}

export async function rejectMemberApiKey(connection: ExternalMcpConnectionRow, orgMembershipId: OrgMembershipId, rejected: Awaited<ReturnType<typeof resolveMemberApiKey>>): Promise<boolean> {
  return db.transaction(async (tx) => {
    if (!await lockExternalMcpIdentity(tx, connection)) return false
    const rows = await tx.select().from(ConnectedAccountTable).where(and(
      eq(ConnectedAccountTable.organizationId, connection.organizationId),
      eq(ConnectedAccountTable.orgMembershipId, orgMembershipId),
      eq(ConnectedAccountTable.providerId, connection.id),
    )).limit(1).for("update")
    const account = rows[0]
    if (account?.tokenType !== "api_key" || account.id !== rejected.accountId || account.updatedAt.getTime() !== rejected.updatedAt.getTime() || account.accessToken !== rejected.key) return false
    await tx.update(ConnectedAccountTable).set({ credentialHealth: {
      version: 1, status: "reconnect_required", reason: "authorization_rejected", checkedAt: new Date().toISOString(),
    } }).where(eq(ConnectedAccountTable.id, account.id))
    return true
  })
}

export async function upsertConnectedAccountForExternalMcpIdentity(input: {
  connection: ExternalMcpConnectionRow
  orgMembershipId: OrgMembershipId
  changes: ExternalMcpConnectedAccountChanges
  expectedPendingCodeVerifier?: string
  verifiedApiKeyAt?: string
}): Promise<boolean> {
  return db.transaction(async (tx) => {
    if (input.connection.authType === "apikey") {
      await tx.select({ id: OrganizationTable.id }).from(OrganizationTable)
        .where(eq(OrganizationTable.id, input.connection.organizationId)).for("update")
    }
    const current = await lockExternalMcpIdentity(tx, input.connection)
    if (!current) return false
    if (current.authType === "apikey") {
      if (current.credentialMode !== "per_member" || current.updatedAt.getTime() !== input.connection.updatedAt.getTime()) return false
      if (!await memberApiKeyReachesMember(tx, { connection: current, orgMembershipId: input.orgMembershipId, lockMember: true })) return false
    }
    const rows = await tx
      .select()
      .from(ConnectedAccountTable)
      .where(and(
        eq(ConnectedAccountTable.organizationId, input.connection.organizationId),
        eq(ConnectedAccountTable.orgMembershipId, input.orgMembershipId),
        eq(ConnectedAccountTable.providerId, input.connection.id),
      ))
      .limit(1)
      .for("update")
    const existing = rows[0]
    if (
      input.expectedPendingCodeVerifier !== undefined
      && existing?.pendingCodeVerifier !== input.expectedPendingCodeVerifier
    ) {
      return false
    }
    const rotatesKey = current.authType === "apikey" && input.changes.accessToken !== undefined
    const readinessCredentialBinding = rotatesKey ? randomUUID() : null
    let readinessCheck: ExternalMcpReadinessCheck | null = null
    if (input.verifiedApiKeyAt && readinessCredentialBinding && input.changes.accessToken) {
      readinessCheck = {
        status: "ready", checkedAt: input.verifiedApiKeyAt, lastSuccessfulAt: input.verifiedApiKeyAt, reason: null,
        fingerprint: fingerprintReadinessIdentity(current, {
          accessToken: input.changes.accessToken, readinessCredentialBinding, externalAccountId: existing?.externalAccountId ?? null,
        }),
      }
      await tx.update(ExternalMcpConnectionTable).set({
        readinessCheck: { ...readinessCheck, fingerprint: fingerprintOrganizationReadinessIdentity(current) },
        // A member verifying a key does not change the connection settings.
        updatedAt: current.updatedAt,
      }).where(eq(ExternalMcpConnectionTable.id, current.id))
    }
    if (existing) {
      await tx
        .update(ConnectedAccountTable)
        .set({
          ...connectedAccountChanges(input.changes),
          ...(rotatesKey ? { readinessCredentialBinding, readinessCheck } : {}),
          ...(current.authType === "apikey" ? { updatedAt: new Date(Math.max(Date.now(), existing.updatedAt.getTime() + 1)) } : {}),
        })
        .where(eq(ConnectedAccountTable.id, existing.id))
      return true
    }
    await tx.insert(ConnectedAccountTable).values({
      id: createDenTypeId("connectedAccount"),
      organizationId: input.connection.organizationId,
      orgMembershipId: input.orgMembershipId,
      providerId: input.connection.id,
      externalAccountId: input.changes.externalAccountId ?? null,
      scopes: input.changes.scopes ?? null,
      accessToken: input.changes.accessToken ?? null,
      readinessCredentialBinding,
      readinessCheck,
      refreshToken: input.changes.refreshToken ?? null,
      tokenType: input.changes.tokenType ?? null,
      expiresAt: input.changes.expiresAt ?? null,
      pendingCodeVerifier: input.changes.pendingCodeVerifier ?? null,
    })
    return true
  })
}

export async function saveExternalMcpPendingCodeVerifierForIdentity(input: {
  connection: ExternalMcpConnectionRow
  codeVerifier: string | null
}): Promise<boolean> {
  return db.transaction(async (tx) => {
    if (!await lockExternalMcpIdentity(tx, input.connection)) return false
    await tx
      .update(ExternalMcpConnectionTable)
      .set({ pendingCodeVerifier: input.codeVerifier })
      .where(and(
        eq(ExternalMcpConnectionTable.organizationId, input.connection.organizationId),
        eq(ExternalMcpConnectionTable.id, input.connection.id),
      ))
    return true
  })
}

export async function saveExternalMcpTokensForIdentity(input: {
  connection: ExternalMcpConnectionRow
  accessToken: string
  refreshToken?: string | null
  tokenType?: string | null
  scope?: string | null
  expiresAt?: Date | null
  expectedPendingCodeVerifier?: string
}): Promise<boolean> {
  return db.transaction(async (tx) => {
    const current = await lockExternalMcpIdentity(tx, input.connection)
    if (!current) return false
    if (
      input.expectedPendingCodeVerifier !== undefined
      && current.pendingCodeVerifier !== input.expectedPendingCodeVerifier
    ) {
      return false
    }
    await tx
      .update(ExternalMcpConnectionTable)
      .set({
        accessToken: input.accessToken,
        ...(input.refreshToken !== undefined ? { refreshToken: input.refreshToken } : {}),
        ...(input.tokenType !== undefined ? { tokenType: input.tokenType } : {}),
        ...(input.scope !== undefined ? { scope: input.scope } : {}),
        ...(input.expiresAt !== undefined ? { expiresAt: input.expiresAt } : {}),
        pendingCodeVerifier: null,
        connectedAt: new Date(),
      })
      .where(and(
        eq(ExternalMcpConnectionTable.organizationId, input.connection.organizationId),
        eq(ExternalMcpConnectionTable.id, input.connection.id),
      ))
    return true
  })
}

export async function clearExternalMcpTokensForIdentity(
  connection: ExternalMcpConnectionRow,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    if (!await lockExternalMcpIdentity(tx, connection)) return false
    await tx
      .update(ExternalMcpConnectionTable)
      .set({
        accessToken: null,
        refreshToken: null,
        tokenType: null,
        scope: null,
        expiresAt: null,
        connectedAt: null,
      })
      .where(and(
        eq(ExternalMcpConnectionTable.organizationId, connection.organizationId),
        eq(ExternalMcpConnectionTable.id, connection.id),
      ))
    return true
  })
}

export async function saveExternalMcpPendingCodeVerifier(input: {
  connectionId: ExternalMcpConnectionId
  codeVerifier: string | null
}): Promise<void> {
  await db
    .update(ExternalMcpConnectionTable)
    .set({ pendingCodeVerifier: input.codeVerifier })
    .where(eq(ExternalMcpConnectionTable.id, input.connectionId))
}

export async function markExternalMcpConnectionConnected(connectionId: ExternalMcpConnectionId): Promise<void> {
  await db
    .update(ExternalMcpConnectionTable)
    .set({ connectedAt: new Date() })
    .where(eq(ExternalMcpConnectionTable.id, connectionId))
}

export async function clearExternalMcpTokens(input: {
  organizationId: OrganizationId
  connectionId: ExternalMcpConnectionId
}): Promise<boolean> {
  const existing = await getExternalMcpConnection(input)
  if (!existing) return false
  await db
    .update(ExternalMcpConnectionTable)
    .set({
      accessToken: null,
      refreshToken: null,
      tokenType: null,
      scope: null,
      expiresAt: null,
      connectedAt: null,
    })
    .where(eq(ExternalMcpConnectionTable.id, existing.id))
  return true
}

export async function saveExternalMcpTokens(input: {
  connectionId: ExternalMcpConnectionId
  accessToken: string
  refreshToken?: string | null
  tokenType?: string | null
  scope?: string | null
  expiresAt?: Date | null
}): Promise<void> {
  await db
    .update(ExternalMcpConnectionTable)
    .set({
      accessToken: input.accessToken,
      ...(input.refreshToken !== undefined ? { refreshToken: input.refreshToken } : {}),
      ...(input.tokenType !== undefined ? { tokenType: input.tokenType } : {}),
      ...(input.scope !== undefined ? { scope: input.scope } : {}),
      ...(input.expiresAt !== undefined ? { expiresAt: input.expiresAt } : {}),
      pendingCodeVerifier: null,
      credentialHealth: {
        version: 1,
        status: "ready",
        reason: null,
        checkedAt: new Date().toISOString(),
      },
      connectedAt: new Date(),
    })
    .where(eq(ExternalMcpConnectionTable.id, input.connectionId))
}

export async function disconnectExternalMcpConnection(input: {
  organizationId: OrganizationId
  connectionId: ExternalMcpConnectionId
}): Promise<boolean> {
  return db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(ExternalMcpConnectionTable)
      .where(and(
        eq(ExternalMcpConnectionTable.organizationId, input.organizationId),
        eq(ExternalMcpConnectionTable.id, input.connectionId),
      ))
      .limit(1)
      .for("update")
    const existing = rows[0]
    if (!existing) return false

    await tx.delete(ConnectedAccountTable).where(and(
      eq(ConnectedAccountTable.organizationId, input.organizationId),
      eq(ConnectedAccountTable.providerId, existing.id),
    ))
    await tx
      .update(ExternalMcpConnectionTable)
      .set({
        ...(existing.authType === "apikey" ? { apiKey: null } : {}),
        accessToken: null,
        refreshToken: null,
        tokenType: null,
        scope: null,
        expiresAt: null,
        pendingCodeVerifier: null,
        credentialHealth: null,
        connectedAt: null,
        updatedAt: new Date(Math.max(Date.now(), existing.updatedAt.getTime() + 1)),
      })
      .where(and(
        eq(ExternalMcpConnectionTable.organizationId, input.organizationId),
        eq(ExternalMcpConnectionTable.id, existing.id),
      ))
    return true
  })
}

export type DisconnectExternalMcpMemberAccountResult =
  | { status: "not_found" }
  | { status: "not_per_member" }
  | { status: "not_connected" }
  | { status: "disconnected" }

export async function disconnectExternalMcpMemberAccount(input: {
  organizationId: OrganizationId
  connectionId: ExternalMcpConnectionId
  orgMembershipId: OrgMembershipId
}): Promise<DisconnectExternalMcpMemberAccountResult> {
  return db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(ExternalMcpConnectionTable)
      .where(and(
        eq(ExternalMcpConnectionTable.organizationId, input.organizationId),
        eq(ExternalMcpConnectionTable.id, input.connectionId),
      ))
      .limit(1)
      .for("update")
    const connection = rows[0]
    if (!connection) return { status: "not_found" }
    if (connection.credentialMode !== "per_member") return { status: "not_per_member" }

    const accountRows = await tx
      .select({ id: ConnectedAccountTable.id })
      .from(ConnectedAccountTable)
      .where(and(
        eq(ConnectedAccountTable.organizationId, input.organizationId),
        eq(ConnectedAccountTable.orgMembershipId, input.orgMembershipId),
        eq(ConnectedAccountTable.providerId, input.connectionId),
      ))
      .limit(1)
      .for("update")
    const account = accountRows[0]
    if (!account) return { status: "not_connected" }

    await tx.delete(ConnectedAccountTable).where(eq(ConnectedAccountTable.id, account.id))
    return { status: "disconnected" }
  })
}
