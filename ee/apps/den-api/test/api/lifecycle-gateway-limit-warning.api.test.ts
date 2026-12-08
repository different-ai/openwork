import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { after, test } from "node:test"
import { eq } from "@openwork-ee/den-db/drizzle"
import { createGatewayUsageLimits, startGatewayUsageLog } from "@openwork-ee/den-db/gateway-usage-limits"
import { AuthUserTable, GatewayRequestLogTable, LifecycleEmailTable } from "@openwork-ee/den-db/schema"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { gatewayUsagePeriod, type GatewayUsageTimeframe } from "@openwork/types/den/gateway-usage-limits"
import { gatewayFixtureEnv, stubPublicModelCatalog } from "./gateway-fixture.js"
import { bootDen, field, summary, text, type Member } from "./harness.js"

const restoreCatalog = stubPublicModelCatalog()
const den = await bootDen({ env: { ...gatewayFixtureEnv, DEN_DEPLOYMENT: "cloud" } })
after(async () => {
  restoreCatalog()
  await den.close()
})
const { db } = await import("../../src/db.js")
const { env } = await import("../../src/env.js")
const { gatewayLimitWarningCampaign: campaign } = await import("../../src/lifecycle-emails/campaigns/gateway-limit-warning.js")
const { recordLifecycleUnsubscribe } = await import("../../src/lifecycle-emails/ledger.js")
const { getLastDevEmail, listDevEmails } = await import("../../src/utils/email/send-email.js")
const lastWarning = () => {
  const email = getLastDevEmail("gatewayLimitWarning")
  assert.ok(email)
  return { ...email, html: email.html.replaceAll("<!-- -->", "") }
}

const POLICIES = "/v1/gateway/usage-limit-policies"
const emailsTo = (person: Member) => listDevEmails("gatewayLimitWarning").filter(email => email.to === person.email)

async function workspace(name: string, now: Date, enabled = true) {
  const { owner, orgId } = await den.createOrg(await den.signUp(`${name} owner`), `${name} Labs`)
  if (enabled) assert.equal((await den.setFeature(orgId, "usageAlertEmails", true)).status, 200)
  const call = den.as(owner, orgId)
  return {
    owner, orgId, call,
    async member(label: string, verified = true) {
      const person = await den.newMember(owner, orgId, `${name} ${label}`)
      await db.update(AuthUserTable).set({ emailVerified: verified, createdAt: new Date(+now - 3_600_000) })
        .where(eq(AuthUserTable.id, normalizeDenTypeId("user", person.userId)))
      return person
    },
    async limit(name: string, audience: { organization: true } | { memberId: string } | { teamId: string }, options: {
      providerId?: string
      timeframe?: GatewayUsageTimeframe
      costUsd?: string
      hardLimit?: boolean
    } = {}) {
      const policy = await call("POST", POLICIES, {
        name, providerId: options.providerId, hardLimit: options.hardLimit ?? true,
        limits: [{ timeframe: options.timeframe ?? "week", costUsd: options.costUsd ?? "50" }],
      })
      assert.equal(policy.status, 200, summary(policy))
      const id = text(field(policy.body, "id"), "policy id")
      const assigned = await call("POST", `${POLICIES}/${id}/assignments`, audience)
      assert.ok(assigned.status < 300, summary(assigned))
      return id
    },
  }
}

/** Settle a priced request using the same admission snapshot and accounting path as the Gateway. */
async function spend(orgId: string, person: Member, costMicroUsd: number, at: Date, providerId?: string) {
  const scope = { organizationId: normalizeDenTypeId("organization", orgId), memberId: normalizeDenTypeId("member", person.memberId) }
  const limits = createGatewayUsageLimits(db, () => at)
  const requestId = randomUUID().replaceAll("-", "")
  const admission = await limits.admit(scope, requestId, true, at, { providerId, providerLimits: true })
  assert.equal(admission.admitted, true)
  const started: typeof GatewayRequestLogTable.$inferInsert = {
    id: createDenTypeId("inferenceRequestLog"),
    openwork_request_id: requestId,
    organization_id: scope.organizationId,
    org_membership_id: scope.memberId,
    gateway_provider_id: providerId ? normalizeDenTypeId("inferenceProvider", providerId) : undefined,
    route: "org_provider",
    protocol: "openai_chat",
    upstream_provider_id: "openai",
    upstream_host: "api.openai.com",
    upstream_path: "/v1/chat/completions",
    method: "POST",
    stream: false,
    outcome: "client_aborted",
    usage_source: "missing",
    started_at: at,
    metadata: { gateway_usage: admission.snapshot },
  }
  await db.transaction(tx => startGatewayUsageLog(tx, started, at))
  assert.equal(await limits.record({
    ...started, outcome: "ok", status: 200, usage_source: "json", cost_micro_usd: costMicroUsd,
    completed_at: at, metadata: { ...started.metadata, cost_complete: true },
  }), true)
}

test("warns a new member at 80% despite a recent lifecycle email, once per period", async () => {
  const now = new Date("2027-01-04T12:00:00Z")
  const org = await workspace("Studio", now)
  const member = await org.member("near limit")
  const policy = await org.limit("Everyone’s allowance", { organization: true })
  await db.insert(LifecycleEmailTable).values({
    kind: "onboarding_first_task", subjectKey: member.userId, recipient: member.email, status: "sent", createdAt: now, sentAt: now,
  })
  await spend(org.orgId, member, 40_000_000, now)
  assert.equal(await campaign.run({ now, budget: 0 }), 0)
  assert.equal(await campaign.run({ now, budget: 1 }), 1)
  const email = lastWarning()
  assert.equal(email.to, member.email)
  assert.equal(email?.subject, "You’ve used 80% of your AI Gateway limit")
  assert.match(email.html, /\$40\.00 of your \$50\.00 weekly limit/)
  assert.match(email.html, /Everyone(?:’|&#x27;)s allowance/)
  assert.match(email.html, /Monday, January 11 at 5:00 AM UTC/)
  assert.match(email.html, /ask an admin in Studio Labs to raise it/)
  assert.ok(email.html.includes(new URL("/dashboard/my-usage", env.betterAuthUrl).href))
  assert.match(email.html, /\/v1\/email\/unsubscribe\?email=.*topic=usage_alerts/)
  assert.equal(emailsTo(org.owner).length, 0)
  const [record] = await db.select({ subjectKey: LifecycleEmailTable.subjectKey }).from(LifecycleEmailTable)
    .where(eq(LifecycleEmailTable.kind, campaign.kind))
  assert.equal(record.subjectKey, `${org.orgId}::week:${member.userId}:${gatewayUsagePeriod("week", now).start.toISOString()}`)
  assert.ok(record.subjectKey.length < 255)
  assert.equal(await campaign.run({ now, budget: 25 }), 0)
  assert.equal(emailsTo(member).length, 1)

  const editedAt = new Date(+now + 3 * 86_400_000)
  // Move below 80%, then cross again under an edited limit in a fresh
  // throttle slot. The original weekly send still owns this subject key.
  const resize = async (revision: number, costUsd: string) => {
    const result = await org.call("PATCH", `${POLICIES}/${policy}`, {
      revision, name: "Revised allowance", hardLimit: true, limits: [{ timeframe: "week", costUsd }],
    })
    assert.equal(result.status, 200, summary(result))
  }
  await resize(1, "55")
  await spend(org.orgId, member, 1, editedAt)
  assert.equal(await campaign.run({ now: editedAt, budget: 25 }), 0)
  await resize(2, "50")
  assert.equal(await campaign.run({ now: editedAt, budget: 25 }), 0)
  assert.equal(emailsTo(member).length, 1)

  const nextWeek = gatewayUsagePeriod("week", now).end
  assert.equal(await campaign.run({ now: nextWeek, budget: 25 }), 0)
  await spend(org.orgId, member, 44_000_000, nextWeek)
  assert.equal(await campaign.run({ now: nextWeek, budget: 25 }), 1)
  assert.equal(emailsTo(member).length, 2)
  assert.equal(lastWarning().subject, "You’ve used 88% of your AI Gateway limit")
})

test("skips below threshold, exhausted, opted-out, unverified, feature-off, and stale usage", async () => {
  const now = new Date("2027-01-20T12:00:00Z")
  const org = await workspace("Quiet", now)
  await org.limit("Everyone", { organization: true })
  const cases = [
    { label: "under", cost: 39_999_999 },
    { label: "at cap", cost: 50_000_000 },
    { label: "over cap", cost: 51_000_000 },
    { label: "unverified", cost: 40_000_000, verified: false },
    { label: "opted out", cost: 40_000_000, optedOut: true },
    { label: "old spend", cost: 40_000_000, at: new Date("2027-01-19T11:59:59Z") },
  ]
  for (const item of cases) {
    const member = await org.member(item.label, item.verified)
    if (item.optedOut) await recordLifecycleUnsubscribe(member.email, "usage_alerts")
    await spend(org.orgId, member, item.cost, item.at ?? now)
  }
  const off = await workspace("Disabled", now, false)
  const blocked = await off.member("would get warning")
  await off.limit("Assigned limit", { memberId: blocked.memberId })
  await spend(off.orgId, blocked, 40_000_000, now)
  assert.equal(await campaign.run({ now, budget: 25 }), 0)
})

test("uses the effective provider-specific team limit and respects the send budget", async () => {
  const now = new Date("2027-02-03T12:00:00Z")
  const org = await workspace("Provider", now)
  const teamMember = await org.member("team member")
  const peer = await org.member("peer")
  const team = await den.createTeam(org.owner, org.orgId, "Engineering", [teamMember.memberId])
  const created = await org.call("POST", "/v1/inference-providers", { name: "Work models", providerId: "openai", modelIds: ["gpt-6-luna"] })
  assert.equal(created.status, 201, summary(created))
  const providerId = text(field(created.body, "inferenceProvider", "id"), "provider id")
  await org.limit("Fallback daily policy", { organization: true }, { timeframe: "day", providerId, costUsd: "45" })
  const policyId = await org.limit("Engineering daily policy", { teamId: team }, { timeframe: "day", providerId })
  const anotherTeam = await den.createTeam(org.owner, org.orgId, "Operations", [teamMember.memberId])
  const assignment = await org.call("POST", `${POLICIES}/${policyId}/assignments`, { teamId: anotherTeam })
  assert.ok(assignment.status < 300, summary(assignment))
  await org.limit("Reporting only", { organization: true }, { hardLimit: false })
  await spend(org.orgId, teamMember, 40_000_000, now, providerId)
  await spend(org.orgId, peer, 40_000_000, now, providerId)
  await spend(org.orgId, peer, 40_000_000, now)
  const anotherOrg = await workspace("Another scope", now)
  const samePeer = await den.join(anotherOrg.owner, anotherOrg.orgId, peer)
  await anotherOrg.limit("Another workspace monthly policy", { organization: true }, { timeframe: "month" })
  await spend(anotherOrg.orgId, samePeer, 40_000_000, now)

  const delivered = []
  for (let i = 0; i < 2; i++) {
    assert.equal(await campaign.run({ now, budget: 1 }), 1)
    delivered.push(lastWarning())
  }
  assert.equal(await campaign.run({ now, budget: 25 }), 0)
  const [teamEmail] = delivered.filter(email => email.to === teamMember.email)
  const [peerEmail] = delivered.filter(email => email.to === peer.email)
  assert.equal(emailsTo(teamMember).length, 1)
  assert.equal(emailsTo(peer).length, 1)
  assert.match(teamEmail.html, /Engineering daily policy for Work models/)
  assert.equal(teamEmail.subject, "You’ve used 80% of your AI Gateway limit")
  assert.match(peerEmail.html, /Fallback daily policy for Work models/)

  // A later slot can warn about the still-active weekly limit. An earlier
  // daily warning must not mark the weekly limit as delivered.
  const later = new Date(+now + 2 * 86_400_000)
  await spend(org.orgId, peer, 1, later)
  assert.equal(await campaign.run({ now: later, budget: 25 }), 1)
  assert.match(lastWarning().html, /Reporting only/)
  assert.match(lastWarning().html, /This limit doesn’t stop requests/)
  assert.equal(await campaign.run({ now: later, budget: 25 }), 0)
})

test("uses the current policy and counts an approved increase in the allowance", async () => {
  const now = new Date("2027-02-10T12:00:00Z")
  const org = await workspace("Increase", now)
  const member = await org.member("near extended limit")
  // The bucket was first written with no policy. Today's assignment still
  // counts that spend, and an approved 25% increase changes the threshold.
  await spend(org.orgId, member, 50_000_000, now)
  await org.limit("Assigned later", { memberId: member.memberId }, { timeframe: "day" })
  assert.equal(await campaign.run({ now, budget: 25 }), 0)

  const limits = createGatewayUsageLimits(db, () => now)
  const organizationId = normalizeDenTypeId("organization", org.orgId)
  const scope = { organizationId, memberId: normalizeDenTypeId("member", member.memberId) }
  const [bucket] = (await limits.getStatus(scope)).buckets
  const requested = await limits.submitReset(scope, bucket.id, "Need more today")
  await limits.reviewReset({ organizationId, memberId: normalizeDenTypeId("member", org.owner.memberId) }, requested.id, "approved")

  assert.equal(await campaign.run({ now, budget: 25 }), 1)
  const email = lastWarning()
  assert.equal(email.to, member.email)
  assert.equal(email.subject, "You’ve used 80% of your AI Gateway limit")
  assert.match(email.html, /\$50\.00 of your \$62\.50 daily limit \(Assigned later\)/)
})
