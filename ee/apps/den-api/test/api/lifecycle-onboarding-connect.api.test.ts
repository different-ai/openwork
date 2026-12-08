import assert from "node:assert/strict"
import { after, test } from "node:test"
import { eq } from "@openwork-ee/den-db/drizzle"
import {
  AuthUserTable,
  ConnectedAccountTable,
  ExternalMcpConnectionTable,
  LifecycleEmailTable,
  MemberTable,
  OAuthAccessTokenTable,
  OAuthRefreshTokenTable,
  TelemetryEventTable,
} from "@openwork-ee/den-db/schema"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen } from "./harness.js"

const den = await bootDen({ env: { DEN_DEPLOYMENT: "cloud" } })
after(() => den.close())
const { DEN_MCP_FIRST_PARTY_CLIENT_ID } = await import("../../src/auth.js")
const { db } = await import("../../src/db.js")
const { env } = await import("../../src/env.js")
const { onboardingConnectCampaign } = await import("../../src/lifecycle-emails/campaigns/onboarding-connect.js")
const { recordLifecycleUnsubscribe } = await import("../../src/lifecycle-emails/ledger.js")
const { LIFECYCLE_EMAIL_KINDS } = await import("../../src/lifecycle-emails/policy.js")
const { getLastDevEmail, listDevEmails } = await import("../../src/utils/email/send-email.js")

const DAY_MS = 24 * 60 * 60 * 1000
const now = new Date()
const ago = (ms: number) => new Date(now.getTime() - ms)
const run = (at = now, budget = 25) => onboardingConnectCampaign.run({ now: at, budget })
const sentTo = (email: string) => listDevEmails("onboardingConnect").filter(entry => entry.to === email).length

async function fixture(name: string, options: { flag?: boolean; verified?: boolean; signup?: Date } = {}) {
  const person = await den.signUp(name)
  const { orgId, owner } = await den.createOrg(person, `${name} Workspace`)
  const userId = normalizeDenTypeId("user", person.userId)
  const memberId = normalizeDenTypeId("member", owner.memberId)
  const organizationId = normalizeDenTypeId("organization", orgId)
  const signup = options.signup ?? ago(3 * DAY_MS)
  await db.update(AuthUserTable).set({ createdAt: signup, emailVerified: options.verified ?? true })
    .where(eq(AuthUserTable.id, userId))
  await db.update(MemberTable).set({ joinedAt: signup, createdAt: signup }).where(eq(MemberTable.id, memberId))
  if (options.flag !== false) assert.equal((await den.setFeature(orgId, "onboardingEmails", true)).status, 200)
  return { person, userId, memberId, organizationId, orgId }
}

type Fixture = Awaited<ReturnType<typeof fixture>>
async function task(
  { memberId, organizationId }: Pick<Fixture, "memberId" | "organizationId">,
  event: Partial<typeof TelemetryEventTable.$inferInsert> = {},
) {
  await db.insert(TelemetryEventTable).values({
    id: createDenTypeId("telemetryEvent"), org_id: organizationId, member_id: memberId,
    event_type: "task.completed", event_timestamp: ago(DAY_MS), session_id: "test-session", source: "app",
    ...event,
  })
}

test("sends at 24 hours, even with a pending app sign-in or first-party MCP token, and only once ever", async () => {
  const candidate = await fixture("Connect due")
  await task(candidate, { event_type: "task.failed" })
  await db.insert(ConnectedAccountTable).values({
    id: createDenTypeId("connectedAccount"), organizationId: candidate.organizationId,
    orgMembershipId: candidate.memberId, providerId: "linear", pendingCodeVerifier: "test-verifier",
  })
  await db.insert(OAuthAccessTokenTable).values({
    id: createDenTypeId("oauthAccessToken"), userId: candidate.userId, clientId: DEN_MCP_FIRST_PARTY_CLIENT_ID,
    token: "first-party-test-token", scopes: JSON.stringify(["mcp:read"]), expiresAt: new Date(now.getTime() + DAY_MS),
  })
  assert.equal(await run(now, 0), 0)
  assert.equal(await run(ago(1)), 0)
  assert.equal(await run(), 1)
  const email = getLastDevEmail("onboardingConnect")
  assert.equal(email?.to, candidate.person.email)
  assert.equal(email?.subject, "Connect an app to OpenWork")
  assert.ok(email.html.includes(`${env.betterAuthUrl}/dashboard/library?show=connectors&amp;workbotOrganizationId=${candidate.organizationId}`))
  assert.match(email.html, /Slack, Gmail, or Linear/)
  assert.ok(email.html.includes(`claude mcp add --transport http openwork ${env.apiPublicUrl}/mcp/agent`))
  assert.ok(email.html.includes("https://openworklabs.com/docs/start-here/connect-openwork-mcp"))
  assert.match(email.html, /\/v1\/email\/unsubscribe\?email=.*&amp;topic=onboarding/)
  assert.equal(await run(), 0)
  assert.equal(await run(new Date(now.getTime() + 4 * DAY_MS)), 0)
  assert.equal(sentTo(candidate.person.email), 1)
})

test("ignores signups outside the window, unverified email and events that are not activation tasks", async () => {
  await task(await fixture("Old signup", { signup: ago(31 * DAY_MS) }))
  await task(await fixture("Unverified signup", { verified: false }))
  const notActivated = await fixture("Not activated")
  await task(notActivated, { session_id: null })
  await task(notActivated, { source: "agent" })
  await task(notActivated, { event_timestamp: ago(4 * DAY_MS) })
  await task(notActivated, { org_id: createDenTypeId("organization") })
  const removed = await fixture("Task from former workspace")
  await task(removed)
  await db.update(MemberTable).set({ removedAt: now }).where(eq(MemberTable.id, removed.memberId))
  await den.createOrg(removed.person, "Current workspace")
  const pending = await fixture("Pending membership")
  await task(pending)
  await db.update(MemberTable).set({ joinedAt: null }).where(eq(MemberTable.id, pending.memberId))
  assert.equal(await run(), 0)
})

test("skips people who already connected an app or authorized a third-party MCP client", async () => {
  const setup = await fixture("Set up own app")
  await task(setup)
  await db.insert(ExternalMcpConnectionTable).values({
    id: createDenTypeId("externalMcpConnection"), organizationId: setup.organizationId, name: "Test connector",
    url: "https://connector.example.test/mcp", authType: "none", createdByOrgMembershipId: setup.memberId,
    connectedAt: now,
  })

  const signedIn = await fixture("Signed in to org app")
  await task(signedIn)
  await db.insert(ConnectedAccountTable).values({
    id: createDenTypeId("connectedAccount"), organizationId: signedIn.organizationId,
    orgMembershipId: signedIn.memberId, providerId: "google-workspace", accessToken: "connected-test-token",
  })

  const gateway = await fixture("Third party MCP")
  await task(gateway)
  await db.insert(OAuthRefreshTokenTable).values({
    id: createDenTypeId("oauthRefreshToken"), userId: gateway.userId, clientId: "test-third-party-client",
    token: "refresh-test-token", scopes: JSON.stringify(["openid", "mcp:write"]), expiresAt: new Date(now.getTime() + DAY_MS),
  })
  // Losing access to the former workspace does not mean they never learned how to connect.
  const current = await den.createOrg(signedIn.person, "Current signed-in workspace")
  await db.update(MemberTable).set({ removedAt: now }).where(eq(MemberTable.id, signedIn.memberId))
  const memberId = normalizeDenTypeId("member", current.owner.memberId)
  await db.update(MemberTable).set({ joinedAt: ago(2 * DAY_MS) }).where(eq(MemberTable.id, memberId))
  assert.equal((await den.setFeature(current.orgId, "onboardingEmails", true)).status, 200)
  await task({ memberId, organizationId: normalizeDenTypeId("organization", current.orgId) })
  assert.equal(await run(), 0)
})

test("the oldest active membership sets the flag even when the task was in another workspace", async () => {
  const candidate = await fixture("Oldest workspace flag", { flag: false })
  const second = await den.createOrg(candidate.person, "Newer Workspace")
  assert.equal((await den.setFeature(second.orgId, "onboardingEmails", true)).status, 200)
  const memberId = normalizeDenTypeId("member", second.owner.memberId)
  await db.update(MemberTable).set({ createdAt: ago(2 * DAY_MS), joinedAt: ago(2 * DAY_MS) }).where(eq(MemberTable.id, memberId))
  await task({ memberId, organizationId: normalizeDenTypeId("organization", second.orgId) })
  assert.equal(await run(), 0)
  assert.equal((await den.setFeature(candidate.orgId, "onboardingEmails", true)).status, 200)
  assert.equal(await run(), 1)
  assert.equal(sentTo(candidate.person.email), 1)
})

test("honors topic opt-out and delays a send for the two-day frequency cap", async () => {
  const optedOut = await fixture("Opted out of onboarding")
  await task(optedOut)
  await recordLifecycleUnsubscribe(optedOut.person.email, "onboarding")

  const capped = await fixture("Recently emailed")
  await task(capped)
  await db.insert(LifecycleEmailTable).values({
    kind: LIFECYCLE_EMAIL_KINDS.onboardingFirstTask, subjectKey: capped.userId, recipient: capped.person.email,
    status: "sent", createdAt: now, sentAt: now,
  })
  assert.equal(await run(), 0)
  assert.equal(await run(new Date(now.getTime() + 2 * DAY_MS + 1)), 1)
  assert.equal(sentTo(capped.person.email), 1)
  assert.equal(sentTo(optedOut.person.email), 0)
})

test("a full flag-off page does not block later candidates when the budget is small", async () => {
  const off = await fixture("Flag off earlier", { flag: false, signup: ago(4 * DAY_MS) })
  const eligible = await fixture("Flag on later")
  await task(off)
  await task(eligible)

  assert.equal(await run(now, 1), 0)
  assert.equal(await run(now, 1), 1)
  assert.equal(sentTo(eligible.person.email), 1)
  assert.equal(sentTo(off.person.email), 0)
})

test("an already delivered later step does not send the owner backwards in that workspace", async () => {
  const candidate = await fixture("Missed the connect window")
  await task(candidate)
  await db.insert(LifecycleEmailTable).values({
    kind: LIFECYCLE_EMAIL_KINDS.teamNudge, subjectKey: candidate.organizationId,
    recipient: candidate.person.email, status: "sent", createdAt: ago(3 * DAY_MS), sentAt: ago(3 * DAY_MS),
  })
  await run()
  assert.equal(sentTo(candidate.person.email), 0)
})
