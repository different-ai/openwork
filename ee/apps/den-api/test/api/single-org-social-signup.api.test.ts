import assert from "node:assert/strict"
import { after, test } from "node:test"
import { bootDen, field, list, summary, text } from "./harness.js"

const stamp = Date.now().toString(36)
const ownerEmail = `first-owner+${stamp}@example.test`
const den = await bootDen({ env: {
  DEN_ORG_MODE: "single_org",
  DEN_SINGLE_ORG_SLUG: `social-${stamp}`,
  DEN_SINGLE_ORG_OWNER_EMAILS: ownerEmail,
  DEN_SINGLE_ORG_ALLOW_PUBLIC_SIGNUP: "false",
  DEN_INITIAL_ADMIN_BOOTSTRAP_CODE: "",
  GOOGLE_CLIENT_ID: "synthetic-google-client",
  GOOGLE_CLIENT_SECRET: "synthetic-google-secret",
} })
const realFetch = globalThis.fetch
after(async () => {
  globalThis.fetch = realFetch
  await den.close()
})
const { client } = await import("../../src/db.js")
if (!("getConnection" in client)) throw new Error("Social sign-up fixtures require the disposable MySQL harness")
const { getLastDevEmail } = await import("../../src/utils/email/send-email.js")

const address = (label: string) => `${label}+${stamp}@outside.test`

async function accountState(email: string) {
  const [rows] = await client.query(`SELECT
    (SELECT COUNT(*) FROM user WHERE email = ?) AS users,
    (SELECT COUNT(*) FROM account a JOIN user u ON u.id = a.user_id WHERE u.email = ?) AS accounts,
    (SELECT COUNT(*) FROM session s JOIN user u ON u.id = s.user_id WHERE u.email = ?) AS sessions,
    (SELECT GROUP_CONCAT(m.role) FROM member m JOIN user u ON u.id = m.user_id WHERE u.email = ?) AS roles`, [email, email, email, email])
  const [row] = list(rows)
  return { users: Number(row?.users), accounts: Number(row?.accounts), sessions: Number(row?.sessions), roles: row?.roles ?? null }
}
const nothing = { users: 0, accounts: 0, sessions: 0, roles: null }

function unsignedIdToken(claims: Record<string, unknown>) {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url")
  return `${encode({ alg: "none" })}.${encode(claims)}.synthetic`
}

async function signInWithGoogle(email: string, emailVerified = true) {
  const started = await den.request(null, "POST", "/api/auth/sign-in/social", {
    body: { provider: "google", callbackURL: "http://localhost:3005/", errorCallbackURL: "http://localhost:3005/" },
  })
  assert.equal(started.status, 200, summary(started))
  const state = new URL(text(field(started.body, "url"), "authorization URL")).searchParams.get("state")
  globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input)
    if (url !== "https://oauth2.googleapis.com/token") return realFetch(input, init)
    return Response.json({
      access_token: "synthetic-access", token_type: "Bearer", expires_in: 3600,
      id_token: unsignedIdToken({ sub: `google-${email}`, email, email_verified: emailVerified, name: "Social Person" }),
    })
  }
  try {
    const cookie = started.headers.getSetCookie().map((entry) => entry.split(";")[0]).join("; ")
    const finished = await den.request(null, "GET", `/api/auth/callback/google?code=synthetic&state=${encodeURIComponent(state ?? "")}`, { headers: { cookie } })
    assert.equal(finished.status, 302, summary(finished))
    return {
      error: new URL(text(finished.headers.get("location"), "redirect")).searchParams.get("error"),
      signedIn: finished.headers.getSetCookie().some((entry) => /session_token=[^;]/.test(entry)),
    }
  } finally {
    globalThis.fetch = realFetch
  }
}

async function signInWithCode(email: string) {
  const sent = await den.request(null, "POST", "/api/auth/email-otp/send-verification-otp", { body: { email, type: "sign-in" } })
  assert.equal(sent.status, 200, summary(sent))
  const mail = getLastDevEmail("verification")
  assert.equal(mail?.to, email)
  return den.request(null, "POST", "/api/auth/sign-in/email-otp", { body: { email, otp: text(mail.html.match(/\b(\d{6})\b/)?.[1], "code") } })
}

test("before anyone has signed in, only the configured owner can create the first account without a setup code", async () => {
  const stranger = address("early")
  assert.deepEqual(await signInWithGoogle(stranger), { error: "single_org_signup_disabled", signedIn: false })
  assert.equal((await signInWithCode(stranger)).status, 403)
  assert.deepEqual(await accountState(stranger), nothing)

  assert.deepEqual(await signInWithGoogle(ownerEmail, false), { error: "single_org_signup_disabled", signedIn: false })
  assert.deepEqual(await accountState(ownerEmail), nothing)

  assert.deepEqual(await signInWithGoogle(ownerEmail), { error: null, signedIn: true })
  assert.deepEqual(await accountState(ownerEmail), { users: 1, accounts: 1, sessions: 1, roles: "owner" })
})

test("an uninvited person cannot create an account with a social sign-in", async () => {
  const email = address("uninvited")
  assert.deepEqual(await signInWithGoogle(email), { error: "single_org_signup_disabled", signedIn: false })
  assert.deepEqual(await accountState(email), nothing)
})

test("an invited person joins with a verified social account, and an existing member keeps signing in", async () => {
  const owner = await signInWithCode(ownerEmail)
  assert.equal(owner.status, 200, summary(owner))
  const ownerToken = text(field(owner.body, "token"), "owner token")
  const orgs = await den.request(ownerToken, "GET", "/v1/me/orgs")
  const orgId = text(list(field(orgs.body, "orgs"))[0]?.id, "organization id")
  const email = address("invited")
  const invited = await den.request(ownerToken, "POST", "/v1/invitations", { orgId, body: { email, role: "admin" } })
  assert.ok(invited.status < 300, summary(invited))

  assert.deepEqual(await signInWithGoogle(email, false), { error: "single_org_signup_disabled", signedIn: false })
  assert.deepEqual(await accountState(email), nothing)

  assert.deepEqual(await signInWithGoogle(email), { error: null, signedIn: true })
  assert.deepEqual(await accountState(email), { users: 1, accounts: 1, sessions: 1, roles: "admin" })
  assert.deepEqual(await signInWithGoogle(email), { error: null, signedIn: true })
  assert.deepEqual(await accountState(email), { users: 1, accounts: 1, sessions: 2, roles: "admin" })
})
