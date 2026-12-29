import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { review } from "../source/build.mjs"
import { catalog, changes, eject, restore, upgrade } from "../source/eject.mjs"

test("owned provider presentation upgrades independently of its entry and restores to the actual native row", async t => {
  const root = await mkdtemp(join(tmpdir(), "owned-provider-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dir = join(root, "row")
  const target = "settings.providers.row"
  const file = "ProviderRow.tsx"
  const read = name => readFile(join(dir, name), "utf8")
  const put = (name, value) => writeFile(join(dir, name), value)
  const current = catalog[target]
  const native = (await current.files())[file]
  assert.match(native, /import type \{ PartProps \} from "@openwork\/ui\/modules"/)
  assert.doesNotMatch(native, /from ["'](?:@\/|\.)|onConnect|onCancel|ProviderIcon|credentialHealth|authUrl/)

  // Start with an older copy so the installed catalog itself supplies the upgrade.
  const previous = native.replace("min-h-12", "min-h-10")
  assert.notEqual(previous, native)
  catalog[target] = { ...current, version: "0.9.0", files: async () => ({ [file]: previous }) }
  try {
    await eject(target, dir)
  } finally {
    catalog[target] = current
  }
  const baseline = JSON.parse(await read("upstream.json"))
  assert.equal(baseline.target, target)
  assert.deepEqual(Object.keys(baseline.files), ["openwork.json", "client.ts", file])
  assert.deepEqual(JSON.parse(await read("openwork.json")).permissions, [])
  assert.equal(await read(file), previous)
  const edit = text => text.replace("{slots.meta}", "<em>{slots.meta}</em>")
  await put(file, edit(previous))
  const entry = (await read("client.ts")).replace("render: ProviderRow", 'label: "My models", render: ProviderRow')
  await put("client.ts", entry)
  const diff = await changes(dir)
  assert.deepEqual(diff.localChanges, ["client.ts", file])
  assert.deepEqual(diff.upstreamChanges, [file])
  assert.equal(diff.version, "0.9.0")
  assert.equal(diff.latestVersion, current.version)
  assert.deepEqual((await upgrade(dir)).updated, [file])
  assert.equal(await read(file), edit(native))
  assert.equal(await read("client.ts"), entry)

  const deployment = join(root, "deployment.json")
  await writeFile(deployment, JSON.stringify({
    organizationId: "local",
    apps: [{ id: "office", name: "Office", version: "1.0.0", modules: ["row"] }],
  }))
  const built = await review(deployment)
  assert.deepEqual(built.metadata.clients[0].files, [file, "client.ts"])
  assert.doesNotMatch(built.client, /@openwork\/ui|@\/|react-app\//)
  assert.match(built.client, /from "react\/jsx-runtime"/)
  const result = await restore(dir, file)
  assert.deepEqual(result.restored, [file])
  assert.equal(await readFile(join(result.backup, file), "utf8"), edit(native))
  assert.equal(await read(file), native)
  assert.deepEqual((await changes(dir)).localChanges, ["client.ts"])
  assert.equal(await read("client.ts"), entry)
  assert.notEqual((await review(deployment)).digest, built.digest)
})
