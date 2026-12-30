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

test("chat delegation requires an explicit qualified list of opt-in named functions in the reviewed build", async t => {
  const cli = harness()
  const { root, server } = await project(t)
  await writeFile(server, `
    /** @tool */
    export async function searchMeetings(query: string) { return [query] }
    /** @tool */
    export async function getMeeting(id: string) { return { id } }
    export async function getTitle() { return "private" }
  `)
  const args = ["dev", root, "--account", "current", "--json", "--once"]
  assert.equal(await cli.run(...args), 0, cli.err.join("\n"))
  const review = JSON.parse(cli.out.at(-1)!)
  const names = ["notes.getMeeting", "notes.searchMeetings"]
  assert.deepEqual(review.tools.slice().sort(), names)
  assert.deepEqual(review.grantedTools, [])
  const selected = names.join(",")
  assert.equal(await cli.run(...args, "--grant-tools", selected, "--approve", review.digest), 0)
  const enabled = JSON.parse(cli.out.at(-1)!)
  assert.deepEqual(enabled.grantedTools, names)
  assert.match(enabled.message, /shared with the chat model/)
  assert.equal(enabled.digest, review.digest)
  for (const invalid of ["notes.getTitle", "getMeeting", "other.getMeeting", "notes.*", selected + ",", selected + ",notes.getMeeting"]) {
    assert.equal(await cli.run(...args, "--grant-tools", invalid), 1, invalid)
    assert.match(cli.err.at(-1)!, /invalid_tool_grant/)
  }
  assert.equal(await cli.run(...args, "--grant-tools", selected, "--grant-tools", selected), 1)
  assert.equal(await cli.run("dev", root, "--grant-tools", selected, "--once"), 1)
  assert.equal(await cli.run(...args, "--grant-tools", selected, "--sync", "--org", "test"), 1)
  assert.equal(cli.calls.length, 0)
})
