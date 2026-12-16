import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { after, test } from "node:test"
import { bootDen, field, list, text } from "./harness.js"

const email = "operator@example.test"
const code = randomUUID()
const den = await bootDen({ env: {
  DEN_DEPLOYMENT: "self_hosted", DEN_ORG_MODE: "single_org", DEN_SINGLE_ORG_ALLOW_PUBLIC_SIGNUP: "false",
  DEN_SINGLE_ORG_OWNER_EMAILS: email, DEN_BOOTSTRAP_ADMIN_EMAILS: email, DEN_INITIAL_ADMIN_BOOTSTRAP_CODE: code,
  DEN_FEATURE_MEMBER_PASSWORD_RECOVERY: "true", OPENWORK_DEV_MODE: "0", SMTP_HOST: "", EMAIL_URL: "",
} })
after(() => den.close())
const grant = await den.request(null, "POST", "/v1/auth/bootstrap/verify", { body: { email, code } })
const setup = await den.request(null, "POST", "/api/auth/sign-up/email", { body: {
  email, name: "Operator", password: den.password, bootstrapGrant: text(field(grant.body, "grant"), "setup grant"),
} })
assert.equal(setup.status, 200)
const operator = { token: text(field(setup.body, "token"), "operator session"), userId: text(field(setup.body, "user", "id"), "owner") }

async function join(name: string, role: string) {
  const email = `${name}@example.test`
  const invite = await den.request(operator.token, "POST", "/v1/invitations", { body: { email, role } })
  assert.equal(field(invite.body, "reason"), "email_not_configured")
  const id = text(field(invite.body, "invitationId"), "saved invite")
  const link = await den.request(operator.token, "GET", `/v1/invitations/${id}/link`)
  const search = new URL(text(field(link.body, "inviteLink"), "join link")).search
  const joined = await den.request(null, "POST", `/api/auth/sign-up/email${search}`, { body: { name, email, password: den.password } })
  assert.equal(joined.status, 200)
  return { email, token: text(field(joined.body, "token"), "member session"), userId: text(field(joined.body, "user", "id"), "member") }
}
const member = await join("member", "member")
const admin = await join("admin", "admin")
const roster = await den.request(operator.token, "GET", "/v1/org")
function resetPath(userId: string) {
  const entry = list(field(roster.body, "members")).find((row) => field(row, "user", "id") === userId)
  return `/v1/members/${text(entry?.id, "member")}/password-reset`
}

test("without mail, forgot password directs everyone to an administrator", async () => {
  const signIn = await den.request(null, "GET", "/v1/orgs/sso/singleton")
  assert.equal(field(signIn.body, "contactAdminForPasswordReset"), true)
  for (const address of [member.email, "unknown@example.test"]) {
    const result = await den.request(null, "POST", "/api/auth/request-password-reset", { body: { email: address } })
    assert.equal(result.status, 409)
    assert.equal(field(result.body, "code"), "PASSWORD_RESET_EMAIL_UNAVAILABLE")
  }
})

test("recovery is not available to members or for the owner", async () => {
  assert.equal((await den.request(member.token, "POST", resetPath(operator.userId))).status, 403)
  assert.equal((await den.request(admin.token, "POST", resetPath(member.userId))).status, 403)
  assert.equal((await den.request(operator.token, "POST", resetPath(operator.userId))).status, 404)
})

test("the member chooses a password once through the regular reset flow", async () => {
  const result = await den.request(operator.token, "POST", resetPath(member.userId))
  assert.equal(result.status, 200)
  assert.match(result.headers.get("cache-control") ?? "", /no-store/)
  const remaining = Date.parse(text(field(result.body, "expiresAt"), "expiry")) - Date.now()
  assert.ok(remaining > 0 && remaining <= 900_000)
  const token = text(field(result.body, "token"), "recovery")
  const newPassword = `Fixture!9-${randomUUID().slice(0, 14)}`
  const reset = () => den.request(null, "POST", "/api/auth/reset-password", { body: { token, newPassword } })
  const completed = await reset()
  assert.equal(completed.status, 200, String(field(completed.body, "code") ?? field(completed.body, "error")))
  assert.equal((await reset()).status, 400)
  assert.equal((await den.signIn(member.email, newPassword)).status, 200)
  assert.equal((await den.request(member.token, "GET", "/v1/me")).status, 401)
  assert.equal((await den.auditStorageText()).includes(token), false)
})

test("a deployment operator can help another workspace admin, with limited requests", async () => {
  const issue = () => den.request(operator.token, "POST", resetPath(admin.userId))
  for (let i = 0; i < 3; i++) assert.equal((await issue()).status, 200)
  const limited = await issue()
  assert.equal(limited.status, 429)
  assert.ok(limited.headers.has("retry-after"))
})
