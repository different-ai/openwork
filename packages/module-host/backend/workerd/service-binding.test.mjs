import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { copyFileSync, globSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { build } from "esbuild"

const root = fileURLToPath(new URL("../../../../", import.meta.url))
const [installed] = globSync("node_modules/.pnpm/workerd@*/node_modules/workerd/bin/workerd", { cwd: root })
const binary = process.env.WORKERD_BIN || (installed && join(root, installed))

test("native workerd service binding handles discovery, invocation and denied calls", async t => {
  if (!binary) return t.skip("Set WORKERD_BIN to a native workerd executable.")
  const dir = mkdtempSync(join(tmpdir(), "openwork-backend-"))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  for (const entry of ["config.capnp", "echo.json"]) copyFileSync(new URL(entry, import.meta.url), join(dir, entry))
  await build({
    entryPoints: [fileURLToPath(new URL("caller.mjs", import.meta.url))],
    outfile: join(dir, "caller.mjs"), format: "esm", platform: "node", bundle: true,
  })
  await build({
    entryPoints: [fileURLToPath(new URL("echo.mjs", import.meta.url))],
    outfile: join(dir, "echo.mjs"), format: "esm", platform: "neutral", bundle: true,
  })
  const result = spawnSync(resolve(binary), ["test", "config.capnp"], { cwd: dir, encoding: "utf8", timeout: 15_000 })
  if (result.error) throw result.error
  const log = result.stdout + result.stderr
  assert.equal(result.status, 0, log)
  assert.match(log, /Service binding passed discovery, invocation and denial checks/)
  assert.match(log, /Strict envelope, actor, request ID, UTF-8 and byte limit checks passed/)
})
