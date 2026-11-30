import assert from "node:assert/strict"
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
  let currentOverrides: FeatureOverrides = { toolPermissions: true }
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
    currentOverrides = { toolPermissions: false }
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

test("Redis cache client disables offline queueing so unavailable Redis fails open fast", async () => {
  assert.equal(CACHE_REDIS_OPTIONS.enableOfflineQueue, false)

  const client = new Redis("redis://127.0.0.1:16399", CACHE_REDIS_OPTIONS)
  client.on("error", () => {})
  try {
    assert.equal(client.options.enableOfflineQueue, false)
    const startedAt = Date.now()
    await assert.rejects(() => client.get("cache:features:generation:deployment"), /enableOfflineQueue/i)
    assert.ok(Date.now() - startedAt < 500)
  } finally {
    client.disconnect()
  }
})
