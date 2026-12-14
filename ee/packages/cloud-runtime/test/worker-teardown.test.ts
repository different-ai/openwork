import { deepEqual, equal, ok } from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { test } from "node:test"
import { createFakeProvider } from "@openwork/sandbox/testing"
import { createCloudRuntimeOrchestrator, type CloudRuntimeOrchestratorConfig } from "../src/orchestrator/orchestrator.js"
import { createInMemoryRuntimeInstanceStore } from "../src/testing/in-memory-store.js"

const config: CloudRuntimeOrchestratorConfig = {
  instanceNamePrefix: "teardown", sharedVolumeName: "test-data", workspaceMountPath: "/workspace", dataMountPath: "/persist",
  runtimeWorkspacePath: "/tmp/workspace", runtimeDataPath: "/tmp/data", sidecarDir: "/tmp/sidecars", checkpointIntervalSeconds: 60, checkpointKeep: 2,
  port: 8787, publicEndpoint: false, lifecycle: {}, resources: { cpu: 2, memoryGb: 4, diskGb: 8 },
  endpointTtlSeconds: 3600, endpointRefreshLeadMs: 60_000, createTimeoutMs: 1000, stopTimeoutMs: 1000, destroyTimeoutMs: 1000,
  healthcheckTimeoutMs: 1000, pollIntervalMs: 1, activityHeartbeatUrl: () => "https://example.com/activity",
  bootstrap: { imageDescription: "test image", rebuildHint: "rebuild" },
}
const input = { workerId: "test-worker", name: "Test worker", hostToken: "test-host", clientToken: "test-client", activityToken: "test-activity" }
const healthyFetch = async () => new Response("ok")

test("deprovision sweeps a failed replacement even when the worker has a runtime record", async () => {
  let attempt: "provision" | "recycle" | "deprovision" = "provision"
  let oldId: string | undefined
  let replacementId: string | undefined
  let failCleanup = true
  const fake = createFakeProvider({
    onExec({ spec }) {
      return { exitCode: spec.sessionId?.startsWith("openwork-restore-verify-") ? 1 : 0 }
    },
    onOperation(operation) {
      if (operation.name === "destroy" && operation.sandboxId === replacementId && failCleanup) {
        failCleanup = false
        throw new Error("replacement cleanup temporarily unavailable")
      }
    },
  })
  const memory = createInMemoryRuntimeInstanceStore()
  const trace: Array<{ action?: string; state: { live: string[]; record: string; listed?: string[] } }> = []
  const symbol = (id: string | undefined) => id && id === oldId ? "old" : id && id === replacementId ? "replacement" : "none"
  function recordStep(action?: string, listed?: string[]) {
    trace.push({ action, state: {
      live: fake.fake.sandboxes().filter(instance => instance.state !== "missing")
        .map(instance => symbol(instance.id)).filter(id => id !== "none"),
      record: symbol(memory.records.get(input.workerId)?.sandbox.ref.sandboxId),
      listed,
    } })
  }
  const provider: typeof fake = {
    ...fake,
    currentImage() {
      const version = attempt === "provision" ? "old-test-image" : "new-test-image"
      return { id: version, version }
    },
    async create(spec, options) {
      const handle = await fake.create(spec, options)
      if (attempt === "provision") {
        oldId = handle.ref.ref.sandboxId
        recordStep("provisionCreate")
      } else {
        replacementId = handle.ref.ref.sandboxId
        recordStep("recycleCreate")
      }
      return handle
    },
    async list(query) {
      const handles = await fake.list(query)
      if (attempt === "deprovision") recordStep("deprovisionList", handles.map(handle => symbol(handle.ref.ref.sandboxId)))
      return handles
    },
    async destroy(handle, options) {
      try {
        await fake.destroy(handle, options)
      } finally {
        if (attempt === "recycle") recordStep("recycleCleanup")
        else if (attempt === "deprovision") {
          if (handle.ref.ref.sandboxId === oldId) recordStep("deprovisionDestroyRecorded")
          else recordStep("deprovisionDestroyOrphan", [])
        }
      }
    },
  }
  const store: typeof memory = {
    ...memory,
    async get(workerId) {
      const row = await memory.get(workerId)
      if (attempt === "deprovision") recordStep("deprovisionGet")
      return row
    },
    async upsert(row) {
      await memory.upsert(row)
      recordStep(attempt === "provision" ? "provisionPersist" : "recycleWakeExisting")
    },
  }
  const runtime = createCloudRuntimeOrchestrator({ provider, store, config, fetch: healthyFetch, logger: { warn() {} } })
  const unrelated = fake.fake.seed({ idempotencyKey: "someone-else", state: "running", labels: {
    "openwork.den.provider": provider.id,
    "openwork.den.worker-id": "another-worker",
  } })
  const live = () => fake.fake.sandboxes().filter(instance => instance.id !== unrelated.id && instance.state !== "missing").map(instance => instance.id)
  recordStep()
  await runtime.provision(input)
  await runtime.stop(input.workerId)
  fake.fake.writeVolumeFile(config.sharedVolumeName, `workers/${input.workerId}/data/checkpoints/ckpt-test.tar`)
  memory.imageVersions.set(input.workerId, "old-test-image")
  attempt = "recycle"
  equal((await runtime.wake(input)).status, "healthy")
  ok(oldId)
  ok(replacementId)
  deepEqual(live(), [oldId, replacementId])
  equal(memory.records.get(input.workerId)?.sandbox.ref.sandboxId, oldId)
  attempt = "deprovision"
  await runtime.deprovision(input.workerId)
  recordStep("deprovisionComplete")
  if (process.env.WORKER_TEARDOWN_TRACE) {
    writeFileSync(process.env.WORKER_TEARDOWN_TRACE, trace.map(step => JSON.stringify(step)).join("\n") + "\n")
  }
  deepEqual(live(), [])
  equal(unrelated.state, "running")
})

test("deprovision erases worker data if the recorded sandbox was destroyed but the sweep fails", async () => {
  let failList = false
  const warnings: string[] = []
  const provider = createFakeProvider({ onOperation(operation) {
    if (failList && operation.name === "list") throw new Error("list unavailable")
  } })
  const store = createInMemoryRuntimeInstanceStore()
  const runtime = createCloudRuntimeOrchestrator({ provider, store, config, fetch: healthyFetch, logger: { warn(message) { warnings.push(message) } } })
  await runtime.provision(input)
  const file = `workers/${input.workerId}/data/file.txt`
  provider.fake.writeVolumeFile(config.sharedVolumeName, file)
  failList = true
  await runtime.deprovision(input.workerId)
  equal(provider.fake.volumeFiles(config.sharedVolumeName).has(file), false)
  equal(provider.fake.sandboxes().filter(instance => instance.state !== "missing").length, 0)
  deepEqual(warnings, ["failed to list additional worker instances"])
})
