import assert from "node:assert/strict"
import net from "node:net"
import { after, test } from "node:test"
import type { FeatureOverrides, FeatureRollouts } from "@openwork/features"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import Redis from "ioredis"

process.env.DATABASE_URL ??= "mysql://test:test@127.0.0.1:3306/cache_features_unit_test"
process.env.BETTER_AUTH_URL ??= "http://unit.test"
process.env.BETTER_AUTH_SECRET ??= "synthetic-cache-features-unit-test-secret-000"
process.env.DEN_DB_ENCRYPTION_KEY ??= "synthetic-cache-features-unit-test-encryption-key"
process.env.OPENWORK_DEV_MODE ??= "1"
delete process.env.DATABASE_REDIS_URL

const { client, readClient } = await import("../src/db.js")
const {
  CACHE_REDIS_OPTIONS,
  LOCAL_FEATURE_CACHE_TTL_MS,
  cache,
  describeRedisCacheConfig,
  setCacheDependenciesForTest,
} = await import("../src/cache.js")

after(async () => {
  if (client && "end" in client && typeof client.end === "function") {
    await client.end()
  }
  if (readClient && readClient !== client && "end" in readClient && typeof readClient.end === "function") {
    await readClient.end()
  }
})

test("cache.features serves short-TTL in-process hits when Redis is unset, expires after TTL, and invalidates on write", async () => {
  let time = 10_000
  let rolloutLoads = 0
  let overrideLoads = 0
  let memberListLoads = 0
  let memberOverrideLoads = 0
  let currentRollouts: FeatureRollouts = { personalAgents: { enabled: true, killed: false } }
  let currentOverrides: FeatureOverrides = { bedrockGuardrails: true }
  let currentMembersWithOverrides: string[] = []
  let currentMemberOverrides: FeatureOverrides = { personalAgents: true }

  const orgId = createDenTypeId("organization")
  const userId = createDenTypeId("user")
  currentMembersWithOverrides = [`${orgId}:${userId}`]

  const restore = setCacheDependenciesForTest({
    redis: null,
    now: () => time,
    featureRolloutsLoader: async () => {
      rolloutLoads += 1
      return currentRollouts
    },
    organizationFeatureOverridesLoader: async () => {
      overrideLoads += 1
      return currentOverrides
    },
    membersWithFeatureOverridesLoader: async () => {
      memberListLoads += 1
      return currentMembersWithOverrides
    },
    memberFeatureOverridesLoader: async () => {
      memberOverrideLoads += 1
      return currentMemberOverrides
    },
  })

  try {
    assert.deepEqual(await cache.features.rollouts(), currentRollouts)
    assert.deepEqual(await cache.features.rollouts(), currentRollouts)
    assert.equal(rolloutLoads, 1)

    assert.deepEqual(await cache.features.overrides(orgId), currentOverrides)
    assert.deepEqual(await cache.features.overrides(orgId), currentOverrides)
    assert.equal(overrideLoads, 1)

    const firstState = await cache.features.state(orgId, userId)
    assert.deepEqual(firstState, {
      rollouts: currentRollouts,
      overrides: currentOverrides,
      memberOverrides: currentMemberOverrides,
    })
    assert.equal(rolloutLoads, 1)
    assert.equal(overrideLoads, 1)
    assert.equal(memberListLoads, 1)
    assert.equal(memberOverrideLoads, 1)

    const secondState = await cache.features.state(orgId, userId)
    assert.deepEqual(secondState, firstState)
    assert.equal(rolloutLoads, 1)
    assert.equal(overrideLoads, 1)
    assert.equal(memberListLoads, 1)
    assert.equal(memberOverrideLoads, 1)

    currentRollouts = { personalAgents: { enabled: false, killed: false } }
    currentOverrides = { bedrockGuardrails: false }
    currentMemberOverrides = { personalAgents: false }
    await cache.features.invalidate()

    const afterInvalidate = await cache.features.state(orgId, userId)
    assert.deepEqual(afterInvalidate, {
      rollouts: currentRollouts,
      overrides: currentOverrides,
      memberOverrides: currentMemberOverrides,
    })
    assert.equal(rolloutLoads, 2)
    assert.equal(overrideLoads, 2)
    assert.equal(memberListLoads, 2)
    assert.equal(memberOverrideLoads, 2)

    currentRollouts = { personalAgents: { enabled: true, killed: true } }
    time += LOCAL_FEATURE_CACHE_TTL_MS - 1
    assert.deepEqual(await cache.features.rollouts(), { personalAgents: { enabled: false, killed: false } })
    assert.equal(rolloutLoads, 2)

    time += 1
    assert.deepEqual(await cache.features.rollouts(), currentRollouts)
    assert.equal(rolloutLoads, 3)
  } finally {
    restore()
  }
})

test("cache.auth.session does not cache sessions in-process when Redis is unset", async () => {
  let sessionLoads = 0
  const sessionId = createDenTypeId("session")
  const userId = createDenTypeId("user")
  const now = new Date()
  const expiresAt = new Date(now.getTime() + 60_000)

  const restore = setCacheDependenciesForTest({
    redis: null,
    authSessionLoader: async (token) => {
      sessionLoads += 1
      return {
        session: {
          id: sessionId,
          token,
          userId,
          activeOrganizationId: null,
          activeTeamId: null,
          expiresAt,
          createdAt: now,
          updatedAt: now,
          ipAddress: null,
          userAgent: null,
        },
        user: {
          id: userId,
          name: "Test User",
          email: "user@example.test",
          emailVerified: true,
          image: null,
          createdAt: now,
          updatedAt: now,
        },
      }
    },
  })

  try {
    const first = await cache.auth.sessionResult("synthetic-token")
    const second = await cache.auth.sessionResult("synthetic-token")
    assert.equal(first.source, "loader")
    assert.equal(second.source, "loader")
    assert.equal(sessionLoads, 2)
  } finally {
    restore()
  }
})

test("cache.features uses Redis generation keys when Redis is available and bumps generation on invalidate", async () => {
  const store = new Map<string, string>()
  let rolloutLoads = 0
  let currentRollouts: FeatureRollouts = { personalAgents: { enabled: true, killed: false } }

  const restore = setCacheDependenciesForTest({
    redis: {
      status: "ready",
      async get(key) {
        return store.get(key) ?? null
      },
      async set(key, value) {
        store.set(key, value)
        return "OK"
      },
      async del(...keys) {
        for (const key of keys) store.delete(key)
        return keys.length
      },
      async mget(...keys) {
        return keys.map((key) => store.get(key) ?? null)
      },
    },
    featureRolloutsLoader: async () => {
      rolloutLoads += 1
      return currentRollouts
    },
  })

  try {
    assert.deepEqual(await cache.features.rollouts(), currentRollouts)
    assert.deepEqual(await cache.features.rollouts(), currentRollouts)
    assert.equal(rolloutLoads, 1)

    currentRollouts = { personalAgents: { enabled: false, killed: false } }
    await cache.features.invalidate()
    assert.deepEqual(await cache.features.rollouts(), currentRollouts)
    assert.equal(rolloutLoads, 2)
  } finally {
    restore()
  }
})

test("non-ready Redis fails open fast on read paths while keeping offline queue enabled for revocation writes", async () => {
  assert.equal(CACHE_REDIS_OPTIONS.enableOfflineQueue, true)

  let redisGets = 0
  let connectCalls = 0
  let rolloutLoads = 0
  let sessionLoads = 0
  const orgId = createDenTypeId("organization")
  const sessionId = createDenTypeId("session")
  const userId = createDenTypeId("user")
  const now = new Date()
  const expiresAt = new Date(now.getTime() + 60_000)

  const notReadyRedis = {
    status: "wait",
    async connect() {
      connectCalls += 1
      notReadyRedis.status = "reconnecting"
    },
    async get() {
      redisGets += 1
      return null
    },
    async mget() {
      redisGets += 1
      return []
    },
    async set() {
      return "OK"
    },
    async del() {
      return 0
    },
  }

  const restoreMock = setCacheDependenciesForTest({
    redis: notReadyRedis,
    featureRolloutsLoader: async () => {
      rolloutLoads += 1
      return { personalAgents: { enabled: true, killed: false } }
    },
    authSessionLoader: async (token) => {
      sessionLoads += 1
      return {
        session: {
          id: sessionId,
          token,
          userId,
          activeOrganizationId: null,
          activeTeamId: null,
          expiresAt,
          createdAt: now,
          updatedAt: now,
          ipAddress: null,
          userAgent: null,
        },
        user: {
          id: userId,
          name: "Test User",
          email: "user@example.test",
          emailVerified: true,
          image: null,
          createdAt: now,
          updatedAt: now,
        },
      }
    },
  })

  try {
    const rollouts = await cache.features.rollouts()
    assert.deepEqual(rollouts, { personalAgents: { enabled: true, killed: false } })
    const session = await cache.auth.sessionResult("synthetic-token")
    assert.equal(session.source, "loader")
    const providerState = await cache.inventory.providerState({
      organizationId: orgId,
      sessionId,
      sessionToken: "synthetic-token",
    })
    assert.equal(providerState, null)
    assert.equal(redisGets, 0)
    assert.equal(connectCalls, 1)
    assert.equal(rolloutLoads, 1)
    assert.equal(sessionLoads, 1)
  } finally {
    restoreMock()
  }

  const receivedPayloads: string[] = []
  const server = net.createServer((socket) => {
    socket.on("data", (chunk) => {
      const text = chunk.toString("utf8")
      receivedPayloads.push(text)
      const count = (text.match(/^\*/gm) ?? []).length
      for (let i = 0; i < count; i += 1) {
        socket.write("+OK\r\n")
      }
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  assert.ok(address && typeof address === "object")

  const liveClient = new Redis(`redis://127.0.0.1:${address.port}`, CACHE_REDIS_OPTIONS)
  liveClient.on("error", () => {})
  const restoreLive = setCacheDependenciesForTest({ redis: liveClient })
  try {
    assert.equal(liveClient.options.enableOfflineQueue, true)
    assert.equal(liveClient.status, "wait")

    await cache.auth.revokeSession("synthetic-signout-token")
    await cache.features.invalidate()

    assert.equal(liveClient.status, "ready")
    const transcript = receivedPayloads.join("")
    assert.match(transcript, /cache:auth:session-revoked:/u)
    assert.match(transcript, /cache:features:generation:deployment/u)
  } finally {
    restoreLive()
    liveClient.disconnect()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

test("cache.inventory.bump notifies same-process provider-inventory subscribers per organization even without Redis", async () => {
  const orgA = createDenTypeId("organization")
  const orgB = createDenTypeId("organization")
  let hitsA = 0
  let hitsB = 0

  const restore = setCacheDependenciesForTest({ redis: null })
  const unsubA = cache.inventory.subscribeProvider(orgA, () => { hitsA += 1 })
  const unsubB = cache.inventory.subscribeProvider(orgB, () => { hitsB += 1 })
  try {
    await cache.inventory.bump([orgA], { providerInventory: false })
    assert.equal(hitsA, 0)
    assert.equal(hitsB, 0)

    await cache.inventory.bump([orgA], { providerInventory: true })
    assert.equal(hitsA, 1)
    assert.equal(hitsB, 0)

    unsubA()
    await cache.inventory.bump([orgA, orgB], { providerInventory: true })
    assert.equal(hitsA, 1)
    assert.equal(hitsB, 1)
  } finally {
    unsubA()
    unsubB()
    restore()
  }
})

test("describeRedisCacheConfig reports disabled/enabled state without exposing credentials or query params", () => {
  assert.deepEqual(describeRedisCacheConfig(null), { enabled: false })
  assert.deepEqual(describeRedisCacheConfig(undefined), { enabled: false })
  assert.deepEqual(describeRedisCacheConfig("   "), { enabled: false })

  const tlsSummary = describeRedisCacheConfig("rediss://redis-user:super-secret-pass@redis.internal.example:6380/2?family=6")
  assert.deepEqual(tlsSummary, {
    enabled: true,
    scheme: "rediss",
    host: "redis.internal.example",
    port: 6380,
    tls: true,
  })
  const serialized = JSON.stringify(tlsSummary)
  assert.doesNotMatch(serialized, /redis-user|super-secret-pass|family=6/)

  assert.deepEqual(describeRedisCacheConfig("redis://127.0.0.1"), {
    enabled: true,
    scheme: "redis",
    host: "127.0.0.1",
    port: 6379,
    tls: false,
  })

  const malformed = describeRedisCacheConfig("not-a-valid-url-with-secret-token")
  assert.deepEqual(malformed, {
    enabled: true,
    scheme: null,
    host: null,
    port: null,
    tls: false,
  })
  assert.doesNotMatch(JSON.stringify(malformed), /secret-token/)
})
