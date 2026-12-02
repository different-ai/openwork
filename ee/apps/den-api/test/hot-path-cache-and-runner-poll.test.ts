import assert from "node:assert/strict"
import { after, describe, test } from "node:test"
import { createDenTypeId } from "@openwork-ee/utils/typeid"

process.env.OPENWORK_DEV_MODE ??= "1"
process.env.DB_MODE ??= "mysql"
process.env.DATABASE_URL ??= "mysql://root:password@127.0.0.1:3306/openwork_den"
process.env.DEN_DB_ENCRYPTION_KEY ??= "local-dev-db-encryption-key-please-change-1234567890"
process.env.BETTER_AUTH_SECRET ??= "local-dev-secret-not-for-production-use!!"
process.env.BETTER_AUTH_URL ??= "http://localhost:8790"
delete process.env.DATABASE_REDIS_URL

const { client, readClient } = await import("../src/db.js")
const { cache, setCacheDependenciesForTest } = await import("../src/cache.js")
const {
  RUNNER_NOTIFICATION_POLL_MAX_MS,
  RUNNER_NOTIFICATION_POLL_MIN_MS,
  RUNNER_NOTIFICATION_POLL_REDIS_MAX_MS,
  nextRunnerNotificationPollDelay,
} = await import("../src/automations/runner-notification-poll.js")
const {
  onAutomationRunnerNotification,
  signalAutomationRunnerNotification,
} = await import("../src/remote-sessions/work-signal.js")

after(async () => {
  if (client && "end" in client && typeof client.end === "function") {
    await client.end()
  }
  if (readClient && readClient !== client && "end" in readClient && typeof readClient.end === "function") {
    await readClient.end()
  }
})

function createMemoryRedis() {
  const store = new Map<string, string>()
  return {
    status: "ready",
    store,
    async get(key: string) {
      return store.get(key) ?? null
    },
    async set(key: string, value: string, _mode: "EX", _ttl: number) {
      store.set(key, value)
      return "OK"
    },
    async del(...keys: string[]) {
      let deleted = 0
      for (const key of keys) {
        if (store.delete(key)) deleted += 1
      }
      return deleted
    },
    async mget(...keys: string[]) {
      return keys.map((key) => store.get(key) ?? null)
    },
    async scan(_cursor: string, _mode: "MATCH", pattern: string) {
      const prefix = pattern.endsWith("*") ? pattern.slice(0, -1) : pattern
      const matched = [...store.keys()].filter((key) => key.startsWith(prefix))
      return ["0", matched] as [string, string[]]
    },
  }
}

const ORG_ID = createDenTypeId("organization")
const MEMBER_ID = createDenTypeId("member")

describe("hot-path organization and runner caches", () => {
  test("cache.org.record caches organization record and invalidates on inventory bump", async () => {
    const redis = createMemoryRedis()
    const restore = setCacheDependenciesForTest({ redis })
    try {
      let loads = 0
      const now = new Date("2026-12-01T00:00:00.000Z")
      const load = async () => {
        loads += 1
        return {
          id: ORG_ID,
          name: `Org v${loads}`,
          slug: "test-org",
          logo: null,
          allowedEmailDomains: ["example.com"],
          desktopAppRestrictions: {},
          metadata: { plan: { tier: "enterprise", source: "manual" } },
          teamMembershipRevision: `rev-${loads}`,
          createdAt: now,
          updatedAt: now,
        }
      }

      const first = await cache.org.record(ORG_ID, load)
      const second = await cache.org.record(ORG_ID, load)
      assert.equal(loads, 1)
      assert.equal(first?.name, "Org v1")
      assert.equal(second?.name, "Org v1")

      await cache.inventory.bump([ORG_ID])
      const third = await cache.org.record(ORG_ID, load)
      assert.equal(loads, 2)
      assert.equal(third?.name, "Org v2")
    } finally {
      restore()
    }
  })

  test("cache.org.memberAdminTeams caches per teamMembershipRevision and misses on rotation", async () => {
    const redis = createMemoryRedis()
    const restore = setCacheDependenciesForTest({ redis })
    try {
      let loads = 0
      const load = async () => {
        loads += 1
        return loads === 1 ? [] : [{ id: "tm_1", name: "Admins" }]
      }

      const first = await cache.org.memberAdminTeams({
        organizationId: ORG_ID,
        memberId: MEMBER_ID,
        revision: "rev-1",
        load,
      })
      const second = await cache.org.memberAdminTeams({
        organizationId: ORG_ID,
        memberId: MEMBER_ID,
        revision: "rev-1",
        load,
      })
      assert.equal(loads, 1)
      assert.deepEqual(first, [])
      assert.deepEqual(second, [])

      const rotated = await cache.org.memberAdminTeams({
        organizationId: ORG_ID,
        memberId: MEMBER_ID,
        revision: "rev-2",
        load,
      })
      assert.equal(loads, 2)
      assert.deepEqual(rotated, [{ id: "tm_1", name: "Admins" }])
    } finally {
      restore()
    }
  })

  test("cache.org.ssoRequired negative-caches non-SSO orgs and invalidates on inventory bump", async () => {
    const redis = createMemoryRedis()
    const restore = setCacheDependenciesForTest({ redis })
    try {
      let loads = 0
      let block: { organizationId: string; organizationSlug: string; organizationName: string; signInPath: string } | null = null
      const load = async () => {
        loads += 1
        return block
      }

      assert.equal(await cache.org.ssoRequired(ORG_ID, load), null)
      assert.equal(await cache.org.ssoRequired(ORG_ID, load), null)
      assert.equal(loads, 1)

      block = {
        organizationId: ORG_ID,
        organizationSlug: "test-org",
        organizationName: "Test Org",
        signInPath: "/sso/test-org",
      }
      await cache.inventory.bump([ORG_ID])
      assert.deepEqual(await cache.org.ssoRequired(ORG_ID, load), block)
      assert.equal(loads, 2)
    } finally {
      restore()
    }
  })

  test("cache.org.runnerStanding caches standing and invalidates on disconnect or member deletion", async () => {
    const redis = createMemoryRedis()
    const restore = setCacheDependenciesForTest({ redis })
    try {
      let loads = 0
      let standing: "active" | "inactive" | "disconnected" = "active"
      const load = async () => {
        loads += 1
        return standing
      }

      assert.equal(await cache.org.runnerStanding({ organizationId: ORG_ID, ownerMemberId: MEMBER_ID, runnerId: "runner-1", load }), "active")
      assert.equal(await cache.org.runnerStanding({ organizationId: ORG_ID, ownerMemberId: MEMBER_ID, runnerId: "runner-1", load }), "active")
      assert.equal(loads, 1)

      standing = "disconnected"
      await cache.org.invalidateRunnerStanding({ organizationId: ORG_ID, ownerMemberId: MEMBER_ID })
      assert.equal(await cache.org.runnerStanding({ organizationId: ORG_ID, ownerMemberId: MEMBER_ID, runnerId: "runner-1", load }), "disconnected")
      assert.equal(loads, 2)

      standing = "inactive"
      await cache.org.deleteMembers(ORG_ID)
      assert.equal(await cache.org.runnerStanding({ organizationId: ORG_ID, ownerMemberId: MEMBER_ID, runnerId: "runner-1", load }), "inactive")
      assert.equal(loads, 3)
    } finally {
      restore()
    }
  })
})

describe("runner notification polling and pub/sub signals", () => {
  test("backs off up to 60s when Redis pub/sub is ready and resets on delivery", () => {
    let delay = RUNNER_NOTIFICATION_POLL_MIN_MS
    for (let i = 0; i < 8; i++) {
      delay = nextRunnerNotificationPollDelay(delay, false, RUNNER_NOTIFICATION_POLL_REDIS_MAX_MS)
    }
    assert.equal(delay, RUNNER_NOTIFICATION_POLL_REDIS_MAX_MS)
    assert.equal(nextRunnerNotificationPollDelay(delay, true, RUNNER_NOTIFICATION_POLL_REDIS_MAX_MS), RUNNER_NOTIFICATION_POLL_MIN_MS)
    assert.equal(nextRunnerNotificationPollDelay(10_000, false), RUNNER_NOTIFICATION_POLL_MAX_MS)
  })

  test("wakes automation notification listeners immediately on signal", () => {
    let woken = 0
    const unsubscribe = onAutomationRunnerNotification(ORG_ID, MEMBER_ID, () => { woken += 1 })
    try {
      signalAutomationRunnerNotification(ORG_ID, MEMBER_ID)
      assert.equal(woken, 1)
    } finally {
      unsubscribe()
    }
    signalAutomationRunnerNotification(ORG_ID, MEMBER_ID)
    assert.equal(woken, 1)
  })
})
