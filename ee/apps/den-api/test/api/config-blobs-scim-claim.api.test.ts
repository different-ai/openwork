/**
 * An organization can import its people with Config first and connect SCIM
 * afterwards. The person the identity provider then creates takes over the
 * member their invitation left behind (with its creator-only skills) instead of
 * getting a second, empty member row, but only on the organization's verified
 * SSO domains.
 */
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { after, test } from "node:test"
import { AuthSessionTable } from "@openwork-ee/den-db/schema"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen, field, list, summary, text, type Call, type Session } from "./harness.js"

const den = await bootDen({ env: { DEN_DEPLOYMENT: "cloud", DEN_AUDIT_SELF_HOSTED_ENABLED: "true" } })
after(() => den.close())
const { client, db } = await import("../../src/db.js")
if (!("getConnection" in client)) throw new Error("An isolated MySQL test database is required")
const mysql = client
const { runConfigBlobWorkerOnce } = await import("../../src/config-blobs/worker.js")

const SCIM_USER_SCHEMA = "urn:ietf:params:scim:schemas:core:2.0:User"
const API_ORIGIN = "http://127.0.0.1:8790"

function expectStatus(call: Call, code: number) {
  assert.equal(call.status, code, summary(call))
  return call.body
}

async function settle(api: ReturnType<typeof den.as>, id: string) {
  for (let i = 0; i < 30; i++) {
    await runConfigBlobWorkerOnce()
    const body = expectStatus(await api("GET", `/v1/config-blobs/change-requests/${id}`), 200)
    const state = field(body, "changeRequest", "status")
    if (!["uploaded", "analyzing", "queued", "applying", "stale"].includes(String(state))) return body
  }
  throw new Error("Config request did not settle")
}

async function importConfig(api: ReturnType<typeof den.as>, blob: unknown) {
  const submitted = expectStatus(await api("POST", "/v1/config-blobs/change-requests", { blob, mode: "merge" }), 202)
  const id = text(field(submitted, "changeRequest", "id"), "request id")
  const analyzed = await settle(api, id)
  assert.equal(field(analyzed, "changeRequest", "status"), "needs_review", JSON.stringify(analyzed))
  const plan = expectStatus(await api("GET", `/v1/config-blobs/change-requests/${id}/plan`), 200)
  assert.equal(field(plan, "plan", "summary", "blocking"), 0, JSON.stringify(plan))
  expectStatus(await api("POST", `/v1/config-blobs/change-requests/${id}/apply`, { planHash: text(field(plan, "plan", "planHash"), "plan hash") }), 200)
  const applied = await settle(api, id)
  assert.equal(field(applied, "changeRequest", "status"), "applied", JSON.stringify(applied))
  return plan
}

async function enableScim(owner: Session, orgId: string, domain: string, label: string) {
  const saml = await den.as(owner, orgId)("POST", "/v1/sso/saml", {
    issuer: `http://127.0.0.1/entra/${label}-${den.stamp}`,
    domain,
    entryPoint: `https://login.example.test/${label}-${den.stamp}/saml2`,
    cert: "entra-test-signing-certificate",
    audience: API_ORIGIN,
  })
  assert.equal(saml.status, 201, summary(saml))
  await den.arrangeSsoConnectionEnabled(orgId)
  const issued = await den.as(owner, orgId)("POST", "/v1/scim/token")
  assert.equal(issued.status, 201, summary(issued))
  return text(field(issued.body, "scimToken"), "SCIM token")
}

async function scimCreate(bearer: string, email: string) {
  const created = await den.request(null, "POST", "/api/auth/scim/v2/Users", {
    headers: { authorization: `Bearer ${bearer}`, accept: "application/scim+json, application/json", "content-type": "application/scim+json" },
    rawBody: JSON.stringify({
      schemas: [SCIM_USER_SCHEMA], userName: email, name: { givenName: email.split("@")[0], familyName: "Directory" },
      emails: [{ primary: true, value: email, type: "work" }], externalId: `directory-${email}`, active: true,
    }),
  })
  assert.equal(created.status, 201, summary(created))
  return text(field(created.body, "id"), "SCIM user id")
}

/** A session for a person the identity provider created, who has no password. */
async function sessionFor(userId: string, email: string): Promise<Session> {
  const token = randomUUID().replaceAll("-", "")
  await db.insert(AuthSessionTable).values({
    id: createDenTypeId("session"), userId: normalizeDenTypeId("user", userId), token,
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
  })
  return { token, cookie: "", email, name: email, userId }
}

async function membersFor(orgId: string, email: string) {
  const [rows] = await mysql.execute(
    "SELECT m.id, m.user_id, m.invite_id, m.removed_at FROM member m LEFT JOIN invitation i ON i.id = m.invite_id LEFT JOIN user u ON u.id = m.user_id WHERE m.organization_id = ? AND (lower(i.email) = ? OR lower(u.email) = ?)",
    [orgId, email.toLowerCase(), email.toLowerCase()],
  )
  return list(rows)
}

test("SCIM connected after a Config import takes over the imported member and its private skill", async () => {
  const source = await den.createOrg(await den.signUp("Claim Source"), "Claim source")
  const target = await den.createOrg(await den.signUp("Claim Target"), "Claim target")
  const creator = await den.newMember(source.owner, source.orgId, "Claim Creator")
  const outsider = await den.newMember(source.owner, source.orgId, "Claim Outsider")
  const peer = await den.newMember(target.owner, target.orgId, "Claim Peer")
  const name = `claimed-skill-${den.stamp}`
  expectStatus(await den.as(creator, source.orgId)("POST", "/v1/plugins", { name, components: [{ type: "skill", input: {
    rawSourceText: `---\nname: ${name}\ndescription: Synthetic claim check.\n---\n\nRead the claimed witness.`,
  } }] }), 201)

  // The target is a separate deployment in real migrations: its people have no
  // account there yet. Give the exported people fresh addresses to match.
  const domain = `claim-${den.stamp}.test`
  const onDomain = `ada@${domain}`
  const offDomain = `grace+${den.stamp}@elsewhere.test`
  const exported = expectStatus(await den.as(source.owner, source.orgId)("GET", "/v1/config-blobs/export?areas=members.people,plugins.skills,plugins.plugins"), 200)
  const blob = JSON.parse(JSON.stringify(exported).replaceAll(creator.email, onDomain).replaceAll(outsider.email, offDomain))

  const admin = den.as(target.owner, target.orgId)
  await importConfig(admin, blob)
  const [placeholder] = await membersFor(target.orgId, onDomain)
  assert.ok(placeholder?.invite_id, "the import leaves an invited member holding the skill")
  assert.equal(placeholder.user_id, null)
  const [offPlaceholder] = await membersFor(target.orgId, offDomain)
  assert.ok(offPlaceholder?.invite_id)

  const bearer = await enableScim(target.owner, target.orgId, domain, "Claim")
  const userId = await scimCreate(bearer, onDomain)
  const members = await membersFor(target.orgId, onDomain)
  assert.deepEqual(members.map((row) => [row.id, row.user_id, row.removed_at]), [[placeholder.id, userId, null]], "exactly one member: the imported one")
  const [invitations] = await mysql.execute("SELECT status FROM invitation WHERE organization_id = ? AND lower(email) = ?", [target.orgId, onDomain])
  assert.deepEqual(list(invitations).map((row) => row.status), ["accepted"])
  const [audits] = await mysql.execute("SELECT action FROM audit_event WHERE org_id = ? AND action = 'organization.scim.member_claimed'", [normalizeDenTypeId("org", target.orgId)])
  assert.equal(list(audits).length, 1, "the handover is audited")

  const load = async (session: Session) => den.callMcpTool(await den.mintMcpToken(session, target.orgId), "get_skill", { name })
  const ownerRead = await load(await sessionFor(userId, onDomain))
  assert.match(ownerRead.text, /Read the claimed witness/, JSON.stringify(ownerRead))
  assert.equal((await load(peer)).isError, true)
  assert.equal((await load(target.owner)).isError, true, "the importing admin does not acquire the creator-only skill")

  const offUserId = await scimCreate(bearer, offDomain)
  const offMembers = await membersFor(target.orgId, offDomain)
  assert.equal(offMembers.length, 2, "an address outside the verified domains is not claimed")
  assert.ok(offMembers.some((row) => row.id === offPlaceholder.id && row.user_id === null))
  assert.ok(offMembers.some((row) => row.id !== offPlaceholder.id && row.user_id === offUserId))
})
