import type { Env, Hono } from "hono"
import { addAuditRequestResource, attributeAuditRequest, auditRequestMiddleware, auditServiceAttribution } from "../audit/request-capture.js"
import { authorizeServiceHost } from "../computers/service-host.js"
import { serviceMailbox } from "../computers/service-mailbox.js"
import { exchangeSchema, MAX_COMPUTER_CONTROL_BYTES, type ComputerScope } from "../computers/service-protocol.js"
import { withPrimaryReads } from "../read-routing.js"
import { withRequestReads } from "../request-reads.js"

export const computerServiceExchangePath = "/v1/computer-services/exchange"
const maxBodyBytes = MAX_COMPUTER_CONTROL_BYTES + 1024

async function readExchangeBody(request: Request): Promise<
  { status: 200; value: unknown } | { status: 400 | 413 }
> {
  if (!request.body) return { status: 400 }
  if (Number(request.headers.get("content-length")) > maxBodyBytes) return { status: 413 }

  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(5_000)])
  const reader = request.body.getReader()
  const cancel = () => { void reader.cancel().catch(() => {}) }
  signal.addEventListener("abort", cancel, { once: true })
  try {
    const decoder = new TextDecoder("utf-8", { fatal: true })
    let bytes = 0
    let text = ""
    while (!signal.aborted) {
      const { done, value } = await reader.read()
      if (signal.aborted) break
      if (done) return { status: 200, value: JSON.parse(text + decoder.decode()) }
      bytes += value.byteLength
      if (bytes > maxBodyBytes) return { status: 413 }
      text += decoder.decode(value, { stream: true })
    }
    return { status: 400 }
  } catch {
    return { status: 400 }
  } finally {
    signal.removeEventListener("abort", cancel)
    cancel()
    reader.releaseLock()
  }
}

function authorize(scope: ComputerScope, token: string) {
  return withPrimaryReads(() => withRequestReads(() => authorizeServiceHost(scope, token)))
}

export function registerComputerServiceRoutes<T extends Env>(app: Hono<T>) {
  app.post(computerServiceExchangePath, auditRequestMiddleware, async (c) => {
    c.header("Cache-Control", "no-store")
    if (c.req.url.includes("?")) return c.json({ error: "invalid_request" }, 400)
    const token = /^Bearer ([0-9a-f]{64})$/.exec(c.req.header("Authorization") ?? "")?.[1]
    if (!token) return c.json({ error: "unauthorized" }, 401)
    const type = c.req.header("Content-Type")?.split(";", 1)[0]?.trim().toLowerCase()
    if (type !== "application/json") return c.json({ error: "invalid_request" }, 400)

    try {
      const body = await readExchangeBody(c.req.raw)
      if (body.status !== 200) {
        return body.status === 413 ? c.json({ error: "payload_too_large" }, 413) : c.json({ error: "invalid_request" }, 400)
      }
      const parsed = exchangeSchema.safeParse(body.value)
      if (!parsed.success) return c.json({ error: "invalid_request" }, 400)
      const { organizationId, extensionId, digest, reply } = parsed.data
      if (reply && JSON.stringify(reply).includes(token)) return c.json({ error: "invalid_request" }, 400)
      const scope = { organizationId, extensionId, digest }
      const signal = c.req.raw.signal
      if (!await authorize(scope, token)) return c.json({ error: "unauthorized" }, 401)
      const audited = await attributeAuditRequest(c, {
        organizationId,
        ...auditServiceAttribution("computer-service-host", extensionId),
      })
      if (!audited.ok) return audited.response
      addAuditRequestResource(c, { type: "extension", id: extensionId, relationship: "target" })
      signal.throwIfAborted()
      const job = await serviceMailbox.exchange(scope, reply, signal)
      if (job && !await authorize(scope, token)) return c.json({ error: "unauthorized" }, 401)
      signal.throwIfAborted()
      return c.json({ job })
    } catch {
      return c.json({ error: "unavailable" }, 503)
    }
  })
}
