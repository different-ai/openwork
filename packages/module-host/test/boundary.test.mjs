import assert from "node:assert/strict"
import { link, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { build } from "esbuild"
import { boundary } from "../source/boundary.mjs"
import { review } from "../source/build.mjs"

const secrets = /ENTRY_SENTINEL|HELPER_SENTINEL|SIBLING_SENTINEL/
const deployment = {
  organizationId: "local", apps: [{ id: "office", name: "Office", version: "1.0.0", modules: ["."] }],
}
const rpc = {
  name: "test-rpc",
  setup(engine) {
    engine.onResolve({ filter: /^@openwork\/module-host\/rpc$/ }, () => ({ path: "invoke", namespace: "sdk" }))
    engine.onLoad({ filter: /.*/, namespace: "sdk" }, () => ({ contents: 'export const invoke = id => "remote-" + id' }))
  },
}

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "rpc-boundary-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = file => join(dir, file)
  const put = (file, contents) => writeFile(path(file), typeof contents === "string" ? contents : JSON.stringify(contents))
  await mkdir(path("sibling"))
  await put("private.ts", 'export const token = "HELPER_SENTINEL"')
  await put("server.ts", 'import {token} from "./private"; export async function summarize(id: string) { return "ENTRY_SENTINEL" + id + token }')
  await put("sibling/server.ts", 'export const key = "SIBLING_SENTINEL"')
  await put("tsconfig.json", { compilerOptions: { paths: { "@feature/*": ["./*"] } } })
  await symlink(path("server.ts"), path("linked.ts"))
  await symlink(path("private.ts"), path("shortcut.ts"))
  await link(path("private.ts"), path("copy.ts"))
  const entry = path("server.ts")
  const blocked = [entry, path("private.ts"), path("sibling/server.ts")]
  const stub = 'import {invoke} from "@openwork/module-host/rpc"; export async function summarize(id) { return invoke(id) }'
  async function compile(contents, { owner = true, ...options } = {}) {
    const guard = await boundary(owner ? { entry, stub, blocked } : { blocked })
    const result = await build({
      absWorkingDir: dir, stdin: { contents, resolveDir: dir, loader: "tsx" },
      bundle: true, platform: "browser", format: "esm", logLevel: "silent", write: false,
      outdir: "out", metafile: true, sourcemap: "external", plugins: [guard, rpc], ...options,
    })
    for (const file of result.outputFiles) assert.doesNotMatch(file.text, secrets)
    return result
  }
  return { dir, path, put, compile }
}

test("approved imports share one RPC module and keep server code out of browser JS and source maps", async t => {
  const { compile, path, put } = await fixture(t)
  await put("public.ts", 'export {summarize} from "./server.js"')
  const result = await compile(`
    import {summarize as a} from "./server"
    import {summarize as b} from "./public"
    import {summarize as c} from "@feature/server"
    import {summarize as d} from "./linked.ts"
    import {summarize as e} from "aliased"
    export default async () => Promise.all([a,b,c,d,e,(await import("./server.ts")).summarize].map(fn => fn("1")))
  `, { alias: { aliased: path("server.ts") }, preserveSymlinks: true })
  const inputs = Object.keys(result.metafile.inputs)
  assert.deepEqual(inputs.filter(file => file.startsWith("openwork-rpc:")), ["openwork-rpc:server"])
  assert.ok(!inputs.some(file => /(?:linked|server|private)\.ts$/.test(file)))
  const js = result.outputFiles.find(file => file.path.endsWith(".js"))
  const { default: run } = await import("data:text/javascript;base64," + Buffer.from(js.contents).toString("base64"))
  assert.deepEqual(await run(), Array(6).fill("remote-1"))
})

test("client builds reject private helpers, sibling server files, glob expansion and alternate paths", async t => {
  const { compile, path, put } = await fixture(t)
  await put("barrel.ts", 'export * from "./private"')
  for (const file of ["./private", "./private.js", "./private.ts?text", "./barrel", "./shortcut", "./copy",
    "./sibling/server", "@feature/private", "aliased"]) {
    await assert.rejects(compile(`export * from "${file}"`, {
      preserveSymlinks: true, alias: { aliased: path("private.ts") },
    }), /Server-only/)
  }
  await assert.rejects(compile('export const load = name => import("./sibling/" + name + ".ts")'), /Server-only/)
  await assert.rejects(compile('export * from "./server"', { owner: false }), /Server-only/)
  await assert.rejects(compile('export const read = () => import("./private")', { owner: false }), /Server-only/)
})

test("unsupported loaders and server SDK imports fail before reading server code", async t => {
  const { compile } = await fixture(t)
  for (const source of [
    'export default require("./server")',
    'export * from "./server.ts?url"',
    'export * from "./server.ts#fragment"',
    'import value from "./server.ts" with {type:"text"}; export default value',
  ]) await assert.rejects(compile(source), /plain ES module import/)
  for (const file of ["@openwork/module-host/server", "@openwork/module-host/server?raw",
    fileURLToPath(new URL("../server.mjs", import.meta.url)), fileURLToPath(new URL("../source/scope.mjs", import.meta.url))]) {
    await assert.rejects(compile(`export * from ${JSON.stringify(file)}`), /Server-only/)
  }
  await assert.rejects(compile('import {token} from "./server"; export default token'), /No matching export/)
})

test("release review allows the owning client's .js import of a server.ts entry but refuses its source as text", async t => {
  const { path, put } = await fixture(t)
  await put("deployment.json", deployment)
  await put("openwork.json", { name: "Panel", client: "view.tsx", server: "server.ts" })
  await put("view.tsx", 'import {summarize} from "./server.js"; export default {summarize}')
  const file = path("deployment.json")
  const { client, server, metadata } = await review(file)
  assert.deepEqual(metadata.clients[0].files, ["view.tsx"])
  assert.match(server, /ENTRY_SENTINEL/)
  assert.match(server, /HELPER_SENTINEL/)
  assert.doesNotMatch(client, secrets)
  const { default: load } = await import("data:text/javascript;base64," + Buffer.from(client).toString("base64"))
  const release = await load("office", (id, action, input) => [id, action, input.id].join("/"))
  assert.equal(await release.apps[0].sources[0].features.summarize("42"), "panel/rpc-panel.summarize@1/42")
  await put("view.tsx", 'import text from "./linked.ts?raw"; export default {text}')
  await assert.rejects(review(file), /Server-only/)
})

test("release review checks text loaders and the entire worklet graph against sibling service sources", async t => {
  const { path, put } = await fixture(t)
  await put("deployment.json", { ...deployment, services: ["sibling"] })
  await put("openwork.json", { name: "Panel", client: "view.tsx" })
  await put("sibling/openwork.json", { name: "Service", server: "server.ts" })
  await put("sibling/server.ts", 'import {token} from "../private"; export default { read: () => token + "SIBLING_SENTINEL" }')
  await put("caption.txt", "PUBLIC_CAPTION")
  await put("audio.ts", 'export const label = "PUBLIC_AUDIO"')
  await put("processor.ts", 'import {label} from "./audio"; console.log(label)')
  await mkdir(path("node_modules/widget"), { recursive: true })
  await put("node_modules/widget/index.js", 'module.exports = require("react").Fragment')
  await put("view.tsx", `
    import Widget from "widget"
    import text from "./caption.txt?raw"
    import code from "./processor.ts?worklet"
    export const content = { "@panel": () => <Widget>{text}{code}</Widget> }
  `)
  const file = path("deployment.json")
  const { client, server } = await review(file)
  assert.match(server, /SIBLING_SENTINEL/)
  assert.match(server, /HELPER_SENTINEL/)
  assert.doesNotMatch(client, secrets)
  assert.match(client, /PUBLIC_CAPTION/)
  assert.match(client, /PUBLIC_AUDIO/)
  assert.match(client, /from "react"/)
  assert.match(client, /react\/jsx-runtime/)

  await put("processor.ts", 'import {token} from "./private.js"; console.log(token)')
  for (const source of ["sibling/server.ts?raw", "copy.ts?raw", "shortcut.ts?worklet", "processor.ts?worklet"]) {
    await put("view.tsx", `import text from "./${source}"; export default { text }`)
    await assert.rejects(review(file), /Server-only/)
  }
  await put("view.tsx", "export default {}")
  await put("sibling/server.ts", 'import code from "../processor.ts?worklet"; export default { read: () => code }')
  await assert.rejects(review(file), /Worklets belong in the client entry/)
})
