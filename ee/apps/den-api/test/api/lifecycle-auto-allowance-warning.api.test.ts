import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { after, test } from "node:test"
import { eq } from "@openwork-ee/den-db/drizzle"
import { AuthUserTable, InferenceFreeUsageBucketTable as Bucket, InferenceFreeUsageTable as Usage, LifecycleEmailTable } from "@openwork-ee/den-db/schema"
import { freeInferenceDigest } from "@openwork-ee/utils/free-inference-digest"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { freeInferenceWindow, INFERENCE_FREE_MODEL_ID } from "@openwork/types/den/inference"
import { bootDen } from "./harness.js"

const den = await bootDen({ env: { DEN_DEPLOYMENT: "cloud", INFERENCE_FREE_ENABLED: "true", INFERENCE_FREE_WEEKLY_BUDGET_USD: "5" } })
after(() => den.close())
const { db } = await import("../../src/db.js")
const { env } = await import("../../src/env.js")
const { issueMemberFreeInferenceCredential } = await import("../../src/inference.js")
const { autoAllowanceWarningCampaign, autoAllowanceWarningSubjectKey, autoAllowanceWarningPercent } = await import("../../src/lifecycle-emails/campaigns/auto-allowance-warning.js")
const { recordLifecycleUnsubscribe } = await import("../../src/lifecycle-emails/ledger.js")
const { getLastDevEmail, listDevEmails } = await import("../../src/utils/email/send-email.js")

const template = "autoAllowanceWarning"
const limit = env.inferenceFree.weeklyLimitAmount
const run = (budget = 25, now = new Date()) => autoAllowanceWarningCampaign.run({ now, budget })

async function person(name: string, { enabled = true, verified = true } = {}) {
  const session = await den.signUp(name)
  const userId = normalizeDenTypeId("user", session.userId)
  await db.update(AuthUserTable).set({ emailVerified: verified }).where(eq(AuthUserTable.id, userId))
  async function workspace(label: string, flag: boolean) {
    const { orgId, owner } = await den.createOrg(session, label)
    if (flag) assert.equal((await den.setFeature(orgId, "usageAlertEmails", true)).status, 200)
    const organizationId = normalizeDenTypeId("organization", orgId)
    const memberId = normalizeDenTypeId("member", owner.memberId)
    const issued = await issueMemberFreeInferenceCredential({ organizationId, memberId, userId })
    assert.ok("credential" in issued)
    return {
      organization_id: organizationId,
      org_membership_id: memberId,
      inference_key_id: normalizeDenTypeId("inferenceKey", issued.credential.keyId),
    }
  }
  return { ...session, userId, workspace, first: await workspace(`${name} workspace`, enabled) }
}

type Person = Awaited<ReturnType<typeof person>>

async function recordUse(viewer: Person, charges: { amount: number; org?: Person["first"] }[], at = new Date()) {
  const { start, end } = freeInferenceWindow(at)
  const identity = freeInferenceDigest("member", viewer.userId)
  await db.insert(Bucket).values({
    id: freeInferenceDigest("free", ["usage", "member", identity, "weekly", start.toISOString()].join(":")),
    identity_hash: identity,
    window_start_at: start,
    window_end_at: end,
    limit_amount: limit,
    used_amount: charges.reduce((sum, charge) => sum + charge.amount, 0),
  })
  await db.insert(Usage).values(charges.map(({ amount, org = viewer.first }) => ({
    ...org, request_id: randomUUID(), principal_hash: identity, model_id: INFERENCE_FREE_MODEL_ID, amount, created_at: at,
  })))
}

function sentTo(viewer: Person) {
  return listDevEmails(template).filter(email => email.to === viewer.email).length
}

test("warns once for the person-wide allowance across workspaces, even during onboarding and after a recent email", async () => {
  const viewer = await person("Allowance due")
  const second = await viewer.workspace("Second workspace", true)
  const now = new Date()
  const { start, end } = freeInferenceWindow(now)
  await recordUse(viewer, [{ amount: 0.4 * limit }, { amount: 0.45 * limit, org: second }], now)
  await db.insert(LifecycleEmailTable).values([
    { kind: "team_nudge", subjectKey: viewer.userId, recipient: viewer.email, status: "sent", createdAt: now },
    { kind: autoAllowanceWarningCampaign.kind, subjectKey: autoAllowanceWarningSubjectKey(viewer.userId, freeInferenceWindow(new Date(start.getTime() - 1)).start), recipient: viewer.email, status: "sent" },
  ])

  assert.equal(await run(25, now), 1)
  assert.equal(sentTo(viewer), 1)
  const email = getLastDevEmail(template)
  assert.equal(email?.subject, "You've used 85% of your weekly Auto allowance")
  assert.ok(email?.html.includes("85%"))
  const date = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" }).format(end)
  assert.ok(email?.html.includes(`${date} at 12:00 AM UTC`))
  assert.match(email?.html ?? "", /Settings.*AI Providers/)
  assert.ok(email?.html.includes(new URL("/dashboard/my-usage", env.betterAuthUrl).href))
  assert.match(email?.html ?? "", /\/v1\/email\/unsubscribe\?email=.*topic=usage_alerts/)
  assert.equal(await run(25, now), 0)
  assert.equal(sentTo(viewer), 1)
})

test("skips used-up, below-threshold and previous-week allowances, feature-off, opt-outs and unverified addresses", async () => {
  const exhausted = await person("Allowance exhausted")
  const below = await person("Allowance below threshold")
  const stale = await person("Allowance previous week")
  const flagOff = await person("Allowance flag off", { enabled: false })
  const unsubscribed = await person("Allowance topic opt out")
  const unverified = await person("Allowance not verified", { verified: false })
  const now = new Date()
  await recordUse(exhausted, [{ amount: limit }], now)
  await recordUse(below, [{ amount: 0.8 * limit - 1 }], now)
  await recordUse(stale, [{ amount: 0.9 * limit }], new Date(freeInferenceWindow(now).start.getTime() - 1))
  for (const viewer of [flagOff, unsubscribed, unverified]) await recordUse(viewer, [{ amount: 0.9 * limit }], now)
  await recordLifecycleUnsubscribe(unsubscribed.email, "usage_alerts")

  assert.equal(await run(25, now), 0)
  for (const viewer of [exhausted, below, stale, flagOff, unsubscribed, unverified]) assert.equal(sentTo(viewer), 0)
})

test("includes exactly 80% and spends no more than the sweep's send budget", async () => {
  const first = await person("Allowance at threshold")
  const second = await person("Allowance also at threshold")
  const now = new Date()
  for (const viewer of [first, second]) await recordUse(viewer, [{ amount: 0.8 * limit }], now)
  assert.equal(await run(0, now), 0)
  assert.equal(await run(1, now), 1)
  assert.equal(sentTo(first) + sentTo(second), 1)
  assert.equal(await run(1, now), 1)
  assert.equal(sentTo(first) + sentTo(second), 2)
  assert.equal(getLastDevEmail(template)?.subject, "You've used 80% of your weekly Auto allowance")
  assert.equal(await run(1, now), 0)
  assert.equal(autoAllowanceWarningPercent(limit - 1, limit), 99)
})
