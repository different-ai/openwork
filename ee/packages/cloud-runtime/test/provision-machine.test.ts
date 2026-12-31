import { deepEqual, equal, notEqual, ok, rejects } from "node:assert/strict"
import { test } from "node:test"
import type { SandboxSpec } from "@openwork/sandbox"
import { createFakeProvider } from "@openwork/sandbox/testing"
import { createCloudRuntimeOrchestrator, type CloudRuntimeOrchestratorConfig } from "../src/orchestrator/orchestrator.js"
import { createInMemoryRuntimeInstanceStore } from "../src/testing/in-memory-store.js"

const config: CloudRuntimeOrchestratorConfig = {
  instanceNamePrefix: "sizes", sharedVolumeName: "test-data", workspaceMountPath: "/workspace", dataMountPath: "/persist",
  runtimeWorkspacePath: "/tmp/workspace", runtimeDataPath: "/tmp/data", sidecarDir: "/tmp/sidecars", checkpointIntervalSeconds: 60, checkpointKeep: 2,
  port: 8787, publicEndpoint: false, lifecycle: {}, resources: { cpu: 2, memoryGb: 4, diskGb: 8 },
  endpointTtlSeconds: 3600, endpointRefreshLeadMs: 60_000, createTimeoutMs: 1000, stopTimeoutMs: 1000, destroyTimeoutMs: 1000,
  healthcheckTimeoutMs: 1000, pollIntervalMs: 1, activityHeartbeatUrl: () => "https://example.com/activity",
  bootstrap: { imageDescription: "test image", rebuildHint: "rebuild" },
}
const tokens = { hostToken: "test-host", clientToken: "test-client", activityToken: "test-activity" }
const healthyFetch = async () => new Response("ok")

function setup(image: { id: string; version: string } | null = { id: "default-image", version: "default-v1" }) {
  const fake = createFakeProvider({ image })
  const specs: SandboxSpec[] = []
  const provider: typeof fake = {
    ...fake,
    async create(spec, options) {
      specs.push(spec)
      return fake.create(spec, options)
    },
  }
  const store = createInMemoryRuntimeInstanceStore()
  const runtime = createCloudRuntimeOrchestrator({ provider, store, config, fetch: healthyFetch, logger: { warn() {} } })
  return { fake, provider, specs, store, runtime }
}

test("a computer with no machine is created on the deployment image and resources", async () => {
  const { specs, runtime } = setup()
  const result = await runtime.provision({ workerId: "worker-default", name: "Default", ...tokens })
  equal(specs.length, 1)
  deepEqual(specs[0]?.image, { id: "default-image", version: "default-v1" })
  deepEqual(specs[0]?.resources, { cpu: 2, memoryGb: 4, diskGb: 8 })
  equal(result.imageVersion, "default-v1")
})

test("a sized computer is created on the image and resources of its size", async () => {
  const { specs, runtime } = setup()
  const machine = { image: { id: "large-image", version: "large-v1" }, resources: { cpu: 8, memoryGb: 16, diskGb: 40 } }
  const result = await runtime.provision({ workerId: "worker-large", name: "Large", ...tokens, machine })
  equal(specs.length, 1)
  deepEqual(specs[0]?.image, machine.image)
  deepEqual(specs[0]?.resources, machine.resources)
  equal(result.imageVersion, "large-v1")

  const plain = setup()
  await plain.runtime.provision({ workerId: "worker-large", name: "Large", ...tokens })
  notEqual(specs[0]?.idempotencyKey, plain.specs[0]?.idempotencyKey)
})

test("a size given as resources only is created with those resources and no image", async () => {
  const { specs, runtime } = setup(null)
  const machine = { resources: { cpu: 1, memoryGb: 2, diskGb: 4 } }
  const result = await runtime.provision({ workerId: "worker-small", name: "Small", ...tokens, machine })
  equal(specs[0]?.image, null)
  deepEqual(specs[0]?.resources, machine.resources)
  equal(result.imageVersion, null)
})

test("a stopped sized computer is not replaced by the deployment image when it wakes", async () => {
  const { specs, store, runtime } = setup()
  const machine = { image: { id: "large-image", version: "large-v1" }, resources: { cpu: 8, memoryGb: 16, diskGb: 40 } }
  const input = { workerId: "worker-wake", name: "Wake", ...tokens, machine }
  await runtime.provision(input)
  store.imageVersions.set(input.workerId, "large-v1")
  await runtime.stop(input.workerId)
  const woken = await runtime.wake(input)
  equal(specs.length, 1)
  equal(woken.imageVersion, "large-v1")
})

test("a stopped sized computer is replaced on its own size when that size has a newer image", async () => {
  const { fake, specs, store, runtime } = setup()
  const first = { image: { id: "large-image-1", version: "large-v1" }, resources: { cpu: 8, memoryGb: 16, diskGb: 40 } }
  const input = { workerId: "worker-recycle", name: "Recycle", ...tokens, machine: first }
  await runtime.provision(input)
  store.imageVersions.set(input.workerId, "large-v1")
  await runtime.stop(input.workerId)
  fake.fake.writeVolumeFile(config.sharedVolumeName, `workers/${input.workerId}/data/checkpoints/ckpt-test.tar`)
  const next = { image: { id: "large-image-2", version: "large-v2" }, resources: first.resources }
  const woken = await runtime.wake({ ...input, machine: next })
  equal(specs.length, 2)
  deepEqual(specs[1]?.image, next.image)
  deepEqual(specs[1]?.resources, next.resources)
  equal(woken.imageVersion, "large-v2")
})

async function existingComputer(state: "running" | "archived" | "stopped" | "missing") {
  const setupResult = setup()
  const { runtime, fake, store } = setupResult
  const input = { workerId: "worker-existing", name: "Existing", ...tokens }
  await runtime.provision(input)
  const existingInstance = await store.get(input.workerId)
  ok(existingInstance)
  const id = existingInstance.sandbox.ref.sandboxId
  store.imageVersions.set(input.workerId, "older-image")
  fake.fake.writeVolumeFile(config.sharedVolumeName, `workers/${input.workerId}/data/checkpoints/ckpt-test.tar`)
  fake.fake.setState(id, state)
  return { ...setupResult, id, wake: { ...input, existingInstance } }
}

for (const state of ["stopped", "archived", "running"] as const) {
  test(`waking the selected computer preserves its image and storage when ${state}`, async () => {
    const { runtime, fake, store, id, wake } = await existingComputer(state)
    const woken = await runtime.wake(wake)
    equal(woken.imageVersion, "older-image")
    equal(woken.status, "healthy")
    const current = await store.get(wake.workerId)
    deepEqual(current?.sandbox, wake.existingInstance.sandbox)
    deepEqual(current?.storage, wake.existingInstance.storage)
    equal(store.upserts.length, 1)
    equal(fake.fake.count("start", id), state === "running" ? 0 : 1)
    equal(fake.fake.count("stop"), 0)
    equal(fake.fake.count("create"), 1)
    equal(fake.fake.count("destroy"), 0)
  })
}

test("a failed archived start never replaces the selected computer using its checkpoint", async () => {
  const { runtime, fake, provider, store, wake } = await existingComputer("archived")
  provider.start = async () => { throw new Error("archive unavailable") }
  await rejects(runtime.wake(wake), /archive unavailable/)
  deepEqual(await store.get(wake.workerId), wake.existingInstance)
  equal(fake.fake.count("create"), 1)
  equal(fake.fake.count("destroy"), 0)
})

test("a wake cannot overwrite a newer storage binding during an archived start", async () => {
  const { runtime, fake, store, provider, wake } = await existingComputer("archived")
  const storage = { ...wake.existingInstance.storage, workspaceVolumeId: "new-workspace" }
  provider.start = async (handle, options) => {
    await fake.start(handle, options)
    await store.upsert({ ...wake.existingInstance, storage })
  }
  await rejects(runtime.wake(wake), { code: "instance_missing" })
  deepEqual((await store.get(wake.workerId))?.storage, storage)
  equal(fake.fake.count("create"), 1)
  equal(fake.fake.count("destroy"), 0)
})

test("a missing or substituted computer cannot be woken from a stale selection", async () => {
  const { runtime, fake, store, wake } = await existingComputer("missing")
  await rejects(runtime.wake(wake), { code: "instance_missing" })
  const replacement = fake.fake.seed({ idempotencyKey: "replacement", state: "stopped" })
  const sandbox = { ...wake.existingInstance.sandbox, ref: { sandboxId: replacement.id } }
  await store.upsert({ ...wake.existingInstance, sandbox })
  await rejects(runtime.wake(wake), { code: "instance_missing" })
  equal(fake.fake.count("start"), 0)
  equal(fake.fake.count("create"), 1)
  equal(fake.fake.count("destroy"), 0)
})
