import assert from "node:assert/strict"
import { once } from "node:events"
import { test } from "node:test"
import { setTimeout as pause } from "node:timers/promises"
import { opaque, sign, type Grant } from "../src/modules/workspace-ticket.js"
import { connect, post } from "./fixture.js"
import { localRooms } from "./local.mjs"

test("an upgrade cannot change subscription, elevate a guest or reuse a challenge as a join", async t => {
  const provider = await localRooms()
  t.after(() => provider.stop())
  const { key, origin } = provider
  const url = origin.replace("http:", "ws:") + "/v1/workspace"
  const grant: Grant = {
    op: "join", room: opaque(key, ["a"]), topic: opaque(key, ["team"]), viewer: opaque(key, ["person"]),
    audience: "member", subject: opaque(key, ["session"]), presence: { idle: false },
  }
  const login = (proof = sign(key, grant), endpoint = url) => connect({ v: 1, url: endpoint, proof })
  const other = opaque(key, ["different"])
  await assert.rejects(login(sign(key, grant, Date.now() - 21_000)))
  await assert.rejects(login(sign(other, grant)))
  await assert.rejects(login(sign(key, { ...grant, until: Date.now() - 1 })))
  await assert.rejects(login(sign(key, { ...grant, audience: "guest" })))
  await assert.rejects(login(sign(key, { ...grant, challenge: crypto.randomUUID() })))
  await assert.rejects(login(sign(key, grant), url + "?unexpected=1"))
  for (const field of ["room", "topic", "viewer", "subject", "audience"]) {
    const client = await login()
    const challenge = await client.next()
    const finished = once(client.socket, "close", { signal: AbortSignal.timeout(3000) })
    client.ack(sign(key, { ...grant, challenge, presence: undefined, [field]: field === "audience" ? "guest" : other }))
    const [event] = await finished
    assert.equal(event.code, 4001, field)
  }
  assert.deepEqual(await (await post(provider, { op: "roster", room: grant.room, topic: grant.topic })).json(), [])
})

test("an old acknowledgement cannot unlock the next change and expired seats disappear without a timer", async t => {
  const provider = await localRooms()
  t.after(() => provider.stop())
  const { key, origin } = provider
  const room = opaque(key, ["a"])
  const topic = opaque(key, ["team"])
  const grant: Grant = {
    op: "join", room, topic, viewer: opaque(key, ["person"]), audience: "member", subject: opaque(key, ["session"]),
    presence: { idle: false }, until: Date.now() + 1000,
  }
  const url = origin.replace("http:", "ws:") + "/v1/workspace"
  const client = await connect({ v: 1, url, proof: sign(key, grant) })
  t.after(() => client.close())
  const roster = async () => (await post(provider, { op: "roster", room, topic })).json()
  const notify = () => post(provider, { op: "invalidate", room, topic, index: false })
  const first = sign(key, { ...grant, challenge: await client.next() })
  client.ack(first)
  await client.ping()
  assert.deepEqual(await roster(), [{ viewer: grant.viewer, subject: grant.subject, idle: false }])
  await notify()
  const next = await client.next()
  client.ack(first)
  await notify()
  await client.ping()
  assert.equal(client.count(), 2)
  client.ack(sign(key, { ...grant, challenge: next }))
  const followup = await client.next()
  assert.notEqual(followup, next)
  client.ack(sign(key, { ...grant, challenge: followup }))
  await client.ping()
  await pause(1050)
  const finished = once(client.socket, "close", { signal: AbortSignal.timeout(3000) }).catch(() => [])
  assert.deepEqual(await roster(), [])
  const [event] = await finished
  assert.equal(event.code, 4001)
})

test("a room rebuilds its anonymous roster only on a seat change and retires the last tab", async t => {
  const provider = await localRooms()
  t.after(() => provider.stop())
  const { key, origin, samples } = provider
  const room = opaque(key, ["same"])
  const topic = opaque(key, ["topic"])
  const grant: Grant = {
    op: "join", room, topic, viewer: opaque(key, ["member"]), subject: opaque(key, ["account"]),
    audience: "member", presence: { idle: false }, until: Date.now() + 30_000,
  }
  const url = origin.replace("http:", "ws:") + "/v1/workspace"
  const client = await connect({ v: 1, url, proof: sign(key, grant) })
  t.after(() => client.close())
  const roster = async () => {
    const response = await post(provider, { op: "roster", room, topic })
    assert.equal(response.headers.get("Cache-Control"), "no-store")
    return response.json()
  }
  client.ack(sign(key, { ...grant, challenge: await client.next() }))
  await client.ping()
  const active = [{ viewer: grant.viewer, subject: grant.subject, idle: false }]
  assert.deepEqual(await roster(), active)
  await Promise.all(Array.from({ length: 20 }, async () => assert.deepEqual(await roster(), active)))
  await client.ping()
  assert.equal(samples.filter(sample => sample.event === "roster").length, 1)
  client.ack(sign(key, { ...grant, presence: { idle: true } }))
  await client.ping()
  assert.deepEqual(await roster(), [{ viewer: grant.viewer, subject: grant.subject, idle: true }])
  const closed = once(client.socket, "close", { signal: AbortSignal.timeout(3000) })
  client.close()
  await closed
  assert.deepEqual(await roster(), [])
})
