import assert from "node:assert/strict"
import { once } from "node:events"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { serve } from "@hono/node-server"
import { actionFor, createProvider, protocol, reviewDescriptor } from "@openwork/module-host/backend"
import { workspace } from "@openwork/module-host/server"
import { extensionDigest, extensionRelease, sha256 } from "@openwork/types/extensions"
import { workspaceEndpoint, workspaceOperation, workspaceResult } from "@openwork/types/extension-workspace"
import { bootDen, summary, type Member } from "./harness.js"

test("provider uses the member's workspace and loses access before a pending write commits", async t => {
  const dir = await mkdtemp(join(tmpdir(), "workspace-provider-"))
  const file = join(dir, "bindings.json")
  t.after(() => rm(dir, { recursive: true, force: true }))
  const den = await bootDen({ env: { DEN_DEPLOYMENT: "cloud", DEN_EXTENSION_BINDINGS_FILE: file } })
  t.after(() => den.close())
  const { orgId, owner } = await den.createOrg(await den.signUp("Owner"), "Test team")
  const editor = await den.newMember(owner, orgId, "Writer")
  const viewer = await den.newMember(owner, orgId, "Reader")
  const id = "shared-notes", workspaceId = crypto.randomUUID(), token = crypto.randomUUID()
  const descriptor = { protocol, id, revision: "1", functions: ["save", "check"].map(name => ({
    name, description: "Save a note", tool: false, permissions: [],
    input: { type: "object", properties: { workspaceId: { type: "string" } }, required: ["workspaceId"], additionalProperties: false },
    output: { type: "string" },
  })) }
  const code = "export default () => ({features:{}})"
  const release = extensionRelease.parse({
    format: 1, id, name: "Notes", version: "1.0.0", requiredPermissions: [], permissions: [],
    workspacePermissions: ["workspace.read", "workspace.write", "workspace.share"],
    client: { abi: 1, code, sha256: await sha256(code) }, backend: { binding: "notes", descriptor },
  })
  const digest = await extensionDigest(release)
  let calls = 0, revoke: (() => Promise<void>) | undefined
  const provider = createProvider({ organizationId: orgId, descriptor, token, functions: {
    check(input, ctx) {
      const room = ctx.workspace.open(String(input.workspaceId))
      assert.ok(room.can(["data", "notes"], "create"))
      assert.equal(room.can(["data", "notes"], "read"), false)
      const notes = room.collection("notes")
      assert.throws(() => notes.list())
      assert.throws(() => notes.create({ text: "not allowed" }))
      return "ok"
    },
    async save(input, ctx) {
      calls++
      assert.equal(ctx.actor.memberId, editor.memberId)
      const room = workspace.open(String(input.workspaceId))
      assert.equal(room.can(["data", "notes"], "create"), true)
      assert.throws(() => ctx.workspace.open(crypto.randomUUID()))
      assert.throws(() => room.collection("private"))
      const notes = room.collection("notes")
      const [row] = notes.list()
      await revoke?.()
      const result = row ? notes.update(row, { text: "updated" }) : notes.create({ text: "first" })
      assert.throws(() => notes.create({ text: "extra" }))
      return result
    },
  } })
  const server = serve({ hostname: "127.0.0.1", port: 0, fetch: provider.fetch })
  await once(server, "listening")
  t.after(() => { provider.close(); server.close() })
  const address = server.address()
  assert.ok(address && typeof address !== "string")
  await writeFile(file, JSON.stringify([{
    organizationId: orgId, extensionId: id, binding: "notes", origin: `http://127.0.0.1:${address.port}`,
    functions: ["save", "check"], token, descriptorDigest: reviewDescriptor(descriptor).digest, permissions: [], requiredPermissions: [],
    workspaces: [
      { name: "save", digest, collection: "notes", actions: ["read", "create", "update"], write: true },
      { name: "check", digest, collection: "notes", actions: ["create"] },
    ],
  }]))
  const root = "/v1/org/extensions", url = `${root}/${id}/1/${digest}`
  assert.equal((await den.setFeature(orgId, "openworkModules", true)).status, 200)
  const install = await den.as(owner, orgId)("PUT", root, {
    organizationId: orgId, expectedRevision: 0, id, release, approvedDigest: digest, audience: { mode: "everyone" },
  })
  assert.equal(install.status, 200, summary(install))
  async function op(member: Member, data: object) {
    const operation = workspaceOperation.parse({ workspaceId, ...data })
    const response = await den.as(member, orgId)("POST", url + workspaceEndpoint(operation), { memberId: member.memberId, operation })
    assert.equal(response.status, 200, summary(response))
    return workspaceResult.parse(response.body)
  }
  const sync = async (member: Member) => {
    const r = await op(member, { op: "sync", present: false })
    assert.ok(r.kind === "sync" && r.snapshot)
    return r.snapshot
  }
  const run = (member: Member, name = "save") => den.as(member, orgId)("POST", url + "/call", {
    action: actionFor(id, name), request: crypto.randomUUID(), input: { workspaceId },
  })
  await op(owner, { op: "create", name: "Notes" })
  assert.notEqual((await run(editor)).status, 200)
  await op(owner, { op: "share", role: "viewer", email: viewer.email, revision: (await sync(owner)).revision })
  await op(owner, { op: "share", role: "editor", email: editor.email, revision: (await sync(owner)).revision })
  assert.notEqual((await run(viewer)).status, 200)
  assert.equal(calls, 0)
  const saved = await run(editor)
  assert.equal(saved.status, 200, summary(saved))
  const [first] = (await sync(viewer)).rows
  assert.equal(first.by, editor.memberId)
  assert.equal(first.data.text, "first")
  assert.equal((await run(editor, "check")).status, 200)
  assert.equal((await run(viewer, "check")).status, 403)
  assert.deepEqual((await sync(viewer)).rows, [first])
  assert.equal((await run(editor)).status, 200)
  const [updated] = (await sync(viewer)).rows
  assert.equal(updated.id, first.id)
  assert.equal(updated.data.text, "updated")
  revoke = async () => { await op(owner, { op: "revoke", memberId: editor.memberId, revision: (await sync(owner)).revision }) }
  assert.notEqual((await run(editor)).status, 200)
  assert.equal(calls, 3)
  assert.deepEqual((await sync(owner)).rows, [updated])
})
