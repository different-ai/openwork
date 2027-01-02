import assert from "node:assert/strict"
import { after, test } from "node:test"
import { eq } from "@openwork-ee/den-db/drizzle"
import { AutomationRunnerTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import {
  AUTOMATION_FREE_MODEL,
  REMOTE_SESSION_DESKTOP_RUNNER_CAPABILITY,
  REMOTE_SESSION_ONLY_RUNNER_CAPABILITY,
  automationDetailSchema,
  automationRunnerTokenResponseSchema,
} from "@openwork/types/automations"
import { readOrganizationMetadata } from "@openwork/types/den/managed-models-policy"
import { Hono } from "hono"
import { SSEStreamingApi } from "hono/streaming"
import { bootDen, summary } from "./harness.js"

const den = await bootDen()
after(() => den.close())
const { db } = await import("../../src/db.js")
const { automationRepository } = await import("../../src/automations/repository.js")
const { automationRunnerAuth } = await import("../../src/automations/runner-auth.js")
const { RUNNER_KEEPALIVE_INTERVAL_MS } = await import("../../src/automations/runner-notification-poll.js")
const { cache, setCacheDependenciesForTest } = await import("../../src/cache.js")
const { getOrganizationContextForUser, updateOrganizationSettings } = await import("../../src/orgs.js")
const { databaseRemoteSessionCommandStore } = await import("../../src/remote-sessions/commands.js")
const { onAutomationRunnerNotification } = await import("../../src/remote-sessions/work-signal.js")
const { registerSessionRunnerRoutes } = await import("../../src/routes/session-runners/index.js")
const { SessionRunnerService } = await import("../../src/routes/session-runners/service.js")

const { orgId, owner } = await den.createOrg(await den.signUp("Regression Owner"), "Regression Workspace")
const organizationId = normalizeDenTypeId("organization", orgId)
const ownerMemberId = normalizeDenTypeId("member", owner.memberId)

for (const { scenario, errno, failures, attempts, status } of [
  { scenario: "recovers from a temporary deadlock", errno: 1213, failures: 1, attempts: 2, status: 200 },
  { scenario: "stops after three deadlocked writes", errno: 1213, failures: 3, attempts: 3, status: 500 },
  { scenario: "does not retry other database errors", errno: 1205, failures: 1, attempts: 1, status: 500 },
]) {
  test(`desktop runner registration ${scenario}`, async (t) => {
    const { dbQueryCounter } = await import("../../src/observability/db-query-count.js")
    const logQuery = dbQueryCounter.logQuery.bind(dbQueryCounter)
    const runnerId = `runner-${errno}-${failures}`
    let writes = 0
    t.mock.method(dbQueryCounter, "logQuery", (query: string, params: unknown[]) => {
      if (/^insert into `automation_runner` /i.test(query) && params.includes(runnerId)) {
        writes++
        if (writes <= failures) {
          const cause = Object.assign(new Error(`write aborted (errno ${errno})`), { name: "DatabaseError" })
          throw new Error("Failed query", { cause })
        }
      }
      logQuery(query, params)
    })

    const response = await den.as(owner, orgId)("POST", "/v1/automation-runners/token", {
      runnerId, protocolVersion: 1, supportedExecutionTargets: ["desktop"], capabilities: [],
      appVersion: "1.5.0", platform: "darwin", concurrency: 1,
    })
    assert.equal(response.status, status)
    assert.equal(writes, attempts)
    assert.equal(automationRunnerTokenResponseSchema.safeParse(response.body).success, status === 200)
    const rows = await db.select({ id: AutomationRunnerTable.id }).from(AutomationRunnerTable)
      .where(eq(AutomationRunnerTable.install_id, runnerId))
    assert.equal(rows.length, status === 200 ? 1 : 0)
  })
}

for (const sessionOnly of [true, false]) {
  test(`SSE sleeps with ${sessionOnly ? "a session-only desktop runner" : "no automation service"}`, async (t) => {
    const app = new Hono()
    const listPendingForRunner = t.mock.fn(async () => [])
    const runnerNotifications = t.mock.fn(async () => [])
    const service = new SessionRunnerService()
    t.mock.method(service, "runnerStanding", async () => "active")
    registerSessionRunnerRoutes(app, {
      service,
      commandStore: { ...databaseRemoteSessionCommandStore, listPendingForRunner },
      automationService: sessionOnly ? { discoverDesktopRunnerWork: async () => [], runnerNotifications } : undefined,
    })

    const now = Date.now()
    const { token, expiresAt } = automationRunnerAuth.issue({
      organizationId,
      ownerMemberId,
      runnerId: "runner-1",
      capabilities: sessionOnly
        ? [REMOTE_SESSION_DESKTOP_RUNNER_CAPABILITY, REMOTE_SESSION_ONLY_RUNNER_CAPABILITY]
        : [REMOTE_SESSION_DESKTOP_RUNNER_CAPABILITY],
    }, "http://localhost:8790")
    let reads = 0
    let slept = false
    // Bound the loop even if the regression prevents sleep and starves timers.
    t.mock.method(Date, "now", () => slept || ++reads > 100 ? expiresAt : now)
    const sleep = t.mock.method(SSEStreamingApi.prototype, "sleep", async (_ms: number) => { slept = true })
    const response = await app.request("/v1/automation-runners/events", {
      headers: {
        Authorization: `Bearer ${token}`,
        ...(sessionOnly ? { "x-openwork-remote-session-push": "1" } : {}),
      },
    })
    assert.equal(response.status, 200)
    assert.match(await response.text(), /event: keepalive/)
    assert.equal(sleep.mock.callCount(), 1)
    const [delay] = sleep.mock.calls[0].arguments
    assert.ok(delay > 0 && delay <= RUNNER_KEEPALIVE_INTERVAL_MS)
    assert.equal(listPendingForRunner.mock.callCount(), sessionOnly ? 1 : 0)
    assert.equal(runnerNotifications.mock.callCount(), 0)
  })
}

test("desktop claim wakes the runner only after commit, not on rollback, duplicate, or overlap", async (t) => {
  const at = Date.now() + 120_000
  const created = await den.as(owner, orgId)("POST", "/v1/automations", {
    name: "Runner wake regression",
    schedule: { kind: "once", at, timezone: "UTC" },
    instructions: "Prepare a report.",
    model: AUTOMATION_FREE_MODEL,
  })
  assert.equal(created.status, 201, summary(created))
  const { automation, revision } = automationDetailSchema.parse(created.body)
  assert.equal(revision.executionTarget, "desktop")
  const claim = {
    automation, revision, scheduledFor: at, now: at, leaseOwner: "scheduler-test", leaseMs: 60_000,
    trigger: "scheduled" as const,
  }
  const notifications = () => automationRepository.listRunnerNotifications({ organizationId, ownerMemberId, after: 0, limit: 100 })
  const wakes: Array<"before commit" | "after commit"> = []
  let committed = false
  t.after(onAutomationRunnerNotification(organizationId, ownerMemberId, () => {
    wakes.push(committed ? "after commit" : "before commit")
  }))
  let rollback = true
  const transaction = db.transaction.bind(db)
  t.mock.method(db, "transaction", async (run: Parameters<typeof db.transaction>[0]) => {
    committed = false
    const result = await transaction(async (tx) => {
      const claimed = await run(tx)
      if (rollback) throw new Error("test rollback")
      return claimed
    })
    committed = true
    return result
  })

  await assert.rejects(automationRepository.claim(claim), /test rollback/)
  assert.deepEqual(wakes, [])
  assert.deepEqual(await notifications(), [])

  rollback = false
  const queued = await automationRepository.claim(claim)
  assert.equal(queued.kind, "claimed")
  assert.deepEqual(wakes, ["after commit"])
  assert.deepEqual((await notifications()).map((row) => row.run_id), [queued.run.id])

  assert.equal((await automationRepository.claim(claim)).kind, "duplicate")
  assert.equal((await automationRepository.claim({ ...claim, scheduledFor: at + 1 })).kind, "overlap")
  assert.deepEqual(wakes, ["after commit"])
  assert.deepEqual((await notifications()).map((row) => row.run_id), [queued.run.id])
})

function enableMemoryCache() {
  const store = new Map<string, string>()
  const restore = setCacheDependenciesForTest({
    redis: {
      status: "ready",
      get: async (key) => store.get(key) ?? null,
      set: async (key, value) => { store.set(key, value); return "OK" },
      del: async (...keys) => keys.reduce((removed, key) => removed + Number(store.delete(key)), 0),
    },
  })
  return { store, restore }
}

test("direct organization settings writes invalidate the cached organization", async (t) => {
  const { store, restore } = enableMemoryCache()
  t.after(restore)
  const context = () => getOrganizationContextForUser({ organizationId, userId: normalizeDenTypeId("user", owner.userId) })
  const before = await context()
  assert.equal(before?.organization.name, "Regression Workspace")
  assert.ok([...store.values()].some((value) => value.includes("Regression Workspace")), "organization record was cached")

  const updated = await updateOrganizationSettings({ organizationId, name: "Renamed Workspace", brandAppName: "Workspace Desktop" })
  assert.equal(updated?.name, "Renamed Workspace")
  const afterWrite = await context()
  assert.equal(afterWrite?.organization.name, "Renamed Workspace")
  assert.equal(readOrganizationMetadata(afterWrite?.organization.metadata).brandAppName, "Workspace Desktop")
})

test("member Web toggle invalidates the member list and exact membership cache entry", async (t) => {
  const member = await den.newMember(owner, orgId, "Regression Member")
  const userId = normalizeDenTypeId("user", member.userId)
  const { store, restore } = enableMemoryCache()
  t.after(restore)

  const before = await cache.org.membership({ organizationId, userId })
  assert.equal(typeof before?.openworkWeb, "boolean")
  const membershipKey = [...store.keys()].find((key) => key.endsWith(`:member:${organizationId}:${userId}`))
  assert.ok(membershipKey, "target membership was cached")
  await cache.org.members(organizationId)
  const listKey = [...store.keys()].find((key) => key.endsWith(`:members:${organizationId}`))
  assert.ok(listKey, "member list was cached")

  const enabled = !before?.openworkWeb
  const response = await den.as(owner, orgId)("POST", `/v1/members/${member.memberId}/openwork-web`, { enabled })
  assert.equal(response.status, 200, summary(response))
  assert.equal(store.has(membershipKey), false)
  assert.equal(store.has(listKey), false)
  const afterWrite = await getOrganizationContextForUser({ organizationId, userId })
  assert.equal(afterWrite?.currentMember.openworkWeb, enabled)
})
