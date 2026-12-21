import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { after, test } from "node:test"
import { bootDen, field, list, summary, text } from "./harness.js"

const stamp = Date.now().toString(36)
const ownerEmail = `invite-owner+${stamp}@example.test`
const bootstrapCode = `bootstrap-${stamp}`
const ssoDomain = `directory-${stamp}.test`
const den = await bootDen({ env: {
  DEN_ORG_MODE: "single_org",
  DEN_SINGLE_ORG_SLUG: `invite-${stamp}`,
  DEN_SINGLE_ORG_OWNER_EMAILS: ownerEmail,
  DEN_SINGLE_ORG_ALLOW_PUBLIC_SIGNUP: "false",
  DEN_INITIAL_ADMIN_BOOTSTRAP_CODE: bootstrapCode,
  DEN_REQUIRE_EMAIL_VERIFICATION: "false",
} })
const realFetch = globalThis.fetch
after(async () => {
  globalThis.fetch = realFetch
  await den.close()
})
const { client } = await import("../../src/db.js")
if (!("getConnection" in client)) throw new Error("Invitation fixtures require the disposable MySQL harness")
const { getLastDevEmail } = await import("../../src/utils/email/send-email.js")

const address = (label: string) => `${label}+${stamp}@outside.test`

async function claimSingleton() {
  const grant = await den.request(null, "POST", "/v1/auth/bootstrap/verify", { body: { email: ownerEmail, code: bootstrapCode } })
  assert.equal(grant.status, 200, summary(grant))
  const signedUp = await den.request(null, "POST", "/api/auth/sign-up/email", { body: {
    email: ownerEmail, name: "Invite Owner", password: den.password, bootstrapGrant: text(field(grant.body, "grant"), "bootstrap grant"),
  } })
  assert.equal(signedUp.status, 200, summary(signedUp))
  const signedIn = await den.signIn(ownerEmail)
  assert.equal(signedIn.status, 200, summary(signedIn))
  const token = text(field(signedIn.body, "token"), "owner token")
  const orgs = await den.request(token, "GET", "/v1/me/orgs")
  const cookie = text(signedIn.headers.get("set-cookie")?.split(";")[0], "owner cookie")
  return { token, cookie, orgId: text(list(field(orgs.body, "orgs"))[0]?.id, "organization id") }
}
const { token: ownerToken, cookie: ownerCookie, orgId } = await claimSingleton()

async function invite(email: string, role: "member" | "admin" = "admin") {
  const invited = await den.request(ownerToken, "POST", "/v1/invitations", { orgId, body: { email, role } })
  assert.ok(invited.status < 300, summary(invited))
  return { id: text(field(invited.body, "invitationId"), "invitation id"), token: text(field(invited.body, "inviteToken"), "invite token") }
}

const signUp = (email: string, invitation: string) => den.request(null, "POST", `/api/auth/sign-up/email?invite=${encodeURIComponent(invitation)}`, {
  body: { email, name: "Invited Person", password: den.password },
})

async function memberships(email: string) {
  const [rows] = await client.query("SELECT m.role FROM member m JOIN user u ON u.id = m.user_id WHERE u.email = ? AND m.removed_at IS NULL", [email])
  return list(rows).map((row) => row.role)
}

async function invitationStatus(id: string) {
  const [rows] = await client.query("SELECT status FROM invitation WHERE id = ?", [id])
  return list(rows)[0]?.status
}

async function userCount(email: string) {
  const [rows] = await client.query("SELECT COUNT(*) AS count FROM user WHERE email = ?", [email])
  return Number(list(rows)[0]?.count)
}

test("only the secret link opens closed sign-up, not the invitation's own id", async () => {
  const email = address("by-id")
  const invitation = await invite(email)
  const refused = await signUp(email, invitation.id)
  assert.equal(refused.status, 403, summary(refused))
  assert.equal(await userCount(email), 0)
  assert.equal(await invitationStatus(invitation.id), "pending")

  const options = (value: string) => den.request(null, "GET", `/v1/auth/login-options?email=${encodeURIComponent(email)}&invite=${encodeURIComponent(value)}`)
  assert.notDeepEqual((await options(invitation.id)).body, (await options(invitation.token)).body)

  const accepted = await signUp(email, invitation.token)
  assert.equal(accepted.status, 200, summary(accepted))
  assert.deepEqual(await memberships(email), ["admin"])
  assert.equal(await invitationStatus(invitation.id), "accepted")
})

test("another person's link does not open sign-up for a different invited address", async () => {
  const email = address("wanted-role")
  const wanted = await invite(email)
  const other = await invite(address("other-invitee"), "member")
  assert.equal((await signUp(email, other.token)).status, 403)
  assert.equal(await userCount(email), 0)
  assert.equal(await invitationStatus(wanted.id), "pending")
})

test("an unverified account with the invited address gets the invited role only through the link", async () => {
  const email = address("claimed-address")
  const first = await invite(email, "member")
  assert.equal((await signUp(email, first.token)).status, 200)
  assert.deepEqual(await memberships(email), ["member"])
  const roster = await den.request(ownerToken, "GET", "/v1/org", { orgId })
  const memberId = text(list(field(roster.body, "members")).find((entry) => field(entry, "user", "email") === email)?.id, "member id")
  const removed = await den.request(ownerToken, "DELETE", `/v1/members/${memberId}`, { orgId })
  assert.ok(removed.status < 300, summary(removed))

  const again = await invite(email)
  const signedIn = await den.signIn(email)
  assert.equal(signedIn.status, 200, summary(signedIn))
  const token = text(field(signedIn.body, "token"), "session token")
  await den.request(token, "GET", "/v1/me/orgs")
  assert.deepEqual(await memberships(email), [])
  assert.equal(await invitationStatus(again.id), "pending")

  const byId = await den.request(token, "POST", "/v1/orgs/invitations/accept", { body: { id: again.id } })
  assert.equal(byId.status, 404, summary(byId))
  assert.deepEqual(await memberships(email), [])

  const byLink = await den.request(token, "POST", "/v1/orgs/invitations/accept", { body: { id: again.token } })
  assert.equal(byLink.status, 200, summary(byLink))
  assert.deepEqual(await memberships(email), ["admin"])
})

test("an existing account without a membership joins as a member, and its admin invitation waits for the link", async () => {
  const email = address("existing-account")
  const seed = await invite(email, "member")
  assert.equal((await signUp(email, seed.token)).status, 200)
  await client.execute("DELETE m FROM member m JOIN user u ON u.id = m.user_id WHERE u.email = ?", [email])
  const invitation = await invite(email)

  const signedIn = await den.signIn(email)
  assert.equal(signedIn.status, 200, summary(signedIn))
  const token = text(field(signedIn.body, "token"), "session token")
  assert.deepEqual(await memberships(email), ["member"])
  assert.equal(await invitationStatus(invitation.id), "pending")

  const accepted = await den.request(token, "POST", "/v1/orgs/invitations/accept", { body: { id: invitation.token } })
  assert.equal(accepted.status, 200, summary(accepted))
  assert.deepEqual(await memberships(email), ["admin"])
  assert.equal(await invitationStatus(invitation.id), "accepted")
})

test("a verified address keeps its invited role at sign-in without the link", async () => {
  const email = address("verified")
  const seed = await invite(email, "member")
  assert.equal((await signUp(email, seed.token)).status, 200)
  await client.execute("DELETE m FROM member m JOIN user u ON u.id = m.user_id WHERE u.email = ?", [email])
  const invitation = await invite(email)
  const sent = await den.request(null, "POST", "/api/auth/email-otp/send-verification-otp", { body: { email, type: "sign-in" } })
  assert.equal(sent.status, 200, summary(sent))
  const code = text(getLastDevEmail("verification")?.html.match(/\b(\d{6})\b/)?.[1], "code")
  const signedIn = await den.request(null, "POST", "/api/auth/sign-in/email-otp", { body: { email, otp: code } })
  assert.equal(signedIn.status, 200, summary(signedIn))
  assert.deepEqual(await memberships(email), ["admin"])
  assert.equal(await invitationStatus(invitation.id), "accepted")
})

test("a person who signs in with the organization's SSO keeps the invited role", async () => {
  const owner = den.as({ token: ownerToken, cookie: ownerCookie, email: ownerEmail, name: "Invite Owner", userId: "" }, orgId)
  const idp = "https://idp.example.test"
  const saved = await owner("POST", "/v1/sso/oidc", {
    issuer: idp, domain: ssoDomain, clientId: "example-client", clientSecret: randomUUID(), skipDiscovery: true,
    authorizationEndpoint: `${idp}/authorize`, tokenEndpoint: `${idp}/token`, jwksEndpoint: `${idp}/jwks`, userInfoEndpoint: `${idp}/userinfo`,
  })
  assert.equal(saved.status, 201, summary(saved))
  await client.execute("UPDATE sso_provider SET domain_verified = true WHERE organization_id = ?", [orgId])
  await den.arrangeSsoConnectionEnabled(orgId)
  const providerId = text(field(saved.body, "connection", "providerId"), "provider id")

  async function signInWithSso(email: string) {
    const started = await den.request(null, "POST", "/api/auth/sign-in/sso", { body: { providerId, callbackURL: "http://localhost:3005/" } })
    assert.equal(started.status, 200, summary(started))
    const state = new URL(text(field(started.body, "url"), "authorization URL")).searchParams.get("state") ?? ""
    globalThis.fetch = async (input, init) => {
      const url = input instanceof Request ? input.url : String(input)
      if (url === `${idp}/token`) return Response.json({ access_token: "synthetic-access", token_type: "Bearer", expires_in: 3600 })
      if (url === `${idp}/userinfo`) return Response.json({ sub: `idp-${email}`, email, name: "Directory Person" })
      return realFetch(input, init)
    }
    try {
      const cookie = started.headers.getSetCookie().map((entry) => entry.split(";")[0]).join("; ")
      const finished = await den.request(null, "GET", `/api/auth/sso/callback/${encodeURIComponent(providerId)}?code=synthetic&state=${encodeURIComponent(state)}`, { headers: { cookie } })
      assert.equal(finished.status, 302, summary(finished))
      assert.equal(new URL(text(finished.headers.get("location"), "redirect")).searchParams.get("error"), null)
    } finally {
      globalThis.fetch = realFetch
    }
  }

  const invited = `invited@${ssoDomain}`
  const invitation = await invite(invited)
  await signInWithSso(invited)
  assert.deepEqual(await memberships(invited), ["admin"])
  assert.equal(await invitationStatus(invitation.id), "accepted")

  const uninvited = `uninvited@${ssoDomain}`
  await signInWithSso(uninvited)
  assert.deepEqual(await memberships(uninvited), ["member"])
})
