import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import ts from "typescript"
import { buildCliTarGz } from "../scripts/pack-cli.ts"
import { loadExtension } from "../src/extension-source.ts"
import { BETA, ORG, harness } from "./harness.ts"

const metadata = {
  id: "field-notes", name: "Field Notes", version: "1.0.0",
  permissions: ["storage.read"], requiredPermissions: ["members.update"],
}
const lookup = {
  name: "getNote", description: "Find one note", permissions: ["storage.read"], tool: false,
  input: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false },
  output: { type: "string" },
}
const descriptor = { protocol: "openwork.backend.v1", id: metadata.id, revision: "v1", functions: [lookup] }
const binding = { binding: "notes-service", descriptor }
const action = "rpc-field-notes.get-note@1"

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "extension-source-"))
  const dir = join(root, "fixture")
  mkdirSync(dir)
  mkdirSync(join(dir, "ui"))
  writeFileSync(join(dir, "openwork.json"), JSON.stringify({ ...metadata, client: "ui/client.tsx" }))
  writeFileSync(join(dir, "backend.json"), JSON.stringify(binding))
  writeFileSync(join(dir, "ui", "client.tsx"), [
    'import { Fragment } from "react"',
    'import { createPortal } from "react-dom"',
    'import { Microphone } from "@openwork/ui/modules"',
    'import { label } from "../common"',
    'import { getNote } from "openwork:backend"',
    'export const sidebar = { label, getNote, createPortal, Fragment }',
    'export default { notes: { content: <Microphone label={label}/> } }',
  ].join("\n"))
  writeFileSync(join(dir, "common.ts"), 'export const label = "Notes"')
  writeFileSync(join(dir, "server.ts"), 'const privateValue = "synthetic-server-secret"')
  writeFileSync(join(dir, "package.json"), '{"scripts":{"prepare":"exit 2"}}')
  return { dir, root, path: join(root, "release.json") }
}

test("offline build emits a stable one-file client using the host peers and validated RPC for this activation", async () => {
  const { dir, path } = fixture()
  const cli = harness()
  assert.equal(await cli.run("extensions", "build", dir, "--out", path, "--json"), 0, cli.err.join("\n"))
  const report = JSON.parse(cli.out.join(""))
  const { release, digest } = await loadExtension(path)
  assert.equal(report.digest, digest)
  assert.deepEqual(report.backend.actions, [action])
  assert.equal((await loadExtension(fixture().dir)).digest, digest)
  assert.equal(await cli.run("extensions", "review", dir, "--out", path), 1)
  assert.equal(await cli.run("extensions", "review", dir, "--json"), 0)
  assert.match(cli.out.at(-1) ?? "", /full release before approval/)
  assert.equal(cli.calls.length + cli.started.length, 0)
  if (process.platform !== "win32") assert.equal(statSync(path).mode & 0o777, 0o600)
  const code = release.client?.code
  assert.ok(code)
  assert.doesNotMatch(code, /synthetic-server-secret|notes-service|Find one note|storage\.read|process\.env|node_modules/)
  const { default: activate } = await import("data:text/javascript;base64," + Buffer.from(code).toString("base64"))
  const Microphone = Symbol("Microphone"), createPortal = Symbol("createPortal"), Fragment = Symbol("Fragment")
  const peers = {
    "react": { Fragment }, "react-dom": { createPortal }, "@openwork/ui/modules": { Microphone },
    "react/jsx-runtime": { jsx: (type: unknown, props: unknown) => ({ type, props }) },
  }
  const calls: unknown[][] = []
  const scope = await activate(peers, (...args: unknown[]) => { calls.push(args); return "One" })
  assert.deepEqual(scope.features.notes.content, { type: Microphone, props: { label: "Notes" } })
  assert.equal(scope.exports.sidebar.Fragment, Fragment)
  assert.equal(scope.exports.sidebar.createPortal, createPortal)
  const getNote = scope.exports.sidebar.getNote
  const options = { request: "note-1", signal: new AbortController().signal }
  assert.equal(await getNote({ id: "1" }, options), "One")
  await assert.rejects(getNote({ id: 1 }), /input/)
  await assert.rejects(getNote({ id: "1" }, { signal: AbortSignal.abort() }), /abort/i)
  assert.deepEqual(calls, [[action, { id: "1" }, options]])
  const another = await activate(peers, () => 42)
  await assert.rejects(another.exports.sidebar.getNote({ id: "1" }), /output/)
  assert.equal(await getNote({ id: "1" }, options), "One")
})

test("user.can follows the reviewed action on an imported function through real UI normalization", async () => {
  const { dir } = fixture()
  writeFileSync(join(dir, "ui", "client.tsx"), [
    'import {getNote} from "openwork:backend"',
    'export const sidebar = ({user}) => user.can(getNote) ? {top:{label:"Notes",href:"@notes"}} : null',
  ].join("\n"))
  const { release, backend } = await loadExtension(dir)
  assert.ok(release.client && backend)
  const { default: activate } = await import("data:text/javascript;base64," + Buffer.from(release.client.code).toString("base64"))
  const { exports: ui } = await activate({}, () => { throw new Error("Discovery must not invoke the backend") })
  const require = createRequire(new URL("../../module-host/package.json", import.meta.url))
  const { build } = require("esbuild")
  const result = await build({
    entryPoints: [join(import.meta.dirname, "../../ui/src/react/modules/exports.ts")],
    bundle: true, write: false, format: "esm", platform: "browser",
  })
  const { normalizeFeature } = await import("data:text/javascript;base64," + Buffer.from(result.outputFiles[0].text).toString("base64"))
  const sidebar = (actions: string[]) => normalizeFeature({ ui }, { recording: false }, actions, true, true).sidebar
  assert.deepEqual(sidebar([]), [])
  assert.deepEqual(sidebar(["rpc-other.get-note@1"]), [])
  assert.equal(sidebar(backend.actions)[0].label, "Notes")
  assert.deepEqual(sidebar([]), [])
})

test("backend-only builds provide a checked openwork:backend declaration without any TSX", async () => {
  const { dir, root } = fixture()
  writeFileSync(join(dir, "openwork.json"), JSON.stringify(metadata))
  const typed = join(root, "backend.d.ts")
  const caller = join(root, "caller.ts")
  const cli = harness()
  assert.equal(await cli.run("extensions", "client", dir, "--out", typed), 0, cli.err.join("\n"))
  assert.equal((await loadExtension(dir)).release.client, undefined)
  writeFileSync(caller, 'import {getNote} from "openwork:backend"\nconst ok: Promise<string> = getNote({id:"n"})\ngetNote({id: 4})')
  const program = ts.createProgram([caller, typed], { strict: true, noEmit: true, types: [], target: ts.ScriptTarget.ES2022, skipLibCheck: true })
  const diagnostics = ts.getPreEmitDiagnostics(program)
  assert.deepEqual(diagnostics.map(error => error.code), [2322])
  assert.match(String(diagnostics[0]?.messageText), /number.+string/)
})

test("build and review never execute clients and reject unsupported imports, traversal, links and unreviewed permissions", async () => {
  const { dir, root, path } = fixture()
  const entry = join(dir, "ui", "client.tsx")
  writeFileSync(entry, 'throw new Error("Do not execute"); export const settings = {}')
  const { release } = await loadExtension(dir)
  writeFileSync(path, JSON.stringify(release))
  await loadExtension(path)
  writeFileSync(path, JSON.stringify({ ...release, client: { ...release.client, code: "changed" } }))
  await assert.rejects(loadExtension(path), /integrity/)
  writeFileSync(path, '{"format":1,' + JSON.stringify(release).slice(1))
  await assert.rejects(loadExtension(path), /duplicate/)
  const outside = join(root, "outside.ts")
  writeFileSync(outside, "export const settings = {}")
  linkSync(outside, join(dir, "hard.ts"))
  symlinkSync(outside, join(dir, "linked.ts"))
  for (const file of ["../../outside", "../hard", "../linked", "node:fs", "other-package", "https://other.test/a.js", "../backend.json", "openwork:generated"]) {
    writeFileSync(entry, 'export {settings} from "' + file + '"')
    await assert.rejects(loadExtension(dir), /compilation failed/)
  }
  writeFileSync(entry, "export const settings = url => import(url)")
  await assert.rejects(loadExtension(dir), /static ES/)
  writeFileSync(entry, 'export const settings = {}')
  for (const change of [{ permissions: [] }, { id: "other" }, { permissions: ["storage.read", "storage.write"] }, { server: "server.ts" }]) {
    writeFileSync(join(dir, "openwork.json"), JSON.stringify({ ...metadata, ...change }))
    await assert.rejects(loadExtension(dir))
  }
  for (const backend of [{ ...binding, token: "not-a-binding" }, { ...binding, binding: "https://other.test/" }]) {
    writeFileSync(join(dir, "openwork.json"), JSON.stringify(metadata))
    writeFileSync(join(dir, "backend.json"), JSON.stringify(backend))
    await assert.rejects(loadExtension(dir))
  }
})

const base = "/v1/org/extensions"
const token = "synthetic-token"
const ui = { ...metadata, permissions: [], requiredPermissions: [], client: "client.tsx" }
function admin(installations: unknown[] = [], organizationId = ORG.id, status = 200) {
  return harness({
    env: { OPENWORK_API_TOKEN: token, OPENWORK_ORG_ID: BETA.id },
    routes: ({ method, path }) => {
      if (method === "GET" && path === base + "/source") {
        return { body: { organizationId, userId: "user1", memberId: "member1", installations } }
      }
      if (method === "PUT" && path === base) return { status, body: { revision: 12 } }
    },
  })
}

test("admin installs, lists and removes one approved UI-only release with org and revision checks", async () => {
  const { dir } = fixture()
  const clean = join(dir, "clean")
  mkdirSync(clean)
  writeFileSync(join(clean, "openwork.json"), JSON.stringify(ui))
  writeFileSync(join(clean, "client.tsx"), "export const projects = {}")
  const { release, digest } = await loadExtension(clean)
  const approval = ["--org", ORG.id, "--approve", digest]
  const cli = admin()
  assert.equal(await cli.run("extensions", "install", clean, ...approval), 0, cli.err.join("\n"))
  const write = cli.sent("PUT", base)[0]
  const expected = { organizationId: ORG.id, id: ui.id, expectedRevision: 0, approvedDigest: digest, release }
  assert.deepEqual(write?.body, expected)
  assert.equal(write?.headers.get("authorization"), "Bearer " + token)
  assert.equal(write?.headers.get("x-openwork-org-id"), ORG.id)
  const pins = [{ id: ui.id, version: ui.version, name: ui.name, client: true, digest, revision: 8, actions: [] }]
  const managed = admin(pins)
  assert.equal(await managed.run("extensions", "list", "--org", ORG.id, "--json"), 0)
  assert.deepEqual(JSON.parse(managed.out.join("")).installations, pins)
  assert.equal(await managed.run("extensions", "remove", ui.id, ...approval, "--dry-run"), 0)
  assert.equal(await managed.run("extensions", "remove", ui.id, ...approval), 0)
  assert.deepEqual(managed.sent("PUT", base).map(call => call.body), [{ ...expected, release: null, expectedRevision: 8 }])
  const conflict = admin(pins, ORG.id, 409)
  assert.equal(await conflict.run("extensions", "install", clean, ...approval), 1)
  assert.deepEqual(conflict.sent("PUT", base).map(call => call.body), [{ ...expected, expectedRevision: 8 }])
  const wrong = admin([], BETA.id)
  assert.equal(await wrong.run("extensions", "install", clean, ...approval), 1)
  assert.equal(wrong.sent("PUT", base).length, 0)
  const refused = admin()
  for (const flags of [["--approve", digest], ["--org", ORG.id, "--force"], [...approval, "--org", BETA.id],
    ["--org", ORG.slug, "--approve", digest], ["--org", ORG.id, "--approve", "0".repeat(64)]]) {
    assert.equal(await refused.run("extensions", "install", clean, ...flags), 1)
  }
  assert.equal(await refused.run("extensions", "remove", ui.id, ...approval), 1)
  writeFileSync(join(clean, "client.tsx"), "export const projects = { label: 'Updated' }")
  assert.equal(await refused.run("extensions", "install", clean, ...approval), 1)
  assert.equal(refused.sent("PUT", base).length, 0)
})

test("the standalone CLI tarball reviews complete releases without access to the checkout", async (context) => {
  const { dir, path, root } = fixture()
  const { release, digest } = await loadExtension(dir)
  writeFileSync(path, JSON.stringify(release))
  context.after(() => rmSync(root, { recursive: true, force: true }))
  const archive = buildCliTarGz(join(import.meta.dirname, ".."))
  const extracted = spawnSync("tar", ["-xz", "-C", root], { input: archive })
  assert.equal(extracted.status, 0, extracted.stderr.toString())
  const review = (source: string) => spawnSync(process.execPath, [join(root, "bin/openwork.mjs"), "extensions", "review", source, "--json"],
    { cwd: root, encoding: "utf8", env: { HOME: root } })
  const approved = review(path)
  assert.equal(approved.status, 0, approved.stderr)
  assert.equal(JSON.parse(approved.stdout).digest, digest)
  const unsupported = review(dir)
  assert.equal(unsupported.status, 1)
  assert.match(unsupported.stderr, /checkout_required/)
  assert.ok(readFileSync(join(root, "src/extension-schema.ts"), "utf8").includes("./extension-permissions.ts"))
})
