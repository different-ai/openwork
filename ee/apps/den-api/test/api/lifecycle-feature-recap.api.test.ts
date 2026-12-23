import assert from "node:assert/strict"
import { after, test } from "node:test"
import { eq } from "@openwork-ee/den-db/drizzle"
import {
  AuthUserTable,
  CapabilityUsageEventTable,
  CapabilityUsageRollupTable,
  ExternalMcpConnectionTable,
  GatewayRequestLogTable,
  GatewayUsageRollupTable,
} from "@openwork-ee/den-db/schema"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { gatewayFixtureEnv } from "./gateway-fixture.js"
import { bootDen, type Session } from "./harness.js"

const den = await bootDen({ env: { ...gatewayFixtureEnv, DEN_DEPLOYMENT: "cloud" } })
after(() => den.close())
const { db } = await import("../../src/db.js")
const { createFeatureRecapCampaign, featureRecapCampaign } = await import("../../src/lifecycle-emails/campaigns/feature-recap.js")
const { recordLifecycleUnsubscribe, reserveLifecycleEmail } = await import("../../src/lifecycle-emails/ledger.js")
const { getLastDevEmail, listDevEmails } = await import("../../src/utils/email/send-email.js")

const day = 86_400_000
const now = new Date()
const recent = new Date(now.getTime() - 60_000)
const rollupDay = new Date((Math.floor(now.getTime() / day) - 5) * day)
const ai = {
  slug: "ai-gateway-ga",
  whatChanges: "You can review model activity in AI Gateway.",
  metric: "ai_gateway",
} as const
const mcp = {
  slug: "mcp-gateway-ga",
  whatChanges: "You can review connector activity in usage analytics.",
  metric: "mcp_gateway",
} as const

async function verify(user: Session, ageInDays = 20) {
  await db.update(AuthUserTable).set({ emailVerified: true, createdAt: new Date(now.getTime() - ageInDays * day) })
    .where(eq(AuthUserTable.id, normalizeDenTypeId("user", user.userId)))
}

async function org(name: string, enabled = true) {
  const user = await den.signUp(`${name} owner`)
  const { orgId, owner } = await den.createOrg(user, name)
  await verify(owner)
  if (enabled) assert.equal((await den.setFeature(orgId, "featureRecapEmails", true)).status, 200)
  return {
    orgId,
    owner,
    organization_id: normalizeDenTypeId("organization", orgId),
    org_membership_id: normalizeDenTypeId("member", owner.memberId),
  }
}

type Org = Awaited<ReturnType<typeof org>>
const emails = () => listDevEmails("featureRecap")
const forUser = (user: Session) => emails().filter(email => email.to === user.email)

async function aiRequest(org: Org, model: string, outcome: "ok" | "rejected" = "ok", startedAt = recent, completed = true) {
  await db.insert(GatewayRequestLogTable).values({
    id: createDenTypeId("inferenceRequestLog"),
    organization_id: org.organization_id,
    org_membership_id: org.org_membership_id,
    route: "org_provider", protocol: "openai_chat", upstream_provider_id: "test",
    upstream_host: "gateway.example.test", upstream_path: "/chat/completions", method: "POST",
    upstream_model: model, stream: false, outcome, usage_source: "missing",
    started_at: startedAt, completed_at: completed ? startedAt : null, openwork_request_id: crypto.randomUUID().replaceAll("-", ""),
  })
}

async function addMcpUsage(org: Org) {
  const connectionId = createDenTypeId("externalMcpConnection")
  await db.insert(ExternalMcpConnectionTable).values({
    id: connectionId, organizationId: org.organization_id, createdByOrgMembershipId: org.org_membership_id,
    name: "Project tracker", url: "https://connector.example.test/mcp", authType: "none",
  })
  await db.insert(CapabilityUsageRollupTable).values({
    id: createDenTypeId("capabilityUsageRollup"), dimension_key: "connector-fixture", bucket_start: rollupDay,
    organization_id: org.organization_id, org_membership_id: org.org_membership_id, connection_id: connectionId,
    kind: "connector_tool", use_count: 8, ok_count: 7, error_count: 1, source_row_count: 8,
    source_counts: { agent: 8 }, last_used_at: rollupDay,
  })
  await db.insert(CapabilityUsageEventTable).values({
    id: createDenTypeId("capabilityUsageEvent"), organization_id: org.organization_id,
    org_membership_id: org.org_membership_id, connection_id: connectionId, kind: "connector_tool", outcome: "ok",
    created_at: recent,
  })
}

test("malformed and duplicate recap definitions fail before delivery", () => {
  assert.throws(() => createFeatureRecapCampaign([ai, ai]), /duplicate feature recap slug/)
  assert.throws(() => createFeatureRecapCampaign([{ ...ai, slug: "a".repeat(256) }]), /Invalid or duplicate feature recap slug/)
  assert.throws(() => createFeatureRecapCampaign([{ ...ai, whatChanges: " " }]), /Invalid copy/)
})

test("feature recaps use each organization's recorded activity, send once per admin, and share the sweep budget", async () => {
  const active = await org("Active Gateway")
  const second = await org("Other Gateway")
  const connector = await org("Active Connectors")
  const unused = await org("No recent usage")
  const disabled = await org("Recaps disabled", false)
  const admin = await den.newMember(active.owner, active.orgId, "Gateway admin", "admin")
  const optedOut = await den.newMember(active.owner, active.orgId, "Opted-out admin", "admin")
  const capped = await den.newMember(active.owner, active.orgId, "Capped admin", "admin")
  const onboarding = await den.newMember(active.owner, active.orgId, "New admin", "admin")
  const unverified = await den.newMember(active.owner, active.orgId, "Unverified admin", "admin")
  const member = await den.newMember(active.owner, active.orgId, "Not an admin")
  for (const user of [admin, optedOut, capped, member]) await verify(user)
  await verify(onboarding, 1)
  await db.update(AuthUserTable).set({ emailVerified: false, createdAt: new Date(now.getTime() - 20 * day) })
    .where(eq(AuthUserTable.id, normalizeDenTypeId("user", unverified.userId)))
  await recordLifecycleUnsubscribe(optedOut.email, "product_updates")
  assert.ok(await reserveLifecycleEmail("team_nudge", `recent:${capped.userId}`, capped.email))
  await den.join(second.owner, second.orgId, admin, "admin")

  await aiRequest(active, "first-model", "ok", new Date(+rollupDay + 22 * 3_600_000))
  await db.insert(GatewayUsageRollupTable).values({
    id: createDenTypeId("inferenceUsageRollup"), granularity: "day", bucket_start: rollupDay, dimension_key: "ai-fixture",
    organization_id: active.organization_id, org_membership_id: active.org_membership_id,
    route: "org_provider", protocol: "openai_chat", upstream_provider_id: "test", upstream_model: "first-model",
    request_count: 4, ok_count: 4, source_row_count: 4,
  })
  await aiRequest(second, "second-model")
  await aiRequest(unused, "too-old", "ok", new Date(now.getTime() - 31 * day))
  await aiRequest(unused, "rejected-model", "rejected")
  await aiRequest(unused, "unfinished", "ok", recent, false)
  await aiRequest(disabled, "disabled-model")
  await addMcpUsage(connector)
  await db.insert(CapabilityUsageEventTable).values({
    id: createDenTypeId("capabilityUsageEvent"), organization_id: unused.organization_id,
    org_membership_id: unused.org_membership_id, kind: "skill", created_at: recent,
  })

  assert.equal(await featureRecapCampaign.run({ now, budget: 25 }), 0)
  assert.equal(emails().length, 0)

  const campaign = createFeatureRecapCampaign([ai, mcp])
  const sent = []
  for (let i = 0; i < 4; i++) {
    assert.equal(await campaign.run({ now, budget: 1 }), 1)
    assert.equal(emails().length, i + 1)
    sent.push(getLastDevEmail("featureRecap"))
  }
  assert.equal(sent.filter(email => email?.subject === "Your AI Gateway usage recap").length, 3)
  assert.equal(sent.filter(email => email?.subject === "Your MCP Gateway usage recap").length, 1)
  assert.equal(await campaign.run({ now, budget: 25 }), 0)

  const activeEmail = sent.find(email => email?.to === active.owner.email)
  assert.equal(activeEmail?.subject, "Your AI Gateway usage recap")
  assert.match(activeEmail?.html ?? "", /You can review model activity in AI Gateway\./)
  assert.doesNotMatch(activeEmail?.html ?? "", /out of beta|price stays/)
  assert.match(activeEmail?.html ?? "", /Active Gateway/)
  assert.match(activeEmail?.html ?? "", /Successful model requests: 5/)
  const expectedDay = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" }).format(rollupDay)
  assert.ok(activeEmail?.html.includes(`Busiest day (UTC): ${expectedDay} (5)`))
  assert.match(activeEmail?.html ?? "", /Most-used model: first-model/)
  assert.ok(activeEmail?.html.includes("https://openworklabs.com/docs/ai-gateway/overview"))
  assert.match(activeEmail?.html ?? "", /\/v1\/email\/unsubscribe\?email=[^"<>]+topic=product_updates/)

  const secondEmail = sent.find(email => email?.to === second.owner.email)
  assert.match(secondEmail?.html ?? "", /Successful model requests: 1/)
  assert.match(secondEmail?.html ?? "", /Most-used model: second-model/)
  assert.doesNotMatch(secondEmail?.html ?? "", /first-model/)
  assert.equal(forUser(admin).length, 1)

  const connectorEmail = sent.find(email => email?.to === connector.owner.email)
  assert.equal(connectorEmail?.subject, "Your MCP Gateway usage recap")
  assert.match(connectorEmail?.html ?? "", /Tool calls: 9/)
  assert.match(connectorEmail?.html ?? "", /Busiest day \(UTC\): [^<]+ \(8\)/)
  assert.doesNotMatch(connectorEmail?.html ?? "", /Most-called connector|Project tracker/)
  assert.ok(connectorEmail?.html.includes("https://openworklabs.com/docs/cloud/share-with-your-team/connectors"))

  for (const user of [unused.owner, disabled.owner, optedOut, capped, onboarding, unverified, member]) {
    assert.equal(forUser(user).length, 0, user.name)
  }
})
