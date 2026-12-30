import { test } from "node:test"
import assert from "node:assert/strict"
import { randomBytes, randomUUID } from "node:crypto"
import { remoteBackend } from "../../../../packages/module-host/backend/index.mjs"
import { startBrowser } from "../browser/server.mjs"

test("a browser controller, viewer and Cloud chat read one real Chromium tab with separate authority", async t => {
  const token = randomBytes(32).toString("hex")
  const organizationId = "demo-org"
  const executablePath = process.env.OPENWORK_TEST_CHROMIUM || (process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : undefined)
  const running = await startBrowser({ organizationId, token, executablePath })
  t.after(running.close)
  const { origin } = running
  const remote = remoteBackend({ origin, token })
  const actor = { memberId: "pilot", organizationId, kind: "person" }
  const provider = { id: "browser-lab", digest: "a".repeat(64), revision: 1 }
  const consumer = { id: "review-browser", digest: "b".repeat(64), revision: 1 }
  const tab = (memberId = actor.memberId) => remote.invoke({
    protocol: "openwork.backend.v1", id: provider.id, revision: "1",
    name: "describeTab", input: {}, permissions: [], requestId: randomUUID(),
    actor: { ...actor, installationId: provider.id, actorId: memberId, memberId },
  })
  const view = (mode, lease = randomBytes(32).toString("hex")) => (op, fields = {}) => remote.channel({
    protocol: "openwork.channel.v1", provider, consumer, actor, mode, channel: "viewport", lease,
    operation: { op, ...fields },
  })
  const machine = operation => remote.machine({
    protocol: "openwork.machine.v1", provider, machine: "tab", requestId: randomUUID(),
    actor: { ...actor, kind: "agent" }, operation,
  })
  assert.equal((await remote.describe()).id, provider.id)
  await assert.rejects(remoteBackend({ origin, token: "wrong" }).describe())
  const watch = view("watch")
  const control = view("control")
  await watch("open")
  await assert.rejects(watch("send", { sequence: 1, input: { type: "back" } }))
  await control("open")
  await assert.rejects(view("control")("open"))
  const start = await watch("next")
  assert.equal(Buffer.from(start).readUInt16BE(), 0xffd8)
  assert.equal((await tab()).url, "https://coast.example/")
  const click = { sequence: 1, input: { type: "click", x: .74, y: .067 } }
  await control("send", click)
  await assert.rejects(control("send", click))
  const next = await watch("next")
  assert.notDeepEqual(start, next)
  assert.equal((await tab()).url, "https://coast.example/headland")
  assert.equal((await tab("other")).url, "https://coast.example/")
  let sequence = 1
  for (const input of [
    { type: "click", x: .15, y: .91 }, ...["S", "u", "n", "Enter"].map(key => ({ type: "key", key })),
  ]) await control("send", { sequence: ++sequence, input })
  const path = "/shared/page.txt"
  const snapshot = await machine({ op: "execute", call: { tool: "read", input: { path } } })
  assert.match(snapshot.output, /Saved · Sun/)
  assert.equal(snapshot.output, Buffer.from(await machine({ op: "file", path })).toString())
  await assert.rejects(machine({ op: "execute", call: { tool: "write", input: { path, content: "no" } } }))
  await control("close")
  await assert.rejects(control("next"))
  assert.ok((await watch("next")).length)
  await watch("close")
  const fresh = view("control")
  await fresh("open")
  await assert.rejects(fresh("send", { sequence: 1, input: { type: "visit", url: "https://outside.invalid/" } }))
  await assert.rejects(fresh("next"))
})
