import assert from "node:assert/strict"
import { createServer, type Server as HttpServer } from "node:http"
import type { AddressInfo } from "node:net"
import { test } from "node:test"
import timers from "node:timers/promises"
import { getRequestListener } from "@hono/node-server"
import { createMcpHandler, Server } from "@modelcontextprotocol/server"
import { remoteMcpConnector } from "../src/mcp.js"

/**
 * The runner's MCP client negotiates the 2026-07-28 protocol where the server speaks it, so it hears
 * tools/list_changed while a connection is open, and still connects to a server that only speaks 2025's.
 */

async function listen(fetch: (request: Request) => Promise<Response>): Promise<{ url: string; close: () => Promise<void> }> {
  const server: HttpServer = createServer(getRequestListener(fetch))
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const { port } = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    close: () => new Promise<void>((resolve) => {
      server.closeAllConnections()
      server.close(() => resolve())
    }),
  }
}

const tool = (name: string) => ({ name, description: `${name} tool`, inputSchema: { type: "object" as const, properties: {} } })

function modernServer(tools: () => ReturnType<typeof tool>[]) {
  const handler = createMcpHandler(() => {
    const server = new Server({ name: "apps", version: "1" }, { capabilities: { tools: { listChanged: true } } })
    server.setRequestHandler("tools/list", async () => ({ tools: tools() }))
    server.setRequestHandler("tools/call", async (request) => ({ content: [{ type: "text", text: `ran ${request.params.name}` }] }))
    return server
  }, { legacy: "stateless" })
  return handler
}

async function until(check: () => boolean, label: string) {
  const deadline = Date.now() + 3_000
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

test("a connection tells the runner when the server's tools change, and still lists and calls them", async (t) => {
  let tools = [tool("lookup")]
  const handler = modernServer(() => tools)
  const http = await listen((request) => handler.fetch(request))
  t.after(async () => {
    await handler.close()
    await http.close()
  })
  let changes = 0
  const connect = remoteMcpConnector({ url: http.url, allowlist: [], reservedNames: new Set() })
  const session = await connect({ token: "member-token", signal: new AbortController().signal, onToolsChanged: () => { changes += 1 } })
  t.after(() => session.close())

  assert.deepEqual(session.tools.map((spec) => spec.name), ["lookup"])
  assert.deepEqual(await session.call("lookup", {}, new AbortController().signal), { output: "ran lookup", isError: false })

  tools = [tool("lookup"), tool("send_email")]
  // The listen stream opens right after connect; give it a moment before the change.
  await new Promise((resolve) => setTimeout(resolve, 50))
  handler.notify.toolsChanged()
  await until(() => changes === 1, "tools/list_changed")
})

test("without a change callback the connection does not listen, and works the same", async (t) => {
  const handler = modernServer(() => [tool("lookup")])
  const methods: string[] = []
  const http = await listen(async (request) => {
    const body = request.method === "POST" ? await request.clone().json().catch(() => null) : null
    if (body && typeof body === "object" && "method" in body && typeof body.method === "string") methods.push(body.method)
    return handler.fetch(request)
  })
  t.after(async () => {
    await handler.close()
    await http.close()
  })
  const session = await remoteMcpConnector({ url: http.url, allowlist: [], reservedNames: new Set() })({ token: "member-token", signal: new AbortController().signal })
  t.after(() => session.close())

  assert.deepEqual(session.tools.map((spec) => spec.name), ["lookup"])
  assert.ok(!methods.includes("subscriptions/listen"), `no listen stream: ${methods.join(", ")}`)
})

test("a server that only speaks the 2025 protocol is still connected", async (t) => {
  const http = await listen(async (request) => {
    if (request.method !== "POST") return new Response(null, { status: 405 })
    const message = await request.json() as { id?: number | string; method: string }
    const reply = (body: unknown) => Response.json({ jsonrpc: "2.0", id: message.id ?? null, ...body as object })
    if (message.id === undefined) return new Response(null, { status: 202 })
    switch (message.method) {
      case "initialize":
        return reply({ result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "older", version: "1" } } })
      case "tools/list":
        return reply({ result: { tools: [tool("lookup")] } })
      case "tools/call":
        return reply({ result: { content: [{ type: "text", text: "ran lookup" }] } })
      default:
        return reply({ error: { code: -32601, message: "Method not found" } })
    }
  })
  t.after(() => http.close())
  const session = await remoteMcpConnector({ url: http.url, allowlist: [], reservedNames: new Set() })({ token: "member-token", signal: new AbortController().signal, onToolsChanged: () => {} })
  t.after(() => session.close())

  assert.deepEqual(session.tools.map((spec) => spec.name), ["lookup"])
  assert.deepEqual(await session.call("lookup", {}, new AbortController().signal), { output: "ran lookup", isError: false })
})

for (const restart of ["during connect", "after acknowledgement"]) {
  test(`a restart ${restart} restores tool updates without replaying calls`, { timeout: 10_000 }, async (t) => {
    const first = modernServer(() => [tool("lookup")])
    const next = modernServer(() => [tool("lookup")])
    const attempts: number[] = []
    let calls = 0
    const firstRefusal = restart === "during connect" ? 1 : 2
    const http = await listen(async (request) => {
      const method = request.headers.get("mcp-method")
      if (method === "subscriptions/listen") {
        attempts.push(performance.now())
        if (attempts.length === firstRefusal) {
          return new Response(null, { status: 503, headers: { "Retry-After": "1" } })
        }
      }
      if (method === "tools/call") {
        calls++
        return new Response(null, { status: 503, headers: { "Retry-After": "1" } })
      }
      return (attempts.length < firstRefusal ? first : next).fetch(request)
    })
    t.after(async () => {
      await first.close()
      await next.close()
      await http.close()
    })
    let changes = 0
    const connect = remoteMcpConnector({ url: http.url, allowlist: [], reservedNames: new Set() })
    const session = await connect({ token: "member-token", signal: new AbortController().signal, onToolsChanged: () => { changes++ } })
    t.after(() => session.close())
    assert.deepEqual(session.tools.map(spec => spec.name), ["lookup"])
    assert.equal(attempts.length, 1)
    await first.close()
    await assert.rejects(session.call("lookup", {}, new AbortController().signal))
    await until(() => attempts.length === firstRefusal, "listen refusal")
    await until(() => changes === 1, "catalog invalidation after recovery")
    assert.equal(attempts.length, firstRefusal + 1)
    assert.ok(attempts[firstRefusal] - attempts[firstRefusal - 1] >= 1000, "honor Retry-After")
    next.notify.toolsChanged()
    await until(() => changes === 2, "notification on the replacement stream")
    assert.equal(calls, 1)
  })
}

test("closing or cancelling a session stops pending listens and auth refusals are final", { timeout: 10_000 }, async (t) => {
  const handler = modernServer(() => [tool("lookup")])
  const attempts: string[] = []
  const http = await listen(async (request) => {
    if (request.headers.get("mcp-method") !== "subscriptions/listen") return handler.fetch(request)
    if (request.headers.get("authorization") !== "Bearer member-token") return new Response(null, { status: 401 })
    const name = new URL(request.url).pathname
    attempts.push(name)
    if (name === "/mcp/active" && attempts.length > 4) return handler.fetch(request)
    return new Response(null, { status: name === "/mcp/denied" ? 403 : 503, headers: { "Retry-After": "1" } })
  })
  t.after(async () => {
    await handler.close()
    await http.close()
  })
  const controller = new AbortController()
  let resumed = false
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const waits = t.mock.method(timers, "setTimeout")
  t.mock.method(Math, "random", () => 0.5)
  for (const name of ["closed", "aborted", "denied", "active"]) {
    const connect = remoteMcpConnector({ url: `${http.url}/${name}`, allowlist: [], reservedNames: new Set() })
    const session = await connect({
      token: "member-token", signal: name === "aborted" ? controller.signal : new AbortController().signal,
      onToolsChanged: () => { if (name === "active") resumed = true },
    })
    if (name === "closed") await session.close()
    else t.after(() => session.close())
    if (name === "aborted") controller.abort()
  }
  assert.deepEqual(waits.mock.calls.map(call => call.arguments[0]), [1250, 1250, 1250])
  assert.deepEqual(waits.mock.calls.map(call => call.arguments[2]?.signal?.aborted), [true, true, false])
  t.mock.timers.tick(1250)
  waits.mock.restore()
  t.mock.timers.reset()
  await until(() => resumed, "the active session to reconnect")
  assert.deepEqual(attempts, ["/mcp/closed", "/mcp/aborted", "/mcp/denied", "/mcp/active", "/mcp/active"])
})
