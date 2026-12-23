import assert from "node:assert/strict"
import { test } from "node:test"
import {
  applyPreferences,
  candidateSchema,
  experienceSchema,
  experiences,
  pickCandidate,
  preferenceChangeSchema,
  preferenceMemberSchema,
  preferenceReportSchema,
  preferenceRuleSchema,
  preferenceSelectionSchema,
  selectPreferences,
  spendCheckSchema,
  type PreferenceRule,
} from "@openwork/types/den/model-preferences"

const first = { providerId: "provider-a", modelId: "upstream/model-a" }
const second = { providerId: "provider-a", modelId: "upstream/model-b" }
const sameModelOtherProvider = { ...first, providerId: "provider-b" }
const alpha = { id: "team-a", name: "Alpha" }
const beta = { id: "team-b", name: "Beta" }
const baseline: PreferenceRule = { experience: "workbot", teamId: null, models: [second] }
const teamRule: PreferenceRule = { experience: "workbot", teamId: alpha.id, models: [first, second] }
const slack: PreferenceRule = { experience: "slack", teamId: null, models: [first] }

const reset = { experience: "workbot" as const, teamIds: [], models: [] }

test("validates exact experiences, scopes, reset input and ordered model lists", () => {
  assert.deepEqual(experiences.map((experience) => experienceSchema.parse(experience)), [
    "workbot", "slack", "desktop", "agent-chat", "routine",
  ])
  assert.deepEqual(preferenceChangeSchema.parse(reset), reset)
  assert.equal(preferenceChangeSchema.parse({ ...reset, allowBlocked: false }).allowBlocked, false)
  const ten = Array.from({ length: 10 }, (_, index) => `model-${index}`)
  assert.deepEqual(preferenceChangeSchema.parse({ ...reset, models: ten }).models, ten)
  for (const invalid of [
    { ...reset, experience: "chat" },
    { ...reset, teamIds: [null] },
    { ...reset, teamIds: [" "] },
    { ...reset, models: [" model"] },
    { ...reset, models: ["model", "model"] },
    { ...reset, models: [...ten, "overflow"] },
    { ...reset, allowBlocked: "true" },
    { ...reset, teamId: "typo" },
    { experience: "workbot", models: [] },
  ]) assert.equal(preferenceChangeSchema.safeParse(invalid).success, false)
})

test("validates stored choices by exact provider and model pairs without throwing on malformed data", () => {
  assert.deepEqual(preferenceRuleSchema.parse({ ...baseline, models: [first, sameModelOtherProvider] }).models, [first, sameModelOtherProvider])
  for (const models of [[], [first, first], [null], [{ providerId: "provider-a" }], [{ ...first, alias: "member-alias" }]]) {
    assert.equal(preferenceRuleSchema.safeParse({ ...baseline, models }).success, false)
  }
})

test("validates report shape, optional fields, nullable selections and safe money ranges", () => {
  const member = { organizationId: "org-a", memberId: "member-a", userId: "user-a", email: "example@example.com", teams: [alpha] }
  assert.deepEqual(preferenceMemberSchema.parse(member), member)
  const decision = {
    experience: "slack", source: "organization", status: "setup", teamConflict: false,
    selected: null, skipped: [],
  }
  const { memberId, email } = member
  const report = { members: [{ memberId, email, decisions: [decision] }] }
  assert.deepEqual(preferenceReportSchema.parse(report), report)
  const spend = { state: "blocked", buckets: [{ name: "Limit", timeframe: "month", usedMicroUsd: 50, allowanceMicroUsd: 50, hardLimit: true }] }
  const withOptionals = {
    members: [{ memberId, email, decisions: [{ ...decision, status: "blocked", selected: first, reason: "limit_reached", spend }] }],
    saved: false,
  }
  assert.deepEqual(preferenceReportSchema.parse(withOptionals), withOptionals)
  assert.equal(preferenceReportSchema.safeParse({ ...report, saved: null }).success, false)
  for (const usedMicroUsd of [NaN, Infinity, -1, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(spendCheckSchema.safeParse({ ...spend, buckets: [{ ...spend.buckets[0], usedMicroUsd }] }).success, false)
  }
})

test("uses exactly one whole list scoped to this member and experience", () => {
  const rules = [baseline, teamRule, slack]
  assert.deepEqual(selectPreferences(rules, "workbot", [alpha]), {
    models: [first, second], source: "team", teamConflict: false, teamName: "Alpha",
  })
  const strictTeamRule = { ...teamRule, models: [first] }
  assert.deepEqual(selectPreferences([baseline, strictTeamRule], "workbot", [alpha]).models, [first])
  assert.deepEqual(selectPreferences(rules, "workbot", [beta]), {
    models: [second], source: "organization", teamConflict: false,
  })
  assert.deepEqual(selectPreferences(rules, "slack", [alpha]), {
    models: [first], source: "organization", teamConflict: false,
  })
  const legacy = { models: [], source: "legacy", teamConflict: false }
  assert.deepEqual(preferenceSelectionSchema.parse(selectPreferences(rules, "routine", [alpha])), legacy)
})

test("agreeing team lists are deterministic; order and provider changes are conflicts", () => {
  const agreeing: PreferenceRule = { ...teamRule, teamId: beta.id, models: [{ ...first }, { ...second }] }
  assert.deepEqual(selectPreferences([agreeing, teamRule, baseline], "workbot", [beta, alpha]), {
    models: [first, second], source: "team", teamConflict: false, teamName: "Alpha",
  })
  for (const models of [[second, first], [sameModelOtherProvider, second], [first]]) {
    const conflicting: PreferenceRule = { ...agreeing, models }
    assert.deepEqual(selectPreferences([baseline, teamRule, conflicting], "workbot", [beta, alpha]), {
      models: [second], source: "organization", teamConflict: true,
    })
    assert.deepEqual(selectPreferences([conflicting, teamRule], "workbot", [alpha, beta]), {
      models: [], source: "legacy", teamConflict: true,
    })
  }
})

test("updates and resets only the targeted scopes, leaving other rules intact", () => {
  const rules = [baseline, teamRule, slack]
  const teamChange = { ...reset, teamIds: [alpha.id, beta.id], models: [second.modelId, first.modelId] }
  const changed = applyPreferences(rules, teamChange, [second, first])
  assert.deepEqual(changed, [baseline, slack, ...teamChange.teamIds.map((teamId) => ({ ...teamRule, teamId, models: [second, first] }))])
  assert.deepEqual(applyPreferences(changed, { ...teamChange, models: [] }, []), [baseline, slack])
  assert.deepEqual(applyPreferences(rules, reset, []), [teamRule, slack])
  const newBaseline = applyPreferences(rules, { ...reset, models: [first.modelId] }, [first])
  assert.deepEqual(newBaseline, [teamRule, slack, { ...baseline, models: [first] }])
  assert.deepEqual(rules, [baseline, teamRule, slack])
})

test("does not turn a failed resolution into a reset or save the same canonical choice twice", () => {
  assert.throws(() => applyPreferences([baseline], { ...reset, models: [first.modelId] }, []), /invalid_model_resolution/)
  assert.throws(() => applyPreferences([baseline], reset, [first]), /invalid_model_resolution/)
  assert.throws(() => applyPreferences([], { ...reset, models: [first.modelId, `${first.providerId}/${first.modelId}`] }, [first, first]), /Model choices must be unique/)
})

test("picks the first usable alias and reports only earlier skips in order", () => {
  const unavailable = candidateSchema.parse({ ...first, alias: null, reason: "no_grant" })
  const notReady = candidateSchema.parse({ ...second, alias: "alias-without-credentials", reason: "credential_missing" })
  const selected = candidateSchema.parse({ ...sameModelOtherProvider, alias: "member-alias" })
  const skipped = [
    { modelId: first.modelId, reason: "no_grant" },
    { modelId: second.modelId, reason: "credential_missing" },
  ]
  assert.deepEqual(pickCandidate([unavailable, notReady, selected, { ...second, alias: null }]), { selected, skipped })
  assert.deepEqual(pickCandidate([unavailable, notReady, { ...second, alias: null }]), {
    selected: null, skipped: [...skipped, { modelId: second.modelId, reason: "model_unavailable" }],
  })
  assert.deepEqual(pickCandidate([]), { selected: null, skipped: [] })
})
