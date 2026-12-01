import assert from "node:assert/strict"
import { test } from "node:test"
import { createBoundedTtlCache, createFeatureCache } from "../src/feature-cache.js"

test("lookup failure returns false without a last value and keeps the last value until success", async () => {
  let time = 0
  let lookup: boolean | Error = new Error("Fixture outage")
  const errors: string[] = []
  const cache = createFeatureCache({ maxEntries: 10, ttlMs: 5, now: () => time, fallback: false,
    lookup: async (key: string) => {
      if (lookup instanceof Error) throw lookup
      return key === "Dana" && lookup
    }, onError: (key) => { errors.push(key) },
  })
  assert.deepEqual(await Promise.all([cache.get("Dana"), cache.get("Dana")]), [false, false])
  assert.deepEqual(errors, ["Dana"])
  lookup = true
  time += 6
  assert.equal(await cache.get("Dana"), true)
  lookup = new Error("Fixture outage again")
  cache.invalidate()
  assert.equal(await cache.get("Dana"), true)
  time += 6
  assert.equal(await cache.get("Dana"), true)
  assert.equal(await cache.get("Priya"), false)
  lookup = false
  time += 6
  assert.equal(await cache.get("Dana"), false)
  assert.deepEqual(errors, ["Dana", "Dana", "Dana", "Priya"])
})

test("a pending lookup stays single-flight even after its TTL elapses", async () => {
  let time = 0
  const deferred = Promise.withResolvers<boolean>()
  let calls = 0
  const cache = createFeatureCache({ maxEntries: 10, ttlMs: 5, now: () => time, fallback: false,
    lookup: (_key: string) => { calls += 1; return deferred.promise }, onError: () => assert.fail(),
  })
  const first = cache.get("Dana")
  time += 6
  assert.equal(cache.get("Dana"), first)
  deferred.resolve(true)
  assert.equal(await first, true)
  assert.equal(calls, 1)
})

test("eviction removes only the oldest entry", async () => {
  const lookups: string[] = []
  const cache = createFeatureCache({ maxEntries: 2, ttlMs: 5, now: () => 0, fallback: false,
    lookup: async (key: string) => { lookups.push(key); return true }, onError: () => assert.fail(),
  })
  for (const key of ["Dana", "Sam", "Priya", "Sam", "Priya", "Dana"]) assert.equal(await cache.get(key), true)
  assert.deepEqual(lookups, ["Dana", "Sam", "Priya", "Dana"])
})

test("bounded TTL cache evicts least recently used entries, expires on TTL, and propagates errors", async () => {
  let time = 0
  const loads: string[] = []
  const cache = createBoundedTtlCache<string, string>({ maxEntries: 2, ttlMs: 10, now: () => time })

  assert.equal(await cache.getOrLoad("org-1", async () => { loads.push("org-1"); return "v1" }), "v1")
  assert.equal(await cache.getOrLoad("org-2", async () => { loads.push("org-2"); return "v2" }), "v2")
  assert.equal(await cache.getOrLoad("org-1", async () => { loads.push("org-1-miss"); return "v1-new" }), "v1")
  assert.equal(await cache.getOrLoad("org-3", async () => { loads.push("org-3"); return "v3" }), "v3")
  assert.equal(await cache.getOrLoad("org-1", async () => { loads.push("org-1-evicted"); return "v1-again" }), "v1")
  assert.equal(await cache.getOrLoad("org-2", async () => { loads.push("org-2-reloaded"); return "v2-again" }), "v2-again")
  assert.deepEqual(loads, ["org-1", "org-2", "org-3", "org-2-reloaded"])

  time += 10
  assert.equal(await cache.getOrLoad("org-2", async () => { loads.push("org-2-expired"); return "v2-fresh" }), "v2-fresh")
  assert.deepEqual(loads, ["org-1", "org-2", "org-3", "org-2-reloaded", "org-2-expired"])

  await assert.rejects(() => cache.getOrLoad("org-err", async () => { throw new Error("loader failed") }), /loader failed/)
  assert.equal(await cache.getOrLoad("org-err", async () => "recovered"), "recovered")
})

test("bounded TTL cache retries in-flight loads if invalidated before completion", async () => {
  const first = Promise.withResolvers<string>()
  const cache = createBoundedTtlCache<string, string>({ maxEntries: 4, ttlMs: 10, now: () => 0 })
  let calls = 0
  const pending = cache.getOrLoad("deployment", async () => {
    calls += 1
    if (calls === 1) return first.promise
    return "fresh"
  })
  await Promise.resolve()
  cache.invalidate()
  first.resolve("stale")
  assert.equal(await pending, "fresh")
  assert.equal(calls, 2)
  assert.equal(await cache.getOrLoad("deployment", async () => "unexpected"), "fresh")
})

test("bounded TTL cache caps concurrent invalidation retries and avoids caching stale values", async () => {
  const cache = createBoundedTtlCache<string, string>({ maxEntries: 4, ttlMs: 10, now: () => 0 })
  let calls = 0
  const result = await cache.getOrLoad("deployment", async () => {
    calls += 1
    cache.invalidate()
    return `attempt-${calls}`
  })
  assert.equal(calls, 4)
  assert.equal(result, "attempt-4")
  assert.equal(await cache.getOrLoad("deployment", async () => "post-storm"), "post-storm")
})
