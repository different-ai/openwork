import assert from "node:assert/strict"
import { getEventListeners } from "node:events"
import { test, type TestContext } from "node:test"
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client"
import { McpServer } from "@modelcontextprotocol/server"
import { Hono } from "hono"
import { createRequestAccessLogMiddleware } from "../src/observability/hono.js"
import { createAppLogger } from "../src/observability/logger.js"
import { createScopedAgentMcpHttpHandlers, subscriptionsDrainingResponse, type AgentMcpAudience } from "../src/mcp/agent-http.js"

const memberA = { organizationId: "organization", userId: "a" }
const memberB = { organizationId: "organization", userId: "b" }
const result = { content: [{ type: "text" as const, text: "ok" }] }
const endpoint = new URL("https://den.example.test/mcp/agent")

type Listen = (request: Request, server: McpServer, id: string | number | null) => Promise<Response>

function fixture(t: TestContext) {
  const handlers = createScopedAgentMcpHttpHandlers()
  const clients: Client[] = []
  t.after(async () => {
    await handlers.close()
    await Promise.all(clients.map((client) => client.close()))
  })

  async function connect(audience: AgentMcpAudience, options: {
    listen?: Listen
    runTool?: () => Promise<void>
    onToolsChanged?: (error: Error | null) => void
  } = {}) {
    const client = new Client({ name: "test", version: "1" }, {
      versionNegotiation: { mode: "auto" },
      listChanged: { tools: { debounceMs: 0, onChanged: (error) => options.onToolsChanged?.(error) } },
    })
    clients.push(client)
    const methods: string[] = []
    const transport = new StreamableHTTPClientTransport(endpoint, {
      async fetch(input, init) {
        const request = new Request(input, init)
        const { method, id } = await request.clone().json() as { method: string; id?: string | number }
        methods.push(method)
        const server = new McpServer({ name: "den", version: "1" }, { capabilities: { tools: { listChanged: true } } })
        server.registerTool("run", {}, async () => {
          await options.runTool?.()
          return result
        })
        if (method === "subscriptions/listen") {
          return options.listen
            ? options.listen(request, server, id ?? null)
            : handlers.listen(audience, request, server, id ?? null)
        }
        return handlers.fetch(audience, request, server)
      },
    })
    await client.connect(transport)
    return { client, methods }
  }
  return { handlers, connect }
}

const timeout = { timeout: 5_000 }

test("a tool can notify its member's subscription without notifying another member", timeout, async (t) => {
  const { handlers, connect } = fixture(t)
  const changed = Promise.withResolvers<void>()
  const a = await connect(memberA, {
    runTool: async () => { handlers.notify.toolsChanged(memberA) },
    onToolsChanged: (error) => error ? changed.reject(error) : changed.resolve(),
  })
  const b = await connect(memberB)
  assert.ok(a.client.autoOpenedSubscription)
  assert.ok(b.client.autoOpenedSubscription)
  await a.client.callTool({ name: "run" })
  await changed.promise
  await handlers.closeSubscriptions()
  assert.equal(await b.client.autoOpenedSubscription.closed, "graceful")
  assert.ok(a.methods.includes("tools/list"))
  assert.ok(!b.methods.includes("tools/list"))
})

test("closing subscriptions leaves an in-flight tool call running", timeout, async (t) => {
  const { handlers, connect } = fixture(t)
  const started = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  t.after(() => finish.resolve())
  const { client } = await connect(memberA, {
    runTool: async () => {
      started.resolve()
      await finish.promise
    },
  })
  const subscription = client.autoOpenedSubscription
  assert.ok(subscription)
  const call = client.callTool({ name: "run" })
  const completed = call.then((reply) => ({ content: reply.content }), (error: unknown) => ({ error }))
  await started.promise
  try {
    await handlers.closeSubscriptions()
    assert.equal(await subscription.closed, "graceful")
  } finally {
    finish.resolve()
  }
  assert.deepEqual(await completed, result)
})

test("a listen request already setting up when drain starts closes gracefully and removes its abort listener", timeout, async (t) => {
  const { handlers, connect } = fixture(t)
  let remainingListeners: number | undefined
  const { client } = await connect(memberA, {
    async listen(request, server, id) {
      const pending = handlers.listen(memberA, request, server, id)
      await handlers.closeSubscriptions()
      const response = await pending
      remainingListeners = getEventListeners(request.signal, "abort").length
      return response
    },
  })
  const subscription = client.autoOpenedSubscription
  assert.ok(subscription)
  assert.deepEqual(subscription.honoredFilter, { toolsListChanged: true })
  assert.equal(await subscription.closed, "graceful")
  assert.equal(remainingListeners, 0)
})

test("draining rejects new subscriptions but still allows clients to connect and list tools", timeout, async (t) => {
  const { handlers, connect } = fixture(t)
  await handlers.closeSubscriptions()
  const refusal = Promise.withResolvers<{ id: string | number | null; response: Response }>()
  const { client } = await connect(memberA, {
    async listen(request, server, id) {
      const response = await handlers.listen(memberA, request, server, id)
      refusal.resolve({ id, response: response.clone() })
      return response
    },
  })
  const { id, response } = await refusal.promise
  assert.equal(response.status, 503)
  assert.equal(response.headers.get("content-type"), "application/json")
  assert.equal(response.headers.get("retry-after"), "1")
  assert.deepEqual(await response.json(), {
    jsonrpc: "2.0",
    id,
    error: { code: -32000, message: "Den is restarting. Open the subscription again to keep receiving list changes." },
  })
  assert.equal(client.autoOpenedSubscription, undefined)
  assert.deepEqual((await client.listTools()).tools.map((tool) => tool.name), ["run"])
})

test("closing subscriptions is idempotent", timeout, async (t) => {
  const { handlers, connect } = fixture(t)
  const { client } = await connect(memberA)
  const subscription = client.autoOpenedSubscription
  assert.ok(subscription)
  assert.equal(handlers.draining(), false)
  await handlers.closeSubscriptions()
  await handlers.closeSubscriptions()
  assert.equal(handlers.draining(), true)
  assert.equal(await subscription.closed, "graceful")
})

test("the execution handler refuses subscriptions", timeout, async (t) => {
  const { handlers, connect } = fixture(t)
  const refusal = Promise.withResolvers<Response>()
  const { client } = await connect(memberA, {
    async listen(request, server) {
      const response = await handlers.fetch(memberA, request, server)
      refusal.resolve(response.clone())
      return response
    },
  })
  const body = await (await refusal.promise).json() as { error: { code: number } }
  assert.equal(body.error.code, -32603)
  assert.equal(client.autoOpenedSubscription, undefined)
})

test("only a deliberate subscription refusal is reported as draining", async () => {
  const outcomes: unknown[] = []
  const logger = createAppLogger({
    write: () => {},
    emitProviderLog: (_, __, fields) => outcomes.push([fields.http_status_code, fields.final_outcome, fields.reason]),
  })
  const app = new Hono()
  app.use("*", createRequestAccessLogMiddleware(logger))
  app.post("/mcp/agent", c => c.req.query("restart")
    ? subscriptionsDrainingResponse(1)
    : new Response(null, { status: 503, headers: { "Retry-After": "1" } }))
  await app.request("/mcp/agent?restart=1", { method: "POST" })
  await app.request("/mcp/agent", { method: "POST", headers: { "X-OpenWork-MCP-Reason": "subscription_draining" } })
  assert.deepEqual(outcomes, [
    [503, "draining", "subscription_draining"],
    [503, "failed", undefined],
  ])
})
