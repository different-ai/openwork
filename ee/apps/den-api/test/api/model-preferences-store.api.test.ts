import assert from "node:assert/strict"
import { after, test } from "node:test"
import { eq } from "@openwork-ee/den-db/drizzle"
import { MemberTable, OrganizationTable, TeamMemberTable } from "@openwork-ee/den-db/schema"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen } from "./harness.js"

const den = await bootDen()
after(() => den.close())
const { db } = await import("../../src/db.js")
const { preferencesEnabled, preferenceMember, preferenceMembers, readRules, saveRules } = await import("../../src/model-preferences/store.js")
const providerId = createDenTypeId("inferenceProvider")
const choices = [{ providerId, modelId: "first-model" }, { providerId, modelId: "fallback-model" }]
const baseline = { experience: "workbot" as const, teamIds: [], models: choices.map(({ modelId }) => modelId) }

async function setMetadata(orgId: string, metadata: Record<string, unknown>) {
  await db.update(OrganizationTable).set({ metadata }).where(eq(OrganizationTable.id, normalizeDenTypeId("organization", orgId)))
}

const first = await den.createOrg(await den.signUp("First store owner"), "First store organization")
const second = await den.createOrg(await den.signUp("Second store owner"), "Second store organization")
const foreignTeamId = await den.createTeam(second.owner, second.orgId, "Other organization", [second.owner.memberId])
const actor = { organizationId: first.orgId, userId: first.owner.userId, memberId: first.owner.memberId }

test("checks the rollout, preserves metadata and ordered lists, and rejects a team outside the organization", async () => {
  assert.equal(await preferencesEnabled(actor), false)
  const { updateOrganizationFeatureOverrides } = await import("../../src/features.js")
  await updateOrganizationFeatureOverrides({ organizationId: first.orgId, changes: { experienceModelPreferences: true }, source: "platform" })
  assert.equal(await preferencesEnabled(actor), true)
  assert.equal(await preferencesEnabled({ organizationId: second.orgId, userId: second.owner.userId }), false)

  const teamId = await den.createTeam(first.owner, first.orgId, "Policy team", [first.owner.memberId])
  const metadata = { workbotEnabled: false, unrelated: { keep: true } }
  await setMetadata(first.orgId, metadata)
  assert.deepEqual(await readRules(first.orgId), [])
  await Promise.all([
    saveRules(first.orgId, baseline, choices),
    saveRules(first.orgId, { experience: "slack", teamIds: [teamId], models: [choices[1].modelId] }, [choices[1]]),
  ])
  const rules = await readRules(first.orgId)
  assert.equal(rules.length, 2)
  assert.deepEqual(rules.find(({ experience }) => experience === "workbot"), { experience: "workbot", teamId: null, models: choices })
  assert.deepEqual(rules.find(({ experience }) => experience === "slack"), { experience: "slack", teamId, models: [choices[1]] })
  const [organization] = await db.$primary.select({ metadata: OrganizationTable.metadata }).from(OrganizationTable)
    .where(eq(OrganizationTable.id, normalizeDenTypeId("organization", first.orgId)))
  assert.deepEqual(organization.metadata, { ...metadata, experienceModelPreferences: rules })
  assert.deepEqual(await readRules(second.orgId), [])

  await assert.rejects(saveRules(first.orgId, { ...baseline, teamIds: [teamId, foreignTeamId] }, choices), { message: "team_not_found" })
  assert.deepEqual(await readRules(first.orgId), rules)
  await saveRules(first.orgId, { ...baseline, models: [] }, [])
  assert.deepEqual(await readRules(first.orgId), rules.filter(({ experience }) => experience === "slack"))
})

test("refuses malformed policy without erasing it", async () => {
  const rule = { experience: "workbot", teamId: null, models: choices }
  for (const experienceModelPreferences of [null, [{ ...rule, models: [] }], [{ ...rule, teamId: first.orgId }], [rule, rule]]) {
    const malformed = { experienceModelPreferences }
    await setMetadata(first.orgId, malformed)
    await assert.rejects(readRules(first.orgId), { message: "model_preferences_unavailable" })
    await assert.rejects(saveRules(first.orgId, baseline, choices), { message: "model_preferences_unavailable" })
    const [organization] = await db.$primary.select({ metadata: OrganizationTable.metadata }).from(OrganizationTable)
      .where(eq(OrganizationTable.id, normalizeDenTypeId("organization", first.orgId)))
    assert.deepEqual(organization.metadata, malformed)
  }
})

test("only a matching active member's organization-scoped teams are visible in single and batch reads", async () => {
  const active = await den.newMember(first.owner, first.orgId, "Active store member")
  const removed = await den.newMember(first.owner, first.orgId, "Removed store member")
  const unjoined = await den.newMember(first.owner, first.orgId, "Unjoined store member")
  const teamId = await den.createTeam(first.owner, first.orgId, "Active team", [active.memberId])
  const activeId = normalizeDenTypeId("member", active.memberId)
  await db.insert(TeamMemberTable).values({ id: createDenTypeId("teamMember"), teamId: normalizeDenTypeId("team", foreignTeamId), orgMembershipId: activeId })
  await db.update(MemberTable).set({ removedAt: new Date() }).where(eq(MemberTable.id, normalizeDenTypeId("member", removed.memberId)))
  await db.update(MemberTable).set({ joinedAt: null }).where(eq(MemberTable.id, normalizeDenTypeId("member", unjoined.memberId)))

  const expected = { organizationId: first.orgId, userId: active.userId, memberId: activeId, email: active.email, teams: [{ id: teamId, name: "Active team" }] }
  assert.deepEqual(await preferenceMember({ ...actor, userId: active.userId, memberId: activeId }), expected)
  assert.deepEqual(await preferenceMember({ organizationId: first.orgId, userId: active.userId }), expected)
  assert.deepEqual(await preferenceMembers(first.orgId, activeId), [expected])
  assert.deepEqual(new Set((await preferenceMembers(first.orgId)).map(({ memberId }) => memberId)), new Set([activeId, actor.memberId]))
  assert.deepEqual(await preferenceMembers(second.orgId, activeId), [])
  for (const denied of [{ ...actor, memberId: activeId }, ...[removed, unjoined].map(({ userId, memberId }) => ({ ...actor, userId, memberId }))]) {
    await assert.rejects(preferenceMember(denied), { message: "member_not_found" })
  }
})
