import assert from "node:assert/strict"
import { after, test } from "node:test"
import { eq, inArray } from "@openwork-ee/den-db/drizzle"
import { AuthUserTable, SandboxOrganizationTable as Sandbox } from "@openwork-ee/den-db/schema"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen, type Session } from "./harness.js"

const BOOKING_URL = "https://book.example.test/trial"
const den = await bootDen({ env: {
  DEN_DEPLOYMENT: "cloud", DEN_FEATURE_ENDED_SANDBOX_NOTICE: "", DEN_SANDBOX_BOOKING_URL: BOOKING_URL, EMAIL_URL: "", SMTP_HOST: "",
} })
after(() => den.close())
const { db } = await import("../../src/db.js")
const { env } = await import("../../src/env.js")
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

async function trial(name: string) {
  const creator = await den.signUp(`${name} creator`)
  const { orgId } = await den.createOrg(creator, `${name} Labs`)
  const id = createDenTypeId("sandboxOrganization")
  await db.insert(Sandbox).values({
    id, organizationId: normalizeDenTypeId("organization", orgId),
    createdByUserId: normalizeDenTypeId("user", creator.userId), joinToken: id,
    memberLimit: 5, expiresAt: new Date(Date.now() + 24 * HOUR_MS),
  })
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

test("Cloud members who joined a trial get one email with the booking link without enabling a feature", async () => {
  const sandbox = await trial("Run out")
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
  const sandbox = await trial("Renewed")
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

test("nobody is emailed when the trial was closed early, it ended long ago, or they unsubscribed", async () => {
  const early = await trial("Closed early")
  const earlyMember = await early.join("Dana")
  assert.ok(await closeSandbox(early.id))

  const old = await trial("Ended long ago")
  const oldMember = await old.join("Dana")
  await old.runOut()
  await db.update(Sandbox).set({ expiresAt: new Date(Date.now() - 80 * HOUR_MS), closedAt: new Date(Date.now() - 72 * HOUR_MS) }).where(eq(Sandbox.id, old.id))

  const quiet = await trial("Unsubscribed")
  const quietMember = await quiet.join("Dana")
  const heard = await quiet.join("Lee")
  await recordLifecycleUnsubscribe(quietMember.email)
  await quiet.runOut()

  assert.equal(await sendSandboxTrialEndedEmails(), 1)
  assert.equal(sentTo(earlyMember), 0)
  assert.equal(sentTo(oldMember), 0)
  assert.equal(sentTo(quietMember), 0)
  assert.equal(sentTo(heard), 1)
})

test("trial-ended emails default on for self-hosted organizations and respect an explicit opt-out", async () => {
  const deployment = env.features.deployment
  env.features.deployment = "self_hosted"
  try {
    const sandbox = await trial("Self-hosted trial")
    const member = await sandbox.join("Dana")
    await sandbox.runOut()

    const disabled = await trial("Self-hosted trial with the notice off")
    const disabledMember = await disabled.join("Dana")
    assert.equal((await den.setFeature(disabled.orgId, "endedSandboxNotice", false)).status, 200)
    await disabled.runOut()

    assert.equal(await sendSandboxTrialEndedEmails(), 1)
    assert.equal(sentTo(member), 1)
    assert.equal(sentTo(disabledMember), 0)
  } finally {
    env.features.deployment = deployment
  }
})
