import assert from "node:assert/strict"
import { readFile, writeFile, stat } from "node:fs/promises"
import { join } from "node:path"
import test from "node:test"
import { cellId, celldNamespaceKey } from "../../src/identity.mjs"
import { eventually, fixture, needs, rows, script, text, write } from "./fixture/harness.mjs"

const port = 18900
const dev = async (f, ...args) => {
  const p = f.startHost("dev", f.bundle, "--port", String(port), ...args)
  await p.checkReady(() => eventually(() => text(port, "/health")))
  return p
}

test("dev binds the exact text, persists SQLite rows, and clears them only with --clean", { skip: await needs("WORKERD_BIN"), timeout: 45_000 }, async t => {
  const f = await fixture(t)
  const config = join(f.bundle, "wrangler.json")
  const cfg = JSON.parse(await readFile(config, "utf8"))
  const nasty = 'quotes: " and \\ and\na snowflake: ❄'
  await writeFile(config, JSON.stringify({ ...cfg, vars: { VERSION: nasty } }))
  const state = join(f.root, "data")
  const start = (...args) => dev(f, "--data-dir", state, ...args)
  const first = await start()
  assert.equal(await text(port, "/version"), nasty)
  assert.equal(await text(port, "/require"), "function")
  assert.equal((await stat(join(state, "standalone.capnp"))).mode & 0o777, 0o600)
  const saved = await write(port, "retained")
  await first.stop()
  await writeFile(join(f.bundle, ".dev.vars"), 'VERSION="local override"\n')
  const second = await start()
  assert.equal(await text(port, "/version"), "local override")
  assert.deepEqual(await rows(port), [saved])
  await second.stop()
  await start("--clean")
  assert.deepEqual(await rows(port), [])
})

test("unmodified bundle has the same named ID on celld, workerd and offline", { skip: await needs("WORKERD_BIN", "CELLD_BIN"), timeout: 45_000 }, async t => {
  const f = await fixture(t)
  const name = "org/proof-ä"
  const path = "/id?name=" + encodeURIComponent(name)
  const expected = cellId(celldNamespaceKey(script, "Ledger"), name)
  const first = await dev(f)
  assert.equal(await text(port, path), expected)
  await first.stop()
  const celld = f.start(process.env.CELLD_BIN, ["dev", f.bundle, "--host", "127.0.0.1", "--port", String(port), "--no-watch"])
  await celld.checkReady(() => eventually(() => text(port, "/health")))
  assert.equal(await text(port, path), expected)
  await celld.stop("SIGINT")
  t.diagnostic(`both hosts: ${expected}`)
})
