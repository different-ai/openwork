import assert from "node:assert/strict"
import { test } from "node:test"
import { setTimeout as pause } from "node:timers/promises"
import { once } from "node:events"
import { opaque, sign, type Grant } from "../src/modules/workspace-ticket.js"
import { localRooms } from "./local.mjs"
import { connect, post } from "./fixture.js"

test("signed HTTP wakes a hibernated room with its original socket, outstanding check and topic", { timeout: 45_000 }, async t => {
  const provider = await localRooms()
  t.after(() => provider.stop())
  const { key, origin, samples } = provider
  const room = opaque(key, ["installation"])
  const topic = opaque(key, ["workspace"])
  const identity: Grant = {
    op: "join", room, topic, audience: "member", subject: opaque(key, ["subject"]), viewer: opaque(key, ["member"]),
    presence: { idle: false },
  }
  const notify = async (target = topic) => {
    const r = await post(provider, { op: "invalidate", room, topic: target, index: false })
    assert.equal(r.status, 204)
  }
  const url = origin.replace("http:", "ws:") + "/v1/workspace"
  const client = await connect({ v: 1, url, proof: sign(key, identity) })
  t.after(() => client.close())
  const challenge = await client.next()
  const ack = (challenge: string) => client.ack(sign(key, { ...identity, challenge }))
  ack(challenge)
  await client.ping()
  await notify(opaque(key, ["unrelated"]))
  assert.equal(client.count(), 1)
  const roster = () => post(provider, { op: "roster", room, topic }).then(r => r.json())
  assert.deepEqual(await roster(), [{ viewer: identity.viewer, subject: identity.subject, idle: false }])
  assert.equal((await fetch(origin + "/v1/workspace", { method: "POST" })).status, 403)
  assert.equal((await fetch(origin + "/v1/workspace", {
    method: "POST", headers: { authorization: "Bearer " + sign(key, identity) },
  })).status, 403)

  await notify()
  const pending = await client.next()
  await Promise.all(Array.from({ length: 15 }, () => notify()))
  assert.equal(client.frames.length, 0)
  await pause(13_000)
  const wakes = () => samples.filter((s: { event: string }) => s.event === "wake")
  await client.ping()
  assert.equal(wakes().length, 0)
  const start = performance.now()
  await notify()
  assert.equal(client.frames.length, 0)
  ack(pending)
  const fresh = await client.next()
  assert.notEqual(fresh, pending)
  const elapsedMs = performance.now() - start
  ack(fresh)
  await client.ping()
  assert.equal(client.socket.readyState, WebSocket.OPEN)
  assert.deepEqual(await roster(), [{ viewer: identity.viewer, subject: identity.subject, idle: false }])
  const summary = { idleMs: 13_000, wakeMs: Number(elapsedMs.toFixed(2)), frames: client.count(), wakes: wakes(),
    accepted: samples.filter((s: { event: string }) => s.event === "connected") }
  t.diagnostic(JSON.stringify(summary))
  assert.equal(summary.accepted.length, 1)
  assert.ok((summary.accepted[0].attachmentBytes ?? Infinity) < 1024)
  assert.equal(wakes().length, 1)
  assert.equal(wakes()[0].restored, 1)
  const closed = once(client.socket, "close", { signal: AbortSignal.timeout(3000) })
  client.socket.send("x".repeat(1537))
  const [event] = await closed
  assert.equal(event.code, 4002)
})
