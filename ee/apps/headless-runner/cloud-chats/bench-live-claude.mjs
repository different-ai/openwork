import { spawn } from "node:child_process"
import { readFileSync } from "node:fs"
import { createHash, randomBytes } from "node:crypto"
import { once } from "node:events"
import { copyFile, mkdir, mkdtemp, rm } from "node:fs/promises"
import { createServer } from "node:http"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { setTimeout as delay } from "node:timers/promises"
import { fileURLToPath } from "node:url"
import { renderConfig } from "../../../packages/cell-host/src/workerd-config.mjs"
import { binary, run, writeConfig } from "../../../packages/cell-host/src/workerd-process.mjs"

const prompts = [
  "First reason through this check: find the smallest positive multiple of 7 that leaves a remainder of 2 when divided by 5 and a remainder of 4 when divided by 9. Then call cloud_skill_list exactly once without a query. Add the number of skills returned to your result and give the sum in one sentence.",
  "What was the Library count? Answer briefly and do not call a tool.",
  "Before using a tool, work out which integers from 100 to 140 are divisible by 4 or 6 but not both. Then call cloud_skill_list exactly once without a query and add its current skill count to the number of qualifying integers. Report the sum in one sentence.",
]
const contexts = ["Fixture workspace note: first review.", "Fixture workspace note: follow-up review.", "Fixture workspace note: final review."]
const serverContext = "This is a disposable Cloud chat for checking the Library."
const expectedCalls = [1, 0, 1]
const prefix = "/v1/internal/cloud-chats"
const token = () => randomBytes(32).toString("hex")
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex")
const signed = part => (part.type === "thinking" && typeof part.signature === "string" && part.signature) ||
  (part.type === "redacted_thinking" && typeof part.data === "string" && part.data)
const turns = prompts.map((text, index) => ({ text, context: contexts[index], requests: [], calls: 0 }))
const args = process.argv.slice(2)
const agentManifest = process.env.LIVE_CLAUDE_MANIFEST
  ? JSON.parse(readFileSync(process.env.LIVE_CLAUDE_MANIFEST, "utf8"))
  : { version: `sha256:${"0".repeat(64)}`, tools: [] }
const unstableSystem = args.includes("--unstable-system")
let selectedModel
let diagnosticStarted = false

class BenchError extends Error {}
class DiscoveryError extends BenchError {}
class NoReplayError extends BenchError {}

function systemStable() {
  const requested = turns.filter(turn => turn.requests.length > 0)
  const requests = requested.flatMap(turn => turn.requests)
  return requested.length >= 2 && requests.every(item => item.stableContext && item.system === requests[0].system)
}

function systemChanged() {
  const samples = turns.map(turn => turn.requests.find(item => item.injectedClock)?.system).filter(Boolean)
  return samples.length >= 2 && new Set(samples).size === samples.length
}

function rejected(item) {
  return item.status >= 400 && item.status < 500
}

function reproduced() {
  const prior = new Map()
  for (const turn of turns) {
    if (turn.requests.some(item => item.injectedClock && rejected(item) &&
        item.toolThinking?.some(block => prior.has(block) && prior.get(block) !== item.system))) return true
    for (const item of turn.requests) {
      if (item.injectedClock) for (const block of item.toolThinking) {
        if (!prior.has(block)) prior.set(block, item.system)
      }
    }
  }
  return false
}

function replayExercised() {
  const [initial, followUp] = turns
  if (!initial.requests.some(item => item.toolUse && item.signedThinking)) return false
  const sentAfterTool = new Set(initial.requests.flatMap(item => item.toolThinking ?? []))
  return followUp.requests.some(item => item.toolThinking?.some(block => sentAfterTool.has(block)))
}

const anthropicBase = "https://api.anthropic.com/v1"
const anthropicVersion = "2023-06-01"
const catalogId = /^[a-z0-9_][a-z0-9_.+:/-]{0,239}$/i

async function discoverModel(key, secrets, catalogThinkingBlockBinding) {
  const url = new URL(`${anthropicBase}/models`)
  url.searchParams.set("limit", "100")
  const pages = new Set()
  let fallback
  const signal = AbortSignal.timeout(30_000)
  for (;;) {
    const response = await fetch(url, { headers: { "x-api-key": key, "anthropic-version": anthropicVersion },
      redirect: "manual", signal }).catch(() => null)
    if (!response) throw new DiscoveryError("Anthropic model listing failed before an HTTP response.")
    const payload = await response.json().catch(() => null)
    if (!response.ok) {
      const { type, message } = diagnostic(payload?.error, secrets)
      throw new DiscoveryError(`Anthropic model listing failed (HTTP ${response.status}): ${type}: ${message}`)
    }
    if (!Array.isArray(payload?.data)) throw new DiscoveryError(`Anthropic model listing returned an invalid reply (HTTP ${response.status}).`)
    for (const model of payload.data) {
      const id = model?.id
      if (typeof id !== "string" || !/^claude-/i.test(id) || !catalogId.test(id) || secrets.some(secret => id.includes(secret))) continue
      fallback ??= id
      if (catalogThinkingBlockBinding({}, "anthropic", id) === true) return id
    }
    if (!payload.has_more) {
      if (fallback) return fallback
      throw new DiscoveryError(`Anthropic returned no Claude models (HTTP ${response.status}).`)
    }
    if (typeof payload.last_id !== "string" || !payload.last_id || pages.has(payload.last_id)) {
      throw new DiscoveryError(`Anthropic returned an invalid model page cursor (HTTP ${response.status}).`)
    }
    pages.add(payload.last_id)
    url.searchParams.set("after_id", payload.last_id)
  }
}

async function configuration(env, withoutBinding) {
  const explicitModel = env.LIVE_CLAUDE_MODEL?.trim() || undefined
  const gatewayKey = env.OPENWORK_API_KEY?.trim()
  const gatewayBase = env.OPENWORK_INFERENCE_BASE_URL?.trim()
  const directKey = env.ANTHROPIC_API_KEY?.trim()
  const useGateway = explicitModel && gatewayKey && gatewayBase
  const key = useGateway ? gatewayKey : directKey
  if (!key) throw new BenchError("Set ANTHROPIC_API_KEY, or set LIVE_CLAUDE_MODEL and both gateway variables.")
  const secrets = [gatewayKey, directKey].filter(Boolean)
  const url = URL.parse(useGateway ? gatewayBase : anthropicBase)
  if (!url || url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new BenchError("The inference base must be an HTTPS URL without credentials, query or fragment.")
  }
  const { catalogThinkingBlockBinding } = await import("@openwork/agent-rules/models/compatibility")
  const modelId = explicitModel ?? await discoverModel(key, secrets, catalogThinkingBlockBinding)
  if (!catalogId.test(modelId) || secrets.some(secret => modelId.includes(secret))) throw new BenchError("Invalid LIVE_CLAUDE_MODEL.")
  const binding = withoutBinding ? undefined : catalogThinkingBlockBinding({}, "anthropic", modelId)
  const compatibility = binding === undefined ? undefined : { supportsThinkingBlockBinding: binding }
  selectedModel = modelId
  process.stdout.write(`MODEL=${modelId}\n`)
  return { modelId, key, endpoint: `${url.href.replace(/\/+$/, "")}/messages`, secrets, compatibility }
}

function collectText(value, redactions) {
  if (typeof value === "string" && value.trim()) redactions.add(value)
  else if (Array.isArray(value)) for (const item of value) collectText(item, redactions)
  else if (value && typeof value === "object") {
    for (const field of ["text", "thinking", "content", "signature", "data"]) collectText(value[field], redactions)
  }
}

function diagnostic(error, redactions) {
  const clean = (value, fallback) => {
    if (typeof value !== "string" || !value) return fallback
    for (const text of [...redactions].sort((a, b) => b.length - a.length)) {
      value = value.replaceAll(text, "[redacted]").replaceAll(JSON.stringify(text).slice(1, -1), "[redacted]")
    }
    return value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ").slice(0, 800)
  }
  return { type: clean(error?.type ?? error?.code, "provider_error"), message: clean(error?.message, "Provider returned no structured error message.") }
}

function inspectStream(observation, redactions) {
  const decoder = new TextDecoder()
  let pending = ""
  function inspect(line) {
    if (!line.startsWith("data:")) return
    let event
    try { event = JSON.parse(line.slice(5)) } catch { return }
    if (event.type === "error") observation.error = diagnostic(event.error, redactions)
    if (event.type === "message_stop") observation.stopped = true
    if (event.type === "message_delta" && event.delta?.stop_reason === "tool_use") observation.toolUse = true
    if (typeof event.delta?.signature === "string" && event.delta.signature) observation.signedThinking = true
    if (event.content_block?.type === "redacted_thinking") observation.signedThinking = true
    for (const value of [event.delta, event.content_block]) collectText(value, redactions)
  }
  return new TransformStream({
    transform(chunk, controller) {
      pending += decoder.decode(chunk, { stream: true })
      const lines = pending.split("\n")
      pending = lines.pop()
      for (const line of lines) inspect(line)
      controller.enqueue(chunk)
    },
    flush() { inspect(pending + decoder.decode()) },
  })
}

async function forwardMessages(request, response, config, turn, observation) {
  const chunks = []
  for await (const chunk of request) chunks.push(chunk)
  const body = JSON.parse(Buffer.concat(chunks).toString("utf8"))
  if (body.model !== config.modelId || body.stream !== true || !Array.isArray(body.messages)) {
    observation.error = { type: "bench_request_error", message: "The engine did not send a Messages stream for the selected model." }
    response.writeHead(400).end()
    return
  }
  const redactions = new Set([...config.secrets, ...prompts, ...contexts, serverContext])
  collectText(body.system, redactions)
  collectText(body.messages, redactions)
  const textParts = content => typeof content === "string" ? [content] :
    Array.isArray(content) ? content.filter(part => part.type === "text").map(part => part.text) : []
  const system = textParts(body.system)
  observation.system = digest(system)
  observation.injectedClock = Boolean(turn.systemClock && system.some(text => text.includes(turn.systemClock)))
  observation.stableContext = system.some(text => text.includes(serverContext)) &&
    !system.some(text => contexts.some(context => text.includes(context)) || text.includes("Current time (UTC):") ||
      text.includes("Current date and time (UTC):"))
  const currentUser = body.messages.find(message => message.role === "user" && textParts(message.content).some(text => text.includes(turn.text)))
  const currentText = textParts(currentUser?.content).join("\n")
  observation.time = /Current time \(UTC\): (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)/.exec(currentText)?.[1]
  observation.hasTurnContext = currentText.includes(turn.context)
  const parts = body.messages.flatMap(message => Array.isArray(message.content) ? message.content : [])
  observation.replayedSignedThinking = parts.some(signed)
  observation.toolThinking = body.messages.flatMap(message => {
    if (message.role !== "assistant" || !Array.isArray(message.content)) return []
    const callIndex = message.content.findIndex(part => part.type === "tool_use" && part.name === "cloud_skill_list")
    return callIndex < 0 ? [] : message.content.slice(0, callIndex).filter(signed)
      .map(part => digest([part.signature ?? part.data, message.content[callIndex].id]))
  })
  const toolIds = new Set(parts.filter(part => part.type === "tool_use" && part.name === "cloud_skill_list").map(part => part.id))
  observation.results = new Set(parts.filter(part => part.type === "tool_result" && toolIds.has(part.tool_use_id) && !part.is_error)
    .map(part => part.tool_use_id)).size
  observation.reasoning = ["adaptive", "enabled"].includes(body.thinking?.type)
  observation.binding = body.thinking?.block_binding?.prefix_mismatch_behavior === "drop_block"
  if (process.env.LIVE_CLAUDE_GATEWAY_CACHE === "1") {
    const { applyClaudePromptCache } = await import("../../../packages/gateway-protocols/src/prompt-cache.ts")
    const marked = applyClaudePromptCache(body, "anthropic_messages", body.model)
    if (process.env.LIVE_CLAUDE_TRACE === "1") process.stdout.write(`GATEWAY_CACHE marked=${marked} markers=${(JSON.stringify(body).match(/"cache_control"/g) ?? []).length}\n`)
  }
  const sentBeta = request.headers["anthropic-beta"]
  const beta = process.env.LIVE_CLAUDE_DROP_BETA === "1" ? undefined : sentBeta
  if (process.env.LIVE_CLAUDE_TRACE === "1") {
    process.stdout.write(`REQUEST beta=${JSON.stringify(sentBeta ?? null)} forwarded=${beta !== undefined} thinking=${JSON.stringify(body.thinking ?? null)} ` +
      `output_config=${JSON.stringify(body.output_config ?? null)} max_tokens=${body.max_tokens} keys=${Object.keys(body).sort().join(",")} ` +
      `tools=${(body.tools ?? []).map(tool => tool.name).join(",")}\n`)
  }
  const upstream = await fetch(config.endpoint, {
    method: "POST", redirect: "manual", signal: AbortSignal.timeout(120_000),
    headers: { "x-api-key": config.key, "anthropic-version": anthropicVersion, "content-type": "application/json",
      accept: "text/event-stream, application/json", ...(typeof beta === "string" ? { "anthropic-beta": beta } : {}) },
    body: JSON.stringify(body),
  })
  observation.status = upstream.status
  const contentType = upstream.headers.get("content-type") ?? ""
  if (upstream.status !== 200 || !contentType.startsWith("text/event-stream")) {
    const payload = await upstream.json().catch(() => null)
    observation.error = diagnostic(payload?.error, redactions)
    if (process.env.LIVE_CLAUDE_TRACE === "1") process.stdout.write(`RESPONSE status=${upstream.status} ${observation.error.type}: ${observation.error.message}\n`)
    response.writeHead(upstream.ok || upstream.status < 400 ? 502 : upstream.status, { "content-type": "application/json" })
      .end(JSON.stringify({ type: "error", error: observation.error }))
    return
  }
  response.writeHead(200, { "content-type": "text/event-stream" })
  await pipeline(Readable.fromWeb(upstream.body.pipeThrough(inspectStream(observation, redactions))), response)
}

async function startCallbacks(config, owner, denToken, currentTurn) {
  const server = createServer((request, response) => {
    const json = (status, body) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body))
    if (request.headers.authorization !== `Bearer ${denToken}` || request.headers["x-openwork-chat-owner"] !== owner) {
      return response.writeHead(403).end()
    }
    const turn = currentTurn()
    switch (`${request.method} ${request.url}`) {
      case `GET ${prefix}/catalog`:
        return json(200, { modelId: config.modelId, models: [{ id: config.modelId, name: "Live Claude", protocol: "anthropic",
          limit: { context: 200_000, output: 8192 }, capabilities: { tools: true, reasoning: true },
          variants: [{ id: "high", effort: "high" }], compatibility: config.compatibility }] })
      case `GET ${prefix}/computers`: return json(200, { computers: [] })
      case `GET ${prefix}/context`:
        return json(200, { context: turn?.systemClock ? `${serverContext}\n${turn.systemClock}` : serverContext })
      case `GET ${prefix}/agent/manifest`: return json(200, agentManifest)
      case `POST ${prefix}/changed`:
        request.resume()
        return response.writeHead(204).end()
      case `POST ${prefix}/skills`:
        return (async () => {
          const chunks = []
          for await (const chunk of request) chunks.push(chunk)
          if (!turn || JSON.parse(Buffer.concat(chunks).toString("utf8")).action !== "list") return response.writeHead(400).end()
          turn.calls++
          return json(200, { skills: [] })
        })().catch(() => response.destroy())
      case `POST ${prefix}/messages`: {
        if (!turn) return response.writeHead(409).end()
        const observation = { status: null }
        turn.requests.push(observation)
        return forwardMessages(request, response, config, turn, observation).catch(() => {
          observation.error ??= { type: "bench_transport_error", message: "The Messages request or response stream failed." }
          if (response.headersSent) response.destroy()
          else response.writeHead(502).end()
        })
      }
      default: return response.writeHead(404).end()
    }
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  return server
}

async function boot(root, vars) {
  const bin = await binary()
  const disk = join(root, "disk")
  await mkdir(disk)
  await run(fileURLToPath(new URL("../node_modules/.bin/esbuild", import.meta.url)), [join(import.meta.dirname, "worker.mjs"),
    "--bundle", "--conditions=workerd,browser", "--main-fields=module,main", "--platform=node", "--format=esm",
    "--external:cloudflare:*", `--outfile=${join(root, "index.js")}`], { discard: true })
  await copyFile(fileURLToPath(import.meta.resolve("quickjs-wasi/quickjs.wasm")), join(root, "quickjs.wasm"))
  const config = join(root, "chat.capnp")
  await writeConfig(config, renderConfig({ kind: "standalone", outbound: "127.0.0.1/32", bundle: {
    name: "openwork-live-claude", main: "index.js", compatibility_date: "2026-09-24", vars,
    wasm_modules: { OPENWORK_CHAT_SCRIPT_VM: "quickjs.wasm" },
    durable_objects: { bindings: [{ name: "CHATS", class_name: "ChatCell" }] },
    migrations: [{ tag: "v1", new_sqlite_classes: ["ChatCell"] }],
  } }))
  const child = spawn(bin, ["serve", config, "--socket-addr=http=127.0.0.1:0", `--directory-path=do-storage=${disk}`, "--control-fd=3"],
    { cwd: root, env: {}, stdio: ["ignore", "ignore", "ignore", "pipe"] })
  const crashed = new AbortController()
  child.once("error", () => crashed.abort())
  const closed = new Promise(resolve => child.once("close", () => { crashed.abort(); resolve() }))
  async function stop() {
    child.kill("SIGTERM")
    const timer = setTimeout(() => child.kill("SIGKILL"), 2000)
    try { await closed } finally { clearTimeout(timer) }
  }
  const lines = createInterface({ input: child.stdio[3], signal: AbortSignal.any([crashed.signal, AbortSignal.timeout(15_000)]) })
  try {
    for await (const line of lines) {
      const event = JSON.parse(line)
      if (event.event === "listen" && event.socket === "http" && Number.isInteger(event.port)) {
        child.stdio[3].resume()
        return { url: `http://127.0.0.1:${event.port}`, stop }
      }
    }
    throw new BenchError("Local workerd did not report a listener.")
  } catch (error) {
    await stop()
    throw error
  } finally { lines.close() }
}

async function main() {
  if (new Set(args).size !== args.length || args.some(arg => !["--without-binding", "--unstable-system"].includes(arg))) {
    throw new BenchError("Expected --without-binding, --unstable-system, or both.")
  }
  const config = await configuration(process.env, args.includes("--without-binding"))
  const sdkModules = join(homedir(), "Library", "Application Support", "OpenWork Local Cloud", "sdk", "node_modules")
  process.env.NODE_PATH ||= sdkModules
  const arch = process.arch === "x64" ? "64" : process.arch
  process.env.WORKERD_BIN ||= join(process.env.NODE_PATH.split(":")[0], "@cloudflare", `workerd-${process.platform}-${arch}`, "bin", "workerd")
  const root = await mkdtemp(join(tmpdir(), "ow-live-claude-"))
  const cellToken = token()
  const denToken = token()
  const owner = `org_${token()}:usr_${token()}`
  let callback, host, active
  let stage = "start the loopback callbacks"
  try {
    callback = await startCallbacks(config, owner, denToken, () => active)
    stage = "boot local workerd (check the local SDK, NODE_PATH and WORKERD_BIN)"
    host = await boot(root, { OPENWORK_CHAT_CATALOG: "1", OPENWORK_CHAT_CELL_TOKEN: cellToken, OPENWORK_CHAT_DEN_TOKEN: denToken,
      OPENWORK_CHAT_DEN_URL: `http://127.0.0.1:${callback.address().port}`, OPENWORK_CHAT_MODEL_ID: config.modelId })
    const request = async (path, body) => {
      const response = await fetch(host.url + path, { method: body === undefined ? "GET" : "POST", redirect: "error",
        signal: AbortSignal.timeout(15_000), headers: { authorization: `Bearer ${cellToken}`, "x-openwork-chat-owner": owner,
          "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
      if (response.status !== 200) {
        await response.body?.cancel()
        throw new BenchError(`Cloud API returned HTTP ${response.status}.`)
      }
      return response.json()
    }
    stage = "create the disposable chat"
    const sessionId = `ses_${token()}`
    await request("/api/session", { id: sessionId, title: "Live Claude tool history" })
    diagnosticStarted = unstableSystem
    let systemTime = 0
    for (const [index, turn] of turns.entries()) {
      stage = `run turn ${index + 1}`
      active = turn
      active.status = "submitted"
      if (unstableSystem) {
        systemTime = Math.max(systemTime + 1, Date.now())
        turn.systemClock = `Current date and time (UTC): ${new Date(systemTime).toISOString()}`
      }
      const id = `msg_${token()}`
      await request(`/api/session/${sessionId}/prompt`, { id, text: turn.text, promptContext: turn.context,
        expectedBindingRevision: null, ...(process.env.LIVE_CLAUDE_SHOW_REASONING === "0" ? {} : { showReasoning: true }) })
      const deadline = performance.now() + 240_000
      for (;;) {
        const { runs } = await request(`/runs/${sessionId}`)
        active.status = runs?.find(item => item.messageId === id)?.status ?? "submitted"
        if (["completed", "failed", "cancelled", "waiting"].includes(active.status)) break
        if (performance.now() >= deadline) throw new BenchError("Turn did not settle before its deadline.")
        await delay(300)
      }
      const expectedResults = index === 2 ? 2 : 1
      if (active.status !== "completed" || active.calls !== expectedCalls[index] || active.requests.length === 0 ||
          active.requests.some(item => item.status !== 200 || item.error || !item.stopped) ||
          active.requests.at(-1)?.results !== expectedResults) {
        throw new BenchError(`Turn ${index + 1} did not complete with HTTP 200 and the expected Library tool history.`)
      }
    }
    if (unstableSystem) {
      if (!systemChanged()) throw new BenchError("The diagnostic did not observe the injected system clock changing across turns.")
      return
    }
    const userTurns = turns.map(turn => turn.requests[0])
    if (!systemStable()) throw new BenchError("The system text changed or included turn-specific context.")
    if (userTurns.some(item => !item?.hasTurnContext || !item?.time) || new Set(userTurns.map(item => item.time)).size !== turns.length) {
      throw new BenchError("Expected each user turn to include its own context and a distinct UTC timestamp.")
    }
    if (!replayExercised()) throw new NoReplayError("All turns completed, but turn 2 did not replay turn 1's signed tool-use thinking.")
  } catch (error) {
    if (diagnosticStarted && active?.requests.some(rejected)) return
    throw error instanceof BenchError ? error : new BenchError(`Could not ${stage}.`)
  } finally {
    try { await host?.stop() } finally {
      if (callback) await new Promise(resolve => { callback.close(resolve); callback.closeAllConnections() })
      await rm(root, { recursive: true, force: true })
    }
  }
}

try {
  await main()
} catch (error) {
  process.stderr.write(`${error instanceof BenchError ? error.message : "Live Claude bench failed."}\n`)
  process.exitCode = unstableSystem ? (diagnosticStarted ? 0 : 1) : error instanceof DiscoveryError ? 2 : error instanceof NoReplayError ? 3 : 1
} finally {
  for (const [index, { status, calls, requests }] of turns.entries()) {
    if (unstableSystem) {
      const outcomes = requests.map(item => {
        const detail = item.error ? ` ${item.error.type}: ${item.error.message}` : ""
        return `HTTP ${item.status ?? "none"} replay=${item.replayedSignedThinking ? "yes" : "no"}${detail}`
      })
      process.stdout.write(`TURN=${index + 1} ${status ?? "not run"} ${outcomes.join(" | ")}\n`)
    } else {
      const provider = requests.map(({ status: http, error, replayedSignedThinking, signedThinking, reasoning, binding }) =>
        ({ http, replayedSignedThinking: replayedSignedThinking ?? false, signedThinking: signedThinking ?? false, reasoning, binding, error }))
      process.stdout.write(`${JSON.stringify({ turn: index + 1, model: selectedModel ?? null, status: status ?? "not run", libraryCalls: calls, provider })}\n`)
    }
  }
  if (unstableSystem) {
    const reproducedFailure = reproduced()
    if (diagnosticStarted && !reproducedFailure && (!replayExercised() || turns.some(turn => turn.status !== "completed" ||
        turn.requests.some(item => item.status !== 200 || item.error)))) {
      process.stderr.write("Diagnostic inconclusive: not all turns completed with a verified signed replay on the follow-up.\n")
    }
    process.stdout.write(`SYSTEM_TEXT=${systemChanged() ? "CHANGED" : "FAIL"}\nREPLAY_EXERCISED=${replayExercised() ? "yes" : "no"}\nREPRODUCED=${reproducedFailure ? "yes" : "no"}\n`)
  } else {
    process.stdout.write(`SYSTEM_TEXT=${systemStable() ? "PASS" : "FAIL"}\nREPLAY_EXERCISED=${replayExercised() ? "yes" : "no"}\n`)
  }
}
