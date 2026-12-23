import {
  pickCandidate,
  selectPreferences,
  type Candidate,
  type Experience,
  type ExperienceDecision,
  type PreferenceChoice,
  type PreferenceMember,
  type PreferenceRule,
  type SpendCheck,
} from "@openwork/types/den/model-preferences"
import type { MarkFeaturesUsed } from "../feature-usage.js"
import type { PreferenceActor } from "./store.js"

export type PreferenceDecisionDeps = {
  preferenceCandidates: (member: PreferenceMember, experience: Experience, models: PreferenceChoice[]) => Promise<Candidate[]>
  preferenceSpend: (member: PreferenceMember, providerId: string) => Promise<SpendCheck>
}

export type PreferenceResolverDeps = PreferenceDecisionDeps & {
  preferencesEnabled: (actor: PreferenceActor) => Promise<boolean>
  readRules: (organizationId: string) => Promise<PreferenceRule[]>
  preferenceMember: (actor: PreferenceActor) => Promise<PreferenceMember>
  markUsed: MarkFeaturesUsed
}

export class PreferenceRefusal extends Error {
  constructor(readonly reason: string, readonly status: "blocked" | "unverified" = "unverified") {
    super(reason)
    this.name = "PreferenceRefusal"
  }
}

export async function decidePreference(
  member: PreferenceMember,
  experience: Experience,
  rules: PreferenceRule[],
  deps: Partial<PreferenceDecisionDeps> = {},
): Promise<ExperienceDecision & { alias?: string }> {
  const { models, ...selection } = selectPreferences(rules, experience, member.teams)
  const base = { experience, ...selection, selected: null, skipped: [] }
  if (selection.source === "legacy") {
    return selection.teamConflict
      ? { ...base, status: "blocked", reason: "team_conflict" }
      : { ...base, status: "legacy" }
  }

  let candidates: Candidate[]
  try {
    const lookup = deps.preferenceCandidates ?? (await import("./catalog.js")).preferenceCandidates
    candidates = await lookup(member, experience, models)
  } catch {
    return { ...base, status: "unverified", reason: "model_source_unavailable" }
  }

  const { selected, skipped } = pickCandidate(candidates)
  if (!selected?.alias) {
    return { ...base, skipped, status: "blocked", reason: "no_usable_model" }
  }

  let spend: SpendCheck
  try {
    const lookup = deps.preferenceSpend ?? (await import("./spend.js")).preferenceSpend
    spend = await lookup(member, selected.providerId)
  } catch {
    return { ...base, skipped, status: "unverified", reason: "spend_unverified" }
  }
  if (spend.state === "unverified") {
    return { ...base, skipped, spend, status: "unverified", reason: "spend_unverified" }
  }
  if (spend.state === "blocked") {
    return { ...base, skipped, spend, status: "blocked", reason: "budget_exhausted" }
  }

  return {
    ...base,
    skipped,
    spend,
    status: "selected",
    selected: { providerId: selected.providerId, modelId: selected.modelId },
    alias: selected.alias,
  }
}

export async function resolveExperiencePreference(
  actor: PreferenceActor,
  experience: Experience,
  deps: Partial<PreferenceResolverDeps> = {},
): Promise<{ model: string; choice: PreferenceChoice; source: "team" | "organization"; teamName?: string } | null> {
  let rules: PreferenceRule[]
  try {
    const enabled = deps.preferencesEnabled ?? (await import("./store.js")).preferencesEnabled
    if (!await enabled(actor)) return null
    const read = deps.readRules ?? (await import("./store.js")).readRules
    rules = await read(actor.organizationId)
  } catch {
    throw new PreferenceRefusal("policy_unverified")
  }
  if (!rules.some((rule) => rule.experience === experience)) return null

  let member: PreferenceMember
  try {
    const lookup = deps.preferenceMember ?? (await import("./store.js")).preferenceMember
    member = await lookup(actor)
  } catch {
    throw new PreferenceRefusal("member_unverified")
  }

  const decision = await decidePreference(member, experience, rules, deps)
  if (decision.status === "legacy") return null
  if (decision.status === "blocked" || decision.status === "unverified") {
    throw new PreferenceRefusal(decision.reason ?? "model_source_unavailable", decision.status)
  }
  if (decision.status !== "selected" || decision.source === "legacy" || !decision.selected || !decision.alias) {
    throw new PreferenceRefusal("model_source_unavailable")
  }
  const markUsed = deps.markUsed ?? (await import("../feature-usage.js")).markFeaturesUsed
  markUsed({ organizationId: member.organizationId, memberId: member.memberId, keys: ["experienceModelPreferences"] })
  return {
    model: decision.alias,
    choice: decision.selected,
    source: decision.source,
    ...(decision.teamName === undefined ? {} : { teamName: decision.teamName }),
  }
}
