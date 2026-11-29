import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { after, test } from "node:test"
import { eq } from "@openwork-ee/den-db/drizzle"
import { RemoteSessionCommandTable } from "@openwork-ee/den-db/schema/remote-session-commands"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen } from "./harness.js"

const den = await bootDen()
after(() => den.close())
const { db } = await import("../../src/db.js")
const { databaseRemoteSessionCommandStore: store } = await import("../../src/remote-sessions/commands.js")
const scope = {
  organizationId: createDenTypeId("organization"),
  ownerMemberId: createDenTypeId("member"),
  createdByUserId: createDenTypeId("user"),
}

test("committed command supports claim recovery, late settlement, and an exact completion replay", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() })
  const command = await store.enqueue({ ...scope, title: "Model trace fixture", ttlMs: 1_500 })
  const commandScope = { ...scope, commandId: command.id }
  const rows = () => db.$primary.select().from(RemoteSessionCommandTable)
    .where(eq(RemoteSessionCommandTable.id, normalizeDenTypeId("remoteSessionCommand", command.id))).limit(1)
  const trace: object[] = []
  async function record(observation: { action?: string; params?: (string | boolean)[] }, state: {
    reply?: "ok" | "conflict"; deadlinePassed?: boolean
  } = {}) {
    const [row] = await rows()
    assert.ok(row)
    trace.push({ ...observation, state: {
      ...state, status: row.status, runner: row.claimed_by_runner_id ?? "none",
      payload: row.result_summary ?? "none",
    } })
    return row
  }
  await record({})
  async function claim(runnerId: string, recoverClaimed: boolean) {
    const now = Date.now()
    trace.push({ action: "BeginClaim", params: [runnerId, recoverClaimed], state: { deadlinePassed: now >= command.expiresAt } })
    const response = await store.claim({ ...commandScope, runnerId, recoverClaimed, computerIds: [], now })
    await record({ action: "Claim", params: [runnerId] }, { reply: response ? "ok" : "conflict" })
    return response
  }
  const claimed = await claim("r1", true)
  assert.ok(claimed)
  assert.equal(await claim("r2", true), null)
  assert.deepEqual(await claim("r1", true), claimed)

  t.mock.timers.setTime(command.expiresAt)
  await record({ action: "PassDeadline" }, { deadlinePassed: Date.now() >= command.expiresAt })
  assert.equal(await claim("r1", true), null)
  assert.equal((await store.get(commandScope))?.status, "expired")
  await record({ action: "RecordExpiry" })

  async function complete(resultSummary: "delivered-a" | "delivered-b", now: number) {
    const response = await store.complete({
      ...commandScope, runnerId: "r1", now, status: "delivered",
      sessionId: "session-fixture", workspaceId: "workspace-fixture", resultSummary,
    })
    const row = await record({ action: "Complete", params: [resultSummary] }, { reply: response ? "ok" : "conflict" })
    return { response, updatedAt: row.updated_at.getTime() }
  }
  const now = Date.now()
  const delivered = await complete("delivered-a", now)
  assert.equal(delivered.response?.status, "delivered")
  assert.equal(delivered.updatedAt, now)
  assert.deepEqual(await complete("delivered-b", now + 1), { response: null, updatedAt: now })
  assert.deepEqual(await complete("delivered-a", now + 2), delivered)

  const traceFile = process.env.OPENWORK_REMOTE_COMMAND_TRACE
  if (traceFile) writeFileSync(traceFile, trace.map((observation) => JSON.stringify(observation)).join("\n") + "\n")
})

test("two concurrent eligible claims produce only one winner", async () => {
  const command = await store.enqueue({ ...scope, title: "Concurrent claim fixture", ttlMs: 60_000 })
  const contenders = ["r1", "r2"]
  const claims = await Promise.all(contenders.map((runnerId) => store.claim({
    ...scope, commandId: command.id, runnerId, recoverClaimed: true, computerIds: [], now: Date.now(),
  })))
  const winners = claims.filter((claim) => claim !== null)
  assert.equal(winners.length, 1)
  assert.equal((await store.get({ ...scope, commandId: command.id }))?.claimedByRunnerId, winners[0]?.claimedByRunnerId)
})
