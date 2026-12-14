import assert from "node:assert/strict"
import { execFileSync, spawn, type ChildProcess } from "node:child_process"
import { randomBytes } from "node:crypto"
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { createServer, type ServerResponse } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { parseArgs } from "node:util"
import { gzipSync } from "node:zlib"
import { getRequestListener } from "@hono/node-server"
import { createMcpHandler, Server } from "@modelcontextprotocol/server"
import { z } from "zod"
import { piTablePrefix } from "../src/worker/pi-host.js"

const runtime = parseArgs({ options: { runtime: { type: "string" } } }).values.runtime
assert.ok(runtime === "wrangler" || runtime === "celld", "usage: pi-cell-e2e.ts --runtime wrangler|celld")
const runner = join(import.meta.dirname, "..")
const tmp = join(tmpdir(), "opencode", "headless-runner")
const root = join(tmp, "pi-cell-e2e")
mkdirSync(root, { recursive: true })
const output = mkdtempSync(join(root, `${runtime}-`))
const project = join(output, "project")
const runtimeLog = join(output, "runtime.log")
const port = z.coerce.number().int().min(1024).max(65531).parse(process.env.PI_CELL_PORT_BASE ?? (runtime === "wrangler" ? 44510 : 44520))
const origin = `http://127.0.0.1:${port}`
const mockOrigin = `http://127.0.0.1:${port + 1}`
const apiToken = `test_api_${randomBytes(24).toString("hex")}`
const callbackToken = `test_den_${randomBytes(24).toString("hex")}`
const grantKey = `test_key_${randomBytes(24).toString("hex")}`
const agentChatToken = "test-agent-chat-token"
const refreshedToken = "test-refreshed-mcp-token"
const modelKey = "test-model-key"
const owner = "test-org/member"
const testHeader = "x-pi-test-inspect"
const ownerHeader = "x-openwork-headless-owner"
const toolName = "search_capabilities"
const PARTIAL_PERSISTENCE_SETTLE_MS = 350
const grants = new Map<string, string>()
const exchanges: Array<{ sessionId: string; messageId: string; generation: number }> = []
const calls = new Map<string, number>()
const modelVisits: Array<{ label: string; generation: number; output?: string }> = []
const finals = new Set<string>()
const heldTools = new Map<string, () => void>()
const errors: string[] = []
let heldModel: ServerResponse | undefined
let child: ChildProcess | undefined
let generation = 0
let cellRequests = 0

function print(line: string) {
  process.stdout.write(`${line}\n`)
  appendFileSync(join(output, "driver.log"), `${line}\n`)
}

function patchWranglerMcpRedirect(path: string) {
  const source = readFileSync(path, "utf8")
  const scopedRedirect = /(function agentChatMcpConnector\([^)]*\)\s*\{\s*return remoteMcpConnector\(\{[^{}]*?\bredirect:\s*)"error"/g
  assert.equal([...source.matchAll(scopedRedirect)].length, 1, "expected exactly one agent-chat MCP redirect setting in the Wrangler test bundle")
  writeFileSync(path, source.replace(scopedRedirect, '$1"manual"'))
  print('NOTE Wrangler uses a test-only bundle patch because workerd rejects redirect: "error"; unpatched default-engine agent chat fails the same way. Product source and the celld bundle are unchanged.')
}

function patchWranglerBuiltinRequire(path: string) {
  const source = readFileSync(path, "utf8")
  assert.ok(source.includes("Dynamic require of"), "expected the esbuild require shim in the Wrangler test bundle")
  writeFileSync(path, `import { createRequire as testCreateRequire } from "node:module"\nglobalThis.require = testCreateRequire("/")\n${source}`)
  print('NOTE Wrangler uses a second test-only bundle patch: a require for Node built-ins. Without it the runner bundle from dev fails at start-up on workerd with Dynamic require of "node:net" (axios HTTP adapter). Product source and the celld bundle are unchanged.')
}

function bundle() {
  const settings = {
    HEADLESS_API_TOKEN: apiToken, HEADLESS_FILES: "off",
    HEADLESS_MCP_URL: `${mockOrigin}/mcp/agent`,
    HEADLESS_DEN_API_URL: mockOrigin, HEADLESS_DEN_CALLBACK_TOKEN: callbackToken, HEADLESS_GRANT_KEY: grantKey,
    HEADLESS_MODEL_PROTOCOL: "openai", HEADLESS_MODEL_BASE_URL: `${mockOrigin}/v1`, HEADLESS_MODEL: "test-model", HEADLESS_MODEL_API_KEY: modelKey,
  }
  const vars = join(output, "vars.json")
  writeFileSync(vars, JSON.stringify(settings), { mode: 0o600 })
  execFileSync("pnpm", ["exec", "tsx", "scripts/celld-bundle.ts", project, vars], { cwd: runner, stdio: "inherit" })
  const bundle = readFileSync(join(project, "index.js"))
  print(`cell bundle raw=${bundle.length} gzip=${gzipSync(bundle).length}`)
  const source = bundle.toString()
  for (const name of ["engine", "pi_host", "harness", "models", "compaction", "cloudflare"]) {
    assert.ok(source.includes(`var init_${name} = __esm(`), `${name} has a lazy initializer`)
    assert.ok(!source.includes(`\ninit_${name}()`), `${name} is not initialized at the top level`)
  }
  assert.match(source, /\.then\(\(\) => \(init_engine\(\), engine_exports\)\)/)
  assert.match(source, /\.then\(\(\) => \(init_pi_host\(\), pi_host_exports\)\)/)
  print("bundle check: engine and cell storage are initialized only by dynamic import")
  if (runtime === "wrangler") {
    patchWranglerMcpRedirect(join(project, "index.js"))
    patchWranglerBuiltinRequire(join(project, "index.js"))
  }
  const config = JSON.parse(readFileSync(join(project, "wrangler.json"), "utf8"))
  writeFileSync(join(project, "wrangler.json"), JSON.stringify({ ...config, vars: undefined, main: "test-entry.js" }), { mode: 0o600 })
  writeFileSync(join(project, ".dev.vars"), Object.entries(settings).map(([key, value]) => `${key}=${value}`).join("\n"), { mode: 0o600 })
  writeFileSync(join(project, "test-entry.js"), `
import app, { HeadlessCell as ProductCell } from "./index.js"
function withOverrides(target, overrides) {
  return new Proxy(target, { get(target, name) {
    if (Object.hasOwn(overrides, name)) return overrides[name]
    const value = Reflect.get(target, name, target)
    return typeof value === "function" ? value.bind(target) : value
  } })
}
export class HeadlessCell extends ProductCell {
  constructor(ctx, env) {
    const fault = { armed: false, alarmClears: 0 }
    const storage = withOverrides(ctx.storage, {
      deleteAlarm: () => { fault.alarmClears += 1; return ctx.storage.deleteAlarm() },
      transaction: callback => ctx.storage.transaction(async (...args) => {
        const reject = fault.armed
        fault.armed = false
        const result = await callback(...args)
        if (reject) throw new Error("test_injected_pi_transaction_failure")
        return result
      }),
    })
    super(withOverrides(ctx, { storage, abort(reason) {
      const abort = ctx.abort.bind(ctx)
      console.info("test cell abort " + reason)
      return abort(reason)
    } }), env)
    this.testStorage = ctx.storage
    this.testFault = fault
    this.testInstance = crypto.randomUUID()
  }
  async fetch(request) {
    if (!request.headers.has(${JSON.stringify(testHeader)})) return super.fetch(request)
    if (new URL(request.url).pathname === "/__pi-test/fail-next-transaction") {
      this.testFault.armed = true
      return new Response(null, { status: 204 })
    }
    const objects = this.testStorage.sql.exec("SELECT type, name, tbl_name FROM sqlite_master WHERE type IN ('table','index') ORDER BY name").toArray()
    return Response.json({ objects, alarm: await this.testStorage.getAlarm(), instance: this.testInstance, piLoaded: Boolean(this.piStorageQueue), alarmClears: this.testFault.alarmClears })
  }
}
export default {
  fetch(request, env, ctx) {
    const url = new URL(request.url)
    if (url.pathname !== "/__pi-test/inspect" && url.pathname !== "/__pi-test/fail-next-transaction") return app.fetch(request, env, ctx)
    if (request.headers.get("authorization") !== "Bearer " + env.HEADLESS_API_TOKEN) return new Response(null, { status: 401 })
    const name = url.searchParams.get("name")
    const cell = env.HEADLESS_CELL.get(env.HEADLESS_CELL.idFromName(name))
    return cell.fetch(new Request(request.url, { headers: { ${JSON.stringify(testHeader)}: "1" } }))
  },
}
`)
}

const toolLabel = z.object({ label: z.string() })
const mcp = createMcpHandler(() => {
  const server = new Server({ name: "test-gateway", version: "1" }, { capabilities: { tools: {} } })
  server.setRequestHandler("tools/list", async () => ({ tools: [{ name: toolName, inputSchema: { type: "object", properties: { label: { type: "string" } }, required: ["label"] } }] }))
  server.setRequestHandler("tools/call", async ({ params }) => {
    assert.equal(params.name, toolName)
    const { label } = toolLabel.parse(params.arguments)
    calls.set(label, (calls.get(label) ?? 0) + 1)
    if (label === "tool" || label === "first" || label === "reset") {
      await new Promise<void>(resolve => heldTools.set(label, resolve))
      heldTools.delete(label)
    }
    return { content: [{ type: "text", text: `Tool result for ${label}` }] }
  })
  return server
}, { legacy: "stateless" })
const handleMcp = getRequestListener(async (request) => {
  const auth = request.headers.get("authorization")
  assert.ok(auth === `Bearer ${agentChatToken}` || auth === `Bearer ${refreshedToken}`, "mock MCP auth mismatch")
  return mcp.fetch(request)
})

function chunk(response: ServerResponse, delta: object, finish: string | null = null) {
  response.write(`data: ${JSON.stringify({ id: "chat_mock", model: "test-model", choices: [{ index: 0, delta, finish_reason: finish }], ...(finish ? { usage: { prompt_tokens: 15, completion_tokens: 10 } } : {}) })}\n\n`)
}

const mock = createServer(async (request, response) => {
  if (request.url === "/mcp/agent-chat") return handleMcp(request, response)
  try {
    const parts: Buffer[] = []
    for await (const chunk of request) parts.push(Buffer.from(chunk))
    const body: unknown = JSON.parse(Buffer.concat(parts).toString())
    if (request.url === "/v1/headless/resume-token") {
      assert.ok(request.headers.authorization === `Bearer ${callbackToken}`, "mock Den auth mismatch")
      const { sessionId, messageId, grant } = z.object({ sessionId: z.string(), messageId: z.string(), grant: z.string() }).parse(body)
      assert.ok(grants.get(sessionId) === grant, "resume grant mismatch")
      exchanges.push({ sessionId, messageId, generation })
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ mcpToken: refreshedToken, readOnly: false, expiresAt: new Date(Date.now() + 3600_000).toISOString() }))
      return
    }
    if (request.url === "/v1/internal/headless/index") {
      const { updates } = z.object({ updates: z.array(z.object({ sessionId: z.string(), version: z.number() })) }).parse(body)
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ results: updates.map(update => ({ ...update, status: "ok" })) }))
      return
    }
    assert.equal(request.url, "/v1/chat/completions")
    assert.ok(request.headers.authorization === `Bearer ${modelKey}`, "mock model auth mismatch")
    const { messages } = z.object({ messages: z.array(z.object({ role: z.string(), content: z.unknown() })) }).parse(body)
    const prompt = messages.findLastIndex(message => message.role === "user")
    const label = /\[case:([a-z-]+)\]/.exec(JSON.stringify(messages[prompt]?.content))?.[1]
    assert.ok(label, "mock model prompt must specify a case")
    const output = messages.slice(prompt + 1).find(message => message.role === "tool")?.content
    const previous = modelVisits.filter(visit => visit.label === label)
    modelVisits.push({ label, generation, ...(output === undefined ? {} : { output: JSON.stringify(output) }) })
    if (label === "sleep" && previous.length < 3) {
      response.writeHead(503, { "content-type": "application/json", "Retry-After": "0" }).end(JSON.stringify({ error: { message: "service busy" } }))
      return
    }
    response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
    if (label === "stream" && !previous.length) {
      chunk(response, { role: "assistant", content: "Partial before crash." })
      heldModel = response
      return
    }
    if ((label === "tool" || label === "first" || label === "reset") && output === undefined) {
      chunk(response, { role: "assistant", tool_calls: [{ index: 0, id: `call_${label}`, type: "function", function: { name: toolName, arguments: JSON.stringify({ label }) } }] })
      chunk(response, {}, "tool_calls")
      response.end("data: [DONE]\n\n")
      return
    }
    chunk(response, { role: "assistant", content: `Answer ${label}.` })
    chunk(response, {}, "stop")
    response.end("data: [DONE]\n\n", () => { finals.add(label) })
  } catch (error) {
    errors.push(error instanceof Error ? error.message : "mock failed")
    if (!response.headersSent) response.writeHead(500)
    response.end()
  }
})

async function eventually<T>(what: string, check: () => T | Promise<T>, ms = 20_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms
  for (;;) {
    const result = await check()
    if (result) return result
    assert.ok(Date.now() < end, `timed out waiting for ${what}`)
    await sleep(35)
  }
}

async function start() {
  generation++
  const binary = runtime === "celld" ? process.env.CELLD_BIN ?? "celld" : join(runner, "node_modules/.bin/wrangler")
  const args = runtime === "celld"
    ? ["dev", ".", "--host", "127.0.0.1", "--port", String(port), "--no-watch", "--logs"]
    : ["dev", "--config", "wrangler.json", "--local", "--ip", "127.0.0.1", "--port", String(port), "--inspector-ip", "127.0.0.1", "--inspector-port", String(port + 2), "--persist-to", join(output, "state"), "--show-interactive-dev-session=false"]
  const spawned = spawn(binary, args, { cwd: project, detached: true, stdio: ["ignore", "pipe", "pipe"], env: {
    PATH: process.env.PATH, HOME: process.env.HOME, CI: "1", TMPDIR: output, XDG_CONFIG_HOME: output, XDG_CACHE_HOME: output,
    WRANGLER_LOG_PATH: join(output, "wrangler-debug.log"), WRANGLER_HIDE_BANNER: "true", WRANGLER_SEND_METRICS: "false", CLOUDFLARE_INCLUDE_PROCESS_ENV: "false",
    npm_config_registry: `http://127.0.0.1:${port + 4}/`,
    CELLD_ESBUILD: join(runner, "node_modules/.bin/esbuild"), CELLD_INTERNAL_ADDR: `127.0.0.1:${port + 3}`, CELLD_WAKER_TICK_MS: "250", CELLD_IDLE_EVICT_S: "2",
  } })
  child = spawned
  let spawnError: Error | undefined
  spawned.once("error", error => { spawnError = error })
  appendFileSync(runtimeLog, `\n=== generation ${generation}, PID ${spawned.pid} ===\n`)
  spawned.stdout.on("data", chunk => appendFileSync(runtimeLog, chunk))
  spawned.stderr.on("data", chunk => appendFileSync(runtimeLog, chunk))
  print(`start ${runtime} generation=${generation} pid=${spawned.pid}`)
  await eventually("runtime health", async () => {
    if (spawnError) throw spawnError
    assert.ok(spawned.exitCode === null && spawned.signalCode === null, `runtime exited; see ${runtimeLog}`)
    return fetch(`${origin}/health`, { signal: AbortSignal.timeout(500) }).then(response => response.ok, () => false)
  }, 30_000)
}

function processes() {
  return execFileSync("ps", ["-axo", "pid=,ppid=,pgid=,state="], { encoding: "utf8" }).trim().split("\n")
    .map(line => line.trim().split(/\s+/)).filter(([, , , state]) => !state.startsWith("Z"))
    .map(([p, parent, group]) => ({ pid: Number(p), parent: Number(parent), group: Number(group) }))
}

function runtimePids(pid: number) {
  const tree = processes()
  const members = new Set([pid])
  for (let size = 0; size !== members.size;) {
    size = members.size
    for (const entry of tree) if (entry.group === pid || members.has(entry.parent)) members.add(entry.pid)
  }
  return tree.filter(entry => members.has(entry.pid)).map(entry => entry.pid)
}

function kill(pid: number, signal: NodeJS.Signals) {
  try { process.kill(pid, signal) } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error
  }
}

async function stop(signal: "SIGTERM" | "SIGKILL") {
  const pid = child?.pid
  child = undefined
  if (pid === undefined) return
  const pids = runtimePids(pid)
  const remaining = () => processes().filter(entry => pids.includes(entry.pid)).map(entry => entry.pid)
  for (const member of pids) kill(member, signal)
  try {
    await eventually("runtime tree to stop", () => !remaining().length, 5_000)
  } catch {
    for (const member of remaining()) kill(member, "SIGKILL")
    await eventually("runtime tree to stop after SIGKILL", () => !remaining().length, 5_000)
  }
  print(`stop ${signal} generation=${generation} PIDs=${pids.join(",")} live-tree-members=0`)
}

async function restart() {
  await stop("SIGKILL")
  for (const release of heldTools.values()) release()
  heldModel?.destroy()
  heldModel = undefined
  await start()
}

const sessionSchema = z.object({ engine: z.string().optional() })
const viewSchema = z.object({
  session: sessionSchema, finalAssistantText: z.string(),
  turns: z.array(z.object({ messageId: z.string(), status: z.string(), error: z.string().nullable() })),
  messages: z.array(z.object({ role: z.string(), messageId: z.string(), text: z.string().optional(), output: z.string().optional(), toolCalls: z.array(z.object({ name: z.string() })).optional() })),
})
const inspectSchema = z.object({ piLoaded: z.boolean(), alarmClears: z.number(), alarm: z.number().nullable(), instance: z.string(), objects: z.array(z.object({ type: z.string(), name: z.string(), tbl_name: z.string() })) })
const dedicated = () => `hs_c_${randomBytes(16).toString("hex")}`
const legacy = () => `hs_pi_${randomBytes(12).toString("hex")}`
const sessionPath = (id: string) => `/v1/sessions/${id}`
const cellName = (id: string) => id.startsWith("hs_c_") ? `session:${id}` : `owner:${owner}`
const expectStatus = async (response: Response, expected: number) => {
  if (response.status === expected) return response
  throw new Error(`expected HTTP ${expected}; got ${response.status}: ${(await response.text()).slice(0, 500)}`)
}

function api(path: string, method = "GET", data?: object) {
  cellRequests++
  return fetch(`${origin}${path}`, { method, headers: { authorization: `Bearer ${apiToken}`, [ownerHeader]: owner, ...(data ? { "content-type": "application/json" } : {}) }, ...(data ? { body: JSON.stringify(data) } : {}), signal: AbortSignal.timeout(10_000) })
}
async function create(id: string, pi = true) {
  const response = await expectStatus(await api(sessionPath(id), "PUT", { title: "Test chat", profile: "agent_chat", owner, ...(pi ? { engine: "pi-durable" } : {}) }), 201)
  assert.equal(sessionSchema.parse(await response.json()).engine, pi ? "pi-durable" : undefined)
}
async function send(id: string, label: string, withGrant = false) {
  const resumeGrant = withGrant ? `hrg_${randomBytes(32).toString("base64url")}` : undefined
  if (resumeGrant) grants.set(id, resumeGrant)
  const response = await expectStatus(await api(`${sessionPath(id)}/turns`, "POST", { messageId: `msg_${label}`, prompt: `[case:${label}]`, credentials: { agentChatToken, ...(resumeGrant ? { resumeGrant } : {}) } }), 202)
  const text = await response.text()
  assert.ok(!text.includes(agentChatToken) && (!resumeGrant || !text.includes(resumeGrant)), "turn response exposed credentials")
}
async function view(id: string) {
  return viewSchema.parse(await (await expectStatus(await api(`${sessionPath(id)}?outputs=full`), 200)).json())
}
async function completed(id: string, label: string) {
  return eventually(`${label} to complete`, async () => {
    const state = await view(id)
    const turn = state.turns.find(turn => turn.messageId === `msg_${label}`)
    if (turn?.status === "failed" || turn?.status === "aborted") throw new Error(`${label}: ${turn.status} ${turn.error}`)
    return turn?.status === "completed" ? state : null
  })
}
function testRequest(id: string, path: "inspect" | "fail-next-transaction") {
  return fetch(`${origin}/__pi-test/${path}?name=${encodeURIComponent(cellName(id))}`, { headers: { authorization: `Bearer ${apiToken}` }, signal: AbortSignal.timeout(5_000) })
}
async function inspect(id: string) {
  return inspectSchema.parse(await (await expectStatus(await testRequest(id, "inspect"), 200)).json())
}
const piObjects = (state: z.infer<typeof inspectSchema>, id: string) => state.objects.filter(object => object.tbl_name.startsWith(piTablePrefix(id)))
async function idle(id: string) {
  return eventually("no idle alarm", async () => {
    const state = await inspect(id)
    return state.alarm === null ? state : null
  })
}

const failures: string[] = []
async function step(label: string, run: () => Promise<string>): Promise<boolean> {
  try { print(`PASS ${label}: ${await run()}`); return true }
  catch (error) {
    failures.push(label)
    print(`FAIL ${label}: ${String(error).replaceAll("\n", " ")}`)
    return false
  }
}

async function main() {
  print(`logs: ${output}`)
  if (!await step("runtime startup", async () => {
    bundle()
    await new Promise<void>((resolve, reject) => { mock.once("error", reject); mock.listen(port + 1, "127.0.0.1", resolve) })
    await start()
    return `${runtime} listening on localhost`
  })) return

  const normal = dedicated()
  await step("Pi turn, tool transcript, heartbeat, and ordered follow-up", async () => {
    await create(normal)
    assert.equal((await idle(normal)).piLoaded, false)
    await send(normal, "first")
    assert.equal((await inspect(normal)).piLoaded, true)
    await eventually("held first tool", () => heldTools.has("first"))
    const alarm = (await inspect(normal)).alarm
    assert.ok(alarm !== null && alarm > Date.now() && alarm <= Date.now() + 10_500, "heartbeat must be armed during the tool call")
    await send(normal, "follow-up")
    assert.equal((await view(normal)).turns.find(turn => turn.messageId === "msg_follow-up")?.status, "queued")
    assert.ok(!modelVisits.some(call => call.label === "follow-up"), "the tool is still held")
    heldTools.get("first")?.()
    const state = await completed(normal, "follow-up")
    assert.deepEqual(state.turns.map(turn => turn.status), ["completed", "completed"])
    assert.equal(state.finalAssistantText, "Answer follow-up.")
    const messages = state.messages.filter(message => message.messageId === "msg_first")
    assert.deepEqual(messages.map(message => message.role), ["user", "assistant", "tool", "assistant"])
    assert.equal(messages[1]?.toolCalls?.[0]?.name, toolName)
    assert.equal(messages[2]?.output, "Tool result for first")
    assert.equal(messages[3]?.text, "Answer first.")
    assert.equal(calls.get("first"), 1)
    return "armed heartbeat; first user → tool call → result → answer; next turn had its own answer"
  })
  await step("default-engine agent_chat", async () => {
    const id = dedicated()
    await create(id, false)
    await send(id, "default")
    const result = await completed(id, "default")
    assert.equal(result.session.engine, undefined)
    assert.equal(result.finalAssistantText, "Answer default.")
    const cold = await inspect(id)
    assert.equal(cold.piLoaded, false)
    assert.equal(cold.alarmClears, 0)
    assert.deepEqual(cold.objects.filter(object => object.name.startsWith("pi_")), [])
    return "completed in another cell with no Pi evaluation, tables or alarm clearing"
  })
  await step("Pi deadline", async () => {
    const id = dedicated()
    await create(id)
    await send(id, "sleep")
    await eventually("initial retryable model response", () => modelVisits.some(visit => visit.label === "sleep"))
    const deadline = await eventually("Pi retry alarm earlier than a heartbeat", async () => {
      const state = await inspect(id)
      return state.alarm !== null && state.alarm <= Date.now() + 3_000 && !finals.has("sleep") ? state.alarm : null
    }, 6_000)
    const requests = cellRequests
    await eventually("the alarm to drive the retry model call", () => finals.has("sleep"))
    assert.equal(cellRequests, requests)
    assert.equal((await completed(id, "sleep")).finalAssistantText, "Answer sleep.")
    await idle(id)
    return `short retry deadline ${deadline}; retry completed without a new API request; alarm cleared`
  })

  for (const label of ["tool", "stream"] as const) {
    await step(`SIGKILL mid-${label}, self-wake without a request`, async () => {
      const id = dedicated()
      await create(id)
      await send(id, label, true)
      await eventually(`held ${label}`, () => label === "tool" ? heldTools.has(label) : Boolean(heldModel))
      if (label === "stream") {
        await sleep(PARTIAL_PERSISTENCE_SETTLE_MS)
        assert.ok(heldModel && !heldModel.destroyed && !heldModel.writableEnded)
      }
      assert.ok((await inspect(id)).alarm !== null, "recovery alarm missing before SIGKILL")
      assert.ok(!finals.has(label))
      const requests = cellRequests
      await restart()
      await eventually(`${label} recovery model response without a session request`, () => finals.has(label), 60_000)
      assert.equal(cellRequests, requests)
      assert.deepEqual(exchanges.filter(exchange => exchange.sessionId === id), [{ sessionId: id, messageId: `msg_${label}`, generation }])
      const seen = modelVisits.filter(visit => visit.label === label)
      assert.deepEqual(seen.map(visit => visit.generation), [generation - 1, generation])
      if (label === "tool") {
        assert.equal(calls.get(label), 1)
        assert.match(seen[1]?.output ?? "", /interrupt/i)
      }
      const result = await completed(id, label)
      assert.equal(result.finalAssistantText, `Answer ${label}.`)
      await idle(id)
      return `no caller request before model response; one Den grant exchange${label === "tool" ? "; one tool call; model saw interrupted result" : ""}; completed and alarm cleared`
    })
  }

  await step("failed Pi transaction resets the cell and reprojects once", async () => {
    const id = dedicated()
    await create(id)
    await send(id, "reset", true)
    await eventually("tool held for failed Pi transaction", () => heldTools.has("reset"))
    const before = await inspect(id)
    assert.ok(before.alarm !== null, "reset needs a persisted recovery alarm")
    const releaseTool = heldTools.get("reset")
    assert.ok(releaseTool)
    await expectStatus(await testRequest(id, "fail-next-transaction"), 204)
    const requests = cellRequests
    releaseTool()
    await eventually("final model response after cell reset, without a session request", () => finals.has("reset"), 60_000)
    assert.equal(cellRequests, requests)
    assert.notEqual((await inspect(id)).instance, before.instance, "the same runtime must construct a fresh cell")
    assert.equal(readFileSync(runtimeLog, "utf8").match(/test cell abort headless_pi_storage_failed/g)?.length, 1)
    assert.deepEqual(exchanges.filter(exchange => exchange.sessionId === id), [{ sessionId: id, messageId: "msg_reset", generation }])
    const modelAfterReset = modelVisits.filter(visit => visit.label === "reset").at(-1)
    assert.match(modelAfterReset?.output ?? "", /interrupt/i)
    assert.equal(calls.get("reset"), 1)
    const result = await completed(id, "reset")
    assert.equal(result.turns.length, 1)
    assert.deepEqual(result.messages.map(message => message.role), ["user", "assistant", "tool", "assistant"])
    assert.equal(result.finalAssistantText, "Answer reset.")
    await idle(id)
    return "one rejected storage transaction; a fresh cell completed via alarm and Den grant without a new API request, with one tool call and no duplicate messages"
  })

  await step("idle alarm and residency", async () => {
    const id = dedicated()
    await create(id)
    await send(id, "idle")
    await completed(id, "idle")
    const { instance } = await idle(id)
    if (runtime === "celld") {
      const { ids } = z.object({ ids: z.record(z.string(), z.string()) }).parse(await (await api("/v1/cells/ids", "POST", { names: [cellName(id)] })).json())
      const key = ids[cellName(id)]
      assert.ok(key)
      const address = [...readFileSync(runtimeLog, "utf8").matchAll(/celld internal listening on (127\.0\.0\.1:\d+)/g)].at(-1)?.[1]
      assert.ok(address)
      const resident = async () => {
        const state = await (await fetch(`http://${address}/state`, { signal: AbortSignal.timeout(5_000) })).json()
        const { deployment } = z.object({ deployment: z.object({ cells: z.record(z.string(), z.number()) }) }).parse(state)
        const normalized = Object.keys(deployment.cells)
        return normalized.some(name => name === key || name === `HeadlessCell:${key}`)
      }
      assert.ok(await resident(), "the just-inspected cell must be present in celld /state")
      await eventually("cell eviction in celld /state", async () => !await resident(), 30_000)
      assert.notEqual((await inspect(id)).instance, instance, "an evicted cell gets a new instance")
      return "sandbox inspection alarm=null; celld /state showed eviction and next access constructed a new instance"
    }
    return "sandbox inspection alarm=null (wrangler does not expose resident cells)"
  })

  await step("delete session cell", async () => {
    const id = dedicated()
    await create(id)
    await send(id, "delete")
    await completed(id, "delete")
    assert.ok(piObjects(await inspect(id), id).some(object => object.type === "index"))
    await expectStatus(await api(sessionPath(id), "DELETE"), 204)
    await expectStatus(await api(sessionPath(id)), 404)
    assert.deepEqual(piObjects(await idle(id), id), [])
    return "HTTP 404 and no Pi tables or indexes; the cell's ownership metadata stays"
  })

  await step("two legacy Pi sessions share an owner cell without sharing storage", async () => {
    const first = legacy(), second = legacy()
    await create(first)
    await create(second)
    await send(first, "owner-first")
    await send(second, "owner-second")
    assert.equal((await completed(first, "owner-first")).finalAssistantText, "Answer owner-first.")
    assert.equal((await completed(second, "owner-second")).finalAssistantText, "Answer owner-second.")
    const both = await inspect(first)
    const retained = piObjects(both, second)
    assert.ok(piObjects(both, first).length > 0 && retained.length > 0)
    await expectStatus(await api("/v1/owner/split", "POST", {}), 409)
    await expectStatus(await api(sessionPath(first), "DELETE"), 204)
    await expectStatus(await api(sessionPath(first)), 404)
    const after = await inspect(second)
    assert.deepEqual(piObjects(after, first), [])
    assert.deepEqual(piObjects(after, second), retained)
    await send(second, "owner-again")
    const survivor = await completed(second, "owner-again")
    assert.equal(survivor.finalAssistantText, "Answer owner-again.")
    assert.equal(survivor.turns.length, 2)
    return "both prefixes existed, only the deleted prefix disappeared, survivor answered another turn"
  })
  await step("mock assertions and credentials", async () => {
    assert.deepEqual(errors, [])
    const log = readFileSync(runtimeLog, "utf8")
    for (const value of [apiToken, callbackToken, grantKey, agentChatToken, refreshedToken, modelKey, ...grants.values()]) assert.ok(!log.includes(value), "credential in runtime log")
    return "no mock errors and no fake credentials in runtime logs"
  })
}

for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => {
  void stop("SIGKILL").finally(() => process.exit(signal === "SIGTERM" ? 143 : 130))
})
try {
  await main()
} finally {
  await stop("SIGTERM")
  for (const release of heldTools.values()) release()
  await mcp.close()
  mock.closeAllConnections()
  await new Promise<void>(resolve => mock.close(() => resolve()))
  print(`result=${failures.length ? "FAIL" : "PASS"} logs=${output}`)
}
if (failures.length) process.exitCode = 1
