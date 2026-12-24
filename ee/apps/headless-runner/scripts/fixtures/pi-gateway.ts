import { createServer, type ServerResponse } from "node:http"
import { setTimeout as delay } from "node:timers/promises"
import { getRequestListener } from "@hono/node-server"
import { createMcpHandler, Server } from "@modelcontextprotocol/server"

export const protocols = ["anthropic-messages", "openai-completions", "openai-responses"] as const
export type Protocol = typeof protocols[number]
export type Credentials = { key: string; token: string }
export const toolName = "search_capabilities"
export const parameters = { type: "object", properties: { query: { type: "string" } }, required: ["query"], additionalProperties: false } as const
export const promptMarker = (turn: number) => `SPIKE_PROMPT_POSITIVE_CONTROL_${turn}`
export const toolMarker = (turn: number) => `SPIKE_TOOL_POSITIVE_CONTROL_${turn}`
export const answerChunks = (turn: number) => ["Verified ", "mock capability ", `for turn ${turn}.`]
const imageData = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lD8AAAAASUVORK5CYII="
const toolSpec = { name: toolName, description: "Find a local mock capability", inputSchema: { ...parameters, required: [...parameters.required] } }
export const paths: Record<Protocol, string> = { "anthropic-messages": "/messages", "openai-completions": "/chat/completions", "openai-responses": "/responses" }

export type ModelRecord = {
  turn: number; step: number; path: string; auth: string; keyMatches: boolean; oppositeAuthAbsent: boolean;
  headers: Record<string, string | string[]>; bodyFields: string[]; bodyFlags: Record<string, unknown>;
  toolResultAtGateway: boolean; toolImageAtGateway: boolean; toolResultLinked: boolean;
  terminalSent: boolean; containedCredentialOutsideAuth: boolean;
}
export type McpRecord = { turn: number; method: string; tokenMatches: boolean }
export type Exchange = {
  protocol: Protocol; turn: number; credentials: Credentials; requests: ModelRecord[]; mcpRequests: McpRecord[];
  fault?: "transient" | "permanent";
}
const base = "/api/v1/spike-base-url-sentinel"
export const providerHeader = ["x-spike-provider", "provider-definition-sentinel"] as const
export const modelHeader = ["x-spike-model", "model-definition-sentinel"] as const

const sse = (res: ServerResponse, event: object, named = false) => {
  res.write(`${named && "type" in event ? `event: ${event.type}\n` : ""}data: ${JSON.stringify(event)}\n\n`)
}

async function stream(res: ServerResponse, protocol: Protocol, turn: number, tool: boolean, beforeTerminal: () => void) {
  res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache" })
  res.flushHeaders()
  const id = `call_spike_${turn}`
  const args = [`{"query":`, `"fixture-${turn}"}`]
  const text = answerChunks(turn)
  const model = "spike-model"
  const pace = () => delay(40)
  if (protocol === "anthropic-messages") {
    const send = (type: string, fields = {}) => sse(res, { type, ...fields }, true)
    send("message_start", { message: { id: `msg_${turn}`, type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 8, cache_read_input_tokens: 2, cache_creation_input_tokens: 1, output_tokens: 0 } } })
    send("content_block_start", { index: 0, content_block: tool ? { type: "tool_use", id, name: toolName, input: {} } : { type: "text", text: "" } })
    for (const delta of tool ? args : text) {
      send("content_block_delta", { index: 0, delta: tool ? { type: "input_json_delta", partial_json: delta } : { type: "text_delta", text: delta } })
      await pace()
    }
    beforeTerminal()
    send("content_block_stop", { index: 0 })
    send("message_delta", { delta: { stop_reason: tool ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 4 } })
    send("message_stop")
  } else if (protocol === "openai-completions") {
    const send = (choices: unknown[], usage?: object) => sse(res, { id: `chatcmpl_${turn}`, object: "chat.completion.chunk", created: 100, model, choices, ...(usage ? { usage } : {}) })
    const delta = (body: object) => send([{ index: 0, finish_reason: null, delta: body }])
    delta({ role: "assistant" })
    for (const [index, chunk] of (tool ? args : text).entries()) {
      delta(tool ? { tool_calls: [{ index: 0, ...(index === 0 ? { id, type: "function" } : {}), function: { ...(index === 0 ? { name: toolName } : {}), arguments: chunk } }] } : { content: chunk })
      await pace()
    }
    beforeTerminal()
    send([{ index: 0, delta: {}, finish_reason: tool ? "tool_calls" : "stop" }])
    send([], { prompt_tokens: 11, completion_tokens: 4, total_tokens: 15, prompt_tokens_details: { cached_tokens: 2 } })
    res.write("data: [DONE]\n\n")
  } else {
    let sequence_number = 0
    const send = (type: string, fields = {}) => sse(res, { type, sequence_number: ++sequence_number, ...fields })
    const output_index = 0
    const reply = { id: `resp_${turn}`, object: "response", model, status: "in_progress", output: [] }
    const item = tool ? { type: "function_call", id: `fc_${turn}`, call_id: id, name: toolName, arguments: "", status: "in_progress" }
      : { type: "message", id: `msg_${turn}`, role: "assistant", content: [], status: "in_progress" }
    send("response.created", { response: reply })
    send("response.output_item.added", { output_index, item })
    for (const delta of tool ? args : text) {
      send(tool ? "response.function_call_arguments.delta" : "response.output_text.delta", { item_id: item.id, output_index, content_index: 0, delta, logprobs: [] })
      await pace()
    }
    beforeTerminal()
    if (tool) send("response.function_call_arguments.done", { output_index, item_id: item.id, arguments: args.join("") })
    const finalItem = tool ? { ...item, arguments: args.join(""), status: "completed" } : { ...item, status: "completed", content: [{ type: "output_text", text: text.join(""), annotations: [] }] }
    send("response.output_item.done", { output_index, item: finalItem })
    send("response.completed", { response: { ...reply, status: "completed", output: [finalItem], usage: { input_tokens: 11, output_tokens: 4, total_tokens: 15, input_tokens_details: { cached_tokens: 2 }, output_tokens_details: { reasoning_tokens: 0 } } } })
  }
  res.end()
}

const optionalFields = ["store", "prompt_cache_key", "prompt_cache_retention", "prompt_cache_options", "stream_options", "thread", "metadata", "reasoning", "include", "tool_choice", "max_tokens", "max_completion_tokens", "max_output_tokens"]
function collect(value: unknown, visit: (node: Record<string, unknown>) => void) {
  if (!value || typeof value !== "object") return
  if (Array.isArray(value)) { for (const item of value) collect(item, visit); return }
  const record = value as Record<string, unknown>
  visit(record)
  for (const child of Object.values(record)) collect(child, visit)
}

async function bind(server: ReturnType<typeof createServer>, from: number, to: number) {
  for (let port = from; port <= to; port += 1) {
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject)
        server.listen(port, "127.0.0.1", () => { server.off("error", reject); resolve() })
      })
      return `http://127.0.0.1:${port}`
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error
      server.removeAllListeners("listening")
    }
  }
  throw new Error("No free spike port")
}
async function closeServer(server: ReturnType<typeof createServer>) {
  if (!server.listening) return
  const closed = new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  server.closeAllConnections()
  await closed
}

export async function startFixtures(active: () => Exchange | undefined, containsCredential: (data: string) => boolean) {
  const mcp = createMcpHandler(() => {
    const server = new Server({ name: "spike-gateway", version: "1" }, { capabilities: { tools: {} } })
    server.setRequestHandler("tools/list", async () => ({ tools: [toolSpec] }))
    server.setRequestHandler("tools/call", async ({ params }) => {
      const exchange = active()
      if (!exchange || params.name !== toolName || params.arguments?.query !== `fixture-${exchange.turn}`) throw new Error("Unexpected tool call")
      return { content: [{ type: "text", text: toolMarker(exchange.turn) }, { type: "image", mimeType: "image/png", data: imageData }] }
    })
    return server
  }, { legacy: "stateless" })
  const mcpHttp = createServer(getRequestListener(async incoming => {
    const exchange = active()
    if (!exchange || new URL(incoming.url).pathname !== "/mcp/agent-chat") return new Response(null, { status: 404 })
    const method = incoming.method === "POST" ? (await incoming.clone().json() as { method?: string }).method ?? "unknown" : incoming.method
    const tokenMatches = incoming.headers.get("authorization") === `Bearer ${exchange.credentials.token}`
    exchange.mcpRequests.push({ turn: exchange.turn, method, tokenMatches })
    if (!tokenMatches) return new Response(null, { status: 401 })
    return mcp.fetch(incoming)
  }))
  const gateway = createServer((req, res) => {
    void (async () => {
      const exchange = active()
      if (!exchange || req.method !== "POST" || !req.url) { res.writeHead(404).end(); return }
      const pathname = new URL(req.url, "http://127.0.0.1").pathname
      const anthropicSdkPath = exchange.protocol === "anthropic-messages" && pathname === `${base}/v1/messages`
      if (pathname !== base + paths[exchange.protocol] && !anthropicSdkPath) { res.writeHead(404).end(); return }
      const chunks = []
      for await (const chunk of req) chunks.push(Buffer.from(chunk))
      const raw = Buffer.concat(chunks).toString("utf8")
      const body = JSON.parse(raw) as Record<string, unknown>
      const step = exchange.requests.length + 1
      const auth = exchange.protocol === "anthropic-messages" ? "x-api-key" : "authorization"
      const keyMatches = req.headers[auth] === (auth === "x-api-key" ? exchange.credentials.key : `Bearer ${exchange.credentials.key}`)
      const oppositeAuthAbsent = req.headers[auth === "x-api-key" ? "authorization" : "x-api-key"] === undefined
      const otherHeaders = Object.fromEntries(Object.entries(req.headers).filter(([name, value]) => value !== undefined && name !== "x-api-key" && name !== "authorization")) as Record<string, string | string[]>
      const containedCredentialOutsideAuth = containsCredential(raw) || containsCredential(JSON.stringify(otherHeaders))
      const fields: Record<string, unknown> = {}
      for (const key of optionalFields) if (Object.hasOwn(body, key)) fields[key] = body[key]
      const roles = new Set<unknown>(); const cacheControls: { type: unknown; ttl?: unknown }[] = []; const strict = new Set<unknown>(); const resultIds = new Set<unknown>(); const callIds = new Set<unknown>()
      collect(body, node => {
        if (node.role) roles.add(node.role)
        if (node.cache_control && typeof node.cache_control === "object") cacheControls.push(node.cache_control as typeof cacheControls[number])
        if (Object.hasOwn(node, "strict")) strict.add(node.strict)
        if (node.role === "tool") resultIds.add(node.tool_call_id)
        if (node.type === "tool_result") resultIds.add(node.tool_use_id)
        if (node.type === "function_call_output") resultIds.add(node.call_id)
        if (node.type === "function" || node.type === "tool_use") callIds.add(node.id)
        if (node.type === "function_call") callIds.add(node.call_id)
      })
      const record: ModelRecord = { turn: exchange.turn, step, path: req.url, auth: auth === "authorization" ? "authorization: Bearer" : auth, keyMatches, oppositeAuthAbsent,
        headers: containedCredentialOutsideAuth ? {} : otherHeaders, bodyFields: Object.keys(body).sort(),
        bodyFlags: containedCredentialOutsideAuth ? {} : { ...fields, roles: [...roles], cacheControls, strict: [...strict] },
        toolResultAtGateway: raw.includes(toolMarker(exchange.turn)), toolImageAtGateway: raw.includes(imageData),
        toolResultLinked: resultIds.has(`call_spike_${exchange.turn}`) && callIds.has(`call_spike_${exchange.turn}`), terminalSent: false, containedCredentialOutsideAuth }
      exchange.requests.push(record)
      if (!keyMatches || !oppositeAuthAbsent || containedCredentialOutsideAuth) { res.writeHead(401).end(); return }
      if (exchange.fault === "permanent" || (exchange.fault === "transient" && step <= 3)) {
        res.writeHead(exchange.fault === "permanent" ? 401 : 503, { "content-type": "application/json", "retry-after": "0" })
        res.end(JSON.stringify({ error: { message: `fixture echo ${exchange.credentials.key} ${exchange.credentials.token}` } }))
        return
      }
      const tool = exchange.fault === undefined && step === 1
      await stream(res, exchange.protocol, exchange.turn, tool, () => { record.terminalSent = true })
    })().catch(() => {
      if (res.headersSent) res.destroy()
      else res.writeHead(500).end()
    })
  })
  try {
    const baseUrl = await bind(gateway, 43500, 43549) + base
    const mcpOrigin = await bind(mcpHttp, 43550, 43599)
    return { baseUrl, mcpOrigin, close: async () => { await Promise.all([closeServer(gateway), closeServer(mcpHttp), mcp.close()]) } }
  } catch (error) {
    await Promise.allSettled([closeServer(gateway), closeServer(mcpHttp), mcp.close()])
    throw error
  }
}
