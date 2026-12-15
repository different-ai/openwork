import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { mkdtemp, rmdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import Redis from "ioredis"
import type { TeamsConfig } from "../src/teams-assistant/config.js"
import { teamsThreadKey, type TeamsTurn } from "../src/teams-assistant/protocol.js"
import { createTeamsStore } from "../src/teams-assistant/store.js"

const redisInstalled = spawnSync("redis-server", ["--version"]).status === 0

const first: TeamsTurn = {
  id: "message-1",
  tenantId: "tenant-1",
  aadId: "sender-1",
  conversationId: "conversation-1",
  rootId: "personal",
  serviceUrl: "https://teams.example.test/",
  text: "a private message body",
  personal: true,
}

test("Teams Redis store", { skip: !redisInstalled && "redis-server is not installed", timeout: 15_000 }, async (t) => {
  process.env.DEN_DB_ENCRYPTION_KEY ??= "teams-store-test-key-only-not-for-production"
  const directory = await mkdtemp(join(tmpdir(), "owt-"))
  const socket = join(directory, "redis.sock")
  const child = spawn("redis-server", ["--port", "0", "--unixsocket", socket, "--unixsocketperm", "700", "--save", "", "--appendonly", "no"], {
    cwd: directory,
    stdio: "ignore",
  })
  const closed = once(child, "close")
  const client = new Redis(socket, { commandTimeout: 3000, maxRetriesPerRequest: 10 })
  client.on("error", () => {})
  t.after(async () => {
    client.disconnect()
    child.kill("SIGTERM")
    await closed
    await rmdir(directory)
  })
  assert.equal(await client.ping(), "PONG")

  function setup(sub: TestContext) {
    const config: TeamsConfig = {
      appId: "bot-1",
      appSecret: "unused-test-app-secret",
      tenantId: first.tenantId,
      organizationId: randomUUID(),
      bindings: {},
      redisUrl: socket,
    }
    const producer = createTeamsStore(config)
    const worker = createTeamsStore(config)
    sub.after(() => { producer.close(); worker.close() })
    return { producer, worker, config }
  }

  await t.test("shares durable work, deduplicates concurrent ingress, and serializes each thread in order", async (sub) => {
    const { producer, worker } = setup(sub)
    const results = await Promise.all([producer.enqueue(first), worker.enqueue(first), producer.enqueue(first)])
    assert.equal(results.filter(Boolean).length, 1)
    const second = { ...first, id: "message-2", boundMemberId: "member-1" }
    const other = { ...first, conversationId: "conversation-2" }
    assert.equal(await producer.enqueue(second), true)
    assert.equal(await producer.enqueue(other), true)
    await assert.rejects(producer.enqueue({ ...first, id: "control-1", action: { kind: "stop", turnId: first.id } }))
    producer.close()
    const firstClaim = await worker.claim()
    const otherClaim = await worker.claim()
    assert.ok(firstClaim && otherClaim)
    assert.deepEqual([firstClaim.turn.conversationId, otherClaim.turn.conversationId].sort(), [first.conversationId, other.conversationId])
    assert.equal(firstClaim.attempt, 1)
    assert.equal(otherClaim.attempt, 1)
    assert.equal(await worker.claim(), null)
    await worker.finish(firstClaim.lease, false)
    await worker.finish(otherClaim.lease, false)
    const next = await worker.claim()
    assert.deepEqual(next?.turn, second)
    assert.ok(next)
    await worker.finish(next.lease, false)
    assert.equal(await worker.claim(), null)
    assert.equal(await worker.enqueue(first), false)
  })

  await t.test("renews live ownership, recovers expired work, and rejects stale finishes", async (sub) => {
    const { producer, worker } = setup(sub)
    const second = { ...first, id: "message-2" }
    await producer.enqueue(first)
    await producer.enqueue(second)
    const claim = await producer.claim()
    assert.ok(claim)
    const thread = teamsThreadKey(first)
    const candidates = await client.keys("openwork:teams-assistant:v1:*:threads")
    assert.equal(candidates.length, 1)
    const [index] = candidates
    assert.ok(index)
    await client.zadd(index, "XX", Date.now() + 30_000, thread)
    assert.equal(await worker.renew(claim.lease), true)
    assert.ok(Number(await client.zscore(index, thread)) >= Date.now() + 90_000)
    await client.zadd(index, "XX", 0, thread)
    assert.equal(await producer.renew(claim.lease), false)
    await producer.finish(claim.lease, false)
    const recovered = await worker.claim()
    assert.ok(recovered)
    assert.deepEqual(recovered.turn, first)
    assert.equal(recovered.attempt, 2)
    assert.notEqual(recovered.lease, claim.lease)
    await producer.finish(claim.lease, false)
    assert.equal(await producer.claim(), null)
    await worker.finish(recovered.lease, true)
    assert.equal(await worker.renew(recovered.lease), false)
    assert.equal(await producer.claim(), null)
    await client.zadd(index, "XX", 0, thread)
    const last = await worker.claim()
    assert.ok(last)
    assert.deepEqual(last.turn, first)
    assert.equal(last.attempt, 3)
    // If the final attempt crashes, it should not block the next turn.
    await client.zadd(index, "XX", 0, thread)
    assert.deepEqual((await producer.claim())?.turn, second)
  })

  await t.test("encrypts messages and checkpoints, bounds TTLs, and isolates org and bot namespaces", async (sub) => {
    const { producer, worker, config } = setup(sub)
    const otherOrg = createTeamsStore({ ...config, organizationId: randomUUID() })
    const otherBot = createTeamsStore({ ...config, appId: "bot-2" })
    sub.after(() => { otherOrg.close(); otherBot.close() })
    await producer.enqueue(first)
    const checkpoint = "private answer checkpoint"
    await producer.put(first.aadId, checkpoint, Number.MAX_SAFE_INTEGER)
    assert.equal(await worker.get(first.aadId), checkpoint)
    assert.equal(await otherOrg.get(first.aadId), null)
    assert.equal(await otherBot.get(first.aadId), null)
    assert.equal(await otherOrg.claim(), null)
    assert.equal(await otherBot.claim(), null)
    assert.equal(await otherOrg.enqueue(first), true)
    assert.equal(await otherBot.enqueue(first), true)
    const keys = await client.keys("openwork:teams-assistant:v1:*")
    assert.ok(keys.length > 0)
    for (const key of keys) {
      assert.ok(!key.includes(first.conversationId) && !key.includes(first.aadId))
      const ttl = await client.pttl(key)
      assert.ok(ttl > 0 && ttl <= 30 * 24 * 60 * 60_000, `${key} should expire`)
      const raw = await client.dump(key)
      assert.ok(raw && !raw.includes(first.text) && !raw.includes(checkpoint))
    }
    await assert.rejects(producer.put("invalid", "value", 0), /teams_store_invalid_ttl/)
  })
})
