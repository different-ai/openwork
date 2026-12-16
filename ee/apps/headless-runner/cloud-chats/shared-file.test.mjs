import assert from "node:assert/strict"
import test from "node:test"
import { readSharedFile, sharedFileTarget, sharedPath } from "./shared-file.mjs"

const more = "\n[More guest lines available; use offset]"

function computer(content, { budget = 32_000, folder = "/shared" } = {}) {
  const calls = []
  const all = content.split("\n")
  return {
    calls,
    async get() { return { computerId: "cmp_unit", revision: "rev_unit", label: "Studio", folder } },
    async look(sessionId, revision, call) {
      calls.push(call)
      const { offset, limit } = call.input
      const end = Math.min(all.length, offset - 1 + limit)
      const output = all.slice(offset - 1, end).map((line, index) => `${offset + index}: ${line}`).join("\n") + (end < all.length ? more : "")
      return output.length > budget ? { output: `${output.slice(0, budget - 64)}\n[Sandbox output truncated]`, truncated: true } : { output, truncated: false }
    },
  }
}

test("paths resolve inside the shared folder and nothing else", () => {
  assert.equal(sharedPath("/shared", "index.html"), "/shared/index.html")
  assert.equal(sharedPath("/shared", "./site/../style.css"), "/shared/style.css")
  assert.equal(sharedPath("/shared", "/shared/site/app.js"), "/shared/site/app.js")
  assert.equal(sharedPath(`/shared/${"a".repeat(64)}`, "a.txt"), `/shared/${"a".repeat(64)}/a.txt`)
  for (const path of ["../secret", "/etc/passwd", "/shared", "/shared/../etc/passwd", "/sharedother/a", "a/../../b"]) {
    assert.throws(() => sharedPath("/shared", path), { status: 403, code: "file_not_shared" }, path)
  }
  for (const path of ["", "  ", "a\0b", "a".repeat(1025), undefined]) assert.throws(() => sharedPath("/shared", path), { status: 400 }, String(path))
  assert.throws(() => sharedPath(null, "a.txt"), { status: 400 })
})

test("a file comes back exactly as written, including blank lines and text that looks like line numbers", async () => {
  const content = "<h1>Hi</h1>\n\n3: not a prefix\n  indented\n[More guest lines available; use offset]\n"
  const source = computer(content)
  assert.deepEqual(await readSharedFile(source, "ses_unit", "rev_unit", "index.html"), { path: "/shared/index.html", content })
  assert.deepEqual(source.calls, [{ tool: "read", input: { path: "/shared/index.html", offset: 1, limit: 2000 } }])
})

test("desktop file paths use /shared while the binding retains its opaque consent fingerprint", async () => {
  const source = computer("hello")
  source.get = async () => ({ computerId: "rdv_desktop", folder: `/shared/${"a".repeat(64)}`, revision: "rev_unit" })
  await readSharedFile(source, "ses_unit", "rev_unit", "test-artifact.md")
  assert.equal(source.calls[0].input.path, "/shared/test-artifact.md")
})

test("long files are read in pages, and smaller pages when one does not fit", async () => {
  const content = Array.from({ length: 3000 }, (_, index) => `line ${index} ${"x".repeat(20)}`).join("\n")
  const source = computer(content)
  assert.equal((await readSharedFile(source, "ses_unit", "rev_unit", "/shared/big.txt")).content, content)
  assert.ok(source.calls.length > 3)
})

test("an unselected chat, an outside path and an oversized line are refused before or without showing partial text", async () => {
  await assert.rejects(readSharedFile({ async get() { return { computerId: null, folder: null } } }, "ses_unit", null, "a.txt"), { code: "computer_not_selected" })
  const source = computer("x")
  await assert.rejects(readSharedFile(source, "ses_unit", "rev_unit", "/etc/passwd"), { code: "file_not_shared" })
  assert.equal(source.calls.length, 0)
  await assert.rejects(readSharedFile(computer("y".repeat(40_000)), "ses_unit", "rev_unit", "min.js"), { code: "file_too_large" })
  await assert.rejects(readSharedFile({ ...computer("x"), async look() { return { output: "no prefix", truncated: false } } }, "ses_unit", "rev_unit", "a.txt"), { code: "file_unreadable" })
})

test("a file's bytes are located with the same selection, path and revision checks, and no Computer call", async () => {
  const source = computer("x")
  assert.deepEqual(await sharedFileTarget(source, "ses_unit", "rev_unit", "deck/q3.pptx"), { computerId: "cmp_unit", path: "/shared/deck/q3.pptx" })
  await assert.rejects(sharedFileTarget(source, "ses_unit", "rev_unit", "/etc/passwd"), { status: 403, code: "file_not_shared" })
  await assert.rejects(sharedFileTarget(source, "ses_unit", "rev_other", "deck/q3.pptx"), { status: 409, code: "binding_changed" })
  await assert.rejects(sharedFileTarget(source, "ses_unit", null, "deck/q3.pptx"), { status: 409, code: "binding_changed" })
  await assert.rejects(sharedFileTarget({ async get() { return { computerId: null, revision: "rev_none", folder: null } } }, "ses_unit", "rev_none", "a.png"), { status: 409, code: "computer_not_selected" })
  assert.equal(source.calls.length, 0)
})
