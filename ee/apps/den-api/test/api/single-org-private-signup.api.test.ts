import assert from "node:assert/strict"
import { after, test } from "node:test"
import { bootDen, field, list, summary, text, type Session } from "./harness.js"

const stamp = Date.now().toString(36)
const ownerEmail = `private-owner+${stamp}@example.test`
const bootstrapCode = `bootstrap-${stamp}`
const den = await bootDen({ env: {
  DEN_ORG_MODE: "single_org",
  DEN_SINGLE_ORG_NAME: "Private workspace",
  DEN_SINGLE_ORG_SLUG: `private-${stamp}`,
  DEN_SINGLE_ORG_OWNER_EMAILS: ownerEmail,
  DEN_SINGLE_ORG_ALLOW_PUBLIC_SIGNUP: "false",
  DEN_INITIAL_ADMIN_BOOTSTRAP_CODE: bootstrapCode,
} })
after(() => den.close())
const { client } = await import("../../src/db.js")
if (!("getConnection" in client)) throw new Error("Private signup fixtures require the disposable MySQL harness")
const { getLastDevEmail } = await import("../../src/utils/email/send-email.js")

const post = (path: string, body: unknown) => den.request(null, "POST", path, { body })
const address = (label: string) => `${label}+${stamp}@outside.test`

async function accountState(email: string) {
  const [rows] = await client.query(`SELECT
    (SELECT COUNT(*) FROM user WHERE email = ?) AS users,
    (SELECT COUNT(*) FROM session s JOIN user u ON u.id = s.user_id WHERE u.email = ?) AS sessions,
    (SELECT COUNT(*) FROM member m JOIN user u ON u.id = m.user_id WHERE u.email = ?) AS memberships`, [email, email, email])
  const [row] = list(rows)
  return { users: Number(row?.users), sessions: Number(row?.sessions), memberships: Number(row?.memberships) }
}
const nothing = { users: 0, sessions: 0, memberships: 0 }

async function signInCode(email: string) {
  const sent = await post("/api/auth/email-otp/send-verification-otp", { email, type: "sign-in" })
  assert.equal(sent.status, 200, summary(sent))
  const mail = getLastDevEmail("verification")
  assert.equal(mail?.to, email)
  assert.match(mail.subject, /^Your OpenWork sign-in code is \d{6}$/)
  assert.match(mail.html, /Sign in to OpenWork/)
  return text(mail.html.match(/\b(\d{6})\b/)?.[1], "sign-in code")
}

let owner: Session
let orgId = ""
const invite = async (email: string, role: "member" | "admin" = "member") => {
  const invited = await den.request(owner.token, "POST", "/v1/invitations", { orgId, body: { email, role } })
  assert.ok(invited.status < 300, summary(invited))
  return text(field(invited.body, "invitationId") ?? field(invited.body, "invitation", "id") ?? field(invited.body, "id"), `invitation id (${summary(invited)})`)
}

test("the configured administrator sets up the private workspace with a verified bootstrap grant", async () => {
  const verified = await post("/v1/auth/bootstrap/verify", { email: ownerEmail, code: bootstrapCode })
  assert.equal(verified.status, 200, summary(verified))
  const created = await post("/api/auth/sign-up/email", {
    email: ownerEmail, name: "Private Owner", password: den.password, bootstrapGrant: text(field(verified.body, "grant"), "bootstrap grant"),
  })
  assert.equal(created.status, 200, summary(created))
  const signedIn = await den.signIn(ownerEmail)
  assert.equal(signedIn.status, 200, summary(signedIn))
  owner = { name: "Private Owner", email: ownerEmail, cookie: text(signedIn.headers.get("set-cookie")?.split(";")[0], "owner cookie"), token: text(field(signedIn.body, "token"), "owner token"), userId: text(field(signedIn.body, "user", "id"), "owner id") }
  const orgs = await den.request(owner.token, "GET", "/v1/me/orgs")
  orgId = text(list(field(orgs.body, "orgs"))[0]?.id, `private workspace id (${summary(orgs)})`)
})

test("an uninvited person cannot create an account with a password or a real sign-in code", async () => {
  const email = address("uninvited")
  const password = await post("/api/auth/sign-up/email", { email, name: "Uninvited", password: den.password })
  assert.equal(password.status, 403, summary(password))

  const denied = await post("/api/auth/sign-in/email-otp", { email, otp: await signInCode(email) })
  assert.equal(denied.status, 403, summary(denied))
  assert.equal(field(denied.body, "token"), undefined)
  assert.doesNotMatch(denied.headers.get("set-cookie") ?? "", /session_token/)
  assert.deepEqual(await accountState(email), nothing)
})

test("a made-up bootstrap grant on a sign-in code grants no exception", async () => {
  const email = address("forged-bootstrap")
  const denied = await post("/api/auth/sign-in/email-otp", { email, otp: await signInCode(email), bootstrapGrant: "not-a-valid-grant" })
  assert.equal(denied.status, 403, summary(denied))
  assert.deepEqual(await accountState(email), nothing)
})

test("an invited person signs in with a code, keeps the invited role, and returns without a second membership", async () => {
  const email = address("invited")
  await invite(email, "admin")
  assert.deepEqual(await accountState(email), nothing)
  for (const attempt of [1, 2]) {
    const signedIn = await post("/api/auth/sign-in/email-otp", { email, otp: await signInCode(email) })
    assert.equal(signedIn.status, 200, summary(signedIn))
    assert.ok(text(field(signedIn.body, "token"), "session token"))
    assert.deepEqual(await accountState(email), { users: 1, sessions: attempt, memberships: 1 })
  }
  const roster = await den.request(owner.token, "GET", "/v1/org", { orgId })
  const member = list(field(roster.body, "members")).find((entry) => field(entry, "user", "email") === email)
  assert.equal(member?.role, "admin")
})

test("a canceled or expired invitation no longer lets a delivered code create an account", async () => {
  const canceled = address("canceled")
  const canceledId = await invite(canceled)
  const canceledCode = await signInCode(canceled)
  const cancel = await den.request(owner.token, "POST", `/v1/invitations/${canceledId}/cancel`, { orgId })
  assert.ok(cancel.status < 300, summary(cancel))
  const afterCancel = await post("/api/auth/sign-in/email-otp", { email: canceled, otp: canceledCode })
  assert.equal(afterCancel.status, 403, summary(afterCancel))
  assert.deepEqual(await accountState(canceled), nothing)

  const expired = address("expired")
  const expiredId = await invite(expired)
  const expiredCode = await signInCode(expired)
  await client.execute("UPDATE invitation SET expires_at = DATE_SUB(NOW(), INTERVAL 1 HOUR) WHERE id = ?", [expiredId])
  const afterExpiry = await post("/api/auth/sign-in/email-otp", { email: expired, otp: expiredCode })
  assert.equal(afterExpiry.status, 403, summary(afterExpiry))
  assert.deepEqual(await accountState(expired), nothing)
})

test("directory provisioning still creates people while self-service signup is closed", async () => {
  const domain = `directory-${stamp}.test`
  const saml = await den.as(owner, orgId)("POST", "/v1/sso/saml", {
    issuer: `http://127.0.0.1/saml/private-${stamp}`,
    domain,
    entryPoint: "https://login.example.test/private/saml2",
    cert: "fixture-signing-certificate",
    audience: "http://127.0.0.1:8790",
  })
  assert.equal(saml.status, 201, summary(saml))
  await client.execute("UPDATE sso_provider SET domain_verified = true WHERE organization_id = ?", [orgId])
  await den.arrangeSsoConnectionEnabled(orgId)
  const issued = await den.as(owner, orgId)("POST", "/v1/scim/token")
  assert.equal(issued.status, 201, summary(issued))

  const email = `provisioned@${domain}`
  const created = await den.request(null, "POST", "/api/auth/scim/v2/Users", {
    headers: {
      authorization: `Bearer ${text(field(issued.body, "scimToken"), "SCIM token")}`,
      accept: "application/scim+json, application/json",
      "content-type": "application/scim+json",
    },
    body: {
      schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"],
      userName: email,
      name: { givenName: "Provisioned", familyName: "Person" },
      displayName: "Provisioned Person",
      emails: [{ primary: true, value: email, type: "work" }],
      externalId: `provisioned-${stamp}`,
      active: true,
    },
  })
  assert.equal(created.status, 201, summary(created))
  assert.equal((await accountState(email)).users, 1)
})
