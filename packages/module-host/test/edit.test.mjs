import { test } from "node:test"
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { fileURLToPath } from "node:url"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { mkdtemp, readFile, writeFile, rm, readdir } from "node:fs/promises"
import { changes, eject, restore, upgrade } from "../source/eject.mjs"
import { review } from "../source/build.mjs"

async function workspace(t) {
  const dir = await mkdtemp(join(tmpdir(), "openwork-ui-edit-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

test("the CLI creates an independently versioned one-field package and records native contract changes", async t => {
  const root = await workspace(t)
  const dir = join(root, "override")
  const cli = fileURLToPath(new URL("../source/cli.mjs", import.meta.url))
  const run = (...args) => promisify(execFile)(process.execPath, [cli, ...args], { cwd: root })
  const target = "tools.group"
  const { stdout } = await run("eject", target, dir, "--edit", "results", "--id", "quiet")
  assert.equal(JSON.parse(stdout).target, target + "#results")
  const contract = JSON.parse(await readFile(join(dir, "contract.json")))
  assert.deepEqual(contract.supported, ["results", "before", "after"])
  assert.equal(contract.mode, "results")
  const source = join(dir, "Override.tsx")
  const original = await readFile(source, "utf8")
  assert.match(original, /results: "hideSuccessfulReads"/)
  const deployment = join(root, "deployment.json")
  await writeFile(deployment, JSON.stringify({ organizationId: "local", apps: [
    { id: "demo", name: "Demo", version: "1.0.0", modules: ["override"] },
  ] }))
  const before = await review(deployment)
  assert.deepEqual(before.metadata.clients[0].permissions, [])
  assert.equal(before.metadata.clients[0].id, "quiet")
  assert.deepEqual((await changes(dir)).localChanges, [])
  await writeFile(source, original.replace("hideSuccessfulReads", "all"))
  const changed = await review(deployment)
  assert.notEqual(before.digest, changed.digest)
  assert.deepEqual((await changes(dir)).localChanges, ["Override.tsx"])
  assert.equal((await upgrade(dir)).applied, true)
  assert.equal((await review(deployment)).digest, changed.digest)
  await restore(dir, "Override.tsx")
  assert.equal((await review(deployment)).digest, before.digest)
  await assert.rejects(run("restore", dir, "--edit", "visible"), /only with eject/)
})

test("any explicitly supported edit may be selected without touching an unrelated renderer", async t => {
  const dir = await workspace(t)
  for (const [index, pair] of [
    ["composer.button.voice", "icon"],
    ["app.layout.navigation", "render"],
    ["sidebar.top", "insert"],
    ["settings.providers.row.usage", "after"],
    ["settings.providers.heading", "label"],
    ["content", "page"],
  ].entries()) {
    const folder = join(dir, String(index))
    const [path, edit] = pair
    const result = await eject(path, folder, undefined, edit)
    assert.equal(result.target, path + "#" + edit)
    assert.equal((await changes(folder)).file, "Override.tsx")
    assert.deepEqual((await readdir(folder)).sort(), ["Override.tsx", "client.ts", "contract.json", "openwork.json", "upstream.json"])
  }
})

test("unsupported or ambiguous edits fail before creating a directory", async t => {
  const dir = await workspace(t)
  for (const [path, edit] of [
    ["tools.group", "render"], ["app.layout", "visible"], ["app.layout#render", "after"],
    ["settings", "after"], ["not.registered", "label"], ["content", "action"], ["../private", "render"],
  ]) await assert.rejects(eject(path, join(dir, "bad"), undefined, edit))
  assert.deepEqual(await readdir(dir), [])
})
