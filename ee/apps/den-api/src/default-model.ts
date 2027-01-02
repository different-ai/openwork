import { and, asc, count, eq, inArray, isNotNull, isNull, ne } from "@openwork-ee/den-db/drizzle"
import {
  GatewayModelGroupModelTable,
  GatewayModelGroupTable,
  GatewayProviderModelTable,
  GatewayProviderTable,
  LlmProviderModelTable,
  LlmProviderTable,
  MemberChatModelTable,
  MemberTable,
  OrganizationTable,
  OrgDefaultModelTable,
  TeamMemberTable,
  TeamTable,
} from "@openwork-ee/den-db/schema"
import { createDenTypeId, normalizeDenTypeId, type DenTypeId } from "@openwork-ee/utils/typeid"
import { automationModelOptions } from "@openwork/types/automation-models"
import { INFERENCE_MODEL_ALIASES } from "@openwork/types/den/inference"
import {
  DEFAULT_MODEL_EVERYONE_SCOPE,
  chatModelPolicy,
  countDefaultModelConflicts,
  resolveDefaultModel,
  sameDefaultModel,
  type ChatModelCandidate,
  type DefaultModelChoice,
  type DefaultModelOption,
  type DefaultModelOptions,
  type DefaultModelSettings,
  type DefaultModelSource,
} from "@openwork/types/den/default-model"
import type { DesktopConfig } from "@openwork/types/den/desktop-policies"
import { db } from "./db.js"
import { auditChangeEvent, auditText, targetResource, organizationParent } from "./audit/domain/snapshot.js"
import type { AuditChangeCapture } from "./audit/request-capture.js"
import { gatewayPreferenceSupports, readGatewayPreferenceProviders } from "./workbot/gateway-model.js"
import { CLOUD_FREE_MODEL_ID } from "./remote-sessions/cloud-free-id.js"
import { gatewayManagementUnavailable } from "./gateway-deployment.js"
import { getMemberInferenceAccess, organizationAllowsManagedModels, readInferenceMetadata } from "./inference.js"
import { resolveGatewayMemberDefaultModel } from "./llm/gateway-matrix.js"
import { gatewayModelConfigurationError } from "./llm/inference-provider-config.js"
import { listTeamsForMember } from "./member-teams.js"
import { resolveExperiencePreference } from "./model-preferences/resolve.js"
import { preferenceMember, preferencesEnabled, readRules, type PreferenceActor } from "./model-preferences/store.js"
import { listAccessibleLlmProviderAccess } from "./routes/org/llm-provider-access.js"

type OrganizationId = DenTypeId<"organization">
type TeamId = DenTypeId<"team">
type MemberId = DenTypeId<"member">
type Database = typeof db | Parameters<Parameters<typeof db["transaction"]>[0]>[0]

export type DesktopDefaultModel = NonNullable<DesktopConfig["defaultModel"]>

export const OPENWORK_MODELS_PROVIDER_ID = "openwork"

function isGatewayProviderId(providerId: string): providerId is DenTypeId<"inferenceProvider"> {
  return providerId.startsWith("ipr_")
}

function isLlmProviderId(providerId: string): providerId is DenTypeId<"llmProvider"> {
  return providerId.startsWith("lpr_")
}

function choiceOf(row: { providerId: string; modelId: string }): DefaultModelChoice {
  return { providerId: row.providerId, modelId: row.modelId }
}

async function openWorkModelOptions(organizationId: OrganizationId): Promise<DefaultModelOption[]> {
  const [organization] = await db
    .select({ metadata: OrganizationTable.metadata })
    .from(OrganizationTable)
    .where(eq(OrganizationTable.id, organizationId))
    .limit(1)
  if (!readInferenceMetadata(organization?.metadata ?? null)) return []
  if (!await organizationAllowsManagedModels(organizationId)) return []
  return automationModelOptions(
    [{ id: OPENWORK_MODELS_PROVIDER_ID, source: "openwork", name: "OpenWork Models", models: [] }],
    { includeFreeStarter: false },
  ).map((option) => ({
    providerId: option.providerId,
    modelId: option.modelId,
    providerName: option.providerName,
    modelName: option.modelName,
    logoProviderId: option.logoProviderId ?? OPENWORK_MODELS_PROVIDER_ID,
    source: "openwork" as const,
  }))
}

async function organizationProviderOptions(organizationId: OrganizationId): Promise<DefaultModelOption[]> {
  const providers = await db
    .select({ id: LlmProviderTable.id, source: LlmProviderTable.source, providerId: LlmProviderTable.providerId, name: LlmProviderTable.name, providerConfig: LlmProviderTable.providerConfig })
    .from(LlmProviderTable)
    .where(and(eq(LlmProviderTable.organizationId, organizationId), ne(LlmProviderTable.source, "openwork")))
  if (providers.length === 0) return []
  const models = await db
    .select({ llmProviderId: LlmProviderModelTable.llmProviderId, id: LlmProviderModelTable.modelId, name: LlmProviderModelTable.name })
    .from(LlmProviderModelTable)
    .where(inArray(LlmProviderModelTable.llmProviderId, providers.map((provider) => provider.id)))
  return automationModelOptions(
    providers.map((provider) => ({
      id: provider.id,
      source: provider.source,
      providerId: provider.providerId,
      name: provider.name,
      providerConfig: provider.providerConfig ?? {},
      models: models.filter((model) => model.llmProviderId === provider.id),
    })),
    { includeFreeStarter: false },
  ).map((option) => ({
    providerId: option.providerId,
    modelId: option.modelId,
    providerName: option.providerName,
    modelName: option.modelName,
    logoProviderId: option.logoProviderId ?? option.providerId,
    source: "provider" as const,
  }))
}

async function gatewayOptions(organizationId: OrganizationId): Promise<DefaultModelOption[]> {
  if (gatewayManagementUnavailable()) return []
  const providers = await db
    .select()
    .from(GatewayProviderTable)
    .where(and(eq(GatewayProviderTable.organization_id, organizationId), eq(GatewayProviderTable.status, "active")))
  const options: DefaultModelOption[] = []
  for (const provider of providers) {
    const groups = await db
      .select({ id: GatewayModelGroupTable.id })
      .from(GatewayModelGroupTable)
      .where(and(eq(GatewayModelGroupTable.gateway_provider_id, provider.id), eq(GatewayModelGroupTable.status, "active"), isNull(GatewayModelGroupTable.profile)))
    if (groups.length === 0) continue
    const links = await db
      .select({ modelRowId: GatewayModelGroupModelTable.gateway_provider_model_id })
      .from(GatewayModelGroupModelTable)
      .where(inArray(GatewayModelGroupModelTable.model_group_id, groups.map((group) => group.id)))
    const linked = new Set(links.map((link) => link.modelRowId))
    const models = await db.select().from(GatewayProviderModelTable).where(eq(GatewayProviderModelTable.gateway_provider_id, provider.id))
    const seen = new Set<string>()
    for (const model of models) {
      if (!linked.has(model.id) || seen.has(model.model_id)) continue
      if (provider.model_ids.length > 0 && !provider.model_ids.includes(model.model_id)) continue
      if (gatewayModelConfigurationError(provider.provider_config, [model.model_config])) continue
      seen.add(model.model_id)
      options.push({
        providerId: provider.id,
        modelId: model.model_id,
        providerName: provider.name,
        modelName: model.name,
        logoProviderId: provider.provider_id,
        source: "gateway",
      })
    }
  }
  return options
}

const SOURCE_ORDER: readonly DefaultModelSource[] = ["openwork", "gateway", "provider"]

export type DefaultModelOptionReaders = Record<DefaultModelSource, (organizationId: OrganizationId) => Promise<DefaultModelOption[]>>

const liveReaders: DefaultModelOptionReaders = {
  openwork: openWorkModelOptions,
  gateway: gatewayOptions,
  provider: organizationProviderOptions,
}

export async function listDefaultModelOptions(organizationId: OrganizationId, readers: DefaultModelOptionReaders = liveReaders): Promise<DefaultModelOptions> {
  const results = await Promise.all(SOURCE_ORDER.map(async (source) => {
    try {
      return { source, options: await readers[source](organizationId), failed: false }
    } catch (error) {
      console.warn("[default-model] could not read model source", source, error instanceof Error ? error.message : error)
      return { source, options: [], failed: true }
    }
  }))
  return {
    options: results.flatMap((result) => result.options).sort((left, right) =>
      SOURCE_ORDER.indexOf(left.source) - SOURCE_ORDER.indexOf(right.source)
      || left.providerName.localeCompare(right.providerName)
      || left.modelName.localeCompare(right.modelName)),
    unavailableSources: results.flatMap((result) => result.failed ? [result.source] : []),
  }
}

export function checkDefaultModelChoice(choice: DefaultModelChoice, options: DefaultModelOptions): "ok" | "unknown_model" | "source_unavailable" {
  if (options.options.some((option) => sameDefaultModel(option, choice))) return "ok"
  const source: DefaultModelSource = choice.providerId === OPENWORK_MODELS_PROVIDER_ID ? "openwork" : isGatewayProviderId(choice.providerId) ? "gateway" : "provider"
  return options.unavailableSources.includes(source) ? "source_unavailable" : "unknown_model"
}

export async function listDefaultModelSettings(organizationId: OrganizationId): Promise<Omit<DefaultModelSettings, "canEdit">> {
  const [rows, teams] = await Promise.all([
    db.$primary.select().from(OrgDefaultModelTable).where(eq(OrgDefaultModelTable.organizationId, organizationId)),
    db.$primary.select({ id: TeamTable.id, name: TeamTable.name }).from(TeamTable).where(eq(TeamTable.organizationId, organizationId)).orderBy(asc(TeamTable.name)),
  ])
  const membershipRows = teams.length > 0
    ? await db.$primary
      .select({ teamId: TeamMemberTable.teamId, memberId: TeamMemberTable.orgMembershipId })
      .from(TeamMemberTable)
      .where(inArray(TeamMemberTable.teamId, teams.map((team) => team.id)))
    : []
  const memberships = membershipRows.flatMap((row) => row.memberId ? [{ teamId: row.teamId, memberId: row.memberId }] : [])
  const everyone = rows.find((row) => row.scopeKey === DEFAULT_MODEL_EVERYONE_SCOPE)
  const byTeam = new Map(rows.flatMap((row) => row.teamId ? [[row.teamId, choiceOf(row)] as const] : []))
  const teamModels = teams.map((team) => ({ teamId: team.id, model: byTeam.get(team.id) ?? null }))
  const conflicts = countDefaultModelConflicts({ teams: teamModels, memberships })
  return {
    everyone: everyone ? choiceOf(everyone) : null,
    ...(everyone?.locked ? { locked: true } : {}),
    teams: teams.map((team) => ({
      teamId: team.id,
      name: team.name,
      memberCount: memberships.filter((membership) => membership.teamId === team.id).length,
      model: byTeam.get(team.id) ?? null,
      conflictingMemberCount: conflicts.get(team.id) ?? 0,
    })),
  }
}

export async function findOrganizationTeamForDefaultModel(organizationId: OrganizationId, teamId: TeamId) {
  const [team] = await db
    .select({ id: TeamTable.id, name: TeamTable.name })
    .from(TeamTable)
    .where(and(eq(TeamTable.organizationId, organizationId), eq(TeamTable.id, teamId)))
    .limit(1)
  if (!team) return null
  const [members] = await db.select({ total: count(TeamMemberTable.orgMembershipId) }).from(TeamMemberTable).where(eq(TeamMemberTable.teamId, team.id))
  return { ...team, memberCount: Number(members?.total ?? 0) }
}

export async function saveDefaultModel(input: {
  organizationId: OrganizationId
  teamId: TeamId | null
  model: DefaultModelChoice | null
  updatedByOrgMemberId: MemberId
  locked?: boolean
  capture?: AuditChangeCapture | null
  id?: DenTypeId<"orgDefaultModel">
}): Promise<void> {
  const scopeKey = input.teamId ?? DEFAULT_MODEL_EVERYONE_SCOPE
  const now = new Date()
  await db.transaction(async (tx) => {
    const scope = and(eq(OrgDefaultModelTable.organizationId, input.organizationId), eq(OrgDefaultModelTable.scopeKey, scopeKey))
    const [existing] = await tx.select().from(OrgDefaultModelTable).where(scope).limit(1).for("update")
    if (input.capture) {
      const { appendAuditChanges } = await import("./audit/request-capture.js")
      const snapshot = (choice: DefaultModelChoice, locked: boolean) => ({
        providerId: choice.providerId, modelId: auditText(choice.modelId), locked,
      })
      const event = auditChangeEvent({
        action: "default_model.changed",
        resources: input.teamId ? [targetResource("team", input.teamId), organizationParent(input.organizationId)] : [targetResource("organization", input.organizationId)],
        before: existing ? snapshot(existing, existing.locked) : null,
        after: input.model ? snapshot(input.model, !input.teamId && (input.locked ?? existing?.locked ?? false)) : null,
      })
      if (event) await appendAuditChanges(tx, input.capture, [event])
    }
    if (!input.model) {
      if (existing) await tx.delete(OrgDefaultModelTable).where(eq(OrgDefaultModelTable.id, existing.id))
      return
    }
    if (existing) {
      await tx
        .update(OrgDefaultModelTable)
        .set({ providerId: input.model.providerId, modelId: input.model.modelId, updatedByOrgMemberId: input.updatedByOrgMemberId,
          ...(!input.teamId && input.locked !== undefined ? { locked: input.locked } : {}), updatedAt: now })
        .where(eq(OrgDefaultModelTable.id, existing.id))
      return
    }
    await tx.insert(OrgDefaultModelTable).values({
      id: input.id ?? createDenTypeId("orgDefaultModel"),
      organizationId: input.organizationId,
      teamId: input.teamId,
      scopeKey,
      providerId: input.model.providerId,
      modelId: input.model.modelId,
      locked: !input.teamId && input.locked === true,
      updatedByOrgMemberId: input.updatedByOrgMemberId,
      createdAt: now,
      updatedAt: now,
    })
  })
}

export async function deleteTeamDefaultModel(database: Database, teamId: TeamId): Promise<void> {
  await database.delete(OrgDefaultModelTable).where(eq(OrgDefaultModelTable.teamId, teamId))
}

export async function deleteOrganizationDefaultModels(database: Database, organizationId: OrganizationId): Promise<void> {
  await database.delete(MemberChatModelTable).where(eq(MemberChatModelTable.organizationId, organizationId))
  await database.delete(OrgDefaultModelTable).where(eq(OrgDefaultModelTable.organizationId, organizationId))
}

export async function memberModelReference(
  input: {
    organizationId: OrganizationId
    memberId: MemberId
    teamIds: TeamId[]
    verifiedActiveMember?: boolean
  },
  choice: DefaultModelChoice,
): Promise<{ providerID: string; modelID: string } | null> {
  if (isGatewayProviderId(choice.providerId)) {
    if (gatewayManagementUnavailable()) return null
    const [provider] = await db
      .select()
      .from(GatewayProviderTable)
      .where(and(eq(GatewayProviderTable.id, choice.providerId), eq(GatewayProviderTable.organization_id, input.organizationId)))
      .limit(1)
    if (!provider || provider.status !== "active") return null
    return resolveGatewayMemberDefaultModel({
      provider,
      memberId: input.memberId,
      teamIds: input.teamIds,
      modelId: choice.modelId,
      verifiedActiveMember: input.verifiedActiveMember,
    })
  }

  const access = await listAccessibleLlmProviderAccess({ organizationId: input.organizationId, currentMemberId: input.memberId, teamIds: input.teamIds })
  const accessible = [...new Set(access.map((entry) => entry.llmProviderId))]
  if (accessible.length === 0) return null
  if (choice.providerId === OPENWORK_MODELS_PROVIDER_ID) {
    if (!Object.entries(INFERENCE_MODEL_ALIASES).some(([id, model]) => id === choice.modelId && model.enabled)) return null
    if (!await organizationAllowsManagedModels(input.organizationId)) return null
    const [openwork] = await db
      .select({ id: LlmProviderTable.id })
      .from(LlmProviderTable)
      .where(and(eq(LlmProviderTable.organizationId, input.organizationId), eq(LlmProviderTable.source, "openwork"), inArray(LlmProviderTable.id, accessible)))
      .limit(1)
    return openwork ? { providerID: OPENWORK_MODELS_PROVIDER_ID, modelID: choice.modelId } : null
  }
  if (!isLlmProviderId(choice.providerId) || !accessible.includes(choice.providerId)) return null
  const [model] = await db
    .select({ id: LlmProviderModelTable.modelId })
    .from(LlmProviderModelTable)
    .where(and(eq(LlmProviderModelTable.llmProviderId, choice.providerId), eq(LlmProviderModelTable.modelId, choice.modelId)))
    .limit(1)
  return model ? { providerID: choice.providerId, modelID: model.id } : null
}

export async function readDefaultModelForMember(input: {
  organizationId: OrganizationId
  memberId: MemberId
  teams?: readonly { id: TeamId; name: string }[]
  verifiedActiveMember?: boolean
}): Promise<DesktopDefaultModel | null> {
  const rows = await db.select().from(OrgDefaultModelTable).where(eq(OrgDefaultModelTable.organizationId, input.organizationId))
  if (rows.length === 0) return null
  const teams = input.teams ?? await listTeamsForMember({
    organizationId: input.organizationId,
    memberId: input.memberId,
  })
  const everyone = rows.find((row) => row.scopeKey === DEFAULT_MODEL_EVERYONE_SCOPE)
  const resolved = resolveDefaultModel({
    everyone: everyone ? choiceOf(everyone) : null,
    teams: teams.map((team) => {
      const row = rows.find((entry) => entry.teamId === team.id)
      return { name: team.name, model: row ? choiceOf(row) : null }
    }),
  })
  if (!resolved) return null
  const member = {
    organizationId: input.organizationId,
    memberId: input.memberId,
    teamIds: teams.map((team) => team.id),
    verifiedActiveMember: input.verifiedActiveMember,
  }
  const reference = await memberModelReference(member, resolved.model)
  if (!reference && resolved.from.kind === "team" && everyone && !sameDefaultModel(everyone, resolved.model)) {
    const fallback = await memberModelReference(member, choiceOf(everyone))
    return fallback ? { ...fallback, source: "organization" } : null
  }
  if (!reference) return null
  return resolved.from.kind === "team"
    ? { ...reference, source: "team", teamName: resolved.from.teamName }
    : { ...reference, source: "organization" }
}

export async function readPersonalChatModel(organizationId: OrganizationId, memberId: MemberId) {
  const [row] = await db.$primary.select().from(MemberChatModelTable).where(and(
    eq(MemberChatModelTable.organizationId, organizationId), eq(MemberChatModelTable.memberId, memberId),
  )).limit(1)
  return row ? choiceOf(row) : null
}

export async function readChatModelPolicy(actor: PreferenceActor) {
  const member = await preferenceMember(actor)
  const organizationId = normalizeDenTypeId("organization", member.organizationId)
  const memberId = normalizeDenTypeId("member", member.memberId)
  const teams = member.teams.map(team => ({ ...team, id: normalizeDenTypeId("team", team.id) }))
  const [rows, personal, rules] = await Promise.all([
    db.$primary.select().from(OrgDefaultModelTable).where(eq(OrgDefaultModelTable.organizationId, organizationId)),
    readPersonalChatModel(organizationId, memberId),
    preferencesEnabled(actor).then(enabled => enabled ? readRules(organizationId) : []),
  ])
  const everyone = rows.find(row => row.scopeKey === DEFAULT_MODEL_EVERYONE_SCOPE)
  const byTeam = new Map(rows.flatMap(row => row.teamId ? [[row.teamId, choiceOf(row)] as const] : []))
  const policy = chatModelPolicy({
    personal, everyone: everyone ? choiceOf(everyone) : null, locked: Boolean(everyone?.locked), rules,
    teams: teams.map(team => ({ ...team, model: byTeam.get(team.id) ?? null })),
  })
  return { ...policy, personal, member: { ...member, memberId, organizationId, teams }, async checkSpend(choice: ChatModelCandidate) {
    if (!choice.ordered) return true
    const { preferenceSpend } = await import("./model-preferences/spend.js")
    return (await preferenceSpend(member, choice.model.providerId)).state === "ok"
  } }
}

type ChatPolicy = Awaited<ReturnType<typeof readChatModelPolicy>>

async function memberChoiceReader({ member }: ChatPolicy, choices: DefaultModelChoice[]) {
  const { organizationId, memberId } = member
  const gateway = choices.filter(choice => isGatewayProviderId(choice.providerId))
  const providers = gateway.length && !gatewayManagementUnavailable()
    ? await readGatewayPreferenceProviders({ organizationId, memberId, userId: member.userId }, gateway) : []
  const teamIds = member.teams.map(team => team.id)
  return async (choice: DefaultModelChoice) => {
    if (choice.providerId === OPENWORK_MODELS_PROVIDER_ID && choice.modelId === CLOUD_FREE_MODEL_ID) {
      const access = await getMemberInferenceAccess({ organizationId, memberId, userId: normalizeDenTypeId("user", member.userId) })
      // A spent allowance pauses inference, not the member's choice of Free.
      return access.kind === "free" || access.kind === "exhausted"
        ? { providerID: choice.providerId, modelID: choice.modelId, problem: undefined } : null
    }
    if (isGatewayProviderId(choice.providerId)) {
      const provider = providers.find(({ summary }) => summary.id === choice.providerId)?.summary
      if (!provider || !gatewayPreferenceSupports(provider.providerConfig, true)) return null
      const matches = provider.models.filter(model => model.id === choice.modelId ||
        (!model.modelProfile && model.upstreamModelId === choice.modelId))
        .sort((a, b) => Number(!!a.problem) - Number(!!b.problem) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      const match = matches[0]
      return match ? { providerID: choice.providerId, modelID: match.id, problem: match.problem } : null
    }
    const ref = await memberModelReference({ organizationId, memberId, teamIds, verifiedActiveMember: true }, choice)
    return ref && { ...ref, problem: undefined }
  }
}

export async function updatePersonalChatModel(actor: PreferenceActor & { organizationId: OrganizationId; memberId: MemberId }, model: DefaultModelChoice | null) {
  const policy = await readChatModelPolicy(actor)
  if (policy.locked) return "locked"
  if (model) {
    const lookup = await memberChoiceReader(policy, [model])
    const reference = await lookup(model)
    if (!reference || reference.problem || reference.modelID !== model.modelId) return "unknown_model"
  }
  const { organizationId, memberId, userId } = actor
  return db.transaction(async tx => {
    const [member] = await tx.select({ id: MemberTable.id }).from(MemberTable).where(and(
      eq(MemberTable.organizationId, organizationId), eq(MemberTable.id, memberId),
      eq(MemberTable.userId, normalizeDenTypeId("user", userId)), isNull(MemberTable.removedAt), isNotNull(MemberTable.joinedAt),
    )).for("share")
    if (!member) return "forbidden"
    const [everyone] = await tx.select({ locked: OrgDefaultModelTable.locked }).from(OrgDefaultModelTable).where(and(
      eq(OrgDefaultModelTable.organizationId, organizationId), eq(OrgDefaultModelTable.scopeKey, DEFAULT_MODEL_EVERYONE_SCOPE),
    )).for("share")
    if (everyone?.locked) return "locked"
    if (model) {
      await tx.insert(MemberChatModelTable).values({ organizationId, memberId, ...model })
        .onDuplicateKeyUpdate({ set: { ...model, updatedAt: new Date() } })
    } else {
      await tx.delete(MemberChatModelTable).where(and(
        eq(MemberChatModelTable.organizationId, organizationId), eq(MemberChatModelTable.memberId, memberId),
      ))
    }
    return "saved"
  })
}

export async function desktopChatDefaults(actor: PreferenceActor): Promise<Pick<DesktopConfig, "defaultModel" | "chatModelDefaults">> {
  const policy = await readChatModelPolicy(actor)
  const lookup = await memberChoiceReader(policy, policy.candidates.map(candidate => candidate.model))
  const settings: NonNullable<DesktopConfig["chatModelDefaults"]> = { locked: policy.locked, personal: policy.personal }
  for (const choice of policy.candidates) {
    const match = await lookup(choice.model)
    if (!match || (!policy.locked && match.problem)) {
      settings.skipped ??= choice.source
      continue
    }
    if (!await policy.checkSpend(choice)) return { chatModelDefaults: { ...settings, unavailable: true } }
    return {
      defaultModel: { providerID: match.providerID, modelID: match.modelID, source: choice.source, teamName: choice.teamName },
      chatModelDefaults: settings,
    }
  }
  return { chatModelDefaults: { ...settings, ...(policy.locked ? { unavailable: true } : {}) } }
}

export async function desktopConfigDefaultModel(
  input: Parameters<typeof readDefaultModelForMember>[0] & { userId: string },
  read: typeof readDefaultModelForMember = readDefaultModelForMember,
  resolve: typeof resolveExperiencePreference = resolveExperiencePreference,
): Promise<DesktopDefaultModel | null> {
  try {
    const { userId, ...legacyInput } = input
    const { organizationId, memberId } = legacyInput
    const preference = await resolve({ organizationId, memberId, userId }, "desktop")
    if (preference !== null) {
      if (gatewayManagementUnavailable()) return null
      const { model, choice, source, teamName } = preference
      return {
        providerID: choice.providerId,
        modelID: model,
        source,
        ...(teamName === undefined ? {} : { teamName }),
      }
    }
    return await read(legacyInput)
  } catch (error) {
    console.warn("[default-model] could not resolve a member's default model", error instanceof Error ? error.message : error)
    return null
  }
}
