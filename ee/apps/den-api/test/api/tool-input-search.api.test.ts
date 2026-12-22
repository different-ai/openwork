import assert from "node:assert/strict"
import { after, test } from "node:test"
import { z } from "zod"
import { bootDen, field, startFakeHttpServer, summary, text, type Json } from "./harness.js"

const den = await bootDen({ env: { DEN_DEPLOYMENT: "self_hosted" } })
after(() => den.close())
const { clearExternalToolsSearchCache } = await import("../../src/mcp/external-tools-search-cache.js")
const { orgId, owner } = await den.createOrg(await den.signUp("Search Tester", "search@example.test"), "Tool search fixture")
const { verifyMcpRequest } = await import("../../src/mcp/auth.js")
const { resolveMcpMemberIdentity } = await import("../../src/mcp/external-capabilities.js")
const { createCapabilityRegistryContext, searchCapabilityRegistry } = await import("../../src/mcp/capability-registry.js")
const token = await den.mintMcpToken(owner, orgId)
const principal = await verifyMcpRequest(new Headers({ authorization: `Bearer ${token}` }))
assert.ok(!(principal instanceof Response))
const request = den.as(owner, orgId)

function tool(name: string, description: string, properties: Record<string, Json>) {
  return { name, description, inputSchema: { type: "object", properties } }
}

const catalogs = new Map([
  ["/paper", [
    tool("fetch_replies", "Load responses", { thread_ts: { type: "string" }, contact_number: { type: "string" }, topic_code: { type: "string" }, description: {}, id: {} }),
    tool("archive_entry", "Store an item", { quarantined_marker: { type: "string" } }),
    tool("read_variant", "Read the alternate", { respond: { type: "string" } }),
  ]],
  ["/ink", [
    tool("load_batch", "Load an archive", { thread_ts: { type: "string" }, topic_code: { type: "string" } }),
    tool("latest_post", "Load the latest thread", {}),
  ]],
])
const wire: string[] = []
const provider = await startFakeHttpServer((request, body, response) => {
  if (request.method !== "POST") { response.writeHead(405).end(); return }
  const rpc: unknown = JSON.parse(body)
  const id = field(rpc, "id")
  const method = field(rpc, "method")
  wire.push(`${request.url}:${String(method)}`)
  if (id === undefined) { response.writeHead(202).end(); return }
  const result = method === "initialize"
    ? { protocolVersion: field(rpc, "params", "protocolVersion"), capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" } }
    : method === "tools/list" ? { tools: catalogs.get(request.url ?? "") ?? [] } : undefined
  response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(result === undefined
    ? { jsonrpc: "2.0", id, error: { code: -32601, message: "Unexpected method" } }
    : { jsonrpc: "2.0", id, result }))
})
after(() => provider.close())

async function connect(name: string, path: string) {
  const result = await request("POST", "/v1/mcp-connections", {
    name, url: `${provider.url}${path}`, authType: "none", access: { orgWide: true, memberIds: [], teamIds: [] },
  })
  assert.equal(result.status, 200, summary(result))
  return text(field(result.body, "id"), "connection ID")
}

const paper = await connect("Paper", "/paper")
const ink = await connect("Ink", "/ink")
const cap = (connection: string, tool: string) => `mcp:${connection}:${tool}`
const names = (matches: { name: string }[]) => matches.map((match) => match.name)

async function search(query: string, type: "mcp" | "all" = "mcp") {
  assert.ok(!(principal instanceof Response))
  const context = createCapabilityRegistryContext({
    app: den.app,
    env: undefined,
    catalog: [{ name: "getContact", method: "GET", path: "/v1/contact", operation: { summary: "Get contact" }, inputSchema: z.object({}) }],
    principal,
    organizationId: principal.organizationId,
    member: await resolveMcpMemberIdentity(principal),
    redirectUriBase: "http://127.0.0.1:8790",
    generatedArtifactViewsEnabled: false,
    organizationFeatures: {},
    usageSource: "agent",
    sourceKinds: ["catalog", "externalMcp"],
  })
  return (await searchCapabilityRegistry(context, { query, type, limit: 20 })).matches
}

async function coldSearch(query: string) {
  clearExternalToolsSearchCache()
  wire.length = 0
  const matches = await search(query)
  return { matches, requests: [...wire].sort() }
}

test("fallback searches visible field names only, without extra provider traffic or re-ranking", async () => {
  const offMiss = await coldSearch("contact_number")
  assert.deepEqual(offMiss.matches, [])
  assert.deepEqual(offMiss.requests.filter((entry) => entry.endsWith(":tools/list")), ["/ink:tools/list", "/paper:tools/list"])
  const [exact, synonym, crossConnection, native] = await Promise.all([
    search("fetch_replies"), search("respond"), search("thread_ts"), search("contact", "all"),
  ])
  assert.ok(names(synonym).includes(cap(paper, "fetch_replies")), "ordinary synonym match")
  assert.deepEqual(names(crossConnection), [cap(ink, "latest_post")], "ordinary result on a different connection")
  assert.deepEqual(names(native), ["getContact"])

  const enabled = await den.setFeature(orgId, "toolInputSearch", true)
  assert.equal(enabled.status, 200, summary(enabled))
  const onHit = await coldSearch("contact_number")
  assert.deepEqual(names(onHit.matches), [cap(paper, "fetch_replies")])
  assert.deepEqual(onHit.requests, offMiss.requests)
  assert.deepEqual(onHit.matches[0]?.argumentsSchema, exact.find((match) => match.name === cap(paper, "fetch_replies"))?.argumentsSchema)
  assert.deepEqual(await search("fetch_replies"), exact)
  assert.deepEqual(await search("respond"), synonym)
  assert.deepEqual(await search("thread_ts"), crossConnection)
  assert.deepEqual(names(await search("topic_code")), [cap(paper, "fetch_replies"), cap(ink, "load_batch")].sort((a, b) => a.localeCompare(b)))
  assert.deepEqual(await search("contact", "all"), [...native, ...onHit.matches])
  const reply = await den.callMcpTool(token, "search_capabilities", { type: "mcp", query: "contact_number" })
  assert.equal(reply.isError, false, reply.raw)
  assert.deepEqual(field(reply.body, "matches"), onHit.matches)
  assert.deepEqual(await search("id"), [])
  assert.deepEqual(await search("description"), [])

  const policy = await request("PUT", `/v1/mcp-connections/${paper}/tool-policy`, { allDisabled: false, disabledTools: ["archive_entry"] })
  assert.equal(policy.status, 200, summary(policy))
  assert.deepEqual(await search("quarantined_marker"), [])

  const disabled = await den.setFeature(orgId, "toolInputSearch", false)
  assert.equal(disabled.status, 200, summary(disabled))
  assert.deepEqual(await search("contact_number"), [])
})
