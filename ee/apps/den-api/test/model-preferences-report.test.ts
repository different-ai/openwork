import assert from "node:assert/strict"
import { test } from "node:test"
import { experiences, preferenceReportSchema, type PreferenceMember, type PreferenceRule } from "@openwork/types/den/model-preferences"
import { preferenceReport } from "../src/model-preferences/report.js"
import { decidePreference } from "../src/model-preferences/resolve.js"

type Deps = NonNullable<Parameters<typeof preferenceReport>[2]>
const alias = "gwm_private_member_alias"
const primary = { providerId: "ipr_first", modelId: "first" }
const secondary = { providerId: "ipr_second", modelId: "second" }
const existing = { providerId: "ipr_existing", modelId: "existing" }

function member(id: string, ...teams: string[]): PreferenceMember {
  return { organizationId: "org_example", memberId: id, userId: `user-${id}`, email: `${id}@example.test`, teams: teams.map(id => ({ id, name: id })) }
}

function dependencies(members: PreferenceMember[], rules: PreferenceRule[] = []): Deps {
  return {
    async readRules() { return rules },
    async preferenceMembers(_org, id) { return id ? members.filter(member => member.memberId === id) : members },
    async preferencesEnabled() { return true },
    async preferenceEligibility() { return null },
    async legacyChoice() { return null },
    decidePreference: (member, experience, rules) => decidePreference(member, experience, rules, {
      async preferenceCandidates(_member, _experience, choices) {
        return choices.map(choice => ({ ...choice, alias }))
      },
      async preferenceSpend() { return { state: "ok", buckets: [] } },
    }),
  }
}

test("previews only the changed experience, with runtime fallback, hard limits and eligibility", async () => {
  const members = [member("first"), member("fallback"), member("limited"), member("excluded"), member("setup"), member("override", "Special")]
  const rules: PreferenceRule[] = [{ experience: "workbot", teamId: "Special", models: [existing] }]
  const deps = dependencies(members, rules)
  deps.preferenceEligibility = async ({ memberId }) => memberId === "excluded" ? { status: "off", reason: "workbot_off" }
    : memberId === "setup" ? { status: "setup", reason: "runner_not_configured" } : null
  const consulted: string[] = []
  deps.decidePreference = (member, experience, rules) => decidePreference(member, experience, rules, {
    async preferenceCandidates({ memberId }, _exp, models) {
      consulted.push(memberId)
      return models.map(choice => choice === models[0] && memberId === "fallback"
        ? { ...choice, alias: null, reason: "no_grant" } : { ...choice, alias })
    },
    async preferenceSpend({ memberId }) {
      return { state: memberId === "limited" ? "blocked" : "ok", buckets: [] }
    },
  })
  const report = await preferenceReport("org_example", {
    change: { experience: "workbot", teamIds: [], models: [primary.modelId, secondary.modelId] }, models: [primary, secondary],
  }, deps)
  assert.deepEqual(report.members.map(({ memberId, decisions }) => [memberId, decisions.length, decisions[0]?.status]), [
    ["first", 1, "selected"], ["fallback", 1, "selected"], ["limited", 1, "blocked"], ["excluded", 1, "off"], ["setup", 1, "setup"],
  ])
  assert.deepEqual(report.members[1]?.decisions[0]?.selected, secondary)
  assert.deepEqual(report.members[1]?.decisions[0]?.skipped, [{ modelId: primary.modelId, reason: "no_grant" }])
  assert.equal(report.members[2]?.decisions[0]?.reason, "budget_exhausted")
  assert.equal(report.members[2]?.decisions[0]?.spend?.state, "blocked")
  assert.deepEqual(consulted.sort(), ["fallback", "first", "limited"])
  assert.deepEqual(rules, [{ experience: "workbot", teamId: "Special", models: [existing] }])
  assert.equal(JSON.stringify(report).includes(alias), false)
  assert.deepEqual(preferenceReportSchema.parse(report), report)
})

test("team preview handles conflicts and reset with the same decision as runtime", async () => {
  const members = [member("both", "One", "Two"), member("one", "One"), member("unrelated", "Two")]
  const deps = dependencies(members, [{ experience: "slack", teamId: "Two", models: [existing] }])
  const preview = await preferenceReport("org_example", {
    change: { experience: "slack", teamIds: ["One"], models: [primary.modelId] }, models: [primary],
  }, deps)
  assert.deepEqual(preview.members.map(({ memberId }) => memberId), ["both", "one"])
  assert.equal(preview.members[0]?.decisions[0]?.teamConflict, true)
  assert.deepEqual(preview.members[0]?.previous?.selected, existing)
  assert.equal(preview.members[1]?.previous?.status, "legacy")
  assert.equal(preview.members[0]?.decisions[0]?.status, "blocked")
  assert.equal(preview.members[1]?.decisions[0]?.teamName, "One")
  const reset = await preferenceReport("org_example", { change: { experience: "slack", teamIds: ["Two"], models: [] } }, deps)
  assert.deepEqual(reset.members.map(({ decisions }) => decisions[0]?.status), ["legacy", "legacy"])
})

test("explain respects member rollout; legacy choices are not readiness claims and failures don't leak", async () => {
  const members = [member("disabled"), member("enabled"), member("flag_error"), member("eligibility_error")]
  const deps = dependencies(members, [{ experience: "desktop", teamId: null, models: [primary] }])
  deps.preferencesEnabled = async actor => {
    assert.equal(actor.userId, `user-${actor.memberId}`)
    if (actor.memberId === "flag_error") throw new Error(alias)
    return actor.memberId !== "disabled"
  }
  deps.preferenceEligibility = async ({ memberId }) => {
    if (memberId === "eligibility_error") throw new Error(alias)
    return null
  }
  deps.legacyChoice = async (_member, experience) => experience === "desktop" ? existing : { ...primary, modelId: alias }
  const explain = await preferenceReport("org_example", { memberId: "disabled" }, deps)
  assert.deepEqual(explain.members.map(({ memberId }) => memberId), ["disabled"])
  const decisions = explain.members[0]?.decisions ?? []
  assert.deepEqual(decisions.map(decision => decision.experience), experiences)
  assert(decisions.every(decision => decision.status === "legacy" && decision.source === "legacy" && decision.reason === "rollout_disabled"))
  assert.deepEqual(decisions.find(({ experience }) => experience === "desktop")?.selected, existing)
  const validate = await preferenceReport("org_example", { experience: "desktop" }, deps)
  assert.deepEqual(validate.members.map(({ decisions: [decision] }) => decision?.status), ["legacy", "selected", "unverified", "unverified"])
  const preview = await preferenceReport("org_example", {
    change: { experience: "desktop", teamIds: [], models: [secondary.modelId] }, models: [secondary],
  }, deps)
  assert.deepEqual(preview.members[0]?.decisions[0]?.selected, existing)
  assert.deepEqual(preview.members[1]?.decisions[0]?.selected, secondary)
  assert.deepEqual(preview.members[1]?.previous?.selected, primary)
  assert.equal(validate.members[1]?.previous, undefined)
  assert.equal(JSON.stringify({ explain, validate, preview }).includes(alias), false)
})

test("large validation keeps parallel member work bounded and results ordered", async () => {
  const members = Array.from({ length: 40 }, (_, index) => member(`member-${index}`))
  const deps = dependencies(members)
  let active = 0
  let peak = 0
  deps.preferenceEligibility = async () => {
    peak = Math.max(peak, ++active)
    await new Promise<void>(resolve => setImmediate(resolve))
    active--
    return null
  }
  const report = await preferenceReport("org_example", {}, deps)
  assert(peak > 1 && peak <= 6)
  assert.deepEqual(report.members.map(({ memberId }) => memberId), members.map(({ memberId }) => memberId))
  assert(report.members.every(row => row.decisions.length === experiences.length))
})
