import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { Server } from "node:http"
import test from "node:test"
import ts from "typescript"

const source = ts.createSourceFile("server.ts", readFileSync(new URL("../src/server.ts", import.meta.url), "utf8"), ts.ScriptTarget.Latest)
const imports = source.statements.filter(ts.isImportDeclaration)
const names = imports.flatMap(({ importClause }) => {
  const bindings = importClause?.namedBindings
  return [importClause?.name?.text, ...(bindings && ts.isNamedImports(bindings) ? bindings.elements.map(({ name }) => name.text) : [])].filter((name) => name !== undefined)
})
const body = ts.transpile(source.text.slice(imports.at(-1)?.end ?? 0), { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext })
const runEntrypoint = new Function(...names, "setInterval", "setTimeout", "clearTimeout", `return (async () => { ${body}\n })()`)

// Exercise the entrypoint with a controlled probe and no sockets or workers.
function startServer(probe: () => Promise<string[]>, events: string[], logs: unknown[], timeout: (callback: () => void, ms: number) => ReturnType<typeof setTimeout> = setTimeout) {
  const stubs = new Map<string, unknown>(Object.entries({
    configureSupplementaryTextStorage: probe,
    serveDenHttp: () => { events.push("serve"); return new Server() },
    Server,
    env: { automations: {} },
    appLogger: { warn: (...args: unknown[]) => logs.push(args), error: (...args: unknown[]) => logs.push(args), info: () => {} },
    app: {},
    describeRedisCacheConfig: () => ({ enabled: false }),
    startSlackAssistantWorker: () => { events.push("worker") },
  }))
  return runEntrypoint(...names.map((name) => stubs.get(name) ?? (() => {})), () => ({ unref() {} }), timeout, clearTimeout)
}

test("server waits for supplementary text storage before starting workers or serving", async () => {
  const events: string[] = []
  const { promise, resolve } = Promise.withResolvers<string[]>()
  const boot = startServer(() => { events.push("probe"); return promise }, events, [])
  try {
    assert.deepEqual(events, ["probe"])
  } finally {
    resolve(["config_object.description"])
    await boot
  }
  assert.deepEqual(events, ["probe", "worker", "serve"])
})

test("a failed storage probe prevents startup without exposing driver details", async () => {
  const events: string[] = []
  const logs: unknown[] = []
  await assert.rejects(startServer(async () => { throw new Error("raw driver details") }, events, logs), {
    message: /character sets \(query_failed\)/,
  })
  assert.deepEqual(events, [])
  assert.deepEqual(logs, [["could not check database character sets; refusing to start", { component: "server", reason: "query_failed" }]])
})

test("a stalled probe cannot start the server even if it eventually succeeds", async () => {
  const events: string[] = []
  const logs: unknown[] = []
  const { promise, resolve } = Promise.withResolvers<string[]>()
  let armedFor: number | undefined
  await assert.rejects(startServer(() => promise, events, logs, (callback, ms) => {
    armedFor = ms
    return setTimeout(callback, 0)
  }), { message: /character sets \(timeout\)/ })
  assert.equal(armedFor, 15_000)
  resolve([])
  await promise
  assert.deepEqual(events, [])
  assert.deepEqual(logs, [["could not check database character sets; refusing to start", { component: "server", reason: "timeout" }]])
})
