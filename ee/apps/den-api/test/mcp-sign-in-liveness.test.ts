import assert from "node:assert/strict"
import { after, test } from "node:test"
import { createDenTypeId } from "@openwork-ee/utils/typeid"

process.env.DATABASE_URL ??= "mysql://test:test@127.0.0.1:3306/sign_in_unit_test"
process.env.BETTER_AUTH_URL ??= "http://unit.test"
process.env.BETTER_AUTH_SECRET ??= "synthetic-sign-in-unit-test-secret-0000"
process.env.DEN_DB_ENCRYPTION_KEY ??= "synthetic-sign-in-unit-test-encryption-key"
process.env.OPENWORK_DEV_MODE ??= "1"
delete process.env.DATABASE_REDIS_URL
const { client, readClient } = await import("../src/db.js")
after(async () => {
  if ("getConnection" in client) await client.end()
  if (readClient && readClient !== client && "getConnection" in readClient) await readClient.end()
})
const { cache, setCacheDependenciesForTest } = await import("../src/cache.js")
const { getMcpSignIn, setMcpSignInLivenessDependenciesForTest, signInId } = await import("../src/mcp/sign-in-liveness.js")
const identity = { id: signInId("example-code-id"), clientId: "https://agent.example/client.json", userId: createDenTypeId("user") }
const lineage = { authTimeMs: Date.UTC(2026, 0, 1) }

function fakeRedis() {
  const entries = new Map<string, string>()
  return {
    get: async (key: string) => entries.get(key) ?? null,
    set: async (key: string, value: string) => entries.set(key, value),
    del: async (key: string) => entries.delete(key),
  }
}

test("fresh lineage absent from replica is checked on primary; a positive cache entry cannot mask the tombstone", async () => {
  const reads: boolean[] = []
  const restoreRedis = setCacheDependenciesForTest({ redis: fakeRedis() })
  const restoreSelect = setMcpSignInLivenessDependenciesForTest({ select: async (_, primary) => { reads.push(primary); return primary ? lineage : null } })
  try {
    assert.deepEqual(await getMcpSignIn(identity), lineage)
    assert.deepEqual(await getMcpSignIn(identity), lineage)
    await cache.auth.revokeSignIn(identity.id)
    assert.equal(await getMcpSignIn(identity), "missing")
    assert.deepEqual(reads, [false, true])
  } finally { restoreSelect(); restoreRedis() }
})

test("a late positive fill after a revoke returns dead and never restores the entry", async () => {
  const restoreRedis = setCacheDependenciesForTest({ redis: fakeRedis() })
  const restoreSelect = setMcpSignInLivenessDependenciesForTest({ select: async () => { await cache.auth.revokeSignIn(identity.id); return lineage } })
  try { assert.equal(await getMcpSignIn(identity), "missing") } finally { restoreSelect(); restoreRedis() }
})

test("without Redis each check reads primary; missing and failed checks are distinct", async () => {
  let failed = false
  const restoreRedis = setCacheDependenciesForTest({ redis: null })
  const restoreSelect = setMcpSignInLivenessDependenciesForTest({ select: async (_, primary) => {
    assert.equal(primary, true)
    if (failed) throw Error("database unavailable")
    return null
  } })
  try {
    assert.equal(await getMcpSignIn(identity), "missing")
    failed = true
    assert.equal(await getMcpSignIn(identity), "check_failed")
  } finally { restoreSelect(); restoreRedis() }
})
