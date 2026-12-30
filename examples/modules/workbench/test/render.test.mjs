import assert from "node:assert/strict"
import test from "node:test"
import { join } from "node:path"
import { digest, fingerprint } from "../../../../packages/module-host/index.mjs"
import { fixture, rejected } from "./fixture.mjs"
import { open, browserFor, shot } from "./browser.mjs"
import { startBlender } from "../render/blender.mjs"
import { lighting, bindScene } from "../render/lighting.mjs"
import { studio } from "../render/studio.mjs"
import { bindFarm, serveFarm } from "../render/farm.mjs"
import { renderAssets } from "../render/assets.mjs"

const key = "ceramics"
const model = { dimensions: { diameter: 124, height: 160, flutes: 28, unit: "mm" }, object: "Flute", light: "window" }
const target = ({ object, revision, scene }) => ({ object, revision, scene })
const actualImages = async page => {
  await page.waitForFunction(() => document.images.length === 3 && Array.from(document.images).every(image => image.naturalWidth === 432))
}

test("37 — three real previews leave the Blender scene alone, apply is selection- and revision-bound", async t => {
  const device = await startBlender()
  t.after(() => device.close())
  const f = await fixture(t, [lighting], { assets: renderAssets() })
  bindScene(f.host, "tenant", "owner", device)
  const owner = f.client()
  await assert.rejects(f.client("editor").call("lighting.inspect@1"), rejected("device_owner"))
  const inspect = () => owner.call("lighting.inspect@1", {}, { request: "inspect" })
  const first = await inspect()
  const comparison = await owner.call("lighting.compare@1", target(first))
  assert.deepEqual(await owner.call("lighting.inspect@1"), first)
  assert.equal(new Set(Object.values(comparison.images).map(digest)).size, 3)
  const apply = { ...target(first), preview: comparison.preview, light: "moon" }
  await owner.call("lighting.select@1", { object: "Pebble" })
  assert.equal((await inspect()).object, "Pebble")
  await assert.rejects(owner.call("lighting.apply@1", apply), rejected("stale_scene"))
  await owner.call("lighting.select@1", { object: first.object })
  await assert.rejects(owner.call("lighting.apply@1", apply), rejected("stale_scene"))
  const browser = await browserFor(t)
  const page = await open(browser, f.origin + "/lighting", f.issue())
  page.setDefaultTimeout(25_000)
  await page.getByLabel("Object").selectOption("Pebble")
  await page.getByRole("button", { name: "Compare three lights" }).click()
  await actualImages(page)
  await shot(page, "37-lighting")
  await page.getByRole("button", { name: "Apply amber rim" }).click()
  await page.getByText(/Applied to Pebble/).waitFor()
  const edited = await owner.call("lighting.inspect@1")
  assert.equal(edited.energy, 700)
  assert.equal(edited.light, "amber")
  assert.equal(edited.object, "Pebble")
  assert.equal((await owner.call("lighting.select@1", { object: first.object })).light, "window")
})

test("38, 58 — stage versioned geometry to a separate renderer and reopen three actual PNGs on a review device", async t => {
  const renderer = await startBlender()
  t.after(() => renderer.close())
  const f = await fixture(t, [studio], { assets: renderAssets() })
  const farm = await serveFarm(renderer, { filename: join(f.root, "farm.sqlite") })
  t.after(() => farm.close())
  assert.notEqual(f.origin, farm.origin)
  assert.deepEqual((await farm.client.discover()).operations.map(op => op.action), ["farm.profile@1", "farm.render@1"])
  bindFarm(f.host, "tenant", farm.client, "workshop")
  const browser = await browserFor(t)
  const page = await open(browser, f.origin + "/studio", f.issue())
  page.setDefaultTimeout(25_000)
  for (const [revision, height] of [[1, 105], [2, 168], [3, 256]]) {
    await page.getByLabel("Height (mm)").fill(String(height))
    await page.getByRole("button", { name: "Render · $8 cap" }).click()
    await page.getByText("Revision " + revision + " · Ready").waitFor()
  }
  await actualImages(page)
  await shot(page, "38-workshop")
  await page.close()
  await f.stop()
  await f.start()
  const scopes = ["studio.open@1", "studio.asset@1"]
  const review = await open(browser, f.origin + "/studio", f.issue("reviewer", "phone", scopes), true)
  await review.setViewportSize({ width: 900, height: 1100 })
  await actualImages(review)
  await shot(review, "58-tablet")
  assert.equal(await review.getByRole("button").count(), 0)
  const reader = f.client("reviewer", "phone", scopes)
  const state = await reader.call("studio.open@1", { key })
  assert.deepEqual(state.assets.map(asset => asset.revision), [3, 2, 1])
  assert.equal(new Set(state.assets.map(a => a.content)).size, 3)
  for (const ref of state.assets) {
    const record = await reader.call("studio.asset@1", { key, revision: ref.revision })
    assert.equal(digest(Buffer.from(record.png, "base64")), ref.content)
    assert.equal(fingerprint(record.model), ref.digest)
    assert.equal(ref.cents, 240)
  }
  await assert.rejects(f.client("guest").call("studio.asset@1", { key, revision: 3 }), rejected("access_denied"))
  await assert.rejects(reader.call("studio.render@1", { key, revision: 3, ceiling: 800 }), rejected("missing_permission"))
})

test("38, 58 — reject an unenforceable or insufficient cap before rendering and ignore superseded versions", async t => {
  const f = await fixture(t, [studio])
  const owner = f.client()
  const save = revision => owner.call("studio.choose@1", { key, revision, model })
  const render = (ceiling = 800) => owner.call("studio.render@1", { key, revision: 1, ceiling })
  const invalid = { ...model, dimensions: { ...model.dimensions, unit: "inch" } }
  await assert.rejects(owner.call("studio.choose@1", { key, revision: 0, model: invalid }), rejected("invalid"))
  await assert.rejects(owner.call("studio.choose@1", { key, revision: 0, model: { ...model, script: "arbitrary" } }), rejected("invalid"))
  await save(0)
  const waiting = Promise.withResolvers(), started = Promise.withResolvers()
  let calls = 0
  const renderer = { async send() { calls++; started.resolve(); return waiting.promise } }
  for (const [firm, cents] of [[false, 1], [true, 801], [true, 570]]) {
    const service = await serveFarm(renderer, { firm, cents })
    bindFarm(f.host, "tenant", service.client, "workshop")
    t.after(() => service.close())
    await assert.rejects(render(firm && cents <= 800 ? 569 : 800), rejected("over_budget"))
    assert.equal(calls, 0)
  }
  const late = render()
  await started.promise
  await save(1)
  waiting.resolve({ png: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString("base64") })
  assert.equal((await late).selected, false)
  const current = await owner.call("studio.open@1", { key })
  assert.equal(current.revision, 2)
  assert.equal(current.selected, null)
  assert.equal(current.assets[0].revision, 1)
  assert.equal(calls, 1)
  await assert.rejects(render(), rejected("stale_revision"))
})
