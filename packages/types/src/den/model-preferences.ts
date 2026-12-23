import { z } from "zod"

export const experiences = ["workbot", "slack", "desktop", "agent-chat", "routine"] as const
export const experienceSchema = z.enum(experiences)
export type Experience = z.infer<typeof experienceSchema>

const maxChoices = 10
const identifierSchema = z.string().min(1).refine((value) => value === value.trim(), "Use an exact, nonempty ID.")
const sourceSchema = z.enum(["team", "organization", "legacy"])

export const preferenceChoiceSchema = z.strictObject({
  providerId: identifierSchema,
  modelId: identifierSchema,
})
export type PreferenceChoice = z.infer<typeof preferenceChoiceSchema>

const choiceListSchema = z.array(preferenceChoiceSchema).max(maxChoices).refine(
  (models) => new Set(models.map(({ providerId, modelId }) => JSON.stringify([providerId, modelId]))).size === models.length,
  "Model choices must be unique.",
)

export const preferenceRuleSchema = z.strictObject({
  experience: experienceSchema,
  teamId: identifierSchema.nullable(),
  models: choiceListSchema.min(1),
})
export type PreferenceRule = z.infer<typeof preferenceRuleSchema>

export const preferenceChangeSchema = z.strictObject({
  experience: experienceSchema,
  teamIds: z.array(identifierSchema).refine((ids) => new Set(ids).size === ids.length, "Team IDs must be unique."),
  models: z.array(identifierSchema).max(maxChoices).refine((ids) => new Set(ids).size === ids.length, "Model choices must be unique."),
  allowBlocked: z.boolean().optional(),
})
export type PreferenceChange = z.infer<typeof preferenceChangeSchema>

export const preferenceMemberSchema = z.strictObject({
  organizationId: identifierSchema,
  memberId: identifierSchema,
  userId: identifierSchema,
  email: z.string(),
  teams: z.array(z.strictObject({ id: identifierSchema, name: z.string() })),
})
export type PreferenceMember = z.infer<typeof preferenceMemberSchema>

export const preferenceSelectionSchema = z.strictObject({
  models: choiceListSchema,
  source: sourceSchema,
  teamConflict: z.boolean(),
  teamName: z.string().optional(),
})
export type PreferenceSelection = z.infer<typeof preferenceSelectionSchema>

export const candidateSchema = preferenceChoiceSchema.extend({
  alias: identifierSchema.nullable(),
  reason: z.string().min(1).optional(),
})
export type Candidate = z.infer<typeof candidateSchema>

export const spendCheckSchema = z.strictObject({
  state: z.enum(["ok", "blocked", "unverified"]),
  buckets: z.array(z.strictObject({
    name: z.string(),
    timeframe: z.string(),
    usedMicroUsd: z.int().nonnegative(),
    allowanceMicroUsd: z.int().nonnegative(),
    hardLimit: z.boolean(),
  })),
})
export type SpendCheck = z.infer<typeof spendCheckSchema>

export const experienceDecisionSchema = preferenceSelectionSchema.omit({ models: true }).extend({
  experience: experienceSchema,
  status: z.enum(["selected", "blocked", "unverified", "off", "setup", "legacy"]),
  selected: preferenceChoiceSchema.nullable(),
  skipped: z.array(z.strictObject({ modelId: identifierSchema, reason: z.string().min(1) })),
  reason: z.string().min(1).optional(),
  spend: spendCheckSchema.optional(),
})
export type ExperienceDecision = z.infer<typeof experienceDecisionSchema>

export const preferenceReportSchema = z.strictObject({
  members: z.array(z.strictObject({
    memberId: identifierSchema,
    email: z.string(),
    decisions: z.array(experienceDecisionSchema),
    previous: experienceDecisionSchema.optional(),
  })),
  saved: z.boolean().optional(),
})
export type PreferenceReport = z.infer<typeof preferenceReportSchema>

function sameChoices(left: PreferenceChoice[], right: PreferenceChoice[]): boolean {
  return left.length === right.length && left.every((choice, index) =>
    choice.providerId === right[index]?.providerId && choice.modelId === right[index]?.modelId,
  )
}

export function selectPreferences(
  rules: PreferenceRule[],
  experience: Experience,
  teams: PreferenceMember["teams"],
): PreferenceSelection {
  const teamById = new Map(teams.map((team) => [team.id, team]))
  let organization: PreferenceRule | undefined
  let override: { teamName: string; models: PreferenceChoice[] } | undefined
  let teamConflict = false
  for (const rule of rules) {
    if (rule.experience !== experience) continue
    if (rule.teamId === null) {
      organization = rule
      continue
    }
    const team = teamById.get(rule.teamId)
    if (!team) continue
    if (override && !sameChoices(override.models, rule.models)) teamConflict = true
    if (!override || team.name < override.teamName) override = { teamName: team.name, models: rule.models }
  }
  if (override && !teamConflict) return { ...override, source: "team", teamConflict }
  if (organization) return { models: organization.models, source: "organization", teamConflict }
  return { models: [], source: "legacy", teamConflict }
}

export function applyPreferences(
  rules: PreferenceRule[],
  change: PreferenceChange,
  models: PreferenceChoice[],
): PreferenceRule[] {
  const { experience, teamIds, models: requested } = preferenceChangeSchema.parse(change)
  const choices = choiceListSchema.parse(models)
  if (requested.length !== choices.length) throw new Error("invalid_model_resolution")

  const targets = new Set<string | null>(teamIds.length ? teamIds : [null])
  const remaining = rules.filter((rule) => rule.experience !== experience || !targets.has(rule.teamId))
  if (choices.length === 0) return remaining
  return [...remaining, ...Array.from(targets, (teamId) => ({ experience, teamId, models: choices }))]
}

export function pickCandidate(candidates: Candidate[]): {
  selected: Candidate | null
  skipped: ExperienceDecision["skipped"]
} {
  const skipped: ExperienceDecision["skipped"] = []
  for (const candidate of candidates) {
    if (candidate.alias && candidate.reason === undefined) return { selected: candidate, skipped }
    skipped.push({ modelId: candidate.modelId, reason: candidate.reason || "model_unavailable" })
  }
  return { selected: null, skipped }
}
