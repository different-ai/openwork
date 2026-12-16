import assert from "node:assert/strict"
import test from "node:test"
import { readSharedFile } from "./shared-file.mjs"

function bindings(pageBytes) {
  const line = `${"x".repeat(1000)}\n`
  const page = Array.from({ length: pageBytes / line.length }, () => line.trimEnd())
  const calls = []
  return {
    calls,
    get: async () => ({ computerId: "fixture", folder: "/shared", revision: "current" }),
    async look(sessionId, revision, { input }) {
      calls.push({ sessionId, revision })
      if (revision !== "current") throw Object.assign(new Error("Selection changed"), { code: "binding_changed" })
      const offset = input.offset - 1
      const end = Math.min(page.length, offset + 25)
      const output = page.slice(offset, end).map((row, index) => `${offset + index + 1}: ${row}`).join("\n")
      return { output: output + (end < page.length ? "\n[More guest lines available; use offset]" : ""), truncated: false }
    },
  }
}

test("shared text does not return partial results if the selection becomes stale during pagination", async () => {
  const source = bindings(60 * 1001)
  const read = source.look.bind(source)
  source.look = (sessionId, revision, call) => read(sessionId, source.calls.length ? "outdated" : revision, call)
  await assert.rejects(readSharedFile(source, "ses_fixture", "current", "notes.txt"), { code: "binding_changed" })
  assert.equal(source.calls.length, 2)
})

test("the final page counts toward the shared text size limit", { todo: "The final page currently returns before checking the limit" }, async () => {
  const source = bindings(130 * 1001)
  await assert.rejects(readSharedFile(source, "ses_fixture", "current", "notes.txt"), { code: "file_too_large" })
})
