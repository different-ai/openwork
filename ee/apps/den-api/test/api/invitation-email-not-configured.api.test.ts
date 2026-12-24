import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { after, test } from "node:test"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { AuthSessionTable, AuthUserTable } from "@openwork-ee/den-db/schema"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen, field, list, summary, text } from "./harness.js"

const stockMailSettings = { OPENWORK_DEV_MODE: "0", SMTP_PORT: "587", SMTP_SECURE: "false", SMTP_HOST: "", SMTP_USER: "", SMTP_PASS: "", EMAIL_FROM: "", EMAIL_URL: "", RESEND_API_KEY: "" }
const verificationRequired = process.env.DEN_TEST_REQUIRED_VERIFICATION === "1"
const ownerEmail = "owner@example.test"
const bootstrapCode = "synthetic-bootstrap-code"

const den = await bootDen({ env: {
  ...stockMailSettings,
  ...(verificationRequired ? {
    DEN_ORG_MODE: "single_org",
    DEN_SINGLE_ORG_OWNER_EMAILS: ownerEmail,
    DEN_SINGLE_ORG_ALLOW_PUBLIC_SIGNUP: "false",
    DEN_INITIAL_ADMIN_BOOTSTRAP_CODE: bootstrapCode,
    DEN_REQUIRE_EMAIL_VERIFICATION: "true",
  } : {}),
} })
const { client } = await import("../../src/db.js")
if (!("getConnection" in client)) throw new Error("Invitation fixtures require the disposable MySQL harness")
const { emailReadiness } = await import("../../src/service-readiness.js")
after(() => den.close())

async function claimSingleton() {
  const grant = await den.request(null, "POST", "/v1/auth/bootstrap/verify", { body: { email: ownerEmail, code: bootstrapCode } })
  assert.equal(grant.status, 200, summary(grant))
  const name = "Mailless Owner"
  const signedUp = await den.request(null, "POST", "/api/auth/sign-up/email", { body: {
    email: ownerEmail, name, password: den.password, bootstrapGrant: text(field(grant.body, "grant"), "bootstrap grant"),
  } })
  assert.equal(signedUp.status, 200, summary(signedUp))
  const signedIn = await den.signIn(ownerEmail)
  assert.equal(signedIn.status, 200, summary(signedIn))
  const token = text(field(signedIn.body, "token"), "owner token")
  const loaded = await den.request(token, "GET", "/v1/org")
  assert.equal(loaded.status, 200, summary(loaded))
  return {
    orgId: text(field(loaded.body, "organization", "id"), "singleton id"),
    owner: { token, email: ownerEmail, name, userId: text(field(signedIn.body, "user", "id"), "owner id"), cookie: "" },
  }
}

const org = verificationRequired ? await claimSingleton() : await den.createOrg(await den.signUp("Mailless Owner"), "Mailless workspace")
const api = den.as(org.owner, org.orgId)

async function count(sql: string, args: string[]) {
  const [rows] = await client.query(sql, args)
  return Array.isArray(rows) && rows[0] && "count" in rows[0] ? Number(rows[0].count) : -1
}

test("an installation with only the default SMTP port is not set up for email, not misconfigured", async () => {
  const loaded = await api("GET", "/v1/org")
  assert.equal(loaded.status, 200, summary(loaded))
  const email = list(field(loaded.body, "deploymentCapabilities", "serviceReadiness", "services")).find((service) => service.id === "email")
  assert.equal(email?.state, "not_configured")
  assert.equal(email?.configured, false)
  assert.ok(!loaded.text.includes("SMTP_HOST"), "members never see deployment setting names")
})

test("the invitation is saved once, says no email was sent, and sending again never duplicates it", async () => {
  const email = `no-mail+${den.stamp}@example.test`
  const first = await api("POST", "/v1/invitations", { email, role: "member" })
  assert.equal(first.status, 502, summary(first))
  assert.equal(field(first.body, "error"), "invitation_email_failed")
  assert.equal(field(first.body, "reason"), "email_not_configured")
  assert.match(text(field(first.body, "message"), "message"), /^The invitation is saved, but no email was sent: this deployment has no email service set up\./)
  const invitationId = text(field(first.body, "invitationId"), "invitation id")
  const memberId = text(field(first.body, "memberId"), "pending member id")
  assert.ok(!first.text.includes("inviteToken"), "a failed send does not hand out the join token")

  const again = await api("POST", "/v1/invitations", { email, role: "member" })
  assert.equal(again.status, 502, summary(again))
  assert.equal(field(again.body, "invitationId"), invitationId, "the same invitation is reused")
  assert.equal(field(again.body, "memberId"), memberId)
  assert.equal(await count("SELECT COUNT(*) AS count FROM invitation WHERE organization_id = ? AND email = ?", [org.orgId, email]), 1)
  assert.equal(await count("SELECT COUNT(*) AS count FROM member WHERE organization_id = ? AND invite_id = ?", [org.orgId, invitationId]), 1)

  const roster = await api("GET", "/v1/org")
  const pending = list(field(roster.body, "members")).find((member) => member.id === memberId)
  assert.equal(field(pending, "user", "email"), email, "the saved invitation shows as a pending member")
})

test("the saved invitation's link is given only to people who may resend it, and joins that email only", async () => {
  const email = `link-only+${den.stamp}@example.test`
  const saved = await api("POST", "/v1/invitations", { email, role: "member" })
  assert.equal(saved.status, 502, summary(saved))
  const invitationId = text(field(saved.body, "invitationId"), "invitation id")

  const outsider = await den.createOrg(await den.signUp("Other Owner"), "Other workspace")
  const foreign = await den.as(outsider.owner, outsider.orgId)("GET", `/v1/invitations/${invitationId}/link`)
  assert.equal(foreign.status, 404, summary(foreign))
  const signedOut = await den.request(null, "GET", `/v1/invitations/${invitationId}/link`, { orgId: org.orgId })
  assert.equal(signedOut.status, 401, summary(signedOut))

  const link = await api("GET", `/v1/invitations/${invitationId}/link`)
  assert.equal(link.status, 200, summary(link))
  assert.equal(link.headers.get("cache-control"), "private, no-store")
  const inviteToken = new URL(text(field(link.body, "inviteLink"), "invite link")).searchParams.get("invite") ?? ""
  assert.ok(inviteToken.length >= 16)

  const stranger = await den.signUp("Link Stranger")
  const wrongPerson = await den.request(stranger.token, "POST", "/v1/orgs/invitations/accept", { body: { id: inviteToken } })
  assert.equal(wrongPerson.status, 404, summary(wrongPerson))

  const invitee = await den.signUp("Link Invitee", email)
  const accepted = await den.request(invitee.token, "POST", "/v1/orgs/invitations/accept", { body: { id: inviteToken } })
  assert.equal(accepted.status, 200, summary(accepted))
  const [users] = await client.query("SELECT email_verified AS verified FROM user WHERE id = ?", [invitee.userId])
  assert.deepEqual(users, [{ verified: 0 }], "joining through a link is not proof of the mailbox")

  const used = await api("GET", `/v1/invitations/${invitationId}/link`)
  assert.equal(used.status, 409, summary(used))

  const other = await api("POST", "/v1/invitations", { email: `someone-else+${den.stamp}@example.test`, role: "member" })
  const asNewMember = await den.as(invitee, org.orgId)("GET", `/v1/invitations/${text(field(other.body, "invitationId"), "invitation id")}/link`)
  assert.equal(asNewMember.status, 403, summary(asNewMember))
})

const requiredTest = "required verification refuses an invite without outgoing email"

test(requiredTest, async () => {
  // Better Auth captures the policy at module load. Use a fresh process for the other deployment mode.
  if (!verificationRequired) {
    const { NODE_TEST_CONTEXT: _parentTestContext, ...env } = process.env
    const { stdout } = await promisify(execFile)(process.execPath, [
      "--conditions=development", "--import", "tsx", "--test", "--test-reporter=tap",
      `--test-name-pattern=^${requiredTest}$`, fileURLToPath(import.meta.url),
    ], { env: { ...env, DEN_TEST_REQUIRED_VERIFICATION: "1" }, timeout: 120_000 })
    assert.match(stdout, new RegExp(`^ok 1 - ${requiredTest}$`, "m"))
    return
  }

  const email = `required+${den.stamp}@example.test`
  const invitation = await api("POST", "/v1/invitations", { email, role: "member" })
  assert.equal(invitation.status, 502, summary(invitation))
  const id = text(field(invitation.body, "invitationId"), "invitation id")
  const link = await api("GET", `/v1/invitations/${id}/link`)
  assert.equal(link.status, 200, summary(link))
  const token = new URL(text(field(link.body, "inviteLink"), "invite link")).searchParams.get("invite")
  assert.ok(token)

  const signUp = await den.request(null, "POST", `/api/auth/sign-up/email?invite=${encodeURIComponent(token)}`, {
    body: { email, name: "Invitee", password: den.password },
  })
  function assertUnavailable(result: typeof signUp) {
    assert.equal(result.status, 503, summary(result))
    assert.equal(field(result.body, "code"), "VERIFICATION_EMAIL_UNAVAILABLE")
    assert.match(text(field(result.body, "message"), "diagnostic"), /ask your administrator to configure outgoing email/i)
    assert.equal(result.headers.get("set-cookie"), null)
    assert.equal(field(result.body, "token"), undefined)
  }
  assertUnavailable(signUp)
  assert.equal(await count("SELECT COUNT(*) AS count FROM user WHERE email = ?", [email]), 0)
  assertUnavailable(await den.request(null, "POST", "/api/auth/email-otp/send-verification-otp", {
    body: { email, type: "email-verification" },
  }))

  // Model a previously signed-in, unverified account after an administrator turns verification on.
  const { db } = await import("../../src/db.js")
  const { createSessionToken, sessionTokenDigest } = await import("../../src/session-token.js")
  const userId = createDenTypeId("user")
  const sessionToken = createSessionToken()
  await db.insert(AuthUserTable).values({ id: userId, email, name: "Invitee", emailVerified: false })
  await db.insert(AuthSessionTable).values({
    id: createDenTypeId("session"), userId, token: sessionTokenDigest(sessionToken), expiresAt: new Date(Date.now() + 60_000),
  })
  const accepted = await den.request(sessionToken, "POST", "/v1/orgs/invitations/accept", { body: { id: token } })
  assert.equal(accepted.status, 403, summary(accepted))
  assert.equal(field(accepted.body, "error"), "email_verification_required")
  const preview = await den.request(null, "GET", `/v1/orgs/invitations/preview?id=${encodeURIComponent(token)}`)
  assert.equal(preview.status, 200, summary(preview))
  assert.equal(field(preview.body, "invitation", "id"), id)
  assert.equal(field(preview.body, "invitation", "status"), "pending")
})

test("email settings are classified by what they select, and tuning defaults select nothing", () => {
  const sender = { EMAIL_FROM: "OpenWork <invites@example.test>" }
  const relay = { SMTP_HOST: "smtp.example.test", ...sender }
  const cases: Array<[Record<string, string>, string, string, string[], string[]]> = [
    [{}, "not_configured", "not_configured", [], []],
    [{ SMTP_PORT: "587", SMTP_SECURE: "false" }, "not_configured", "not_configured", [], []],
    [{ SMTP_PORT: "587", SMTP_SECURE: "false", OPENWORK_DEV_MODE: "1" }, "not_configured", "not_configured", [], []],
    [{ SMTP_USER: "relay-user" }, "misconfigured", "missing_configuration", ["SMTP_HOST"], []],
    [{ SMTP_PASS: "relay-password", SMTP_PORT: "587" }, "misconfigured", "missing_configuration", ["SMTP_HOST"], []],
    [sender, "misconfigured", "missing_configuration", ["EMAIL_URL", "SMTP_HOST", "RESEND_API_KEY"], []],
    [{ SMTP_HOST: "smtp.example.test" }, "misconfigured", "missing_configuration", ["EMAIL_FROM"], ["email_smtp"]],
    [{ ...relay, SMTP_USER: "relay-user" }, "misconfigured", "missing_configuration", ["SMTP_PASS"], ["email_smtp"]],
    [{ ...relay, SMTP_PASS: "relay-password" }, "misconfigured", "missing_configuration", ["SMTP_USER"], ["email_smtp"]],
    [{ ...relay, SMTP_PORT: "smtp" }, "misconfigured", "invalid_configuration", [], ["email_smtp"]],
    [{ ...relay, SMTP_PORT: "70000" }, "misconfigured", "invalid_configuration", [], ["email_smtp"]],
    [{ ...relay, SMTP_SECURE: "yes" }, "misconfigured", "invalid_configuration", [], ["email_smtp"]],
    [relay, "unknown", "not_checked", [], ["email_smtp"]],
    [{ ...relay, SMTP_USER: "relay-user", SMTP_PASS: "relay-password", SMTP_PORT: "465", SMTP_SECURE: "true" }, "unknown", "not_checked", [], ["email_smtp"]],
    [{ RESEND_API_KEY: "re_synthetic" }, "misconfigured", "missing_configuration", ["EMAIL_FROM"], ["email_resend"]],
    [{ RESEND_API_KEY: "re_synthetic", ...sender }, "unknown", "not_checked", [], ["email_resend"]],
    [{ RESEND_API_KEY: "re_synthetic", ...relay }, "unknown", "not_checked", [], ["email_smtp"]],
    [{ ...relay, SMTP_PORT: "", SMTP_SECURE: "" }, "unknown", "not_checked", [], ["email_smtp"]],
    [{ ...relay, SMTP_PORT: " ", SMTP_SECURE: " " }, "unknown", "not_checked", [], ["email_smtp"]],
    [{ EMAIL_URL: "ses://us-east-1", ...sender }, "unknown", "not_checked", [], ["email_ses"]],
    [{ EMAIL_URL: "ses://us-east-1" }, "misconfigured", "missing_configuration", ["EMAIL_FROM"], ["email_ses"]],
    [{ EMAIL_URL: "smtps://relay-user:relay-password@smtp.example.test", ...sender }, "unknown", "not_checked", [], ["email_smtp"]],
    [{ EMAIL_URL: "smtp://relay.example.test:25?tls=none", ...sender }, "unknown", "not_checked", [], ["email_smtp"]],
    [{ EMAIL_URL: "smtp://relay-user@smtp.example.test", ...sender }, "misconfigured", "invalid_configuration", [], []],
    [{ EMAIL_URL: "ses://AKIASYNTHETIC:secret@us-east-1", ...sender }, "misconfigured", "invalid_configuration", [], []],
    [{ EMAIL_URL: "ses://us-east-1", ...relay, RESEND_API_KEY: "re_synthetic" }, "unknown", "not_checked", [], ["email_ses"]],
    [{ EMAIL_URL: " ", ...relay }, "unknown", "not_checked", [], ["email_smtp"]],
  ]
  for (const [settings, state, reason, missing, notes] of cases) {
    const result = emailReadiness(settings)
    assert.deepEqual([result.state, result.reason, result.missingSettings, result.notes], [state, reason, missing, notes], JSON.stringify(Object.keys(settings)))
    assert.equal(result.configured, state === "unknown", JSON.stringify(Object.keys(settings)))
  }
})
