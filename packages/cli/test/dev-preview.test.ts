import assert from "node:assert/strict"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import { harness } from "./harness.ts"

async function project(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "openwork-dev-preview-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const server = join(root, "server.ts")
  const file = join(root, "deployment.json")
  const configure = (organizationId: string) => writeFile(file, JSON.stringify({
    organizationId, apps: [{ id: "app", name: "Example", version: "1.0.0", modules: ["."] }],
  }))
  await configure("local")
  await writeFile(join(root, "openwork.json"), JSON.stringify({ name: "Notes", client: "index.tsx", server: "server.ts" }))
  await writeFile(join(root, "index.tsx"), 'import { getTitle } from "./server"; export const content = { "@notes": () => <button onClick={() => getTitle()}>Get title</button> }')
  await writeFile(server, 'throw new Error("must not run"); export async function getTitle(): Promise<string> { return "private-value" }')
  return { root, server, file, configure }
}

test("account previews bind approval to a local typed build without connecting during review", async t => {
  const cli = harness()
  const { root, server, file, configure } = await project(t)
  const args = ["dev", root, "--account", "current", "--json"]
  assert.equal(await cli.run(...args, "--once"), 0, cli.err.join("\n"))
  const result = JSON.parse(cli.out.at(-1)!)
  assert.equal(result.type, "review")
  assert.match(result.digest, /^[0-9a-f]{64}$/)
  assert.equal(result.review.services[0].functions[0].name, "getTitle")
  assert.doesNotMatch(cli.out.join(""), /private-value|must not run/)
  assert.equal(await cli.run("dev", file, "--account", "current", "--dry-run", "--approve", result.digest), 0)
  assert.equal(await cli.run(...args), 1)
  assert.match(cli.err.at(-1)!, /approval_required/)
  await writeFile(server, 'export async function getTitle(): Promise<string> { return "other" }')
  assert.equal(await cli.run(...args, "--approve", result.digest), 1)
  assert.match(cli.err.at(-1)!, /review_changed/)
  await configure("org_cloud")
  assert.equal(await cli.run(...args, "--once"), 1)
  assert.match(cli.err.at(-1)!, /local deployment/)
  assert.deepEqual(cli.calls, [])
  assert.deepEqual(cli.started, [])
})

test("account preview options cannot be confused with a manifest preview or organization sync", async () => {
  const cli = harness()
  for (const args of [
    ["--account", "current", "--preview"], ["--account", "custom"], ["--account", "current", "--surface", "example"],
    ["--account", "current", "--sync", "--org", "team"], ["--account", "current", "--force"],
    ["--model", "x"], ["--approve", "a"], ["--whisper", "python"],
    ["--account", "current", "--approve", "not-a-digest"], ["--account", "current", "--account", "current"],
  ]) {
    assert.equal(await cli.run("dev", "./not-a-project", ...args), 1)
    assert.match(cli.err.at(-1)!, /usage/)
  }
  assert.deepEqual(cli.calls, [])
})
