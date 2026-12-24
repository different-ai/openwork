import assert from "node:assert/strict"
import { test } from "node:test"
import { withDriveFiles } from "../src/drive-blobs.js"
import { nodeSqlite } from "../src/node-sqlite.js"
import { SavedFiles } from "../src/saved-files.js"
import { Store } from "../src/store.js"
import { memoryBlobs } from "./storage-fixture.js"

test("a session keeps earlier files and routes new uploads, outputs and previews to its Drive folder", async () => {
  const store = new Store(nodeSqlite(":memory:"))
  try {
    const base = memoryBlobs()
    const remote = new Map<string, Uint8Array<ArrayBuffer>>()
    const names = new Set<string>()
    const owner = "fixture-owner"
    const folder = crypto.randomUUID()
    const session = store.createSession({ owner, files: true }).id
    const config = { denApiUrl: "https://example.test", callbackToken: "fixture" }
    const blobs = withDriveFiles(base.store, config, async (input, init) => {
      const url = new URL(String(input))
      assert.equal(url.pathname, "/v1/headless/drive/" + folder)
      const headers = new Headers(init?.headers)
      assert.equal(headers.get("authorization"), "Bearer fixture")
      const key = url.searchParams.get("key")
      assert.ok(key?.startsWith("sessions/" + session + "/fl_"))
      if (!key) throw new Error("Missing session file key")
      const name = headers.get("x-drive-name")
      if (name) names.add(decodeURIComponent(name))
      switch (url.searchParams.get("operation")) {
        case "read": return remote.has(key) ? new Response(remote.get(key)) : new Response(null, { status: 204 })
        case "write":
          assert.ok(init?.body instanceof Uint8Array)
          remote.set(key, new Uint8Array(init.body))
          break
        case "delete": remote.delete(key); break
        default: throw new Error("Unexpected operation")
      }
      return new Response(null, { status: 204 })
    })
    const files = new SavedFiles(store, blobs, { maxFileBytes: 4096, maxSessionBytes: 8192 })
    const bytes = new TextEncoder().encode("file contents")
    const old = await files.add(session, { source: "user", name: "before.txt", bytes })
    assert.equal(remote.size, 0)
    store.putSession(session, { owner, files: true, driveFolder: folder })
    assert.equal(store.getSession(session)?.driveFolder, folder)
    const upload = await files.add(session, { source: "user", name: "Résumé 2026.txt", bytes })
    const output = await files.add(session, { source: "agent", name: "output.pdf", bytes })
    assert.deepEqual([...names], ["Résumé 2026.txt", "output.pdf"])
    assert.equal(remote.size, 2)
    assert.deepEqual((await files.read(session, old.id))?.bytes, bytes)
    assert.deepEqual((await files.read(session, upload.id))?.bytes, bytes)
    await files.putPreview(session, output.id, [bytes], { width: 100, height: 80 })
    assert.equal(remote.size, 4)
    assert.equal(await files.downloadUrl(session, output.id, 10), null)
    await files.delete(session, output.id)
    assert.equal(remote.size, 1)
    store.putSession(session, { owner, files: true })
    assert.equal(store.getSession(session)?.driveFolder, undefined)
    await files.add(session, { source: "agent", name: "after.txt", bytes })
    assert.equal(remote.size, 1)
    assert.deepEqual((await files.read(session, upload.id))?.bytes, bytes)
  } finally {
    store.close()
  }
})
