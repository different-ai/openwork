import { deepEqual, equal, notEqual } from "node:assert/strict"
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
  return { fake, specs, store, runtime }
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
