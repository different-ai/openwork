import assert from "node:assert/strict"
import test from "node:test"
import { Client } from "@planetscale/database"
import * as root from "../dist/index.js"
import * as schema from "../dist/schema.js"

const emoji = "Launch 🚀"
const folded = root.foldSupplementaryCharacters(emoji)

function columns(entry) {
  return [
    entry.ConfigObjectTable.title, entry.ConfigObjectTable.description, entry.ConfigObjectTable.searchText,
    entry.PluginTable.name, entry.PluginTable.description, entry.MarketplaceTable.name, entry.MarketplaceTable.description,
  ]
}

test("independently built root and schema entrypoints share the write mode and decode history", () => {
  for (const enabled of [false, true, false]) {
    root.setSupplementaryTextFolding(enabled)
    for (const column of [...columns(root), ...columns(schema)]) {
      assert.equal(column.mapToDriverValue(emoji), enabled ? folded : emoji)
      assert.equal(column.mapFromDriverValue(folded), emoji)
      assert.equal(column.mapFromDriverValue(emoji), emoji)
    }
  }
})

test("PlanetScale HTTP does not query MySQL repair state or charset metadata", async () => {
  const client = new Client({
    host: "example.invalid", username: "fixture", password: "fixture",
    fetch: async () => assert.fail("startup must not send HTTP queries"),
  })
  assert.deepEqual(await root.probeSupplementaryTextStorage(client), [])
})

test("packaged folded writes truncate at a complete grapheme", () => {
  root.setSupplementaryTextFolding(true)
  try {
    const value = "a".repeat(253) + "👩‍💻"
    assert.equal(schema.PluginTable.name.mapToDriverValue(value), "a".repeat(253))
  } finally {
    root.setSupplementaryTextFolding(false)
  }
})
