import test from "node:test"
import assert from "node:assert/strict"
import { join } from "node:path"
import { fixture, rejected } from "./fixture.mjs"
import { previewPool } from "../fleet/preview.mjs"
import { fleetAssets } from "../fleet/assets.mjs"
import { browserFor, open, shot } from "./browser.mjs"
import { fleet, registerFleet } from "../fleet/broker.mjs"
import { createController, serveController, sixMacs } from "../fleet/controller.mjs"

const spec = { project: "pr-22", revision: "abc11", profile: { kind: "mac", tool: "Xcode", version: "17.2" }, seconds: 600 }
const policy = (first = "west", budgetCents = 2000) => ({
  fleet: { actors: { owner: [first, first === "west" ? "east" : "west"], editor: ["west"] }, budgetCents },
})
async function setup(t, { busy = 5, lose, reset, budget, previews } = {}) {
  const f = await fixture(t, [fleet], { assets: previews ? fleetAssets() : undefined, config: { rules: policy("west", budget) } })
  const controllers = new Map()
  const services = new Map()
  for (const provider of ["west", "east"]) {
    const controller = createController({ filename: join(f.root, provider + ".sqlite"), provider,
      previews: provider === "west" ? previews : undefined, devices: sixMacs(provider === "west" ? busy : 0), clock: () => f.now, reset })
    const server = await serveController(controller, { loseReply: provider === "west" ? lose : undefined })
    t.after(async () => { await server.close(); controller.close() })
    controllers.set(provider, controller)
    services.set(provider, server)
  }
  const register = async () => {
    for (const [provider, service] of services) {
      await registerFleet(f.host, "tenant", { approved: ["west", "east"] }, { provider, ...service })
    }
  }
  await register()
  return { f, west: controllers.get("west"), east: controllers.get("east"), register, services }
}
const redeem = ticket => fetch(ticket.origin + "/session", { method: "POST", headers: { Authorization: "Bearer " + ticket.credential } })

for (const hosted of [true, false]) {
  test("57 — six computers, one free slot, lost response and contention · " + (hosted ? "hosted caller" : "independent client"), async t => {
    let lost
    const { f, west, east } = await setup(t, { lose(input, result) {
      if (input.method !== "allocate" || result.state !== "active" || lost) return false
      lost = result.actor
      return true
    } })
    const caller = actor => {
      const credential = f.issue(actor, hosted ? "worker" : "terminal")
      const client = f.client(actor, "terminal")
      return hosted ? (action, input, request) => f.host.invoke(credential, action, input, request)
        : (action, input, request) => client.call(action, input, { request })
    }
    const actors = [caller("owner"), caller("editor")]
    const race = await Promise.allSettled(actors.map(call => call("fleet.obtain@1", spec, "lease")))
    assert.equal(race.filter(result => result.status === "fulfilled" && result.value.state === "capacity").length, 1)
    assert.equal(race.find(result => result.status === "rejected").reason.code, "unknown_outcome")
    const winner = actors[lost === "owner" ? 0 : 1]
    const result = await winner("fleet.obtain@1", spec, "lease")
    assert.equal(result.device, "mac-6")
    const ref = { operation: result.operation }
    assert.equal(west.inspect().devices.filter(device => device.state === "assigned").length, 1)
    assert.equal(east.inspect().leases.length, 0)
    await assert.rejects(f.client("guest").call("fleet.connect@1", ref), rejected("access_denied"))
    const ticket = await winner("fleet.connect@1", ref)
    const connection = await redeem(ticket)
    assert.equal(connection.status, 200)
    assert.deepEqual((await connection.json()).profile, spec.profile)
    assert.equal((await redeem(ticket)).status, 403)
    f.advance(61_000)
    const results = await Promise.all([winner("fleet.close@1", ref), winner("fleet.close@1", ref)])
    assert.deepEqual(results.map(result => result.cents), [24, 24])
    assert.equal(west.inspect().settlements.length, 1)
    assert.equal(west.inspect().devices.at(-1).resets, 1)
    assert.equal((await winner("fleet.usage@1", {})).length, 1)
    assert.equal((await winner("fleet.obtain@1", { ...spec, revision: "abc12" })).device, "mac-6")
  })
}

test("56 — a retry survives host restart and route changes, resume preserves a boot, restart replaces it, close reclaims", async t => {
  let dropped = false
  const { f, west, east, register } = await setup(t, { lose(input) {
    if (dropped || input.method !== "allocate") return false
    dropped = true
    return true
  } })
  await assert.rejects(f.client().call("fleet.obtain@1", spec), rejected("unknown_outcome"))
  await f.stop()
  await f.start()
  await register()
  f.host.configure("tenant", { ...f.settings, rules: policy("east") })
  const client = f.client("owner", "phone")
  const { operation, boot } = await client.call("fleet.obtain@1", spec)
  assert.equal(west.inspect().leases.length, 1)
  assert.equal(east.inspect().leases.length, 0)
  assert.equal((await client.call("fleet.obtain@1", spec)).operation, operation)
  await assert.rejects(client.call("fleet.obtain@1", { ...spec, seconds: 100 }), rejected("changed_spec"))
  const ref = { operation }
  const old = await client.call("fleet.connect@1", ref)
  assert.equal((await client.call("fleet.pause@1", ref)).state, "paused")
  assert.equal((await redeem(old)).status, 403)
  assert.equal((await client.call("fleet.resume@1", ref)).boot, boot)
  assert.equal((await client.call("fleet.restart@1", ref)).boot, boot + 1)
  assert.equal((await client.call("fleet.close@1", ref)).state, "released")
  await assert.rejects(client.call("fleet.connect@1", ref), rejected("inactive"))
  assert.equal(west.inspect().devices.at(-1).state, "free")
  await client.call("fleet.obtain@1", { ...spec, revision: "abc12" })
  assert.equal(east.inspect().leases.length, 1)
})

test("57 — wrong version, expired ticket, budget and failed reset cannot silently fall back", async t => {
  const { f, west, east } = await setup(t, { reset: () => false, budget: 120 })
  const owner = f.client()
  await assert.rejects(owner.call("fleet.obtain@1", { ...spec, profile: { ...spec.profile, version: "11" } }), rejected("unsupported_profile"))
  const { operation } = await owner.call("fleet.obtain@1", spec)
  const ticket = await owner.call("fleet.connect@1", { operation })
  await assert.rejects(f.client("editor").call("fleet.obtain@1", spec), rejected("budget"))
  f.advance(16_000)
  assert.equal((await redeem(ticket)).status, 403)
  f.advance(600_000)
  assert.equal((await owner.call("fleet.status@1", { operation })).state, "expired")
  assert.equal(west.inspect().devices.at(-1).state, "quarantined")
  assert.equal(west.inspect().settlements[0].cents, 120)
  assert.equal(east.inspect().leases.length, 0)
})

test("56 — a real preview worker survives pause, restarts with fresh state and is reclaimed after release", async t => {
  const previews = previewPool()
  const { f } = await setup(t, { previews })
  const page = await open(await browserFor(t), f.origin + "/fleet", f.issue())
  const click = name => page.getByRole("button", { name, exact: true }).click()
  await click("Reserve")
  await click("Open preview")
  await page.getByText(/Boot 1 · Visit 1/).waitFor()
  await click("Pause")
  await click("Resume")
  await click("Open preview")
  await page.getByText(/Boot 1 · Visit 2/).waitFor()
  assert.equal(previews.launches, 1)
  await shot(page, "56-fleet")
  await click("Restart")
  await page.getByText("Open an active reservation", { exact: false }).waitFor()
  await click("Open preview")
  await page.getByText(/Boot 2 · Visit 1/).waitFor()
  assert.equal(previews.launches, 2)
  await click("Release")
  await page.getByText("released", { exact: true }).waitFor()
  assert.equal(previews.size, 0)
  await click("Reserve")
  await click("Open preview")
  await page.getByText(/Boot 1 · Visit 1/).waitFor()
  assert.equal(previews.launches, 3)
  await click("Release")
  await page.getByText("released", { exact: true }).nth(1).waitFor()
  assert.equal(previews.size, 0)
  await assert.rejects(f.client().call("fleet.obtain@1", spec), rejected("unknown_revision"))
})

test("56 — only a closed reservation can start a new attempt and simultaneous retry opens one worker", async t => {
  const { f, west } = await setup(t)
  const owner = f.client()
  const first = await owner.call("fleet.obtain@1", spec, { request: "original" })
  const another = { ...spec, after: first.operation }
  await assert.rejects(owner.call("fleet.obtain@1", another), rejected("still_active"))
  const ref = { operation: first.operation }
  await owner.call("fleet.close@1", ref)
  assert.equal((await owner.call("fleet.obtain@1", spec, { request: "original" })).state, "released")
  const [one, two] = await Promise.all([owner.call("fleet.obtain@1", another), owner.call("fleet.obtain@1", another)])
  assert.notEqual(one.operation, first.operation)
  assert.equal(one.operation, two.operation)
  assert.equal(west.inspect().leases.filter(lease => lease.state === "active").length, 1)
  assert.equal(west.inspect().devices.at(-1).resets, 1)
})
