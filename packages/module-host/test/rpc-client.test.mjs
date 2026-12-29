import assert from "node:assert/strict"
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { pathToFileURL } from "node:url"
import { publish, review } from "../source/build.mjs"

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "rpc-client-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const put = (file, data) => writeFile(join(dir, file), typeof data === "string" ? data : JSON.stringify(data))
  // Resolve the external JSX runtime from the same React peer as the app.
  const app = createRequire(new URL("../../../apps/app/package.json", import.meta.url))
  await mkdir(join(dir, "node_modules"))
  await symlink(dirname(app.resolve("react/package.json")), join(dir, "node_modules/react"), "junction")
  await put("deployment.json", {
    organizationId: "local",
    apps: [
      { id: "office", name: "Office", version: "1.0.0", modules: ["notes"] },
      { id: "field", name: "Field", version: "2.0.0", modules: ["notes", "briefing"] },
    ],
  })
  await mkdir(join(dir, "notes"))
  await put("notes/openwork.json", { name: "Notes", client: "page.tsx", server: "server.ts" })
  await put("notes/server.ts", `
    export type Summary = { text: string }
    export async function summarize(id: string, lines?: number): Promise<Summary> {
      return { text: "SERVER_ONLY" + id + lines }
    }
  `)
  await put("notes/format.ts", 'export function caption(id: string) { return "Note " + id.trim() }')
  await put("notes/page.tsx", `
    import { withRequest } from "@openwork/module-host/rpc"
    import { summarize, type Summary } from "./server"
    import { caption } from "./format"

    function request(id: string, options: { signal?: AbortSignal, requestId?: string }): Promise<Summary> {
      return withRequest(summarize, options)(id)
    }
    function Editor({ run }: { run: typeof summarize, request: typeof request }) {
      return <button onClick={() => run("draft")}>{caption(" draft ")}</button>
    }
    export const content = { "@notes": {
      label: "Notes", render: () => <Editor run={summarize} request={request} />
    } }
  `)
  await mkdir(join(dir, "briefing"))
  await put("briefing/openwork.json", { name: "Briefing", client: "client.ts", server: "server.ts" })
  await put("briefing/server.ts", 'export async function greeting(): Promise<string> { return "SERVER_ONLY" }')
  await put("briefing/client.ts", `
    import { greeting } from "./server"
    export const sidebar = { top: { label: await greeting(), href: "/home" } }
  `)
  const result = await review(join(dir, "deployment.json"))
  assert.doesNotMatch(result.client, /SERVER_ONLY/)
  const output = join(dir, "release")
  await publish(result, result.digest, output)
  const { default: load } = await import(pathToFileURL(join(output, "client.mjs")).href)
  return load
}

function editor(release, appId = "office") {
  const notes = release.apps.find(app => app.id === appId).sources.find(source => source.id === "notes")
  assert.ok(!notes.failed)
  return notes.exports.content["@notes"].render()
}

test("published TypeScript clients bind server imports to each visit", async t => {
  const load = await fixture(t)
  assert.equal(load.rpc, true)
  assert.deepEqual(load.catalog.apps[0].sources[0].permissions, ["rpc-notes.summarize@1"])

  await t.test("TSX and local helpers run without transport until an imported function is called", async () => {
    const calls = []
    const office = await load("office", async (...args) => {
      calls.push(args)
      return { text: args[2].id }
    })
    const page = editor(office)
    const button = page.type(page.props)
    assert.equal(button.props.children, "Note draft")
    assert.equal(page.props.run[Symbol.for("@openwork/module-host/action/1")], "rpc-notes.summarize@1")
    assert.deepEqual(Object.keys(page.props.run), [])
    assert.equal(office.apps[1].sources[1].exports, undefined)
    assert.deepEqual(calls, [])
    assert.deepEqual(await button.props.onClick(), { text: "draft" })
    assert.deepEqual(await page.props.run("draft", 2), { text: "draft" })
    assert.deepEqual(calls.map(args => args.slice(0, 4)), [
      ["notes", "rpc-notes.summarize@1", { id: "draft" }, undefined],
      ["notes", "rpc-notes.summarize@1", { id: "draft", lines: 2 }, undefined],
    ])
    for (const args of calls) assert.match(args[4], /^[a-zA-Z0-9][a-zA-Z0-9_:-]{0,95}$/)
    assert.notEqual(calls[0][4], calls[1][4])
  })

  await t.test("overlapping app loads and later visits cannot rebind a retained proxy", async () => {
    const started = Promise.withResolvers()
    const greeting = Promise.withResolvers()
    const calls = []
    const transport = credential => async (source, action, input) => {
      calls.push([credential, source, action, input])
      if (source === "briefing") {
        started.resolve()
        return greeting.promise
      }
      return { text: credential + "/" + input.id }
    }
    const first = editor(await load("office", transport("first"))).props.run
    const pending = load("field", transport("field"))
    await started.promise
    const next = editor(await load("office", transport("next"))).props.run
    assert.deepEqual(await first("during"), { text: "first/during" })
    greeting.resolve("Field briefing")
    const field = await pending
    assert.equal(field.apps[1].sources[1].exports.sidebar.top.label, "Field briefing")
    const other = editor(field, "field").props.run
    assert.deepEqual(await Promise.all([next("a"), other("b"), first("c")]), [
      { text: "next/a" }, { text: "field/b" }, { text: "first/c" },
    ])
    assert.deepEqual(calls, [
      ["field", "briefing", "rpc-briefing.greeting@1", {}],
      ["first", "notes", "rpc-notes.summarize@1", { id: "during" }],
      ["next", "notes", "rpc-notes.summarize@1", { id: "a" }],
      ["field", "notes", "rpc-notes.summarize@1", { id: "b" }],
      ["first", "notes", "rpc-notes.summarize@1", { id: "c" }],
    ])
  })

  await t.test("withRequest forwards a retry ID and drops aborted requests and late responses", async () => {
    const calls = []
    const late = Promise.withResolvers()
    const { request } = editor(await load("office", async (...args) => {
      calls.push(args)
      return args[2].id === "slow" ? late.promise : { text: "ok" }
    })).props
    const controller = new AbortController()
    const options = { signal: controller.signal, requestId: "note:retry_1" }
    for (let i = 0; i < 2; i++) assert.deepEqual(await request("draft", options), { text: "ok" })
    const pending = request("slow", { ...options, requestId: "note:slow" })
    controller.abort()
    late.resolve({ text: "stale" })
    await assert.rejects(pending, { name: "AbortError" })
    await assert.rejects(request("aborted", { signal: controller.signal }), { name: "AbortError" })
    await assert.rejects(request("invalid", { requestId: "bad id" }), /valid OpenWork request ID/)
    const retry = ["notes", "rpc-notes.summarize@1", { id: "draft" }, controller.signal, "note:retry_1"]
    assert.deepEqual(calls, [retry, retry, [
      "notes", "rpc-notes.summarize@1", { id: "slow" }, controller.signal, "note:slow",
    ]])
    for (const args of calls) assert.equal(args[3], controller.signal)
  })

  await t.test("invalid arguments stop before dispatch and malformed results never reach the client", async () => {
    let calls = 0
    const { run } = editor(await load("office", async () => {
      calls++
      return { text: "ok", extra: true }
    })).props
    await assert.rejects(run(7), /arguments do not match/)
    await assert.rejects(run("draft", NaN), /arguments do not match/)
    assert.equal(calls, 0)
    await assert.rejects(run("draft"), /result does not match/)
    assert.equal(calls, 1)
  })

  await t.test("missing or denied transport cannot inherit another visit or poison a retry", async () => {
    const offline = await load("field")
    assert.equal(offline.apps[1].sources[1].failed, true)
    const disconnected = editor(offline, "field").props.run
    const denied = new Error("access denied")
    const rejected = await load("field", async () => { throw denied })
    assert.equal(rejected.apps[1].sources[1].failed, true)
    assert.doesNotMatch(JSON.stringify(rejected), /access denied/)
    const recovered = await load("field", async source => source === "briefing" ? "Ready" : { text: "saved" })
    assert.equal(recovered.apps[1].sources[1].exports.sidebar.top.label, "Ready")
    assert.deepEqual(await editor(recovered, "field").props.run("draft"), { text: "saved" })
    await assert.rejects(disconnected("draft"), /no OpenWork service connection/)
    await assert.rejects(editor(rejected, "field").props.run("draft"), error => error === denied)
  })
})
