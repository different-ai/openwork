import { test } from "bun:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { inflateSync } from "node:zlib"
import { demoBars, stageTour } from "../directions"
import { makeHum, type DemoInputs } from "../example"
import { autosave, parseProject, project, restore } from "../files"
import { labels, parameters } from "../intent"
import { isTakeRequest, prepareRecognizer, recognize, requiredConfidence } from "../listen"
import { unpack } from "../packed"
import { factory } from "../score"
import { buildSong } from "../song"
import { speakers, timings } from "../speakers"
import { verse } from "../verse"
import { melodyFrom } from "../voice"

test("the three embedded assets decode to the expected audio and numeric weights", async () => {
  const hash = (data: Uint8Array) => createHash("sha256").update(data).digest("hex")
  assert.equal(hash(unpack(speakers)), "b153e5c2a0a0d458bd3d1cb86bde8bb58f1d6684d0663ad62757596b23830131")
  assert.equal(hash(unpack(verse)), "b398f6e9567b00f8bf714f18020b3b176371b4caf2c0dd675f8cc76a8ebacfff")
  const weights = inflateSync(unpack(parameters), { maxOutputLength: 300000 })
  assert.equal(hash(weights), "fae874d392dc1d9ba0dda02926aa1e4c2578a60040cb192259dae870f5196d28")
  await prepareRecognizer()
  assert.equal(labels.length, 160)
  assert.throws(() => recognize(new Float32Array(16000), 16000), /hear a command/)
})

test("initiating a take requires stronger speech evidence than changing the mix", () => {
  for (const phrase of ["Record vocals", "Hum a melody"]) {
    assert.ok(isTakeRequest(phrase))
    assert.ok(requiredConfidence(phrase) > requiredConfidence("Mute drums"))
  }
  assert.ok(!isTakeRequest("Mute vocals"))
  assert.ok(requiredConfidence("Stop listening") < requiredConfidence("Mute drums"))
})

test("the demo scores a synthetic hum and preserves an imported vocal instead of playing over it", () => {
  const hum = makeHum()
  const lead = melodyFrom(hum, ["Am7", "Am7", "Gmaj7", "Gmaj7"], true)
  const inputs: DemoInputs = { hum, lead, vocal: { ...hum, example: "vocal" }, guides: [] }
  const score = factory()
  const tour = stageTour(score, inputs)
  const at = (bar: number) => tour.find(row => row.at === bar * 16)?.score
  assert.equal(demoBars(true), 28)
  assert.equal(timings.length, 9)
  assert.ok(timings.every(([bar, step]) => at(bar) && step <= bar * 16))
  assert.equal(at(12)?.take, hum)
  assert.equal(at(16)?.melody.length, 16)
  assert.equal(at(16)?.take, null)
  assert.equal(at(20)?.take, inputs.vocal)
  assert.equal(at(24)?.vocal, "Double")

  const imported = parseProject(project({ ...score, take: hum })).score
  assert.equal(imported.take?.example, undefined)
  const fallback = stageTour(imported, inputs)
  assert.equal(demoBars(false), 22)
  for (const row of fallback) {
    assert.equal(row.score.take, imported.take)
    assert.equal(row.score.parts.voice.on, false)
  }
})

test("autosave restores this member's arrangement without saving any vocal samples", () => {
  const score = factory()
  score.take = makeHum()
  score.parts.voice.on = true
  score.bpm = 107
  const sections = buildSong(score)
  const stored = new Map<string, string>()
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: stored.get.bind(stored), setItem: stored.set.bind(stored) },
  })
  try {
    assert.ok(autosave(score, "first", sections))
    assert.equal(stored.size, 1)
    assert.doesNotMatch([...stored.values()][0], /pcm16|"take"|"data"/)
    assert.equal(restore("first").sections.length, 6)
    assert.equal(restore("first").score.bpm, 107)
    assert.equal(restore("first").score.take, null)
    assert.equal(restore("first").score.parts.voice.on, false)
    assert.deepEqual(restore("second").sections, [])
    assert.ok(parseProject(project(score, sections)).score.take)
  } finally {
    if (original) Object.defineProperty(globalThis, "localStorage", original)
    else Reflect.deleteProperty(globalThis, "localStorage")
  }
})
