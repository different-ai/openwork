import assert from "node:assert/strict"
import { after, test } from "node:test"
import { eq } from "@openwork-ee/den-db/drizzle"
import {
  ConnectedAccountTable,
  FreeAutoPurchaseTable,
  InvitationTable,
  LifecycleEmailTable,
  MemberTable,
  OAuthRefreshTokenTable,
  OrgSubscriptionTable,
  TelemetryEventTable,
  WorkspaceBootstrapTable,
} from "@openwork-ee/den-db/schema"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { LIFECYCLE_EMAIL_KINDS as KINDS, unsubscribeKindFor } from "../../src/lifecycle-emails/policy.js"
import { bootDen, field, list, text } from "./harness.js"

const den = await bootDen({ env: { DEN_DEPLOYMENT: "cloud" } })
after(() => den.close())
const { db } = await import("../../src/db.js")
const { DEN_MCP_FIRST_PARTY_CLIENT_ID } = await import("../../src/auth.js")
const admin = await den.signUp("Platform admin", `platform-admin+${den.stamp}@example.test`)
const adminOrg = await den.createOrg(admin, "Admin workspace")
const owner = await den.signUp("Workspace owner")
const org = await den.createOrg(owner, "Report fixtures")
const organizationId = normalizeDenTypeId("organization", org.orgId)
const ownerId = normalizeDenTypeId("user", owner.userId)
const ownerMemberId = normalizeDenTypeId("member", org.owner.memberId)
const issued = await den.request(admin.token, "POST", "/v1/mcp/token", { orgId: adminOrg.orgId, body: { scopes: ["mcp:read"] } })
assert.equal(issued.status, 200, issued.text)
const adminToken = text(field(issued.body, "token"), "read-scoped token")
const ownerToken = await den.mintMcpToken(owner, org.orgId)
const toolName = "den_lifecycle_emails"
const capability = `admin:${toolName}`
const call = (token: string) => den.callMcpTool(token, "execute_capability", { name: capability, body: {} })
const direct = (token: string) => den.request(token, "POST", "/mcp/admin", {
  headers: { accept: "application/json, text/event-stream" },
  body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: toolName, arguments: {} } },
})

const now = Date.now()
const ago = (days: number) => new Date(now - days * 86_400_000)
const sent = (kind: string, subjectKey: string, days: number, recipient = owner.email, reservedDays = days) => ({
  kind, subjectKey, recipient, status: "sent", sentAt: ago(days), createdAt: ago(reservedDays),
})
const member = (userId: string, joinedDays: number) => ({
  id: createDenTypeId("member"), organizationId, userId: normalizeDenTypeId("user", userId), joinedAt: ago(joinedDays),
})
const task = (memberId: typeof ownerMemberId, when: number, source = "app") => ({
  id: createDenTypeId("telemetryEvent"), org_id: organizationId, member_id: memberId,
  event_type: "task.started", event_timestamp: ago(when), session_id: "report-fixture", source,
})

function expectCampaign(body: unknown, range: "7d" | "30d", kind: string, counts: { sent: number; failed: number; converted?: number; awaiting?: number }) {
  const campaign = list(field(body, "windows", range, "campaigns")).find((item) => item.kind === kind)
  assert.ok(campaign, `${range}: ${kind} is present`)
  assert.equal(campaign.sent, counts.sent, `${range}: ${kind} sent`)
  assert.equal(campaign.failed, counts.failed, `${range}: ${kind} failed`)
  assert.equal(field(campaign, "outcome", "convertedWithin7d"), counts.converted, `${range}: ${kind} converted`)
  assert.equal(field(campaign, "outcome", "awaitingFullWindow"), counts.awaiting, `${range}: ${kind} partial window`)
}

test("a read-scoped platform admin can read both windows and the five campaign outcomes", async () => {
  const [priorUser, lateUser, oauthUser, firstPartyUser] = await Promise.all([
    den.signUp("Prior task"), den.signUp("Too late"), den.signUp("MCP authorized"), den.signUp("Desktop token only"),
  ])
  const prior = member(priorUser.userId, 40)
  const late = member(lateUser.userId, 20)
  const oauth = member(oauthUser.userId, 20)
  const firstParty = member(firstPartyUser.userId, 20)
  await db.update(MemberTable).set({ joinedAt: ago(25) }).where(eq(MemberTable.id, ownerMemberId))
  await db.insert(MemberTable).values([prior, late, oauth, firstParty])
  await db.insert(TelemetryEventTable).values([
    task(ownerMemberId, 5, "worker"), task(ownerMemberId, 3), task(ownerMemberId, 2),
    task(prior.id, 31), task(prior.id, 3), task(late.id, 1),
  ])
  const connector = (orgMembershipId: typeof ownerMemberId, providerId: string) => ({
    id: createDenTypeId("connectedAccount"), organizationId, orgMembershipId, providerId, connectedAt: ago(2),
  })
  await db.insert(ConnectedAccountTable).values([
    { ...connector(ownerMemberId, "test-connected"), accessToken: "fixture-placeholder" },
    { ...connector(firstParty.id, "test-not-connected"), pendingCodeVerifier: "fixture-placeholder" },
  ])
  await db.insert(OAuthRefreshTokenTable).values([
    { id: createDenTypeId("oauthRefreshToken"), userId: oauth.userId, clientId: "example-client", scopes: '["openid","mcp:read"]', token: "oauth-fixture", createdAt: ago(3), expiresAt: ago(-1) },
    { id: createDenTypeId("oauthRefreshToken"), userId: firstParty.userId, clientId: DEN_MCP_FIRST_PARTY_CLIENT_ID, scopes: "mcp:read", token: "desktop-fixture", createdAt: ago(3), expiresAt: ago(-1) },
  ])
  await db.insert(InvitationTable).values({
    id: createDenTypeId("invitation"), organizationId, inviterId: ownerId,
    email: "invitee@example.test", role: "member", createdAt: ago(2), expiresAt: ago(-7),
  })
  const secondOrg = normalizeDenTypeId("organization", (await den.createOrg(owner, "Second member example")).orgId)
  await db.insert(TelemetryEventTable).values({ ...task(late.id, 3), org_id: secondOrg })
  const otherOwner = (await db.select({ id: MemberTable.id }).from(MemberTable).where(eq(MemberTable.organizationId, secondOrg)))[0]
  assert.ok(otherOwner)
  await db.update(MemberTable).set({ joinedAt: ago(20) }).where(eq(MemberTable.id, otherOwner.id))
  await db.insert(MemberTable).values({ ...member(oauth.userId, 7), organizationId: secondOrg })
  const bootstrapId = createDenTypeId("workspaceBootstrap")
  await db.insert(WorkspaceBootstrapTable).values({
    id: bootstrapId, organizationId, setupMemberId: ownerMemberId, status: "claimed", claimedAt: ago(2), expiresAt: ago(-1),
  })
  await db.insert(OrgSubscriptionTable).values({
    id: createDenTypeId("orgSubscription"), organization_id: organizationId, type: "seat", status: "active",
    quantity: 5, stripe_customer_id: "fixture-customer", stripe_subscription_id: "fixture-plan", created_at: ago(10),
  })
  await db.insert(FreeAutoPurchaseTable).values({
    subscription_id: "fixture-plan", user_id: ownerId, organization_id: organizationId, type: "seat", started_at: ago(10), paid_at: ago(2),
  })
  const optOut = (kind: string, email: string, days: number) => ({ kind, subjectKey: email, recipient: email, status: "recorded", createdAt: ago(days) })
  await db.insert(LifecycleEmailTable).values([
    sent(KINDS.onboardingFirstTask, ownerId, 4, owner.email, 8),
    sent(KINDS.onboardingFirstTask, prior.userId, 4, priorUser.email),
    sent(KINDS.onboardingFirstTask, late.userId, 9, lateUser.email),
    sent(KINDS.onboardingConnect, ownerId, 4),
    sent(KINDS.onboardingConnect, oauth.userId, 10, oauthUser.email),
    sent(KINDS.onboardingConnect, firstParty.userId, 4, firstPartyUser.email),
    sent(KINDS.onboardingUpgrade, organizationId, 5),
    sent(KINDS.teamNudge, organizationId, 5),
    sent(KINDS.teamNudge, secondOrg, 11),
    sent(KINDS.claimReminder, bootstrapId, 5, "not-registered@example.test"),
    sent(KINDS.featureRecap, "weekly-recap", 6),
    sent(KINDS.featureRecap, "old-recap", 31),
    sent(KINDS.featureRecap, "future-recap", -1),
    { kind: KINDS.featureRecap, subjectKey: "failed-recap", recipient: owner.email, status: "failed", createdAt: ago(14) },
    { kind: KINDS.autoAllowanceWarning, subjectKey: "warning-in-flight", recipient: owner.email, status: "sending", createdAt: ago(1) },
    optOut(unsubscribeKindFor(), owner.email, 1),
    optOut(unsubscribeKindFor("onboarding"), owner.email, 14),
    optOut(unsubscribeKindFor("usage_alerts"), owner.email, 1),
    optOut(unsubscribeKindFor("product_updates"), owner.email, 31),
    sent(unsubscribeKindFor("product_updates"), "misclassified-opt-out", 1),
  ])

  const result = await call(adminToken)
  assert.equal(result.isError, false, result.raw)
  assert.ok(!result.text.includes(owner.email), "the aggregate does not include recipient addresses")
  assert.ok(!result.text.includes("Workspace owner"), "the aggregate does not include recipient names")
  assert.equal(list(field(result.body, "windows", "7d", "campaigns")).length, Object.keys(KINDS).length - 1)
  expectCampaign(result.body, "7d", KINDS.onboardingFirstTask, { sent: 2, failed: 0, converted: 1, awaiting: 2 })
  expectCampaign(result.body, "30d", KINDS.onboardingFirstTask, { sent: 3, failed: 0, converted: 1, awaiting: 2 })
  expectCampaign(result.body, "7d", KINDS.onboardingConnect, { sent: 2, failed: 0, converted: 1, awaiting: 2 })
  expectCampaign(result.body, "30d", KINDS.onboardingConnect, { sent: 3, failed: 0, converted: 2, awaiting: 2 })
  expectCampaign(result.body, "7d", KINDS.onboardingUpgrade, { sent: 1, failed: 0, converted: 1, awaiting: 1 })
  expectCampaign(result.body, "7d", KINDS.teamNudge, { sent: 1, failed: 0, converted: 1, awaiting: 1 })
  expectCampaign(result.body, "30d", KINDS.teamNudge, { sent: 2, failed: 0, converted: 2, awaiting: 1 })
  expectCampaign(result.body, "7d", KINDS.claimReminder, { sent: 1, failed: 0, converted: 1, awaiting: 1 })
  expectCampaign(result.body, "7d", KINDS.featureRecap, { sent: 1, failed: 0 })
  expectCampaign(result.body, "30d", KINDS.featureRecap, { sent: 1, failed: 1 })
  expectCampaign(result.body, "7d", KINDS.autoAllowanceWarning, { sent: 0, failed: 0 })
  assert.deepEqual(field(result.body, "windows", "7d", "optOuts"), { all: 1, byTopic: { onboarding: 0, usage_alerts: 1, product_updates: 0 } })
  assert.deepEqual(field(result.body, "windows", "30d", "optOuts"), { all: 1, byTopic: { onboarding: 1, usage_alerts: 1, product_updates: 0 } })
  const directResult = await direct(adminToken)
  assert.equal(directResult.status, 200, directResult.text)
  assert.match(directResult.text, /convertedWithin7d/)
})

test("only platform admins discover or run the read-only report", async () => {
  const discover = (token: string) => den.callMcpTool(token, "search_capabilities", { query: toolName, type: "admin" })
  const found = await discover(adminToken)
  assert.equal(found.isError, false, found.raw)
  const match = list(field(found.body, "matches")).find((entry) => entry.name === capability)
  assert.equal(match?.readOnly, true, found.raw)
  const hidden = await discover(ownerToken)
  assert.deepEqual(field(hidden.body, "matches"), [])
  const denied = await call(ownerToken)
  assert.equal(denied.isError, true, denied.raw)
  assert.equal(field(denied.body, "error"), "unknown_capability")
  const blocked = await direct(ownerToken)
  assert.equal(blocked.status, 403, blocked.text)
  assert.equal(field(blocked.body, "error"), "admin_required")
})
