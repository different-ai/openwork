import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { after, before, test } from "node:test"
import { eq } from "@openwork-ee/den-db/drizzle"
import { OAuthRefreshTokenTable as refresh } from "@openwork-ee/den-db/schema"
import { decodeJwt } from "jose"
import Redis from "ioredis"
import { bootDen, field, type Session } from "./harness.js"
import { startPersonalAgent } from "./personal-agent.js"
import { oauthFixture } from "./sign-in-revocation-helpers.js"

const other = await startPersonalAgent()
const agent = await startPersonalAgent()
const repeatClient = await startPersonalAgent()
const cachedClient = await startPersonalAgent()
const den = await bootDen({ env: { DEN_POPPY_CLIENT_IDS: [agent, repeatClient, cachedClient].map(a => a.clientId).join(",") } })
after(async () => { await den.close(); cachedClient.close(); repeatClient.close(); agent.close(); other.close() })
const oauth = await oauthFixture(den)
const { db } = await import("../../src/db.js")
const { DEN_MCP_SIGN_IN_ID_CLAIM: lineage, DEN_MCP_GRANT_ID_CLAIM: grant } = await import("../../src/auth.js")
let person: Session
before(async () => {
  person = await den.signUp("Example Member")
  await oauth.active(person, (await den.createOrg(person, "Example Workspace")).orgId)
})

test("rotation preserves sign-in identity; a new sign-in shares consent but survives revocation of its predecessor", async () => {
  const first = await oauth.issue(agent, person)
  const stored = createHash("sha256").update(first.code).digest("base64url")
  const expected = createHash("sha256").update("den:mcp:sign-in:v1:" + stored).digest("hex")
  const rotated = oauth.tokens(await oauth.refresh(agent, first.refresh))
  const rows = await db.select({ code: refresh.authorizationCodeId }).from(refresh).where(eq(refresh.authorizationCodeId, stored))
  assert.equal(rows.length, 2)
  assert.ok(rows.every(row => row.code === stored))
  assert.equal(decodeJwt(first.access)[lineage], expected)
  assert.equal(decodeJwt(rotated.access)[lineage], expected)
  const second = await oauth.issue(agent, person)
  assert.notEqual(decodeJwt(second.access)[lineage], expected)
  assert.ok(decodeJwt(first.access)[grant])
  assert.equal(decodeJwt(second.access)[grant], decodeJwt(first.access)[grant])
  assert.equal((await oauth.probe(first.access)).status, 200)
  assert.equal((await oauth.revoke(agent, rotated.refresh)).status, 200)
  for (const token of [first.access, rotated.access]) {
    const denied = await oauth.probe(token)
    assert.equal(denied.status, 401)
    assert.equal(field(denied.body, "error"), "mcp_sign_in_revoked")
    assert.match(denied.headers.get("www-authenticate") ?? "", /invalid_token/)
  }
  assert.equal((await oauth.probe(second.access)).status, 200)
  assert.equal((await oauth.refresh(agent, second.refresh)).status, 200)
  const refused = await oauth.refresh(agent, rotated.refresh)
  assert.equal(refused.status, 400)
  assert.equal(field(refused.body, "error"), "invalid_grant")
})

test("foreign client cannot revoke an active refresh token; non-admitted tokens have no sign-in claim", async () => {
  const foreign = await oauth.issue(other, person)
  assert.equal(Object.hasOwn(decodeJwt(foreign.access), lineage), false)
  const owned = await oauth.issue(agent, person)
  assert.equal((await oauth.revoke(repeatClient, owned.refresh)).status, 200)
  assert.equal((await oauth.probe(owned.access)).status, 200)
  assert.equal((await oauth.refresh(agent, owned.refresh)).status, 200)
})

test("a rotated row is live before its replacement exists; check failure is retryable", async () => {
  const issued = await oauth.issue(agent, person)
  const code = createHash("sha256").update(issued.code).digest("base64url")
  const now = new Date()
  await db.update(refresh).set({ revoked: now, rotatedAt: now }).where(eq(refresh.authorizationCodeId, code))
  assert.equal((await oauth.probe(issued.access)).status, 200)
  const { setMcpSignInLivenessDependenciesForTest } = await import("../../src/mcp/sign-in-liveness.js")
  const restore = setMcpSignInLivenessDependenciesForTest({ select: async () => { throw Error("unavailable") } })
  try {
    const unavailable = await oauth.probe(issued.access)
    assert.equal(unavailable.status, 503)
    assert.equal(field(unavailable.body, "error"), "mcp_sign_in_check_unavailable")
    assert.equal(unavailable.headers.get("retry-after"), "10")
  } finally { restore() }
})

test("unknown and repeated revocation: provider wire response and family scope", async () => {
  const agent = repeatClient
  const member = await den.signUp("Separate Member")
  await oauth.active(member, (await den.createOrg(member, "Separate Workspace")).orgId)
  const first = await oauth.issue(agent, member)
  const second = await oauth.issue(agent, member)
  const unknown = await oauth.revoke(agent, "ow_mcp_rt_unknown")
  assert.equal(unknown.status, 400)
  assert.equal(field(unknown.body, "error"), "invalid_request")
  assert.equal((await oauth.revoke(agent, first.refresh)).status, 200)
  const repeated = await oauth.revoke(agent, first.refresh)
  assert.equal(repeated.status, 400)
  assert.equal(field(repeated.body, "error"), "invalid_request")
  assert.equal((await oauth.probe(second.access)).status, 401)
  const inactive = await oauth.refresh(agent, second.refresh)
  assert.equal(inactive.status, 400)
  assert.equal(field(inactive.body, "error"), "invalid_grant")
})

test("successful revoke publishes a Redis tombstone before returning", { skip: !process.env.DEN_TEST_REDIS_URL }, async () => {
  const agent = cachedClient
  const { setCacheDependenciesForTest } = await import("../../src/cache.js")
  const issued = await oauth.issue(agent, person)
  const redis = new Redis(process.env.DEN_TEST_REDIS_URL!, { lazyConnect: true })
  await redis.connect()
  const restore = setCacheDependenciesForTest({ redis })
  const id = decodeJwt(issued.access)[lineage]
  const liveKey = `cache:auth:sign-in:${id}`
  const deadKey = `cache:auth:sign-in-revoked:${id}`
  try {
    assert.equal((await oauth.probe(issued.access)).status, 200)
    assert.ok(await redis.exists(liveKey))
    assert.equal((await oauth.revoke(repeatClient, issued.refresh)).status, 200)
    assert.equal(await redis.exists(deadKey), 0)
    assert.equal((await oauth.probe(issued.access)).status, 200)
    assert.equal((await oauth.revoke(agent, `Bearer ${issued.refresh}`)).status, 200)
    assert.equal(await redis.get(deadKey), "1")
    assert.equal((await oauth.probe(issued.access)).status, 401)
  } finally { restore(); await redis.del(liveKey, deadKey); redis.disconnect() }
})
