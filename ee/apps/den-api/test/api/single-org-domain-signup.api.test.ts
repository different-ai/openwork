import assert from "node:assert/strict"
import { after, test } from "node:test"
import { bootDen, field, list, summary, text } from "./harness.js"

const stamp = Date.now().toString(36)
const ownerEmail = `domain-owner+${stamp}@allowed.test`
const den = await bootDen({ env: {
  DEN_ORG_MODE: "single_org",
  DEN_SINGLE_ORG_SLUG: `domain-${stamp}`,
  DEN_SINGLE_ORG_OWNER_EMAILS: ownerEmail,
  DEN_SINGLE_ORG_ALLOW_PUBLIC_SIGNUP: "true",
} })
after(() => den.close())
const { client } = await import("../../src/db.js")
if (!("getConnection" in client)) throw new Error("Domain sign-up fixtures require the disposable MySQL harness")
const { getLastDevEmail } = await import("../../src/utils/email/send-email.js")

async function signInWithCode(email: string) {
  const sent = await den.request(null, "POST", "/api/auth/email-otp/send-verification-otp", { body: { email, type: "sign-in" } })
  assert.equal(sent.status, 200, summary(sent))
  const mail = getLastDevEmail("verification")
  assert.equal(mail?.to, email)
  return den.request(null, "POST", "/api/auth/sign-in/email-otp", { body: { email, otp: text(mail.html.match(/\b(\d{6})\b/)?.[1], "code") } })
}

async function users(email: string) {
  const [rows] = await client.query("SELECT COUNT(*) AS count FROM user WHERE email = ?", [email])
  return Number(list(rows)[0]?.count)
}

test("open sign-up by email code follows the workspace's allowed email domains", async () => {
  const owner = await signInWithCode(ownerEmail)
  assert.equal(owner.status, 200, summary(owner))
  const token = text(field(owner.body, "token"), "owner token")
  const orgs = await den.request(token, "GET", "/v1/me/orgs")
  const orgId = text(list(field(orgs.body, "orgs"))[0]?.id, "organization id")

  const beforeRestriction = `open+${stamp}@elsewhere.test`
  assert.equal((await signInWithCode(beforeRestriction)).status, 200)

  const restricted = await den.request(token, "PATCH", "/v1/org", { orgId, body: { allowedEmailDomains: ["allowed.test"] } })
  assert.equal(restricted.status, 200, summary(restricted))

  const outside = `outside+${stamp}@elsewhere.test`
  const refused = await signInWithCode(outside)
  assert.equal(refused.status, 403, summary(refused))
  assert.equal(field(refused.body, "code"), "email_domain_restricted")
  assert.equal(await users(outside), 0)

  const inside = `inside+${stamp}@allowed.test`
  assert.equal((await signInWithCode(inside)).status, 200)
  assert.equal((await signInWithCode(beforeRestriction)).status, 200, "an existing account keeps signing in")
})
