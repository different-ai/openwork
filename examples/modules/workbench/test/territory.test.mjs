import test from "node:test"
import assert from "node:assert/strict"
import { fixture, rejected } from "./fixture.mjs"
import { open, browserFor, shot } from "./browser.mjs"
import { territory, territoryAssets, route } from "../territory.mjs"

test("28 — a slow route never supersedes a new selection, and a provider cannot move the pinned stop", async t => {
  const f = await fixture(t, [territory])
  const start = Promise.withResolvers(), release = Promise.withResolvers()
  f.host.bind("tenant", "territory", "route", async input => {
    if (input.first === "market") { start.resolve(); await release.promise }
    return route(input)
  })
  const owner = f.client()
  const key = "tomorrow"
  const choose = (revision, first) => owner.call("territory.select@1", { revision, key, selected: ["north", "market", "kiln"], first, start: 840 })
  const one = await choose(0, "market")
  const late = owner.call("territory.plan@1", one)
  await start.promise
  const two = await choose(1, "north")
  const result = await owner.call("territory.plan@1", two)
  assert.equal(result.result.visits[0].id, "north")
  release.resolve()
  await assert.rejects(late, rejected("stale_route"))
  assert.deepEqual((await owner.call("territory.open@1", { key })).result, result.result)
  await assert.rejects(f.client("editor").call("territory.open@1", { key }), rejected("access_denied"))
  f.host.bind("tenant", "territory", "route", input => route({ ...input, first: "market" }))
  await assert.rejects(owner.call("territory.plan@1", two), rejected("lost_pin"))
})

test("28 — draw a region on the field tablet, resolve a pin conflict and restore the route on reload", async t => {
  const f = await fixture(t, [territory], { assets: territoryAssets() })
  f.host.bind("tenant", "territory", "route", route)
  const page = await open(await browserFor(t), f.origin + "/territory", f.issue("editor", "phone"))
  await page.setViewportSize({ width: 1100, height: 840 })
  await page.getByLabel("First stop").selectOption("garden")
  await page.getByRole("button", { name: "Draw area" }).click()
  const bounds = await page.locator("#map").boundingBox()
  const move = (x, y) => page.mouse.move(bounds.x + x * bounds.width, bounds.y + y * bounds.height, { steps: 5 })
  await move(.03, .03)
  await page.mouse.down()
  await move(.55, .03)
  await move(.55, .98)
  await move(.03, .98)
  await move(.03, .03)
  await page.mouse.up()
  assert.equal(await page.getByLabel("Garden Room", { exact: true }).isChecked(), false)
  const plan = page.getByRole("button", { name: "Plan route" })
  await plan.click()
  await page.getByText(/pinned first stop is outside/).waitFor()
  await page.getByLabel("First stop").selectOption("market")
  await plan.click()
  await page.getByText("1. West Market").waitFor()
  await page.reload()
  await page.getByText("1. West Market").waitFor()
  await shot(page, "28-territory")
  await page.getByLabel("Leave at").fill("16:45")
  await plan.click()
  await page.getByText(/West Market would close/).waitFor()
})
