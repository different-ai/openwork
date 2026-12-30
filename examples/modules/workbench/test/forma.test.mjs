import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { daybook, soundAssets } from "../sound/notes.mjs"
import { forma } from "../sound/forma.mjs"
import { describe, handlers, localFile, readProject } from "../sound/readers.mjs"
import { processMix } from "../sound/effects.mjs"
import { fixture, rejected } from "./fixture.mjs"
import { open, browserFor, shot } from "./browser.mjs"

const setup = t => fixture(t, [daybook, forma], { assets: soundAssets() })
const click = (page, name) => page.getByRole("button", { name, exact: true }).click()
const choose = (page, name, data) => page.locator("#file").setInputFiles({ name, mimeType: "application/octet-stream", buffer: data })
const sample = [
  { name: "A", audio: Float32Array.from({ length: 4800 }, (_, i) => .25 * Math.sin(i * .2)), gain: .8, semitones: -2, vocoder: true },
  { name: "B", audio: null, gain: .5, semitones: 0, vocoder: false },
]
const record = async (page, name, index) => {
  await click(page, "Record " + name)
  await page.waitForFunction(i => parseFloat(document.querySelectorAll(".track .subtle")[i].textContent) > .7, index)
  await click(page, "Stop")
}
async function download(page, name) {
  const pending = page.waitForEvent("download")
  await click(page, name)
  return readFileSync(await (await pending).path())
}

test("15 — eligible handler precedence, user isolation, fallback on uninstall and non-executable inputs", async () => {
  const map = new Map()
  const store = { getItem: k => map.get(k), setItem: (k,v) => map.set(k,v), removeItem: k => map.delete(k) }
  const one = handlers(store, { org: "team", actor: "one", app: "desk" })
  const two = handlers(store, { org: "team", actor: "two", app: "desk" })
  one.remember("forma", "forma")
  assert.equal(one.resolve("forma").id, "forma")
  assert.equal(one.resolve("forma", "details").id, "details")
  assert.equal(two.resolve("forma").id, "details")
  assert.throws(() => one.remember("txt", "forma"))
  assert.throws(() => one.resolve("wav", "browser"))
  assert.throws(() => describe("javascript:alert(1)"))
  assert.throws(() => describe("https://id:secret@example.org/"))
  assert.equal(describe({ name: "local.https", size: 4 }).type, "other")
  one.install(false)
  assert.throws(() => one.resolve("forma", "forma"))
  one.install(true)
  assert.equal(one.resolve("forma").id, "details")
  const json = localFile(sample)
  assert.deepEqual(await readProject(new Blob([json])), sample)
  for (const value of [{ ...JSON.parse(json), key: "foreign" }, { ...JSON.parse(json), tracks: [] },
    { ...JSON.parse(json), tracks: [{ ...JSON.parse(json).tracks[0], samples: "AACAfw==" }, JSON.parse(json).tracks[1]] }]) {
    await assert.rejects(readProject(new Blob([JSON.stringify(value)])))
  }
})

test("15 — browser defaults survive reload, uninstall restores file details, links wait for consent and local contents stay in this tab", async t => {
  const f = await setup(t)
  const page = await open(await browserFor(t), f.origin + "/mixer", f.issue())
  await page.getByText("Track A").waitFor()
  const outgoing = []
  page.on("request", req => { if (req.method() !== "GET" || new URL(req.url()).origin !== f.origin) outgoing.push(req.url()) })
  const timeline = Buffer.from(localFile(sample))
  await choose(page, "voice.FORMA", timeline)
  await page.locator("#viewer").selectOption("forma")
  await page.locator("#default").check()
  await click(page, "Open")
  await page.getByText("Opened a local copy in FORMA.").waitFor()
  assert.equal(await page.getByLabel("Vocoder A").isChecked(), true)
  await page.reload()
  await page.getByText("Track A").waitFor()
  await choose(page, "voice.forma", timeline)
  assert.equal(await page.locator("#viewer").inputValue(), "forma")
  await click(page, "Remove FORMA viewer")
  assert.equal(await page.locator("#viewer").inputValue(), "details")
  await click(page, "Open")
  await page.getByText(/voice.forma ·/).waitFor()
  assert.equal(await page.getByText("No take").count(), 2)
  await shot(page, "15-viewers")
  await choose(page, "source.ts", Buffer.from("<img src=/unwanted>"))
  await page.locator("#viewer").selectOption("code")
  await click(page, "Open")
  assert.equal(await page.locator("pre").innerText(), "<img src=/unwanted>")
  assert.equal(await page.locator("img").count(), 0)
  await page.locator("#address").fill("https://example.org/visit")
  await page.locator("#viewer").selectOption("browser")
  await click(page, "Open")
  const external = page.getByRole("link", { name: /Continue to example/ })
  assert.equal(await external.getAttribute("rel"), "noopener noreferrer")
  assert.deepEqual(outgoing, [f.origin + "/v1/call"])
})

test("31 — local effects change the signal, resample at the chosen pitch and use bounded levels", () => {
  const raw = sample[0]
  const processed = processMix(sample)
  assert.ok(processed.length > raw.audio.length)
  assert.ok(processed.some(x => Math.abs(x) > .0005))
  assert.ok(processed.every(x => Number.isFinite(x) && Math.abs(x) <= 1))
  assert.notDeepEqual(processed, processMix([{ ...raw, vocoder: false }]))
  assert.equal(processMix([{ ...raw, semitones: 12 }]).length, raw.audio.length / 2)
})

test("31 — an agent changes the mix, a concurrent local take survives conflict and the owner can withdraw editing authority", async t => {
  const f = await setup(t)
  const agent = f.client("helper", "worker", ["forma.open@1", "forma.adjust@1"])
  const page = await open(await browserFor(t), f.origin + "/mixer", f.issue())
  await page.getByText("Track A").waitFor()
  const bodies = []
  page.on("request", req => { if (req.method() !== "GET") bodies.push(req.postData()) })
  await record(page, "A", 0)
  await page.locator("#delegate").check()
  await click(page, "Save settings")
  await page.getByText("Revision 1 saved by owner").waitFor()
  const key = (await page.locator("#reference").innerText()).slice("Project ".length)
  const row = await agent.call("forma.open@1", { key })
  assert.ok(row.value.tracks[0].take.frames > 33000)
  await assert.rejects(f.client("editor").call("forma.open@1", { key }), rejected("access_denied"))
  const edit = { key, revision: 1, name: "A", level: 42, semitones: 3, vocoder: true }
  const changed = await agent.call("forma.adjust@1", edit, { request: "effect" })
  assert.equal(changed.value.by, "helper")
  assert.equal(changed.revision, 2)
  await assert.rejects(agent.call("forma.adjust@1", edit), rejected("conflict"))
  await record(page, "B", 1)
  const before = JSON.parse(await download(page, "Save .forma"))
  await click(page, "Save settings")
  await page.getByText("helper saved revision 2. Your takes are safe.").waitFor()
  await shot(page, "31-conflict")
  assert.ok(await page.getByRole("button", { name: "Record A" }).isDisabled())
  await click(page, "Use reviewed settings")
  await click(page, "Save settings")
  await page.getByText("Revision 3 saved by owner").waitFor()
  const after = JSON.parse(await download(page, "Save .forma"))
  assert.deepEqual(before.tracks.map(t => t.samples), after.tracks.map(t => t.samples))
  assert.equal(after.tracks[0].level, 42)
  assert.equal(after.tracks[0].semitones, 3)
  assert.equal(after.tracks[0].vocoder, true)
  const stored = await agent.call("forma.open@1", { key })
  assert.equal(stored.revision, 3)
  assert.deepEqual(stored.value.tracks[0].take, row.value.tracks[0].take)
  assert.ok(stored.value.tracks[1].take.frames > 33000)
  assert.ok(bodies.every(body => body.length < 1024 && !/audio|samples|filename|pcm/i.test(body)))
  const count = bodies.length
  await click(page, "Play mix")
  await page.getByText("Playing locally").waitFor()
  await page.keyboard.press("Escape")
  const wav = await download(page, "Export WAV")
  assert.ok(wav.length > 60000)
  assert.equal(bodies.length, count)
  await page.locator("#delegate").uncheck()
  await click(page, "Save settings")
  await page.getByText("Revision 4 saved by owner").waitFor()
  await assert.rejects(agent.call("forma.open@1", { key }), rejected("access_denied"))
  await assert.rejects(agent.call("forma.adjust@1", edit, { request: "effect" }), rejected("access_denied"))
})
