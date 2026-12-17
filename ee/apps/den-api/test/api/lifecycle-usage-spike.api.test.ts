import assert from "node:assert/strict"
import { after, test } from "node:test"
import { eq } from "@openwork-ee/den-db/drizzle"
import { AuthUserTable, GatewayRequestLogTable, GatewayUsageRollupTable, LifecycleEmailTable, MemberTable } from "@openwork-ee/den-db/schema"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { gatewayFixtureEnv } from "./gateway-fixture.js"
import { bootDen, field, list, summary, text, type Session } from "./harness.js"

const den = await bootDen({ env: { ...gatewayFixtureEnv, DEN_DEPLOYMENT: "cloud" } })
after(() => den.close())
const { db } = await import("../../src/db.js")
const { usageSpikeCampaign } = await import("../../src/lifecycle-emails/campaigns/usage-spike.js")
const { recordLifecycleUnsubscribe } = await import("../../src/lifecycle-emails/ledger.js")
const { getLastDevEmail, listDevEmails } = await import("../../src/utils/email/send-email.js")

const HOUR = 3_600_000
const DAY = 24 * HOUR
const NOW = new Date(Math.floor(Date.now() / HOUR) * HOUR)
const usd = (dollars: number) => Math.round(dollars * 1_000_000)
const anHourBefore = (time: Date) => new Date(time.getTime() - HOUR)
const run = (now = NOW, budget = 25) => usageSpikeCampaign.run({ now, budget })
const sentTo = (person: Session) => listDevEmails("usageSpike").filter(email => email.to === person.email)

async function setUser(person: Session, { verified = true, newAccount = false } = {}) {
  await db.update(AuthUserTable).set({
    emailVerified: verified,
    createdAt: new Date(NOW.getTime() - (newAccount ? DAY : 30 * DAY)),
  }).where(eq(AuthUserTable.id, normalizeDenTypeId("user", person.userId)))
}

async function organization(name: string, { newAccount = false } = {}) {
  const owner = await den.signUp(`${name} owner`)
  const org = await den.createOrg(owner, name)
  const organizationId = normalizeDenTypeId("organization", org.orgId)
  const memberId = normalizeDenTypeId("member", org.owner.memberId)
  await setUser(owner, { newAccount })
  const dimensions = {
    organization_id: organizationId,
    org_membership_id: memberId,
    route: "org_provider" as const,
    protocol: "openai_chat" as const,
    upstream_provider_id: "fixture-provider",
  }
  const spend = async (model: string, dollars: number, at = anHourBefore(NOW), completed = true) => {
    const id = createDenTypeId("inferenceRequestLog")
    await db.insert(GatewayRequestLogTable).values({
      ...dimensions, id, upstream_model: model, upstream_host: "fixture-provider.example.test",
      upstream_path: "/v1/chat/completions", method: "POST", stream: false, outcome: "ok", usage_source: "missing",
      cost_micro_usd: usd(dollars), openwork_request_id: id, started_at: at, completed_at: completed ? at : null,
    })
  }
  const baseline = async (models: string[], dollars = 7) => {
    await db.insert(GatewayUsageRollupTable).values(models.map((model, i) => ({
      ...dimensions, id: createDenTypeId("inferenceUsageRollup"), granularity: "hour", dimension_key: `${organizationId}-${i}`,
      upstream_model: model, bucket_start: new Date(NOW.getTime() - (i + 2) * DAY), cost_micro_usd: usd(dollars),
    })))
  }
  const member = async (nameSuffix: string, role: string, { verified = true, newAccount = false, removed = false, setup = false } = {}) => {
    const person = await den.newMember(owner, org.orgId, `${name} ${nameSuffix}`)
    await setUser(person, { verified, newAccount })
    await db.update(MemberTable).set({ role, removedAt: removed ? NOW : null, isSetupAgent: setup }).where(eq(MemberTable.id, normalizeDenTypeId("member", person.memberId)))
    return person
  }
  return { owner, organizationId, spend, baseline, member }
}

test("one org alert goes to each verified, active owner or admin, with the three largest model increases", async () => {
  const org = await organization("Spike Labs")
  const admin = await org.member("admin", "member, admin")
  const superAdmin = await org.member("super", "super-admin")
  const member = await org.member("regular", "member")
  const similar = await org.member("similar", "not-admin")
  const unverified = await org.member("unverified", "admin", { verified: false })
  const removed = await org.member("removed", "admin", { removed: true })
  const setup = await org.member("setup", "admin", { setup: true })
  await org.baseline(["model-a", "model-a", "model-b"])
  await org.spend("model-a", 30)
  await org.spend("model-b", 10)
  await org.spend("model-c", 3)
  await org.spend("model-d", 1)
  await org.spend("outside-window", 1000, new Date(NOW.getTime() - 9 * DAY))
  await org.spend("incomplete", 1000, anHourBefore(NOW), false)

  // A budget-limited pass must not cool down other admins of this workspace.
  assert.equal(await run(NOW, 1), 1)
  assert.equal(await run(NOW, 1), 1)
  assert.equal(await run(NOW, 1), 1)
  for (const person of [org.owner, admin, superAdmin]) assert.equal(sentTo(person).length, 1)
  for (const person of [member, similar, unverified, removed, setup]) assert.equal(sentTo(person).length, 0)
  const email = getLastDevEmail("usageSpike")
  assert.ok(email)
  assert.equal(email.subject, "Your AI Gateway spend jumped")
  const html = email.html.replaceAll("<!-- -->", "")
  assert.match(html, /Spike Labs recorded \$44\.00 in estimated AI Gateway spend in 24 hours, up 1,367%/)
  assert.match(html, /average of \$3\.00 a day/)
  assert.match(html, /model-a: \$30\.00, up \$28\.00/)
  assert.match(html, /model-b: \$10\.00, up \$9\.00/)
  assert.match(html, /model-c: \$3\.00, up \$3\.00/)
  assert.doesNotMatch(html, /model-d|outside-window|incomplete/)
  assert.match(email.html, /\/dashboard\/ai-gateway\?tab=overview/)
  assert.match(email.html, /\/v1\/email\/unsubscribe\?email=[^" ]+topic=usage_alerts/)
  assert.equal(await run(), 0)

  // The personal cap has expired, and a new UTC day and real second spike
  // still shouldn't produce another alert until the organization cooldown ends.
  const second = new Date(NOW.getTime() + 2 * DAY + 2 * HOUR)
  await org.spend("model-a", 150, anHourBefore(second))
  assert.equal(await run(second), 0)
  const third = new Date(NOW.getTime() + 3 * DAY + 2 * HOUR)
  await org.spend("model-a", 150, anHourBefore(third))
  assert.equal(await run(third, 1), 1)
})

test("an admin denied Gateway usage cannot receive organization spend or model names", async () => {
  const org = await organization("Restricted models")
  const admin = await org.member("restricted admin", "admin")
  const call = den.as(org.owner, org.organizationId)
  const sets = await call("GET", "/v1/permissions/sets")
  assert.equal(sets.status, 200, summary(sets))
  const adminSet = list(field(sets.body, "sets"))
    .find(set => field(set, "appliesTo", "kind") === "admins")
  const setId = text(field(adminSet, "id"), "admin permission set ID")
  const denied = await call("PUT", `/v1/permissions/sets/${setId}/permissions`, {
    changes: [{ key: "gateway_usage.view", status: "deny" }],
  })
  assert.equal(denied.status, 200, summary(denied))
  const usage = await den.as(admin, org.organizationId)("GET", "/v1/inference-providers/usage")
  assert.equal(usage.status, 403, summary(usage))
  await org.baseline(["private-model", "private-model", "private-model"])
  await org.spend("private-model", 75)
  assert.equal(await run(), 1)
  assert.equal(sentTo(admin).length, 0)
  const email = getLastDevEmail("usageSpike")
  assert.equal(email?.to, org.owner.email)
  assert.match(email?.html ?? "", /private-model/)
})

test("no alert below either threshold or with fewer than three baseline spend days", async () => {
  const small = await organization("Below floor")
  await small.baseline(["model-a", "model-a", "model-a"], 0.1)
  await small.spend("model-a", 0.4)
  const steady = await organization("Below multiplier")
  await steady.baseline(["model-a", "model-a", "model-a"], 70)
  await steady.spend("model-a", 35)
  const sparse = await organization("No baseline")
  await sparse.baseline(["model-a", "model-a"])
  await sparse.spend("model-a", 75)

  assert.equal(await run(), 0)
  for (const org of [small, steady, sparse]) assert.equal(sentTo(org.owner).length, 0)
})

test("a page of ineligible high-spend workspaces does not starve later workspaces", async () => {
  for (const suffix of ["A", "B", "C", "D"]) {
    const capped = await organization(`Capped high spend ${suffix}`)
    await db.insert(LifecycleEmailTable).values({
      kind: "team_nudge", subjectKey: capped.organizationId, recipient: capped.owner.email,
      status: "sent", sentAt: anHourBefore(NOW), createdAt: anHourBefore(NOW),
    })
    await capped.baseline(["model", "model", "model"])
    await capped.spend("model", 1_000)
  }
  const due = await organization("Next page")
  await due.baseline(["model", "model", "model"])
  await due.spend("model", 75)
  assert.equal(await run(NOW, 1), 0)
  assert.equal(await run(NOW, 1), 1)
  assert.equal(sentTo(due.owner).length, 1)
})

test("topic opt-out, onboarding, and the two-day cap suppress delivery", async () => {
  const optedOut = await organization("Topic opt out")
  await recordLifecycleUnsubscribe(optedOut.owner.email, "usage_alerts")
  const onboarding = await organization("Onboarding", { newAccount: true })
  const capped = await organization("Capped")
  await db.insert(LifecycleEmailTable).values({
    kind: "team_nudge", subjectKey: capped.organizationId, recipient: capped.owner.email, status: "sent", createdAt: anHourBefore(NOW),
  })
  for (const org of [optedOut, onboarding, capped]) {
    await org.baseline(["model-a", "model-a", "model-a"])
    await org.spend("model-a", 75)
  }

  assert.equal(await run(), 0)
  for (const org of [optedOut, onboarding, capped]) assert.equal(sentTo(org.owner).length, 0)
})
