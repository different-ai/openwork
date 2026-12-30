import test from "node:test"
import assert from "node:assert/strict"
import { setTimeout as elapsed } from "node:timers/promises"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fixture, rejected } from "./fixture.mjs"
import { open, browserFor, shot } from "./browser.mjs"
import { daybook, soundAssets } from "../sound/notes.mjs"
import { DoubleClap } from "../sound/gesture.mjs"
import { assemble, mix, rate, wav } from "../sound/pcm.mjs"

const setup = t => fixture(t, [daybook], { assets: soundAssets(), config: { rules: { localSpeech: true } } })
const click = (page, name) => page.getByRole("button", { name, exact: true }).click()
const actions = page => {
  const list = []
  page.on("request", req => { if (req.url().endsWith("/v1/call")) list.push(req.postDataJSON().action) })
  return list
}

test("16 — a local F8 foot-switch binding is confined to one editor and drops queued input on blur and emergency stop", async t => {
  const f = await setup(t)
  const page = await open(await browserFor(t), f.origin + "/daybook", f.issue())
  const text = page.getByRole("textbox", { name: "Notes", exact: true })
  await click(page, "Arm pedal")
  await page.keyboard.press("F8")
  await page.getByLabel("Note title").focus()
  await elapsed(180)
  assert.equal(await text.inputValue(), "")
  await text.focus()
  await page.keyboard.press("F8")
  await page.keyboard.press("Escape")
  await elapsed(180)
  assert.equal(await text.inputValue(), "")
  await click(page, "Arm pedal")
  await page.keyboard.press("F8")
  await page.waitForFunction(() => document.querySelector("textarea").value.startsWith("["))
  assert.equal((await text.inputValue()).split("[").length, 2)
  await shot(page, "16-foot")
})

test("18 — stop immediately, preserve a newer note through a stalled transcription and retrieve only authorized notes after restart", async t => {
  const f = await setup(t)
  const waiting = Promise.withResolvers()
  const started = Promise.withResolvers()
  f.host.bind("tenant", "daybook", "speech", async ({ clip }) => {
    assert.equal(Buffer.from(clip, "base64").readUInt32BE(0), 0x1a45dfa3)
    started.resolve()
    return waiting.promise
  })
  const browser = await browserFor(t)
  const page = await open(browser, f.origin + "/daybook", f.issue())
  const calls = actions(page)
  const text = page.getByRole("textbox", { name: "Notes", exact: true })
  await text.fill("Confirm the shipping window before noon.")
  await click(page, "Record clip")
  await page.getByText("Recording", { exact: true }).waitFor()
  await page.getByText("00:01", { exact: true }).waitFor()
  await shot(page, "18-daybook")
  await click(page, "Stop")
  await page.getByText("Microphone off").waitFor()
  assert.ok(!calls.includes("daybook.transcribe@1"))
  await click(page, "Transcribe on this computer")
  await started.promise
  await click(page, "Record clip")
  await page.getByText("Recording", { exact: true }).waitFor()
  await page.keyboard.press("Escape")
  await page.getByText("Microphone off").waitFor()
  waiting.resolve({ text: "Obsolete transcript" })
  await click(page, "Save note")
  await page.getByText("Saved · Revision 1").waitFor()
  const [item] = await f.client().call("daybook.list@1")
  await assert.rejects(f.client("guest").call("daybook.open@1", { key: item.key }), rejected("access_denied"))
  await page.close()
  await f.stop()
  await f.start()
  const notes = await open(browser, f.origin + "/daybook", f.issue())
  await notes.getByRole("button", { name: /Field visit ·/ }).click()
  await notes.getByText("Saved · Revision 1").waitFor()
  assert.equal(await notes.locator("textarea").inputValue(), "Confirm the shipping window before noon.")
  assert.equal(await notes.locator("audio").isVisible(), false)
})

test("19 — local impulse detector ignores continuous speech-like noise, single claps, and pairs during cooldown", () => {
  const detector = new DoubleClap()
  const times = []
  for (let i = 0; i < 1000; i++) {
    const active = i >= 18 && i < 90 || [140, 141, 205, 206, 238, 239, 277, 308, 600, 634].includes(i)
    if (detector.observe(i / 100, active ? .33 : 0, active ? .55 : 0)) times.push(i)
  }
  assert.equal(times.length, 2)
  assert.ok(times[0] > 238 && times[0] < 250)
  assert.ok(times[1] > 634)
})

test("19 — two pairs of synthetic claps on an actual worklet, one authorized event and no audio transport", async t => {
  const f = await setup(t)
  const signal = new Float32Array(rate * 5)
  for (const when of [.6, .9, 1.14, 1.44]) {
    const start = Math.round(when * rate)
    for (let i = 0; i < 800; i++) signal[start + i] = .94 * Math.sin(i * 1.57) * (1 - i / 800)
  }
  const microphone = join(f.root, "pulses.wav")
  writeFileSync(microphone, new Uint8Array(wav(signal)))
  const browser = await browserFor(t, { microphone })
  const page = await open(browser, f.origin + "/daybook", f.issue())
  const registered = actions(page)
  await click(page, "Listen for claps")
  await page.getByText("Listening locally").waitFor()
  await page.getByText("Cooling down").waitFor()
  await page.waitForFunction(() => document.querySelector("textarea").value.includes("Clap marker"))
  await elapsed(750)
  await shot(page, "19-clap")
  await click(page, "Pause listening")
  await page.getByText("Microphone off").waitFor()
  assert.deepEqual(registered.filter(action => action !== "daybook.list@1"), ["daybook.mark@1"])
  await assert.rejects(f.client().call("daybook.mark@1", { source: "double-clap" }), rejected("cooldown"))
  const other = f.client("editor", "phone", ["daybook.list@1"])
  await assert.rejects(other.call("daybook.mark@1", { source: "double-clap" }), rejected("missing_permission"))
})

test("30 — align sample frames, apply individual gain and clip safely when writing mono PCM", () => {
  const one = assemble([{ offset: 2, samples: new Float32Array([1, -.75]) }])
  const samples = mix([{ audio: one, gain: 1 }, { audio: Float32Array.of(.5, 0, .25, -.25), gain: .5 }])
  assert.deepEqual([...samples], [.25, 0, 1, -.875])
  const data = Buffer.from(wav(samples))
  assert.equal(data.readUInt32LE(24), rate)
  assert.equal(data.readInt16LE(48), 32767)
  assert.equal(data.readUInt32LE(40), 8)
})

test("30 — record two independent takes, monitor, undo the second and export using only a browser audio clock", async t => {
  const f = await setup(t)
  const page = await open(await browserFor(t), f.origin + "/mixer", f.issue())
  await page.getByText("Track A", { exact: true }).waitFor()
  const calls = actions(page)
  await page.getByLabel(/Monitor mic/).check()
  for (const name of ["A", "B"]) {
    await click(page, "Record " + name)
    await page.getByText("Recording " + name).waitFor()
    await page.waitForFunction(i => parseFloat(document.querySelectorAll(".track .subtle")[i].textContent) > .65, name === "A" ? 0 : 1)
    await click(page, "Stop")
  }
  await shot(page, "30-mixer")
  await click(page, "Play mix")
  await page.getByText("Playing locally").waitFor()
  await page.keyboard.press("Escape")
  const download = async () => {
    const pending = page.waitForEvent("download")
    await click(page, "Export WAV")
    const data = readFileSync(await (await pending).path())
    assert.equal(data.subarray(0, 4).toString(), "RIFF")
    assert.equal(data.readUInt32LE(40), data.length - 44)
    assert.ok(data.length > 48000 && data.subarray(44).some(x => x))
    return data
  }
  const two = await download()
  await click(page, "Undo take")
  assert.equal(await page.getByText("No take").count(), 1)
  const one = await download()
  assert.ok(!two.equals(one))
  assert.deepEqual(calls, [])
})
