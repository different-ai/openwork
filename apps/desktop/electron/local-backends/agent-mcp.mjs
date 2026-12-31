import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto"
import { once } from "node:events"
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { dirname } from "node:path"
import { Server } from "@modelcontextprotocol/sdk/server/index.js"
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js"
import {
  CallToolRequestSchema, CancelledNotificationSchema, ErrorCode, ListToolsRequestSchema, McpError, ToolSchema,
} from "@modelcontextprotocol/sdk/types.js"
import { reviewDescriptor, validated } from "@openwork/module-host/backend"

const requestBytes = 1_048_576
const resultBytes = 262_144
const unavailable = () => new McpError(ErrorCode.InternalError, "The approved local extension tool is unavailable. Check your grants and try again.")

function toolName(providerId, fnName) {
  const base = providerId.replaceAll("-", "_") + "_" + fnName
  if (base.length <= 44) return base
  return base.slice(0, 31) + "_" + createHash("sha256").update(base).digest("hex").slice(0, 12)
}

function record(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export async function createLocalBackendAgentMcp({ getBackends, discoveryFile }) {
  const token = randomBytes(32).toString("base64url")
  const auth = Buffer.from("Bearer " + token)
  const lifetime = new AbortController()
  const pending = new Map()

  async function buildCatalog(signal) {
    signal.throwIfAborted()
    const entries = await getBackends(signal)
    signal.throwIfAborted()
    const tools = new Map()
    for (const entry of entries) {
      const reviewed = reviewDescriptor(entry.descriptor)
      if (reviewed.digest !== entry.descriptorDigest) continue
      const allowedNames = entry.agentTools ?? []
      for (const name of allowedNames) {
        const fn = reviewed.descriptor.functions.find(item => item.name === name && item.tool === true)
        if (!fn) continue
        const exposed = toolName(entry.provider.id, fn.name)
        if (tools.has(exposed)) continue
        const schema = { ...fn.input }
        const tool = ToolSchema.parse({
          name: exposed,
          title: fn.name,
          description: fn.description,
          inputSchema: schema,
        })
        tools.set(exposed, {
          tool,
          async call(rawInput, active) {
            const input = validated(fn.input, rawInput)
            if (!record(input)) throw unavailable()
            const requestId = randomUUID()
            if (await entry.authorize(fn.name, active) !== true) throw unavailable()
            if (await entry.reserve({ name: fn.name, requestId, input }, active) !== true) throw unavailable()
            const actual = reviewDescriptor(await entry.service.describe({ signal: active }))
            if (actual.digest !== entry.descriptorDigest) throw unavailable()
            const output = await entry.service.invoke({
              protocol: reviewed.descriptor.protocol,
              id: reviewed.descriptor.id,
              revision: reviewed.descriptor.revision,
              name: fn.name,
              input,
              requestId,
              permissions: fn.permissions,
              actor: {
                organizationId: entry.organizationId,
                installationId: entry.provider.id,
                memberId: entry.memberId,
                actorId: `agent:${entry.sessionId}`,
                kind: "agent",
              },
            }, { signal: active })
            if (await entry.authorize(fn.name, active) !== true) throw unavailable()
            const checked = validated(fn.output, output, true)
            if (entry.safe(checked) !== true) throw unavailable()
            return checked
          },
        })
      }
      for (const machine of entry.machines ?? []) {
        if (!machine.tools?.includes("read")) continue
        const exposed = toolName(entry.provider.id, `read_${machine.id}`)
        if (tools.has(exposed)) continue
        const tool = ToolSchema.parse({
          name: exposed,
          title: machine.label,
          description: `Read a file exposed by ${entry.provider.id} (${machine.label}).`,
          inputSchema: {
            type: "object",
            properties: { path: { type: "string" } },
            required: ["path"],
            additionalProperties: false,
          },
          annotations: { readOnlyHint: true },
        })
        tools.set(exposed, {
          tool,
          async call(rawInput, active) {
            if (!record(rawInput) || typeof rawInput.path !== "string" || Object.keys(rawInput).length !== 1) throw unavailable()
            if (await entry.authorize(`machine:${machine.id}`, active) !== true) throw unavailable()
            const output = await entry.service.machine({
              protocol: "openwork.machine.v1",
              provider: entry.provider,
              machine: machine.id,
              requestId: randomUUID(),
              actor: { organizationId: entry.organizationId, memberId: entry.memberId, kind: "agent" },
              operation: { op: "execute", call: { tool: "read", input: { path: rawInput.path } } },
            }, { signal: active })
            if (await entry.authorize(`machine:${machine.id}`, active) !== true) throw unavailable()
            if (entry.safe(output) !== true) throw unavailable()
            return output
          },
        })
      }
    }
    return tools
  }

  async function invoke(id, signal, operation) {
    if (pending.has(id) || pending.size >= 32) throw unavailable()
    const cancel = new AbortController()
    pending.set(id, cancel)
    const active = AbortSignal.any([signal, cancel.signal, lifetime.signal, AbortSignal.timeout(30_000)])
    try {
      active.throwIfAborted()
      const result = await operation(active)
      active.throwIfAborted()
      return result
    } catch {
      throw unavailable()
    } finally {
      pending.delete(id)
    }
  }

  let host = ""
  const listener = createServer({ requestTimeout: 10_000, headersTimeout: 5_000 }, async (req, res) => {
    res.setHeader("Cache-Control", "no-store")
    const reject = status => res.writeHead(status, { Connection: "close" }).end()
    if (req.url !== "/mcp") return reject(404)
    if (req.headers.host !== host || req.headers.origin !== undefined || req.headersDistinct.host?.length !== 1) return reject(403)
    const supplied = Buffer.from(req.headers.authorization ?? "")
    if (req.headersDistinct.authorization?.length !== 1 || supplied.length !== auth.length || !timingSafeEqual(supplied, auth)) return reject(401)
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST")
      return reject(405)
    }

    const disconnected = new AbortController()
    res.once("close", () => disconnected.abort())
    const server = new Server({ name: "openwork-local-extensions", version: "1.0.0" }, { capabilities: { tools: {} } })
    server.setNotificationHandler(CancelledNotificationSchema, message => {
      const id = message.params.requestId
      if (id !== undefined) pending.get(id)?.abort()
    })
    server.setRequestHandler(ListToolsRequestSchema, (_, extra) =>
      invoke(extra.requestId, AbortSignal.any([extra.signal, disconnected.signal]), async signal => ({
        tools: Array.from((await buildCatalog(signal)).values(), row => row.tool),
      })))
    server.setRequestHandler(CallToolRequestSchema, (request, extra) =>
      invoke(extra.requestId, AbortSignal.any([extra.signal, disconnected.signal]), async signal => {
        const catalog = await buildCatalog(signal)
        const entry = catalog.get(request.params.name)
        const args = request.params.arguments ?? {}
        if (!entry || !record(args)) throw unavailable()
        const value = await entry.call(args, signal)
        const text = JSON.stringify(value)
        if (typeof text !== "string" || Buffer.byteLength(text) > resultBytes || text.includes(token)) throw unavailable()
        return { content: [{ type: "text", text }] }
      }))

    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    try {
      const chunks = []
      let bytes = 0
      for await (const chunk of req) {
        bytes += chunk.byteLength
        if (bytes > requestBytes) return reject(413)
        chunks.push(chunk)
      }
      let body
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8"))
      } catch {
        return reject(400)
      }
      await server.connect(transport)
      await transport.handleRequest(req, res, body)
    } catch {
      if (!res.headersSent) reject(500)
    } finally {
      await transport.close().catch(() => {})
      await server.close().catch(() => {})
    }
  })

  listener.listen(0, "127.0.0.1")
  await once(listener, "listening")
  const address = listener.address()
  if (!address || typeof address === "string") {
    listener.close()
    throw new Error("Local extension MCP server failed to bind")
  }
  host = `127.0.0.1:${address.port}`
  const origin = `http://${host}`

  if (discoveryFile) {
    mkdirSync(dirname(discoveryFile), { recursive: true, mode: 0o700 })
    writeFileSync(discoveryFile, JSON.stringify({ origin, url: `${origin}/mcp`, token, updatedAt: Date.now() }), { mode: 0o600 })
  }

  return Object.freeze({
    origin,
    url: `${origin}/mcp`,
    token,
    async close() {
      lifetime.abort()
      for (const controller of pending.values()) controller.abort()
      pending.clear()
      if (discoveryFile) {
        try { rmSync(discoveryFile, { force: true }) } catch {}
      }
      listener.closeAllConnections?.()
      await new Promise(resolve => listener.close(() => resolve()))
    },
  })
}
