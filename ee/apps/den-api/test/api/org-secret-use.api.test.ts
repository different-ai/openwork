import assert from "node:assert/strict"
import { after, test } from "node:test"
import { bootDen, field, summary } from "./harness.js"

const den = await bootDen({
  env: {
    DEN_DEPLOYMENT: "cloud",
    DEN_AUDIT_CAPTURE_ENABLED: "true",
    DEN_AUDIT_SELF_HOSTED_ENABLED: "true",
  },
})
after(() => den.close())

const { orgId, owner: dana } = await den.createOrg(
  await den.signUp("Dana Reyes", "dana-secret-use@acme.test"),
  "Acme Secret Use Fixture",
)
const sam = await den.newMember(dana, orgId, "Sam Okafor")
const priya = await den.newMember(dana, orgId, "Priya Nair")
const kim = await den.newMember(dana, orgId, "Kim Park")

const asDana = den.as(dana, orgId)
const asSam = den.as(sam, orgId)
const asPriya = den.as(priya, orgId)
const asKim = den.as(kim, orgId)

const northstar = await den.createOrg(
  await den.signUp("Noor Haddad", "noor-secret-use@northstar.test"),
  "Northstar Secret Use Fixture",
)
const asNoor = den.as(northstar.owner, northstar.orgId)

const marketing = await den.createTeam(dana, orgId, "Marketing", [priya.memberId])

const admin = "/v1/org/secrets"
const mine = "/v1/org/my-secrets"
const activity = "/v1/org/secret-activity"

const DB_PASSWORD = "pg_prod_password_do_not_leak_7741"
const SITE_PASSWORD = "crm-site-password-do-not-leak-3391"
const SITE_USERNAME = "marketing@acme.test"

function listed(body: unknown, key: string): unknown[] {
  const value = field(body, key)
  return Array.isArray(value) ? value : []
}

function names(body: unknown): string[] {
  return listed(body, "secrets").map((entry) => String(field(entry, "secret", "name")))
}

function outcomes(body: unknown): string[] {
  return listed(body, "activity").map((entry) => `${String(field(entry, "secretName"))}:${String(field(entry, "outcome"))}`)
}

test("while orgSecrets is off, the member routes answer 404 feature_disabled", async () => {
  for (const call of [
    await asSam("GET", mine),
    await asSam("GET", `${mine}/activity`),
    await asSam("POST", `${mine}/prod-db/use`, { use: { kind: "cli_env", command: "psql" } }),
    await asSam("PUT", `${mine}/prod-db/rule`, { rule: "ask" }),
    await asDana("GET", activity),
  ]) {
    assert.equal(call.status, 404, summary(call))
    assert.equal(field(call.body, "error"), "feature_disabled")
  }
  assert.equal((await den.setFeature(orgId, "orgSecrets", true)).status, 200)
  assert.equal((await den.setFeature(northstar.orgId, "orgSecrets", true)).status, 200)
})

test("an admin stores a command-line secret for one person and a website login for a team", async () => {
  const db = await asDana("POST", admin, {
    name: "prod-db",
    secretType: "cli_env",
    executionBoundary: "desktop_allowed",
    targetCommand: "psql",
    envName: "PGPASSWORD",
    secretValue: DB_PASSWORD,
    allowBlindUse: { memberIds: [sam.memberId] },
  })
  assert.equal(db.status, 201, summary(db))
  assert.equal(field(db.body, "secret", "lastUsedAt"), null)
  const [grantedPerson] = listed(field(db.body, "blindUse"), "principals")
  assert.equal(field(grantedPerson, "memberId"), sam.memberId)
  assert.equal(field(grantedPerson, "kind"), "member")

  const login = await asDana("POST", admin, {
    name: "crm-login",
    secretType: "web_login",
    executionBoundary: "desktop_allowed",
    targetHost: "crm.acme.test",
    loginUsername: SITE_USERNAME,
    secretValue: SITE_PASSWORD,
    allowBlindUse: { teamIds: [marketing] },
  })
  assert.equal(login.status, 201, summary(login))
  assert.equal(field(login.body, "secret", "secretType"), "web_login")
  assert.equal(field(login.body, "secret", "targetHost"), "crm.acme.test")
  assert.equal(field(login.body, "secret", "loginUsername"), SITE_USERNAME)

  const cloudOnly = await asDana("POST", admin, {
    name: "cloud-db",
    secretType: "cli_env",
    targetCommand: "psql",
    envName: "PGPASSWORD",
    secretValue: DB_PASSWORD,
    allowBlindUse: { memberIds: [sam.memberId] },
  })
  assert.equal(cloudOnly.status, 201, summary(cloudOnly))
  assert.equal(field(cloudOnly.body, "secret", "executionBoundary"), "cloud_only")

  for (const bad of [
    { name: "no-user", secretType: "web_login", targetHost: "crm.acme.test", secretValue: SITE_PASSWORD },
    { name: "wild-site", secretType: "web_login", targetHost: "*.acme.test", loginUsername: SITE_USERNAME, secretValue: SITE_PASSWORD },
    { name: "two-lines", secretType: "web_login", targetHost: "crm.acme.test", loginUsername: SITE_USERNAME, secretValue: "line-one\nline-two" },
  ]) {
    const refused = await asDana("POST", admin, bad)
    assert.equal(refused.status, 400, summary(refused))
  }

  const text = JSON.stringify([db.body, login.body, cloudOnly.body])
  assert.equal(text.includes(DB_PASSWORD), false)
  assert.equal(text.includes(SITE_PASSWORD), false)
})

test("each person sees only the secrets they may use, without values or who else has access", async () => {
  const samMine = await asSam("GET", mine)
  assert.equal(samMine.status, 200, summary(samMine))
  assert.deepEqual(names(samMine.body), ["cloud-db", "prod-db"])
  const prodDb = listed(samMine.body, "secrets").find((entry) => field(entry, "secret", "name") === "prod-db")
  assert.deepEqual(field(prodDb, "access"), { effectiveRule: "ask", myRule: null, organizationRule: null, canChooseAlways: true })
  assert.equal(field(prodDb, "secret", "envName"), "PGPASSWORD")
  assert.equal(field(prodDb, "secret", "targetCommand"), "psql")
  assert.equal(field(prodDb, "lastUsedAt"), null)

  const priyaMine = await asPriya("GET", mine)
  assert.deepEqual(names(priyaMine.body), ["crm-login"])
  assert.equal(field(listed(priyaMine.body, "secrets")[0], "secret", "loginUsername"), SITE_USERNAME)

  const kimMine = await asKim("GET", mine)
  assert.deepEqual(names(kimMine.body), [])

  const text = JSON.stringify([samMine.body, priyaMine.body])
  assert.equal(text.includes(DB_PASSWORD), false)
  assert.equal(text.includes(SITE_PASSWORD), false)
  assert.equal(text.includes("blindUse"), false)
  assert.equal(text.includes(sam.memberId), false)
})

test("a preflight answers the decision without releasing anything, and a refused one is recorded", async () => {
  const preflight = await asSam("POST", `${mine}/prod-db/use`, { use: { kind: "cli_env", command: "psql" }, preflight: true })
  assert.equal(preflight.status, 200, summary(preflight))
  assert.equal(field(preflight.body, "decision"), "ask")
  assert.equal(field(preflight.body, "canChooseAlways"), true)
  assert.equal(field(preflight.body, "release"), null)
  assert.equal(preflight.text.includes(DB_PASSWORD), false)
  assert.equal(preflight.headers.get("cache-control"), "no-store")

  const log = await asDana("GET", activity)
  assert.equal(log.status, 200, summary(log))
  assert.deepEqual(outcomes(log.body), [])

  const refused = await asKim("POST", `${mine}/prod-db/use`, { use: { kind: "cli_env", command: "psql" }, preflight: true })
  assert.equal(refused.status, 403, summary(refused))
  assert.equal(field(refused.body, "message"), "This secret is not shared with you.")
  assert.deepEqual(outcomes((await asDana("GET", activity)).body), ["prod-db:not_allowed"])
})

test("a command-line secret is released only to an allowed person, for its locked command, after approval", async () => {
  const noApproval = await asSam("POST", `${mine}/prod-db/use`, { use: { kind: "cli_env", command: "psql" } })
  assert.equal(noApproval.status, 403, summary(noApproval))
  assert.equal(field(noApproval.body, "error"), "approval_required")

  const otherCommand = await asSam("POST", `${mine}/prod-db/use`, { use: { kind: "cli_env", command: "pg_dump" }, approval: "once" })
  assert.equal(otherCommand.status, 403, summary(otherCommand))
  assert.equal(field(otherCommand.body, "error"), "wrong_target")

  const asLogin = await asSam("POST", `${mine}/prod-db/use`, { use: { kind: "web_login", origin: "https://crm.acme.test" }, approval: "once" })
  assert.equal(asLogin.status, 409, summary(asLogin))
  assert.equal(field(asLogin.body, "error"), "wrong_secret_type")

  const stranger = await asKim("POST", `${mine}/prod-db/use`, { use: { kind: "cli_env", command: "psql" }, approval: "once" })
  assert.equal(stranger.status, 403, summary(stranger))
  assert.equal(field(stranger.body, "error"), "forbidden")

  const cloudOnly = await asSam("POST", `${mine}/cloud-db/use`, { use: { kind: "cli_env", command: "psql" }, approval: "once" })
  assert.equal(cloudOnly.status, 403, summary(cloudOnly))
  assert.equal(field(cloudOnly.body, "error"), "cloud_only_boundary")

  const released = await asSam("POST", `${mine}/prod-db/use`, { use: { kind: "cli_env", command: "psql" }, approval: "once" })
  assert.equal(released.status, 200, summary(released))
  assert.deepEqual(field(released.body, "release"), { kind: "cli_env", envName: "PGPASSWORD", value: DB_PASSWORD })
  assert.equal(released.headers.get("cache-control"), "no-store")

  const again = await asSam("POST", `${mine}/prod-db/use`, { use: { kind: "cli_env", command: "psql" } })
  assert.equal(again.status, 403, summary(again))
  assert.equal(field(again.body, "error"), "approval_required")

  for (const text of [noApproval.text, otherCommand.text, asLogin.text, stranger.text, cloudOnly.text, again.text]) {
    assert.equal(text.includes(DB_PASSWORD), false)
  }
})

test("agents and API keys are never given a secret", async () => {
  const keyCreated = await asDana("POST", "/v1/api-keys", { name: "CI Script Key" })
  assert.equal(keyCreated.status, 201, summary(keyCreated))
  const rawApiKey = String(field(keyCreated.body, "key"))
  await asDana("POST", `${admin}/prod-db/blind-use`, { memberIds: [dana.memberId] })

  const machine = await den.request(null, "POST", `${mine}/prod-db/use`, {
    orgId,
    headers: { "x-api-key": rawApiKey },
    body: { use: { kind: "cli_env", command: "psql" }, approval: "once" },
  })
  assert.equal(machine.status, 403, summary(machine))
  assert.equal(field(machine.body, "error"), "person_session_required")
  assert.equal(machine.text.includes(DB_PASSWORD), false)

  const machineRule = await den.request(null, "PUT", `${mine}/prod-db/rule`, {
    orgId,
    headers: { "x-api-key": rawApiKey },
    body: { rule: "allow" },
  })
  assert.equal(machineRule.status, 403, summary(machineRule))
  assert.equal(field(machineRule.body, "error"), "person_session_required")

  const revoked = await asDana("POST", `${admin}/prod-db/blind-use/revoke`, { memberIds: [dana.memberId] })
  assert.equal(revoked.status, 200, summary(revoked))
})

test("a person chooses Always, Ask or Never for themselves, unless the organization asks every time", async () => {
  const always = await asSam("PUT", `${mine}/prod-db/rule`, { rule: "allow" })
  assert.equal(always.status, 200, summary(always))
  assert.deepEqual(field(always.body, "access"), { effectiveRule: "allow", myRule: "allow", organizationRule: null, canChooseAlways: true })

  const noCard = await asSam("POST", `${mine}/prod-db/use`, { use: { kind: "cli_env", command: "psql" } })
  assert.equal(noCard.status, 200, summary(noCard))
  assert.equal(field(noCard.body, "decision"), "allow")
  assert.equal(field(noCard.body, "release", "value"), DB_PASSWORD)

  const never = await asSam("PUT", `${mine}/prod-db/rule`, { rule: "block" })
  assert.equal(never.status, 200, summary(never))
  assert.equal(field(never.body, "access", "effectiveRule"), "block")
  const blocked = await asSam("POST", `${mine}/prod-db/use`, { use: { kind: "cli_env", command: "psql" }, approval: "once" })
  assert.equal(blocked.status, 403, summary(blocked))
  assert.equal(field(blocked.body, "error"), "forbidden")

  const cleared = await asSam("PUT", `${mine}/prod-db/rule`, { rule: "default" })
  assert.equal(cleared.status, 200, summary(cleared))
  assert.deepEqual(field(cleared.body, "access"), { effectiveRule: "ask", myRule: null, organizationRule: null, canChooseAlways: true })

  const viaCard = await asSam("POST", `${mine}/prod-db/use`, { use: { kind: "cli_env", command: "psql" }, approval: "always" })
  assert.equal(viaCard.status, 200, summary(viaCard))
  const afterCard = await asSam("GET", mine)
  const prodDb = listed(afterCard.body, "secrets").find((entry) => field(entry, "secret", "name") === "prod-db")
  assert.equal(field(prodDb, "access", "myRule"), "allow")
  assert.equal(typeof field(prodDb, "lastUsedAt"), "string")

  const orgAsks = await asDana("PUT", `${admin}/prod-db/rules`, { subjectKind: "organization", subjectId: "everyone", rule: "ask" })
  assert.equal(orgAsks.status, 200, summary(orgAsks))
  const asksAgain = await asSam("POST", `${mine}/prod-db/use`, { use: { kind: "cli_env", command: "psql" } })
  assert.equal(asksAgain.status, 403, summary(asksAgain))
  assert.equal(field(asksAgain.body, "error"), "approval_required")
  const preflight = await asSam("POST", `${mine}/prod-db/use`, { use: { kind: "cli_env", command: "psql" }, preflight: true })
  assert.equal(field(preflight.body, "canChooseAlways"), false)
  const refused = await asSam("PUT", `${mine}/prod-db/rule`, { rule: "allow" })
  assert.equal(refused.status, 409, summary(refused))
  assert.equal(field(refused.body, "error"), "rule_set_by_organization")

  const stranger = await asKim("PUT", `${mine}/prod-db/rule`, { rule: "ask" })
  assert.equal(stranger.status, 404, summary(stranger))
  const otherOrg = await asNoor("PUT", `${mine}/prod-db/rule`, { rule: "ask" })
  assert.equal(otherOrg.status, 404, summary(otherOrg))
})

test("a website login is released only for a page on its locked https site", async () => {
  for (const origin of ["https://evil.acme.test", "http://crm.acme.test", "https://crm.acme.test:8443", "https://crm.acme.test.evil.test", "not a url"]) {
    const refused = await asPriya("POST", `${mine}/crm-login/use`, { use: { kind: "web_login", origin }, approval: "once", client: "desktop" })
    assert.equal(refused.status, 403, `${origin}: ${summary(refused)}`)
    assert.equal(field(refused.body, "error"), "wrong_target")
    assert.equal(refused.text.includes(SITE_PASSWORD), false)
  }

  const outsider = await asSam("POST", `${mine}/crm-login/use`, { use: { kind: "web_login", origin: "https://crm.acme.test" }, approval: "once" })
  assert.equal(outsider.status, 403, summary(outsider))
  assert.equal(field(outsider.body, "error"), "forbidden")

  const released = await asPriya("POST", `${mine}/crm-login/use`, {
    use: { kind: "web_login", origin: "https://crm.acme.test/sign-in?next=%2Fhome" },
    approval: "once",
    client: "desktop",
  })
  assert.equal(released.status, 200, summary(released))
  assert.deepEqual(field(released.body, "release"), { kind: "web_login", username: SITE_USERNAME, password: SITE_PASSWORD })

  const rotated = await asDana("PUT", `${admin}/crm-login/value`, { secretValue: `${SITE_PASSWORD}-v2` })
  assert.equal(rotated.status, 200, summary(rotated))
  const afterRotate = await asPriya("POST", `${mine}/crm-login/use`, { use: { kind: "web_login", origin: "https://crm.acme.test" }, approval: "once" })
  assert.equal(field(afterRotate.body, "release", "password"), `${SITE_PASSWORD}-v2`)
})

test("admins see who used which secret and how it ended; people see only their own uses", async () => {
  const all = await asDana("GET", activity)
  assert.equal(all.status, 200, summary(all))
  const seen = outcomes(all.body)
  for (const expected of [
    "prod-db:approval_required",
    "prod-db:wrong_target",
    "prod-db:not_allowed",
    "prod-db:blocked",
    "prod-db:released",
    "cloud-db:wrong_boundary",
    "crm-login:wrong_target",
    "crm-login:not_allowed",
    "crm-login:released",
  ]) {
    assert.ok(seen.includes(expected), `missing ${expected} in ${seen.join(", ")}`)
  }
  const firstRelease = listed(all.body, "activity").find((entry) => field(entry, "secretName") === "crm-login" && field(entry, "outcome") === "released")
  assert.equal(field(firstRelease, "member", "id"), priya.memberId)
  assert.equal(field(firstRelease, "surface"), "cli")
  assert.equal(field(firstRelease, "target"), "https://crm.acme.test")
  assert.equal(field(firstRelease, "approval"), "once")
  assert.equal(all.text.includes(DB_PASSWORD), false)
  assert.equal(all.text.includes(SITE_PASSWORD), false)

  const oneSecret = await asDana("GET", `${activity}?secret=crm-login&limit=2`)
  assert.equal(oneSecret.status, 200, summary(oneSecret))
  assert.equal(listed(oneSecret.body, "activity").length, 2)
  assert.ok(outcomes(oneSecret.body).every((entry) => entry.startsWith("crm-login:")))

  const onePerson = await asDana("GET", `${activity}?memberId=${kim.memberId}`)
  assert.deepEqual(outcomes(onePerson.body), ["prod-db:not_allowed", "prod-db:not_allowed"])

  const denied = await asSam("GET", activity)
  assert.equal(denied.status, 403, summary(denied))

  const samOwn = await asSam("GET", `${mine}/activity`)
  assert.equal(samOwn.status, 200, summary(samOwn))
  assert.ok(listed(samOwn.body, "activity").length > 0)
  assert.ok(listed(samOwn.body, "activity").every((entry) => field(entry, "member", "id") === sam.memberId))

  const otherOrg = await asNoor("GET", activity)
  assert.deepEqual(outcomes(otherOrg.body), [])

  const list = await asDana("GET", admin)
  const prodDb = listed(list.body, "secrets").find((entry) => field(entry, "name") === "prod-db")
  assert.equal(typeof field(prodDb, "lastUsedAt"), "string")
})
