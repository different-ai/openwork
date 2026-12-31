import assert from "node:assert/strict"
import { after, test } from "node:test"
import { CloudRuntimeError, type WakeInput } from "@openwork-ee/cloud-runtime/orchestrator"
import { createDenTypeId } from "@openwork-ee/utils/typeid"

process.env.OPENWORK_DEV_MODE = "1"
process.env.DB_MODE = "mysql"
process.env.DATABASE_URL = "mysql://test:test@127.0.0.1:1/chat_sandbox_wake_test"
process.env.BETTER_AUTH_URL = "http://unit.test"
process.env.BETTER_AUTH_SECRET = "synthetic-chat-sandbox-wake-test-secret"
process.env.DEN_DB_ENCRYPTION_KEY = "synthetic-chat-sandbox-wake-test-key"
const { recoverClaimedCloudWorker, wakeCloudWorker } = await import("../src/workers/cloud-lifecycle.js")
const { client, readClient } = await import("../src/db.js")
after(async () => {
  if (readClient && readClient !== client && "getConnection" in readClient) await readClient.end()
  if ("getConnection" in client) await client.end()
})

const existingInstance = {
  sandbox: { providerId: "test", ref: { sandboxId: "original" } },
  storage: { workspaceVolumeId: "workspace", dataVolumeId: "data" },
}

for (const [initial, recover] of [["stopped", wakeCloudWorker], ["provisioning", recoverClaimedCloudWorker]] as const) {
  test(`a chat wake from ${initial} never replaces a missing sandbox or overwrites a newer status`, async () => {
    const workerId = createDenTypeId("worker")
    let status: "stopped" | "provisioning" | "healthy" = initial
    const updates: string[] = []
    let replacements = 0
    let selected: WakeInput["existingInstance"]
    await recover(workerId, {
      existingInstance,
      store: {
        async getWorker() {
          return { id: workerId, name: "Existing", status, updated_at: new Date(), last_active_at: null }
        },
        async getActiveTokens() {
          return (["host", "client", "activity"] as const).map(scope => ({
            id: createDenTypeId("workerToken"), worker_id: workerId, scope, token: `test-${scope}`,
            created_at: new Date(), revoked_at: null,
          }))
        },
        async reserveWake() { status = "provisioning"; return true },
        async updateWorkerStatus(update) {
          updates.push(`${update.onlyWhenStatus} -> ${update.status}`)
          if (status === update.onlyWhenStatus) throw new Error("Unexpected status change")
        },
        async listIdleWorkers() { return [] },
        async reserveIdleStop() { return false },
        async reserveStop() { return false },
        async touchProvisioningWorker() {},
      },
      async wakeWorker(input) {
        selected = input.existingInstance
        status = "healthy"
        throw new CloudRuntimeError("instance_missing", "Selected sandbox is missing")
      },
      async provisionWorker() {
        replacements++
        throw new Error("Unexpected replacement")
      },
    })
    assert.equal(replacements, 0)
    assert.deepEqual(selected, existingInstance)
    assert.deepEqual(updates, ["provisioning -> failed"])
    assert.equal(status, "healthy")
  })
}
