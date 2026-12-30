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
        if (file.type.startsWith("video/") || file.type.startsWith("audio/")) {
          const length = file.body.length
          res.setHeader("Accept-Ranges", "bytes")
          if (req.headers.range) {
            const match = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range)
            const start = match ? Number(match[1]) : -1
            const end = match?.[2] ? Math.min(Number(match[2]), length - 1) : length - 1
            if (start < 0 || end < start) {
              res.writeHead(416, { "Content-Range": "bytes */" + length }).end()
              return
            }
            res.writeHead(206, { "Content-Range": "bytes " + start + "-" + end + "/" + length, "Content-Length": end - start + 1 })
            res.end(file.body.subarray(start, end + 1))
            return
          }
        }
        res.end(file.body)
        return
      }
      const secret = /^Bearer ([a-zA-Z0-9_-]{43})$/.exec(req.headers.authorization ?? "")?.[1]
      check(secret, "unauthorized", "Sign in to continue.", 401)
      if (req.method === "GET" && req.url === "/v1/actions") {
        res.end(JSON.stringify(await host.discover(secret)))
        return
      }
      check(req.method === "POST" && req.url === "/v1/call", "not_found", "Unknown endpoint.", 404)
      const requestLife = new AbortController()
      res.once("close", () => { if (!res.writableEnded) requestLife.abort() })
      const { action, input, request } = parse(invocation, await readJson(req))
      res.end(JSON.stringify(await host.invoke(secret, action, input, request, true, { signal: requestLife.signal })))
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
