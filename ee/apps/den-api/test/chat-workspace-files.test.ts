import assert from "node:assert/strict"
import test from "node:test"
import { webComputerFiles, type WorkspaceConnection } from "../src/computers/chat-workspace-files.js"

const revision = "selected"
const current = { path: "notes/one.md", kind: "file", size: 5, mtimeMs: 10, revision: "v1" }
const write = { action: "save" as const, revision, path: "/shared/notes/one.md", baseUpdatedAt: 10, dataBase64: "SGVsbG8=" }
function setup(changeAt = 0, root = "/work", incomplete = false, filename = current.path) {
  const calls: string[] = []
  let reads = 0
  const target: WorkspaceConnection = { root, url: "https://computer.invalid", clientToken: "client", hostToken: "host" }
  const check = async () => { if (++reads === changeAt) throw new Error("selection changed") }
  const send = async (url: string, init: RequestInit) => {
    assert.equal(init.redirect, "error")
    const path = new URL(url).pathname
    calls.push(init.method + " " + path)
    if (path === "/workspaces") return Response.json({ activeId: "home", items: [
      { id: "home", path: "/home", chatHome: true }, { id: "work", path: "/work" },
    ] })
    if (path === "/workspace/work/files/sessions") return Response.json({ session: { id: "lease" } })
    if (path === "/files/sessions/lease/catalog/snapshot") return Response.json({ items: [current], total: 1, truncated: false, incomplete })
    if (path === "/files/sessions/lease") return new Response(null, { status: 204 })
    if (path === "/workspace/work/files/stat") {
      assert.equal(new URL(url).searchParams.get("literal"), "true")
      return Response.json({ path: filename, exists: true, kind: "file", updatedAt: 10, size: 5 })
    }
    if (path === "/workspace/work/files/raw" && init.method === "GET") {
      assert.equal(new URL(url).searchParams.get("path"), filename)
      assert.equal(new URL(url).searchParams.get("literal"), "true")
      return new Response("Hello")
    }
    assert.equal(path, "/workspace/work/files/raw")
    assert.deepEqual(JSON.parse(String(init.body)), { path: filename, literal: true, dataBase64: write.dataBase64, baseUpdatedAt: 10, fileScope: "workspace" })
    return Response.json({ ok: true, path: filename, updatedAt: 11, bytes: 5 })
  }
  return { target, check, calls, send, signal: new AbortController().signal }
}

test("catalog uses the bound root, reports partial results and releases the listing", async () => {
  const f = setup(0, "/work", true)
  const value = await webComputerFiles(f, { action: "list", revision })
  assert.equal(value.action, "list")
  if (value.action !== "list") return
  assert.deepEqual(value.items, [current])
  assert.equal(value.incomplete, true)
  assert.equal(f.calls.at(-1), "DELETE /files/sessions/lease")
})

test("reads and saves raw bytes against the version that was opened", async () => {
  assert.deepEqual(await webComputerFiles(setup(), { action: "read", revision, path: current.path }),
    { action: "read", path: current.path, dataBase64: "SGVsbG8=", updatedAt: 10 })
  const saved = await webComputerFiles(setup(), write)
  assert.equal(saved.action, "save")
  if (saved.action === "save") assert.equal(saved.updatedAt, 11)
})

test("fails closed on root mismatch, path escape, stale version or computer change", async () => {
  for (const [f, input] of [[setup(0, "/elsewhere"), write], [setup(), { ...write, path: "../notes" }],
    [setup(), { ...write, path: "/another/file" }], [setup(), { ...write, baseUpdatedAt: 9 }], [setup(1), write]] as const) {
    await assert.rejects(webComputerFiles(f, input))
    assert.ok(!f.calls.includes("POST /workspace/work/files/raw"))
  }
  await assert.rejects(webComputerFiles(setup(1), { action: "list", revision }), /selection changed/)
  await assert.rejects(webComputerFiles(setup(1), { action: "read", revision, path: current.path }), /selection changed/)
})

test("normalizes only the registry root and rejects a changed selection after one save", async () => {
  const f = setup(2, "/work//")
  await assert.rejects(webComputerFiles(f, write), /original file/)
  assert.equal(f.calls.filter(call => call === "POST /workspace/work/files/raw").length, 1)
})

test("an older server resolving an alias cannot read or overwrite a different file", async () => {
  const path = "workspaces/alpha/notes/one.md"
  const f = setup()
  await assert.rejects(webComputerFiles(f, { ...write, path }), /changed/)
  await assert.rejects(webComputerFiles(f, { action: "read", path, revision }), /changed/)
  assert.ok(!f.calls.some(call => call.endsWith("/raw")))
})

test("reads and saves a nested workspace name literally", async () => {
  const path = "workspaces/alpha/notes/one.md"
  const f = setup(0, "/work", false, path)
  const file = await webComputerFiles(f, { action: "read", path, revision })
  assert.equal(file.action, "read")
  assert.equal((await webComputerFiles(f, { ...write, path })).action, "save")
})
