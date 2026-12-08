import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { getRequestListener } from "@hono/node-server"
import { createMcpHandler, Server } from "@modelcontextprotocol/server"
import { z } from "zod"
import { DEN_INDEX_PATH } from "../src/den-index.js"
import { RESUME_EXCHANGE_PATH } from "../src/den-resume.js"
import { PI_ENGINE } from "../src/pi/contract.js"
import { checker } from "./fixtures/pi-secret-scan.js"

const apiToken = "fixture-resume-runner-token-0123456789"
const callbackToken = "fixture-resume-callback-token-0123456789"
const modelKey = "fixture-resume-model-key-0123456789"
const grantKey = "fixture-resume-vault-key-0123456789"
const agentChatToken = "fixture-resume-chat-token-original"
const renewedToken = "fixture-resume-chat-token-exchanged"
const callerToken = "fixture-resume-chat-token-resent"
const grant = `hrg_${"r".repeat(43)}`
const owner = "fixture-resume-owner"
const messageId = "turn-1"
const tool = "search_capabilities"
const secrets = {
  original: checker([{ key: modelKey, token: agentChatToken }]),
  fresh: checker([{ key: renewedToken, token: callerToken }]),
  resume: checker([{ key: grant, token: callbackToken }]),
  vault: checker([{ key: grantKey, token: apiToken }]),
}
const scenarios = ["tool", "stream", "manual", "classic", "default", "lazy"] as const
const scenarioSchema = z.enum(scenarios)
type Scenario = z.infer<typeof scenarioSchema>
const sessionId = (scenario: Scenario) => `hs_crash_fixture_${scenario}`
const prompt = (scenario: Scenario) => `resume witness: ${scenario}`
const final = (scenario: Scenario) => `Finished ${scenario}.`
const origin = (port: number) => `http://127.0.0.1:${port}`
const modelPort = Number(process.env.PI_NODE_TEST_PORT_BASE ?? 44810)
const mcpPort = modelPort + 1
const denPort = modelPort + 2
const resumePort = modelPort + 3
const lazyPort = modelPort + 4

const requestSchema = z.object({ messages: z.array(z.object({ role: z.string(), content: z.unknown() })) })
const turnSchema = z.object({ messageId: z.string(), status: z.string(), error: z.string().nullable() })
const snapshotSchema = z.object({
  session: z.object({ engine: z.literal(PI_ENGINE).optional() }),
  turns: z.array(turnSchema),
  messages: z.array(z.object({ role: z.string(), messageId: z.string() }).loose()),
  finalAssistantText: z.string(),
})
const traceSchema = z.object({ events: z.array(z.object({ data: z.object({
  status: z.string().optional(), errorCode: z.string().optional(),
}) })) })
const sentSchema = z.object({ state: z.string(), turn: turnSchema })

function directory() {
  const root = process.env.PI_E2E_TMPDIR ?? join(tmpdir(), "opencode", "headless-runner")
  mkdirSync(root, { recursive: true })
  return mkdtempSync(join(root, "node-resume-"))
}

function gate() {
  let release = () => {}
  const wait = new Promise<void>(resolve => { release = resolve })
  return { wait, release }
}

async function until<T>(description: string, check: () => Promise<T | undefined> | T | undefined): Promise<T> {
  const deadline = Date.now() + 8_000
  do {
    const found = await check()
    if (found !== undefined) return found
    await delay(20)
  } while (Date.now() < deadline)
  throw new Error(`Timed out: ${description}`)
}

async function listen(t: TestContext, port: number, handle: (request: Request) => Promise<Response>) {
  const failures: unknown[] = []
  const server = createServer(getRequestListener(async request => {
    try {
      return await handle(request)
    } catch (error) {
      failures.push(error)
      return new Response(null, { status: 500 })
    }
  }))
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(port, "127.0.0.1", resolve)
  })
  t.after(async () => {
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
    assert.deepEqual(failures, [])
  })
}

function modelStream(delta: Record<string, unknown>, done?: "stop" | "tool_calls") {
  const chunk = `data: ${JSON.stringify({ choices: [{ delta, finish_reason: done ?? null }] })}\n\n`
  const body = new ReadableStream<Uint8Array>({ start(controller) {
    controller.enqueue(new TextEncoder().encode(chunk + (done ? "data: [DONE]\n\n" : "")))
    if (done) controller.close()
  } })
  return new Response(body, { headers: { "content-type": "text/event-stream" } })
}

async function localServices(t: TestContext) {
  const records: Array<{ scenario: Scenario; tools: unknown[]; call: number }> = []
  const toolsCalled: Scenario[] = []
  const exchanges: Array<{ sessionId: string; messageId: string }> = []
  const connections: Array<"original" | "renewed" | "caller"> = []
  const blockedTool = gate()
  t.after(blockedTool.release)
  await listen(t, modelPort, async request => {
    assert.equal(new URL(request.url).pathname, "/chat/completions")
    assert.ok(request.headers.get("authorization") === `Bearer ${modelKey}`, "wrong model authorization")
    const { messages } = requestSchema.parse(await request.json())
    const lastUser = messages.findLastIndex(message => message.role === "user")
    const lastPrompt = z.string().parse(messages[lastUser]?.content)
    const scenario = scenarioSchema.parse(lastPrompt.split("\n").at(-1)?.replace("resume witness: ", ""))
    const tools = messages.slice(lastUser + 1).filter(message => message.role === "tool").map(message => message.content)
    const call = records.filter(record => record.scenario === scenario).length + 1
    records.push({ scenario, tools, call })
    if (scenario === "default" || scenario === "lazy") return modelStream({ content: final(scenario) }, "stop")
    if (scenario === "classic") return modelStream({ content: "Unfinished classic" })
    if (call === 1) {
      return modelStream({ content: "Checking.", tool_calls: [{
        index: 0, id: `call_${scenario}`, type: "function",
        function: { name: tool, arguments: JSON.stringify({ scenario }) },
      }] }, "tool_calls")
    }
    if (call === 2 && scenario === "stream") return modelStream({ content: "Unfinished stream" })
    return modelStream({ content: final(scenario) }, "stop")
  })
  const mcp = createMcpHandler(() => {
    const server = new Server({ name: "resume-fixture", version: "1" }, { capabilities: { tools: {} } })
    server.setRequestHandler("tools/list", async () => ({ tools: [{
      name: tool, inputSchema: { type: "object", properties: { scenario: { type: "string" } } },
    }] }))
    server.setRequestHandler("tools/call", async ({ params }) => {
      assert.equal(params.name, tool)
      const { scenario } = z.object({ scenario: scenarioSchema }).parse(params.arguments)
      toolsCalled.push(scenario)
      if (scenario === "tool" || scenario === "manual") await blockedTool.wait
      return { content: [{ type: "text", text: `Tool finished ${scenario}.` }] }
    })
    return server
  }, { legacy: "stateless" })
  t.after(() => mcp.close())
  await listen(t, mcpPort, async request => {
    assert.equal(new URL(request.url).pathname, "/mcp/agent-chat")
    const auth = request.headers.get("authorization")
    const from = auth === `Bearer ${renewedToken}` ? "renewed" : auth === `Bearer ${callerToken}` ? "caller" : "original"
    assert.ok(from !== "original" || auth === `Bearer ${agentChatToken}`, "wrong MCP authorization")
    connections.push(from)
    return mcp.fetch(request)
  })
  await listen(t, denPort, async request => {
    const path = new URL(request.url).pathname
    assert.equal(request.method, "POST")
    assert.ok(request.headers.get("authorization") === `Bearer ${callbackToken}`, "wrong Den authorization")
    if (path === DEN_INDEX_PATH) {
      const row = z.object({ sessionId: z.string(), version: z.number() })
      const { updates } = z.object({ updates: z.array(row) }).parse(await request.json())
      return Response.json({ results: updates.map(update => ({ ...update, status: "ok" })) })
    }
    assert.equal(path, RESUME_EXCHANGE_PATH)
    const exchange = z.object({ sessionId: z.string(), messageId: z.string(), grant: z.string() }).parse(await request.json())
    assert.ok(exchange.grant === grant, "wrong resume grant")
    exchanges.push({ sessionId: exchange.sessionId, messageId: exchange.messageId })
    return Response.json({ mcpToken: renewedToken, expiresAt: new Date(Date.now() + 3_600_000).toISOString(), readOnly: false })
  })
  return { records, toolsCalled, exchanges, connections }
}

async function start(t: TestContext, dir: string, port: number, instance: string, loadLog?: string) {
  const db = join(dir, "runner.sqlite")
  const log = join(dir, `server-${instance}.log`)
  const runner = join(import.meta.dirname, "..")
  const args = ["--import", "tsx", "src/server.ts"]
  if (loadLog) {
    const bundle = join(dir, "bundle")
    execFileSync(process.execPath, ["scripts/node-bundle.mjs", bundle], { cwd: runner, stdio: "inherit" })
    symlinkSync(join(runner, "node_modules"), join(dir, "node_modules"), "dir")
    writeFileSync(join(dir, "package.json"), '{"type":"module"}')
    args.splice(0, args.length, "--import", "./scripts/fixtures/pi-module-loads.mjs", join(bundle, "server.js"))
  }
  const child = spawn(process.execPath, args, {
    cwd: runner,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      PATH: process.env.PATH,
      HEADLESS_API_TOKEN: apiToken,
      HEADLESS_PORT: String(port),
      HEADLESS_DB_PATH: db,
      HEADLESS_MODEL_PROTOCOL: "openai",
      HEADLESS_MODEL_BASE_URL: origin(modelPort),
      HEADLESS_MODEL: "test-model",
      HEADLESS_MODEL_API_KEY: modelKey,
      HEADLESS_MCP_URL: origin(mcpPort),
      HEADLESS_DEN_API_URL: origin(denPort),
      HEADLESS_DEN_CALLBACK_TOKEN: callbackToken,
      HEADLESS_GRANT_KEY: grantKey,
      HEADLESS_TRACE: "on",
      ...(loadLog ? { PI_MODULE_LOAD_LOG: loadLog } : {}),
    },
  })
  child.stdout.on("data", chunk => appendFileSync(log, chunk))
  child.stderr.on("data", chunk => appendFileSync(log, chunk))
  const closed = once(child, "close")
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL")
    await closed
  })
  await until(`Node server ${instance} to listen (see ${log})`, async () => {
    assert.equal(child.exitCode, null, `server exited (see ${log})`)
    const response = await fetch(`${origin(port)}/health`, { signal: AbortSignal.timeout(500) }).catch(() => undefined)
    if (response?.ok) return true
  })
  return {
    async stop(signal: "SIGKILL" | "SIGTERM") {
      assert.ok(child.kill(signal))
      assert.deepEqual(await closed, signal === "SIGKILL" ? [null, signal] : [0, null])
    },
  }
}

function http(port: number) {
  const call = (scenario: Scenario, route = "", method = "GET", body?: unknown, signal = AbortSignal.timeout(4_000)) =>
    fetch(`${origin(port)}/v1/sessions/${sessionId(scenario)}${route}`, {
      method, signal, headers: { authorization: `Bearer ${apiToken}`, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  return {
    call,
    put: (scenario: Scenario, pi: boolean) => call(scenario, "", "PUT", {
      profile: "agent_chat", owner, ...(pi ? { engine: PI_ENGINE } : {}),
    }),
    async read(scenario: Scenario) {
      const response = await call(scenario)
      assert.equal(response.status, 200)
      return snapshotSchema.parse(await response.json())
    },
    async send(scenario: Scenario, resumeGrant?: string, resent = false) {
      const response = await call(scenario, "/turns", "POST", {
        messageId, prompt: resent ? "Do not replace the stored prompt" : prompt(scenario),
        credentials: { agentChatToken: resent ? callerToken : agentChatToken, ...(resumeGrant ? { resumeGrant } : {}) },
      })
      assert.equal(response.status, 202)
      return sentSchema.parse(await response.json())
    },
  }
}

async function untilText(api: ReturnType<typeof http>, scenario: Scenario, text: string) {
  const controller = new AbortController()
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5_000)])
  try {
    const response = await api.call(scenario, "/events", "GET", undefined, signal)
    assert.equal(response.status, 200)
    assert.ok(response.body)
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
    let received = ""
    const readUntil = async (marker: string) => {
      while (!received.includes(marker)) {
        const next = await reader.read()
        assert.equal(next.done, false)
        received += next.value
      }
    }
    await readUntil("\n\n")
    assert.ok(received.startsWith("event: ready\ndata: {}\n\n"))
    assert.equal((await api.send(scenario, grant)).state, "accepted")
    await readUntil(JSON.stringify(text))
  } finally {
    controller.abort()
  }
}

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name)
    return entry.isDirectory() ? files(path) : [path]
  })
}

function namesOfLeakedSecrets(bytes: Buffer) {
  return Object.entries(secrets).filter(([, scan]) => scan.found(bytes)).map(([name]) => name)
}

function scan(dir: string) {
  const paths = files(dir)
  for (const path of paths) assert.deepEqual(namesOfLeakedSecrets(readFileSync(path)), [], `credential bytes in ${path}`)
  return paths
}

async function completed(api: ReturnType<typeof http>, scenario: Scenario) {
  return until(`${scenario} to complete`, async () => {
    const view = await api.read(scenario)
    const status = view.turns[0]?.status
    assert.notEqual(status, "failed", view.turns[0]?.error ?? undefined)
    if (status === "completed") return view
  })
}

function assertRecovered(view: z.infer<typeof snapshotSchema>, scenario: "tool" | "stream" | "manual") {
  assert.equal(view.session.engine, PI_ENGINE)
  assert.deepEqual(view.turns, [{ messageId, status: "completed", error: null }])
  assert.deepEqual(view.messages.map(message => [message.messageId, message.role]), [
    [messageId, "user"], [messageId, "assistant"], [messageId, "tool"], [messageId, "assistant"],
  ])
  assert.equal(view.messages[0]?.text, prompt(scenario))
  assert.equal(view.messages[1]?.text, "Checking.")
  assert.equal(view.messages[2]?.callId, `call_${scenario}`)
  assert.equal(view.messages[2]?.isError, scenario !== "stream")
  if (scenario !== "stream") assert.match(String(view.messages[2]?.output), /interrupted/i)
  else assert.equal(view.messages[2]?.output, "Tool finished stream.")
  assert.equal(view.messages[3]?.text, final(scenario))
  assert.equal(view.finalAssistantText, `Checking.\n\n${final(scenario)}`)
}

function interrupted(view: z.infer<typeof snapshotSchema>) {
  assert.deepEqual(view.turns, [{ messageId, status: "interrupted", error: "runner_restarted" }])
}

test("Node recovers killed Pi tool and stream turns automatically and isolates manual and default turns", { timeout: 30_000 }, async t => {
  const dir = directory()
  t.diagnostic(`Node runner artifacts: ${dir}`)
  const { records, toolsCalled, exchanges, connections } = await localServices(t)
  const first = await start(t, dir, resumePort, "first")
  const api = http(resumePort)
  for (const scenario of ["tool", "stream", "manual", "classic"] as const) {
    assert.equal((await api.put(scenario, scenario !== "classic")).status, 201)
  }
  assert.equal((await api.send("tool", grant)).state, "accepted")
  assert.equal((await api.send("manual")).state, "accepted")
  await Promise.all([untilText(api, "stream", "Unfinished stream"), untilText(api, "classic", "Unfinished classic")])
  await until("both blocking MCP calls", () => toolsCalled.includes("tool") && toolsCalled.includes("manual") ? true : undefined)
  for (const scenario of ["tool", "stream", "manual", "classic"] as const) {
    assert.equal((await api.read(scenario)).turns[0]?.status, "running")
  }
  assert.deepEqual(exchanges, [])
  await first.stop("SIGKILL")
  scan(dir)

  const restarted = await start(t, dir, resumePort, "restarted")
  for (const scenario of ["tool", "stream"] as const) {
    assertRecovered(await completed(api, scenario), scenario)
    const trace = await api.call(scenario, `/trace?expectedOwner=${owner}&messageId=${messageId}`)
    assert.equal(trace.status, 200)
    assert.deepEqual(traceSchema.parse(await trace.json()).events.flatMap(({ data }) =>
      data.status ? [[data.status, data.errorCode ?? null]] : []), [
      ["queued", null], ["running", null], ["interrupted", "runner_restarted"], ["running", null], ["completed", null],
    ])
  }
  assert.deepEqual(exchanges.sort((a, b) => a.sessionId.localeCompare(b.sessionId)), [
    { sessionId: sessionId("stream"), messageId }, { sessionId: sessionId("tool"), messageId },
  ])
  assert.ok(connections.includes("renewed"))
  interrupted(await api.read("manual"))
  interrupted(await api.read("classic"))
  assert.equal(records.filter(record => record.scenario === "manual").length, 1)
  assert.equal(records.filter(record => record.scenario === "classic").length, 1)
  assert.equal((await api.send("classic", undefined, true)).state, "already_present")
  const classic = await api.read("classic")
  assert.equal(classic.session.engine, undefined)
  interrupted(classic)
  assert.equal(records.filter(record => record.scenario === "classic").length, 1)
  assert.equal((await api.send("manual", undefined, true)).state, "resumed")
  assertRecovered(await completed(api, "manual"), "manual")
  assert.ok(connections.includes("caller"))
  assert.equal(exchanges.length, 2)
  assert.deepEqual(toolsCalled.toSorted(), ["manual", "stream", "tool"])
  for (const scenario of ["tool", "manual"] as const) {
    const requests = records.filter(record => record.scenario === scenario)
    assert.deepEqual(requests.map(record => record.call), [1, 2])
    assert.equal(requests[1]?.tools.length, 1)
    assert.match(String(requests[1]?.tools[0]), /interrupted/i)
  }
  const streaming = records.filter(record => record.scenario === "stream")
  assert.deepEqual(streaming.map(record => record.call), [1, 2, 3])
  assert.deepEqual(streaming.slice(1).map(record => record.tools), [["Tool finished stream."], ["Tool finished stream."]])
  const liveFiles = scan(dir)
  assert.ok(liveFiles.includes(join(dir, "runner.sqlite-wal")))
  assert.ok(liveFiles.includes(join(dir, "runner.sqlite-shm")))
  assert.equal(liveFiles.filter(path => /\/pi\/.*\.sqlite$/.test(path)).length, 3)
  await restarted.stop("SIGTERM")
  scan(dir)
  assert.ok(readFileSync(join(dir, "runner.sqlite")).includes(prompt("tool")), "known transcript bytes in the scan")
  assert.ok(readFileSync(join(dir, "server-restarted.log")).includes("listening on"), "captured runner output in the scan")
  const control = [modelKey, agentChatToken, renewedToken, callerToken, grant, callbackToken, grantKey, apiToken]
  const hexControl = control.map(value => Buffer.from(value).toString("hex")).join(" ")
  assert.deepEqual(namesOfLeakedSecrets(Buffer.from(control.join(" "))), Object.keys(secrets))
  assert.deepEqual(namesOfLeakedSecrets(Buffer.from(hexControl)), Object.keys(secrets))
})

test("the Node server does not load Pi until the first durable turn", { timeout: 15_000 }, async t => {
  const dir = directory()
  const loadLog = join(dir, "pi-modules.log")
  writeFileSync(loadLog, "")
  const loads = () => readFileSync(loadLog, "utf8")
  const { records } = await localServices(t)
  const server = await start(t, dir, lazyPort, "lazy", loadLog)
  const api = http(lazyPort)
  assert.equal(loads(), "")
  const classic = await api.put("default", false)
  assert.equal(classic.status, 201)
  assert.equal("engine" in await classic.json(), false)
  assert.equal((await api.send("default")).state, "accepted")
  assert.equal((await completed(api, "default")).finalAssistantText, final("default"))
  assert.equal(loads(), "")
  assert.ok(!readdirSync(dir).includes("pi"))

  const durable = await api.put("lazy", true)
  assert.equal(durable.status, 201)
  assert.equal((await api.read("lazy")).session.engine, PI_ENGINE)
  assert.equal(loads(), "")
  assert.equal((await api.send("lazy")).state, "accepted")
  assert.equal((await completed(api, "lazy")).finalAssistantText, final("lazy"))
  assert.match(loads(), /\/engine-[A-Z0-9]+\.js/)
  assert.match(loads(), /\/node-host-[A-Z0-9]+\.js/)
  assert.match(loads(), /\/@earendil-works\/pi-durable\//)
  assert.deepEqual(records.map(({ scenario }) => scenario), ["default", "lazy"])
  await server.stop("SIGTERM")
  assert.equal(readdirSync(join(dir, "pi")).filter(path => path.endsWith(".sqlite")).length, 1)
})
