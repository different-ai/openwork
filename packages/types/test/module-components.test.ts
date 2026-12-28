import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { test } from "node:test"
import { composerSources, defineModule, moduleManifest, moduleSet, reviewVoiceUpdate, select } from "../src/modules.ts"

const base = {
  id: "desk", name: "Desk", version: "1", reason: "Write a note.", actions: [],
  permissions: ["composer.replace" as const, "composer.style" as const],
}
const read = async (id: string) => moduleManifest.parse(JSON.parse(await readFile(
  new URL("../../../examples/modules/" + id + "/openwork.json", import.meta.url), "utf8",
)))

test("01, 02, 17 — controls, parent and provider can be installed separately and composed", async () => {
  const samples = await Promise.all(["one-button", "attach-files", "local-speech", "field-notes"].map(read))
  assert.equal(moduleSet.parse(samples).length, 4)
  for (const manifest of samples) assert.throws(() => moduleManifest.parse({ ...manifest, permissions: [] }))
  assert.equal(defineModule(base, select("composer.button.plus").modify("hidden")).modifications?.["composer.button.plus"], "hidden")
  const provider = await read("local-speech")
  for (const binding of ["https://service.invalid", "../remote", "", "a?token=1"]) {
    assert.throws(() => moduleManifest.parse({ ...provider, speech: { ...provider.speech, binding } }))
  }
  assert.throws(() => moduleManifest.parse({ ...provider, speech: { ...provider.speech, url: "https://service.invalid" } }))
  assert.throws(() => moduleManifest.parse({ ...base, modifications: { "composer.button.voice": { action: "chat.send", when: "empty", appearance: "label" } } }))
  assert.throws(() => moduleManifest.parse({ ...base, permissions: ["composer.style"], modifications: samples[0]?.modifications }))
})

test("50 — a public voice source has its own upstream revision and a three-way review", async () => {
  const unit = composerSources()["composer.button.voice"]
  const saved = (await read("one-button")).modifications?.["composer.button.voice"]
  assert.ok(saved)
  assert.deepEqual(unit.dependencies, ["dictation.toggle"])
  assert.deepEqual(reviewVoiceUpdate(unit, saved).changes, [])
  const next = { ...unit, version: unit.version + 1, source: { ...unit.source, appearance: "label" as const } }
  const review = reviewVoiceUpdate(unit, saved, next)
  assert.deepEqual(review.changes, [{ field: "appearance", from: "icon", to: "label", local: "label" }])
  assert.deepEqual(review.source, saved)
  assert.equal(unit.source.appearance, "icon")
  assert.equal(reviewVoiceUpdate(unit, unit.source, next).source.appearance, "label")
  assert.throws(() => reviewVoiceUpdate(next, saved, unit))
  assert.throws(() => reviewVoiceUpdate(unit, saved, { ...next, version: unit.version }))
})

test("17 — installing local dictation alone cannot silently opt in to transcript correction", async () => {
  const manifest = await read("polished-dictation")
  assert.throws(() => moduleManifest.parse({ ...manifest, permissions: ["speech.local"] }))
  assert.throws(() => moduleManifest.parse({ ...manifest, permissions: ["speech.correct"] }))
  assert.throws(() => moduleManifest.parse({ ...manifest, speech: { ...manifest.speech, correction: "https://service.invalid" } }))
})

test("a Library launcher is a reviewed name and never a manifest URL", async () => {
  const manifest = await read("workbench")
  assert.throws(() => moduleManifest.parse({ ...manifest, permissions: ["library.add"] }))
  for (const views of [
    [{ binding: "http://127.0.0.1:25200", label: "Start" }],
    [{ binding: "studio", label: "First" }, { binding: "studio", label: "Second" }],
    [{ binding: "studio", label: "Launch", url: "https://service.invalid" }],
  ]) {
    assert.throws(() => moduleManifest.parse({ ...manifest, surfaces: { library: { title: "Apps", buttons: [], views } } }))
  }
})

test("07 — only a local text transformation can request an edit to a selection", async () => {
  const manifest = await read("rewrite-selection")
  assert.throws(() => moduleManifest.parse({ ...manifest, permissions: [] }))
  const invalid = { ...manifest, permissions: ["composer.read", "composer.insert", "composer.rewrite"] }
  for (const update of [{ input: "draft" }, { result: "insert" }, { kind: "insert", code: undefined }]) {
    assert.throws(() => moduleManifest.parse({ ...invalid, actions: [{ ...manifest.actions[0], ...update }] }))
  }
})
