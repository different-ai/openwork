import assert from "node:assert/strict"
import { after, test } from "node:test"

process.env.DATABASE_URL ??= "mysql://test:test@127.0.0.1:3306/cloud_idle_stop_unit_test"
process.env.BETTER_AUTH_URL ??= "http://unit.test"
process.env.BETTER_AUTH_SECRET ??= "synthetic-cloud-idle-stop-unit-test-secret-0000000"
process.env.DEN_DB_ENCRYPTION_KEY ??= "synthetic-cloud-idle-stop-unit-test-encryption-key"
process.env.OPENWORK_DEV_MODE ??= "1"

const { createDenTypeId } = await import("@openwork-ee/utils/typeid")
const { stopIdleCloudWorkers, wakeCloudWorker, resetIdleStopUnknownCycles } = await import("../src/workers/cloud-lifecycle.js")
const { cloudRuntimeNotReadyLogIntervalMs, resolveCloudRuntimeState, trackCloudRuntimeReadiness } = await import("../src/workers/worker-access.js")
const { client, readClient } = await import("../src/db.js")

// Nothing here reaches the database, but importing it opens a pool that keeps
// the process alive.
after(async () => {
  await Promise.allSettled([client, readClient].map((pool) => pool?.end()))
})

/**
 * The OpenWork Web stop/wake loop: a workspace whose `last_active_at` is old is
 * stopped by the idle-stop loop, woken by the member's next request, and must
 * not be stopped again on the very next cycle.
 */

const NOW = new Date("2026-11-24T22:00:00.000Z")
const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000)

type Status = "provisioning" | "healthy" | "stopped" | "failed"

function fakeWorker(status: Status) {
  const id = createDenTypeId("worker")
  return {
    id,
    name: "Cloud workspace",
    status,
    org_id: createDenTypeId("organization"),
    last_active_at: minutesAgo(90),
    last_heartbeat_at: null,
    updated_at: minutesAgo(1),
  }
}

function fakeStore(worker: ReturnType<typeof fakeWorker>) {
  const updates: Array<{ status: Status; lastActiveAt?: Date }> = []
  const token = (scope: "host" | "client" | "activity") => ({
    id: createDenTypeId("workerToken"), worker_id: worker.id, scope, token: `${scope}-token`, created_at: NOW, revoked_at: null,
  })
  return {
    worker,
    updates,
    store: {
      getWorker: async () => ({ ...worker }),
      getActiveTokens: async () => [token("host"), token("client"), token("activity")],
      listIdleWorkers: async (input: { idleBefore: Date }) =>
        worker.status === "healthy" && (worker.last_active_at ?? worker.updated_at).getTime() < input.idleBefore.getTime() ? [{ ...worker }] : [],
      reserveWake: async () => {
        if (worker.status !== "stopped") return false
        worker.status = "provisioning"
        return true
      },
      reserveStop: async () => {
        if (worker.status !== "healthy") return false
        worker.status = "provisioning"
        return true
      },
      reserveIdleStop: async (input: { idleBefore: Date }) => {
        if (worker.status !== "healthy" || (worker.last_active_at ?? worker.updated_at).getTime() >= input.idleBefore.getTime()) return false
        worker.status = "provisioning"
        return true
      },
      updateWorkerStatus: async (input: { status: Status; lastActiveAt?: Date; onlyWhenStatus?: Status }) => {
        if (input.onlyWhenStatus && worker.status !== input.onlyWhenStatus) return
        worker.status = input.status
        if (input.lastActiveAt) worker.last_active_at = input.lastActiveAt
        updates.push({ status: input.status, ...(input.lastActiveAt ? { lastActiveAt: input.lastActiveAt } : {}) })
      },
      touchProvisioningWorker: async () => undefined,
    },
  }
}

const idleProbe = (connectedClients: number) => async () => ({
  verdict: "idle" as const, reason: "idle" as const, alive: true, busySessions: 0, waitingRequests: 0, connectedClients,
})

function idleStopOptions(store: ReturnType<typeof fakeStore>["store"], extra: { connectedClients?: number; keepWhileConnected?: boolean } = {}) {
  let stops = 0
  return {
    stops: () => stops,
    options: {
      store,
      provisionerMode: "daytona" as const,
      idleBefore: minutesAgo(30),
      stopWorker: async () => { stops += 1; return { status: "stopped" as const } },
      flushWorker: async () => true,
      resolveInstance: async () => ({ url: "https://sandbox.invalid", hostToken: "host-token" }),
      probeActivity: idleProbe(extra.connectedClients ?? 0),
      hasActiveAutomationRun: async () => false,
      keepWhileConnected: async () => extra.keepWhileConnected ?? false,
    },
  }
}

test("a workspace woken after an idle stop is not stopped again on the next cycle", async () => {
  resetIdleStopUnknownCycles()
  const fake = fakeStore(fakeWorker("healthy"))
  const first = idleStopOptions(fake.store)

  assert.deepEqual(await stopIdleCloudWorkers(first.options), { checked: 1, stopped: 1 })
  assert.equal(fake.worker.status, "stopped")

  // The member's next request wakes it.
  await wakeCloudWorker(fake.worker.id, {
    store: fake.store,
    now: () => NOW,
    wakeWorker: async () => ({ provider: "daytona", url: "https://sandbox.invalid", status: "healthy" as const, imageVersion: "v1" }),
    materializeProviders: async () => ({ ok: true as const }),
    deadlineMs: 5_000,
    heartbeatIntervalMs: 60_000,
  })
  assert.equal(fake.worker.status, "healthy")
  assert.equal(fake.worker.last_active_at.toISOString(), NOW.toISOString(), "the wake counts as activity")

  // The next idle-stop cycle leaves it running.
  const second = idleStopOptions(fake.store)
  assert.deepEqual(await stopIdleCloudWorkers(second.options), { checked: 0, stopped: 0 })
  assert.equal(second.stops(), 0)
  assert.equal(fake.worker.status, "healthy")
})

test("with keepConnectedCloudWorkspacesAwake, an idle stop leaves a workspace with a connected browser running", async () => {
  resetIdleStopUnknownCycles()
  const fake = fakeStore(fakeWorker("healthy"))
  const run = idleStopOptions(fake.store, { connectedClients: 1, keepWhileConnected: true })
  assert.deepEqual(await stopIdleCloudWorkers(run.options), { checked: 1, stopped: 0 })
  assert.equal(run.stops(), 0)
  assert.equal(fake.worker.status, "healthy")
})

test("without the feature, a connected browser does not change the idle verdict", async () => {
  resetIdleStopUnknownCycles()
  const fake = fakeStore(fakeWorker("healthy"))
  const run = idleStopOptions(fake.store, { connectedClients: 1, keepWhileConnected: false })
  assert.deepEqual(await stopIdleCloudWorkers(run.options), { checked: 1, stopped: 1 })
})

test("with the feature on, a workspace nobody has open is still stopped when idle", async () => {
  resetIdleStopUnknownCycles()
  const fake = fakeStore(fakeWorker("healthy"))
  const run = idleStopOptions(fake.store, { connectedClients: 0, keepWhileConnected: true })
  assert.deepEqual(await stopIdleCloudWorkers(run.options), { checked: 1, stopped: 1 })
})

test("a worker another operation holds answers waking with the reason worker_busy", async () => {
  const worker = fakeWorker("provisioning")
  const state = await resolveCloudRuntimeState({ worker, organizationId: worker.org_id }, {
    refreshSignedPreview: async () => null,
    getSandboxRecord: async () => ({ workerId: worker.id, endpointUrl: "https://sandbox.invalid", endpointExpiresAt: new Date(NOW.getTime() + 60_000) }),
    inspectSandbox: async () => null,
    probeSignedPreview: async () => true,
    startWake: () => undefined,
    startRecovery: () => undefined,
    store: {
      getActiveTokens: async () => [],
      markHealthyWorkerFailed: async () => undefined,
      claimFailedWorker: async () => false,
      claimRecycleWorker: async () => false,
    },
    now: () => NOW.getTime(),
  })
  assert.deepEqual(state, { status: "waking", url: null, reason: "worker_busy" })
})

test("a waking workspace logs each change of state at once, and an unchanged state at most every 5 seconds, however often the gateway asks", () => {
  const seen: Parameters<typeof trackCloudRuntimeReadiness>[0] = new Map()
  const worker = fakeWorker("stopped")
  const start = NOW.getTime()
  const busyLookupsMs = Array.from({ length: 150 }, (_, i) => 400 + i * 600)
  const lookups: Array<[number, string | null]> = [
    [0, "stopped|waking|stopped|"],
    ...busyLookupsMs.map((offsetMs): [number, string | null] => [offsetMs, "provisioning|waking|worker_busy|"]),
    [93_000, null],
    [93_500, null],
  ]
  const logged = lookups
    .map(([offsetMs, key]) => trackCloudRuntimeReadiness(seen, worker.id, key, start + offsetMs))
    .filter((change) => change !== null)

  assert.deepEqual(logged.slice(0, 2), [
    { kind: "not_ready_changed", notReadyMs: 0 },
    { kind: "not_ready_changed", notReadyMs: 400 },
  ])
  assert.deepEqual(logged.at(-1), { kind: "ready_after_wait", notReadyMs: 93_000 })
  const repeats = logged.slice(2, -1)
  assert.ok(repeats.every((change) => change.kind === "not_ready_still"))
  const loggedAtMs = [400, ...repeats.map((change) => change.notReadyMs)]
  for (let i = 1; i < loggedAtMs.length; i += 1) {
    assert.ok(loggedAtMs[i] - loggedAtMs[i - 1] >= cloudRuntimeNotReadyLogIntervalMs, "an unchanged state is not logged again within 5 seconds")
    assert.ok(loggedAtMs[i] - loggedAtMs[i - 1] < cloudRuntimeNotReadyLogIntervalMs + 600, "an unchanged state is logged again at the first lookup after 5 seconds")
  }
  assert.equal(logged.length, 19, "152 lookups during a 93-second wake produce 19 lines")
  assert.equal(seen.size, 0, "a ready workspace forgets its wait, so the next stop is logged at once")
})
