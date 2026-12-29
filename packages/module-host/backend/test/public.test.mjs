import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createRequire } from "node:module"
import { test } from "node:test"
import * as backend from "@openwork/module-host/backend"

test("the public subpath exports the common backend interface and builds in a strict TS project", () => {
  assert.equal(backend.protocol, "openwork.backend.v1")
  for (const name of [
    "describeBackend", "reviewDescriptor", "reviewInstallation", "installBackend", "generateClient",
    "typescriptBackend", "workerdBackend", "remoteBackend", "descriptorFromTypeScript",
  ]) assert.equal(typeof backend[name], "function")
  const result = spawnSync(process.execPath, [
    createRequire(import.meta.url).resolve("typescript/bin/tsc"), "--strict", "--noEmit", "--noUncheckedIndexedAccess",
    "--module", "NodeNext", "--target", "ES2023", "--types", "node", "public-types.mts",
  ], { cwd: new URL("./", import.meta.url), encoding: "utf8", timeout: 60_000 })
  assert.equal(result.status, 0, result.stdout + result.stderr)
})
