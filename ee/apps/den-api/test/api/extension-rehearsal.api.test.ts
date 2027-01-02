import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import test from "node:test"

const repo = resolve(import.meta.dirname, "../../../../..")
const cli = join(repo, "packages/cli/bin/openwork.mjs")

test("a reviewed release rehearses member writes, guest limits, unavailable models and recovery in disposable Den", t => {
  const cwd = mkdtempSync(join(tmpdir(), "workspace-rehearsal-"))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  function run(...args: string[]) {
    const result = spawnSync(process.execPath, [cli, "extensions", ...args, "--json"], { cwd, encoding: "utf8" })
    assert.equal(result.status, 0, result.stderr)
    return JSON.parse(result.stdout)
  }
  function compare(source: string, guest: string, ...options: string[]) {
    const file = join(cwd, guest + ".json")
    const { digest } = run("build", source, "--out", file)
    assert.equal(run("review", file).digest, digest)
    const local = run("rehearse", file, ...options)
    const checked = run("rehearse", file, ...options, "--mode", "den")
    assert.equal(checked.digest, digest)
    assert.equal(checked.guest, guest)
    assert.equal(checked.mode, "disposable-den")
    assert.deepEqual(local, { ...checked, mode: "simulation" })
    assert.equal(checked.roles[3].private, guest === "collection")
    assert.equal(checked.roles[3].edit, guest === "app")
    assert.equal(checked.roles[4].shared, false)
    assert.equal(checked.assistant, guest === "app" ? "no-model" : "disabled")
  }
  const meetings = join(repo, "examples/modules/meetings")
  compare(meetings, "app", "--file", join(meetings, "rehearsal.json"))
  run("init", "project")
  compare("project", "disabled")
  const path = join(cwd, "project", "openwork.json")
  const manifest = JSON.parse(readFileSync(path, "utf8"))
  manifest.permissions.push("workspace.guests")
  writeFileSync(path, JSON.stringify(manifest))
  compare("project", "collection")
})
