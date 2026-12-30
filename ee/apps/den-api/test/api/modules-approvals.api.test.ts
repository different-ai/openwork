import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { test } from "node:test"
import { bootDen, field, list, summary, text } from "./harness.js"
import { moduleWorker } from "./module-worker-fixture.js"

test("Cloud enforces worker policy and one-time approvals for the reviewed module action and inputs", async t => {
  const den = await bootDen({ env: { DEN_DEPLOYMENT: "cloud", GATEWAY_ENABLED: "false" } })
  t.after(() => den.close())
  const { owner, orgId } = await den.createOrg(await den.signUp("Module Publisher"), "Private approval test")
  const member = await den.newMember(owner, orgId, "Module Reader")
  const admin = den.as(owner, orgId)
  const user = den.as(member, orgId)
  assert.equal((await den.setFeature(orgId, "openworkModules", true)).status, 200)
  const worker = await moduleWorker(t, admin, "gwm_example")
  const { connectionId } = worker
  const read = { connectionId, tool: "read_module_step" }
  const path = "/v1/org/modules/run"
  const remote = {
    id: "remote-summary", name: "Remote summary", version: "1", reason: "Only the permitted service can receive text.",
    permissions: ["connections.call"], connections: [read], remote: read,
    actions: [{ id: "summarize", title: "Summarize", kind: "run", input: "text" }],
  }
  assert.equal((await admin("PUT", "/v1/org/modules", { expectedRevision: 0, moduleId: remote.id, manifest: remote })).status, 200)
  for (const rule of ["block", "ask"]) {
    const policy = await admin("PUT", "/v1/org/tool-permissions/rule", {
      connectionId, subject: { kind: "member", id: member.memberId }, toolName: read.tool, rule,
    })
    assert.equal(policy.status, 200, summary(policy))
    assert.equal((await user("POST", path, { moduleId: remote.id, action: "summarize", text: "A short note.", revision: 1 })).status, 403)
    assert.equal(worker.steps(), 0, `the worker never received a ${rule} request`)
  }
  assert.deepEqual(field((await user("GET", "/v1/tool-approvals")).body, "items"), [])
  const args = {
    protocol: "openwork.module.remote.v1", invocationId: crypto.randomUUID(), stepId: crypto.randomUUID(), kind: "start",
  }
  const reader = {
    id: "review-test", name: "Review test", version: "1", reason: "Read a single result from the fixture.",
    permissions: ["connections.call"], connections: [read],
    actions: [{ id: "lookup", title: "Lookup", kind: "run", input: "text" }],
    server: { lookup: `const result = await tools.connections.call({ ...${JSON.stringify(read)}, args: {
      ...${JSON.stringify(args)}, input: { action: "summarize", text: input.text }
    } }); return result.kind` },
  }
  assert.equal((await admin("PUT", "/v1/org/modules", { expectedRevision: 1, moduleId: reader.id, manifest: reader })).status, 200)
  const lookup = (text: string, revision = 2) => user("POST", path, { moduleId: reader.id, revision, action: "lookup", text })
  const first = await lookup("original")
  assert.equal(first.status, 428, summary(first))
  const pending = list(field((await user("GET", "/v1/tool-approvals")).body, "items"))
  assert.equal(pending.length, 1)
  assert.match(text(field(pending[0], "context", "id"), "approval context"), /^module:/)
  assert.equal((await user("POST", `/v1/tool-approvals/${pending[0]?.id}/decision`, { decision: "allow_once" })).status, 200)
  assert.equal((await lookup("changed")).status, 428)
  assert.equal(worker.steps(), 0)
  assert.deepEqual((await lookup("original")).body, { text: "invoke" })
  assert.equal((await lookup("original")).status, 428)
  assert.equal(worker.steps(), 1)
  const outstanding = list(field((await user("GET", "/v1/tool-approvals")).body, "items"))
  const same = outstanding.find(item => field(item, "context", "id") === field(pending[0], "context", "id"))
  const changed = outstanding.find(item => item !== same)
  assert.ok(same && changed)
  assert.equal((await user("POST", `/v1/tool-approvals/${changed.id}/decision`, { decision: "deny" })).status, 200)
  assert.equal((await lookup("changed")).status, 428)
  assert.equal((await user("POST", `/v1/tool-approvals/${same.id}/decision`, { decision: "allow_once" })).status, 200)
  assert.equal((await admin("PUT", "/v1/org/modules", {
    expectedRevision: 2, moduleId: reader.id, manifest: { ...reader, version: "2" },
  })).status, 200)
  assert.equal((await lookup("original")).status, 409)
  assert.deepEqual(field((await user("GET", "/v1/tool-approvals")).body, "items"), [])
  assert.equal((await lookup("original", 3)).status, 428)
  assert.equal(worker.steps(), 1, "neither denial nor a stale approval authorized another dispatch")

  const studio = JSON.parse(await readFile(new URL("../../../../../examples/modules/studio/openwork.json", import.meta.url), "utf8"))
  assert.equal((await admin("PUT", "/v1/org/modules", { expectedRevision: 3, moduleId: "studio", manifest: studio })).status, 200)
  assert.equal((await den.setFeature(orgId, "personalAgents", true)).status, 200)
  const report = await user("POST", path, { moduleId: "studio", revision: 4, action: "check-access" })
  assert.equal(report.status, 200, summary(report))
  assert.match(text(field(report.body, "text"), "inventory"), /^Current member: verified\nAgents listed: \d+\nComputers listed: \d+$/)

  const call = (label: string) => `await tools.connections.call(${JSON.stringify({
    ...read, args: { ...args, input: { action: "summarize", text: label } },
  })})`
  const pair = { ...reader, server: { lookup: `const a = ${call("first")}; const b = ${call("second")}; return a.kind + ":" + b.kind` } }
  assert.equal((await admin("PUT", "/v1/org/modules", { expectedRevision: 4, moduleId: pair.id, manifest: pair })).status, 200)
  const cards = async () => list(field((await user("GET", "/v1/tool-approvals")).body, "items"))
  const allow = (id: unknown) => user("POST", `/v1/tool-approvals/${id}/decision`, { decision: "allow_once" })
  const run = (value = "two reads") => lookup(value, 5)
  await t.test("review two reads once each, even when the caller retries before the second decision", async () => {
    const initial = worker.steps()
    assert.equal((await run()).status, 428)
    const [first] = await cards()
    assert.equal((await allow(first.id)).status, 200)
    assert.equal((await run()).status, 428)
    const [second] = await cards()
    assert.notEqual(field(first, "context", "id"), field(second, "context", "id"))
    assert.equal((await run()).status, 428)
    assert.deepEqual(await cards(), [second])
    assert.equal(worker.steps(), initial + 1)
    assert.equal((await allow(second.id)).status, 200)
    assert.deepEqual((await run()).body, { text: "invoke:invoke" })
    assert.equal(worker.steps(), initial + 2)
    assert.deepEqual(await cards(), [])
  })
  await t.test("turning Modules off retires both pending and granted requests, but keeps ordinary chat approvals", async () => {
    const initial = worker.steps()
    assert.equal((await run()).status, 428)
    const [granted] = await cards()
    assert.equal((await allow(granted.id)).status, 200)
    assert.equal((await run("other input")).status, 428)
    const [stale] = await cards()
    const { createOrReuseToolApproval } = await import("../../src/tool-permissions/approvals.js")
    await createOrReuseToolApproval({ organizationId: orgId, memberId: member.memberId, connectionId, connectionName: "Reader",
      context: { kind: "chat", id: null, label: null, runId: null }, toolName: read.tool, toolTitle: "Read" })
    assert.equal((await den.setFeature(orgId, "openworkModules", false)).status, 200)
    const ordinary = await cards()
    assert.equal(ordinary.length, 1)
    assert.equal(field(ordinary[0], "context", "id"), null)
    assert.equal((await allow(stale.id)).status, 404)
    assert.equal((await run()).status, 404)
    assert.equal((await den.setFeature(orgId, "openworkModules", true)).status, 200)
    assert.deepEqual(await cards(), ordinary)
    assert.equal((await allow(stale.id)).status, 404)
    assert.equal((await run()).status, 428)
    assert.equal(worker.steps(), initial)
  })
})
