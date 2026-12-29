import test from "node:test"
import assert from "node:assert/strict"
import { fixture, rejected } from "./fixture.mjs"
import { browserFor, open, shot } from "./browser.mjs"
import { player } from "../player/operations.mjs"
import { playerAssets } from "../assets.mjs"

test("34 — two HTML players, one selected instance, bidirectional position without a seek loop", async t => {
  const f = await fixture(t, [player], { assets: playerAssets() })
  const browser = await browserFor(t)
  const page = await open(browser, f.origin + "/transcript", f.issue())
  await page.getByText("Connected", { exact: true }).waitFor()
  const studio = page.locator("#studio")
  const second = page.locator("#second")
  const original = await studio.evaluate(media => media.currentTime)
  const key = await second.getAttribute("data-instance")
  assert.notEqual(key, await studio.getAttribute("data-instance"))
  await page.getByLabel("Follow player").selectOption({ index: 1 })
  await page.getByText(/Keep this transition/).click()
  await page.waitForFunction(() => Math.abs(document.querySelector("#second").currentTime - 4) < 0.1).catch(async error => {
    t.diagnostic(JSON.stringify(await second.evaluate(m => ({ at: m.currentTime, duration: m.duration, seekable: m.seekable.length, ready: m.readyState }))))
    t.diagnostic(await page.locator("[role=alert]").textContent())
    t.diagnostic(JSON.stringify(await f.client().call("player.observe@1", { key })))
    await shot(page, "debug-player")
    throw error
  })
  assert.equal(await studio.evaluate(media => media.currentTime), original)
  await second.evaluate(media => { media.currentTime = 6.5 })
  await page.locator('[aria-current="true"]').filter({ hasText: "final shot" }).waitFor()
  const observed = await f.client().call("player.observe@1", { key })
  assert.equal(observed.applied, 1)
  assert.equal(observed.time, 6.5)
  await assert.rejects(f.client("guest").call("player.control@1", { key, asset: "demo-v1", verb: "seek", time: 2 }), rejected("access_denied"))
  await assert.rejects(f.client().call("player.control@1", { key, asset: "other", verb: "seek", time: 2 }), rejected("wrong_asset"))
  await page.mouse.move(1, 1)
  await page.waitForFunction(() => [...document.querySelectorAll("video")].every(media => !media.seeking && media.readyState >= 3))
  await shot(page, "34-transcript")
  await page.close()
})
