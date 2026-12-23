import assert from "node:assert/strict"
import { after, test } from "node:test"
import { eq } from "@openwork-ee/den-db/drizzle"
import { OAuthAccessTokenTable as access, OAuthConsentTable as consent, OAuthRefreshTokenTable as refresh } from "@openwork-ee/den-db/schema"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen, field, list, text } from "./harness.js"
import { startPersonalAgent } from "./personal-agent.js"
import { oauthFixture } from "./sign-in-revocation-helpers.js"

const other = await startPersonalAgent()
const agent = await startPersonalAgent()
const den = await bootDen({ env: { DEN_POPPY_CLIENT_IDS: agent.clientId, DEN_AUDIT_SELF_HOSTED_ENABLED: "true" } })
after(async () => { await den.close(); agent.close(); other.close() })
const oauth = await oauthFixture(den)
const { db } = await import("../../src/db.js")
const path = "/v1/me/connected-apps"

test("listing and disconnect require a user session", async () => {
  assert.equal((await den.request(null, "GET", path)).status, 401)
  assert.equal((await den.request(null, "DELETE", `${path}/${createDenTypeId("oauthConsent")}`)).status, 401)
})

async function pagedConsents(memberName: string, timestamps: number[]) {
  const member = await den.signUp(memberName)
  const userId = normalizeDenTypeId("user", member.userId)
  const rows = timestamps.map((time, index) => ({
    id: createDenTypeId("oauthConsent"), userId, clientId: `https://app-${index}.example/client.json`, createdAt: new Date(time), scopes: "[]",
  }))
  await db.insert(consent).values(rows)
  async function page(limit: number, cursor?: string) {
    const query = new URLSearchParams({ limit: String(limit) })
    if (cursor) query.set("cursor", cursor)
    const call = await den.request(member.token, "GET", `${path}?${query}`)
    assert.equal(call.status, 200)
    return { ids: list(field(call.body, "items")).map(item => item.id), nextCursor: field(call.body, "nextCursor") }
  }
  return { member, rows, page }
}

test("pages of one break a connected-at tie by ascending consent ID and end with a null cursor", async () => {
  const now = Date.now()
  const { rows, page } = await pagedConsents("Paging Order Member", [now, now])
  const [firstId, secondId] = rows.map(row => row.id).sort()
  const first = await page(1)
  assert.deepEqual(first.ids, [firstId])
  assert.deepEqual(await page(1, text(first.nextCursor, "next page")), { ids: [secondId], nextCursor: null })
})

test("disconnecting the last item on a page neither skips nor repeats the remaining apps", async () => {
  const now = Date.now()
  const { member, rows: [oldest, newest, middle], page } = await pagedConsents("Paging Disconnect Member", [now - 2000, now, now - 1000])
  assert.ok(oldest && newest && middle)
  const first = await page(1)
  assert.deepEqual(first.ids, [newest.id])
  assert.equal((await den.request(member.token, "DELETE", `${path}/${newest.id}`)).status, 204)
  const second = await page(1, text(first.nextCursor, "page two"))
  assert.deepEqual(second.ids, [middle.id])
  assert.deepEqual(await page(1, text(second.nextCursor, "page three")), { ids: [oldest.id], nextCursor: null })
})

test("invalid cursors and out-of-range or fractional limits use the standard invalid request response", async () => {
  const member = await den.signUp("Query Member")
  const wrongId = Buffer.from(JSON.stringify({ at: Date.now(), id: "wrong-kind-of-id" })).toString("base64url")
  for (const query of ["cursor=bad!", `cursor=${wrongId}`, "limit=0", "limit=101", "limit=1.5"]) {
    const invalid = await den.request(member.token, "GET", `${path}?${query}`)
    assert.equal(invalid.status, 400)
    assert.equal(field(invalid.body, "error"), "invalid_request")
    assert.equal(typeof field(invalid.body, "message"), "string")
    assert.ok(list(field(invalid.body, "details")).length)
  }
})

test("disconnect never acknowledges success in a rotation gap and retires the replacement on retry", async () => {
  const person = await den.signUp("Rotating Member")
  const { orgId } = await den.createOrg(person, "Rotation Workspace")
  const userId = normalizeDenTypeId("user", person.userId)
  const clientId = "https://rotation.example/client.json"
  const consentId = createDenTypeId("oauthConsent")
  await db.insert(consent).values({ id: consentId, userId, clientId, referenceId: orgId, scopes: "[]" })
  const row = { userId, clientId, referenceId: orgId, authorizationCodeId: "example-code-id", scopes: "[]", expiresAt: new Date(Date.now() + 60_000) }
  await db.insert(refresh).values({ ...row, id: createDenTypeId("oauthRefreshToken"), token: "old", revoked: new Date(), rotatedAt: new Date() })
  const pending = await den.request(person.token, "DELETE", `${path}/${consentId}`)
  assert.equal(pending.status, 503)
  assert.equal(pending.headers.get("retry-after"), "1")
  await db.insert(refresh).values({ ...row, id: createDenTypeId("oauthRefreshToken"), token: "replacement" })
  assert.equal((await den.request(person.token, "DELETE", `${path}/${consentId}`)).status, 204)
  assert.equal((await db.select({ id: refresh.id }).from(refresh).where(eq(refresh.userId, userId))).length, 0)
})

test("disconnect removes just the caller's app grant in the selected organization", async () => {
  const member = await den.signUp("Example Member")
  const peer = await den.signUp("Other Member")
  const one = await den.createOrg(member, "First Workspace")
  const two = await den.createOrg(member, "Second Workspace")
  const third = await den.createOrg(peer, "Peer Workspace")
  await oauth.active(peer, third.orgId)
  const peerGrant = await oauth.issue(agent, peer)
  await oauth.active(member, two.orgId)
  const otherOrgGrant = await oauth.issue(agent, member)
  await oauth.active(member, one.orgId)
  const otherClientGrant = await oauth.issue(other, member)
  const removed = await oauth.issue(agent, member)
  const alsoRemoved = await oauth.issue(agent, member)
  const userId = normalizeDenTypeId("user", member.userId)
  const hidden = ["openwork-desktop", "openwork-headless-run", "openwork-workbot"].map(clientId => ({
    id: createDenTypeId("oauthConsent"), userId, clientId, referenceId: one.orgId, scopes: "[]",
  }))
  await db.insert(consent).values(hidden)
  const rows = await den.request(member.token, "GET", path)
  assert.equal(rows.status, 200)
  const items = list(field(rows.body, "items"))
  assert.equal(items.length, 3)
  const match = items.find(item => item.clientId === agent.clientId && item.organizationId === one.orgId)
  assert.ok(match)
  assert.deepEqual(Object.keys(match).sort(), ["id", "clientId", "name", "organizationId", "organizationName", "scopes", "connectedAt"].sort())
  assert.equal(match.name, "Example Agent")
  assert.equal(match.organizationName, "First Workspace")
  assert.deepEqual(match.scopes, ["mcp:read", "offline_access"])
  assert.equal(new Date(String(match.connectedAt)).toISOString(), match.connectedAt)
  const target = `${path}/${text(match.id, "consent ID")}`
  assert.equal((await den.request(peer.token, "DELETE", target)).status, 404)
  assert.equal((await den.request(member.token, "DELETE", `${path}/${hidden[0]!.id}`)).status, 404)
  assert.equal((await oauth.probe(removed.access)).status, 200)
  const stored = [one, two].map(({ orgId }) => ({ id: createDenTypeId("oauthAccessToken"), clientId: agent.clientId, userId, referenceId: orgId, token: "unusable-test-digest", scopes: "[]", expiresAt: new Date(Date.now() + 30_000) }))
  await db.insert(access).values(stored)
  assert.equal((await den.request(member.token, "DELETE", target)).status, 204)
  assert.equal((await den.request(member.token, "DELETE", target)).status, 404)
  assert.equal((await db.select({ id: access.id }).from(access).where(eq(access.id, stored[0]!.id))).length, 0)
  assert.equal((await db.select({ id: access.id }).from(access).where(eq(access.id, stored[1]!.id))).length, 1)
  for (const credential of [removed, alsoRemoved]) {
    const refused = await oauth.refresh(agent, credential.refresh)
    assert.equal(refused.status, 400)
    assert.equal(field(refused.body, "error"), "invalid_grant")
    const invalid = await oauth.probe(credential.access)
    assert.equal(invalid.status, 401)
    assert.equal(field(invalid.body, "error"), "mcp_grant_revoked")
  }
  for (const [client, credential] of [[agent, otherOrgGrant], [agent, peerGrant], [other, otherClientGrant]] as const) {
    assert.equal((await oauth.probe(credential.access)).status, 200)
    assert.equal((await oauth.refresh(client, credential.refresh)).status, 200)
  }
  assert.equal(list(field((await den.request(member.token, "GET", path)).body, "items")).length, 2)
  assert.ok((await den.auditStorageText()).includes("oauth_consent.disconnected"))
})
