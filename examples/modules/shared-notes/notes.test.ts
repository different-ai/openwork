import assert from "node:assert/strict"
import test from "node:test"
import type { Fields } from "openwork:workspace"
import { compatibility, isNote } from "./notes.ts"

test("a saved note can be read after other fields are added", () => {
  assert.ok(isNote({ text: "Print two copies", category: "Preparation" }))
})

test("an older record stays visible as a compatibility notice", () => {
  const input: Fields[] = [{ text: "Keep this note" }, { body: "Earlier format" }]
  const valid = input.filter(value => isNote(value))
  assert.equal(valid.length, 1)
  assert.match(compatibility(input.length - valid.length), /one saved note/)
  assert.equal(compatibility(0), "")
  assert.equal(isNote({ text: " " }), false)
  assert.equal(input[1]?.body, "Earlier format")
})
