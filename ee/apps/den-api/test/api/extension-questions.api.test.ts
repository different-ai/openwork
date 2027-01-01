import assert from "node:assert/strict"
import { test, type TestContext } from "node:test"
import { eq } from "@openwork-ee/den-db/drizzle"
import { AuthUserTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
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
  const page = "document.title = 'Review'"
  const release = extensionRelease.parse({
    name: "Approvals", id: "approvals", format: 1, version: "1.0.0", permissions: [], requiredPermissions: [],
    workspacePermissions: ["workspace.read", "workspace.write", "workspace.share", "workspace.agent", "workspace.guests", "workspace.app"],
    client: { abi: 1, code, sha256: await sha256(code), guest: { abi: 1, code: page, sha256: await sha256(page) } },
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
  const gate = () => ({ started: Promise.withResolvers<void>(), finish: Promise.withResolvers<void>() })
  let pause: ReturnType<typeof gate> | undefined
  globalThis.fetch = async (resource, options) => {
    if (!String(resource).startsWith(gatewayFixtureEnv.GATEWAY_PUBLIC_BASE_URL + "/api/v1/providers/")) return original(resource, options)
    const body = JSON.parse(String(options?.body))
    inputs.push(body.input)
    if (pause) {
      const current = pause
      pause = undefined
      current.started.resolve()
      await current.finish.promise
    }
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

  await amend({ op: "agentAccess", resources: null })
  await amend({ op: "share", email: editor.email, role: "editor" })
  async function start(subtest: TestContext, input: object, member = owner) {
    const revision = (await open(member)).revision
    const pending = gate()
    pause = pending
    const response = call(member, { ...request, ...input, revision })
    subtest.after(async () => {
      pending.finish.resolve()
      await response
    })
    await Promise.race([pending.started.promise, response.then(result => assert.fail(summary(result)))])
    const turn = (await open()).pending
    assert.ok(turn)
    return { id: turn.id, async finish(status: number) {
      pending.finish.resolve()
      const result = await response
      assert.equal(result.status, status, summary(result))
    } }
  }

  const focus = { records: [refs[0]] }
  await t.test("an accepted turn finishes after its HTTP reader disconnects", async subtest => {
    const revision = (await open()).revision
    const pending = gate()
    pause = pending
    const controller = new AbortController()
    const response = den.app.request(url + "/workspaces/turns", {
      method: "POST", signal: controller.signal,
      headers: { authorization: "Bearer " + owner.token, "x-openwork-org-id": orgId, "content-type": "application/json" },
      body: JSON.stringify({ memberId: owner.memberId, operation: { workspaceId, ...request, ...focus, revision } }),
    })
    subtest.after(() => { pending.finish.resolve() })
    await Promise.race([pending.started.promise, Promise.resolve(response).then(r => assert.fail("Unexpected " + r.status))])
    const turn = (await open(editor)).pending
    assert.ok(turn)
    controller.abort()
    pending.finish.resolve()
    await response
    const latest = await open(editor)
    assert.equal(latest.pending, null)
    assert.equal(latest.turns.at(-1)?.id, turn.id)
  })

  await t.test("a whole-workspace question survives a change outside the assistant policy", async subtest => {
    await amend({ op: "agentAccess", resources: [rule] })
    subtest.after(async () => { await amend({ op: "agentAccess", resources: null }) })
    const question = await start(subtest, {})
    await ok(editor, { ...first, id: refs[5].id, expected: refs[5].revision, data: { description: "Unrelated brief" } })
    await question.finish(200)
    assert.equal((await open()).turns.at(-1)?.id, question.id)
  })

  await t.test("concurrent writes preserve the answer, its new rows and their actual commit revision", async subtest => {
    const question = await start(subtest, { ...focus, collect: "checks" })
    const added = { ...first, id: crypto.randomUUID(), data: { description: "New brief" } }
    const update = { ...first, id: refs[2].id, expected: refs[2].revision, data: { description: "Updated" } }
    await ok(editor, added)
    await ok(editor, update)
    assert.equal((await call(editor, update)).status, 409)
    await ok(editor, { op: "remove", id: refs[3].id, parent: first.parent, collection: first.collection, expected: refs[3].revision })
    const running = (await open()).pending?.id
    await question.finish(200)
    assert.equal(running, question.id)
    const latest = await open()
    assert.equal(latest.turns.at(-1)?.id, question.id)
    assert.equal(latest.rows.at(-1)?.revision, latest.revision)
    assert.equal(latest.rows.at(-1)?.collection, "checks")
    assert.deepEqual(latest.rows.find(row => row.id === update.id)?.data, update.data)
    assert.ok(latest.rows.some(row => row.id === added.id))
    assert.ok(!latest.rows.some(row => row.id === refs[3].id))
  })

  await t.test("deleting even one of several selected inputs discards the answer", async subtest => {
    const question = await start(subtest, { records: [refs[0], refs[6]] })
    await ok(editor, { op: "remove", id: refs[6].id, parent: first.parent, collection: first.collection, expected: refs[6].revision })
    await question.finish(409)
    const latest = await open()
    assert.equal(latest.pending, null)
    assert.ok(!latest.turns.some(turn => turn.id === question.id))
  })

  await t.test("a stopped turn cannot overwrite or cancel a newer question", async subtest => {
    const old = await start(subtest, focus)
    await ok(owner, { op: "stop", turnId: old.id })
    const next = await start(subtest, focus)
    await old.finish(409)
    const pendingId = (await open()).pending?.id
    await next.finish(200)
    assert.equal(pendingId, next.id)
    const latest = await open()
    assert.equal(latest.turns.at(-1)?.id, next.id)
    assert.ok(!latest.turns.some(turn => turn.id === old.id))
  })

  await t.test("changing the assistant grant or revoking a sender prevents a stale answer", async subtest => {
    const policy = await start(subtest, focus)
    await amend({ op: "agentAccess", resources: [{ path: ["data", "checks"], access: "viewer" }] })
    await policy.finish(409)
    await amend({ op: "agentAccess", resources: null })
    const revoked = await start(subtest, focus, editor)
    await amend({ op: "revoke", memberId: editor.memberId })
    await revoked.finish(403)
    const latest = await open()
    assert.ok(!latest.turns.some(turn => [policy.id, revoked.id].includes(turn.id)))
    assert.equal(latest.pending, null)
  })

  await t.test("a generated record depends on the original records too", async subtest => {
    const derived = await start(subtest, { records: [{ id: check.id, revision: check.revision }] })
    await ok(owner, { ...first, id: refs[1].id, expected: refs[1].revision, data: { description: "New source" } })
    await derived.finish(409)
    assert.ok(!(await open()).turns.some(turn => turn.id === derived.id))
  })

  await t.test("a guest edit outside the question is safe, editing the source cancels it", async subtest => {
    const guest = await den.signUp("External reviewer")
    const { db } = await import("../../src/db.js")
    await db.update(AuthUserTable).set({ emailVerified: true }).where(eq(AuthUserTable.id, normalizeDenTypeId("user", guest.userId)))
    const resources = [refs[0], refs[4]].map(ref => ({ path: ["data", ...first.parent, first.collection, ref.id], access: ["read", "update"] }))
    await amend({ op: "inviteApp", email: guest.email, resources, expiresIn: "1d" })
    const path = "/v1/me/extension-shares/" + (await open()).guests[0].id
    assert.equal((await den.request(guest.token, "POST", path + "/app")).status, 200)
    async function edit(ref: typeof refs[number]) {
      const result = await den.request(guest.token, "POST", path + "/change", { body: {
        op: "update", id: ref.id, expected: ref.revision, data: { description: "Revised by guest" },
      } })
      assert.equal(result.status, 200, summary(result))
    }
    const unrelated = await start(subtest, focus)
    await edit(refs[4])
    await unrelated.finish(200)
    const related = await start(subtest, focus)
    await edit(refs[0])
    await related.finish(409)
    const latest = await open()
    assert.equal(latest.turns.at(-1)?.id, unrelated.id)
    assert.equal(latest.pending, null)
  })
})
