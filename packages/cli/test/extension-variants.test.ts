import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { loadExtension } from "../src/extension-source.ts"
import { harness } from "./harness.ts"

const project = fileURLToPath(new URL("../../../examples/modules/persistent/", import.meta.url))
const variant = { id: "persistent", behavior: "openai.responses.persistent", model: "gpt-6.3-astra", deadline: "24h" }
const literal = JSON.stringify(variant)

test("a reviewed typed variant ships no JS, endpoint, policy, secret or agent tools", async t => {
  const dir = mkdtempSync(join(tmpdir(), "extension-variant-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const artifact = join(dir, "release.json")
  const cli = harness()
  assert.equal(await cli.run("extensions", "build", project, "--out", artifact, "--json"), 0, cli.err.join(""))
  const report = JSON.parse(cli.out.join(""))
  const { release, digest } = await loadExtension(artifact)
  assert.deepEqual(release, {
    format: 1, id: "astra-persistent", name: "Persistent reasoning", version: "1.0.0",
    permissions: [], requiredPermissions: [], variants: [variant],
  })
  assert.equal(report.digest, digest)
  assert.equal((await loadExtension(project)).digest, digest)
  assert.deepEqual(report.variants, release.variants)
  assert.match(report.trust, /24 hours/)
  assert.match(report.trust, /charges/)
  assert.doesNotMatch(report.review, /client.code/)
  assert.equal(await cli.run("extensions", "review", artifact), 0)
  assert.match(cli.out.at(-1) ?? "", /openai\.responses\.persistent/)
  assert.equal(cli.calls.length + cli.started.length, 0)
})

test("variant compilation cannot run author code or turn an unsupported option into a capability", async t => {
  const dir = mkdtempSync(join(tmpdir(), "extension-variant-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const metadata = { id: "flight", name: "Flight", version: "1.0.0", permissions: [], requiredPermissions: [], client: "use.ts" }
  const manifest = join(dir, "openwork.json")
  const write = (source: string) => writeFileSync(join(dir, "use.ts"), source)
  const value = "export const variants = [" + literal + "]"
  writeFileSync(manifest, JSON.stringify(metadata))
  write(value + " as const")
  const { release } = await loadExtension(dir)
  for (const source of [
    value + "; export const sidebar = {}",
    "throw new Error('synthetic-secret'); " + value,
    "const v = " + literal + "; export const variants = [v]",
    "export const variants = [JSON.parse('synthetic-secret')]",
    "export const variants = [{..." + literal + "}]",
    "export const variants = [" + literal + ", " + literal + "]",
    "export const variants = [" + literal.slice(0, -1) + ', "model":"gpt-6.3-astra"}]',
    value.replace("24h", "48h"), value.replace("astra", "unsupported"),
    value.replace("persistent", "unregistered"),
    value.replace('"24h"', '"24h", "endpoint": "https://example.invalid"'),
  ]) {
    write(source)
    await assert.rejects(loadExtension(dir), error => error instanceof Error && !error.message.includes("synthetic-secret"))
  }
  write(value)
  for (const change of [{ variants: [variant] }, { requiredPermissions: ["agent_permissions.manage"] }, { permissions: ["models.generate"] }]) {
    writeFileSync(manifest, JSON.stringify({ ...metadata, ...change }))
    await assert.rejects(loadExtension(dir))
  }
  const invalid = join(dir, "release.json")
  for (const change of [{ client: { abi: 1, code: "run()", sha256: "b".repeat(64) } }, { variants: [{ ...variant, token: "a" }] },
    { permissions: ["storage.read"] }, { requiredPermissions: ["members.update"] }]) {
    writeFileSync(invalid, JSON.stringify({ ...release, ...change }))
    await assert.rejects(loadExtension(invalid))
  }
})
