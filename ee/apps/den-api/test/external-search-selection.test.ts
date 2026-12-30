import assert from "node:assert/strict"
import { test } from "node:test"
import {
  EXTERNAL_MCP_INPUT_MATCH_SCORE,
  externalInputMatches,
  externalInputSearchTerms,
  selectExternalMcpSearchConnections,
  scoreExternalTool,
} from "../src/mcp/external-search-selection.js"
import { tokenize } from "../src/mcp/search.js"

const matches = (query: string, schema: unknown) => externalInputMatches(schema, externalInputSearchTerms(tokenize(query)))

test("field fallback matches only distinctive exact tokens in top-level property names", () => {
  const schema = {
    type: "object",
    properties: {
      thread_ts: { type: "string", default: "sesame", examples: ["turmeric"], description: "cayenne" },
      fiscalYear: { type: "number" },
      receiver: { type: "object", properties: { country_code: { type: "string" } } },
      id: {}, limit: {}, cursor: {}, page: {}, offset: {}, description: {}, query: {}, name: {},
    },
  }
  for (const query of ["thread_ts", "FISCAL YEAR", "receiver"]) assert.equal(matches(query, schema), true, query)
  for (const query of ["id", "limit", "cursor", "page", "offset", "description", "query", "name", "ts", "fisc", "country_code", "sesame", "turmeric", "cayenne"]) {
    assert.equal(matches(query, schema), false, query)
  }
  assert.ok(EXTERNAL_MCP_INPUT_MATCH_SCORE > 0 && EXTERNAL_MCP_INPUT_MATCH_SCORE < 1)
})

test("absent, malformed and inherited property maps don't add search matches", () => {
  for (const schema of [null, [], { type: "object" }, { type: "object", properties: "reference" },
    { type: "object", properties: ["reference"] }, { type: "string", properties: { reference: {} } },
    Object.create({ type: "object", properties: { reference: {} } }),
    { type: "object", properties: Object.create({ reference: {} }) }]) {
    assert.equal(matches("reference", schema), false)
  }
})

const query = (name: string) => ({ tokens: tokenize(name), exactName: name.toLowerCase() })

test("schema-only candidates never change the ordinary 16-connection shortlist", () => {
  const connections = Array.from({ length: 17 }, (_, index) => ({ name: `Provider ${index}` }))
  const cached = [{ name: "fetch_entries", inputSchema: { type: "object", properties: { breadcrumb: {} } } }]
  assert.deepEqual(selectExternalMcpSearchConnections(connections, query("breadcrumb"), 30,
    (connection) => connection === connections[16] ? cached : undefined), connections.slice(0, 16))
  assert.equal(selectExternalMcpSearchConnections(connections, query("fetch_entries"), 16,
    (connection) => connection === connections[16] ? cached : undefined)[0], connections[16])
})

test("a cached exact tool name survives a full shortlist of longer matches", () => {
  const connections = Array.from({ length: 17 }, (_, index) => ({ name: `Provider ${index}` }))
  const target = connections[16]
  const selected = selectExternalMcpSearchConnections(connections, query("read_thread"), 16,
    (connection) => connection === target
      ? [{ name: "read_thread", description: "Load replies" }]
      : [{ name: "read_thread_replies", description: "Read thread replies" }])
  assert.equal(selected.length, 16)
  assert.equal(selected[0], target)
})

test("a literal name outranks a different tool with identical words", () => {
  const score = (name: string) => scoreExternalTool({ name: "Notebook" }, { name }, query("READ_THREAD"))
  assert.ok(score("read_thread") > score("read-thread"))
})

test("a qualified name selects its eligible connection even before its first catalog load", () => {
  const connections = Array.from({ length: 17 }, (_, index) => ({ id: String(index), name: "Notebook" }))
  const input = { tokens: tokenize("mcp:16:read_thread"), connectionId: "16", exactName: "read_thread" }
  assert.equal(selectExternalMcpSearchConnections(connections, input)[0], connections[16])
  assert.deepEqual(selectExternalMcpSearchConnections(connections.slice(0, 16), input), connections.slice(0, 16))
})
