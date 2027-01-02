import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import { test } from "node:test"
import { eq } from "@openwork-ee/den-db/drizzle"
import * as schema from "@openwork-ee/den-db/schema"
import { bootDen } from "./harness.js"
import { extensionDigest, extensionRelease, sha256 } from "@openwork/types/extensions"
import { workspaceResult } from "@openwork/types/extension-workspace"

test("each committed change survives a failed wake, rollback emits nothing and a restart flushes the latest notice", async t => {
  const den = await bootDen({ env: { DEN_DEPLOYMENT: "cloud",
    OPENWORK_WORKSPACE_ROOM_URL: "http://127.0.0.1:1", OPENWORK_WORKSPACE_ROOM_KEY: randomBytes(32).toString("hex"),
  } })
  t.after(() => den.close())
  const { owner, orgId } = await den.createOrg(await den.signUp("Host"), "Team")
  const api = den.as(owner, orgId)
  assert.equal((await den.setFeature(orgId, "openworkModules", true)).status, 200)
  const code = "export default () => ({features:{}})"
  const release = extensionRelease.parse({
    id: "decisions", name: "Decisions", version: "1.0.0", format: 1, permissions: [], requiredPermissions: [],
    workspacePermissions: ["workspace.read", "workspace.write"], client: { abi: 1, code, sha256: await sha256(code) },
  })
  const approvedDigest = await extensionDigest(release)
  const root = "/v1/org/extensions"
  const install = await api("PUT", root, {
    organizationId: orgId, expectedRevision: 0, id: release.id, approvedDigest, release, audience: { mode: "everyone" },
  })
  assert.equal(install.status, 200)
  const url = root + "/" + release.id + "/1/" + approvedDigest + "/workspaces"
  const workspaceId = crypto.randomUUID()
  const memberId = owner.memberId
  const write = (operation: object) => api("POST", url, { memberId, operation: { ...operation, workspaceId } })
  assert.equal((await write({ op: "create", name: "Hiring" })).status, 200)
  const notices = schema.ExtensionWorkspaceNoticeTable
  assert.ok(notices, "missing durable wake table")
  const { db } = await import("../../src/db.js")
  const { enqueueWake, drainWakes, stopWakes } = await import("../../src/modules/workspace-wakes.js")
  t.after(stopWakes)
  await stopWakes()
  const list = () => db.select().from(notices).where(eq(notices.workspaceId, workspaceId))
  const [created] = await list()
  assert.ok(created)
  const { organizationId, extensionId } = created
  await assert.rejects(db.transaction(async tx => {
    await enqueueWake(tx, { organizationId, extensionId, workspaceId })
    throw new Error("rollback")
  }), /rollback/)
  assert.deepEqual(await list(), [created])
  const row = { op: "put", id: crypto.randomUUID(), expected: 0, collection: "requests", data: { text: "private" } }
  const saved = await write(row)
  assert.equal(saved.status, 200)
  assert.equal((await write(row)).status, 409)
  const [fresh] = await list()
  assert.notEqual(fresh.version, created.version)
  assert.ok(fresh.refreshIndex)
  assert.equal(JSON.stringify(fresh).includes("private"), false)
  const read = async () => workspaceResult.parse((await api("POST", url + "/read", {
    memberId, operation: { op: "sync", workspaceId, present: false },
  })).body)
  const state = await read()
  assert.ok(state.kind === "sync" && state.snapshot?.rows.length === 1)
  await assert.rejects(drainWakes(async () => { throw new Error("offline") }), /offline/)
  assert.deepEqual(await list(), [fresh])
  const received: string[] = []
  await drainWakes(async scope => {
    if (scope.workspaceId === workspaceId && !received.length) {
      received.push(scope.version)
      assert.equal((await write({ ...row, expected: 2, data: { text: "next" } })).status, 200)
    }
  })
  const [newer] = await list()
  assert.deepEqual(received, [fresh.version])
  assert.ok(newer && newer.version !== fresh.version)
  await drainWakes(async () => {})
  assert.deepEqual(await list(), [])
  const latest = await read()
  assert.ok(latest.kind === "sync" && latest.snapshot?.rows[0].data.text === "next")

  const stalled = Array.from({ length: 16 }, () => ({
    organizationId, extensionId, workspaceId: crypto.randomUUID(), version: crypto.randomUUID(),
    queuedAt: new Date(Date.now() - 10_000),
  }))
  await db.insert(notices).values(stalled)
  await db.transaction(tx => enqueueWake(tx, { organizationId, extensionId, workspaceId }))
  let delivered = 0
  const selective = async (notice: typeof created) => {
    if (notice.workspaceId !== workspaceId) throw new Error("room unavailable")
    delivered++
  }
  await assert.rejects(drainWakes(selective), /room unavailable/)
  assert.equal(delivered, 0)
  await assert.rejects(drainWakes(selective), /room unavailable/)
  assert.equal(delivered, 1, "a batch of unavailable rooms must not starve other workspaces")
  assert.deepEqual(await list(), [])
  assert.equal((await db.select().from(notices)).length, stalled.length)
  await drainWakes(async () => {})
  assert.deepEqual(await db.select().from(notices), [])

  const { purgeOrganizationHistory } = await import("../../src/routes/org/delete-organization-purge.js")
  await db.transaction(tx => enqueueWake(tx, { organizationId, extensionId, workspaceId }))
  await purgeOrganizationHistory(organizationId)
  assert.deepEqual(await list(), [], "a purged organization retains no individual workspace notices")
  const removals = await db.select().from(notices)
  assert.equal(removals.length, 1)
  assert.equal(removals[0].workspaceId, "")
  assert.equal(removals[0].extensionId, extensionId)
  assert.equal(removals[0].refreshIndex, true)
  await drainWakes(async () => {})
  assert.deepEqual(await db.select().from(notices), [])
})
