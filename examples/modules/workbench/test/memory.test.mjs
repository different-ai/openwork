import assert from "node:assert/strict"
import test from "node:test"
import { writeFileSync, readFileSync, symlinkSync } from "node:fs"
import { join } from "node:path"
import { fixture, rejected } from "./fixture.mjs"
import { open, browserFor, shot } from "./browser.mjs"
import { serveArchive } from "../memory/archive.mjs"
import { memory, memoryAssets, bindArchive } from "../memory/search.mjs"

const doc = {
  title: "Dispatch handbook", revision: 1, readers: ["owner", "editor"],
  approved: [{ id: "sec-2", text: "Confirm the delivery window before arranging the pickup." }],
  private: "The private delivery register is in the locked office.",
}
const scope = ["memory.find@1", "memory.cite@1", "memory.health@1"]
const citation = ({ source, passage, digest, revision }) => ({ source, passage, digest, revision })
const query = { q: "delivery" }
async function setup(t) {
  const f = await fixture(t, [memory], { assets: memoryAssets() })
  const path = join(f.root, "handbook.json")
  const write = data => writeFileSync(path, JSON.stringify({ ...doc, ...data }))
  write()
  symlinkSync(path, join(f.root, "alias.json"))
  let archive
  const start = async () => {
    archive = await serveArchive({ directory: f.root, sources: ["handbook", "alias"], filename: join(f.root, "archive.db"),
      accounts: { owner: "librarian", editor: "reader", guest: "reader" } })
    bindArchive(f.host, "tenant", archive.clients)
  }
  await start()
  t.after(() => archive.close())
  return { f, path, write, get archive() { return archive }, async restart() { await archive.close(); await start() } }
}
test("46 — recheck ACLs on fresh reads and retry, purge the derived index, forget across process reopen", async t => {
  const env = await setup(t)
  const { f, write } = env
  const reader = f.client("editor", "phone", scope)
  const search = () => reader.call("memory.find@1", query, { request: "repeat" })
  const [hit] = await search()
  assert.equal(hit.source, "handbook")
  assert.equal(env.archive.indexSize(), 1)
  const verify = () => reader.call("memory.cite@1", citation(hit), { request: "repeat-cite" })
  assert.deepEqual(await verify(), hit)
  write({ readers: ["owner"] })
  await assert.rejects(verify(), rejected("citation_unavailable"))
  assert.equal(env.archive.indexSize(), 0)
  assert.deepEqual(await search(), [])
  write({ revision: 2, approved: [{ id: "sec-2", text: "Delivery is by appointment." }] })
  await assert.rejects(verify(), rejected("citation_unavailable"))
  assert.equal((await search())[0].snippet, "Delivery is by appointment.")
  await f.client().call("memory.forget@1", { source: "handbook", revision: 2 })
  assert.equal(env.archive.indexSize(), 0)
  await env.restart()
  assert.deepEqual(await search(), [])
  assert.match(readFileSync(env.path, "utf8"), /by appointment/)
})

test("59 — local read-only excerpts and a fixed health check never include hidden fields, files or a bulk API", async t => {
  const env = await setup(t)
  const { f, archive, write } = env
  const editor = f.client("editor")
  const results = await editor.call("memory.find@1", query)
  assert.equal(results.length, 1)
  assert.deepEqual(Object.keys(results[0]).sort(), ["digest", "passage", "revision", "snippet", "source", "title"])
  assert.deepEqual(await editor.call("memory.health@1"), { reachable: true, readable: true })
  assert.deepEqual(await f.client("guest").call("memory.find@1", query), [])
  assert.deepEqual(await editor.call("memory.find@1", { q: "private" }), [])
  await assert.rejects(editor.call("memory.find@1", { ...query, limit: 5000 }), rejected("invalid"))
  await assert.rejects(editor.call("memory.forget@1", { source: "handbook", revision: 1 }), rejected("archive_denied"))
  await assert.rejects(archive.clients.get("editor").call("archive.export@1", {}), rejected("missing_permission"))
  await assert.rejects(editor.call("memory.cite@1", { ...citation(results[0]), source: "../outside" }), rejected("invalid"))
  const page = await open(await browserFor(t), f.origin + "/memory", f.issue("editor", "desk", scope))
  await page.getByRole("button", { name: "Search" }).click()
  await page.getByText("Verify citation").click()
  await page.getByText(/Verified at the source/).waitFor()
  await shot(page, "59-memory")
  write({ readers: [] })
  await page.getByText("Verify citation").click()
  await page.getByText(/no longer available/).waitFor()
  assert.equal(await page.locator("#results").innerText(), "")
})
