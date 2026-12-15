import assert from "node:assert/strict"
import { after, test } from "node:test"
import { and, eq } from "@openwork-ee/den-db/drizzle"
import { LifecycleEmailTable } from "@openwork-ee/den-db/schema"
import { bootDen } from "./harness.js"
import { LIFECYCLE_EMAIL_KINDS as KINDS, LIFECYCLE_FREQUENCY_CAP_MS, normalizeEmailAddress, unsubscribeKindFor } from "../../src/lifecycle-emails/policy.js"
import type { LifecycleDelivery } from "../../src/lifecycle-emails/campaigns/deliver.js"

const den = await bootDen({ env: { DEN_DEPLOYMENT: "cloud" } })
after(() => den.close())
const { db } = await import("../../src/db.js")
const { deliverLifecycleEmail } = await import("../../src/lifecycle-emails/campaigns/deliver.js")
const { recordLifecycleUnsubscribe, removeLifecycleUnsubscribe } = await import("../../src/lifecycle-emails/ledger.js")
const owner = await den.signUp("Delivery rules owner")
const org = await den.createOrg(owner, "Delivery rules workspace")
const feature = "featureRecapEmails"
const now = new Date()
let subject = 0

function delivery(overrides: Partial<LifecycleDelivery> = {}): LifecycleDelivery {
  subject++
  return {
    kind: KINDS.habitNudge,
    subjectKey: `test-subject-${subject}`,
    topic: "usage_alerts",
    recipient: `delivery-${subject}@example.test`,
    now,
    userCreatedAt: new Date(now.getTime() - 30 * 86_400_000),
    send: async () => assert.fail("a skipped delivery must not call its sender"),
    ...overrides,
  }
}

const record = (input: LifecycleDelivery) => db.select().from(LifecycleEmailTable).where(and(
  eq(LifecycleEmailTable.kind, input.kind), eq(LifecycleEmailTable.subjectKey, input.subjectKey),
)).then(([row]) => row)

async function insertSent(input: Pick<LifecycleDelivery, "kind" | "subjectKey" | "recipient">, createdAt = now, sentAt = createdAt) {
  await db.insert(LifecycleEmailTable).values({ ...input, status: "sent", createdAt, sentAt })
}

// In each step the later blockers are also present. This verifies precedence,
// not just that a rule happens to win when it is the only blocker.
test("checks feature, global/topic opt-outs, prior recording, onboarding, then the cap", async () => {
  const input = delivery({ kind: KINDS.featureRecap, topic: "product_updates", gate: { organizationId: org.orgId, feature }, userCreatedAt: now })
  await recordLifecycleUnsubscribe(input.recipient)
  await recordLifecycleUnsubscribe(input.recipient, input.topic)
  await insertSent(input)
  await insertSent({ ...input, kind: KINDS.claimReminder, subjectKey: "bootstrap" })

  assert.equal(await deliverLifecycleEmail(input), "skipped_feature_off")
  const enabled = await den.setFeature(org.orgId, feature, true)
  assert.equal(enabled.status, 200, enabled.text)
  assert.equal(await deliverLifecycleEmail(input), "skipped_unsubscribed")
  await removeLifecycleUnsubscribe(input.recipient)
  assert.equal(await deliverLifecycleEmail(input), "skipped_unsubscribed")
  await removeLifecycleUnsubscribe(input.recipient, input.topic)
  assert.equal(await deliverLifecycleEmail(input), "skipped_already_sent")
  await db.delete(LifecycleEmailTable).where(eq(LifecycleEmailTable.subjectKey, input.subjectKey))

  const next = { ...input, subjectKey: "not-yet-recorded" }
  assert.equal(await deliverLifecycleEmail(next), "skipped_onboarding")
  assert.equal(await record(next), undefined)
  const pastOnboarding = { ...next, userCreatedAt: new Date(now.getTime() - 14 * 86_400_000) }
  assert.equal(await deliverLifecycleEmail(pastOnboarding), "skipped_frequency_cap")
  assert.equal(await record(next), undefined)
})

test("onboarding emails and the explicit exemption can send during onboarding; unrelated opt-outs do not count", async () => {
  for (const exemption of [{ topic: "onboarding" as const }, { allowDuringOnboarding: true }]) {
    let called = 0
    const input = delivery({
      userCreatedAt: now, ...exemption,
      send: async ({ unsubscribeLink, headers }) => {
        called++
        const url = new URL(unsubscribeLink)
        assert.equal(url.searchParams.get("email"), normalizeEmailAddress(input.recipient))
        assert.equal(url.searchParams.get("topic"), input.topic)
        assert.equal(headers["List-Unsubscribe"], `<${unsubscribeLink}>`)
        assert.equal(headers["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click")
      },
    })
    await recordLifecycleUnsubscribe(input.recipient, "product_updates")
    // Even a misclassified ledger row with this kind is never a delivery.
    await insertSent({ kind: unsubscribeKindFor(input.topic), subjectKey: input.recipient, recipient: input.recipient })
    assert.equal(await deliverLifecycleEmail(input), "sent")
    assert.equal(called, 1)
    assert.equal((await record(input))?.status, "sent")
  }
})

test("bypassing the cap still counts against the next email for that address", async () => {
  const input = delivery({ recipient: "  BYPASS@example.test  ", bypassFrequencyCap: true, send: async () => {} })
  await insertSent({ kind: KINDS.claimReminder, subjectKey: "old-bootstrap", recipient: "bypass@example.test" })
  assert.equal(await deliverLifecycleEmail(input), "sent")
  assert.equal((await record(input))?.recipient, "bypass@example.test")
  const next = delivery({ recipient: input.recipient, now: new Date(now.getTime() + LIFECYCLE_FREQUENCY_CAP_MS - 1) })
  // Put the bootstrap email just outside this check's cap so it cannot account for the skip.
  const outsideCap = new Date(now.getTime() - LIFECYCLE_FREQUENCY_CAP_MS - 1000)
  await db.update(LifecycleEmailTable).set({ createdAt: outsideCap, sentAt: outsideCap })
    .where(eq(LifecycleEmailTable.subjectKey, "old-bootstrap"))
  assert.equal(await deliverLifecycleEmail(next), "skipped_frequency_cap")
  assert.equal(await record(next), undefined)
  assert.equal(await deliverLifecycleEmail({ ...next, now: new Date(Date.now() + LIFECYCLE_FREQUENCY_CAP_MS + 1000), send: async () => {} }), "sent")
})

test("a throwing sender is recorded as failed and is not invoked again", async () => {
  let called = 0
  const input = delivery({ send: async () => { called++; throw new Error("mail provider unavailable") } })
  assert.equal(await deliverLifecycleEmail(input), "failed")
  const failed = await record(input)
  assert.equal(failed?.status, "failed")
  assert.equal(failed?.error, "mail provider unavailable")
  assert.equal(failed?.sentAt, null)
  assert.equal(await deliverLifecycleEmail(input), "skipped_already_sent")
  assert.equal(called, 1)
})

test("concurrent capped deliveries for one address cannot both send", async () => {
  const recipient = "parallel@example.test"
  let called = 0
  const send = async () => { called++ }
  const first = delivery({ recipient, send })
  const inputs = [first, delivery({ recipient, send, kind: KINDS.usageSpike })]
  const outcomes = await Promise.all(inputs.map(deliverLifecycleEmail))
  assert.ok(outcomes.includes("skipped_frequency_cap"), outcomes.join(", "))
  assert.ok(called <= 1)
  for (const [i, input] of inputs.entries()) {
    assert.equal((await record(input))?.status, outcomes[i] === "sent" ? "sent" : undefined)
  }
  // Both can yield to each other's reservation, but the next sweep can send.
  if (called === 0) assert.equal(await deliverLifecycleEmail(first), "sent")
})

test("concurrent retries of the same delivery reserve only one send, even with the cap bypassed", async () => {
  let called = 0
  const input = delivery({ bypassFrequencyCap: true, send: async () => { called++ } })
  const results = await Promise.all([deliverLifecycleEmail(input), deliverLifecycleEmail(input)])
  assert.deepEqual(results.sort(), ["sent", "skipped_already_sent"])
  assert.equal(called, 1)
})

test("the sweep keeps Cloud-only campaigns off self-hosted Den and still runs the team nudge hook", async (t) => {
  const { env } = await import("../../src/env.js")
  const { LIFECYCLE_CAMPAIGNS, runLifecycleCampaigns } = await import("../../src/lifecycle-emails/campaigns/index.js")
  const original = env.features.deployment
  env.features.deployment = "self_hosted"
  try {
    const runs = LIFECYCLE_CAMPAIGNS.map((campaign) => t.mock.method(campaign, "run", async () => 0))
    const afterOnboardingConnect = t.mock.fn(async () => {})
    assert.deepEqual(await runLifecycleCampaigns(now, { afterOnboardingConnect }), {})
    assert.equal(afterOnboardingConnect.mock.callCount(), 1)
    assert.ok(runs.every((run) => run.mock.callCount() === 0))
  } finally {
    env.features.deployment = original
  }
})
