import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { review } from "../source/build.mjs"
import { changes, eject, restore, upgrade } from "../source/eject.mjs"

test("own the actual application frame, navigation and two session layouts independently", async t => {
  const dir = await mkdtemp(join(tmpdir(), "owned-layout-"))
  t.after(() => rm(dir, { force: true, recursive: true }))
  const modules = ["app.layout", "app.layout.navigation", "session.layout", "session.frame"]
  for (const target of modules) {
    const folder = join(dir, target)
    await eject(target, folder)
    const base = JSON.parse(await readFile(join(folder, "upstream.json"), "utf8"))
    assert.deepEqual(base.files[base.file].source.includes('PartProps<"' + target + '">'), true)
    assert.match(base.files[base.file].source, /slots\./)
    assert.deepEqual((await changes(folder)).localChanges, [])
  }
  const app = { id: "team", name: "Team", version: "1.0.0", modules }
  const spec = join(dir, "review.json")
  await writeFile(spec, JSON.stringify({ organizationId: "local", apps: [app] }))
  const built = await review(spec)
  assert.equal(built.metadata.clients.length, modules.length)
  const child = join(dir, "app.layout.navigation")
  const file = join(child, "AppNavigation.tsx")
  const text = await readFile(file, "utf8")
  await writeFile(file, text.replace("return slots.content", "return <nav>{slots.content}</nav>"))
  assert.deepEqual((await changes(child)).localChanges, ["AppNavigation.tsx"])
  const edited = await review(spec)
  assert.notEqual(edited.digest, built.digest)
  const edits = edited.metadata.clients.filter((source, index) => source.digest !== built.metadata.clients[index].digest)
  assert.deepEqual(edits.map(s => s.id), ["my-app-navigation"])
  assert.equal((await upgrade(child)).applied, true)
  assert.match(await readFile(file, "utf8"), /<nav>/)
  await restore(child, "AppNavigation.tsx")
  assert.equal((await review(spec)).digest, built.digest)
})
