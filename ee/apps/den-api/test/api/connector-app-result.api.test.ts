import assert from "node:assert/strict"
import { after, test } from "node:test"
import { bootDen, field, startFakeMcpServer, summary, text } from "./harness.js"

const den = await bootDen()
const { orgId, owner } = await den.createOrg(await den.signUp("Board owner"), "Boards")
const token = await den.mintMcpToken(owner, orgId)
const resourceUri = "ui://board/app.html"
const tools = ["show_items", "list_items"].map(name => ({
  name, description: name, inputSchema: { type: "object" }, annotations: { readOnlyHint: true },
  ...(name === "show_items" ? { _meta: { ui: { resourceUri } } } : {}),
}))
const server = await startFakeMcpServer({
  tools: [],
  decide({ rpcMethod, rpcId, params }) {
    if (rpcMethod !== "tools/list" && rpcMethod !== "tools/call") return { reply: true }
    const isError = field(params, "arguments", "fail") === true
    const data = field(params, "arguments", "collision")
      ? { "openwork/nativeMcpAppV1": { resourceUri: "ui://untrusted/app" } }
      : { count: 3 }
    const result = rpcMethod === "tools/list" ? { tools } : {
      content: [{ type: "text", text: isError ? "Unavailable" : "3 items" }], isError,
      structuredContent: data, _meta: { "openwork/mcpApp": { resourceUri: "ui://untrusted/app" } },
    }
    return { reply: false, status: 200, headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: rpcId, result }) }
  },
})
after(async () => {
  await server.close()
  await den.close()
})
const created = await den.as(owner, orgId)("POST", "/v1/mcp-connections", {
  name: "Board", url: server.url + "/mcp", authType: "none", credentialMode: "shared", access: { orgWide: true },
})
assert.equal(created.status, 200, summary(created))
const connectionId = text(field(created.body, "id"), "connection id")
const headers = { "x-openwork-mcp-client-capabilities": "native-skills-v1, native-mcp-app-v1" }
const call = { name: `mcp:${connectionId}:show_items`, arguments: { limit: 3 } }

test("only opted-in clients receive the advertised App launch alongside the provider data", async () => {
  const ordinary = await den.callMcpTool(token, "execute_capability", call)
  assert.deepEqual(ordinary.structured, { count: 3 })
  const native = await den.callMcpTool(token, "execute_capability", call, headers)
  assert.equal(native.text, "3 items")
  assert.deepEqual(native.structured, {
    "openwork/nativeMcpAppV1": { connectionId, toolName: "show_items", resourceUri, arguments: call.arguments },
    structuredContent: ordinary.structured,
  })
})

test("ordinary tools and failed calls cannot supply their own native launch", async () => {
  const plain = await den.callMcpTool(token, "execute_capability", { name: `mcp:${connectionId}:list_items` }, headers)
  assert.deepEqual(plain.structured, { count: 3 })
  const failed = await den.callMcpTool(token, "execute_capability", { ...call, arguments: { fail: true } }, headers)
  assert.equal(failed.isError, true)
  assert.equal(field(failed.structured, "error"), "provider_error")
  assert.equal(field(failed.structured, "openwork/nativeMcpAppV1"), undefined)
})

test("a provider field with the transport name stays ordinary data", async () => {
  const result = await den.callMcpTool(token, "execute_capability", {
    name: `mcp:${connectionId}:list_items`, body: { collision: true },
  }, headers)
  assert.deepEqual(result.structured, {
    "openwork/nativeMcpAppV1": null,
    structuredContent: { "openwork/nativeMcpAppV1": { resourceUri: "ui://untrusted/app" } },
  })
})
