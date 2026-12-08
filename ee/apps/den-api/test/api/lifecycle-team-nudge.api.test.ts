import assert from "node:assert/strict"
import { after, test } from "node:test"
import { and, eq } from "@openwork-ee/den-db/drizzle"
import { AuthUserTable, LifecycleEmailTable, MemberTable, OrganizationTable, TelemetryEventTable } from "@openwork-ee/den-db/schema"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen, type Session } from "./harness.js"

const den = await bootDen({ env: { DEN_DEPLOYMENT: "cloud" } })
after(() => den.close())
const { db } = await import("../../src/db.js")
const { runLifecycleEmailsOnce, sendTeamNudges } = await import("../../src/lifecycle-emails/index.js")
const { recordLifecycleUnsubscribe } = await import("../../src/lifecycle-emails/ledger.js")
const { getLastDevEmail, listDevEmails } = await import("../../src/utils/email/send-email.js")

const DAY_MS = 86_400_000
const now = new Date()
const daysFromNow = (days: number) => new Date(now.getTime() + days * DAY_MS)

async function soloOrganization(name: string, ageInDays = 5) {
  const { orgId, owner } = await den.createOrg(await den.signUp(name), name)
  const organizationId = normalizeDenTypeId("organization", orgId)
  const memberId = normalizeDenTypeId("member", owner.memberId)
  const createdAt = daysFromNow(-ageInDays)
  await db.update(OrganizationTable).set({ createdAt }).where(eq(OrganizationTable.id, organizationId))
  await db.update(MemberTable).set({ joinedAt: createdAt }).where(eq(MemberTable.id, memberId))
  await db.update(AuthUserTable).set({ createdAt, emailVerified: true }).where(eq(AuthUserTable.id, normalizeDenTypeId("user", owner.userId)))
  // The team nudge itself is not behind a feature; the other onboarding steps in the sequence test are.
  assert.equal((await den.setFeature(orgId, "onboardingEmails", true)).status, 200)

  const task = async (overrides: Partial<typeof TelemetryEventTable.$inferInsert> = {}) => {
    await db.insert(TelemetryEventTable).values({
      id: createDenTypeId("telemetryEvent"),
      org_id: organizationId,
      member_id: memberId,
      event_type: "task.started",
      source: "app",
      session_id: "test-session",
      event_timestamp: daysFromNow(-3),
      ...overrides,
    })
  }
  const nudgeRows = () => db.select().from(LifecycleEmailTable).where(and(
    eq(LifecycleEmailTable.kind, "team_nudge"),
    eq(LifecycleEmailTable.subjectKey, organizationId),
  ))
  return { orgId, organizationId, owner, task, nudgeRows }
}

function sentTo(session: Session) {
  return listDevEmails("teamNudge").filter(entry => entry.to === session.email).length
}

async function recordEmailYesterday(recipient: string) {
  await db.insert(LifecycleEmailTable).values({
    kind: "onboarding_first_task",
    subjectKey: recipient,
    recipient,
    status: "sent",
    createdAt: daysFromNow(-1),
    sentAt: daysFromNow(-1),
  })
}

test("an activated solo owner gets one team nudge, even with an opt-out for another topic", async () => {
  const org = await soloOrganization("First Task Labs")
  await org.task()
  await recordLifecycleUnsubscribe(org.owner.email, "usage_alerts")

  assert.equal(await sendTeamNudges(now), 1)
  const email = getLastDevEmail("teamNudge")
  assert.ok(email)
  assert.equal(email.to, org.owner.email)
  assert.equal(email.subject, "Bring your team into First Task Labs")
  assert.match(email.html, /only member so far/)
  assert.ok(email.html.includes(`/dashboard/members?workbotOrganizationId=${org.organizationId}`))
  assert.match(email.html, /Invite teammates/)
  assert.match(email.html, /\/v1\/email\/unsubscribe\?email=[^" ]+&amp;topic=onboarding/)
  assert.deepEqual((await org.nudgeRows()).map(row => row.status), ["sent"])

  assert.equal(await sendTeamNudges(daysFromNow(3)), 0)
  assert.equal(sentTo(org.owner), 1)
})

test("a solo owner needs their own app task with a session in this organization", async () => {
  const org = await soloOrganization("No Task Labs")
  assert.equal(await sendTeamNudges(now), 0)
  await org.task({ event_type: "user.active" })
  await org.task({ session_id: null })
  await org.task({ source: "worker" })
  await org.task({ member_id: createDenTypeId("member") })
  await org.task({ org_id: createDenTypeId("organization") })
  await org.task({ event_timestamp: daysFromNow(-6) })
  await org.task({ event_timestamp: daysFromNow(-2) })

  assert.equal(await sendTeamNudges(now), 0)
  assert.equal(sentTo(org.owner), 0)
  assert.deepEqual(await org.nudgeRows(), [])
})

test("a recent lifecycle email defers the team nudge without reserving it", async () => {
  const org = await soloOrganization("Recent Email Labs")
  await org.task()
  await recordEmailYesterday(org.owner.email)

  assert.equal(await sendTeamNudges(now), 0)
  assert.deepEqual(await org.nudgeRows(), [])
  // Other owners in this file become due by then too, so check this owner rather than the count.
  await sendTeamNudges(daysFromNow(2))
  assert.equal(sentTo(org.owner), 1)
  assert.deepEqual((await org.nudgeRows()).map(row => row.status), ["sent"])
})

test("onboarding and full opt-outs both suppress the nudge", async () => {
  const topic = await soloOrganization("Topic Opt Out Labs")
  const full = await soloOrganization("Full Opt Out Labs")
  await topic.task()
  await full.task()
  await recordLifecycleUnsubscribe(topic.owner.email, "onboarding")
  await recordLifecycleUnsubscribe(full.owner.email)

  assert.equal(await sendTeamNudges(now), 0)
  assert.deepEqual(await topic.nudgeRows(), [])
  assert.deepEqual(await full.nudgeRows(), [])
})

test("an invitation or a second human member independently suppresses the nudge", async () => {
  const invited = await soloOrganization("Invitation Labs")
  const joined = await soloOrganization("Teammate Labs")
  await invited.task()
  await joined.task()
  const invitation = await den.request(invited.owner.token, "POST", "/v1/invitations", {
    orgId: invited.orgId,
    body: { email: "future-teammate@example.test", role: "member" },
  })
  assert.ok(invitation.status < 300, invitation.text)

  const teammate = await den.signUp("Joined Without Invitation")
  const teammateId = createDenTypeId("member")
  await db.insert(MemberTable).values({
    id: teammateId,
    organizationId: joined.organizationId,
    userId: normalizeDenTypeId("user", teammate.userId),
  })
  assert.equal(await sendTeamNudges(now), 0)
  assert.deepEqual(await invited.nudgeRows(), [])
  assert.deepEqual(await joined.nudgeRows(), [])
  await db.update(MemberTable).set({ removedAt: now }).where(eq(MemberTable.id, teammateId))
  assert.equal(await sendTeamNudges(now), 0, "the owner already brought another person into this workspace")
})

test("a deferred nudge expires once the organization is older than 14 days", async () => {
  const org = await soloOrganization("Late Activation Labs", 13)
  await org.task()
  await recordEmailYesterday(org.owner.email)

  assert.equal(await sendTeamNudges(now), 0)
  assert.deepEqual(await org.nudgeRows(), [])
  assert.equal(await sendTeamNudges(daysFromNow(2)), 0)
  assert.deepEqual(await org.nudgeRows(), [])
})

test("a full skipped team-nudge page does not starve the next workspace", async () => {
  // At 14 days the fixture sorts ahead of the capped candidate from the expiry test.
  const blocked = await soloOrganization("Capped", 14)
  const eligible = await soloOrganization("Not Capped", 14)
  await db.update(OrganizationTable).set({ createdAt: new Date(daysFromNow(-14).getTime() + 1) })
    .where(eq(OrganizationTable.id, eligible.organizationId))
  await blocked.task()
  await eligible.task()
  await recordEmailYesterday(blocked.owner.email)
  assert.equal(await sendTeamNudges(now, 1), 0)
  assert.equal(await sendTeamNudges(now, 1), 1)
  assert.equal(sentTo(blocked.owner), 0)
  assert.equal(sentTo(eligible.owner), 1)
})

test("one new owner can receive the four tips in order without violating the cap", async () => {
  const org = await soloOrganization("Onboarding sequence", 0)
  const inbox = () => listDevEmails().filter(email => email.to === org.owner.email).reverse()
    .map(email => email.template)
    .filter(template => ["onboardingFirstTask", "onboardingConnect", "teamNudge", "onboardingUpgrade"].includes(template))
  let deliveries = 0
  async function sweep(day: number) {
    const at = daysFromNow(day)
    await runLifecycleEmailsOnce(at)
    // Ledger reservations use the database clock, not the sweep's injected eligibility clock.
    if (inbox().length > deliveries) {
      deliveries = inbox().length
      const kind = { onboardingFirstTask: "onboarding_first_task", onboardingConnect: "onboarding_connect", teamNudge: "team_nudge", onboardingUpgrade: "onboarding_upgrade" } as const
      const last = inbox().at(-1) as keyof typeof kind
      await db.update(LifecycleEmailTable).set({ createdAt: at, sentAt: at }).where(and(
        eq(LifecycleEmailTable.kind, kind[last]), eq(LifecycleEmailTable.recipient, org.owner.email),
      ))
    }
  }
  await sweep(1 / 24)
  assert.deepEqual(inbox(), ["onboardingFirstTask"])
  await org.task({ event_timestamp: daysFromNow(0.5) })
  await sweep(1.5)
  assert.deepEqual(inbox(), ["onboardingFirstTask"], "connect is due but capped by the first-task email")
  await sweep(2.05)
  assert.deepEqual(inbox(), ["onboardingFirstTask", "onboardingConnect"])
  await sweep(4)
  assert.deepEqual(inbox(), ["onboardingFirstTask", "onboardingConnect"], "team is due but capped by the connect email")
  await sweep(4.1)
  assert.deepEqual(inbox(), ["onboardingFirstTask", "onboardingConnect", "teamNudge"])
  const teammate = await den.newMember(org.owner, org.orgId, "Sequence teammate", "member")
  await db.insert(TelemetryEventTable).values({
    id: createDenTypeId("telemetryEvent"), org_id: org.organizationId, member_id: normalizeDenTypeId("member", teammate.memberId),
    event_type: "task.completed", source: "app", session_id: "teammate-session", event_timestamp: daysFromNow(5),
  })
  await sweep(7)
  await sweep(10)
  assert.deepEqual(inbox(), ["onboardingFirstTask", "onboardingConnect", "teamNudge", "onboardingUpgrade"])
})
