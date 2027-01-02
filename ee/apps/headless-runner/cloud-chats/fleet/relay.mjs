import { admitsOwner, memberHashes } from "./admission.mjs"
import { createServer } from "node:http"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { persistentPin } from "../persistent.mjs"

const routes = new Set([
  "GET /computers", "POST /execute",
  "GET /catalog", "GET /context", "GET /agent/manifest", "POST /agent/call", "POST /gateway-token", "POST /skills", "POST /mcp", "POST /changed", "POST /channel-access",
  "POST /chat/completions", "POST /responses", "POST /messages", "POST /generate",
])
const prefix = "/v1/internal/cloud-chats"
const gatewayPrefix = "/gateway"
const gatewayPathPattern = /^\/gateway(\/api\/v1\/providers\/ipr_[0-9a-z]{26}\/[^?#]+)(\?[^#]*)?$/
const unsafePathPattern = /(?:^|\/)\.\.(?:\/|$)|\\|%2e|%2f|%5c/i
const cloudChatTokenPattern = /^ow_gw_cc_[A-Za-z0-9_-]{16,512}\.[A-Za-z0-9_-]{43}$/
const maxAnthropicBetaLength = 1024
const strippedGatewayRequestHeaders = new Set([
  "host", "connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
  "te", "trailer", "transfer-encoding", "upgrade", "content-length", "expect",
  "origin", "cookie", "x-openwork-chat-relay", "x-openwork-chat-owner",
])
const forwardedGatewayResponseHeaders = [
  "retry-after", "x-openwork-request-id", "x-openwork-error-code", "x-openwork-usage-state",
]
const chatAllowanceHeaders = [
  "retry-after", "x-openwork-error-code", "x-openwork-usage-state", "x-should-retry",
  "x-openwork-limit-window-type", "x-openwork-limit-reset-at",
]

export function denOrigin(address) {
  if (!/^api-private(?:-[a-z0-9]{4,12})?:10000$/.test(address ?? "")) throw new Error("Expected the private Den API address.")
  return `http://${address}`
}

export function gatewayOrigin(address) {
  if (!/^inference-private(?:-[a-z0-9]{4,12})?:10000$/.test(address ?? "")) throw new Error("Expected the private AI Gateway address.")
  return `http://${address}`
}

function hasValidCloudChatToken(headers) {
  const candidates = []
  if (headers.authorization !== undefined) {
    const match = /^Bearer\s+(\S+)$/i.exec(String(headers.authorization))
    if (!match) return false
    candidates.push(match[1])
  }
  for (const name of ["x-api-key", "x-goog-api-key", "api-key"]) {
    if (headers[name] !== undefined) candidates.push(String(headers[name]).trim())
  }
  return candidates.length === 1 && cloudChatTokenPattern.test(candidates[0])
}

function buildGatewayRequestHeaders(req) {
  const headers = {}
  for (const [name, values] of Object.entries(req.headersDistinct ?? {})) {
    const lower = name.toLowerCase()
    if (strippedGatewayRequestHeaders.has(lower)) continue
    headers[lower] = values.join(", ")
  }
  if (!headers["content-type"]) headers["content-type"] = "application/json"
  if (!headers.accept) headers.accept = "application/json, text/event-stream"
  return headers
}

export function callbackRelay({ origin, gatewayOrigin: gateway, token, org, memberHashes: members, request = fetch }) {
  if (!/^org_[0-9a-z]{26}$/.test(org ?? "") || !/^[0-9a-f]{64}$/.test(token ?? "")) throw new Error("Invalid Cloud chat service configuration.")
  const hashes = memberHashes(members)
  return createServer({ maxHeaderSize: 8192 }, async (req, res) => {
    const owner = req.headers["x-openwork-chat-owner"]
    const validBase = req.socket.remoteAddress === "127.0.0.1" &&
      req.headers.origin === undefined && req.headers.cookie === undefined &&
      req.headers["x-openwork-chat-relay"] === "1" &&
      await admitsOwner(owner, org, hashes)

    if (!validBase) {
      res.writeHead(403).end()
      return
    }

    if (req.url?.startsWith(`${gatewayPrefix}/`)) {
      const match = gatewayPathPattern.exec(req.url)
      if (req.method !== "POST" || !match || unsafePathPattern.test(match[1]) || !hasValidCloudChatToken(req.headers)) {
        res.writeHead(403).end()
        return
      }
      const pin = req.headers["x-openwork-persistent"]
      if (pin !== undefined && (!persistentPin(pin) || match[2] || !/^\/api\/v1\/providers\/ipr_[0-9a-z]{26}\/responses$/.test(match[1]))) {
        res.writeHead(403).end()
        return
      }
      if (!gateway) {
        res.writeHead(503).end()
        return
      }
      const controller = new AbortController()
      res.once("close", () => controller.abort())
      try {
        const response = await request(`${gateway}${match[1]}${match[2] ?? ""}`, {
          method: "POST",
          redirect: "manual",
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(pin ? 86_400_000 : 180_000)]),
          headers: buildGatewayRequestHeaders(req),
          body: Readable.toWeb(req),
          duplex: "half",
        })
        const type = response.headers.get("content-type")?.split(";", 1)[0]?.trim()
        if ((response.status >= 300 && response.status < 400) || !["application/json", "text/event-stream"].includes(type)) {
          await response.body?.cancel()
          res.writeHead(502).end()
          return
        }
        const responseHeaders = { "content-type": type, "cache-control": "no-store" }
        for (const name of forwardedGatewayResponseHeaders) {
          const value = response.headers.get(name)
          if (value !== null) responseHeaders[name] = value
        }
        res.writeHead(response.status, responseHeaders)
        if (!response.body) return res.end()
        await pipeline(Readable.fromWeb(response.body), res)
      } catch {
        if (!res.headersSent) res.writeHead(503).end()
        else res.destroy()
      }
      return
    }

    const path = req.url?.startsWith(prefix) ? req.url.slice(prefix.length) : ""
    if (!routes.has(`${req.method} ${path}`) || req.headers.authorization !== undefined) {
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
          ...(path === "/computers" && req.headers["x-openwork-chat-machines"] === "1" ? { "x-openwork-chat-machines": "1" } : {}),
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
      const responseHeaders = { "content-type": type, "cache-control": "no-store" }
      if (response.status === 429 && (path === "/responses" || path === "/chat/completions")
          && response.headers.get("x-openwork-usage-state") === "blocked") {
        for (const name of chatAllowanceHeaders) {
          const value = response.headers.get(name)
          if (value !== null) responseHeaders[name] = value
        }
      }
      res.writeHead(response.status, responseHeaders)
      if (!response.body) return res.end()
      await pipeline(Readable.fromWeb(response.body), res)
    } catch {
      if (!res.headersSent) res.writeHead(503).end()
      else res.destroy()
    }
  })
}
