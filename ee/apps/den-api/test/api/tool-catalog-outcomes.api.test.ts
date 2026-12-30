import assert from "node:assert/strict"
import { after, test } from "node:test"
import { bootDen, field, startFakeMcpServer, summary, text } from "./harness.js"

const den = await bootDen()
const { readToolOutcomes } = await import("../../src/capability-usage.js")
const { orgId, owner } = await den.createOrg(await den.signUp("Search owner"), "Search tools")
const token = await den.mintMcpToken(owner, orgId)
const search = "slack_search_public"
const thread = "slack_read_thread"
const privateSearch = "slack_search_public_and_private"
const tools = [search, thread, privateSearch].map(name => ({ name, description: name, inputSchema: { type: "object" } }))
const calls: unknown[] = []
const pages: unknown[] = []
let failure: "loop" | "oversize" | "endless" | "execution" | 429 | 503 | null = null
const server = await startFakeMcpServer({
  tools: tools.map(tool => ({ ...tool, text: "Found a result" })),
  decide({ rpcMethod, rpcId, params }) {
    if (rpcMethod === "tools/list") {
      const cursor = field(params, "cursor")
      pages.push(cursor)
      if (cursor && typeof failure === "number") return { reply: false, status: failure }
      const result = cursor
        ? { tools: tools.slice(1), ...(failure === "loop" ? { nextCursor: "second" } : {}) }
        : { tools: [tools[0]], nextCursor: "second" }
      if (failure === "oversize") result.nextCursor = "x".repeat(16_385)
      if (failure === "endless") result.nextCursor = String(pages.length)
      return { reply: false, status: 200, headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: rpcId, result }) }
    }
    if (rpcMethod === "tools/call") {
      calls.push([field(params, "name"), field(params, "arguments")])
      if (failure === "execution") return { reply: false, status: 503 }
    }
    return { reply: true }
  },
})
after(async () => {
  await server.close()
  await den.close()
})

async function connect(path: string) {
  failure = null
  const created = await den.as(owner, orgId)("POST", "/v1/mcp-connections", {
    name: path, url: `${server.url}/${path}/mcp`, authType: "none", credentialMode: "shared", access: { orgWide: true },
  })
  assert.equal(created.status, 200, summary(created))
  const id = text(field(created.body, "id"), "connection id")
  pages.length = 0
  calls.length = 0
  return (tool: string, body = {}) => den.callMcpTool(token, "execute_capability", { name: `mcp:${id}:${tool}`, body })
}

for (const status of [429, 503] as const) {
  test(`a page two HTTP ${status} explains the discovery failure and never dispatches a tool`, async () => {
    const call = await connect(`discovery-${status}`)
    failure = status
    const failed = await call(search)
    assert.equal(failed.isError, true)
    assert.deepEqual(pages, [undefined, "second"])
    assert.deepEqual(calls, [])
    assert.equal(field(failed.body, "retryable"), true)
    assert.match(failed.text, status === 429 ? /rate limiting.*listing tools.*HTTP 429/ : /unavailable.*listing tools.*HTTP 503/)
  })
}

for (const [fault, count] of [["oversize", 1], ["endless", 20]] as const) {
  test(`an ${fault} page cursor stops discovery before another request`, async () => {
    const call = await connect(fault)
    failure = fault
    const failed = await call(search)
    assert.equal(failed.isError, true)
    assert.equal(field(failed.body, "retryable"), false)
    assert.equal(pages.length, count)
    assert.deepEqual(calls, [])
  })
}

test("concurrent searches and thread reads recover from a bad catalog without replaying calls", async () => {
  const call = await connect("pagination")
  failure = "loop"
  const failed = await Promise.all([call(search), call(thread)])
  for (const result of failed) {
    assert.equal(result.isError, true)
    assert.match(result.text, /repeated a tool-catalog cursor/)
    assert.equal(field(result.body, "retryable"), false)
  }
  assert.deepEqual(calls, [])
  failure = null
  pages.length = 0
  const first = { query: "updates" }
  const next = { ...first, cursor: "next-page" }
  const second = { query: "decisions" }
  const related = { channel_id: "C123", message_ts: "100.001" }
  const results = await Promise.all([call(search, first), call(search, second), call(thread, related)])
  results.push(await call(search, next))
  for (const result of results) {
    assert.equal(result.isError, false)
    assert.match(result.text, /Found a result/)
  }
  assert.deepEqual(pages, [undefined, "second"])
  assert.deepEqual(calls.slice(0, 3).map(call => JSON.stringify(call)).sort(),
    [[thread, related], [search, first], [search, second]].map(call => JSON.stringify(call)).sort())
  assert.deepEqual(calls.slice(3), [[search, next]])
})

test("tool outcomes separate discovery failures from a provider failure after dispatch", async () => {
  const call = await connect("execution")
  failure = 429
  assert.equal((await call(privateSearch)).isError, true)
  assert.deepEqual(calls, [])
  failure = "execution"
  const failed = await call(privateSearch)
  assert.equal(failed.isError, true)
  assert.doesNotMatch(failed.text, /catalog|listing tools/)
  assert.deepEqual(calls, [[privateSearch, {}]])
  const from = new Date(Date.now() - 60_000)
  for (let attempt = 0; attempt < 50; attempt++) {
    const [outcome] = await readToolOutcomes({ from, to: new Date(Date.now() + 1_000), tool: privateSearch, limit: 1 })
    if (outcome?.calls === 2) {
      assert.deepEqual(outcome.reasons, { catalog_error: 1, provider_error: 1 })
      return
    }
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  assert.fail("tool outcomes were not recorded")
})
