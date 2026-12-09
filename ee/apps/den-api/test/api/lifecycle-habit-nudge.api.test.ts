import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { after, test } from "node:test"
import { eq } from "@openwork-ee/den-db/drizzle"
import {
  AuthUserTable,
  ExternalMcpConnectionAccessGrantTable as Grant,
  ExternalMcpConnectionTable as Connection,
  LifecycleEmailTable,
} from "@openwork-ee/den-db/schema"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen, type Member } from "./harness.js"

const den = await bootDen({ env: { DEN_DEPLOYMENT: "cloud" } })
after(() => den.close())
const { db } = await import("../../src/db.js")
const { HABIT_NUDGE_TRIGGER, habitNudgeCampaign } = await import("../../src/lifecycle-emails/campaigns/habit-nudge.js")
const { recordLifecycleUnsubscribe } = await import("../../src/lifecycle-emails/ledger.js")
const { getLastDevEmail, listDevEmails } = await import("../../src/utils/email/send-email.js")
const { recordWorkbotConnection } = await import("../../src/workbot/telemetry.js")

const DAY_MS = 86_400_000
const ENDPOINT = "https://notes.example.test/mcp"
const run = (now = new Date(), budget = 25) => habitNudgeCampaign.run({ now, budget })

async function workspace(name: string, options: { feature?: boolean; ownerAgeDays?: number; verified?: boolean } = {}) {
  const ownerSession = await den.signUp(`${name} Owner`)
  const { orgId, owner } = await den.createOrg(ownerSession, name)
  const organizationId = normalizeDenTypeId("organization", orgId)
  await db.update(AuthUserTable).set({
    emailVerified: options.verified ?? true,
    createdAt: new Date(Date.now() - (options.ownerAgeDays ?? 21) * DAY_MS),
  }).where(eq(AuthUserTable.id, normalizeDenTypeId("user", owner.userId)))
  assert.equal((await den.setFeature(orgId, "usageAlertEmails", options.feature ?? true)).status, 200)
  const members = []
  for (const nameSuffix of ["One", "Two", "Three"]) members.push(await den.newMember(owner, orgId, `${name} ${nameSuffix}`))

  async function registration(member: Member, options: { url?: string; orgWide?: boolean; createdAt?: Date } = {}) {
    const id = createDenTypeId("externalMcpConnection")
    const memberId = normalizeDenTypeId("member", member.memberId)
    await db.insert(Connection).values({
      id,
      organizationId,
      name: "Example Notes",
      url: options.url ?? ENDPOINT,
      authType: "oauth",
      credentialMode: "per_member",
      createdByOrgMembershipId: memberId,
      createdAt: options.createdAt ?? new Date(),
    })
    await db.insert(Grant).values({
      id: createDenTypeId("externalMcpConnectionAccessGrant"),
      organizationId,
      externalMcpConnectionId: id,
      orgMembershipId: options.orgWide ? null : memberId,
      orgWide: options.orgWide ?? false,
      createdByOrgMembershipId: memberId,
    })
    return id
  }

  function signIn(member: Member, connectionId: string) {
    return recordWorkbotConnection({ organizationId, memberId: member.memberId }, {
      attemptId: randomUUID(), connectionId, appId: "external_mcp",
    })
  }

  async function qualify() {
    for (const member of members) await signIn(member, await registration(member))
  }
  return { owner, members, registration, signIn, qualify }
}

test("the owner gets one nudge with the real count and keeps the same ledger key", async () => {
  const org = await workspace("Notes Lab")
  await org.qualify()
  await org.signIn(org.owner, await org.registration(org.owner))
  const now = new Date()
  assert.equal(await run(now, 0), 0)
  assert.equal(await run(now, 1), 1)

  const email = getLastDevEmail("habitNudge")
  assert.equal(email?.to, org.owner.email)
  assert.equal(email?.subject, "Set up one connector for your team")
  assert.match(email?.html ?? "", /In the last 3 days, 4 people in Notes Lab added and signed in to separate connectors for the same service\./)
  assert.doesNotMatch(email?.html ?? "", /Example Notes|notes\.example\.test/)
  assert.match(email?.html ?? "", /Each person signs in/)
  assert.match(email?.html ?? "", /\/docs\/cloud\/share-with-your-team\/shared-mcp-connections#add-a-connector/)
  assert.match(email?.html ?? "", /\/v1\/email\/unsubscribe\?email=.*topic=onboarding/)
  const [record] = await db.select().from(LifecycleEmailTable).where(eq(LifecycleEmailTable.kind, "habit_nudge"))
  assert.equal(record?.subjectKey, `${HABIT_NUDGE_TRIGGER}:${org.owner.userId}`)
  assert.equal(await run(now), 0)
  assert.equal(await run(new Date(now.getTime() + 2 * DAY_MS + 60_000)), 0)
  assert.equal(listDevEmails("habitNudge").length, 1)
})

test("an existing shared registration makes the nudge unnecessary", async () => {
  const org = await workspace("Already Shared")
  await org.qualify()
  await org.registration(org.owner, { orgWide: true })
  assert.equal(await run(), 0)
})

test("repeat sign-ins, a different endpoint, and stale registrations do not count as a third recent personal setup", async () => {
  const org = await workspace("Insufficient Evidence")
  const [one, two, three] = org.members
  assert.ok(one && two && three)
  const registration = await org.registration(one)
  await org.signIn(one, registration)
  await org.signIn(one, registration)
  await org.signIn(two, registration)
  await org.signIn(two, await org.registration(two))
  await org.signIn(three, await org.registration(three, { url: `${ENDPOINT}/other` }))
  await org.signIn(three, await org.registration(three, { createdAt: new Date(Date.now() - 4 * DAY_MS) }))
  assert.equal(await run(), 0)
})

test("the feature flag, topic opt-out, verified-email requirement and onboarding window are respected", async () => {
  const off = await workspace("Flag Off", { feature: false })
  const silent = await workspace("Opted Out")
  const newOrg = await workspace("Still Onboarding", { ownerAgeDays: 2 })
  const unverified = await workspace("Not Verified", { verified: false })
  await recordLifecycleUnsubscribe(silent.owner.email, "onboarding")
  for (const org of [off, silent, newOrg, unverified]) await org.qualify()
  assert.equal(await run(), 0)
})

test("the frequency cap delays a nudge without spending the once-ever send", async () => {
  const org = await workspace("Capped Org")
  await org.qualify()
  const now = new Date()
  await db.insert(LifecycleEmailTable).values({
    kind: "team_nudge",
    subjectKey: org.owner.userId,
    recipient: org.owner.email,
    status: "sent",
    createdAt: now,
    sentAt: now,
  })
  assert.equal(await run(now), 0)
  assert.equal(await run(new Date(now.getTime() + 2 * DAY_MS + 60_000)), 1)
  assert.equal(getLastDevEmail("habitNudge")?.to, org.owner.email)
})
