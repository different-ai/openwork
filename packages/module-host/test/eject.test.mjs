import { test } from "node:test"
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { link, mkdtemp, readFile, readdir, rm, symlink, unlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { catalog, changes, eject, restore, upgrade } from "../source/eject.mjs"
import { sha } from "../source/release.mjs"

const cli = fileURLToPath(new URL("../source/cli.mjs", import.meta.url))
const command = async (...args) => JSON.parse((await promisify(execFile)(process.execPath, [cli, ...args])).stdout)
const json = data => JSON.stringify(data, null, 2) + "\n"
const text = (dir, file) => readFile(join(dir, file), "utf8")
const microphone = "composer.button.voice"

async function workspace(t) {
  const root = await mkdtemp(join(tmpdir(), "owned-source-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dir = join(root, "owned")
  const read = file => text(dir, file)
  return {
    root, dir, read,
    put: (file, source) => writeFile(join(dir, file), source),
    snapshot: async () => Promise.all((await readdir(dir)).sort().map(async file => [file, await read(file)])),
  }
}

async function fixture(t) {
  const folder = await workspace(t)
  const target = "settings.example.row"
  const sources = { "Row.tsx": "first\nsecond\nthird\nfourth\nfifth\n", "labels.ts": "export const label = 'Name'\n" }
  const entry = {
    id: "my-row", name: "My row", file: "Row.tsx", version: "1.0.0",
    peers: { react: "^19" }, client: "export default {}\n", files: async () => sources,
  }
  catalog[target] = entry
  t.after(() => { delete catalog[target] })
  await eject(target, folder.dir)
  return { ...folder, entry, sources }
}

test("real CLI tracks all authored microphone files, restores selectively and preserves a backup", async t => {
  const { dir, read, put } = await workspace(t)
  await command("eject", microphone, dir, "--id", "my-voice")
  const baseline = JSON.parse(await read("upstream.json"))
  assert.equal(baseline.id, "my-voice")
  assert.deepEqual(Object.keys(baseline.files), ["openwork.json", "client.ts", "Microphone.tsx"])
  for (const [file, item] of Object.entries(baseline.files)) {
    assert.equal(item.source, await read(file))
    assert.equal(item.digest, sha(item.source))
  }
  const entry = (await read("client.ts")) + "// local entry\n"
  await put("client.ts", entry)
  const delta = await command("diff", dir)
  assert.equal(delta.local, null)
  assert.deepEqual(delta.localChanges, ["client.ts"])
  assert.match(delta.files["client.ts"].local.added.join(""), /local entry/)
  await put("openwork.json", "{unfinished")
  await put("notes.txt", "keep me")
  const result = await command("restore", dir, "client.ts")
  assert.deepEqual(result.restored, ["client.ts"])
  assert.equal(await text(result.backup, "client.ts"), entry)
  assert.equal(await read("client.ts"), baseline.files["client.ts"].source)
  assert.equal(await read("openwork.json"), "{unfinished")
  await unlink(join(dir, "Microphone.tsx"))
  await assert.rejects(command("upgrade", dir), error => {
    assert.equal(error.code, 2)
    assert.deepEqual(JSON.parse(error.stdout).conflicts, [{ file: "Microphone.tsx", reason: "locally-deleted" }])
    return true
  })
  const restored = await command("restore", dir)
  assert.deepEqual(restored.restored, ["openwork.json", "Microphone.tsx"])
  assert.equal(await text(restored.backup, "openwork.json"), "{unfinished")
  assert.equal(await read("notes.txt"), "keep me")
  assert.deepEqual((await changes(dir)).localChanges, [])
  assert.equal((await command("upgrade", dir)).backup, null)
})

test("the microphone CLI upgrades a simulated older native child, resolves overlaps and compiles the owned source", async t => {
  const { root, dir, read, put } = await workspace(t)
  await command("eject", microphone, dir)
  const file = "Microphone.tsx"
  const native = await read(file)
  const source = native.replace("Dictate", "Older label")
  const prior = json({ target: microphone, file, source, digest: sha(source) })
  const header = "// local change\n"
  await put("upstream.json", prior)
  await put(file, header + source)
  assert.deepEqual((await command("upgrade", dir)).updated, [file])
  assert.equal(await read(file), header + native)

  await put("upstream.json", prior)
  const edited = source.replace("Older label", "Personal label")
  await put(file, edited)
  let token
  await assert.rejects(command("upgrade", dir), error => {
    assert.equal(error.code, 2)
    const [issue] = JSON.parse(error.stdout).conflicts
    assert.equal(issue.reason, "overlap")
    token = issue.acceptLocal
    return true
  })
  assert.equal(await read(file), edited)
  assert.equal(await read("upstream.json"), prior)
  assert.equal((await command("upgrade", dir, "--resolved", token)).applied, true)
  assert.equal(await read(file), edited)
  const deployment = join(root, "deployment.json")
  await writeFile(deployment, json({
    organizationId: "local",
    apps: [{ id: "office", name: "Office", version: "1.0.0", modules: ["owned"] }],
  }))
  const review = await command("review", deployment)
  assert.deepEqual(review.clients[0].files, ["Microphone.tsx", "client.ts"])
  assert.equal(review.clients[0].id, "my-mic")
  assert.match(review.digest, /^[a-f0-9]{64}$/)
})

test("non-overlapping upstream and local edits merge against the prior upstream, including helper files", async t => {
  const { dir, read, put, entry, sources } = await fixture(t)
  const edited = sources["Row.tsx"].replace("first", "mine")
  const oldBase = await read("upstream.json")
  await put("Row.tsx", edited)
  await put("client.ts", entry.client + "// extra feature\n")
  entry.name = "New name"
  entry.version = "1.1.0"
  sources["Row.tsx"] = sources["Row.tsx"].replace("fifth", "theirs")
  sources["labels.ts"] = "export const label = 'Title'\n"
  const diff = await changes(dir)
  assert.deepEqual(diff.localChanges, ["client.ts", "Row.tsx"])
  assert.deepEqual(diff.upstreamChanges, ["openwork.json", "Row.tsx", "labels.ts"])
  assert.equal(diff.local.line, 1)
  assert.equal(diff.upstream.line, 5)
  const result = await upgrade(dir)
  assert.deepEqual(result.updated, diff.upstreamChanges)
  assert.equal(await text(result.backup, "upstream.json"), oldBase)
  assert.equal(await text(result.backup, "Row.tsx"), edited)
  assert.equal(await read("Row.tsx"), edited.replace("fifth", "theirs"))
  assert.equal(await read("client.ts"), entry.client + "// extra feature\n")
  assert.equal(await read("labels.ts"), sources["labels.ts"])
  const now = await changes(dir)
  assert.equal(now.version, "1.1.0")
  assert.deepEqual(now.upstreamChanges, [])
  assert.deepEqual(now.localChanges, ["client.ts", "Row.tsx"])
  assert.equal((await upgrade(dir)).backup, null)
  await restore(dir, "Row.tsx")
  assert.equal(await read("Row.tsx"), sources["Row.tsx"])
  assert.deepEqual((await changes(dir)).localChanges, ["client.ts"])
})

test("one overlap blocks the entire upgrade until a matching local resolution is reviewed", async t => {
  const { dir, read, put, entry, sources, snapshot } = await fixture(t)
  await put("Row.tsx", sources["Row.tsx"].replace("first", "mine"))
  sources["Row.tsx"] = sources["Row.tsx"].replace("first", "theirs")
  entry.client += "// upstream\n"
  const before = await snapshot()
  const blocked = await upgrade(dir)
  assert.equal(blocked.applied, false)
  assert.deepEqual(await snapshot(), before)
  const [issue] = blocked.conflicts
  assert.equal(issue.file, "Row.tsx")
  assert.equal(issue.reason, "overlap")
  assert.match(issue.preview, /<<<<<<< local\nmine\n\|{7} base\nfirst\n=======\ntheirs\n>>>>>>> upstream/)
  await put("Row.tsx", "manual resolution\n")
  await assert.rejects(upgrade(dir, { resolved: [issue.acceptLocal] }), /Stale/)
  const [fresh] = (await upgrade(dir)).conflicts
  assert.notEqual(issue.acceptLocal, fresh.acceptLocal)
  const result = await upgrade(dir, { resolved: [fresh.acceptLocal] })
  assert.equal(result.applied, true)
  assert.equal(await read("Row.tsx"), "manual resolution\n")
  assert.equal(await read("client.ts"), entry.client)
  assert.equal((await changes(dir)).upstream, null)
  assert.ok((await changes(dir)).local)
})

test("a new permission needs an explicit manifest edit, including after restore", async t => {
  const { dir, read, put, entry, snapshot } = await fixture(t)
  const old = await read("openwork.json")
  entry.permissions = ["example.read@1"]
  entry.client += "// upstream\n"
  const before = await snapshot()
  const blocked = await upgrade(dir)
  assert.equal(blocked.conflicts[0].reason, "manifest-review")
  assert.deepEqual(await snapshot(), before)
  await put("openwork.json", json({ ...JSON.parse(old), permissions: entry.permissions }))
  assert.equal((await upgrade(dir)).applied, true)
  await put("openwork.json", old)
  await assert.rejects(restore(dir), /permissions/)
  assert.equal(await read("openwork.json"), old)
})

test("new upstream files cannot claim unknown local files, and retiring one requires explicit removal", async t => {
  const { dir, read, put, sources, entry } = await fixture(t)
  await put("Extra.ts", "mine")
  sources["Extra.ts"] = "new source"
  const blocked = await upgrade(dir)
  assert.deepEqual(blocked.conflicts, [{ file: "Extra.ts", reason: "unowned-file" }])
  await assert.rejects(restore(dir, "Extra.ts"), /Not an owned/)
  assert.equal(await read("Extra.ts"), "mine")
  await unlink(join(dir, "Extra.ts"))
  assert.deepEqual((await upgrade(dir)).updated, ["Extra.ts"])
  assert.equal(await read("Extra.ts"), "new source")
  delete sources["Extra.ts"]
  entry.retired = ["Extra.ts"]
  assert.deepEqual((await upgrade(dir)).conflicts, [{ file: "Extra.ts", reason: "upstream-deleted" }])
  assert.equal(await read("Extra.ts"), "new source")
  await unlink(join(dir, "Extra.ts"))
  assert.equal((await upgrade(dir)).applied, true)
  assert.equal(Object.hasOwn((await changes(dir)).files, "Extra.ts"), false)
})

test("legacy microphone upgrades reconstruct the original templates and preserve customized entry points", async t => {
  const { dir, read, put } = await workspace(t)
  await eject(microphone, dir, "custom-voice")
  const file = "Microphone.tsx"
  const source = await read(file)
  await put("upstream.json", json({ target: microphone, file, source, digest: sha(source) }))
  const client = (await read("client.ts")) + "// custom entry\n"
  await put("client.ts", client)
  const legacy = await changes(dir)
  assert.equal(legacy.legacy, true)
  assert.deepEqual(legacy.localChanges, ["client.ts"])
  assert.equal((await upgrade(dir)).applied, true)
  assert.equal((await changes(dir)).legacy, false)
  assert.equal(await read("client.ts"), client)
  assert.equal(JSON.parse(await read("openwork.json")).id, "custom-voice")
})

test("an edited baseline cannot authorize changes to arbitrary files or misstate a per-file digest", async t => {
  const { dir, read, put } = await fixture(t)
  const { checksum, ...base } = JSON.parse(await read("upstream.json"))
  base.files["client.ts"].source = "edited"
  await put("upstream.json", json({ ...base, checksum }))
  await assert.rejects(restore(dir), /baseline/)
  const resign = () => put("upstream.json", json({ ...base, checksum: sha(JSON.stringify(base)) }))
  await resign()
  await assert.rejects(upgrade(dir), /baseline/)
  base.files["client.ts"].digest = sha("edited")
  base.files["extra.txt"] = { source: "overwritten", digest: sha("overwritten") }
  await put("extra.txt", "private")
  await resign()
  await assert.rejects(restore(dir), /Unrecognized/)
  assert.equal(await read("extra.txt"), "private")
  base.files["../outside.txt"] = base.files["extra.txt"]
  await resign()
  await assert.rejects(upgrade(dir), /Invalid/)
})

test("folder, ancestor, source and baseline links are rejected without changing their destinations", async t => {
  const { root, dir, put } = await fixture(t)
  const alias = join(root, "alias")
  await symlink(dir, alias, "dir")
  await assert.rejects(changes(alias), /symlink/)
  await assert.rejects(eject(microphone, join(alias, "child")), /symlink/)
  assert.ok(!(await readdir(dir)).includes("child"))
  const outside = join(root, "outside.txt")
  await writeFile(outside, "external")
  for (const file of ["Row.tsx", "upstream.json"]) {
    const path = join(dir, file)
    const saved = await text(dir, file)
    await unlink(path)
    await symlink(outside, path)
    await assert.rejects(changes(dir), /symlink/)
    await assert.rejects(restore(dir), /symlink/)
    await assert.rejects(upgrade(dir), /symlink/)
    await unlink(path)
    await link(outside, path)
    await assert.rejects(restore(dir), /hard link/)
    await unlink(path)
    await put(file, saved)
  }
  assert.equal(await text(root, "outside.txt"), "external")
})
