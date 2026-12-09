import assert from "node:assert/strict"
import { after, test } from "node:test"
import { eq } from "@openwork-ee/den-db/drizzle"
import { AuthUserTable, ExternalIdentityTable, LifecycleEmailTable, MemberTable, OrganizationTable, TelemetryEventTable } from "@openwork-ee/den-db/schema"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen, summary } from "./harness.js"

const den = await bootDen({ env: { DEN_DEPLOYMENT: "cloud" } })
after(() => den.close())
const { db } = await import("../../src/db.js")
const { env } = await import("../../src/env.js")
const { onboardingFirstTaskCampaign: campaign } = await import("../../src/lifecycle-emails/campaigns/onboarding-first-task.js")
const { recordLifecycleUnsubscribe } = await import("../../src/lifecycle-emails/ledger.js")
const { LIFECYCLE_EMAIL_KINDS } = await import("../../src/lifecycle-emails/policy.js")
const { getLastDevEmail, listDevEmails } = await import("../../src/utils/email/send-email.js")

const HOUR_MS = 3_600_000
const now = new Date()
const run = (budget = 25) => campaign.run({ now, budget })
const sentTo = (email: string) => listDevEmails("onboardingFirstTask").filter(entry => entry.to === email).length

async function signUp(name: string, options: { ageMs?: number; verified?: boolean; email?: string } = {}) {
  const session = await den.signUp(name, options.email)
  const userId = normalizeDenTypeId("user", session.userId)
  await db.update(AuthUserTable).set({
    createdAt: new Date(now.getTime() - (options.ageMs ?? HOUR_MS)),
    emailVerified: options.verified ?? true,
  }).where(eq(AuthUserTable.id, userId))
  return { session, userId, email: session.email }
}

async function candidate(name: string, options: Parameters<typeof signUp>[1] & { enabled?: boolean } = {}) {
  const user = await signUp(name, options)
  const { orgId, owner } = await den.createOrg(user.session, `${name} Labs`)
  if (options.enabled !== false) {
    assert.equal((await den.setFeature(orgId, "onboardingEmails", true)).status, 200)
  }
  return { ...user, orgId, memberId: normalizeDenTypeId("member", owner.memberId) }
}

function checkEmail(to: string) {
  const email = getLastDevEmail("onboardingFirstTask")
  assert.ok(email)
  assert.equal(email.to, to)
  assert.equal(email.subject, "Turn your notes into an action plan")
  assert.match(email.html, /Auto, a free model with a weekly allowance/)
  assert.match(email.html, /save them in action-plan\.md/)
  assert.match(email.html, /\/v1\/email\/unsubscribe\?email=[^"\s]+&amp;topic=onboarding/)
  return email.html
}

test("at one hour the first-task email gives a download and one prompt, once per user", async () => {
  const due = await candidate("Ready to start")
  assert.equal(await run(0), 0)
  assert.equal(await run(1), 1)
  const html = checkEmail(due.email)
  assert.match(html, /Download OpenWork/)
  assert.match(html, /href="https:\/\/openworklabs\.com\/download"/)
  assert.equal(await run(), 0)
  const [record] = await db.select().from(LifecycleEmailTable).where(eq(LifecycleEmailTable.subjectKey, due.userId))
  assert.equal(record?.kind, LIFECYCLE_EMAIL_KINDS.onboardingFirstTask)
  assert.equal(record?.status, "sent")
  assert.equal(sentTo(due.email), 1)
})

test("a signed-in desktop record in another organization selects the open variant", async () => {
  const due = await candidate("Already installed")
  const second = await den.createOrg(due.session, "Desktop organization")
  const secondMemberId = normalizeDenTypeId("member", second.owner.memberId)
  await db.update(MemberTable).set({ createdAt: new Date(now.getTime() - HOUR_MS) }).where(eq(MemberTable.id, due.memberId))
  await db.update(MemberTable).set({ createdAt: now }).where(eq(MemberTable.id, secondMemberId))
  const report = await den.as(due.session, second.orgId)("PUT", "/v1/remote-devices/this-computer", {
    installId: "desktop-first-task-test", label: "Desktop", platform: "darwin", appVersion: "1.4.0",
  })
  assert.equal(report.status, 200, summary(report))
  assert.equal(await run(), 1)
  const html = checkEmail(due.email)
  assert.ok(html.includes(`href="${new URL("/dashboard", env.betterAuthUrl).href}"`))
  assert.match(html, /Go to your workspace/)
  assert.doesNotMatch(html, /Download OpenWork/)
})

test("a qualifying app task after joining any organization suppresses the email, even a failed task", async () => {
  const done = await candidate("Already ran a task")
  const second = await den.createOrg(done.session, "Task organization")
  const memberId = normalizeDenTypeId("member", second.owner.memberId)
  const eventAt = new Date(now.getTime() - HOUR_MS / 2)
  await db.update(MemberTable).set({ createdAt: new Date(now.getTime() - HOUR_MS), joinedAt: new Date(now.getTime() - HOUR_MS) })
    .where(eq(MemberTable.id, done.memberId))
  await db.update(MemberTable).set({ createdAt: eventAt, joinedAt: eventAt }).where(eq(MemberTable.id, memberId))
  await db.insert(TelemetryEventTable).values({
    id: createDenTypeId("telemetryEvent"), org_id: normalizeDenTypeId("organization", second.orgId), member_id: memberId,
    event_type: "task.failed", event_timestamp: eventAt, session_id: "task-session", source: "app",
  })
  assert.equal(await run(), 0)
  assert.equal(sentTo(done.email), 0)
})

test("worker events, sessionless app tasks, and pre-membership tasks do not count as activation", async () => {
  const due = await candidate("No qualifying task")
  const joinedAt = new Date(now.getTime() - HOUR_MS / 2)
  await db.update(MemberTable).set({ joinedAt }).where(eq(MemberTable.id, due.memberId))
  await db.insert(TelemetryEventTable).values([
    { source: "worker", session_id: "worker-session", event_timestamp: joinedAt },
    { source: "app", session_id: null, event_timestamp: joinedAt },
    { source: "app", session_id: "pre-membership", event_timestamp: new Date(joinedAt.getTime() - 1) },
  ].map(event => ({
    id: createDenTypeId("telemetryEvent"), org_id: normalizeDenTypeId("organization", due.orgId), member_id: due.memberId,
    event_type: "task.completed", ...event,
  })))
  assert.equal(await run(), 1)
  assert.equal(sentTo(due.email), 1)
})

test("send only within the signup window and with a verified address and an active human membership", async () => {
  const early = await candidate("Too early", { ageMs: HOUR_MS - 1 })
  const late = await candidate("Too late", { ageMs: 7 * 24 * HOUR_MS + 1 })
  const unverified = await candidate("Not verified", { verified: false })
  const example = await candidate("Example address", { email: "first-task@example.com" })
  const noOrg = await signUp("Without membership")
  const removed = await candidate("Removed membership")
  await db.update(MemberTable).set({ removedAt: now }).where(eq(MemberTable.id, removed.memberId))
  const setup = await candidate("Setup agent")
  await db.update(MemberTable).set({ isSetupAgent: true }).where(eq(MemberTable.id, setup.memberId))
  const invited = await candidate("Has not joined")
  await db.update(MemberTable).set({ joinedAt: null }).where(eq(MemberTable.id, invited.memberId))
  assert.equal(await run(), 0)
  for (const idle of [early, late, unverified, example, noOrg, removed, setup, invited]) assert.equal(sentTo(idle.email), 0)
})

test("uses the oldest active membership for the flag, and respects opt-outs and the two-day cap", async () => {
  const off = await candidate("Oldest flag off", { enabled: false })
  await db.update(MemberTable).set({ createdAt: new Date(now.getTime() - HOUR_MS) }).where(eq(MemberTable.id, off.memberId))
  const second = await den.createOrg(off.session, "Flag on organization")
  await db.update(MemberTable).set({ createdAt: now }).where(eq(MemberTable.id, normalizeDenTypeId("member", second.owner.memberId)))
  assert.equal((await den.setFeature(second.orgId, "onboardingEmails", true)).status, 200)
  const topicOptOut = await candidate("Onboarding opt out")
  await recordLifecycleUnsubscribe(topicOptOut.email, "onboarding")
  const allOptOut = await candidate("All opt out")
  await recordLifecycleUnsubscribe(allOptOut.email)
  const recent = await candidate("Recently emailed")
  await db.insert(LifecycleEmailTable).values({
    kind: LIFECYCLE_EMAIL_KINDS.teamNudge, subjectKey: recent.orgId,
    recipient: recent.email, status: "sent", sentAt: now, createdAt: now,
  })
  assert.equal(await run(), 0)
  for (const idle of [off, topicOptOut, allOptOut, recent]) assert.equal(sentTo(idle.email), 0)
})

test("a claim reminder can delay first-task beyond 48 hours without losing it", async () => {
  const signup = new Date(now.getTime() - 49 * HOUR_MS)
  const claimAt = new Date(signup.getTime() + 20 * HOUR_MS)
  const due = await candidate("Claimed workspace", { ageMs: 49 * HOUR_MS })
  await db.insert(LifecycleEmailTable).values({
    kind: LIFECYCLE_EMAIL_KINDS.claimReminder, subjectKey: due.orgId,
    recipient: due.email, status: "sent", sentAt: claimAt, createdAt: claimAt,
  })
  assert.equal(await run(), 0)
  await campaign.run({ now: new Date(claimAt.getTime() + 48 * HOUR_MS + 1), budget: 25 })
  assert.equal(sentTo(due.email), 1)
})

test("enterprise and SSO/SCIM members are excluded even if their oldest workspace is personal", async () => {
  for (const managed of ["enterprise", "scim", "sso"] as const) {
    const due = await candidate(`Managed ${managed}`)
    const second = await den.createOrg(due.session, "Company workspace")
    const organizationId = normalizeDenTypeId("organization", second.orgId)
    if (managed === "enterprise") {
      await db.update(OrganizationTable).set({ metadata: { plan: { tier: "enterprise", source: "manual" } } })
        .where(eq(OrganizationTable.id, organizationId))
    } else {
      await db.insert(ExternalIdentityTable).values({
        id: createDenTypeId("externalIdentity"), organizationId, userId: due.userId, source: managed,
        ...(managed === "scim" ? { scimProviderId: "fixture-provider" } : { ssoProviderId: "fixture-provider" }),
      })
    }
    await run()
    assert.equal(sentTo(due.email), 0)
  }
})

test("a full flag-off page does not block later first-task candidates", async () => {
  const blocked = await candidate("First page disabled", { enabled: false })
  const due = await candidate("Next first-task page", { ageMs: 2 * HOUR_MS })
  assert.equal(await run(1), 0)
  for (let sweep = 0; sweep < 5 && !sentTo(due.email); sweep++) await run(1)
  assert.equal(sentTo(blocked.email), 0)
  assert.equal(sentTo(due.email), 1)
})
