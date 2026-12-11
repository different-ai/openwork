import assert from "node:assert/strict"
import { after, test } from "node:test"
import {
  SKILL_ZIP_TICKET_PREFIX,
  SKILL_ZIP_TICKET_TTL_SECONDS,
  createSkillZipTicket,
  isSkillZipTicket,
  skillZipDownloadPath,
  verifySkillZipTicket,
} from "../src/skill-zip-ticket.js"

process.env.DATABASE_URL ??= "mysql://test:test@127.0.0.1:3306/skill_zip_upload_ticket_unit_test"
process.env.BETTER_AUTH_URL ??= "http://unit.test"
process.env.BETTER_AUTH_SECRET ??= "synthetic-skill-zip-upload-ticket-unit-test-secret"
process.env.DEN_DB_ENCRYPTION_KEY ??= "synthetic-skill-zip-upload-ticket-unit-test-encryption-key"
process.env.OPENWORK_DEV_MODE ??= "1"
delete process.env.DATABASE_REDIS_URL

const { client, readClient } = await import("../src/db.js")
const { cache, setCacheDependenciesForTest } = await import("../src/cache.js")

after(async () => {
  if (client && "end" in client && typeof client.end === "function") await client.end()
  if (readClient && readClient !== client && "end" in readClient && typeof readClient.end === "function") await readClient.end()
})

const secret = "synthetic-ticket-secret-for-tests"
const claims = { sessionId: "ses_01", userId: "usr_01", organizationId: "org_01", method: "POST" as const, path: "/v1/plugins/skill-zip" }

test("a ticket carries the session, user, organization and one route it was issued for, until it expires", () => {
  const now = 1_000_000
  const issued = createSkillZipTicket(claims, { secret, now })
  assert.ok(issued.ticket.startsWith(SKILL_ZIP_TICKET_PREFIX))
  assert.ok(isSkillZipTicket(issued.ticket))
  assert.equal(issued.expiresAt.getTime(), now + SKILL_ZIP_TICKET_TTL_SECONDS * 1000)

  const verified = verifySkillZipTicket(issued.ticket, { secret, now: now + 1_000 })
  assert.deepEqual(verified && { sessionId: verified.sessionId, userId: verified.userId, organizationId: verified.organizationId, method: verified.method, path: verified.path }, claims)
  assert.equal(verifySkillZipTicket(issued.ticket, { secret, now: issued.expiresAt.getTime() }), null)
})

test("a ticket is refused when its claims or signature were changed, or another secret signed it", () => {
  const issued = createSkillZipTicket(claims, { secret })
  const [payload, signature] = issued.ticket.slice(SKILL_ZIP_TICKET_PREFIX.length).split(".")
  const decoded = JSON.parse(Buffer.from(payload ?? "", "base64url").toString("utf8"))
  const otherOrg = Buffer.from(JSON.stringify({ ...decoded, organizationId: "org_02" })).toString("base64url")
  const otherRoute = Buffer.from(JSON.stringify({ ...decoded, method: "GET", path: skillZipDownloadPath("cob_02") })).toString("base64url")

  assert.equal(verifySkillZipTicket(`${SKILL_ZIP_TICKET_PREFIX}${otherOrg}.${signature}`, { secret }), null)
  assert.equal(verifySkillZipTicket(`${SKILL_ZIP_TICKET_PREFIX}${otherRoute}.${signature}`, { secret }), null)
  assert.equal(verifySkillZipTicket(`${SKILL_ZIP_TICKET_PREFIX}${payload}.${signature}x`, { secret }), null)
  assert.equal(verifySkillZipTicket(`${issued.ticket}.extra`, { secret }), null)
  assert.equal(verifySkillZipTicket(issued.ticket, { secret: `${secret}-other` }), null)
  assert.equal(verifySkillZipTicket(issued.ticket.slice(SKILL_ZIP_TICKET_PREFIX.length), { secret }), null)
})

test("a ticket's nonce can be claimed once while Redis holds it, and claims pass when Redis is not configured", async () => {
  const keys = new Map<string, string>()
  const restore = setCacheDependenciesForTest({
    redis: {
      status: "ready",
      async get(key) { return keys.get(key) ?? null },
      async set(key, value) { keys.set(key, value); return "OK" },
      async del(...removed) { for (const key of removed) keys.delete(key); return removed.length },
      async eval(_script, _count, key) {
        const name = String(key)
        if (keys.has(name)) return 0
        keys.set(name, "1")
        return 1
      },
    },
  })
  try {
    const nonce = "A".repeat(24)
    assert.equal(await cache.skillZipTickets.claim(nonce, 120), true)
    assert.equal(await cache.skillZipTickets.claim(nonce, 120), false)
    assert.equal(await cache.skillZipTickets.claim("B".repeat(24), 120), true)
  } finally {
    restore()
  }

  const withoutRedis = setCacheDependenciesForTest({ redis: null })
  try {
    assert.equal(await cache.skillZipTickets.claim("C".repeat(24), 120), true)
    assert.equal(await cache.skillZipTickets.claim("C".repeat(24), 120), true)
  } finally {
    withoutRedis()
  }
})

test("a ticket names a download route by its skill and refuses routes outside /v1", () => {
  const download = createSkillZipTicket({ ...claims, method: "GET", path: skillZipDownloadPath("cob_01") }, { secret })
  assert.equal(verifySkillZipTicket(download.ticket, { secret })?.path, "/v1/config-objects/cob_01/skill-zip")
  assert.throws(() => createSkillZipTicket({ ...claims, path: "/api/auth/session" }, { secret }))
  assert.throws(() => createSkillZipTicket({ ...claims, path: "/v1/plugins?x=1" }, { secret }))
})
