import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { randomBytes } from "node:crypto"
import { once } from "node:events"
import { readFileSync } from "node:fs"
import { createInterface } from "node:readline"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { describeBackend, reviewDescriptor, validated } from "../contract.mjs"
import { remoteBackend } from "../transports.mjs"
import meetings from "../examples/meetings.json" with { type: "json" }

const script = fileURLToPath(new URL("../examples/meetings.py", import.meta.url))
const actor = { organizationId: "demo", installationId: "office", memberId: "alex", actorId: "assistant", kind: "agent" }
const person = { ...actor, actorId: "alex", kind: "person" }
const search = {
  protocol: "openwork.backend.v1", id: "meetings", revision: meetings.revision, name: "searchMeetings",
  input: { query: "planning" }, requestId: "lookup:00_A", actor, permissions: ["storage.read"],
}
const get = { ...search, name: "getMeeting", input: { id: "m1" }, requestId: "load:00_B", actor: person }

test("Python service refuses to start without an operator token", () => {
  const result = spawnSync("python3", [script], {
    env: { PATH: process.env.PATH, OPENWORK_BACKEND_TOKEN: "" }, encoding: "utf8", timeout: 5000,
  })
  assert.equal(result.status, 1, result.stderr)
  assert.equal(result.stdout, "")
  assert.match(result.stderr, /OPENWORK_BACKEND_TOKEN/)
})

test("Python meetings service speaks the reviewed protocol over loopback", { timeout: 15_000 }, async t => {
  const token = randomBytes(32).toString("base64url")
  const child = spawn("python3", [script], { env: { PATH: process.env.PATH, OPENWORK_BACKEND_TOKEN: token } })
  const closed = once(child, "close")
  t.after(async () => {
    if (child.exitCode === null && !child.killed) child.kill("SIGTERM")
    await closed
  })
  let audit = ""
  child.stderr.setEncoding("utf8").on("data", data => { audit += data })
  const stdout = createInterface({ input: child.stdout })
  const [origin] = await Promise.race([once(stdout, "line"), closed.then(() => [""])])
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/, audit)
  const headers = { Authorization: "Bearer " + token, "Content-Type": "application/json" }
  const service = remoteBackend({ origin, token })
  const review = await describeBackend(service)
  assert.deepEqual(review, reviewDescriptor(meetings))
  const cli = spawnSync(process.execPath, [fileURLToPath(new URL("../cli.mjs", import.meta.url)), "review", origin], {
    env: { OPENWORK_BACKEND_TOKEN: token }, encoding: "utf8", timeout: 5000,
  })
  assert.equal(cli.status, 0, cli.stderr)
  assert.deepEqual(JSON.parse(cli.stdout), review)
  const discovery = await fetch(origin + "/v1/describe", { headers })
  assert.equal(await discovery.text(), readFileSync(new URL("../examples/meetings.json", import.meta.url), "utf8"))

  const accepted = []
  async function read(call) {
    const fn = review.descriptor.functions.find(item => item.name === call.name)
    const result = await service.invoke({ ...call, input: validated(fn.input, call.input) })
    accepted.push({ actor: call.actor, name: fn.name, requestId: call.requestId })
    return validated(fn.output, result, true)
  }
  const summary = { id: "m1", title: "Planning" }
  const record = { ...summary, notes: "Review the launch checklist." }
  assert.deepEqual(await read(search), [summary])
  assert.deepEqual(await read(get), record)
  assert.deepEqual(await read({ ...get, actor, requestId: "agent:get" }), record)
  assert.deepEqual(await read({ ...search, actor: person, input: { query: " PLAN " }, requestId: "person:search" }), [summary])
  assert.deepEqual(await read({ ...search, input: { query: "" }, requestId: "empty" }), [])
  assert.equal(await read({ ...get, input: { id: "unknown" }, requestId: "unknown" }), null)

  const denied = { code: "backend_failed", status: 502 }
  const wrong = remoteBackend({ origin, token: "wrong" })
  await assert.rejects(wrong.describe(), denied)
  await assert.rejects(wrong.invoke(get), denied)
  for (const field of [
    { organizationId: "other" }, { installationId: "other" }, { memberId: "other" }, { actorId: "other" },
    { kind: "person" }, { actorId: "alex" }, { kind: "service" }, { unexpected: "field" },
  ]) await assert.rejects(service.invoke({ ...search, actor: { ...actor, ...field } }), denied)
  for (const changes of [
    { protocol: "v2" }, { id: "other" }, { revision: meetings.revision + "-changed" }, { name: "saveMeeting" }, { extra: "unreviewed" },
    { permissions: [] }, { permissions: ["storage.read", "storage.write"] }, { permissions: ["storage.write"] },
    { input: {} }, { input: { query: 1 } }, { input: { query: "", actorId: "alex" } }, { actor: null },
  ]) await assert.rejects(service.invoke({ ...search, ...changes }), denied)

  const requestId = "1:_-" + "x".repeat(92)
  const boundary = JSON.stringify({ ...get, requestId }).padEnd(1_048_576)
  const url = origin + "/v1/invoke"
  const exact = await fetch(url, {
    method: "POST", headers: { ...headers, "Content-Type": 'application/json; charset="utf-8"' }, body: boundary,
  })
  assert.equal(exact.status, 200)
  assert.deepEqual(await exact.json(), { requestId, result: record })
  accepted.push({ actor: get.actor, name: get.name, requestId })
  const raw = JSON.stringify(get)
  const broken = new TextEncoder().encode(raw)
  broken[raw.indexOf("m1")] = 255
  for (const [body, status, type = "application/json"] of [
    ["invalid", 400], [broken, 400],
    ...["", 1, "bad id", "-start", "a".repeat(97), "line\n", "a.b"].map(requestId => [JSON.stringify({ ...get, requestId }), 400]),
    ...["text/plain", "application/json; charset=utf-16", "application/json, application/json"].map(type => [raw, 415, type]),
    [raw.replace('"actorId":', '"actorId":"other","actorId":'), 400],
    [JSON.stringify(get).replace('{"protocol"', '{"permissions":[],"protocol"'), 400],
    [JSON.stringify({ ...get, permissions: [] }), 403], [boundary + " ", 413],
  ]) {
    const response = await fetch(url, { method: "POST", headers: { ...headers, "Content-Type": type }, body })
    assert.equal(response.status, status)
    assert.equal(response.headers.get("content-type"), "application/json")
    assert.deepEqual(await response.json(), {})
  }
  child.kill("SIGTERM")
  assert.deepEqual(await closed, [0, null])
  assert.deepEqual(audit.trim().split("\n").map(line => JSON.parse(line)), accepted)
})
