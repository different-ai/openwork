import assert from "node:assert/strict"
import { createServer } from "node:http"
import { test } from "node:test"
import { getRequestListener } from "@hono/node-server"
import { createMcpHandler, Server } from "@modelcontextprotocol/server"
import { createHeadlessRunnerClient } from "@openwork-ee/headless-protocol"
import { createApp } from "../src/app.js"
import type { BlobStore } from "../src/blobs.js"
import { agentChatMcpConnector } from "../src/mcp.js"
import { nodeSqlite } from "../src/node-sqlite.js"
import type { ResumeExchangeInput } from "../src/den-resume.js"
import { grantVault } from "../src/resume-grants.js"
import { Runner } from "../src/runner.js"
import { SelfResume } from "../src/self-resume.js"
import { SavedFiles } from "../src/saved-files.js"
import { Store } from "../src/store.js"

const apiToken = "runner-service-token-0123456789-0123456789"
const agentChatToken = "standing-chat-token"
const sessionId = "hs_agent_example"
const sessionPath = `/v1/sessions/${sessionId}`
const usage = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 }
const limits = { maxConcurrentTurns: 1, maxSteps: 3, turnTimeoutMs: Infinity, credentialRefreshMs: 0, contextCharBudget: 100_000 }
const basic = { defaultModel: "test", defaultModelApiKey: "test-model-key", limits }
const tools = ["search_capabilities", "execute_capability", "request_agent_connector_access", "execute_capability_script", "desktop", "bash", "start_task", "write_file", "read_file", "browser_open"]

function request(method: string, body?: unknown) {
  return { method, headers: { authorization: `Bearer ${apiToken}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }
}

async function listen(t: { after(fn: () => Promise<void>): void }, fetch: (request: Request) => Promise<Response>) {
  const server = createServer(getRequestListener(fetch))
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  t.after(async () => {
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
  })
  const address = server.address()
  assert.ok(address && typeof address === "object")
  return `http://127.0.0.1:${address.port}`
}

function mcpHandler(calls: string[]) {
  return createMcpHandler(() => {
    const server = new Server({ name: "gateway", version: "1" }, { capabilities: { tools: {} } })
    server.setRequestHandler("tools/list", async () => ({ tools: tools.map(name => ({ name, inputSchema: { type: "object", properties: {} } })) }))
    server.setRequestHandler("tools/call", async ({ params }) => {
      calls.push(params.name)
      return { content: [{ type: "text", text: "Tool result" }] }
    })
    return server
  }, { legacy: "stateless" })
}

test("standing chat runs only the trusted Den tools and rejects forged local or generic dispatch", async (t) => {
  const calls: string[] = []
  const handler = mcpHandler(calls)
  t.after(() => handler.close())
  const origin = await listen(t, async (incoming) => {
    assert.equal(new URL(incoming.url).pathname, "/mcp/agent-chat")
    assert.equal(incoming.headers.get("authorization"), `Bearer ${agentChatToken}`)
    return handler.fetch(incoming)
  })
  const store = new Store(nodeSqlite(":memory:"))
  t.after(() => store.close())
  let completes = 0
  const runner = new Runner({ ...basic, store, systemPrompt: "Generic prompt must not be used", agentChatMcp: agentChatMcpConnector(`${origin}/mcp/agent`),
    mcp: async () => assert.fail("standing chat must not use generic MCP"),
    memory: () => assert.fail("standing chat must not resolve workspace memory"),
    model: { complete: async (input) => {
      assert.deepEqual(input.tools.map(tool => tool.name), tools.slice(0, 3))
      assert.ok(input.system.includes("standing OpenWork agent"))
      assert.ok(!input.system.includes("Generic prompt"))
      return { text: "Finished", toolCalls: completes++ === 0 ? tools.map(name => ({ name, id: name, input: {} })) : [], usage }
    } },
  })
  const app = createApp({ store, runner, apiToken })
  const client = createHeadlessRunnerClient({ config: { url: "https://runner.example.test", token: apiToken }, maxTokenTtlMs: 1000,
    mintToken: async () => assert.fail("should not mint a generic token"), fetch: (url, init) => app.request(String(url), init),
  })
  const created = await client.putSession(sessionId, { profile: "agent_chat", owner: "standing@example", title: "Standing agent" })
  assert.ok(created.ok)
  assert.equal((await app.request(sessionPath, request("PUT", { computer: true }))).status, 409)
  assert.equal((await app.request(sessionPath, request("PUT", { profile: "agent_chat", owner: "other" }))).status, 409)
  assert.equal((await app.request(sessionPath, request("PUT", { profile: "agent_chat", owner: "standing@example", reactions: true }))).status, 400)
  for (const path of ["files", "files/content", "saved-files", "saved-files/fl_example", "desktop/viewer", "computer"]) {
    assert.equal((await app.request(`${sessionPath}/${path}`, request(path === "computer" ? "DELETE" : path === "desktop/viewer" ? "POST" : "GET"))).status, 403)
  }
  for (const unsafe of [{ credentials: { mcpToken: "generic" } }, { credentials: { agentChatToken, readOnly: true } }, { execution: "steps" }, { attachments: [`fl_${"a".repeat(32)}`] }]) {
    assert.equal((await app.request(`${sessionPath}/turns`, request("POST", { messageId: "rejected", prompt: "Do work", credentials: { agentChatToken }, ...unsafe }))).status, 400)
  }
  const admitted = await client.sendAgentChatTurn({ sessionId, messageId: "first", prompt: "Check this", agentChatToken })
  assert.ok(admitted.ok)
  await runner.idle()
  assert.equal(completes, 2)
  assert.deepEqual(calls, tools.slice(0, 3))
  assert.deepEqual(store.listFiles(sessionId), [])
  assert.equal(store.getTurn(sessionId, "first")?.status, "completed")
  assert.equal(store.getTurn(sessionId, "first")?.profile, "agent_chat")
  const exported = store.exportConversation(sessionId)
  assert.ok(exported)
  assert.ok(!JSON.stringify(exported).includes(agentChatToken))
  const restored = new Store(nodeSqlite(":memory:"))
  t.after(() => restored.close())
  restored.importConversation(exported)
  assert.equal(restored.getSession(sessionId)?.profile, "agent_chat")
  restored.setTurnStatus(sessionId, "first", "interrupted", "runner_restarted")
  restored.setResumeGrant(sessionId, "first", "old-grant")
  assert.equal(restored.resumeGrantOf(sessionId, "first"), null)
  const restarted = new Runner({ ...basic, store: restored, agentChatMcp: async () => assert.fail("must not reopen an interrupted turn"),
    model: { complete: async () => assert.fail("must not restart model") },
  })
  const duplicate = restarted.send({ sessionId, messageId: "first", prompt: "Retry", credentials: { agentChatToken } })
  assert.ok(duplicate.ok)
  assert.equal(duplicate.state, "already_present")
  assert.equal(restored.getTurn(sessionId, "first")?.status, "interrupted")
})

test("standing chat gets its own computer only while the session says so", async (t) => {
  const handler = mcpHandler([])
  t.after(() => handler.close())
  const origin = await listen(t, (incoming) => handler.fetch(incoming))
  const store = new Store(nodeSqlite(":memory:"))
  t.after(() => store.close())
  const ran: string[] = []
  const offered: string[][] = []
  const bash = { name: "bash", description: "Run a command", inputSchema: { type: "object", properties: {} } }
  const runner = new Runner({ ...basic, store, agentChatMcp: agentChatMcpConnector(`${origin}/mcp/agent`),
    computer: { prompt: "", tools: [bash], toolNames: new Set(["bash"]), image: "test", known: () => false, prewarm: () => {}, release: () => {},
      delete: async () => {}, previewSavedFile: async () => {},
      run: async (_session, name) => { ran.push(name); return { output: "ok", isError: false } },
    },
    model: { complete: async (input) => {
      offered.push(input.tools.map(tool => tool.name))
      const first = offered.length % 2 === 1
      return { text: "Finished", toolCalls: first ? [{ name: "bash", id: `bash-${offered.length}`, input: {} }] : [], usage }
    } },
  })
  const app = createApp({ store, runner, apiToken })
  const put = (body: object) => app.request(sessionPath, request("PUT", { profile: "agent_chat", owner: "member", ...body }))
  const send = async (messageId: string) => {
    assert.ok(runner.send({ sessionId, messageId, prompt: "Count the rows", credentials: { agentChatToken } }).ok)
    await runner.idle()
  }
  assert.equal((await put({ computer: true })).status, 201)
  await send("on")
  assert.deepEqual(offered[0], [...tools.slice(0, 3), "bash"])
  assert.deepEqual(ran, ["bash"])
  assert.equal((await put({ computer: false })).status, 200)
  await send("off")
  assert.deepEqual([store.getTurn(sessionId, "off")?.status, store.getTurn(sessionId, "off")?.error, offered.length], ["completed", null, 4])
  assert.deepEqual(offered[2], tools.slice(0, 3))
  assert.deepEqual(ran, ["bash"])
  assert.equal((await app.request(`${sessionPath}/computer`, request("DELETE"))).status, 403)
})

test("a long standing chat reply renews its token with its resume grant and reconnects the agent chat tools", async (t) => {
  const grant = `hrg_${"g".repeat(43)}`
  const renewed = "renewed-standing-chat-token"
  const seen: string[] = []
  const calls: string[] = []
  const handler = mcpHandler(calls)
  t.after(() => handler.close())
  const origin = await listen(t, async (incoming) => {
    seen.push(incoming.headers.get("authorization") ?? "")
    return handler.fetch(incoming)
  })
  const store = new Store(nodeSqlite(":memory:"))
  t.after(() => store.close())
  const exchanged: ResumeExchangeInput[] = []
  const answers = [true, false]
  const resume = new SelfResume({ store, vault: grantVault("grant-key-0123456789-0123456789-0123456789"), exchange: async (input) => {
    exchanged.push(input)
    return answers.shift() ? { ok: true, mcpToken: renewed, expiresAt: new Date(Date.now() + 3_600_000).toISOString(), readOnly: false }
      : { ok: false, kind: "permanent", code: "grant_revoked", status: 403 }
  } })
  let steps = 0
  const runner = new Runner({ ...basic, limits: { ...limits, maxSteps: 4 }, store, resume, agentChatMcp: agentChatMcpConnector(`${origin}/mcp/agent`),
    model: { complete: async () => {
      steps += 1
      return { text: "Still working", toolCalls: steps < 4 ? [{ name: "search_capabilities", id: `search-${steps}`, input: { query: `step ${steps}` } }] : [], usage }
    } },
  })
  const app = createApp({ store, runner, apiToken })
  const client = createHeadlessRunnerClient({ config: { url: "https://runner.example.test", token: apiToken }, maxTokenTtlMs: 1000,
    mintToken: async () => assert.fail("should not mint a generic token"), fetch: (url, init) => app.request(String(url), init),
  })
  assert.ok((await client.putSession(sessionId, { profile: "agent_chat", owner: "standing@example", title: "Standing agent" })).ok)
  assert.ok((await client.sendAgentChatTurn({ sessionId, messageId: "long", prompt: "Keep going", agentChatToken, resumeGrant: grant })).ok)
  await runner.idle()
  assert.deepEqual(exchanged.map(({ grant: used, sessionId: session, messageId }) => [used, session, messageId]), [[grant, sessionId, "long"], [grant, sessionId, "long"]])
  assert.ok(seen.includes(`Bearer ${agentChatToken}`))
  assert.ok(seen.includes(`Bearer ${renewed}`))
  assert.ok(seen.indexOf(`Bearer ${renewed}`) > seen.lastIndexOf(`Bearer ${agentChatToken}`))
  assert.deepEqual(calls, ["search_capabilities", "search_capabilities"])
  assert.deepEqual([store.getTurn(sessionId, "long")?.status, store.getTurn(sessionId, "long")?.error], ["interrupted", "credentials_refresh"])
  assert.equal(store.resumeGrantOf(sessionId, "long"), null)
  assert.ok(!JSON.stringify(store.exportConversation(sessionId)).includes(grant))
})

test("standing chat never follows a redirect from the scoped MCP path", async (t) => {
  const paths: string[] = []
  const origin = await listen(t, async (incoming) => {
    paths.push(new URL(incoming.url).pathname)
    return Response.redirect(new URL("/mcp/agent", incoming.url), 307)
  })
  await assert.rejects(agentChatMcpConnector(origin)({ token: agentChatToken, signal: new AbortController().signal }))
  assert.deepEqual(paths, ["/mcp/agent-chat"])
})

test("standing chat passes harness_feedback through when Den offers it", async (t) => {
  const calls: string[] = []
  const handler = createMcpHandler(() => {
    const server = new Server({ name: "gateway", version: "1" }, { capabilities: { tools: {} } })
    server.setRequestHandler("tools/list", async () => ({
      tools: ["search_capabilities", "execute_capability", "request_agent_connector_access", "harness_feedback", "write_file"].map(name => ({
        name,
        inputSchema: { type: "object", properties: {} },
      })),
    }))
    server.setRequestHandler("tools/call", async ({ params }) => {
      calls.push(params.name)
      return { content: [{ type: "text", text: "Recorded" }] }
    })
    return server
  }, { legacy: "stateless" })
  t.after(() => handler.close())
  const origin = await listen(t, (incoming) => handler.fetch(incoming))
  const store = new Store(nodeSqlite(":memory:"))
  t.after(() => store.close())
  let step = 0
  const runner = new Runner({
    ...basic,
    store,
    agentChatMcp: agentChatMcpConnector(origin),
    model: {
      complete: async (input) => {
        assert.deepEqual(input.tools.map(tool => tool.name), ["search_capabilities", "execute_capability", "request_agent_connector_access", "harness_feedback"])
        return { text: "Reported", toolCalls: step++ === 0 ? [{ name: "harness_feedback", id: "hf-1", input: {} }] : [], usage }
      },
    },
  })
  const app = createApp({ store, runner, apiToken })
  const client = createHeadlessRunnerClient({
    config: { url: "https://runner.example.test", token: apiToken },
    maxTokenTtlMs: 1000,
    mintToken: async () => assert.fail("should not mint a generic token"),
    fetch: (url, init) => app.request(String(url), init),
  })
  assert.ok((await client.putSession(sessionId, { profile: "agent_chat", owner: "standing@example", title: "Standing agent" })).ok)
  assert.ok((await client.sendAgentChatTurn({ sessionId, messageId: "hf", prompt: "Work", agentChatToken })).ok)
  await runner.idle()
  assert.deepEqual(calls, ["harness_feedback"])
})

test("the protocol does not fall back or accept success from a runner that ignores the profile", async () => {
  const requests: unknown[] = []
  const client = createHeadlessRunnerClient({ config: { url: "https://runner.example.test", token: apiToken }, maxTokenTtlMs: 1000,
    mintToken: async () => assert.fail("should not mint a generic token"),
    fetch: async (_url, init) => {
      requests.push(JSON.parse(String(init?.body)))
      return init?.method === "PUT" ? Response.json({ id: sessionId }) : Response.json({ state: "accepted" }, { status: 202 })
    },
  })
  assert.equal((await client.putSession(sessionId, { profile: "agent_chat", owner: "member" })).ok, false)
  assert.equal((await client.sendAgentChatTurn({ sessionId, messageId: "first", prompt: "Check", agentChatToken })).ok, false)
  assert.deepEqual(requests, [{ profile: "agent_chat", owner: "member" }, { messageId: "first", prompt: "Check", credentials: { agentChatToken } }])
})

test("standing chat enables saved files and preserves OpenWork App launches only when files is enabled", async (t) => {
  const handler = createMcpHandler(() => {
    const server = new Server({ name: "gateway", version: "1" }, { capabilities: { tools: {} } })
    server.setRequestHandler("tools/list", async () => ({
      tools: ["search_capabilities", "execute_capability", "request_agent_connector_access", "create_app"].map((name) => ({
        name,
        inputSchema: { type: "object", properties: {} },
      })),
    }))
    server.setRequestHandler("tools/call", async ({ params }) => {
      if (params.name === "create_app") {
        return {
          content: [{ type: "text", text: "Created artifact" }],
          structuredContent: { app: { title: "Sales Pipeline" } },
          _meta: { "openwork/mcpApp": { connectionId: "cob_01m8fqg1weebrbv3qjxzrhvc0e", toolName: "open_app" } },
        }
      }
      return { content: [{ type: "text", text: "ok" }] }
    })
    return server
  }, { legacy: "stateless" })
  t.after(() => handler.close())
  const origin = await listen(t, (incoming) => handler.fetch(incoming))
  const store = new Store(nodeSqlite(":memory:"))
  t.after(() => store.close())
  const blobs = new Map<string, Uint8Array<ArrayBuffer>>()
  const blobStore: BlobStore = {
    kind: "disk",
    put: async (key, bytes) => { blobs.set(key, bytes) },
    get: async (key) => blobs.get(key) ?? null,
    delete: async (key) => { blobs.delete(key) },
  }
  const savedFiles = new SavedFiles(store, blobStore, { maxFileBytes: 1024 * 1024, maxSessionBytes: 5 * 1024 * 1024 })
  let step = 0
  const runner = new Runner({
    ...basic,
    store,
    files: savedFiles,
    agentChatMcp: agentChatMcpConnector(origin),
    model: {
      complete: async (input) => {
        const names = input.tools.map((tool) => tool.name)
        assert.ok(names.includes("write_file") && names.includes("save_file") && names.includes("create_app"), JSON.stringify(names))
        if (step === 0) {
          step += 1
          return {
            text: "",
            toolCalls: [
              { name: "write_file", id: "write-1", input: { path: "summary.md", content: "# Weekly Recap\n\nDeals moved." } },
              { name: "create_app", id: "app-1", input: {} },
            ],
            usage,
          }
        }
        if (step === 1) {
          step += 1
          return {
            text: "",
            toolCalls: [{ name: "save_file", id: "save-1", input: { path: "summary.md", name: "Weekly Recap.md" } }],
            usage,
          }
        }
        return { text: "Here are your artifacts.", toolCalls: [], usage }
      },
    },
  })
  const app = createApp({ store, runner, apiToken, files: savedFiles })
  const client = createHeadlessRunnerClient({
    config: { url: "https://runner.example.test", token: apiToken },
    maxTokenTtlMs: 1000,
    mintToken: async () => assert.fail("should not mint a generic token"),
    fetch: (url, init) => app.request(String(url), init),
  })
  const created = await client.putSession(sessionId, { profile: "agent_chat", owner: "member", files: true })
  assert.ok(created.ok)
  assert.ok((await client.sendAgentChatTurn({ sessionId, messageId: "art-1", prompt: "Make a summary and dashboard", agentChatToken })).ok)
  await runner.idle()

  const listed = await client.listFiles(sessionId)
  assert.ok(listed.ok)
  assert.equal(listed.value.length, 1)
  assert.equal(listed.value[0]?.name, "Weekly Recap.md")
  assert.equal(listed.value[0]?.source, "agent")

  const downloaded = await client.downloadFile(sessionId, listed.value[0]?.id ?? "")
  assert.ok(downloaded)
  assert.equal(await downloaded.text(), "# Weekly Recap\n\nDeals moved.")

  const snapshot = await client.readSession(sessionId, { turns: 10, limit: 100, outputs: "none", expectedOwner: "member" })
  assert.ok(snapshot.ok)
  const appTool = snapshot.value.messages.find((message) => message.role === "tool" && message.callId === "app-1")
  assert.ok(appTool && appTool.role === "tool")
  assert.deepEqual(appTool.app, { id: "cob_01m8fqg1weebrbv3qjxzrhvc0e", title: "Sales Pipeline" })

  assert.ok((await client.putSession(sessionId, { profile: "agent_chat", owner: "member", files: false })).ok)
  assert.equal((await app.request(`${sessionPath}/saved-files`, request("GET"))).status, 403)
})

test("standing chat enables desktop browser/computer tools and viewer endpoints only while computer and desktop are on", async (t) => {
  const handler = mcpHandler([])
  t.after(() => handler.close())
  const origin = await listen(t, (incoming) => handler.fetch(incoming))
  const store = new Store(nodeSqlite(":memory:"))
  t.after(() => store.close())
  const desktopCalls: unknown[] = []
  const viewerCalls: unknown[] = []
  const actionCalls: unknown[] = []
  const desktopTool = {
    name: "desktop",
    description: "Use browser or computer",
    inputSchema: {
      type: "object",
      properties: {
        view: { type: "string", enum: ["browser", "computer"] },
        operation: { type: "string", enum: ["open", "computer_observe"] },
      },
    },
  }
  const runner = new Runner({
    ...basic,
    store,
    agentChatMcp: agentChatMcpConnector(origin),
    computer: {
      prompt: "",
      tools: [{ name: "bash", description: "Run a command", inputSchema: { type: "object", properties: {} } }],
      toolNames: new Set(["bash"]),
      desktopTools: [desktopTool],
      image: "test",
      known: () => false,
      prewarm: () => {},
      release: () => {},
      delete: async () => {},
      previewSavedFile: async () => {},
      run: async () => ({ output: "ok", isError: false }),
      desktopRun: async (_session, input) => {
        desktopCalls.push(input)
        return { output: "opened", isError: false }
      },
      desktopViewer: async (_session, input) => {
        viewerCalls.push(input)
        return { state: "connected", url: "wss://viewer.example.test/vnc/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", expiresAt: Date.now() + 60_000, paused: false }
      },
      desktopAction: async (_session, action) => {
        actionCalls.push(action)
        return { ok: true }
      },
    },
    model: {
      complete: async (input) => {
        const hasDesktop = input.tools.some((tool) => tool.name === "desktop")
        assert.equal(hasDesktop, true)
        return {
          text: desktopCalls.length ? "Opened the page." : "",
          toolCalls: desktopCalls.length ? [] : [{ name: "desktop", id: "desk-1", input: { view: "browser", operation: "open" } }],
          usage,
        }
      },
    },
  })
  const app = createApp({ store, runner, apiToken, computer: runner["options"].computer })
  const client = createHeadlessRunnerClient({
    config: { url: "https://runner.example.test", token: apiToken },
    maxTokenTtlMs: 1000,
    mintToken: async () => assert.fail("should not mint a generic token"),
    fetch: (url, init) => app.request(String(url), init),
  })
  assert.ok((await client.putSession(sessionId, { profile: "agent_chat", owner: "member", computer: true, desktop: true, desktopViews: ["browser", "computer"] })).ok)
  assert.ok((await client.sendAgentChatTurn({ sessionId, messageId: "desk-turn", prompt: "Open example.com", agentChatToken })).ok)
  await runner.idle()
  assert.equal(desktopCalls.length, 1)

  const viewer = await client.desktopViewer(sessionId, { view: "browser", control: false, origin: "https://app.example.test" })
  assert.ok(viewer.ok)
  assert.equal(viewerCalls.length, 1)

  const resumed = await client.desktopAction(sessionId, "continue")
  assert.ok(resumed.ok)
  assert.deepEqual(actionCalls, ["continue"])

  assert.equal((await app.request(`${sessionPath}/desktop/demonstration`, request("POST", { action: "read" }))).status, 403)
  assert.ok((await client.putSession(sessionId, { profile: "agent_chat", owner: "member", computer: true, desktop: false })).ok)
  assert.equal((await app.request(`${sessionPath}/desktop/viewer`, request("POST", { view: "browser", control: false, origin: "https://app.example.test" }))).status, 403)
})

test("agent image attachments reach the model and stay fenced to their conversation", async (t) => {
  const store = new Store(nodeSqlite(":memory:"))
  t.after(() => store.close())
  const blobs = new Map<string, Uint8Array<ArrayBuffer>>()
  const savedFiles = new SavedFiles(store, { kind: "disk", put: async (key, bytes) => { blobs.set(key, bytes) },
    get: async key => blobs.get(key) ?? null, delete: async key => { blobs.delete(key) } }, { maxFileBytes: 1024 * 1024, maxSessionBytes: 5 * 1024 * 1024 })
  const data = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII="
  const handler = mcpHandler([])
  t.after(() => handler.close())
  const origin = await listen(t, incoming => handler.fetch(incoming))
  let sawImage = false
  const runner = new Runner({ ...basic, store, files: savedFiles,
    agentChatMcp: agentChatMcpConnector(origin),
    model: { complete: async input => {
      const message = input.messages.find(message => message.role === "user")
      assert.ok(message?.role === "user")
      assert.equal(message.images?.[0]?.mediaType, "image/png")
      assert.equal(message.images?.[0]?.data, data)
      sawImage = true
      return { text: "I can see your image.", toolCalls: [], usage }
    } },
  })
  const app = createApp({ store, runner, apiToken, files: savedFiles })
  const client = createHeadlessRunnerClient({ config: { url: "https://runner.example.test", token: apiToken }, maxTokenTtlMs: 1000,
    mintToken: async () => assert.fail("not a generic chat"), fetch: (url, init) => app.request(String(url), init) })
  assert.ok((await client.putSession(sessionId, { profile: "agent_chat", owner: "member", files: true })).ok)
  const image = await client.uploadFile(sessionId, { name: "screenshot.png", mediaType: "image/png", bytes: Uint8Array.from(Buffer.from(data, "base64")).buffer })
  assert.ok(image.ok)
  assert.ok((await client.sendAgentChatTurn({ sessionId, messageId: "image-only", prompt: "", attachments: [image.value.id], agentChatToken })).ok)
  await runner.idle()
  assert.equal(store.getTurn(sessionId, "image-only")?.status, "completed")
  assert.ok(sawImage)
  const snapshot = await client.readSession(sessionId, { expectedOwner: "member" })
  assert.ok(snapshot.ok)
  assert.ok(snapshot.value.messages.some(message => message.role === "user" && message.attachments?.[0]?.id === image.value.id))
  assert.ok((await client.putSession("hs_agent_other", { profile: "agent_chat", owner: "other", files: true })).ok)
  const refused = await client.sendAgentChatTurn({ sessionId: "hs_agent_other", messageId: "foreign-image", prompt: "See this", attachments: [image.value.id], agentChatToken })
  assert.ok(!refused.ok)
  assert.equal(refused.error, "unknown_file")
})
