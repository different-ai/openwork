import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { author, review, publish } from "../source/build.mjs"
import { readRelease } from "../source/release.mjs"
import { changes, eject } from "../source/eject.mjs"

const manifest = { name: "Recorder", client: "./openwork.tsx" }
const deployment = {
  organizationId: "local",
  apps: [{ id: "office", name: "Office", version: "1.0.0", modules: ["recorder"] }],
}
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "tested-source-"))
  t.after(() => rm(dir, { force: true, recursive: true }))
  const put = (name, value) => writeFile(join(dir, name), typeof value === "string" ? value : JSON.stringify(value))
  const file = join(dir, "deployment.json")
  await put("deployment.json", deployment)
  await mkdir(join(dir, "recorder", "components"), { recursive: true })
  await put("recorder/openwork.json", manifest)
  await put("recorder/openwork.tsx", [
    'import App from "./components/App"',
    'export const sidebar = { top: { label: "Record", href: "@start" } }',
    'export const content = { "@start": App }',
  ].join("\n"))
  await put("recorder/components/App.tsx", 'export default function App() { return <section>Record</section> }')
  return { dir, put, file, out: join(dir, "release") }
}

test("only identity, permissions and optional entry points go into an author manifest", () => {
  assert.deepEqual(author.parse(manifest), { ...manifest, version: "1.0.0", id: "recorder", permissions: [] })
  assert.equal(author.safeParse({ name: "Only a name" }).success, false)
  assert.equal(author.safeParse({ ...manifest, sidebar: {} }).success, false)
  assert.equal(author.safeParse({ ...manifest, app: "office", priority: 1 }).success, false)
  assert.equal(author.safeParse({ ...manifest, client: "https://example.test/file.js" }).success, false)
})

test("reviewing compiles named exports without executing them, pins imports and keeps server code out of the UI", async t => {
  const { file, put, out, dir } = await fixture(t)
  await put("deployment.json", { ...deployment, services: ["recorder"] })
  await put("recorder/openwork.json", { ...manifest, server: "api.ts" })
  await put("recorder/api.ts", 'throw new Error("SERVER_ONLY"); export default { transcribe: () => "server" }')
  const first = await review(file)
  assert.equal(first.digest, (await review(file)).digest)
  assert.ok(first.metadata.clients[0].files.includes("components/App.tsx"))
  assert.ok(!first.client.includes(dir))
  assert.ok(!first.client.includes("SERVER_ONLY"))
  assert.ok(first.server.includes("SERVER_ONLY"))
  await put("recorder/components/App.tsx", 'export default function App() { return <section>New</section> }')
  const second = await review(file)
  assert.notEqual(first.digest, second.digest)
  await assert.rejects(publish(second, first.digest, out), /Approval/)
  await publish(second, second.digest, out)
  assert.equal(readRelease(out, second.digest).client, second.client)
  await assert.rejects(publish(second, second.digest, out), { code: "EEXIST" })
  assert.throws(() => readRelease(out), /Pin/)
  assert.throws(() => readRelease(out, first.digest), /differs/)
  for (const [path, clean] of [["client.mjs", second.client], ["server.mjs", second.server], ["review.json", second.manifest]]) {
    await writeFile(join(out, path), clean + " ")
    assert.throws(() => readRelease(out, second.digest), /changed|differs/)
    await writeFile(join(out, path), clean)
  }
})

test("source ownership copies a real child, retains a baseline and leaves the parent and existing folders alone", async t => {
  const { dir, put, file } = await fixture(t)
  const path = join(dir, "owned")
  const target = "composer.button.voice"
  await eject(target, path)
  await assert.rejects(eject(target, path), { code: "EEXIST" })
  await assert.rejects(eject("composer", join(dir, "parent")), /eject/)
  const source = await readFile(join(path, "Microphone.tsx"), "utf8")
  assert.ok(source.includes("@openwork/ui/modules") && !source.includes("useNativeDictation"))
  assert.equal((await changes(path)).local, null)
  await put("owned/Microphone.tsx", source.replace("Dictate", "My recording"))
  const delta = await changes(path)
  assert.equal(delta.upstream, null)
  assert.match(delta.local.added.join(""), /My recording/)
  await put("deployment.json", { ...deployment, apps: [{ ...deployment.apps[0], modules: ["recorder", "owned"] }] })
  assert.ok((await review(file)).client.includes("My recording"))
  await put("owned/upstream.json", { target, file: "Microphone.tsx", source: "tampered", digest: delta.base })
  await assert.rejects(changes(path), /baseline/)
})

test("duplicate app and source identities are refused even if paths are different", async t => {
  const { file, put } = await fixture(t)
  await put("deployment.json", { ...deployment, apps: [deployment.apps[0], deployment.apps[0]] })
  await assert.rejects(review(file))
  await put("deployment.json", { ...deployment, apps: [{ ...deployment.apps[0], modules: ["recorder", "./recorder"] }] })
  await assert.rejects(review(file), /Duplicate package/)
})

test("a CommonJS dependency shares the host React instance", async t => {
  const { file, put } = await fixture(t)
  await put("recorder/components/peer.cjs", 'module.exports = require("react")')
  await put("recorder/openwork.tsx", 'import React from "./components/peer.cjs"; export const content = { "@start": () => React.createElement("div") }')
  const { client, metadata } = await review(file)
  assert.deepEqual(metadata.clients[0].files, ["components/peer.cjs", "openwork.tsx"])
  assert.ok(client.includes('from "react"'))
  assert.doesNotMatch(client, /require\d*\("react"\)/)
})

test("one failed entry does not prevent other reviewed components from loading", async t => {
  const { file, dir, put } = await fixture(t)
  await mkdir(join(dir, "broken"))
  await put("deployment.json", { ...deployment, apps: [{ ...deployment.apps[0], modules: ["broken", "recorder"] }] })
  await put("broken/openwork.json", { name: "Broken", client: "index.ts" })
  await put("broken/index.ts", 'throw new Error("PRIVATE ERROR"); export default {}')
  await put("recorder/openwork.tsx", 'export const sidebar = { top: { label: "My app", href: "/home" } }')
  const { client } = await review(file)
  const { default: load } = await import("data:text/javascript;base64," + Buffer.from(client).toString("base64"))
  const release = await load()
  assert.equal(release.apps[0].sources[0].failed, true)
  assert.equal(release.apps[0].sources[1].exports.sidebar.top.label, "My app")
  assert.ok(!JSON.stringify(release).includes("PRIVATE ERROR"))
})

test("unsupported default function exports fail during review without running the server", async t => {
  const { put, file } = await fixture(t)
  await put("recorder/openwork.json", { ...manifest, server: "server.ts" })
  for (const source of [
    "export default async function bad(id: string) { return id }",
    "const named = async () => true; export { named as default }",
    "export default 42",
  ]) {
    await put("recorder/server.ts", "throw new Error('executed'); " + source)
    await assert.rejects(review(file), /named async exports/)
  }
  await put("recorder/server.ts", "throw new Error('executed'); export default { async save() {} }")
  assert.equal((await review(file)).metadata.services[0].functions, undefined)
})

test("another client cannot claim a generated permission through its manifest", async t => {
  const { put, file, dir } = await fixture(t)
  await put("recorder/openwork.json", { ...manifest, server: "server.ts" })
  await put("recorder/server.ts", "export async function read() { return true }")
  await mkdir(join(dir, "other"))
  await put("other/openwork.json", { name: "Other", client: "client.ts", permissions: ["rpc-recorder.read@1"] })
  await put("other/client.ts", "export default {}")
  await put("deployment.json", {
    ...deployment, apps: [{ ...deployment.apps[0], modules: ["recorder", "other"] }],
  })
  await assert.rejects(review(file), /Generated functions belong to their own client/)
  await put("other/openwork.json", { name: "Other", client: "client.ts", permissions: ["sales.board@1"] })
  assert.equal((await review(file)).metadata.clients.length, 2)
})
