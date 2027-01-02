import assert from "node:assert/strict"
import { test } from "node:test"
import { chromium } from "playwright-core"
import { preview } from "../preview.mjs"

test("the studio fills the desktop panel, plays and reopens with the edited chords", async t => {
  const { origin, close } = await preview()
  t.after(close)
  const executablePath = process.env.OPENWORK_TEST_CHROMIUM ||
    (process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : undefined)
  const browser = await chromium.launch({ executablePath, headless: true, chromiumSandbox: true, args: ["--mute-audio"] })
  t.after(() => browser.close())
  const page = await browser.newPage()
  const requests = [], errors = []
  page.on("pageerror", error => errors.push(error.message))
  page.on("request", request => requests.push(request.url()))
  page.setDefaultTimeout(15_000)
  const button = name => page.getByRole("button", { name, exact: true })
  const chords = page.locator(".dr-chord-strip span")

  async function checkLayout() {
    // Attaching the buttons isn't enough: a size container inside an auto-sized
    // page can have a height of zero while its children still have dimensions.
    await page.waitForFunction(() => {
      const rect = selector => document.querySelector(selector)?.getBoundingClientRect()
      const panel = rect("main"), wrapper = rect("[data-source-page]")
      const room = rect("[data-disco-room]"), layout = rect(".dr-layout")
      return panel && wrapper && room && layout && room.height > 0 &&
        Math.abs(room.height - (panel.bottom - wrapper.top)) < 1 &&
        Math.abs(layout.height - room.height) < 1 && Math.abs(layout.width - panel.width) < 1
    })
    await button("Play demo").click({ trial: true })
  }

  await page.goto(origin)
  await checkLayout()
  await page.evaluate(() => {
    const banner = document.createElement("div")
    banner.dataset.extensionUpdate = "disco-room"
    banner.style.height = "48px"
    document.querySelector("main").prepend(banner)
  })
  await checkLayout()
  await page.setViewportSize({ width: 390, height: 780 })
  await checkLayout()
  await page.evaluate(() => { document.querySelector("[data-extension-update]").style.height = "72px" })
  await checkLayout()
  await page.evaluate(() => document.querySelector("[data-extension-update]").remove())
  await checkLayout()
  await page.setViewportSize({ width: 1440, height: 900 })
  await checkLayout()
  assert.ok((await page.locator(".dr-stage").boundingBox()).height > 400)

  await button("Play demo").click()
  await page.getByText("Synthetic voice B", { exact: true }).waitFor()
  await button("Enable Kick").click()
  await button("Pause").click()
  await button("Play demo").waitFor()
  const direction = page.getByLabel("Musical direction")
  await direction.fill("Two bars of A minor seven, then G major seven")
  await direction.press("Enter")
  await button("Pause").click()
  const expected = ["Am7", "Am7", "Gmaj7", "Gmaj7"]
  assert.deepEqual(await chords.allTextContents(), expected)
  await button("Back to chat").click()
  await button("Reopen Disco Room").click()
  await checkLayout()
  assert.deepEqual(await chords.allTextContents(), expected)
  assert.deepEqual(errors, [])
  assert.deepEqual(requests.sort(), [origin + "/", origin + "/preview.mjs", origin + "/release.mjs"])
})
