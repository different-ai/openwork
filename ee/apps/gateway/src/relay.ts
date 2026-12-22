import { randomUUID } from "node:crypto"
import { hasNoTransformCacheControl } from "@openwork-ee/gateway-upstreams/egress"

export { hasNoTransformCacheControl }

export class GatewayUpstreamRejection {
  readonly status = 502

  constructor(
    readonly errorCode: "upstream_no_transform" | "upstream_unsupported_content_encoding",
    readonly message: string,
  ) {}
}

export function responseTransformationRejection(headers: Headers): GatewayUpstreamRejection | null {
  if (hasNoTransformCacheControl(headers.get("cache-control"))) {
    return new GatewayUpstreamRejection("upstream_no_transform", "The provider does not allow the response to be transformed.")
  }
  if (!isIdentityContentEncoding(headers.get("content-encoding"))) {
    return new GatewayUpstreamRejection("upstream_unsupported_content_encoding", "The provider returned an unsupported response encoding.")
  }
  return null
}

export function responseTransformationError(headers: Headers): string | null {
  return responseTransformationRejection(headers)?.message ?? null
}

export type StreamHooks = {
  chunk(value: Uint8Array): void
  done(): void
  fail(reason?: unknown): void
}

export type TrackStreamOptions = {
  sseKeepaliveMs?: number
  leadingHeartbeatEmitted?: boolean | (() => boolean)
}

const SSE_KEEPALIVE = new TextEncoder().encode(": keepalive\n\n")
const UTF8_BOM = new Uint8Array([0xef, 0xbb, 0xbf])

function concatBytes(first: Uint8Array, second: Uint8Array): Uint8Array {
  const combined = new Uint8Array(first.byteLength + second.byteLength)
  combined.set(first, 0)
  combined.set(second, first.byteLength)
  return combined
}

export function isIdentityContentEncoding(contentEncoding: string | null) {
  if (!contentEncoding) return true
  const codings = contentEncoding
    .split(",")
    .map((part) => part.replace(/^[\t ]+|[\t ]+$/g, "").toLowerCase())
    .filter(Boolean)
  return codings.every((coding) => coding === "identity")
}

export function rewrittenResponseHeaders(source: Headers): Headers {
  const headers = new Headers(source)
  for (const name of ["content-length", "content-encoding", "etag", "content-md5", "content-digest", "repr-digest"]) headers.delete(name)
  return headers
}

export function createLeadingUtf8BomStripper() {
  let pending = new Uint8Array(0)
  let done = false

  return {
    push(chunk: Uint8Array): Uint8Array {
      if (done || chunk.byteLength === 0) return chunk
      const combined = pending.byteLength > 0 ? concatBytes(pending, chunk) : chunk
      const checkLen = Math.min(combined.byteLength, UTF8_BOM.byteLength)
      for (let i = 0; i < checkLen; i += 1) {
        if (combined[i] !== UTF8_BOM[i]) {
          done = true
          pending = new Uint8Array(0)
          return combined
        }
      }
      if (combined.byteLength < UTF8_BOM.byteLength) {
        pending = combined.slice()
        return new Uint8Array(0)
      }
      done = true
      pending = new Uint8Array(0)
      return combined.subarray(UTF8_BOM.byteLength)
    },
    flush(): Uint8Array {
      done = true
      if (pending.byteLength === 0) return pending
      const remaining = pending
      pending = new Uint8Array(0)
      return remaining
    },
  }
}

type SseBoundaryState = "boundary" | "boundary_cr" | "comment" | "in_line" | "line_cr" | "line_end" | "blank_cr"

export function createSseFrameBoundaryTracker() {
  let state: SseBoundaryState = "boundary"
  return {
    push(chunk: Uint8Array) {
      for (let i = 0; i < chunk.byteLength; i += 1) {
        const byte = chunk[i]
        switch (state) {
          case "boundary":
            if (byte === 0x0a) state = "boundary"
            else if (byte === 0x0d) state = "boundary_cr"
            else if (byte === 0x3a) state = "comment"
            else state = "in_line"
            break
          case "boundary_cr":
            if (byte === 0x0a) state = "boundary"
            else if (byte === 0x0d) state = "boundary_cr"
            else if (byte === 0x3a) state = "comment"
            else state = "in_line"
            break
          case "comment":
            if (byte === 0x0a) state = "boundary"
            else if (byte === 0x0d) state = "boundary_cr"
            break
          case "in_line":
            if (byte === 0x0a) state = "line_end"
            else if (byte === 0x0d) state = "line_cr"
            break
          case "line_cr":
            if (byte === 0x0a) state = "line_end"
            else if (byte === 0x0d) state = "blank_cr"
            else state = "in_line"
            break
          case "line_end":
            if (byte === 0x0a) state = "boundary"
            else if (byte === 0x0d) state = "blank_cr"
            else state = "in_line"
            break
          case "blank_cr":
            if (byte === 0x0a) state = "boundary"
            else if (byte === 0x0d) state = "blank_cr"
            else state = "in_line"
            break
        }
      }
    },
    get atBoundary() {
      return state === "boundary"
    },
  }
}

export function upstreamLifetime(signal: AbortSignal, timeoutMs = 30 * 60_000) {
  const controller = new AbortController()
  let timedOut = false
  const abort = () => controller.abort()
  signal.addEventListener("abort", abort, { once: true })
  if (signal.aborted) abort()
  const timer = setTimeout(() => { timedOut = true; abort() }, timeoutMs)
  timer.unref?.()
  return {
    signal: controller.signal,
    get timedOut() { return timedOut },
    abort,
    dispose() { clearTimeout(timer); signal.removeEventListener("abort", abort) },
  }
}

export type UpstreamFetchFailure = {
  outcome: "client_aborted" | "upstream_unreachable"
  status: 502 | 504
  code: "request_cancelled" | "upstream_timeout" | "upstream_unreachable"
  message: string
  cause: string | undefined
}

const NETWORK_CAUSES: Record<string, string> = {
  ENOTFOUND: "its address could not be found",
  EAI_AGAIN: "its address could not be looked up",
  ECONNREFUSED: "it refused the connection",
  ECONNRESET: "the connection was dropped",
  EPIPE: "the connection was dropped",
  UND_ERR_SOCKET: "the connection was dropped",
  UND_ERR_CLOSED: "the connection was dropped",
  ETIMEDOUT: "the connection timed out",
  UND_ERR_CONNECT_TIMEOUT: "the connection timed out",
  UND_ERR_HEADERS_TIMEOUT: "it took too long to answer",
  EHOSTUNREACH: "the network path to it is down",
  ENETUNREACH: "the network path to it is down",
  CERT_HAS_EXPIRED: "its security certificate has expired",
  DEPTH_ZERO_SELF_SIGNED_CERT: "its security certificate could not be verified",
  SELF_SIGNED_CERT_IN_CHAIN: "its security certificate could not be verified",
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: "its security certificate could not be verified",
  ERR_TLS_CERT_ALTNAME_INVALID: "its security certificate does not match its address",
}

function networkErrorCode(error: unknown): string | undefined {
  for (let current = error, depth = 0; current && depth < 4; depth++) {
    if (typeof current !== "object") break
    const code = "code" in current ? current.code : undefined
    if (typeof code === "string" && /^[\w.-]{1,64}$/.test(code)) return code
    current = "cause" in current ? current.cause : undefined
  }
  return undefined
}

export function describeUpstreamFetchFailure(error: unknown, input: { clientAborted: boolean; timedOut: boolean; target: string }): UpstreamFetchFailure {
  const cause = networkErrorCode(error) ?? (error instanceof Error && error.name !== "Error" ? error.name : undefined)
  if (input.clientAborted && !input.timedOut) {
    return { outcome: "client_aborted", status: 502, code: "request_cancelled", message: "Request cancelled.", cause }
  }
  if (input.timedOut) {
    return { outcome: "upstream_unreachable", status: 504, code: "upstream_timeout", message: `${input.target} took too long to respond. Your work is preserved; try again.`, cause }
  }
  const reason = cause === "InferenceEgressError" ? "its address is not allowed" : cause ? NETWORK_CAUSES[cause] : undefined
  return {
    outcome: "upstream_unreachable",
    status: 502,
    code: "upstream_unreachable",
    message: `Couldn't reach ${input.target}${reason ? `: ${reason}` : ""}. Your work is preserved; try again in a moment.`,
    cause,
  }
}

export class RequestBodyLimitError extends Error {}

export async function readBoundedBody(request: Pick<Request, "body" | "signal">, maxBytes = 32 * 1024 * 1024): Promise<Uint8Array<ArrayBuffer>> {
  if (!request.body) return new Uint8Array()
  const lifetime = upstreamLifetime(request.signal)
  const reader = request.body.getReader()
  const abort = () => { void reader.cancel().catch(() => {}) }
  lifetime.signal.addEventListener("abort", abort, { once: true })
  if (lifetime.signal.aborted) abort()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    lifetime.signal.throwIfAborted()
    while (true) {
      const chunk = await reader.read()
      lifetime.signal.throwIfAborted()
      if (chunk.done) break
      size += chunk.value.byteLength
      if (size > maxBytes) {
        abort()
        throw new RequestBodyLimitError("Request body exceeds the gateway limit")
      }
      chunks.push(chunk.value)
    }
    const body = new Uint8Array(size)
    let offset = 0
    for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength }
    return body
  } finally {
    lifetime.signal.removeEventListener("abort", abort)
    lifetime.dispose()
    reader.releaseLock()
  }
}

export function buildRequestId() {
  return randomUUID().replaceAll("-", "")
}

export function isJsonContentType(contentType: string | null) {
  if (!contentType) return false
  const mediaType = contentType.split(";")[0].trim().toLowerCase()
  if (mediaType === "application/json") return true
  const applicationPrefix = "application/"
  const jsonSuffix = "+json"
  return mediaType.startsWith(applicationPrefix)
    && mediaType.endsWith(jsonSuffix)
    && mediaType.length > applicationPrefix.length + jsonSuffix.length
}

export function isEventStreamContentType(contentType: string | null) {
  return contentType?.split(";")[0].trim().toLowerCase() === "text/event-stream"
}

export function trackStream(
  body: ReadableStream<Uint8Array>,
  hooks: StreamHooks,
  lifetime?: ReturnType<typeof upstreamLifetime>,
  options?: TrackStreamOptions,
) {
  const reader = body.getReader()
  const keepaliveMs = options?.sseKeepaliveMs !== undefined && Number.isFinite(options.sseKeepaliveMs) && options.sseKeepaliveMs > 0
    ? options.sseKeepaliveMs
    : null
  const boundary = keepaliveMs !== null ? createSseFrameBoundaryTracker() : null
  let hasReceivedUpstreamBytes = false
  let bomStripper: ReturnType<typeof createLeadingUtf8BomStripper> | null = null
  let ended = false
  let keepaliveTimer: ReturnType<typeof setTimeout> | undefined
  let lastActivityAt = performance.now()
  const stopKeepalive = () => {
    if (keepaliveTimer !== undefined) {
      clearTimeout(keepaliveTimer)
      keepaliveTimer = undefined
    }
  }
  const observe = (run: () => void) => { try { run() } catch {} }
  const finish = (failed: boolean, reason?: unknown) => {
    if (ended) return
    ended = true
    stopKeepalive()
    lifetime?.signal.removeEventListener("abort", abort)
    lifetime?.dispose()
    if (failed) observe(() => hooks.fail(reason))
    else observe(hooks.done)
  }
  let streamController: ReadableStreamDefaultController<Uint8Array>
  const scheduleKeepalive = (delayMs: number) => {
    if (ended || keepaliveMs === null) return
    stopKeepalive()
    keepaliveTimer = setTimeout(() => {
      keepaliveTimer = undefined
      if (ended || keepaliveMs === null) return
      const elapsed = performance.now() - lastActivityAt
      if (elapsed < keepaliveMs) {
        scheduleKeepalive(Math.max(1, Math.ceil(keepaliveMs - elapsed)))
        return
      }
      if (boundary?.atBoundary && (streamController.desiredSize === null || streamController.desiredSize >= 0)) {
        try {
          streamController.enqueue(SSE_KEEPALIVE)
          if (!hasReceivedUpstreamBytes && bomStripper === null) {
            bomStripper = createLeadingUtf8BomStripper()
          }
          lastActivityAt = performance.now()
        } catch {
          stopKeepalive()
          return
        }
      }
      scheduleKeepalive(keepaliveMs)
    }, delayMs)
    keepaliveTimer.unref?.()
  }
  const abort = () => {
    if (ended) return
    finish(true)
    try {
      if (lifetime?.timedOut) streamController.error(new Error("Inference upstream timed out"))
      else streamController.close()
    } catch {}
    void reader.cancel().catch(() => {})
  }
  return new ReadableStream<Uint8Array>({
    start(controller) {
      streamController = controller
      lifetime?.signal.addEventListener("abort", abort, { once: true })
      if (lifetime?.signal.aborted) {
        abort()
        return
      }
      if (keepaliveMs !== null) {
        lastActivityAt = performance.now()
        scheduleKeepalive(keepaliveMs)
      }
    },
    async pull(controller) {
      while (!ended) {
        try {
          const chunk = await reader.read()
          if (ended) return
          if (chunk.done) {
            const trailing = bomStripper?.flush()
            if (trailing && trailing.byteLength > 0) {
              boundary?.push(trailing)
              controller.enqueue(trailing)
            }
            finish(false)
            controller.close()
            return
          }
          if (chunk.value.byteLength === 0) continue
          if (!hasReceivedUpstreamBytes) {
            hasReceivedUpstreamBytes = true
            const hadLeadingHeartbeat = typeof options?.leadingHeartbeatEmitted === "function"
              ? options.leadingHeartbeatEmitted()
              : Boolean(options?.leadingHeartbeatEmitted)
            if (hadLeadingHeartbeat && bomStripper === null) {
              bomStripper = createLeadingUtf8BomStripper()
            }
          }
          lastActivityAt = performance.now()
          observe(() => hooks.chunk(chunk.value))
          const out = bomStripper ? bomStripper.push(chunk.value) : chunk.value
          if (out.byteLength === 0) continue
          boundary?.push(out)
          controller.enqueue(out)
          return
        } catch {
          if (ended) return
          finish(true)
          lifetime?.abort()
          controller.error(new Error("Inference upstream body failed"))
          return
        }
      }
    },
    async cancel(reason: unknown) {
      lifetime?.signal.removeEventListener("abort", abort)
      lifetime?.abort()
      finish(true, reason)
      await reader.cancel(reason).catch(() => {})
    },
  }, { highWaterMark: 0 })
}
