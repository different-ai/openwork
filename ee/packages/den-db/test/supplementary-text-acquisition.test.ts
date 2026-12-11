import assert from "node:assert/strict"
import test from "node:test"
import type mysql from "mysql2/promise"
import { probeSupplementaryTextStorage } from "../src/client.ts"

function heldOneSlotPool() {
  const queue: Array<(connection: mysql.PoolConnection) => void> = []
  let available = false
  let acquisitions = 0
  let queries = 0
  const { promise: freed, resolve: markFreed } = Promise.withResolvers<void>()
  function releaseSlot() {
    const next = queue.shift()
    if (next) next(connection)
    else {
      available = true
      markFreed()
    }
  }
  const connection = {
    async query(sql: string, args: string[]) {
      queries++
      if (sql.includes("FROM den_instance")) return [[{ state: "clear" }], []]
      assert.match(sql, /FROM information_schema\.COLUMNS/)
      return [args.slice(1).map((name) => ({ name, type: "text", nullable: "YES", charset: "utf8mb4" })), []]
    },
    release: releaseSlot,
    destroy: releaseSlot,
  } as unknown as mysql.PoolConnection
  return {
    pool: {
      getConnection() {
        acquisitions++
        if (!available) return new Promise<mysql.PoolConnection>((resolve) => queue.push(resolve))
        available = false
        return Promise.resolve(connection)
      },
    },
    releaseSlot,
    freed,
    state: () => ({ available, acquisitions, queries, waiting: queue.length }),
  }
}

test("timed-out startup probes keep one queued acquisition and recover when the pool frees a slot", { timeout: 2_000 }, async () => {
  const fixture = heldOneSlotPool()
  for (let attempt = 0; attempt < 5; attempt++) {
    const timeout = new AbortController()
    const probe = probeSupplementaryTextStorage(fixture.pool, timeout.signal)
    await Promise.resolve()
    assert.equal(fixture.state().waiting, 1)
    timeout.abort(new DOMException("Probe timed out", "TimeoutError"))
    await assert.rejects(probe, { name: "TimeoutError" })
  }

  const recovery = probeSupplementaryTextStorage(fixture.pool)
  assert.deepEqual(fixture.state(), { available: false, acquisitions: 1, queries: 0, waiting: 1 })
  fixture.releaseSlot()
  assert.deepEqual(await recovery, [])
  assert.deepEqual(fixture.state(), { available: true, acquisitions: 1, queries: 4, waiting: 0 })
})

test("two live probes lease the single connection separately", { timeout: 2_000 }, async () => {
  const fixture = heldOneSlotPool()
  const probes = Promise.all([probeSupplementaryTextStorage(fixture.pool), probeSupplementaryTextStorage(fixture.pool)])
  await Promise.resolve()
  assert.equal(fixture.state().waiting, 1)
  fixture.releaseSlot()
  assert.deepEqual(await probes, [[], []])
  assert.deepEqual(fixture.state(), { available: true, acquisitions: 2, queries: 8, waiting: 0 })
})

test("an acquisition that arrives after cancellation returns the unused slot", { timeout: 2_000 }, async () => {
  const fixture = heldOneSlotPool()
  const timeout = new AbortController()
  const probe = probeSupplementaryTextStorage(fixture.pool, timeout.signal)
  await Promise.resolve()
  assert.equal(fixture.state().waiting, 1)
  timeout.abort()
  await assert.rejects(probe, { name: "AbortError" })
  fixture.releaseSlot()
  await fixture.freed
  assert.deepEqual(fixture.state(), { available: true, acquisitions: 1, queries: 0, waiting: 0 })
  assert.deepEqual(await probeSupplementaryTextStorage(fixture.pool), [])
  assert.deepEqual(fixture.state(), { available: true, acquisitions: 2, queries: 4, waiting: 0 })
})
