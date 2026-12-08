import assert from "node:assert/strict"
import { after, test } from "node:test"
import { eq, inArray } from "@openwork-ee/den-db/drizzle"
import { AuthUserTable, LifecycleEmailTable, MemberTable, OrganizationTable, OrgSubscriptionTable, SandboxOrganizationTable, TelemetryEventTable } from "@openwork-ee/den-db/schema"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen, summary, type Member } from "./harness.js"

const den = await bootDen({ env: { DEN_DEPLOYMENT: "cloud" } })
after(() => den.close())
const { db } = await import("../../src/db.js")
const { env } = await import("../../src/env.js")
const { onboardingUpgradeCampaign } = await import("../../src/lifecycle-emails/campaigns/onboarding-upgrade.js")
const { recordLifecycleUnsubscribe } = await import("../../src/lifecycle-emails/ledger.js")
const { LIFECYCLE_EMAIL_KINDS } = await import("../../src/lifecycle-emails/policy.js")
const { getLastDevEmail, listDevEmails } = await import("../../src/utils/email/send-email.js")

const DAY_MS = 86_400_000
const now = new Date()
const daysAgo = (days: number) => new Date(now.getTime() - days * DAY_MS)
const run = (at = now, budget = 25) => onboardingUpgradeCampaign.run({ now: at, budget })
const sentTo = (member: Member) => listDevEmails("onboardingUpgrade").filter(email => email.to === member.email).length

async function team(label: string, { age = 10, enabled = true, recordTasks = true }: { age?: number; enabled?: boolean; recordTasks?: boolean } = {}) {
  const name = `${label} Workspace`
  const creator = await den.signUp(`${label} Owner`)
  const { orgId, owner } = await den.createOrg(creator, name)
  const id = normalizeDenTypeId("organization", orgId)
  const teammate = await den.newMember(owner, orgId, `${label} Admin`, "admin")
  await db.update(OrganizationTable).set({ createdAt: daysAgo(age) }).where(eq(OrganizationTable.id, id))
  await db.update(MemberTable).set({ joinedAt: daysAgo(age) }).where(eq(MemberTable.organizationId, id))
  await db.update(AuthUserTable).set({ emailVerified: true })
    .where(inArray(AuthUserTable.id, [owner, teammate].map(member => normalizeDenTypeId("user", member.userId))))
  const feature = await den.setFeature(orgId, "onboardingEmails", enabled)
  assert.equal(feature.status, 200, summary(feature))

  const event = async (member: Member, overrides: Partial<Pick<typeof TelemetryEventTable.$inferInsert, "event_type" | "event_timestamp" | "source" | "session_id">> = {}) => {
    const idOfEvent = createDenTypeId("telemetryEvent")
    await db.insert(TelemetryEventTable).values({
      id: idOfEvent,
      org_id: id,
      member_id: normalizeDenTypeId("member", member.memberId),
      event_type: "task.started",
      event_timestamp: daysAgo(1),
      source: "app",
      session_id: idOfEvent,
      ...overrides,
    })
  }
  if (recordTasks) {
    await event(owner)
    await event(teammate, { event_type: "task.completed" })
  }
  return { name, orgId, id, owner, teammate, event }
}

test("only the verified owner gets the Team offer with the exact recent headcount, once per organization", async () => {
  const ready = await team("Ready", { age: 7 })
  await db.update(MemberTable).set({ role: "admin,owner" }).where(eq(MemberTable.id, normalizeDenTypeId("member", ready.owner.memberId)))
  await ready.event(ready.owner, { event_type: "task.failed" })
  assert.equal(await run(), 1)
  assert.equal(sentTo(ready.owner), 1)
  assert.equal(sentTo(ready.teammate), 0)

  const email = getLastDevEmail("onboardingUpgrade")
  assert.equal(email?.subject, `The Team plan for ${ready.name}`)
  assert.match(email?.html ?? "", /<p[^>]*>2 people in Ready Workspace ran tasks in OpenWork in the last two weeks\./)
  assert.match(email?.html ?? "", /add seats for \$10 per person per month/)
  assert.doesNotMatch(email?.html ?? "", /schedule tasks/)
  assert.ok(email?.html.includes(`${env.betterAuthUrl}/dashboard/billing?workbotOrganizationId=${ready.id}`))
  assert.match(email?.html ?? "", /\/v1\/email\/unsubscribe\?email=.*?topic=onboarding/)

  assert.equal(await run(), 0)
  assert.equal(sentTo(ready.owner), 1)
  await db.update(MemberTable).set({ role: "admin" }).where(eq(MemberTable.id, normalizeDenTypeId("member", ready.owner.memberId)))
  await db.update(MemberTable).set({ role: "owner" }).where(eq(MemberTable.id, normalizeDenTypeId("member", ready.teammate.memberId)))
  assert.equal(await run(), 0)
  assert.equal(sentTo(ready.teammate), 0)
})

test("a paid tier, a live subscription, an enterprise tier, or a sandbox makes a team ineligible", async () => {
  const ready = await team("Billing States")
  for (const tier of ["team", "enterprise"]) {
    await db.update(OrganizationTable).set({ metadata: { plan: { tier, source: "manual" } } }).where(eq(OrganizationTable.id, ready.id))
    assert.equal(await run(), 0)
  }
  await db.update(OrganizationTable).set({ metadata: { plan: { tier: "free" }, limits: { members: 8 } } }).where(eq(OrganizationTable.id, ready.id))
  const subscriptionId = createDenTypeId("orgSubscription")
  await db.insert(OrgSubscriptionTable).values({
    id: subscriptionId, organization_id: ready.id, type: "inference", status: "active",
    stripe_customer_id: "cus_fixture_upgrade", stripe_subscription_id: "sub_fixture_upgrade",
  })
  assert.equal(await run(), 0)
  await db.update(OrgSubscriptionTable).set({ status: "trialing" }).where(eq(OrgSubscriptionTable.id, subscriptionId))
  assert.equal(await run(), 0)
  for (const status of ["past_due", "unpaid", "paused"] as const) {
    await db.update(OrgSubscriptionTable).set({ status }).where(eq(OrgSubscriptionTable.id, subscriptionId))
    assert.equal(await run(), 0)
  }
  await db.update(OrgSubscriptionTable).set({ status: "canceled" }).where(eq(OrgSubscriptionTable.id, subscriptionId))
  const sandboxId = createDenTypeId("sandboxOrganization")
  await db.insert(SandboxOrganizationTable).values({
    id: sandboxId, organizationId: ready.id, createdByUserId: normalizeDenTypeId("user", ready.owner.userId),
    joinToken: sandboxId, memberLimit: 5, expiresAt: new Date(now.getTime() + DAY_MS),
  })
  assert.equal(await run(), 0)
  await db.delete(SandboxOrganizationTable).where(eq(SandboxOrganizationTable.id, sandboxId))
  assert.equal(await run(), 1, "a historic canceled subscription and a higher Free seat limit do not imply a paid plan")
  assert.equal(sentTo(ready.owner), 1)
})

test("old events, worker events, sessionless events, and removed or setup members do not count", async () => {
  const ready = await team("Task Signals", { age: 15, recordTasks: false })
  await ready.event(ready.owner)
  await ready.event(ready.owner)
  await ready.event(ready.teammate, { event_timestamp: daysAgo(15) })
  await ready.event(ready.teammate, { source: "worker" })
  await ready.event(ready.teammate, { session_id: null })
  await ready.event(ready.teammate, { event_type: "session.started" })
  assert.equal(await run(), 0)
  const memberId = normalizeDenTypeId("member", ready.teammate.memberId)
  await ready.event(ready.teammate, { event_type: "task.failed", event_timestamp: daysAgo(14) })
  await db.update(MemberTable).set({ removedAt: daysAgo(1) }).where(eq(MemberTable.id, memberId))
  assert.equal(await run(), 0)
  await db.update(MemberTable).set({ removedAt: null, isSetupAgent: true }).where(eq(MemberTable.id, memberId))
  assert.equal(await run(), 0)
  await db.update(MemberTable).set({ isSetupAgent: false, joinedAt: null }).where(eq(MemberTable.id, memberId))
  assert.equal(await run(), 0)
  await db.update(MemberTable).set({ joinedAt: daysAgo(13) }).where(eq(MemberTable.id, memberId))
  assert.equal(await run(), 0)
  await db.update(MemberTable).set({ joinedAt: daysAgo(14) }).where(eq(MemberTable.id, memberId))
  assert.equal(await run(), 1)
})

test("the owner must be verified and the workspace must be 7 to 60 days old", async () => {
  const young = await team("Young", { age: 6 })
  const old = await team("Old", { age: 61 })
  const atBoundary = await team("Unverified", { age: 60 })
  const ownerId = normalizeDenTypeId("user", atBoundary.owner.userId)
  await db.update(AuthUserTable).set({ emailVerified: false }).where(eq(AuthUserTable.id, ownerId))
  assert.equal(await run(), 0)
  assert.equal(sentTo(young.owner) + sentTo(old.owner) + sentTo(atBoundary.teammate), 0)
  await db.update(AuthUserTable).set({ emailVerified: true }).where(eq(AuthUserTable.id, ownerId))
  assert.equal(await run(), 1)
  assert.equal(sentTo(atBoundary.owner), 1)
  await db.update(OrganizationTable).set({ createdAt: now }).where(eq(OrganizationTable.id, young.id))
})

test("a bounded sweep advances past disabled organizations without counting them as sends", async () => {
  const off = await team("First Page Off", { age: 42, enabled: false })
  const first = await team("Second Page", { age: 32 })
  const second = await team("Third Page", { age: 22 })
  assert.equal(await run(now, 0), 0)
  assert.equal(await run(now, 1), 0)
  assert.equal(await run(now, 1), 1)
  assert.equal(sentTo(first.owner), 1)
  assert.equal(sentTo(second.owner), 0)
  assert.equal(await run(now, 1), 1)
  assert.equal(sentTo(second.owner), 1)
  assert.equal(sentTo(off.owner), 0)
  assert.equal(await run(), 0)
})

test("the feature gate and the onboarding opt-out both suppress delivery", async () => {
  const off = await team("Flag Off", { enabled: false })
  const quiet = await team("Opted Out")
  await recordLifecycleUnsubscribe(quiet.owner.email, "onboarding")
  assert.equal(await run(), 0)
  assert.equal(sentTo(off.owner) + sentTo(quiet.owner), 0)
})

test("a different lifecycle email delays this onboarding step for two days", async () => {
  const ready = await team("Frequency Cap")
  await db.insert(LifecycleEmailTable).values({
    kind: LIFECYCLE_EMAIL_KINDS.teamNudge, subjectKey: ready.id, recipient: ready.owner.email,
    status: "sent", createdAt: daysAgo(1), sentAt: daysAgo(1),
  })
  assert.equal(await run(), 0)
  assert.equal(sentTo(ready.owner), 0)
  assert.equal(await run(new Date(now.getTime() + 2 * DAY_MS)), 1)
  assert.equal(sentTo(ready.owner), 1)
})

test("pagination reaches the next owner of the same workspace when the first is capped", async () => {
  const ready = await team("Co-owners", { age: 60 })
  const teammateId = normalizeDenTypeId("member", ready.teammate.memberId)
  await db.update(MemberTable).set({ role: "owner" }).where(eq(MemberTable.id, teammateId))
  const first = normalizeDenTypeId("member", ready.owner.memberId) < teammateId ? ready.owner : ready.teammate
  const second = first === ready.owner ? ready.teammate : ready.owner
  await db.insert(LifecycleEmailTable).values({
    kind: LIFECYCLE_EMAIL_KINDS.onboardingConnect, subjectKey: first.userId, recipient: first.email,
    status: "sent", createdAt: daysAgo(1), sentAt: daysAgo(1),
  })
  assert.equal(await run(now, 1), 0)
  assert.equal(await run(now, 1), 1)
  assert.equal(sentTo(first), 0)
  assert.equal(sentTo(second), 1)
})
