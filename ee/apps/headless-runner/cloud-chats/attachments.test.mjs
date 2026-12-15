import assert from "node:assert/strict"
import { test } from "node:test"
import { nativePromptFiles, prepareNativeFiles, readNativeAttachment } from "./attachments.mjs"

const sessionId = "ses_1234abcd"
const messageId = "msg_1-a_b"
const messagePath = `/api/session/${sessionId}/message/${messageId}`
const hash = "ab".repeat(32)
const mediaPath = `/api/experimental/media/${hash}`
const inlineSource = { type: "inline" }

function nativeHost(routes) {
  const paths = []
  return {
    paths,
    async fetch(request) {
      const path = new URL(request.url).pathname
      paths.push(path)
      assert.equal(request.url, `https://chat.invalid${path}`)
      assert.equal(request.method, "GET")
      assert.equal(request.redirect, "manual")
      if (path === messagePath) {
        assert.equal(request.headers.get("x-opencode-capabilities"), "experimental-media-uri")
      }
      return routes[path]()
    },
  }
}

function userMessage(files, fields) {
  return () => Response.json({ data: { type: "user", id: messageId, files, ...fields } })
}

function inlineFile(name, mime, text) {
  return { name, mime, data: Buffer.from(text).toString("base64"), source: inlineSource }
}

test("sends only validated attachments using the v2 inline data URL format", () => {
  const files = [
    inlineFile("report.csv", "TEXT/CSV", "item,amount\ncoffee,42"),
    inlineFile("notes.md", "text/markdown", "# Notes\nHello"),
    inlineFile("notes.txt", "text/plain", "Hello"),
  ].map(({ source, ...file }) => file)
  assert.deepEqual(nativePromptFiles(files), files.map(({ name, mime, data }) => ({
    name, uri: `data:${mime.toLowerCase()};base64,${data}`, source: inlineSource,
  })))
  assert.equal(nativePromptFiles(undefined), undefined)
  assert.deepEqual(nativePromptFiles([]), [])
  for (const files of [null, [{}], [{ name: "a.txt", data: "https://example.test/sensitive", mime: "text/plain" }]]) {
    assert.throws(() => nativePromptFiles(files), { status: 400, message: "Invalid Cloud chat attachments." })
  }
})

test("downloads inline bytes at the exact index with a forced Unicode filename", async () => {
  const name = "café (copy).csv"
  const data = "item,amount\ncafé,42"
  const host = nativeHost({ [messagePath]: userMessage([
    inlineFile(name, "text/plain", "first"),
    inlineFile(name, "text/plain", data),
  ]) })
  const response = await readNativeAttachment(host, sessionId, messageId, 1)
  assert.equal(response.status, 200)
  assert.deepEqual(host.paths, [messagePath])
  assert.equal(response.headers.get("content-disposition"), `attachment; filename="caf_ (copy).csv"; filename*=UTF-8''caf%C3%A9%20%28copy%29.csv`)
  assert.equal(response.headers.get("content-type"), "text/plain")
  assert.equal(response.headers.get("x-content-type-options"), "nosniff")
  assert.equal(response.headers.get("cache-control"), "no-store")
  assert.equal(await response.text(), data)
})

test("streams only the native media blob referenced by the selected attachment", async () => {
  const bytes = Uint8Array.of(0, 0x80, 0xff)
  const host = nativeHost({
    [messagePath]: userMessage([{ name: "bytes.bin", mime: "application/octet-stream", uri: `media:${hash}`, bytes: bytes.length, source: inlineSource }]),
    [mediaPath]: () => new Response(bytes, { headers: { "cache-control": "private, immutable", etag: hash } }),
  })
  const response = await readNativeAttachment(host, sessionId, messageId, 0)
  assert.equal(response.status, 200)
  assert.deepEqual(host.paths, [messagePath, mediaPath])
  assert.equal(response.headers.get("cache-control"), "no-store")
  assert.equal(response.headers.get("etag"), null)
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), bytes)
})

test("refuses unsafe routes, sources, names, and unrelated messages without fetching bytes", async () => {
  const valid = inlineFile("notes.txt", "text/plain", "attachment content")
  const attempts = [
    [userMessage([valid], { type: "assistant" }), 0],
    [userMessage([valid], { id: "msg_other" }), 0],
    [userMessage([valid]), 1],
    [userMessage([{ ...valid, name: "../notes.txt" }]), 0],
    [userMessage([{ ...valid, uri: `https://example.test/${hash}` }]), 0],
    [userMessage([{ ...valid, uri: `media:${hash}/../other` }]), 0],
    [userMessage([{ ...valid, source: { type: "uri", uri: "file:///notes.txt" } }]), 0],
  ]
  for (const [reply, index] of attempts) {
    const host = nativeHost({ [messagePath]: reply })
    assert.equal((await readNativeAttachment(host, sessionId, messageId, index)).status, 404)
    assert.deepEqual(host.paths, [messagePath])
  }
  const host = nativeHost({})
  for (const [session, message, index] of [["ses_a/..", messageId, 0], [sessionId, "msg_a?files=true", 0], [sessionId, messageId, -1], [sessionId, messageId, 20]]) {
    assert.equal((await readNativeAttachment(host, session, message, index)).status, 404)
  }
  assert.deepEqual(host.paths, [])
})

test("does not expose native errors or redirects", async () => {
  for (const reply of [
    () => new Response("internal error", { status: 500 }),
    () => Response.redirect("https://example.test/internal"),
    () => { throw new Error("internal error") },
  ]) {
    const host = nativeHost({ [messagePath]: reply })
    const response = await readNativeAttachment(host, sessionId, messageId, 0)
    assert.equal(response.status, 503)
    assert.equal(response.headers.get("cache-control"), "no-store")
    assert.equal(response.headers.get("location"), null)
    assert.equal(await response.text(), "")
    assert.deepEqual(host.paths, [messagePath])
  }
})

test("presents a folder file to the model by its path and stores that path", () => {
  const nested = { name: "style.css", path: "site/css/style.css", mime: "text/css", data: Buffer.from("body{}").toString("base64") }
  const flat = { name: "notes.txt", mime: "text/plain", data: Buffer.from("Hello").toString("base64") }
  assert.deepEqual(nativePromptFiles([nested, flat]).map(({ name }) => name), ["site/css/style.css", "notes.txt"])
  assert.deepEqual(prepareNativeFiles([flat]), {
    inline: [{ name: "notes.txt", uri: `data:text/plain;base64,${flat.data}`, source: inlineSource }],
    originals: [],
    manifest: undefined,
  })

  const large = { ...nested, data: Buffer.alloc(4 * 1024 * 1024, "a").toString("base64") }
  const prepared = prepareNativeFiles([flat, large])
  assert.deepEqual(prepared.inline.map(({ name }) => name), ["notes.txt", "site/css/style.css"])
  assert.deepEqual(prepared.manifest, [null, { name: "site/css/style.css", mime: "text/css", length: large.data.length }])
  assert.deepEqual(prepared.originals, [{ index: 1, data: large.data }])

  for (const files of [
    [{ ...nested, path: "../style.css" }],
    [{ ...nested, path: "/site/style.css" }],
    [{ ...nested, path: "site\\style.css" }],
    [{ ...nested, path: "site/other.css" }],
    [nested, nested],
  ]) {
    assert.throws(() => prepareNativeFiles(files), { status: 400, message: "Invalid Cloud chat attachments." })
  }
})

test("returns a stored folder file under its own file name", async () => {
  const text = "body{}"
  const host = nativeHost({ [messagePath]: userMessage([
    inlineFile("notes.txt", "text/plain", "first"),
    inlineFile("site/css/style.css", "text/css", text),
  ]) })
  const response = await readNativeAttachment(host, sessionId, messageId, 1)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get("content-disposition"), `attachment; filename="style.css"; filename*=UTF-8''style.css`)
  assert.equal(response.headers.get("content-type"), "text/css")
  assert.equal(await response.text(), text)

  const data = Buffer.from(text).toString("base64")
  const chunks = new Map([[`cloud-file:${sessionId}:${messageId}:0:0`, data]])
  const stored = nativeHost({ [messagePath]: userMessage(
    [{ name: "site/css/style.css", mime: "text/plain", data: "", source: inlineSource }],
    { metadata: { openworkStoredFiles: [{ name: "site/css/style.css", mime: "text/css", length: data.length }] } },
  ) })
  const original = await readNativeAttachment(stored, sessionId, messageId, 0, { get: async key => chunks.get(key) })
  assert.equal(original.status, 200)
  assert.equal(original.headers.get("content-disposition"), `attachment; filename="style.css"; filename*=UTF-8''style.css`)
  assert.equal(await original.text(), text)

  for (const name of ["site/../style.css", "/site/style.css", "site//style.css", "site\\style.css"]) {
    const unsafe = nativeHost({ [messagePath]: userMessage([inlineFile(name, "text/css", text)]) })
    assert.equal((await readNativeAttachment(unsafe, sessionId, messageId, 0)).status, 404)
  }
  const mismatch = nativeHost({ [messagePath]: userMessage(
    [{ name: "site/css/style.css", mime: "text/plain", data: "", source: inlineSource }],
    { metadata: { openworkStoredFiles: [{ name: "site/style.css", mime: "text/css", length: data.length }] } },
  ) })
  assert.equal((await readNativeAttachment(mismatch, sessionId, messageId, 0, { get: async key => chunks.get(key) })).status, 404)
})
