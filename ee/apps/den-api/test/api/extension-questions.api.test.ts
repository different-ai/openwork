import assert from "node:assert/strict"
import { test } from "node:test"
import { extensionDigest, extensionRelease, sha256 } from "@openwork/types/extensions"
import { workspaceEndpoint, workspaceOperation, workspaceResult } from "@openwork/types/extension-workspace"
import { bootDen, summary, type Member } from "./harness.js"
import { gatewayFixtureEnv, grantGatewayModels, stubPublicModelCatalog } from "./gateway-fixture.js"

test("an extension can ask about specific saved records in a large workspace", async t => {
  t.after(stubPublicModelCatalog())
  const den = await bootDen({ env: { ...gatewayFixtureEnv, DEN_DEPLOYMENT: "cloud" } })
  t.after(() => den.close())
  const { owner, orgId } = await den.createOrg(await den.signUp("Review owner"), "Studio")
  const editor = await den.newMember(owner, orgId, "Reviewer")
  const root = "/v1/org/extensions"
  const code = "export default () => ({features:{}})"
  const release = extensionRelease.parse({
    name: "Approvals", id: "approvals", format: 1, version: "1.0.0", permissions: [], requiredPermissions: [],
    workspacePermissions: ["workspace.read", "workspace.write", "workspace.share", "workspace.agent"],
    client: { abi: 1, code, sha256: await sha256(code) },
  })
  const approvedDigest = await extensionDigest(release)
  assert.equal((await den.setFeature(orgId, "openworkModules", true)).status, 200)
  const installed = await den.as(owner, orgId)("PUT", root, {
    organizationId: orgId, expectedRevision: 0, id: release.id, release, approvedDigest, audience: { mode: "everyone" },
  })
  assert.equal(installed.status, 200, summary(installed))
  const workspaceId = crypto.randomUUID()
  const url = root + "/approvals/1/" + approvedDigest
  function call(member: Member, input: object) {
    const operation = { workspaceId, ...input }
    const endpoint = workspaceEndpoint(workspaceOperation.parse(operation))
    return den.as(member, orgId)("POST", url + endpoint, { memberId: member.memberId, operation })
  }
  async function ok(member: Member, input: object) {
    const result = await call(member, input)
    assert.equal(result.status, 200, summary(result))
    return workspaceResult.parse(result.body)
  }
  async function open(member = owner) {
    const result = await ok(member, { op: "sync", present: false })
    assert.ok(result.kind === "sync" && result.snapshot)
    return result.snapshot
  }
  const amend = async (input: object) => ok(owner, { revision: (await open()).revision, ...input })
  await ok(owner, { op: "create", name: "Launch" })
  await amend({ op: "share", email: editor.email, role: "editor" })
  const model = (await grantGatewayModels(den, owner, orgId, [owner, editor]))["gpt-6-luna"]
  const first = { op: "put", collection: "briefs", parent: ["projects", "launch"], id: crypto.randomUUID(),
    expected: 0, data: { description: "a".repeat(8192) } }
  await ok(owner, first)
  const request = { op: "send", model, message: "Which brief?" }
  const original = globalThis.fetch
  const inputs: string[] = []
  globalThis.fetch = async (resource, options) => {
    if (!String(resource).startsWith(gatewayFixtureEnv.GATEWAY_PUBLIC_BASE_URL + "/api/v1/providers/")) return original(resource, options)
    const body = JSON.parse(String(options?.body))
    inputs.push(body.input)
    const text = body.instructions.includes("assignedTo")
      ? JSON.stringify({ reply: "Ready", items: [{ text: "Check approval", assignedTo: null }] }) : "Reviewed"
    return Response.json({ status: "completed", output: [{ type: "message", content: [{ type: "output_text", text }] }] })
  }
  t.after(() => { globalThis.fetch = original })
  await amend({ ...request, message: "Earlier discussion" })
  for (let n = 1; n < 12; n++) {
    await ok(owner, { ...first, id: crypto.randomUUID(), data: { description: String.fromCharCode(97 + n).repeat(8192) } })
  }
  const room = await open()
  const refs = room.rows.map(({ id, revision }) => ({ id, revision }))
  const ask = { ...request, revision: room.revision }
  assert.deepEqual((await call(owner, ask)).body, { error: "context_too_large" })
  assert.deepEqual((await call(owner, { ...ask, records: refs })).body, { error: "context_too_large" })
  const unavailable = { error: "question_source_unavailable" }
  for (const other of [{ ...refs[1], revision: 1 }, { id: crypto.randomUUID(), revision: 1 }]) {
    assert.deepEqual((await call(owner, { ...ask, records: [refs[0], other] })).body, unavailable)
  }
  assert.equal(inputs.length, 1)
  assert.equal((await open()).pending, null)
  await amend({ ...request, records: [refs[0]] })
  assert.deepEqual(JSON.parse(inputs[1]), {
    workspace: "Launch", members: [], records: [room.rows[0]], history: [], requester: owner.memberId, request: request.message,
  })
  await amend({ ...request, records: [refs[1], refs[0]], collect: "checks" })
  assert.deepEqual(JSON.parse(inputs[2]).records, [room.rows[1], room.rows[0]])
  const check = (await open()).rows.find(row => row.collection === "checks")
  assert.ok(check)
  await amend({ ...request, records: [{ id: check.id, revision: check.revision }] })
  assert.deepEqual(JSON.parse(inputs[3]).records, [check])
  const rule = { path: ["data", ...first.parent, first.collection, first.id], access: "viewer" }
  const limited = { op: "grant", email: editor.email, resources: [rule,
    { path: ["conversation"], access: "viewer" }, { path: ["agent"], access: "participant" }] }
  await amend(limited)
  const visible = await open(editor)
  assert.deepEqual(visible.turns.map(turn => turn.message), [request.message])
  const restricted = { ...request, records: [refs[0], refs[1]], revision: visible.revision }
  assert.deepEqual((await call(editor, restricted)).body, unavailable)
  await amend({ op: "agentAccess", resources: [rule] })
  assert.deepEqual((await call(owner, { ...restricted, revision: (await open()).revision })).body, unavailable)
  assert.equal(inputs.length, 4)
  assert.equal((await open()).pending, null)
})
