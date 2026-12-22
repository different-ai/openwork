import assert from "node:assert/strict"
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { quote, readBundle, renderConfig } from "../src/workerd-config.mjs"
import { writeConfig } from "../src/workerd-process.mjs"

const bundle = JSON.parse(await readFile(new URL("./local/fixture/wrangler.json", import.meta.url)))
const deployment = (patch = {}) => renderConfig({ kind: "deployment", bundle: { ...bundle, ...patch } })

test("native deployment embeds the unchanged module and preserves the SQLite class key", () => {
  const config = deployment()
  assert.match(config, /name = "cell-host-test", worker/)
  assert.match(config, /name = "index.js", esModule = embed "index.js"/)
  assert.match(config, /import '.\/require.mjs'; export \{ default, Ledger \} from '.\/index.js'/)
  assert.match(config, /uniqueKey = "cells:v1:14:cell-host-test:Ledger", enableSql = true/)
  assert.match(config, /name = "NS", durableObjectNamespace = \(className = "Ledger"\)/)
  assert.match(config, /compatibilityDate = "2026-09-20", compatibilityFlags = \["nodejs_compat"\]/)
  assert.match(config, /durableObjectStorage = \(localDisk = "do-storage"\)/)
  assert.doesNotMatch(config, /sockets =|cluster =|disk = \(writable|network =/)
})

test("the node owns outbound policy; the standalone includes worker, disk, and socket", () => {
  const node = renderConfig({ kind: "node", service: "test" })
  assert.match(node, /sockets = \[\(name = "http", http = \(\), service = "test"\)\]/)
  assert.match(node, /cluster = \(\)/)
  assert.match(node, /allow = \["public"\]/)
  assert.doesNotMatch(node, /esModule|worker =/)
  const dev = renderConfig({ kind: "standalone", bundle })
  assert.match(dev, /allow = \["public", "private", "local"\]/)
  assert.match(dev, /trustBrowserCas = true/)
  assert.match(dev, /disk = \(writable = true\)/)
  assert.doesNotMatch(dev, /cluster =/)
  for (const outbound of ["unknown", "127.0.0.1/33", "::1/129", "10.0.0.0/-1"]) {
    assert.throws(() => renderConfig({ kind: "node", service: "test", outbound }), /outbound/)
  }
  const narrowed = renderConfig({ kind: "node", service: "test", outbound: "127.0.0.1/32,::1/128" })
  assert.match(narrowed, /allow = \["127\.0\.0\.1\/32", "::1\/128"\]/)
})

test("Cap'n Proto text escapes separators, quotes, control characters and preserves Unicode", () => {
  const value = '值" \\\n\r\t\u0001'
  assert.equal(quote(value), '"值\\" \\\\\\n\\r\\t\\x01"')
  assert.ok(deployment({ vars: { ODD: value } }).includes(`text = ${quote(value)}`))
  assert.throws(() => quote("\ud800"), /UTF-8/)
})

test("rejects bundle features that cannot be represented rather than dropping them", () => {
  for (const [patch, message] of [
    [{ services: [] }, /unsupported wrangler.json field: services/],
    [{ main: "app.ts" }, /main must be index.js/],
    [{ migrations: [] }, /Ledger missing from migrations/],
    [{ migrations: [{ renamed_classes: [] }] }, /unsupported migration/],
    [{ durable_objects: { bindings: [{ name: "OTHER", class_name: "Ledger", script_name: "other" }] } }, /unsupported Durable Object binding/],
    [{ vars: { VALUE: {} } }, /must be text/],
    [{ vars: { NS: "collision" } }, /duplicate binding/],
  ]) assert.throws(() => deployment(patch), message)
})

test("WASM modules resolve next to the worker and reject paths outside the bundle", () => {
  const wasm_modules = { SCRIPT_VM: "quickjs.wasm" }
  const config = renderConfig({ kind: "deployment", bundle: { ...bundle, wasm_modules }, indexPath: "../bundle/index.js" })
  assert.match(config, /name = "quickjs\.wasm", wasm = embed "\.\.\/bundle\/quickjs\.wasm"/)
  assert.match(config, /Symbol\.for\('openwork\.cell\.wasm\.SCRIPT_VM'\)/)
  assert.throws(() => deployment({ wasm_modules: { SCRIPT_VM: "../outside.wasm" } }), /local WASM filename/)
})

test("bundle loading needs index.js; replacing a world-readable config resets its mode", async t => {
  const dir = await mkdtemp(join(tmpdir(), "cell-host-config-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeFile(join(dir, "wrangler.json"), JSON.stringify(bundle))
  await assert.rejects(readBundle(dir), /index\.js/)
  const out = join(dir, "generated.capnp")
  await writeFile(out, "old", { mode: 0o644 })
  await writeConfig(out, deployment())
  assert.equal((await stat(out)).mode & 0o777, 0o600)
})

test("shared nodes preserve separate listeners and restrict worker networking", () => {
  const service = "openwork-headless-runner"
  const node = renderConfig({ kind: "node", service, artifacts: true, chat: true })
  assert.match(node, /name = "artifacts", http = \(\), service = "openwork-artifact-storage"/)
  assert.match(node, /name = "chat", http = \(\), service = "openwork-cloud-chats"/)
  assert.match(node, /name = "internet", network = \(allow = \["public", "private"\], deny = \["local"\]/)
  assert.match(node, /name = "chat-relay", external = \(address = "127.0.0.1:8789"/)
  const shared = name => renderConfig({ kind: "deployment", bundle: { ...bundle, name }, shared: true })
  assert.match(shared("openwork-cloud-chats"), /globalOutbound = "chat-relay"/)
  assert.match(shared("openwork-artifact-storage"), /globalOutbound = "artifact-network"/)
  assert.throws(() => shared("unexpected"), /shared/)
  assert.throws(() => renderConfig({ kind: "node", service, chat: true }), /artifact/)
  assert.throws(() => renderConfig({ kind: "node", service, artifacts: true, outbound: "local" }), /outbound/)
  assert.doesNotMatch(renderConfig({ kind: "node", service, artifacts: true }), /chat-relay|openwork-cloud-chats/)
})
