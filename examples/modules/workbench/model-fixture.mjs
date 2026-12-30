import { createServer } from "node:http"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { readJson, issueSecret } from "../../../packages/module-host/index.mjs"

export async function fixtureModel({ onRequest = () => {}, output, hold } = {}) {
  const receipts = new Map()
  const token = issueSecret()
  const server = createServer(async (req, res) => {
    try {
      if (req.method !== "POST" || req.headers.authorization !== "Bearer " + token) return res.writeHead(403).end()
      const payload = await readJson(req)
      if (payload.operation !== req.headers["idempotency-key"]) return res.writeHead(400).end()
      const mode = req.url.split("/").at(-1)
      onRequest({ mode, payload })
      if (hold && !(await hold(mode))) return res.writeHead(503).end()
      if (!receipts.has(payload.operation)) {
        const text = payload.text?.trim()
        const corrected = text?.replace(/^[a-z]/, c => c.toUpperCase()).replace(/([^.!?])$/, "$1.")
        const result = output ? output(mode, payload) : mode === "correct" ? corrected
          : mode === "embed" ? [0.1, 0.7, 0.2] : mode === "guide" ? "Next step: " + text : text ?? "Fixture response"
        receipts.set(payload.operation, { operation: payload.operation, cents: payload.ceiling, result })
      }
      res.setHeader("Content-Type", "application/json")
      res.end(JSON.stringify(receipts.get(payload.operation)))
    } catch { res.writeHead(400).end() }
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  return {
    token, receipts, origin: "http://127.0.0.1:" + server.address().port,
    deduplication: { generation: randomUUID(), retryWindowMs: 900_000 },
    close: () => new Promise(resolve => { server.close(resolve); server.closeAllConnections() }),
  }
}
