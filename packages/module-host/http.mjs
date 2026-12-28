import { createServer } from "node:http"
import { once } from "node:events"
import { z } from "zod"
import { Fault, check, parse, name, id } from "./protocol.mjs"

const invocation = z.strictObject({ action: name, input: z.unknown(), request: id })

export async function readJson(request, max = 1_048_576) {
  check(request.headers["content-type"]?.split(";")[0].trim() === "application/json", "invalid_media", "Use a JSON body.", 415)
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    check(size <= max, "too_large", "The request is too large.", 413)
    chunks.push(chunk)
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")) }
  catch { throw new Fault(400, "invalid_json", "Check your JSON.") }
}

export async function listen(host, { port = 0, assets = new Map(), onError = () => {} } = {}) {
  const server = createServer({ requestTimeout: 10_000, headersTimeout: 5000 }, async (req, res) => {
    res.setHeader("Cache-Control", "no-store")
    res.setHeader("Referrer-Policy", "no-referrer")
    res.setHeader("X-Content-Type-Options", "nosniff")
    res.setHeader("Content-Security-Policy", "default-src 'none'; connect-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob:; media-src 'self' blob:; worker-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'")
    res.setHeader("Content-Type", "application/json")
    try {
      check(req.headers.host === address && (!req.headers.origin || req.headers.origin === origin), "origin")
      const file = assets.get(req.url)
      if (file && req.method === "GET") {
        res.setHeader("Content-Type", file.type)
        res.end(file.body)
        return
      }
      const secret = /^Bearer ([a-zA-Z0-9_-]{43})$/.exec(req.headers.authorization ?? "")?.[1]
      check(secret, "unauthorized", "Sign in to continue.", 401)
      if (req.method === "GET" && req.url === "/v1/actions") {
        res.end(JSON.stringify(host.discover(secret)))
        return
      }
      check(req.method === "POST" && req.url === "/v1/call", "not_found", "Unknown endpoint.", 404)
      const { action, input, request } = parse(invocation, await readJson(req))
      res.end(JSON.stringify(await host.invoke(secret, action, input, request, true)))
    } catch (reason) {
      const error = reason instanceof Fault ? reason : new Fault(500, "operation_failed", "The operation could not finish.")
      if (error !== reason) onError(reason)
      res.statusCode = error.status
      res.end(JSON.stringify({ code: error.code, message: error.message }))
    }
  })
  server.listen(port, "127.0.0.1")
  await once(server, "listening")
  const address = "127.0.0.1:" + server.address().port
  const origin = "http://" + address
  return { origin, close: () => new Promise((resolve, reject) => {
    server.close(reason => reason ? reject(reason) : resolve())
    server.closeAllConnections()
  }) }
}
