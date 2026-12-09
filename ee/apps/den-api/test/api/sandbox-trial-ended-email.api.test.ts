import assert from "node:assert/strict"
import { after, test } from "node:test"
import { eq, inArray } from "@openwork-ee/den-db/drizzle"
import { AuthUserTable, SandboxOrganizationTable as Sandbox } from "@openwork-ee/den-db/schema"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen, type Session } from "./harness.js"

const BOOKING_URL = "https://book.example.test/trial"
const den = await bootDen({ env: { DEN_SANDBOX_BOOKING_URL: BOOKING_URL } })
after(() => den.close())
const { db } = await import("../../src/db.js")
const { closeExpiredSandboxes, closeSandbox, extendSandbox, startSandboxExpiryLoop } = await import("../../src/sandbox-organizations.js")
const { isLifecycleUnsubscribed, recordLifecycleUnsubscribe } = await import("../../src/lifecycle-emails/ledger.js")
const { sendSandboxTrialEndedEmails } = await import("../../src/lifecycle-emails/sandbox-trial-ended.js")
const { getLastDevEmail, listDevEmails } = await import("../../src/utils/email/send-email.js")

const HOUR_MS = 3_600_000

function sentTo(session: Session) {
  return listDevEmails("sandboxTrialEnded").filter(entry => entry.to === session.email).length
}

async function verify(...sessions: Session[]) {
  await db.update(AuthUserTable).set({ emailVerified: true })
    .where(inArray(AuthUserTable.id, sessions.map(session => normalizeDenTypeId("user", session.userId))))
}

async function trial(name: string, options: { enabled: boolean }) {
  const creator = await den.signUp(`${name} creator`)
  const { orgId } = await den.createOrg(creator, `${name} Labs`)
  const id = createDenTypeId("sandboxOrganization")
  await db.insert(Sandbox).values({
    id, organizationId: normalizeDenTypeId("organization", orgId),
    createdByUserId: normalizeDenTypeId("user", creator.userId), joinToken: id,
    memberLimit: 5, expiresAt: new Date(Date.now() + 24 * HOUR_MS),
  })
  if (options.enabled) assert.equal((await den.setFeature(orgId, "endedSandboxNotice", true)).status, 200)
  await verify(creator)
  const join = async (memberName: string) => {
    const member = await den.newMember(creator, orgId, `${name} ${memberName}`)
    await verify(member)
    return member
  }
  const runOut = async (agoMs = HOUR_MS) => {
    await db.update(Sandbox).set({ expiresAt: new Date(Date.now() - agoMs), closedAt: null }).where(eq(Sandbox.id, id))
    await closeExpiredSandboxes()
  }
  return { id, orgId, creator, join, runOut, name: `${name} Labs` }
}

test("people who joined a trial get one email with the booking link when it runs out", async () => {
  const sandbox = await trial("Run out", { enabled: true })
  const dana = await sandbox.join("Dana")
  const lee = await sandbox.join("Lee")

  assert.equal(await sendSandboxTrialEndedEmails(), 0)

  await db.update(Sandbox).set({ expiresAt: new Date(Date.now() - HOUR_MS) }).where(eq(Sandbox.id, sandbox.id))
  const stop = startSandboxExpiryLoop()
  await stop()
  assert.equal(sentTo(dana), 1)
  assert.equal(sentTo(lee), 1)
  assert.equal(sentTo(sandbox.creator), 0)

  const email = getLastDevEmail("sandboxTrialEnded")
  assert.equal(email?.subject, `Your ${sandbox.name} trial has ended`)
  assert.match(email?.html ?? "", /Book a call/)
  assert.ok(email?.html.includes(BOOKING_URL))
  const unsubscribeHref = email?.html.match(/href="([^"]*\/v1\/email\/unsubscribe\?email=[^"]+)"/)?.[1]
  assert.ok(unsubscribeHref)
  const unsubscribe = new URL(unsubscribeHref.replaceAll("&amp;", "&"))
  assert.equal(unsubscribe.searchParams.has("topic"), false)
  const response = await den.request(null, "GET", `${unsubscribe.pathname}${unsubscribe.search}`)
  assert.equal(response.status, 200)
  assert.ok(email?.to)
  assert.equal(await isLifecycleUnsubscribed(email.to), true)

  assert.equal(await sendSandboxTrialEndedEmails(), 0)
  assert.equal(sentTo(dana), 1)
})

test("a trial that is reopened and runs out again emails again", async () => {
  const sandbox = await trial("Renewed", { enabled: true })
  const dana = await sandbox.join("Dana")
  await sandbox.runOut()
  await sendSandboxTrialEndedEmails()
  assert.equal(sentTo(dana), 1)

  assert.ok(await extendSandbox(sandbox.id, 7))
  assert.equal(await sendSandboxTrialEndedEmails(), 0)

  await new Promise(resolve => setTimeout(resolve, 5))
  await sandbox.runOut()
  assert.equal(await sendSandboxTrialEndedEmails(), 1)
  assert.equal(sentTo(dana), 2)
})

test("nobody is emailed when the notice is off, the trial was closed early, it ended long ago, or they unsubscribed", async () => {
  const off = await trial("Notice off", { enabled: false })
  const offMember = await off.join("Dana")
  await off.runOut()

  const early = await trial("Closed early", { enabled: true })
  const earlyMember = await early.join("Dana")
  assert.ok(await closeSandbox(early.id))

  const old = await trial("Ended long ago", { enabled: true })
  const oldMember = await old.join("Dana")
  await old.runOut()
  await db.update(Sandbox).set({ expiresAt: new Date(Date.now() - 80 * HOUR_MS), closedAt: new Date(Date.now() - 72 * HOUR_MS) }).where(eq(Sandbox.id, old.id))

  const quiet = await trial("Unsubscribed", { enabled: true })
  const quietMember = await quiet.join("Dana")
  const heard = await quiet.join("Lee")
  await recordLifecycleUnsubscribe(quietMember.email)
  await quiet.runOut()

  assert.equal(await sendSandboxTrialEndedEmails(), 1)
  assert.equal(sentTo(offMember), 0)
  assert.equal(sentTo(earlyMember), 0)
  assert.equal(sentTo(oldMember), 0)
  assert.equal(sentTo(quietMember), 0)
  assert.equal(sentTo(heard), 1)
})
