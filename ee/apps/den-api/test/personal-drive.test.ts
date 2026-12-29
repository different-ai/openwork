import { strict as assert } from "node:assert"
import test from "node:test"
import { storage } from "../src/drives/s3.js"
import { checkChange, drivePath, inFolder, normalizePrefix, publicItem } from "../src/drives/model.js"

test("personal paths cannot address a package, relative path or sibling folder", () => {
  for (const name of ["", "//", "/other", "a/", "a//b", "..", "a/../b", "a/./b", ".agents/x", "test/.artifacts/x", "a\\b", "a\0b", "a/\n", "a/  ", "a".repeat(600)]) {
    assert.throws(() => drivePath(name), name)
  }
  assert.equal(drivePath("Résumé/東京 1.txt"), "Résumé/東京 1.txt")
  assert.equal(drivePath("e\u0301.txt"), "é.txt")
  assert.equal(inFolder("photos/today/f", "photos"), true)
  assert.equal(inFolder("photoshoot/f", "photos"), false)
  assert.equal(inFolder(".agents/anything", ""), false)
  assert.equal(normalizePrefix("/projects/drive/"), "projects/drive")
  assert.throws(() => normalizePrefix("safe/../other"))
})

test("creates never overwrite and replacements require the current version", () => {
  const files = [{ path: "notes", kind: "folder", id: "1" }, { path: "notes/file", kind: "file", id: "a" }]
  checkChange(files, "notes/new", null)
  checkChange(files, "notes/file", "a")
  for (const [path, version] of [["notes/file", null], ["notes/file", "b"], ["notes/new", "a"], ["notes/file/sub", null], ["notes", "1"], ["missing/new", null]] as const) {
    assert.throws(() => checkChange(files, path, version))
  }
})

test("managed folders show a preview, never storage keys or dot paths", () => {
  const row = { id: "v", path: ".artifacts/app", kind: "artifact", sizeBytes: 123, updatedAt: new Date(0), title: "Budget", preview: "Orders", resourceId: "app", key: "sensitive" }
  const item = publicItem(row)
  assert.equal(item.path, null)
  assert.equal(item.title, "Budget")
  assert.equal(item.preview, "Orders")
  assert.ok(!JSON.stringify(item).includes("sensitive"))
})

test("Drive retries only transient object reads with a single deadline, never denied reads or writes", async t => {
  const s3 = storage({
    endpoint: "https://store.example.test", region: "auto", bucket: "files", prefix: "", pathStyle: true,
    accessKeyId: "example-key", secretAccessKey: "example-secret",
  }, false)
  const responses = [503, 429, 200, 503, 503, 503, 403, 503]
  const calls: string[] = []
  const deadlines = new Set<AbortSignal>()
  t.mock.method(globalThis, "fetch", async (request: Request, options: RequestInit) => {
    calls.push(request.method)
    assert.ok(options.signal)
    deadlines.add(options.signal)
    return new Response("body", { status: responses.shift() })
  })
  assert.equal(await (await s3.get("database.sqlite")).text(), "body")
  assert.equal(deadlines.size, 1)
  assert.deepEqual(calls.splice(0), ["GET", "GET", "GET"])
  await assert.rejects(s3.get("app.json"), { status: 503 })
  assert.deepEqual(calls.splice(0), ["GET", "GET", "GET"])
  await assert.rejects(s3.get("denied"), { status: 503 })
  assert.deepEqual(calls.splice(0), ["GET"])
  await assert.rejects(s3.put("app.json", new Uint8Array([1])), { status: 503 })
  assert.deepEqual(calls, ["PUT"])
  assert.equal(responses.length, 0)
})
