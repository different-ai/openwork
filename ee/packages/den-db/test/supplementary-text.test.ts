import assert from "node:assert/strict"
import test from "node:test"
import {
  foldSupplementaryCharacters,
  setSupplementaryTextFolding,
  supplementaryTextToDriver,
  unfoldSupplementaryCharacters,
} from "../src/supplementary-text.ts"

const text = "🚀 Launch ✓ 👩‍💻 𝔘𝔫𝔦𝔠𝔬𝔡𝔢 done"

test("folding keeps every character and stays inside the Basic Multilingual Plane", () => {
  const folded = foldSupplementaryCharacters(text)
  assert.ok([...folded].every((character) => (character.codePointAt(0) ?? 0) <= 0xffff))
  assert.equal(unfoldSupplementaryCharacters(folded), text)
})

test("unfolding leaves ordinary text alone", () => {
  assert.equal(unfoldSupplementaryCharacters("plain ✓ text"), "plain ✓ text")
})

test("values pass through unchanged while folding is off", () => {
  setSupplementaryTextFolding(false)
  assert.equal(supplementaryTextToDriver(text, { maxChars: 255 }), text)
})

test("folded values fit the column without splitting an emoji", () => {
  setSupplementaryTextFolding(true)
  try {
    assert.equal(unfoldSupplementaryCharacters(supplementaryTextToDriver("a🚀🚀", { maxChars: 3 })), "a🚀")
    assert.equal(unfoldSupplementaryCharacters(supplementaryTextToDriver("a🚀🚀", { maxChars: 2 })), "a")
    assert.equal(unfoldSupplementaryCharacters(supplementaryTextToDriver("ab🚀", { maxBytes: 7 })), "ab")
    assert.equal(unfoldSupplementaryCharacters(supplementaryTextToDriver("ab🚀", { maxBytes: 8 })), "ab🚀")
  } finally {
    setSupplementaryTextFolding(false)
  }
})
