import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import test from "node:test"
import ts from "typescript"
import { buildCliTarGz } from "../scripts/pack-cli.ts"
import { clientTypes, extensionTypes, loadExtension } from "../src/extension-source.ts"
import { BETA, DETAILS, ORG, harness, type Reply } from "./harness.ts"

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

test("service imports bind exact named exports and keep publication separate from permissions", async t => {
  const { dir, root } = fixture()
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const initial = await loadExtension(dir)
  assert.throws(() => clientTypes(initial.release, true), /publishes no shared functions/)
  const publish = (functions: string[]) =>
    writeFileSync(join(dir, "backend.json"), JSON.stringify({
      ...binding, descriptor: { ...descriptor, functions: [lookup, { ...lookup, name: "internal" }] }, provides: { functions },
    }))
  publish(["notDeclared"])
  await assert.rejects(loadExtension(dir))
  publish(["getNote"])
  const { release } = await loadExtension(dir)
  const target = join(root, "shared.d.ts")
  const cli = harness()
  assert.equal(await cli.run("extensions", "client", dir, "--shared", "--out", target), 0, cli.err.join("\n"))
  const shared = readFileSync(target, "utf8")
  assert.equal(shared, clientTypes(release, true))
  assert.match(shared, /declare module "openwork:service\/field-notes" \{\n  export function getNote/)
  assert.doesNotMatch(shared, /openwork:backend|internal/)
  assert.doesNotMatch(clientTypes(release), /openwork:service/)
  assert.match(extensionTypes(), /declare module "openwork:channels"/)
  const client = "ui/client.tsx"
  writeFileSync(join(dir, client), [
    'import { openChannel } from "openwork:channels"',
    'import { describeTab } from "openwork:service/browser-lab"',
    'export const content = { openChannel, describeTab }',
  ].join("\n"))
  const watch = "channel.browser-lab.viewport.watch"
  const control = "channel.browser-lab.viewport.control"
  const call = "service.browser-lab.describeTab"
  const source = (keys: string[], extra: object = {}) => writeFileSync(join(dir, "openwork.json"),
    JSON.stringify({ ...metadata, client, permissions: [...metadata.permissions, ...keys], ...extra }))
  for (const keys of [[], [watch], [call], [call, control], [watch, call, watch], [watch, "service.browser-lab.*"],
    [watch, "service.browser-lab.other"], [watch, call, "service.field-notes.getNote"], [watch, "service.other.describeTab"]]) {
    source(keys)
    await assert.rejects(loadExtension(dir))
  }
  source([], { servicePermissions: [watch, call] })
  await assert.rejects(loadExtension(dir))
  source([watch, call, control])
  const approved = await loadExtension(dir)
  assert.deepEqual(approved.release.servicePermissions, [watch, call, control])
  assert.deepEqual(approved.release.permissions, metadata.permissions)
  assert.match(approved.release.client?.code ?? "", /openwork:service\/browser-lab/)
  source([watch, call])
  assert.notEqual((await loadExtension(dir)).digest, approved.digest)
})

test("installable examples typecheck against the declarations a new project receives", async t => {
  const root = mkdtempSync(join(tmpdir(), "browser-types-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const examples = fileURLToPath(new URL("../../../examples/modules/", import.meta.url))
  const demo = join(examples, "workbench/browser")
  const { release } = await loadExtension(join(demo, "provider"))
  const viewer = join(demo, "client")
  const shared = join(viewer, "provider.d.ts")
  assert.equal(readFileSync(shared, "utf8"), clientTypes(release, true))
  const sdk = join(root, "openwork.d.ts")
  writeFileSync(sdk, extensionTypes())
  const config = join(examples, "composition/tsconfig.json")
  const { options } = ts.parseJsonConfigFileContent(ts.readConfigFile(config, ts.sys.readFile).config, ts.sys, dirname(config))
  const { "@openwork/ui/modules": checkout, ...paths } = options.paths ?? {}
  assert.ok(checkout)
  const clients = ["approvals", "meetings", "sales-department", "shared-notes", "swarm-office"].map(name => join(examples, name, "client.tsx"))
  const program = ts.createProgram([...clients, join(examples, "shared-notes/editor.tsx"), join(viewer, "client.tsx"), shared, sdk],
    { ...options, allowImportingTsExtensions: true, paths })
  const diagnostics = ts.getPreEmitDiagnostics(program)
  assert.equal(diagnostics.length, 0, ts.formatDiagnostics(diagnostics, {
    getCanonicalFileName: file => file, getCurrentDirectory: ts.sys.getCurrentDirectory, getNewLine: () => "\n",
  }))
})

test("the page module declared for new projects matches the one the app provides", t => {
  const root = mkdtempSync(join(tmpdir(), "page-types-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const modules = fileURLToPath(new URL("../../ui/src/react/modules/", import.meta.url))
  const file = join(root, "host.ts")
  writeFileSync(file, [
    "import * as host from " + JSON.stringify(join(modules, "index")),
    "import type { PageModule } from " + JSON.stringify(join(modules, "page-api")),
    "export const provided: PageModule = host",
  ].join("\n"))
  const config = fileURLToPath(new URL("../../ui/tsconfig.react.json", import.meta.url))
  const { options } = ts.parseJsonConfigFileContent(ts.readConfigFile(config, ts.sys.readFile).config, ts.sys, dirname(config))
  const program = ts.createProgram([file], { ...options, noEmit: true })
  const source = program.getSourceFile(file)
  assert.ok(source)
  const diagnostics = [...program.getSemanticDiagnostics(source), ...program.getSyntacticDiagnostics(source)]
  assert.deepEqual(diagnostics.map(item => ts.flattenDiagnosticMessageText(item.messageText, "\n")), [])
  for (const name of ["useLayoutProtection", "usePrimitives", "MemberLink", "ClientExports"]) {
    assert.match(extensionTypes(), new RegExp("export (const|type) " + name + "\\b"))
  }
})

test("a client can export dispose, and only then includes the cleanup step", async t => {
  const { dir, root } = fixture()
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const build = async (code: string) => {
    writeFileSync(join(dir, "ui", "client.tsx"), code)
    return (await loadExtension(dir)).release.client?.code ?? ""
  }
  await assert.rejects(build("export const dispose = () => {}"))
  assert.doesNotMatch(await build("export const content = {}"), /openwork:lifetime/)
  const code = await build("export const content = {}; export const dispose = () => { globalThis.fieldNotesClosed = true }")
  t.after(() => Reflect.deleteProperty(globalThis, "fieldNotesClosed"))
  const { default: activate } = await import("data:text/javascript," + encodeURIComponent(code))
  const lifetime = new AbortController()
  for (const peers of [{}, { "openwork:lifetime": lifetime.signal }]) {
    assert.deepEqual(await activate(peers), { features: {}, exports: { content: {} } })
  }
  assert.equal(Reflect.get(globalThis, "fieldNotesClosed"), undefined)
  lifetime.abort()
  assert.equal(Reflect.get(globalThis, "fieldNotesClosed"), true)
})

test("system setup is an explicit reviewed declaration, separate from streams and control", async t => {
  const { dir, root } = fixture()
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const client = "ui/client.tsx"
  writeFileSync(join(dir, client), 'import { request } from "openwork:permissions"; export const content = { request }')
  const write = (systemPermissions: unknown) => writeFileSync(join(dir, "openwork.json"), JSON.stringify({ ...metadata, client, systemPermissions }))
  for (const value of [undefined, {}, { screen: "Show video" }, { accessibility: "" }, { control: "Any" }]) {
    write(value)
    await assert.rejects(loadExtension(dir))
  }
  write({ accessibility: "Verify keyboard navigation setup" })
  const { release, digest } = await loadExtension(dir)
  assert.equal(release.systemPermissions?.accessibility, "Verify keyboard navigation setup")
  assert.equal(release.media, undefined)
  write({ screenRecording: "Verify screen sharing setup" })
  assert.notEqual((await loadExtension(dir)).digest, digest)
})

test("review shows the assignment chat purpose without adding an agent tool", async t => {
  const office = fileURLToPath(new URL("../../../examples/modules/swarm-office", import.meta.url))
  const cli = harness()
  assert.equal(await cli.run("extensions", "review", office, "--json"), 0)
  const report = JSON.parse(cli.out.join(""))
  assert.match(report.sessions, /first message/)
  assert.equal(report.backend, undefined)
  const text = harness({ interactive: true })
  assert.equal(await text.run("extensions", "review", office), 0, text.err.join("\n"))
  assert.ok(text.out.join("\n").includes("Start private Cloud chats (choose a computer when enabled); reopen, follow up on, stop, watch and read final answers from chats created through this extension. Exchanging messages between chats requires separate approval for the exact chats involved  " + report.sessions))
  const { dir, root } = fixture()
  t.after(() => rmSync(root, { recursive: true, force: true }))
  writeFileSync(join(dir, "openwork.json"), JSON.stringify({ ...metadata, sessions: report.sessions }))
  await assert.rejects(loadExtension(dir))
})

test("media imports require specific reviewed purposes on a member client", async t => {
  const { dir, root } = fixture()
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const client = "ui/client.tsx"
  const write = (media: unknown, entry: string | null = client) => writeFileSync(join(dir, "openwork.json"),
    JSON.stringify({ ...metadata, client: entry ?? undefined, media }))
  writeFileSync(join(dir, client), 'import { request } from "openwork:media"; export const content = { request }')
  for (const media of [undefined, {}, { microphone: "" }, { screen: "x\ny" }, { all: "Record" }]) {
    write(media)
    await assert.rejects(loadExtension(dir))
  }
  write({ microphone: "Dictate text" }, null)
  await assert.rejects(loadExtension(dir))
  write({ microphone: "Dictate text" })
  const { release, digest } = await loadExtension(dir)
  assert.deepEqual(release.media, { microphone: "Dictate text" })
  assert.match(release.client?.code ?? "", /openwork:media/)
  write({ microphone: "Dictate text", appAudio: "Transcribe the selected app" })
  assert.notEqual((await loadExtension(dir)).digest, digest)
  const cli = harness()
  assert.equal(await cli.run("extensions", "review", dir), 0)
  assert.equal(JSON.parse(cli.out.join("\n")).media.appAudio, "Transcribe the selected app")
})

test("workspace imports require a reviewed client and keep backend permissions separate", async t => {
  const { dir, root } = fixture()
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const client = "ui/client.tsx"
  const write = (permissions: string[], extra: object = {}) =>
    writeFileSync(join(dir, "openwork.json"), JSON.stringify({ ...metadata, client, permissions, ...extra }))
  writeFileSync(join(dir, client), [
    'import { useCollection, useWorkspace } from "openwork:workspace"',
    'import { getNote } from "openwork:backend"',
    'export const content = { useCollection, useWorkspace, getNote }',
  ].join("\n"))
  await assert.rejects(loadExtension(dir), /workspace.read/)
  for (const permissions of [
    ["workspace.write"], ["workspace.read", "workspace.guests"], ["workspace.read", "workspace.read"],
    ["workspace.read", "workspace.unknown"],
  ]) {
    write(["storage.read", ...permissions])
    await assert.rejects(loadExtension(dir))
  }
  write(["storage.read"], { workspacePermissions: ["workspace.read"] })
  await assert.rejects(loadExtension(dir))
  write(["storage.read", "workspace.read"], { client: undefined })
  await assert.rejects(loadExtension(dir))
  write(["storage.read", "workspace.read", "workspace.agent"])
  const { release, digest } = await loadExtension(dir)
  assert.deepEqual(release.workspacePermissions, ["workspace.read", "workspace.agent"])
  assert.deepEqual(release.permissions, ["storage.read"])
  assert.match(release.client?.code ?? "", /openwork:workspace/)
  assert.doesNotMatch(release.client?.code ?? "", /node_modules|synthetic-server-secret/)
  write(["storage.read", "workspace.read"])
  assert.notEqual((await loadExtension(dir)).digest, digest)
  for (const name of ["approvals", "meetings"]) {
    const example = new URL("../../../examples/modules/" + name + "/openwork.d.ts", import.meta.url)
    assert.equal(readFileSync(example, "utf8"), extensionTypes())
  }
  const cli = harness()
  assert.equal(await cli.run("extensions", "review", dir), 0, cli.err.join("\n"))
  assert.match(cli.out.join("\n"), /workspace.read/)
  assert.equal(cli.calls.length + cli.started.length, 0)
})

test("only a separately reviewed guest program can run for an app invitation", async t => {
  const { dir, root, path } = fixture()
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const guest = "ui/guest.tsx"
  const permissions = ["storage.read", "workspace.read", "workspace.share", "workspace.guests", "workspace.app"]
  const write = (extra: object = {}) => writeFileSync(join(dir, "openwork.json"), JSON.stringify({
    ...metadata, client: "ui/client.tsx", permissions, guest, ...extra,
  }))
  const page = (source: string) => writeFileSync(join(dir, guest), source)
  for (const invalid of [{ guest: undefined }, { guest: "ui/client.tsx" }, { permissions: permissions.slice(0, -1) }]) {
    write(invalid)
    await assert.rejects(loadExtension(dir), /separate guest entry/)
  }
  write()
  for (const source of [
    'import { getNote } from "openwork:backend"; export default getNote',
    'import { useAgent } from "openwork:workspace"; export default useAgent',
    'import { Button } from "@openwork/ui/modules"; export default Button',
    'export default () => import("../common")',
    'export const Page = () => null',
  ]) {
    page(source)
    await assert.rejects(loadExtension(dir), /Client compilation failed/)
  }
  const component = 'import type { GuestPageProps } from "openwork:workspace"; export default function Page({name}: GuestPageProps) { return <h1>Visitor screen {name}</h1> }'
  page(component)
  const { release, digest } = await loadExtension(dir)
  const program = release.client?.guest
  assert.ok(program && release.client)
  assert.match(program.code, /Visitor screen/)
  assert.doesNotMatch(program.code, /synthetic-server-secret|openwork:backend|__openworkCall|Microphone/)
  assert.doesNotMatch(release.client.code, /Visitor screen/)
  assert.equal((await loadExtension(dir)).digest, digest)
  page(component.replace("Visitor screen", "Guest view"))
  assert.notEqual((await loadExtension(dir)).digest, digest)
  writeFileSync(path, JSON.stringify({ ...release, client: { ...release.client, guest: { ...program, code: program.code + " " } } }))
  await assert.rejects(loadExtension(path), /integrity/)
})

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

test("guide review and lookup keep help outside action grants and verify the organization", async t => {
  const { dir, root } = fixture()
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const section = { id: "read", title: "Read", body: "Read one item.", examples: ["Show the latest item."] }
  writeFileSync(join(dir, "openwork.json"), JSON.stringify({ ...metadata, client: "ui/client.tsx", guide: { sections: [section] } }))
  const review = harness()
  assert.equal(await review.run("extensions", "review", dir, "--json"), 0)
  const { digest, guide } = JSON.parse(review.out.join(""))
  assert.deepEqual(guide, [{ id: section.id, title: section.title }])
  const source = { id: metadata.id, version: metadata.version, name: metadata.name, revision: 2, digest }
  const result = { kind: "section", source, section, memberActions: [action] }
  const command = ["extensions", "guide", metadata.id, "read", "--org", ORG.id, "--json"]
  const make = (organizationId: string) => harness({
    env: { OPENWORK_API_TOKEN: token }, routes: ({ path, method }) => {
      if (method === "GET" && path === base + "/guides") return { body: { organizationId, memberId: "person", userId: "user", result } }
    },
  })
  const cli = make(ORG.id)
  assert.equal(await cli.run(...command), 0, cli.err.join("\n"))
  const body = JSON.parse(cli.out.join(""))
  assert.deepEqual(body.section, section)
  assert.deepEqual(body.memberActions, [action])
  assert.match(body.notice, /cannot grant/)
  assert.equal(cli.sent("GET", base + "/guides")[0]?.query, "?extensionId=" + metadata.id + "&section=read")
  assert.equal(await make(BETA.id).run(...command), 1)
  assert.equal(await make(ORG.id).run("extensions", "guide", metadata.id, "edit", "--org", ORG.id), 1)
})

test("admin installs, lists and removes one approved UI-only release with org and revision checks", async () => {
  const { dir } = fixture()
  const clean = join(dir, "clean")
  mkdirSync(clean)
  writeFileSync(join(clean, "openwork.json"), JSON.stringify(ui))
  writeFileSync(join(clean, "client.tsx"), "export const projects = {}")
  const { release, digest } = await loadExtension(clean)
  const approval = ["--org", ORG.id, "--approve", digest]
  const cli = admin()
  assert.equal(await cli.run("extensions", "install", clean, ...approval, "--none"), 0, cli.err.join("\n"))
  const write = cli.sent("PUT", base)[0]
  const expected = { organizationId: ORG.id, id: ui.id, expectedRevision: 0, approvedDigest: digest, release }
  const audience = { mode: "members", members: [] }
  assert.deepEqual(write?.body, { ...expected, audience })
  assert.equal(write?.headers.get("authorization"), "Bearer " + token)
  assert.equal(write?.headers.get("x-openwork-org-id"), ORG.id)
  const pins = [{ id: ui.id, version: ui.version, name: ui.name, client: true, digest, revision: 8, actions: [],
    permissions: [], requiredPermissions: [], audience, audienceRevision: 1 }]
  const managed = admin(pins)
  assert.equal(await managed.run("extensions", "list", "--org", ORG.id, "--json"), 0)
  assert.deepEqual(JSON.parse(managed.out.join("")).installations, pins)
  assert.equal(await managed.run("extensions", "remove", ui.id, ...approval, "--dry-run"), 0)
  assert.equal(await managed.run("extensions", "remove", ui.id, ...approval), 0)
  assert.deepEqual(managed.sent("PUT", base).map(call => call.body), [{ ...expected, release: null, expectedRevision: 8 }])
  const conflict = admin(pins, ORG.id, 409)
  assert.equal(await conflict.run("extensions", "install", clean, ...approval), 1)
  assert.deepEqual(conflict.sent("PUT", base).map(call => call.body), [{ ...expected, expectedRevision: 8, expectedAudienceRevision: 1 }])
  const wrong = admin([], BETA.id)
  assert.equal(await wrong.run("extensions", "install", clean, ...approval), 1)
  assert.equal(wrong.sent("PUT", base).length, 0)
  const refused = admin()
  for (const flags of [approval, ["--approve", digest], ["--org", ORG.id, "--force"], [...approval, "--org", BETA.id],
    ["--org", ORG.slug, "--approve", digest], ["--org", ORG.id, "--approve", "0".repeat(64)]]) {
    assert.equal(await refused.run("extensions", "install", clean, ...flags), 1)
  }
  assert.equal(await refused.run("extensions", "remove", ui.id, ...approval), 1)
  writeFileSync(join(clean, "client.tsx"), "export const projects = { label: 'Updated' }")
  assert.equal(await refused.run("extensions", "install", clean, ...approval), 1)
  assert.equal(refused.sent("PUT", base).length, 0)
})

test("the standalone CLI builds and reviews the same client and guest bytes outside the checkout", async (context) => {
  const { dir, path, root } = fixture()
  const { release, digest } = await loadExtension(dir)
  writeFileSync(path, JSON.stringify(release))
  context.after(() => rmSync(root, { recursive: true, force: true }))
  const archive = buildCliTarGz(join(import.meta.dirname, ".."))
  const extracted = spawnSync("tar", ["-xz", "-C", root], { input: archive })
  assert.equal(extracted.status, 0, extracted.stderr.toString())
  const run = (...args: string[]) => spawnSync(process.execPath, [join(root, "bin/openwork.mjs"), "extensions", ...args, "--json"],
    { cwd: root, encoding: "utf8", env: { HOME: root } })
  const review = (source: string) => run("review", source)
  const approved = review(path)
  assert.equal(approved.status, 0, approved.stderr)
  assert.equal(JSON.parse(approved.stdout).digest, digest)
  const compiled = review(dir)
  assert.equal(compiled.status, 0, compiled.stderr)
  assert.equal(JSON.parse(compiled.stdout).digest, digest)
  assert.ok(readFileSync(join(root, "src/extension-schema.ts"), "utf8").includes("./extension-permissions.ts"))
  const meetings = join(import.meta.dirname, "../../../examples/modules/meetings")
  const guest = review(meetings)
  assert.equal(guest.status, 0, guest.stderr)
  assert.ok(JSON.parse(guest.stdout).guest.sha256)
  assert.equal(JSON.parse(guest.stdout).digest, (await loadExtension(meetings)).digest)

  const starter = join(root, "My notes")
  const preview = run("init", starter, "--dry-run")
  assert.equal(preview.status, 0, preview.stderr)
  assert.equal(JSON.parse(preview.stdout).dryRun, true)
  assert.equal(statSync(starter, { throwIfNoEntry: false }), undefined)
  mkdirSync(starter)
  const created = run("init", starter)
  assert.equal(created.status, 0, created.stderr)
  assert.equal(readFileSync(join(starter, "openwork.d.ts"), "utf8"), extensionTypes())
  const guard = join(starter, "notes.ts")
  const changed = readFileSync(guard, "utf8")
    .replace("text: string", "text: string; category?: string")
    .replace("return typeof value.text", 'return (value.category === undefined || typeof value.category === "string") && typeof value.text')
  writeFileSync(guard, changed)
  assert.equal(run("init", starter, "--force").status, 1)
  assert.equal(readFileSync(guard, "utf8"), changed)
  const linked = join(root, "alias")
  const empty = join(root, "empty")
  mkdirSync(empty)
  symlinkSync(empty, linked, "junction")
  assert.equal(run("init", linked).status, 1)
  const local = spawnSync(process.execPath, ["--test", "notes.test.ts"], { cwd: starter, encoding: "utf8", env: { HOME: root } })
  assert.equal(local.status, 0, local.stdout + local.stderr)
  const output = join(root, "notes.json")
  const build = run("build", starter, "--out", output)
  assert.equal(build.status, 0, build.stderr)
  const audit = review(output)
  assert.equal(audit.status, 0, audit.stderr)
  assert.equal(JSON.parse(build.stdout).digest, JSON.parse(audit.stdout).digest)
  const rehearsal = run("rehearse", output)
  assert.equal(rehearsal.status, 0, rehearsal.stderr)
  assert.equal(JSON.parse(rehearsal.stdout).digest, JSON.parse(audit.stdout).digest)
  assert.equal(JSON.parse(rehearsal.stdout).mode, "simulation")
  assert.equal(run("rehearse", output, "--mode", "den").status, 1)
  assert.equal(JSON.parse(build.stdout).digest, (await loadExtension(starter)).digest)
  assert.deepEqual(JSON.parse(audit.stdout).workspacePermissions, ["workspace.read", "workspace.write", "workspace.share"])
  assert.doesNotMatch(readFileSync(output, "utf8"), /Bring the latest drawings|Earlier format|Local example/)
  writeFileSync(join(starter, "client.tsx"), 'import fs from "node:fs"; export default { fs }')
  const unsafe = review(starter)
  assert.equal(unsafe.status, 1)
  assert.match(unsafe.stderr, /invalid_extension/)
})

test("workspace rehearsal uses the reviewed bytes and current role rules without touching an account", async t => {
  const root = mkdtempSync(join(tmpdir(), "rehearsal-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const meetings = join(import.meta.dirname, "../../../examples/modules/meetings")
  const { release, digest } = await loadExtension(meetings)
  const file = join(root, "review.json")
  writeFileSync(file, JSON.stringify(release))
  const fixture = join(root, "fixture.json")
  writeFileSync(fixture, JSON.stringify({
    shared: { collection: "requests", parent: ["teams", "design"], data: { amount: 20 } },
    private: { collection: "requests", parent: ["teams", "finance"], data: { amount: 30 } },
    edit: { amount: 25 },
  }))
  const cli = harness({ env: { OPENWORK_API_TOKEN: token, OPENWORK_ORG_ID: BETA.id } })
  const args = ["extensions", "rehearse", file, "--file", fixture, "--json"]
  assert.equal(await cli.run(...args), 0, cli.err.join("\n"))
  const result = JSON.parse(cli.out.join(""))
  assert.equal(result.mode, "simulation")
  assert.equal(result.digest, digest)
  assert.deepEqual(result.roles, [
    { identity: "Owner", shared: true, private: true, edit: true },
    { identity: "Editor", shared: true, private: true, edit: true },
    { identity: "Viewer", shared: true, private: true, edit: false },
    { identity: "Guest", shared: true, private: false, edit: true },
    { identity: "Revoked editor", shared: false, private: false, edit: false },
  ])
  assert.equal(result.assistant, "no-model")
  assert.equal(result.guest, "app")
  assert.ok(!JSON.stringify(result).includes("finance"))
  assert.equal(cli.calls.length, 0)
  const dry = harness()
  assert.equal(await dry.run(...args, "--mode", "den", "--dry-run"), 0)
  assert.equal(JSON.parse(dry.out.join("")).mode, "simulation")
  assert.equal(dry.calls.length, 0)
  for (const database of ["mysql://example.test", "mysql://127.0.0.1/team", "mysql://127.0.0.1/?socketPath=test"]) {
    const invalid = harness({ env: { DEN_API_TEST_MYSQL_URL: database } })
    assert.equal(await invalid.run(...args, "--mode", "den"), 1)
    assert.match(invalid.err.join(""), /invalid_database/)
    assert.equal(invalid.calls.length, 0)
  }
  const cli2 = harness()
  for (const bad of [["https://example.test/x"], [file, "--org", ORG.id], [file, "--mode", "live"]]) {
    assert.equal(await cli2.run("extensions", "rehearse", ...bad), 1)
  }
  writeFileSync(fixture, "{}")
  assert.equal(await cli2.run(...args), 1)
  writeFileSync(file, JSON.stringify({ ...release, client: { ...release.client, code: "broken" } }))
  assert.equal(await cli2.run("extensions", "rehearse", file), 1)
  assert.equal(cli2.calls.length, 0)
})

test("extensions init creates a new offline project from the same source as the archive", async t => {
  const root = mkdtempSync(join(tmpdir(), "extension-starter-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const project = join(root, "Lunch orders")
  const cli = harness({})
  assert.equal(await cli.run("extensions", "init", project), 0, cli.err.join("\n"))
  assert.equal(readFileSync(join(project, "openwork.d.ts"), "utf8"), extensionTypes())
  const { release } = await loadExtension(project, "build")
  assert.deepEqual([release.id, release.name], ["lunch-orders", "Lunch orders"])
  assert.match(release.client?.code ?? "", /Lunch orders/)
  assert.doesNotMatch(readFileSync(join(project, "package.json"), "utf8") + release.client?.code, /shared-notes|Shared notes/)
  assert.equal(await harness({}).run("extensions", "init", join(root, "2027")), 1)
  const rehearsal = harness()
  assert.equal(await rehearsal.run("extensions", "rehearse", project, "--json"), 0)
  const scenario = JSON.parse(rehearsal.out.join(""))
  assert.equal(scenario.guest, "disabled")
  assert.equal(scenario.assistant, "disabled")
  assert.deepEqual(scenario.roles[3], { identity: "Guest", shared: false, private: false, edit: false })
  assert.equal(await cli.run("extensions", "init", project), 1)
})

test("one manifest works for a local preview and an installable release, and a mistake names its field", async t => {
  const root = mkdtempSync(join(tmpdir(), "extension-manifest-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const project = join(root, "dashboard")
  mkdirSync(project)
  const manifest = { id: "dashboard", name: "Dashboard", version: "1.0.0", client: "client.tsx" }
  const save = (value: object) => writeFileSync(join(project, "openwork.json"), JSON.stringify(value))
  writeFileSync(join(project, "client.tsx"), 'export const content = { "@home": { label: "Dashboard", render: () => <p>Hello</p> } }')
  writeFileSync(join(root, "deployment.json"), JSON.stringify({
    organizationId: "local", apps: [{ id: "office", name: "Office", version: "1.0.0", modules: ["dashboard"] }],
  }))
  save(manifest)
  const preview = spawnSync(process.execPath, [
    join(import.meta.dirname, "../../module-host/source/cli.mjs"), "review", join(root, "deployment.json"),
  ], { encoding: "utf8" })
  assert.equal(preview.status, 0, preview.stderr)
  const { release, digest } = await loadExtension(project, "build")
  assert.deepEqual([release.permissions, release.requiredPermissions], [[], []])
  save({ ...manifest, permissions: [], requiredPermissions: [] })
  assert.equal((await loadExtension(project, "build")).digest, digest)
  const { name, ...unnamed } = manifest
  const mistakes: [object, RegExp][] = [
    [unnamed, /openwork\.json\. name: /],
    [{ ...manifest, name, id: "Dashboard", version: "1.0" }, /id: Use lowercase letters.* version: Use three numbers/],
    [{ ...manifest, description: "Home" }, /description/],
    [{ ...manifest, permissions: ["workspace.read", "workspace.writes"] }, /permissions: "workspace\.writes" .*workspace\.write/],
    [{ ...manifest, permissions: ["workspace.share"] }, /permissions: Include workspace\.read/],
    [{ ...manifest, permissions: ["storage.read"] }, /storage\.read is only for a service.*backend\.json/],
    [{ ...manifest, client: "" }, /client: Use a file name/],
    [{ ...manifest, actions: [], reason: "Home" }, /declarative module.*openwork publish/],
  ]
  for (const [value, message] of mistakes) {
    save(value)
    await assert.rejects(loadExtension(project, "build"), message)
  }
})

const ownerId = "om_" + "0".repeat(25) + "1"
const memberId = "om_" + "0".repeat(25) + "2"
const staleId = "om_" + "0".repeat(25) + "3"
const directory = {
  ...DETAILS,
  members: DETAILS.members.map((row, index) => ({ ...row, id: index ? memberId : ownerId })),
}
const pilot = { mode: "members", members: [memberId] }
const installation = {
  ...metadata, digest: "a".repeat(64), revision: 14, client: true, actions: [action],
  audience: pilot, audienceRevision: 7,
}
const audiencePath = base + "/" + metadata.id + "/audience"
const statusPath = base + "/" + metadata.id + "/status"
const orgOption = ["--org", ORG.id]
const edit = ["extensions", "audience", metadata.id, ...orgOption]
const check = ["extensions", "why", metadata.id, ...orgOption]
function pilots({
  installations = [installation], directoryReply = { body: directory }, write = { body: { revision: 14, audienceRevision: 8 } },
  status = { status: 404 }, interactive = false,
}: { installations?: unknown[]; directoryReply?: Reply; write?: Reply; status?: Reply; interactive?: boolean } = {}) {
  return harness({
    interactive, env: { OPENWORK_API_TOKEN: token, OPENWORK_ORG_ID: BETA.id },
    routes: ({ path, method }) => {
      if (path === "/v1/org") return directoryReply
      if (method === "PUT") return write
      if (path === statusPath) return status
      if (path === base + "/source") return { body: { organizationId: ORG.id, userId: "user_1", memberId: ownerId, installations } }
    },
  })
}

test("impact compares the saved pilot and candidate without sharing customer records, client bytes or granting access", async t => {
  const { root, dir, path } = fixture()
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const workspaceFormats = [{ collection: "notes", fields: [{ name: "text", types: ["string"] }] }]
  writeFileSync(join(dir, "openwork.json"), JSON.stringify({
    ...metadata, client: "ui/client.tsx", permissions: ["storage.read", "workspace.read"], workspaceFormats,
  }))
  const { release, digest, backend } = await loadExtension(dir)
  writeFileSync(path, JSON.stringify(release))
  const pin = {
    organizationId: ORG.id, expectedRevision: 14, expectedAudienceRevision: 7,
    previousDigest: installation.digest, candidateDigest: digest,
  }
  const route = base + "/" + release.id + "/impact"
  const result = {
    ...pin, id: release.id, workspaces: 3,
    binding: { name: "old-service", descriptorDigest: "b".repeat(64), tools: ["oldTool"] },
    records: { compatible: 7, incompatible: 1, unchecked: 3 }, invitations: { current: 2, ending: 2, expired: 1, ended: 0 },
  }
  const session = (change?: object, interactive = false) => harness({
    interactive, env: { OPENWORK_API_TOKEN: token, OPENWORK_ORG_ID: ORG.id },
    routes: ({ path, method }) => {
      if (method === "POST" && path === route) return { body: { ...result, ...change } }
      if (path === base + "/source") return { body: {
        organizationId: ORG.id, userId: "user_1", memberId: ownerId, installations: [{ ...installation, sessions: "Assignment chats" }],
      } }
    },
  })
  const cli = session()
  const args = ["extensions", "impact", path, ...orgOption]
  assert.equal(await cli.run(...args, "--json"), 0, cli.err.join("\n"))
  assert.deepEqual(cli.sent("POST", route).map(call => call.body), [{ ...pin, workspaceFormats }])
  assert.ok(!cli.calls.some(call => call.method === "PUT"))
  const report = JSON.parse(cli.out.join(""))
  assert.equal(report.origin, "Local release")
  assert.equal(report.candidateDigest, digest)
  assert.equal(report.previousDigest, installation.digest)
  assert.equal(report.audience, "1 selected member")
  assert.deepEqual(report.added, ["workspace.read"])
  assert.deepEqual(report.removed, ["assignment chats", "tool.oldTool"])
  assert.equal(report.candidateBinding.descriptorDigest, backend?.digest)
  assert.equal(report.previousBinding.name, "old-service")
  assert.deepEqual(report.records, result.records)
  assert.deepEqual(report.invitations, result.invitations)
  assert.ok(report.restore.includes("--approve " + installation.digest))
  assert.doesNotMatch(cli.out.join(""), /synthetic-server-secret|client.code|import \{/)
  assert.ok(!cli.out.join("").includes(root))
  const human = session({}, true)
  assert.equal(await human.run(...args), 0, human.err.join("\n"))
  assert.match(human.out.join(""), /1 incompatible · 3 unchecked/)
  assert.match(human.out.join(""), /2 of 2 current links will end/)
  for (const change of [{ organizationId: BETA.id }, { candidateDigest: "b".repeat(64) }, { expectedAudienceRevision: 8 }]) {
    assert.equal(await session(change).run(...args), 1)
  }
  const invalid = session()
  writeFileSync(path, JSON.stringify({ ...release, workspaceFormats: [...workspaceFormats, ...workspaceFormats] }))
  assert.equal(await invalid.run(...args), 1)
  assert.equal(invalid.sent("POST", route).length, 0)
})

test("first install requires one explicit audience, resolves active members and previews privileges without writing", async () => {
  const { dir, path } = fixture()
  const { digest, release } = await loadExtension(dir)
  writeFileSync(path, JSON.stringify(release))
  const command = ["extensions", "install", path, ...orgOption, "--approve", digest]
  const cli = pilots({ installations: [], write: { body: { revision: 3 } } })
  for (const invalid of [[], ["--none", "--everyone"], ["--members", ""], ["--members", "Sam,"],
    ["--members", "Sam", "--members", ownerId], ["--members", "new@acme.test"], ["--remove", memberId]]) {
    assert.equal(await cli.run(...command, ...invalid), 1)
  }
  const flags = ["--members", "SAM@acme.test, " + memberId + ", Owner"]
  assert.equal(await cli.run(...command, ...flags, "--dry-run", "--json"), 0, cli.err.join("\n"))
  const preview = JSON.parse(cli.out.join(""))
  const audience = { mode: "members", members: [ownerId, memberId] }
  assert.equal(preview.dryRun, true)
  assert.deepEqual(preview.audience, audience)
  assert.equal(preview.count, 2)
  assert.deepEqual(preview.permissions, release.permissions)
  assert.deepEqual(preview.requiredPermissions, release.requiredPermissions)
  assert.equal(preview.people[1].email, "sam@acme.test")
  assert.equal(preview.client, true)
  assert.equal(preview.version, metadata.version)
  assert.doesNotMatch(cli.out.join(""), /synthetic-server-secret|client.code|import \{/)
  assert.equal(cli.calls.some(call => call.method !== "GET"), false)
  assert.equal(await cli.run(...command, ...flags), 0)
  assert.deepEqual(cli.sent("PUT", base)[0]?.body, {
    organizationId: ORG.id, id: metadata.id, expectedRevision: 0, approvedDigest: digest, release, audience,
  })
  const everyone = pilots({ installations: [], interactive: true })
  assert.equal(await everyone.run(...command, "--everyone", "--dry-run"), 0)
  assert.match(everyone.out.join(""), /including future members \(2 current\)/)
  assert.match(everyone.out.join(""), /full page privileges/)
})

test("upgrade, rollback and repeat installations preserve assignment and require an exact release acknowledgement", async () => {
  const { dir, path } = fixture()
  const { digest, release } = await loadExtension(dir)
  writeFileSync(path, JSON.stringify(release))
  const command = ["extensions", "install", path, ...orgOption, "--approve", digest]
  for (const version of ["0.9.0", "2.0.0"]) {
    const cli = pilots({ installations: [{ ...installation, version }], write: { body: { revision: 15 } } })
    assert.equal(await cli.run(...command, "--everyone"), 1)
    assert.equal(await cli.run(...command, "--none"), 1)
    assert.equal(await cli.run(...command), 0)
    assert.equal(await cli.run(...command, "--members", "sam"), 0)
    assert.equal(cli.sent("PUT", base).length, 2)
    for (const call of cli.sent("PUT", base)) {
      assert.deepEqual(call.body, {
        organizationId: ORG.id, id: metadata.id, approvedDigest: digest, expectedRevision: 14, expectedAudienceRevision: 7, release,
      })
    }
    assert.equal(cli.sent("PUT", audiencePath).length, 0)
  }
  const installations = [{ ...installation, digest }]
  const paused = pilots({
    installations: [{ ...installation, audience: { mode: "members", members: [] } }],
    write: { status: 409, body: { error: "revision_conflict" } },
  })
  assert.equal(await paused.run(...command, "--none"), 1)
  assert.deepEqual(paused.sent("PUT", base).map(call => call.body), [{
    organizationId: ORG.id, id: metadata.id, approvedDigest: digest, expectedRevision: 14, expectedAudienceRevision: 7, release,
  }])
  assert.match(paused.err.join(""), /audience may have changed/)
  const cli = pilots({ installations, write: { body: { revision: 14, unchanged: true } } })
  assert.equal(await cli.run(...command), 0, cli.err.join(""))
  assert.equal(JSON.parse(cli.out.join("")).unchanged, true)
  const changed = pilots({ installations, write: { body: { revision: 15 } } })
  assert.equal(await changed.run(...command), 1)
})

test("the custom model behavior limit gives administrators a way to resolve the conflict", async () => {
  const conflict = { error: "custom_model_behavior_limit", message: "Limit of 32 custom model behaviors per member. Narrow the audience." }
  const cli = pilots({ write: { status: 409, body: conflict } })
  assert.equal(await cli.run(...edit, "--everyone", "--json"), 1)
  assert.deepEqual(JSON.parse(cli.err.join("")), conflict)
  assert.equal(cli.sent("PUT", audiencePath).length, 1)
})

test("audience reads and edits use the admin pin, preserve its release revision and check both revisions", async () => {
  const admin = pilots({ interactive: true })
  assert.equal(await admin.run(...edit), 0)
  assert.equal(admin.sent("PUT", audiencePath).length, 0)
  const text = admin.out.join("")
  for (const expected of [memberId, "Sam", "sam@acme.test", "members.update", "storage.read", "openworkModules", metadata.version]) {
    assert.ok(text.includes(expected))
  }
  for (const [args, audience] of [
    [["--add", "owner@acme.test"], { mode: "members", members: [ownerId, memberId] }],
    [["--remove", "Sam"], { mode: "members", members: [] }],
    [["--members", ownerId], { mode: "members", members: [ownerId] }],
    [["--everyone"], { mode: "everyone" }],
    [["--none"], { mode: "members", members: [] }],
  ] as const) {
    const cli = pilots()
    assert.equal(await cli.run(...edit, ...args, "--dry-run"), 0, cli.err.join(""))
    assert.deepEqual(JSON.parse(cli.out.join("")).audience, audience)
    assert.equal(cli.calls.some(call => call.method !== "GET"), false)
    assert.equal(await cli.run(...edit, ...args), 0, cli.err.join(""))
    assert.deepEqual(cli.sent("PUT", audiencePath).map(call => call.body), [{
      organizationId: ORG.id, approvedDigest: installation.digest, expectedRevision: 14, expectedAudienceRevision: 7, audience,
    }])
    assert.equal(cli.sent("PUT", base).length, 0)
  }
  const unchanged = pilots({ write: { body: { revision: 14, audienceRevision: 7, unchanged: true } } })
  assert.equal(await unchanged.run(...edit, "--add", "Sam"), 0)
  assert.equal(JSON.parse(unchanged.out.join("")).unchanged, true)
  const left = pilots({ installations: [{ ...installation, audience: { mode: "members", members: [staleId, memberId, ownerId] } }] })
  assert.equal(await left.run(...edit, "--remove", memberId), 0)
  assert.deepEqual(JSON.parse(left.out.join("")).audience, { mode: "members", members: [ownerId] })
  const revoked = pilots({ installations: [{ ...installation, audience: { mode: "members", members: [staleId] } }] })
  assert.equal(await revoked.run(...edit, "--remove", staleId), 0)
  assert.equal(JSON.parse(revoked.out.join("")).count, 0)
})

test("selection fails on unresolved, ambiguous, unjoined or cross-organization members and never invites them", async () => {
  const duplicate = { ...directory, members: directory.members.map(row => ({ ...row, user: { ...row.user, name: "Sam" } })) }
  const unjoined = { ...directory, members: directory.members.map(row => ({ ...row, joinedAt: null })) }
  const foreign = { ...directory, organization: BETA }
  for (const [body, selector] of [
    [duplicate, "Sam"], [directory, "sa"], [directory, staleId], [directory, "new@acme.test"],
    [unjoined, memberId], [foreign, memberId],
  ] as const) {
    const cli = pilots({ directoryReply: { body } })
    assert.equal(await cli.run(...edit, "--add", selector), 1)
    assert.equal(cli.calls.some(call => call.method !== "GET"), false)
    if (selector === "sa") assert.match(cli.err.join(""), /sam@acme.test/)
  }
  const restricted = pilots({ directoryReply: { status: 403 } })
  assert.equal(await restricted.run(...edit), 0)
  assert.equal(await restricted.run(...edit, "--add", "Owner"), 1)
  assert.match(restricted.out.join(""), new RegExp(memberId))
  assert.doesNotMatch(restricted.out.join(""), /acme\.test/)
  assert.equal(await restricted.run(...edit, "--add", ownerId), 0)
  assert.equal(restricted.sent("PUT", audiencePath).length, 1)
  const all = pilots({ installations: [{ ...installation, audience: { mode: "everyone" } }] })
  assert.equal(await all.run(...edit, "--remove", "Sam"), 1)
  assert.equal(all.sent("PUT", audiencePath).length, 0)
})

test("audience changes reject conflicts, wrong revisions and stale sign-in without unguarded retries", async () => {
  for (const write of [
    { status: 409 }, { status: 403, body: { reason: "fresh_auth_required" } },
    { body: { revision: 13, audienceRevision: 8 } }, { body: { revision: 14, audienceRevision: 7 } },
  ]) {
    const cli = pilots({ write })
    assert.equal(await cli.run(...edit, "--none"), 1)
    assert.equal(cli.sent("PUT", audiencePath).length, 1)
  }
})

test("why checks the current account only, validates the identity and never requests the source or member directory", async () => {
  for (const status of ["available", "not_assigned", "permission_required", "service_unavailable", "invalid_release"]) {
    const body = { id: metadata.id, status, ...(status === "available" ? { version: "1.0.0", client: true, backend: true } : {}) }
    const cli = pilots({ status: { body } })
    assert.equal(await cli.run(...check, "--json"), 0, cli.err.join(""))
    assert.equal(JSON.parse(cli.out.join("")).status, status)
    assert.deepEqual(cli.calls.map(call => call.path), ["/v1/me/orgs", statusPath])
    if (status === "available") assert.match(cli.out.join(""), /within a minute/)
  }
  for (const status of [{ status: 404 }, { status: 403 }, { status: 503 }, { body: { id: "other", status: "available" } }]) {
    const cli = pilots({ status })
    assert.equal(await cli.run(...check), 1)
    assert.equal(cli.sent("GET", base + "/source").length, 0)
  }
  const invalid = pilots()
  assert.equal(await invalid.run("extensions", "why", "../source", ...orgOption), 1)
  assert.equal(invalid.calls.length, 0)
})
