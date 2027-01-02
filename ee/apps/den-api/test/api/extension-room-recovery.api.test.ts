import assert from "node:assert/strict"
import { setTimeout as pause } from "node:timers/promises"
import { test } from "node:test"
import { ExtensionWorkspaceNoticeTable as notices } from "@openwork-ee/den-db/schema"
import { extensionDigest, extensionRelease, sha256 } from "@openwork/types/extensions"
import { workspaceResult } from "@openwork/types/extension-workspace"
import { connect } from "../../realtime/fixture.js"
import { localRooms } from "../../realtime/local.mjs"
import { bootDen } from "./harness.js"
import { replica } from "./workspace-replica.js"

test("another Den process dispatches a dead writer's committed change to the original socket", async t => {
  const rooms = await localRooms()
  const den = await bootDen({ env: { DEN_DEPLOYMENT: "cloud", ...rooms.env } }).catch(async error => {
    await rooms.stop()
    throw error
  })
  const { db } = await import("../../src/db.js")
  const { stopWakes } = await import("../../src/modules/workspace-wakes.js")
  const processes: Awaited<ReturnType<typeof replica>>[] = []
  t.after(async () => {
    await Promise.all(processes.map(child => child.stop()))
    await stopWakes()
    await den.close()
    await rooms.stop()
  })
  const { owner, orgId } = await den.createOrg(await den.signUp("Chair"), "Studio")
  const api = den.as(owner, orgId)
  assert.equal((await den.setFeature(orgId, "openworkModules", true)).status, 200)
  const code = "export default () => ({features:{}})"
  const release = extensionRelease.parse({
    id: "review", name: "Review", version: "1.0.0", format: 1, permissions: [], requiredPermissions: [],
    workspacePermissions: ["workspace.read", "workspace.write"], client: { abi: 1, code, sha256: await sha256(code) },
  })
  const approvedDigest = await extensionDigest(release)
  const root = "/v1/org/extensions"
  assert.equal((await api("PUT", root, {
    organizationId: orgId, expectedRevision: 0, id: release.id, approvedDigest, release, audience: { mode: "everyone" },
  })).status, 200)
  const path = root + "/" + release.id + "/1/" + approvedDigest + "/workspaces"
  const workspaceId = crypto.randomUUID()
  const memberId = owner.memberId
  const pending = () => db.select({ version: notices.version }).from(notices)
  async function empty() {
    for (let i = 0; i < 100 && (await pending()).length; i++) await pause(25)
    assert.deepEqual(await pending(), [])
  }
  assert.equal((await api("POST", path, { memberId, operation: { op: "create", name: "Notes", workspaceId } })).status, 200)
  await empty()
  await stopWakes()
  async function read(challenge?: string) {
    const call = await api("POST", path + "/read", {
      memberId, operation: { op: "sync", workspaceId, present: false }, live: { v: 1, challenge },
    })
    assert.equal(call.status, 200)
    const result = workspaceResult.parse(call.body)
    assert.ok(result.kind === "sync" && result.live && result.snapshot)
    return { session: result.live, snapshot: result.snapshot }
  }
  const client = await connect((await read()).session)
  try {
    const initial = await read(await client.next())
    client.ack(initial.session.proof)
    assert.deepEqual(initial.snapshot.rows, [])
    // Disable just the dispatch loop so the process can be killed deterministically
    // in the gap between its successful commit and the first control request.
    const writer = await replica(true)
    processes.push(writer)
    const id = crypto.randomUUID()
    const saved = await writer.post(owner, orgId, path, { memberId, operation: {
      op: "put", workspaceId, id, expected: 0, collection: "notes", data: { text: "Saved before restart" },
    } })
    assert.equal(saved.status, 200)
    await writer.stop()
    assert.equal((await pending()).length, 1)
    assert.equal(client.frames.length, 0)
    processes.push(await replica())
    const latest = await read(await client.next())
    client.ack(latest.session.proof)
    assert.equal(latest.snapshot.revision, 2)
    assert.deepEqual(latest.snapshot.rows.map(row => [row.id, row.data.text]), [[id, "Saved before restart"]])
    await empty()
    assert.equal(client.socket.readyState, WebSocket.OPEN)
    assert.equal(client.count(), 2)
  } finally {
    client.close()
  }
})
