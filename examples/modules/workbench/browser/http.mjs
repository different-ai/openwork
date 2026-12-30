import { createServer } from "node:http"
import { Readable } from "node:stream"

/** Connect a server-side fetch handler to Node without forwarding caller URLs. */
export function providerServer(provider) {
  return createServer(async (req, res) => {
    const controller = new AbortController()
    res.once("close", () => controller.abort())
    try {
      const request = new Request("http://127.0.0.1" + req.url, {
        method: req.method, headers: req.headers, signal: controller.signal,
        ...(req.method === "POST" && { body: Readable.toWeb(req), duplex: "half" }),
      })
      const result = await provider.fetch(request)
      res.writeHead(result.status, Object.fromEntries(result.headers))
      res.end(Buffer.from(await result.arrayBuffer()))
    } catch { res.writeHead(400).end() }
  })
}
