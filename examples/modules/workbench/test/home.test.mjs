import assert from "node:assert/strict"
import test from "node:test"
import { join } from "node:path"
import { fixture, rejected } from "./fixture.mjs"
import { browserFor, open, shot } from "./browser.mjs"
import { deviceBridge, bindDevice } from "../home/bridge.mjs"
import { rooms, home, wakeHome } from "../home/operations.mjs"
import { homeAssets } from "../home/assets.mjs"
import { workspace } from "../workspace.mjs"

const device = "living"
const views = [{ view: "home", requires: ["home.layout@1", "home.read@1", "home.history@1"] }]
async function setup(t) {
  const f = await fixture(t, [home, workspace], { assets: homeAssets(), config: {
    rules: { views, home: { owner: rooms.map(item => item.id), editor: ["kitchen"], helper: [device], timer: [device] } },
  } })
  const bridge = await deviceBridge(rooms.map(item => item.id), join(f.root, "bridge.db"))
  t.after(() => bridge.close())
  const attach = () => bindDevice(f.host, "tenant", bridge)
  attach()
  const worker = () => f.client("timer", "worker", ["home.layout@1", "home.switch@1"])
  return { f, bridge, attach, worker }
}

test("21, 22 — an actual lost controller response, one switch action and three separately authorized actors", async t => {
  const { f, bridge, attach, worker } = await setup(t)
  const owner = f.client()
  bridge.loseReply()
  const input = { device, on: true }
  const first = await owner.call("home.switch@1", input, { request: "lights" })
  assert.equal(bridge.reads, 2)
  assert.equal(first.revision, 1)
  assert.deepEqual(await owner.call("home.switch@1", input, { request: "lights" }), first)
  assert.equal(bridge.reads, 2)
  const helper = f.client("helper", "worker", ["home.switch@1"])
  await assert.rejects(helper.call("home.switch@1", { device: "studio", on: true }), rejected("access_denied"))
  await assert.rejects(worker().call("home.switch@1", input), rejected("routine_required"))
  await helper.call("home.switch@1", { device, on: false })
  const routine = await owner.call("home.schedule@1", { ...input, after: 2 })
  assert.deepEqual(await wakeHome(worker()), [])
  await f.stop()
  await f.start()
  attach()
  f.advance(2200)
  const routineClient = worker()
  await wakeHome(routineClient)
  assert.deepEqual(await wakeHome(routineClient), [])
  const state = await f.client().call("home.read@1", { device })
  assert.equal(state.revision, 3)
  assert.equal(state.on, true)
  assert.deepEqual((await f.client().call("home.history@1", { device })).map(item => item.actor), ["timer", "helper", "owner"])
  await assert.rejects(routineClient.call("home.switch@1", { device, on: false, alarm: routine.key }, { request: routine.key }), rejected("request_conflict"))
  const page = await open(await browserFor(t), f.origin + "/home", f.issue())
  await page.getByText("Living room on · timer").waitFor()
  await page.getByRole("switch", { name: "Studio" }).click()
  await page.getByText("2 of 4 lights on").waitFor()
  await page.getByText("Start here").click()
  await page.getByText("Startup view saved").waitFor()
  assert.equal((await f.client().call("workspace.open@1")).start, "home")
  assert.equal((await f.client("owner", "phone").call("workspace.open@1")).start, null)
  await shot(page, "21-home")
})

test("rechecking the same read after a switch returns the current state", async t => {
  const { f, bridge } = await setup(t)
  const owner = f.client()
  const refresh = () => owner.call("home.read@1", { device }, { request: "refresh" })
  assert.equal((await refresh()).on, false)
  await owner.call("home.switch@1", { device, on: true })
  const after = await refresh()
  assert.equal(after.on, true)
  assert.equal(after.revision, 1)
  assert.equal(bridge.reads, 4)
})

test("40 — scheduled work cannot bypass a shift ending or a withdrawn controller binding", async t => {
  const { f, bridge, worker, attach } = await setup(t)
  f.host.configure("tenant", { ...f.settings, hours: { from: 9, until: 15 } })
  await f.client().call("home.schedule@1", { device, on: true, after: 3600 })
  const timer = f.client("timer", "worker", ["home.layout@1", "home.switch@1"], "tenant", { ttl: 7200000 })
  f.advance(3600000)
  await assert.rejects(wakeHome(timer), rejected("outside_hours"))
  f.host.configure("tenant", f.settings)
  const stop = attach()
  stop()
  await assert.rejects(wakeHome(worker()), rejected("binding_missing"))
  assert.equal(bridge.reads, 0)
})
