import { readFileSync } from "node:fs"
import test from "node:test"
import assert from "node:assert/strict"
import { digest } from "../../../../packages/module-host/index.mjs"
import { fixture, rejected } from "./fixture.mjs"
import { browserFor, open, shot } from "./browser.mjs"
import { player } from "../player/operations.mjs"
import { screeningAssets } from "../screening.mjs"

test("35 — no contract changes, repeated slide event plays once on a separate audience screen", async t => {
  for (const [file, hash] of Object.entries({
    "adapter.mjs": "5302939f2ba7e56038d47378fe48353fa76ed32d47650d8c2c4b603fba7f5fa3",
    "operations.mjs": "fec95ece9ad45cfd078f0f8e5b8c00f600a6c570da58be75e3aa38b5cf8a9185",
  })) assert.equal(digest(readFileSync(new URL("../player/" + file, import.meta.url))), hash)
  const f = await fixture(t, [player], { assets: screeningAssets() })
  const browser = await browserFor(t)
  const scopes = ["player.open@1", "player.listen@1", "player.report@1", "player.close@1"]
  const screen = await open(browser, f.origin + "/screen#player=hall&controller=owner", f.issue("guest", "phone", scopes))
  await screen.locator("video[data-instance]").waitFor()
  const presenter = await open(browser, f.origin + "/slides#player=hall", f.issue())
  await presenter.getByText("Palette and transition").dblclick()
  await screen.waitForFunction(() => { const m = document.querySelector("video"); return !m.paused && m.currentTime >= 2 })
  assert.equal(await screen.locator("button,input,textarea,[contenteditable],video[controls]").count(), 0)
  assert.equal(await screen.locator("body").innerText(), "")
  await assert.rejects(f.client("guest", "phone", scopes).call("player.observe@1", { key: "hall" }), rejected("missing_permission"))
  await shot(presenter, "35-presenter")
  await shot(screen, "35-audience")
  await screen.waitForFunction(() => document.querySelector("video").paused)
  const end = await screen.locator("video").evaluate(m => m.currentTime)
  assert.ok(end >= 5.4 && end < 5.9, String(end))
  assert.equal((await f.client().call("player.observe@1", { key: "hall" })).applied, 1)
})
