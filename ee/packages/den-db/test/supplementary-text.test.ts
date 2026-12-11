import assert from "node:assert/strict"
import test from "node:test"
import { mysqlTable } from "drizzle-orm/mysql-core"
import {
  foldSupplementaryCharacters,
  setSupplementaryTextFolding,
  supplementaryTextColumn,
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

test("native columns round-trip literal private-use pairs and supplementary characters", () => {
  setSupplementaryTextFolding(false)
  const { title } = mysqlTable("example", { title: supplementaryTextColumn("title", { length: 255 }) })
  const literal = "\uE03D\uE680"
  assert.equal(title.mapFromDriverValue(title.mapToDriverValue(literal)), literal)
  assert.equal(title.mapFromDriverValue(title.mapToDriverValue(text)), text)
})

test("native truncation keeps a literal private-use character", () => {
  setSupplementaryTextFolding(false)
  assert.equal(supplementaryTextToDriver("\uE000xx", { maxChars: 1 }), "\uE000")
})

test("native limits count MySQL characters and retain whole graphemes", () => {
  setSupplementaryTextFolding(false)
  assert.equal(supplementaryTextToDriver("👩‍💻", { maxChars: 3 }), "👩‍💻")
  assert.equal(supplementaryTextToDriver("👩‍💻", { maxChars: 2 }), "")
  assert.equal(supplementaryTextToDriver("a🇨🇦", { maxBytes: 8 }), "a")
  assert.equal(supplementaryTextToDriver("e\u0301", { maxChars: 1 }), "")
})

test("folded truncation keeps a literal private-use character", () => {
  setSupplementaryTextFolding(true)
  try {
    assert.equal(supplementaryTextToDriver("\uE000xx", { maxChars: 1 }), "\uE000")
  } finally {
    setSupplementaryTextFolding(false)
  }
})

test("folded truncation does not leave a partial grapheme", () => {
  setSupplementaryTextFolding(true)
  try {
    assert.equal(unfoldSupplementaryCharacters(supplementaryTextToDriver("👩‍💻", { maxChars: 3 })), "")
    assert.equal(unfoldSupplementaryCharacters(supplementaryTextToDriver("a👍🏽", { maxChars: 4 })), "a")
    assert.equal(unfoldSupplementaryCharacters(supplementaryTextToDriver("a🇨🇦", { maxBytes: 12 })), "a")
    assert.equal(unfoldSupplementaryCharacters(supplementaryTextToDriver("👩‍💻x", { maxChars: 5 })), "👩‍💻")
  } finally {
    setSupplementaryTextFolding(false)
  }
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
