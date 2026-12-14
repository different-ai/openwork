import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import test from "node:test"
import { cellId, celldNamespaceKey } from "../src/identity.mjs"

const cli = fileURLToPath(new URL("../bin/cell-host.mjs", import.meta.url))
const run = (args, env = {}) => spawnSync(process.execPath, [cli, ...args], {
  env: { PATH: process.env.PATH, WORKERD_BIN: process.execPath, ...env }, timeout: 5000, encoding: "utf8",
})

test("ids accepts UTF-8 names on the command line or in a CRLF file", async t => {
  const dir = await mkdtemp(join(tmpdir(), "host-cli-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const names = ["tenant/文", "a b"]
  const flags = ["ids", "--script", "worker", "--class", "Ledger"]
  const path = join(dir, "names.txt")
  await writeFile(path, names.join("\r\n") + "\r\n")
  const expected = names.map(n => `${cellId(celldNamespaceKey("worker", "Ledger"), n)}\t${n}\n`).join("")
  for (const args of [names, ["--names-file", path]]) {
    const result = run([...flags, ...args])
    assert.equal(result.status, 0)
    assert.equal(result.stdout, expected)
  }
})

test("node refuses a missing bucket or missing/short key before creating a config", async t => {
  const dir = await mkdtemp(join(tmpdir(), "host-guard-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const common = ["node", "--data-dir", dir, "--service", "test", "--listen", "127.0.0.1:18900", "--cluster-addr", "127.0.0.1:18901"]
  const absent = run(common)
  assert.equal(absent.status, 1)
  assert.match(absent.stderr, /missing --bucket/)
  const key = join(dir, "key")
  const secret = "fixture-short-key"
  await writeFile(key, secret + "\n")
  for (const env of [{}, { WORKERD_CLUSTER_KEY: secret }, { WORKERD_CLUSTER_KEY_FILE: key }]) {
    const result = run([...common, "--bucket", "s3://test"], env)
    assert.equal(result.status, 1)
    assert.match(result.stderr, /at least 32 bytes/)
    assert.ok(!(result.stderr + result.stdout).includes(secret))
  }
  await assert.rejects(readFile(join(dir, "node.capnp")), { code: "ENOENT" })
})
