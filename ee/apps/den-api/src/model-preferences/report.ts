import {
  applyPreferences,
  experiences,
  selectPreferences,
  type Experience,
  type ExperienceDecision,
  type PreferenceChange,
  type PreferenceChoice,
  type PreferenceMember,
  type PreferenceReport,
  type PreferenceRule,
  type PreferenceSelection,
} from "@openwork/types/den/model-preferences"

const REPORT_CONCURRENCY = 6

type ReportOptions = {
  memberId?: string
  experience?: Experience
  change?: PreferenceChange
  models?: PreferenceChoice[]
}

type ReportDeps = {
  readRules: typeof import("./store.js").readRules
  preferenceMembers: typeof import("./store.js").preferenceMembers
  preferencesEnabled: typeof import("./store.js").preferencesEnabled
  preferenceEligibility: typeof import("./eligibility.js").preferenceEligibility
  decidePreference: typeof import("./resolve.js").decidePreference
  legacyChoice: typeof legacyChoice
}

async function liveDeps(): Promise<ReportDeps> {
  const [store, { preferenceEligibility }, { decidePreference }] = await Promise.all([
    import("./store.js"), import("./eligibility.js"), import("./resolve.js"),
  ])
  return {
    readRules: store.readRules, preferenceMembers: store.preferenceMembers, preferencesEnabled: store.preferencesEnabled,
    preferenceEligibility, decidePreference, legacyChoice,
  }
}

async function legacyChoice(member: PreferenceMember, experience: Experience): Promise<PreferenceChoice | null> {
  const { normalizeDenTypeId } = await import("@openwork-ee/utils/typeid")
  const organizationId = normalizeDenTypeId("organization", member.organizationId)
  if (experience === "desktop") {
    const { readDefaultModelForMember } = await import("../default-model.js")
    const choice = await readDefaultModelForMember({
      organizationId,
      memberId: normalizeDenTypeId("member", member.memberId),
      teams: member.teams.map(team => ({ ...team, id: normalizeDenTypeId("team", team.id) })),
    })
    if (!choice) return null
    return choice.providerID.startsWith("ipr_")
      ? legacyGatewayChoice(organizationId, choice.modelID)
      : { providerId: choice.providerID, modelId: choice.modelID }
  }
  const { resolveMemberWorkbotSettings } = await import("../workbot/team-settings.js")
  const { model } = await resolveMemberWorkbotSettings(member, { teams: async () => member.teams })
  if (experience === "workbot") {
    const [{ WORKBOT_FREE_LUNA_ID, WORKBOT_PAID_LUNA_ID }, { workbotManagedLunaRoutable, workbotManagedLunaState, workbotUsesManagedDefault }] = await Promise.all([
      import("@openwork/types/den/workbot-settings"), import("../workbot/managed-luna.js"),
    ])
    if (workbotUsesManagedDefault(model)) {
      const state = model === WORKBOT_PAID_LUNA_ID ? null : await workbotManagedLunaState(member)
      const managed = state && workbotManagedLunaRoutable(state) ? state.model : model === WORKBOT_PAID_LUNA_ID ? model : null
      if (managed) {
        const { INFERENCE_FREE_MODEL_ID } = await import("@openwork/types/den/inference")
        return { providerId: managed === WORKBOT_FREE_LUNA_ID ? "openwork-free" : "openwork", modelId: INFERENCE_FREE_MODEL_ID }
      }
    }
  }
  if (model) return legacyGatewayChoice(organizationId, model)
  if (experience !== "agent-chat" && experience !== "routine") return null
  const { cloudAgentGatewayCatalogModels } = await import("../workbot/gateway-model.js")
  const catalog = await cloudAgentGatewayCatalogModels(member)
  const defaults = catalog.filter(entry => !entry.modelProfile && entry.protocol !== "google" && entry.upstreamModelId === "gpt-6-luna")
  const choice = defaults.length === 1 ? defaults[0] : undefined
  return choice ? { providerId: choice.gatewayProviderId, modelId: choice.upstreamModelId } : null
}

async function legacyGatewayChoice(organizationId: PreferenceMember["organizationId"], model: string): Promise<PreferenceChoice | null> {
  const { parseGatewayModelAlias } = await import("@openwork-ee/gateway-catalog")
  const parsed = parseGatewayModelAlias(model)
  if (!parsed) return null
  const [{ and, eq }, { GatewayProviderModelTable: Model, GatewayProviderTable: Provider }, { normalizeDenTypeId }, { db }] = await Promise.all([
    import("@openwork-ee/den-db/drizzle"), import("@openwork-ee/den-db/schema"), import("@openwork-ee/utils/typeid"), import("../db.js"),
  ])
  const [choice] = await db.$primary.select({ providerId: Provider.id, modelId: Model.model_id }).from(Model)
    .innerJoin(Provider, and(eq(Provider.id, Model.gateway_provider_id), eq(Provider.organization_id, normalizeDenTypeId("organization", organizationId))))
    .where(eq(Model.id, parsed.gatewayProviderModelId)).limit(1)
  return choice ?? null
}

function withoutChoice(experience: Experience, selection: Pick<PreferenceSelection, "source" | "teamConflict" | "teamName">, status: ExperienceDecision["status"], reason: string): ExperienceDecision {
  return {
    experience, source: selection.source, teamConflict: selection.teamConflict,
    ...(selection.teamName === undefined ? {} : { teamName: selection.teamName }),
    status, selected: null, skipped: [], reason,
  }
}

function publicChoice(choice: PreferenceChoice | null): PreferenceChoice | null {
  if (!choice || choice.modelId.startsWith("gwm_")) return null
  return { providerId: choice.providerId, modelId: choice.modelId }
}

function publicDecision(decision: ExperienceDecision): ExperienceDecision {
  const selected = publicChoice(decision.selected)
  if (decision.selected && !selected) {
    return withoutChoice(decision.experience, decision, "unverified", "model_selection_unverified")
  }
  return {
    experience: decision.experience, source: decision.source, teamConflict: decision.teamConflict,
    ...(decision.teamName === undefined ? {} : { teamName: decision.teamName }),
    status: decision.status, selected,
    skipped: decision.skipped.filter(entry => !entry.modelId.startsWith("gwm_")).map(({ modelId, reason }) => ({ modelId, reason })),
    ...(decision.reason === undefined ? {} : { reason: decision.reason }),
    ...(decision.spend === undefined ? {} : { spend: decision.spend }),
  }
}

type Availability = Awaited<ReturnType<ReportDeps["preferenceEligibility"]>>

async function reportDecision(member: PreferenceMember, experience: Experience, rules: PreferenceRule[], rollout: boolean | null, deps: ReportDeps, availability: Availability): Promise<ExperienceDecision> {
  const selection = selectPreferences(rollout === true ? rules : [], experience, member.teams)
  if (availability) return withoutChoice(experience, selection, availability.status, availability.reason)
  if (rollout === null) return withoutChoice(experience, selection, "unverified", "rollout_unverified")
  if (rollout) {
    try {
      const decision = await deps.decidePreference(member, experience, rules)
      if (decision.status !== "legacy") return publicDecision(decision)
    } catch {
      return withoutChoice(experience, selection, "unverified", "model_selection_unverified")
    }
  }
  try {
    const selected = publicChoice(await deps.legacyChoice(member, experience))
    const reason = rollout ? (selected ? "legacy_choice_unverified" : "legacy_default") : "rollout_disabled"
    return { ...withoutChoice(experience, selection, "legacy", reason), selected }
  } catch {
    return withoutChoice(experience, selection, "legacy", rollout ? "legacy_choice_unverified" : "rollout_disabled")
  }
}

export async function preferenceReport(organizationId: string, options: ReportOptions, suppliedDeps?: ReportDeps): Promise<PreferenceReport> {
  const { change, experience, memberId, models = [] } = options
  if (change && experience && experience !== change.experience) {
    throw new Error("invalid_preference_preview")
  }
  const deps = suppliedDeps ?? await liveDeps()
  const [current, members] = await Promise.all([deps.readRules(organizationId), deps.preferenceMembers(organizationId, memberId)])
  const rules = change ? applyPreferences(current, change, models) : current
  const onlyExperience = change?.experience ?? experience
  const reportedExperiences = onlyExperience ? [onlyExperience] : experiences
  const targetTeams = new Set(change?.teamIds)
  const affected = change ? members.filter(member => targetTeams.size > 0
    ? member.teams.some(team => targetTeams.has(team.id))
    : selectPreferences(current, change.experience, member.teams).source !== "team") : members
  const rows = new Array<PreferenceReport["members"][number]>(affected.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(REPORT_CONCURRENCY, affected.length) }, async () => {
    for (let index = next++; index < affected.length; index = next++) {
      const member = affected[index]
      if (!member) break
      const rollout = await deps.preferencesEnabled(member).catch(() => null)
      const decisions: ExperienceDecision[] = []
      let previous: ExperienceDecision | undefined
      for (const item of reportedExperiences) {
        const availability = await deps.preferenceEligibility(member, item)
          .catch(() => ({ status: "unverified" as const, reason: "experience_eligibility_unverified" }))
        if (change) previous = await reportDecision(member, item, current, rollout, deps, availability)
        decisions.push(await reportDecision(member, item, rules, rollout, deps, availability))
      }
      rows[index] = { memberId: member.memberId, email: member.email, decisions, ...(previous ? { previous } : {}) }
    }
  }))
  return { members: rows }
}
