import { createServer } from "node:http"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"

const routes = new Set([
  "GET /computers", "POST /execute",
  "GET /catalog", "GET /context", "GET /agent/manifest", "POST /agent/call", "POST /skills", "POST /mcp", "POST /changed",
  "POST /chat/completions", "POST /responses", "POST /messages", "POST /generate",
])
const prefix = "/v1/internal/cloud-chats"
const maxAnthropicBetaLength = 1024

export function denOrigin(address) {
  if (!/^api-private(?:-[a-z0-9]{4,12})?:10000$/.test(address ?? "")) throw new Error("Expected the private Den API address.")
  return `http://${address}`
}

export function callbackRelay({ origin, token, org, request = fetch }) {
  if (!/^org_[0-9a-z]{26}$/.test(org ?? "") || !/^[0-9a-f]{64}$/.test(token ?? "")) throw new Error("Invalid Cloud chat service configuration.")
  return createServer({ maxHeaderSize: 8192 }, async (req, res) => {
    const owner = req.headers["x-openwork-chat-owner"]
    const path = req.url?.startsWith(prefix) ? req.url.slice(prefix.length) : ""
    if (req.socket.remoteAddress !== "127.0.0.1" || !routes.has(`${req.method} ${path}`) ||
        req.headers.origin !== undefined || req.headers.cookie !== undefined || req.headers.authorization !== undefined ||
        req.headers["x-openwork-chat-relay"] !== "1" ||
        typeof owner !== "string" || !owner.startsWith(`${org}:`) || !/^org_[0-9a-z]{26}:usr_[0-9a-z]{26}$/.test(owner)) {
      res.writeHead(403).end()
      return
    }
    const controller = new AbortController()
    res.once("close", () => controller.abort())
    // Den can wait 20 s for dispatch and another 240 s for the result.
    const timeoutMs = req.method === "POST" && path === "/execute" ? 290_000 : 180_000
    const betaValues = req.method === "POST" && path === "/messages" ? req.headersDistinct["anthropic-beta"] : undefined
    const anthropicBeta = betaValues?.length === 1 && betaValues[0].length <= maxAnthropicBetaLength ? betaValues[0] : undefined
    try {
      const response = await request(`${origin}${prefix}${path}`, {
        method: req.method, redirect: "manual", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)]),
        headers: { authorization: `Bearer ${token}`, "x-openwork-chat-owner": owner, "content-type": "application/json", accept: "application/json, text/event-stream",
          ...(path === "/computers" && req.headers["x-openwork-chat-sandboxes"] === "1" ? { "x-openwork-chat-sandboxes": "1" } : {}),
          ...(req.method === "GET" && path === "/context" && req.headers["x-openwork-chat-agent-tools"] === "1" ? { "x-openwork-chat-agent-tools": "1" } : {}),
          ...(anthropicBeta !== undefined ? { "anthropic-beta": anthropicBeta } : {}) },
        ...(req.method === "POST" ? { body: Readable.toWeb(req), duplex: "half" } : {}),
      })
      const type = response.headers.get("content-type")?.split(";", 1)[0]?.trim()
      if ((response.status >= 300 && response.status < 400) || !["application/json", "text/event-stream"].includes(type)) {
        await response.body?.cancel()
        res.writeHead(502).end()
        return
      }
      res.writeHead(response.status, { "content-type": type, "cache-control": "no-store" })
      if (!response.body) return res.end()
      await pipeline(Readable.fromWeb(response.body), res)
    } catch {
      if (!res.headersSent) res.writeHead(503).end()
      else res.destroy()
    }
  })
}
