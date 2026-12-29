import assert from "node:assert/strict"
import { test } from "node:test"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { review } from "../source/build.mjs"
import { changes, eject, restore, upgrade } from "../source/eject.mjs"

const children = [
  ["library.toolbar.categories.item", "LibraryCategory", "library-category", "aria-pressed"],
  ["library.inventory.entry", "LibraryEntry", "library-entry", "data-library-integrated-row"],
  ["sidebar.projects.groups.heading", "ProjectGroupsHeading", "project-groups-heading", "aria-expanded"],
]

test("Library and project children eject the native source and can be reviewed and restored independently", async t => {
  const root = await mkdtemp(join(tmpdir(), "portable-children-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  for (const [target, name, key, marker] of children) {
    const dir = join(root, key)
    const file = name + ".tsx"
    await eject(target, dir)
    const original = await readFile(new URL("../../ui/src/react/modules/" + key + ".tsx", import.meta.url), "utf8")
    const source = await readFile(join(dir, file), "utf8")
    assert.equal(source, original.replace('from "./part-contract"', 'from "@openwork/ui/modules"'))
    assert.ok(source.includes('PartProps<"' + target + '">'))
    assert.ok(source.includes(marker))
    assert.doesNotMatch(source, /from ["'](?:@\/|\.)|use[A-Z]|fetch\(|window\.|localStorage/)
    assert.deepEqual((await changes(dir)).localChanges, [])
    const entry = JSON.parse(await readFile(join(dir, "openwork.json"), "utf8"))
    assert.deepEqual(entry.permissions, [])
    assert.equal(entry.server, undefined)
  }
  const spec = join(root, "deployment.json")
  await writeFile(spec, JSON.stringify({
    organizationId: "local",
    apps: [{ id: "office", version: "1.0.0", name: "Office", modules: children.map(([, , key]) => key) }],
  }))
  const before = await review(spec)
  assert.equal(before.metadata.clients.length, 3)
  assert.deepEqual(before.metadata.services, [])
  assert.doesNotMatch(before.client, /@openwork\/ui|@\/|react-app\//)
  assert.match(before.client, /from "react\/jsx-runtime"/)
  const category = join(root, "library-category")
  const file = "LibraryCategory.tsx"
  const source = await readFile(join(category, file), "utf8")
  const owned = source.replace("<button ", '<button data-owned="category" ')
  await writeFile(join(category, file), owned)
  const changed = await review(spec)
  const changedIds = changed.metadata.clients.filter((client, i) => client.digest !== before.metadata.clients[i].digest)
  assert.deepEqual(changedIds.map(client => client.id), ["my-library-category"])
  assert.deepEqual((await changes(category)).localChanges, [file])
  assert.equal((await upgrade(category)).applied, true)
  assert.equal((await review(spec)).digest, changed.digest)
  const restored = await restore(category, file)
  assert.deepEqual(restored.restored, [file])
  assert.equal(await readFile(join(restored.backup, file), "utf8"), owned)
  assert.equal((await review(spec)).digest, before.digest)
})
