import { createHash } from "node:crypto"
import { and, eq, inArray, isNotNull, isNull } from "@openwork-ee/den-db/drizzle"
import {
  AuthUserTable, AutomationRevisionTable, AutomationShareTable, AutomationTable, ConfigBlobAliasTable,
  LlmProviderTable, MemberTable, TeamMemberTable, TeamTable,
} from "@openwork-ee/den-db/schema"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { automationModelSchema, automationScheduleSchema, automationWorkspaceIdSchema, type CreateAutomationDefinition } from "@openwork/types/automations"
import { configRefSchema, parseConfigRef, type ConfigRef } from "@openwork/types/den/config-blobs"
import { z } from "zod"
import { resolveAutomationModelAccess } from "../../automations/authority.js"
import { automationTargetAllowed } from "../../automations/organization-availability.js"
import { automationService } from "../../automations/service.js"
import { resolvePermissionsForMember } from "../../permissions/resolve.js"
import { isDuplicateEntry } from "../../routes/org/declarative.js"
import { ConfigCreateSkipped, defineConfigArea, type ConfigAreaContext, type ConfigItem } from "../area.js"
import { ConfigApplyError } from "./route-support.js"

export const AUTOMATIONS_AREA = "members.automations"
export const AUTOMATION_ALREADY_IMPORTED = "Already imported. The destination copy is left unchanged."
const MISSING_OWNER = "The owner is not an active member with the same email. Import again after they join."
const MISSING_MODEL = "The provider or model is not available to this owner. Import again once the provider and model access are available."
const MISSING_SHARE = "A shared member has not joined or no longer has the same email. Import again after they join."
const MISSING_TEAM = "A shared team is missing. Import again after the matching team is available."
const WIDER_TEAM = "The destination team has extra members or an unverified roster. Review the team before re-importing."
const ORG_WIDE_PERMISSION_REQUIRED = "Shared with everyone. You need the Share with everyone permission to import this Automation."
const ORG_WIDE_REVIEW_WARNING = "Everyone in this organization will be able to read this prompt. Leave this item out of the change to skip importing it."
const DESKTOP_DISABLED = "Desktop Automations are disabled here. Import again after they are enabled."
const unsupportedCodeSchema = z.enum(["archived", "personal_agent", "saved_script", "event_trigger", "owner", "definition", "cloud", "provider"])
const UNSUPPORTED = {
  archived: "Archived Automations are not imported.",
  personal_agent: "Personal-agent routines are not imported; their agent and permissions do not travel.",
  saved_script: "Pinned Workflow Automations are not imported; their saved version does not travel.",
  event_trigger: "Calendar and event Automations are not imported; their trigger connections do not travel.",
  owner: "The source Automation has no active owner.",
  definition: "This Automation cannot be imported because its exported definition is incomplete or unsupported.",
  cloud: "Cloud Automations are not imported.",
  provider: "Desktop-local providers and AI Gateway model aliases are not imported.",
} satisfies Record<z.infer<typeof unsupportedCodeSchema>, string>

const definitionFields = {
  instructions: z.string().min(1).max(100_000),
  schedule: automationScheduleSchema,
  modelId: automationModelSchema.shape.modelId,
  modelVariant: automationModelSchema.shape.variant,
  executionTarget: z.literal("desktop"),
  workspaceId: automationWorkspaceIdSchema.nullable(),
  orgWide: z.boolean(),
}
const symbols = z.literal("openwork")
const definitionSchema = z.object({
  ...definitionFields,
  owner: configRefSchema,
  provider: z.union([symbols, configRefSchema]),
  members: z.array(configRefSchema),
  teams: z.array(configRefSchema),
  teamRosters: z.record(z.string(), z.array(z.string().regex(/^[a-f0-9]{64}$/))).optional(),
}).strict()
const skippedSchema = z.object({ unsupported: unsupportedCodeSchema }).strict()
const specSchema = z.union([definitionSchema, skippedSchema])
const resolvedRef = configRefSchema.extend({ id: z.string() })
const resolvedSchema = definitionSchema.extend({
  owner: resolvedRef, provider: z.union([symbols, resolvedRef]), members: z.array(resolvedRef), teams: z.array(resolvedRef),
})

function emailRef(email: string): ConfigRef { return { $ref: `people/${email.trim().toLowerCase()}` } }
function referenceEmail(ref: string): string | null {
  const parsed = parseConfigRef(ref)
  return parsed?.area === "people" && z.email().safeParse(parsed.target).success ? parsed.target.trim().toLowerCase() : null
}

export function automationAliasNamespace(source: Pick<NonNullable<ConfigAreaContext["importSource"]>, "instanceId" | "organizationId">) {
  return `automation:${createHash("sha256").update(JSON.stringify([source.instanceId, source.organizationId])).digest("hex")}`
}

function aliasWhere(ctx: ConfigAreaContext, source: NonNullable<ConfigAreaContext["importSource"]>) {
  return and(
    eq(ConfigBlobAliasTable.organizationId, normalizeDenTypeId("organization", ctx.organizationId)),
    eq(ConfigBlobAliasTable.area, AUTOMATIONS_AREA),
    eq(ConfigBlobAliasTable.sourceInstanceId, automationAliasNamespace(source)),
  )
}

export async function importedAutomationIds(ctx: ConfigAreaContext): Promise<Set<string>> {
  if (!ctx.importSource) return new Set()
  const rows = await ctx.db.$primary.select({ sourceId: ConfigBlobAliasTable.sourceId }).from(ConfigBlobAliasTable).where(aliasWhere(ctx, ctx.importSource))
  return new Set(rows.map((row) => row.sourceId))
}

async function existingAlias(ctx: ConfigAreaContext, source: NonNullable<ConfigAreaContext["importSource"]>, sourceId: string) {
  const [row] = await ctx.db.$primary.select({ localId: ConfigBlobAliasTable.localId }).from(ConfigBlobAliasTable)
    .where(and(aliasWhere(ctx, source), eq(ConfigBlobAliasTable.sourceId, sourceId))).limit(1)
  return row?.localId
}

type Transaction = Parameters<Parameters<ConfigAreaContext["db"]["transaction"]>[0]>[0]
type TeamId = typeof TeamTable.$inferSelect.id
const digest = (value: string) => createHash("sha256").update(value).digest("hex")

async function readTeamRosters(ctx: ConfigAreaContext, ids: TeamId[], tx?: Transaction) {
  const result = new Map<TeamId, string[]>()
  if (ids.length === 0) return result
  const orgId = normalizeDenTypeId("organization", ctx.organizationId)
  const query = (tx ?? ctx.db.$primary).select({ id: TeamMemberTable.teamId, email: AuthUserTable.email }).from(TeamMemberTable)
    .innerJoin(MemberTable, and(eq(TeamMemberTable.orgMembershipId, MemberTable.id), eq(MemberTable.organizationId, orgId), isNull(MemberTable.removedAt)))
    .innerJoin(AuthUserTable, eq(MemberTable.userId, AuthUserTable.id))
    .where(inArray(TeamMemberTable.teamId, ids))
  for (const { id, email } of tx ? await query.for("share") : await query) {
    const fingerprint = digest(email.trim().toLowerCase())
    const entries = result.get(id)
    if (entries) entries.push(fingerprint)
    else result.set(id, [fingerprint])
  }
  for (const roster of result.values()) roster.sort()
  return result
}

async function safeTeamShare(ctx: ConfigAreaContext, id: string, ref: string, rosters?: Record<string, string[]>, tx?: Transaction, newlyCreated = false) {
  const parsed = parseConfigRef(ref)
  const source = rosters?.[digest(ref)]
  if (parsed?.area !== "members.teams" || !source) return null
  const query = (tx ?? ctx.db.$primary).select({ id: TeamTable.id, key: TeamTable.externalKey }).from(TeamTable).where(and(
    eq(TeamTable.organizationId, normalizeDenTypeId("organization", ctx.organizationId)), eq(TeamTable.id, normalizeDenTypeId("team", id)),
  )).limit(1)
  const [team] = tx ? await query.for("share") : await query
  if (!team) return null
  const allowed = new Set(source)
  const destination = (await readTeamRosters(ctx, [team.id], tx)).get(team.id) ?? []
  if (!newlyCreated && destination.length === 0 && source.length > 0) return null
  return destination.every((person) => allowed.has(person)) ? team.id : null
}

async function activePerson(ctx: ConfigAreaContext, id: string, ref: string, tx?: Transaction) {
  const email = referenceEmail(ref)
  if (!email) return null
  const query = (tx ?? ctx.db.$primary).select({ id: MemberTable.id, userId: AuthUserTable.id, email: AuthUserTable.email })
    .from(MemberTable).innerJoin(AuthUserTable, eq(MemberTable.userId, AuthUserTable.id)).where(and(
      eq(MemberTable.organizationId, normalizeDenTypeId("organization", ctx.organizationId)),
      eq(MemberTable.id, normalizeDenTypeId("member", id)), isNull(MemberTable.removedAt), isNotNull(MemberTable.joinedAt),
    )).limit(1)
  const [row] = tx ? await query.for("share") : await query
  return row?.email.trim().toLowerCase() === email ? row : null
}

async function readItems(ctx: ConfigAreaContext, ids?: string[]): Promise<ConfigItem[]> {
  const orgId = normalizeDenTypeId("organization", ctx.organizationId)
  const wanted = ids?.flatMap((id) => {
    try { return [normalizeDenTypeId("automation", id)] } catch { return [] }
  })
  if (wanted?.length === 0) return []
  const rows = await ctx.db.select({ automation: AutomationTable, revision: AutomationRevisionTable }).from(AutomationTable)
    .leftJoin(AutomationRevisionTable, and(eq(AutomationRevisionTable.id, AutomationTable.current_revision_id), eq(AutomationRevisionTable.automation_id, AutomationTable.id)))
    .where(and(eq(AutomationTable.organization_id, orgId), wanted ? inArray(AutomationTable.id, wanted) : undefined))
  if (rows.length === 0) return []
  const [people, teams, providers, shares] = await Promise.all([
    ctx.db.select({ id: MemberTable.id, email: AuthUserTable.email }).from(MemberTable)
      .innerJoin(AuthUserTable, eq(MemberTable.userId, AuthUserTable.id))
      .where(and(eq(MemberTable.organizationId, orgId), isNull(MemberTable.removedAt), isNotNull(MemberTable.joinedAt))),
    ctx.db.select({ id: TeamTable.id, key: TeamTable.externalKey, name: TeamTable.name }).from(TeamTable).where(eq(TeamTable.organizationId, orgId)),
    ctx.db.select({ id: LlmProviderTable.id, key: LlmProviderTable.externalKey, providerId: LlmProviderTable.providerId, name: LlmProviderTable.name }).from(LlmProviderTable).where(eq(LlmProviderTable.organizationId, orgId)),
    ctx.db.select().from(AutomationShareTable).where(and(eq(AutomationShareTable.organization_id, orgId), wanted ? inArray(AutomationShareTable.automation_id, wanted) : undefined)),
  ])
  const emails = new Map<string, string>(people.map(({ id, email }) => [id, email]))
  const teamKeys = new Map<string, string>(teams.map(({ id, key }) => [id, key ?? id]))
  const teamNames = new Map<string, string>(teams.map(({ id, name }) => [id, name]))
  const providerById = new Map<string, (typeof providers)[number]>(providers.map((provider) => [provider.id, provider]))
  const providersByType = new Map<string, number>()
  for (const provider of providers) providersByType.set(provider.providerId, (providersByType.get(provider.providerId) ?? 0) + 1)
  const sharedTeamIds = [...new Set(shares.flatMap((share) => share.team_id ? [share.team_id] : []))]
  const rosters = await readTeamRosters(ctx, sharedTeamIds)
  const byAutomation = new Map<string, typeof shares>()
  for (const grant of shares) {
    const list = byAutomation.get(grant.automation_id)
    if (list) list.push(grant)
    else byAutomation.set(grant.automation_id, [grant])
  }
  return rows.map(({ automation, revision }) => {
    const base = { id: automation.id, name: automation.name }
    const skip = (unsupported: keyof typeof UNSUPPORTED) => ({ ...base, spec: { unsupported } })
    if (automation.state === "archived") return skip("archived")
    if (automation.agent_id || revision?.agent_revision_id) return skip("personal_agent")
    if (!revision) return skip("definition")
    if (revision.action?.kind === "saved_script") return skip("saved_script")
    if (revision.schedule_kind === "calendar" || revision.schedule_kind === "event") return skip("event_trigger")
    if (revision.execution_target !== "desktop") return skip("cloud")
    const email = emails.get(automation.owner_member_id)
    if (!email) return skip("owner")
    const grants = byAutomation.get(automation.id) ?? []
    const model = revision.action?.model ?? { providerId: revision.provider_id, modelId: revision.model_id, variant: revision.model_variant }
    if (revision.action && (model.providerId !== revision.provider_id || model.modelId !== revision.model_id || (model.variant ?? null) !== revision.model_variant)) return skip("definition")
    const byok = providerById.get(model.providerId)
    const provider = symbols.safeParse(model.providerId).success ? model.providerId
      : model.providerId.startsWith("lpr_") ? { $ref: `ai-gateway.byok/${model.providerId}`,
        ...(byok ? { name: byok.name, fallbackKeys: [
          ...(byok.key ? [byok.key] : []), ...(providersByType.get(byok.providerId) === 1 ? [`provider-key:${byok.providerId}`] : []),
        ] } : {}) }
      : null
    if (!provider) return skip("provider")
    const spec = definitionSchema.safeParse({
      owner: emailRef(email), provider,
      instructions: revision.action?.instructions ?? revision.instructions,
      schedule: revision.schedule_config, modelId: model.modelId, modelVariant: model.variant ?? null,
      executionTarget: revision.execution_target, workspaceId: revision.workspace_id,
      orgWide: grants.some((grant) => grant.org_wide && !grant.org_membership_id && !grant.team_id),
      members: grants.flatMap((grant) => {
        if (!grant.org_membership_id) return []
        const email = emails.get(grant.org_membership_id)
        return [email ? emailRef(email) : { $ref: `people/${grant.org_membership_id}` }]
      }),
      teams: grants.flatMap((grant) => grant.team_id ? [{ $ref: `members.teams/${teamKeys.get(grant.team_id) ?? grant.team_id}`, name: teamNames.get(grant.team_id) }] : []),
      ...(grants.some((grant) => grant.team_id) ? { teamRosters: Object.fromEntries(grants.flatMap((grant) => grant.team_id
        ? [[digest(`members.teams/${teamKeys.get(grant.team_id) ?? grant.team_id}`), rosters.get(grant.team_id) ?? []]] : [])) } : {}),
    })
    return spec.success ? { ...base, spec: spec.data } : skip("definition")
  })
}

function validAutomationId(id: string | undefined): boolean {
  try { return Boolean(id && normalizeDenTypeId("automation", id) === id) } catch { return false }
}

function providerId(spec: z.infer<typeof resolvedSchema>): string | null {
  if (typeof spec.provider === "string") return spec.provider
  const area = parseConfigRef(spec.provider.$ref)?.area
  if (area === "ai-gateway.byok" && spec.provider.id.startsWith("lpr_")) return spec.provider.id
  return null
}

async function lockedProvider(ctx: ConfigAreaContext, tx: Transaction, id: string) {
  const orgId = normalizeDenTypeId("organization", ctx.organizationId)
  if (id.startsWith("lpr_")) return (await tx.select({ id: LlmProviderTable.id }).from(LlmProviderTable).where(and(
    eq(LlmProviderTable.id, normalizeDenTypeId("llmProvider", id)), eq(LlmProviderTable.organizationId, orgId),
  )).limit(1).for("share")).length > 0
  return symbols.safeParse(id).success
}

async function canShareWithEveryone(ctx: ConfigAreaContext, database?: Transaction) {
  const permissions = await resolvePermissionsForMember({
    organizationId: normalizeDenTypeId("organization", ctx.organizationId),
    memberId: normalizeDenTypeId("member", ctx.actor.memberId),
    database,
  })
  return permissions.has("sharing.share_org_wide")
}

function canUseModel(ctx: ConfigAreaContext, ownerMemberId: string, providerId: string, modelId: string) {
  return resolveAutomationModelAccess({ organizationId: ctx.organizationId, ownerMemberId, providerId, modelId, executionTarget: "desktop" })
    .then(({ ok }) => ok)
}

export const membersAutomationsArea = defineConfigArea({
  key: AUTOMATIONS_AREA,
  label: "Automations",
  path: ["Members", "Automations"],
  specVersion: 1,
  specSchema,
  dependsOn: ["members.people", "members.teams", "ai-gateway.byok"],
  deployments: ["cloud", "self_hosted"],
  viewPermission: "sharing.manage_all",
  managePermission: "sharing.manage_all",
  tables: ["automation", "automation_revision", "automation_share"],
  naturalKeys: [],
  identityOnly: () => true,
  createOnly: true,
  ownsImportAlias: true,
  checksOwnRefs: true,
  secretFields: [],
  containsConfidentialContent: true,
  derivedFields: ["instructions", "teamRosters"],
  transactional: true,
  exportItems: (ctx) => readItems(ctx),
  readItems,

  async preflight(ctx, op, { refs }) {
    if (op.kind !== "create") return null
    const unsupported = skippedSchema.safeParse(op.item.spec)
    if (unsupported.success) return { skip: UNSUPPORTED[unsupported.data.unsupported] }
    const parsed = definitionSchema.safeParse(op.item.spec)
    if (!parsed.success) return { block: "This Automation definition is unreadable. Export a fresh file and try again." }
    const spec = parsed.data
    if (!ctx.importSource || !validAutomationId(op.item.sourceId)) return { block: "Missing export metadata for this Automation. Export a fresh file and try again." }
    if (spec.schedule.kind === "calendar" || spec.schedule.kind === "event") return { skip: UNSUPPORTED.event_trigger }
    if (!await automationTargetAllowed(ctx.organizationId, "desktop")) return { skip: DESKTOP_DISABLED }
    if (spec.orgWide && !await canShareWithEveryone(ctx)) return { skip: ORG_WIDE_PERMISSION_REQUIRED }
    const owner = refs?.find((ref) => ref.path === "owner")
    const ownerRow = owner?.resolution === "target" && owner.id && await activePerson(ctx, owner.id, spec.owner.$ref)
    if (!ownerRow) return { skip: MISSING_OWNER }
    const provider = refs?.find((ref) => ref.path === "provider")
    if (provider && provider.resolution !== "target" && provider.resolution !== "planned") return { skip: MISSING_MODEL }
    const id = typeof spec.provider === "string" ? spec.provider : provider?.id
    if (id && !await canUseModel(ctx, ownerRow.id, id, spec.modelId)) return { skip: MISSING_MODEL }
    for (const ref of refs ?? []) {
      if (ref.path.startsWith("members[")) {
        if (!ref.id || ref.resolution !== "target" || !await activePerson(ctx, ref.id, ref.ref)) {
          return { skip: MISSING_SHARE }
        }
      }
      if (ref.path.startsWith("teams[")) {
        if (ref.resolution !== "target" && ref.resolution !== "planned") return { skip: MISSING_TEAM }
        if (parseConfigRef(ref.ref)?.area !== "members.teams" || !spec.teamRosters?.[digest(ref.ref)]
          || (ref.resolution === "target" && (!ref.id || !await safeTeamShare(ctx, ref.id, ref.ref, spec.teamRosters)))) {
          return { skip: WIDER_TEAM }
        }
      }
    }
    return { warnings: [
      "Imports paused with no next run.",
      ...(spec.orgWide ? [ORG_WIDE_REVIEW_WARNING] : []),
      ...(spec.schedule.kind === "once" && spec.schedule.at <= Date.now() ? ["Past date. Reschedule to run."] : []),
    ] }
  },

  async apply(ctx, op) {
    if (op.kind !== "create") return { localId: op.targetId, steps: [] }
    const source = ctx.importSource
    const sourceId = op.item.sourceId
    if (!source?.changeRequestId || !sourceId || !validAutomationId(sourceId)) throw new ConfigApplyError("automation_source_required", "Missing export metadata for this Automation. Export a fresh file and try again.", 400)
    const parsed = resolvedSchema.safeParse(op.item.spec)
    if (!parsed.success) throw new ConfigApplyError("invalid_automation_spec", "This Automation definition or reference is unreadable.", 400)
    const spec = parsed.data
    const provider = providerId(spec)
    if (!provider) throw new ConfigCreateSkipped(MISSING_MODEL)
    const changeRequestId = normalizeDenTypeId("configChangeRequest", source.changeRequestId)
    const organization_id = normalizeDenTypeId("organization", ctx.organizationId)
    try {
      if (await existingAlias(ctx, source, sourceId)) throw new ConfigCreateSkipped(AUTOMATION_ALREADY_IMPORTED)
      return await ctx.db.transaction(async (tx) => {
        if (spec.orgWide && !await canShareWithEveryone(ctx, tx)) throw new ConfigCreateSkipped(ORG_WIDE_PERMISSION_REQUIRED)
        const owner = await activePerson(ctx, spec.owner.id, spec.owner.$ref, tx)
        if (!owner) throw new ConfigCreateSkipped(MISSING_OWNER)
        if (!await lockedProvider(ctx, tx, provider)) throw new ConfigCreateSkipped(MISSING_MODEL)
        if (spec.schedule.kind === "calendar" || spec.schedule.kind === "event") {
          throw new ConfigApplyError("automation_not_portable", "This Automation definition cannot be imported.", 400)
        }
        const model = { providerId: provider, modelId: spec.modelId, variant: spec.modelVariant ?? null }
        const common = { name: op.item.name.trim(), schedule: spec.schedule }
        if (!common.name || common.name.length > 120) throw new ConfigApplyError("invalid_automation_name", "The Automation name must be 1 to 120 characters.", 400)
        const definition: CreateAutomationDefinition = { ...common, model, instructions: spec.instructions, workspaceId: spec.workspaceId }
        const members = new Set<typeof MemberTable.$inferSelect.id>()
        const teams = new Set<typeof TeamTable.$inferSelect.id>()
        for (const ref of spec.members) {
          const member = await activePerson(ctx, ref.id, ref.$ref, tx)
          if (!member) throw new ConfigCreateSkipped(MISSING_SHARE)
          if (member.id !== owner.id) members.add(member.id)
        }
        for (const [index, ref] of spec.teams.entries()) {
          const newlyCreated = op.newlyCreatedRefPaths?.includes(`teams[${index}]`) ?? false
          const team = await safeTeamShare(ctx, ref.id, ref.$ref, spec.teamRosters, tx, newlyCreated)
          if (!team) throw new ConfigCreateSkipped("The shared team changed after Review. Review its audience before retrying.")
          teams.add(team)
        }
        if (!await automationTargetAllowed(ctx.organizationId, "desktop")) throw new ConfigCreateSkipped(DESKTOP_DISABLED)
        if (!await canUseModel(ctx, owner.id, provider, spec.modelId)) throw new ConfigCreateSkipped(MISSING_MODEL)
        const { automation } = await automationService.create({ organizationId: organization_id, ownerMemberId: owner.id, userId: owner.userId }, definition,
          { initialState: "inactive", tx, pausedConfigImport: true })
        const base = { automation_id: normalizeDenTypeId("automation", automation.id), organization_id, created_by_org_membership_id: owner.id }
        const shares = [
          ...(spec.orgWide ? [{ ...base, id: createDenTypeId("automationShare"), org_wide: true }] : []),
          ...[...members].map((id) => ({ ...base, id: createDenTypeId("automationShare"), org_membership_id: id })),
          ...[...teams].map((id) => ({ ...base, id: createDenTypeId("automationShare"), team_id: id })),
        ]
        if (shares.length) await tx.insert(AutomationShareTable).values(shares)
        await tx.insert(ConfigBlobAliasTable).values({ id: createDenTypeId("configBlobAlias"), organizationId: organization_id,
          area: AUTOMATIONS_AREA, sourceInstanceId: automationAliasNamespace(source), sourceId, localId: automation.id,
          createdByChangeRequestId: changeRequestId })
        return { localId: automation.id }
      })
    } catch (error) {
      if (isDuplicateEntry(error)) {
        const winner = await existingAlias(ctx, source, sourceId).catch(() => null)
        if (winner) throw new ConfigCreateSkipped(AUTOMATION_ALREADY_IMPORTED)
      }
      if (error instanceof ConfigApplyError || error instanceof ConfigCreateSkipped) throw error
      if (error instanceof Error && error.message === "automation_desktop_disabled") throw new ConfigCreateSkipped(DESKTOP_DISABLED)
      if (error instanceof Error && (error.message === "config_import_model_unavailable" || ["model_access_lost", "provider_unavailable", "owner_membership_lost"].includes(error.name))) throw new ConfigCreateSkipped(MISSING_MODEL)
      throw new ConfigApplyError("automation_import_failed", "The Automation could not be saved. No changes were made for this item. Import again to retry.", 409)
    }
  },
})
