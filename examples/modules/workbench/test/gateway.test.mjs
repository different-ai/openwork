import test from "node:test"
import assert from "node:assert/strict"
import { connect } from "../../../../packages/module-host/client.mjs"
import { gateway, bindModel } from "../gateway.mjs"
import { fixtureModel } from "../model-fixture.mjs"
import { fixture, rejected } from "./fixture.mjs"

const purpose = ["chat", "guide", "correct", "voice", "ocr", "embed"]
const fast = { name: "private", access: "private", cents: 1000, purpose }
const cheap = { name: "economy", access: "private", cents: 10, economy: true, purpose }
const publicRoute = { name: "public", access: "redacted", cents: 1, purpose, economy: true }
async function setup(t, routes, { privateOnly = true, cap = 5000, hold } = {}) {
  const f = await fixture(t, [gateway], { config: { rules: { gateway: { privateOnly, preferEconomyAt: 2000, cap, routes } } } })
  const calls = [], peers = {}
  for (const { name, access } of routes) {
    const peer = await fixtureModel({ hold: name === "private" ? hold : undefined, onRequest: event => calls.push({ name, ...event }) })
    t.after(peer.close)
    bindModel(f.host, "tenant", name, { ...peer, access })
    peers[name] = peer
  }
  return { f, client: f.client(), calls, peers }
}

test("42 — private-only applies to chat, voice, OCR and embeddings even when the internal endpoint is down", async t => {
  let online = true
  const { client, calls } = await setup(t, [publicRoute, fast], { cap: 20_000, hold: () => online })
  const inputs = { chat: { text: "Example" }, voice: { media: "dGVzdA==" }, ocr: { media: "dGVzdA==" }, embed: { text: "Index" } }
  for (const [mode, input] of Object.entries(inputs)) assert.equal((await client.call("gateway." + mode + "@1", input)).provider, "private")
  online = false
  for (const [mode, input] of Object.entries(inputs)) {
    await assert.rejects(client.call("gateway." + mode + "@1", input), rejected("provider_unavailable"))
  }
  assert.equal(calls.length, 8)
  assert.ok(calls.every(call => call.name === "private"))
  assert.equal((await client.call("gateway.usage@1")).spent, 4000)
})

test("43 — an independent guide and a hosted worker bill the correct member and app once per exact delegation", async t => {
  const { f, client, peers } = await setup(t, [cheap])
  const action = "gateway.guide@1"
  const input = { text: "Check the route" }
  for (const app of ["terminal", "worker"]) {
    const request = "guide-" + app
    const secret = f.issue("helper", app, [action], "tenant", { ttl: 5000, exact: { action, input, request } })
    const remote = connect(f.origin, secret)
    const invoke = () => app === "worker" ? f.host.invoke(secret, action, input, request) : remote.call(action, input, { request })
    const [first, second] = await Promise.all([invoke(), invoke()])
    assert.deepEqual(first, second)
    assert.equal(first.cents, 10)
    assert.equal(first.result.includes(peers.economy.token), false)
    await assert.rejects(remote.call(action, { text: "Different" }, { request }), rejected("wrong_delegation"))
    await assert.rejects(remote.call("gateway.chat@1", input), rejected("missing_permission"))
    await assert.rejects(remote.call(action, input, { request: "more" }), rejected("wrong_delegation"))
    f.advance(5000)
    await assert.rejects(invoke(), rejected("invalid_credential"))
  }
  const { spent, charges } = await client.call("gateway.usage@1")
  assert.equal(spent, 20)
  assert.equal(peers.economy.receipts.size, 2)
  assert.deepEqual(charges.map(c => c.app).sort(), ["terminal", "worker"])
  assert.ok(charges.every(c => c.member === "owner" && c.actor === "helper" && c.status === "settled"))
  assert.equal((await f.client("reviewer").call("gateway.usage@1")).spent, 0)
})

test("44 — the recipient sees redacted text; malformed marked regions, raw overrides and media are blocked", async t => {
  const { client, calls } = await setup(t, [publicRoute], { privateOnly: false })
  const text = "Send to user@example.invalid at 800 555 0199 [private]internal notes[/private]"
  await client.call("gateway.chat@1", { text })
  assert.equal(calls[0].payload.text, "Send to [email] at [number] [removed]")
  await assert.rejects(client.call("gateway.chat@1", { text: "[private]unclosed" }), rejected("redaction_failed"))
  await assert.rejects(client.call("gateway.chat@1", { text, skipRedaction: true }), rejected("invalid"))
  await assert.rejects(client.call("gateway.voice@1", { media: "YQ==" }), rejected("no_destination"))
  assert.equal(calls.length, 1)
  assert.equal((await client.call("gateway.usage@1")).reserved, 0)
})

test("45 — concurrent holds select an eligible cheaper model after $20 without exceeding the separate cap", async t => {
  const { f, client, calls } = await setup(t, [fast, publicRoute, cheap], { cap: 2010 })
  const results = await Promise.allSettled(Array.from({ length: 4 }, (_, i) => f.client("owner", i % 2 ? "phone" : "desk")
    .call("gateway.chat@1", { text: String(i) })))
  assert.equal(results.filter(r => r.status === "fulfilled").length, 3)
  assert.equal(results.find(r => r.status === "rejected").reason.code, "budget")
  assert.deepEqual(calls.map(r => r.name).sort(), ["economy", "private", "private"])
  const usage = await client.call("gateway.usage@1")
  assert.equal(usage.spent, 2010)
  assert.equal(usage.reserved, 0)
})

test("17 — transcript-only correction is a separate grant and bills only one remote job", async t => {
  const { f, client, calls } = await setup(t, [cheap])
  const action = "gateway.correct@1"
  const input = { text: "please send the project notes" }
  await assert.rejects(f.client("owner", "desk", ["gateway.chat@1"]).call(action, input), rejected("missing_permission"))
  assert.equal(calls.length, 0)
  const correction = f.client("owner", "desk", [action])
  for (let i = 0; i < 2; i++) {
    assert.equal((await correction.call(action, input, { request: "clip" })).result, "Please send the project notes.")
  }
  assert.equal(calls.length, 1)
  assert.equal(calls[0].payload.media, undefined)
  assert.equal((await client.call("gateway.usage@1")).spent, 10)
})

test("42 — changing a route policy also prevents replaying a cached result under the old policy", async t => {
  const { f, client, calls } = await setup(t, [publicRoute, fast], { privateOnly: false })
  const run = () => client.call("gateway.chat@1", { text: "Read this" }, { request: "before" })
  const settings = f.settings
  settings.rules.gateway.routes = [publicRoute]
  f.host.configure("tenant", settings)
  assert.equal((await run()).provider, "public")
  settings.rules.gateway = { ...settings.rules.gateway, privateOnly: true, routes: [fast] }
  f.host.configure("tenant", settings)
  await assert.rejects(run(), rejected("route_revoked"))
  assert.equal(calls.length, 1)
})
