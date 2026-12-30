import assert from "node:assert/strict"
import { test } from "node:test"
import { browserFor } from "../../workbench/test/browser.mjs"

test("a slow or denied service catalog cannot dismiss a newly opened review", { timeout: 120_000 }, async t => {
  const url = new URL(process.env.OPENWORK_TEST_COMPOSITION_URL)
  assert.equal(url.hostname, "127.0.0.1")
  const browser = await browserFor(t)
  for (const denied of [false, true]) {
    const page = await browser.newPage({ viewport: { width: 1360, height: 900 } })
    const button = name => page.getByRole("button", { name, exact: true })
    const gate = Promise.withResolvers()
    await page.route("**/modules/services/*", async route => {
      if (route.request().method() !== "GET") return route.continue()
      await gate.promise
      if (!denied) return route.continue()
      const response = await route.fetch()
      await route.fulfill({ response, status: 403, json: {} })
    })
    try {
      await page.goto(url.href, { waitUntil: "domcontentloaded" })
      const checking = button("Checking app services")
      await checking.waitFor({ timeout: 45_000 })
      assert.ok(await checking.isDisabled())
      assert.equal(await button("Customize app").count(), 0)
      assert.ok(await button("Switch OpenWork app").isEnabled())
    } finally { gate.resolve() }
    await button("Customize app").click()
    const review = page.getByRole("dialog", { name: "Customize Office" })
    await review.waitFor()
    const service = review.getByRole("checkbox", { name: /Team dictation/ })
    if (denied) assert.equal(await service.count(), 0)
    else await service.waitFor()
    await review.getByRole("checkbox", { name: "Waveform icon" }).click()
    await review.getByText("1 UI change", { exact: true }).waitFor()
    await button("Cancel").click()
    await page.close()
  }
})
