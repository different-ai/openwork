import assert from "node:assert/strict"
import { test } from "node:test"
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { review } from "../source/build.mjs"

test("the catalog and a single selected app skip unrelated client initializers", async t => {
  const dir = await mkdtemp(join(tmpdir(), "reviewed-apps-"))
  const events = []
  globalThis.reviewedClientEvents = events
  t.after(async () => {
    delete globalThis.reviewedClientEvents
    await rm(dir, { force: true, recursive: true })
  })
  for (const id of ["office", "field", "shared"]) {
    await mkdir(join(dir, id))
    await writeFile(join(dir, id, "openwork.json"), JSON.stringify({ name: id, client: "./client.ts" }))
    await writeFile(join(dir, id, "client.ts"), [
      'globalThis.reviewedClientEvents.push(' + JSON.stringify(id) + ')',
      'export const settings = { providers: { row: { label: ' + JSON.stringify(id) + ' } } }',
    ].join("\n"))
  }
  const apps = ["office", "field"].map(id => ({ id, name: id, version: "1.0.0", modules: [id, "shared"] }))
  const spec = join(dir, "deployment.json")
  await writeFile(spec, JSON.stringify({ organizationId: "local", apps }))
  const release = await review(spec)
  assert.deepEqual(events, [])
  const { default: load } = await import("data:text/javascript;base64," + Buffer.from(release.client).toString("base64"))
  assert.deepEqual(events, [])
  assert.deepEqual(load.catalog.apps.map(app => app.id), ["office", "field"])
  assert.equal(load.catalog.apps[1].sources[0].exports, undefined)
  await assert.rejects(load("absent"), /Unknown/)
  assert.deepEqual(events, [])
  const first = await load("office")
  assert.deepEqual([...events].sort(), ["office", "shared"])
  assert.equal(first.apps[1].sources[0].exports, undefined)
  assert.equal(first.apps[0].sources[0].exports.settings.providers.row.label, "office")
  const second = await load("field")
  assert.equal(second.apps[1].sources[0].exports.settings.providers.row.label, "field")
  assert.deepEqual([...events].sort(), ["field", "office", "shared"])
  assert.equal(load.catalog.apps[0].sources[0].exports, undefined)
})
