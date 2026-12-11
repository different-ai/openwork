import assert from "node:assert/strict"
import { after, test } from "node:test"
import { bootDen, field, list, summary, text } from "./harness.js"

const STOCK_MANAGED_AWS_MAIL_SETTINGS = { OPENWORK_DEV_MODE: "0", SMTP_PORT: "587", SMTP_SECURE: "false", SMTP_HOST: "", SMTP_USER: "", SMTP_PASS: "", EMAIL_FROM: "", RESEND_API_KEY: "" }

const den = await bootDen({ env: STOCK_MANAGED_AWS_MAIL_SETTINGS })
const { client } = await import("../../src/db.js")
if (!("getConnection" in client)) throw new Error("Invitation fixtures require the disposable MySQL harness")
const { emailReadiness } = await import("../../src/service-readiness.js")
after(() => den.close())

const org = await den.createOrg(await den.signUp("Mailless Owner"), "Mailless workspace")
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
