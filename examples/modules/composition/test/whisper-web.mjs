import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { setTimeout as record } from "node:timers/promises"
import { test } from "node:test"
import { browserFor, shot } from "../../workbench/test/browser.mjs"

test("Whisper Web exports the saved note through the unmodified transcript component", { timeout: 130_000 }, async t => {
  const url = new URL(process.env.OPENWORK_TEST_COMPOSITION_URL)
  assert.equal(url.hostname, "127.0.0.1")
  const microphone = process.env.OPENWORK_TEST_SPEECH_WAV
  assert.ok(microphone)
  const browser = await browserFor(t, { microphone })
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 } })
  const errors = []
  page.on("pageerror", error => errors.push(error.message))
  const button = name => page.getByRole("button", { name, exact: true })
  await page.goto(url.href, { waitUntil: "domcontentloaded" })
  await button("Export transcript").waitFor({ timeout: 50_000 })
  await button("Start dictation").click()
  await button("Transcribe clip").waitFor()
  assert.match(page.url(), /\/daybook\/main\/start$/)
  await button("Record clip").click()
  await page.getByText("Microphone on", { exact: true }).waitFor()
  await record(6_500)
  await button("Stop").click()
  await button("Transcribe clip").click()
  const note = page.locator("[data-source-page] #note")
  await page.waitForFunction(() => !!document.querySelector("[data-source-page] > div")?.shadowRoot?.querySelector("#note")?.value?.trim())
  const text = (await note.inputValue()).trim()
  await button("Save note").click()
  await page.getByText(/Saved .*Revision/).waitFor()
  await button("Export transcript").click()
  await button("Export TXT").waitFor()
  assert.match(page.url(), /\/whisper-web\/main\/start$/)
  await shot(page, "whisper-web-export")
  for (const format of ["TXT", "JSON", "SRT"]) {
    const [download] = await Promise.all([page.waitForEvent("download"), button("Export " + format).click()])
    const output = await readFile(await download.path(), "utf8")
    if (format === "TXT") assert.equal(output, text)
    if (format === "JSON") assert.equal(JSON.parse(output)[0].text, text)
    if (format === "SRT") assert.ok(output.includes(text) && output.includes("-->"))
  }
  await button("Switch OpenWork app").click()
  await page.getByRole("menuitem", { name: "Field Sales" }).click()
  await button("Log a visit").waitFor()
  assert.equal(await button("Export transcript").count(), 0)
  assert.deepEqual(errors, [])
})
