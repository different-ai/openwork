import { check, Fault, id } from "../protocol.mjs"
import { parseJSON } from "./wire-json.mjs"

const byteLimit = 1_048_576
const invalid = () => new Fault(400, "invalid_backend", "Check the backend binding and credentials.")
const failed = () => new Fault(502, "backend_failed", "The backend did not return a valid response.")
const cancelled = () => new Fault(409, "cancelled", "The request was cancelled.")

function pinnedOrigin(origin) {
  // Match loopback literally, before URL normalizes integer, octal or abbreviated IPs.
  if (typeof origin !== "string" || !/^https?:\/\/[^\s/?#@\\]+\/?$/.test(origin)) throw invalid()
  if (!origin.startsWith("https://") && !/^http:\/\/(?:127\.0\.0\.1|\[::1\])(?::\d+)?\/?$/.test(origin)) throw invalid()
  try { return new URL(origin).origin }
  catch { throw invalid() }
}

async function readResponse(response, signal, binary) {
  const reader = response.body?.getReader()
  if (!reader) throw failed()
  const stop = () => { void reader.cancel().catch(() => {}) }
  signal.addEventListener("abort", stop, { once: true })
  try {
    const type = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase()
    if (signal.aborted || response.status !== 200 || response.redirected || type !== (binary ? "application/octet-stream" : "application/json")
      || Number(response.headers.get("content-length")) > byteLimit) throw failed()

    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
    const chunks = []
    let size = 0, text = ""
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > byteLimit) throw failed()
      if (binary) chunks.push(value)
      else text += decoder.decode(value, { stream: true })
    }
    if (signal.aborted) throw cancelled()
    if (binary) {
      if (!size) throw failed()
      const bytes = new Uint8Array(size)
      let offset = 0
      for (const chunk of chunks) {
        bytes.set(chunk, offset)
        offset += chunk.length
      }
      return bytes
    }
    const body = parseJSON(text + decoder.decode())
    if (!body || typeof body !== "object" || Array.isArray(body)) throw failed()
    return body
  } catch (error) {
    stop()
    throw error
  } finally {
    signal.removeEventListener("abort", stop)
    reader.releaseLock()
  }
}

function backend(origin, send, token, timeoutMs = 30_000) {
  if (typeof send !== "function" || typeof token !== "string" || !/^[A-Za-z0-9._~+/-]+=*$/.test(token)
    || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 300_000) throw invalid()

  async function exchange(path, call, signal, binary = false) {
    if (signal?.aborted) throw cancelled()
    let body
    if (call !== undefined) {
      try { body = JSON.stringify(call) }
      catch { throw new Fault(400, "invalid", "Use a JSON request.") }
      check(body, "invalid", "Use a JSON request.", 400)
      check(new TextEncoder().encode(body).byteLength <= byteLimit, "too_large", "The request is too large.", 413)
    }
    const controller = new AbortController()
    const stop = () => controller.abort()
    const timer = setTimeout(stop, timeoutMs)
    signal?.addEventListener("abort", stop, { once: true })
    try {
      const request = new Request(origin + path, {
        method: call === undefined ? "GET" : "POST",
        headers: { Authorization: "Bearer " + token, Accept: binary ? "application/octet-stream" : "application/json",
          ...(body && { "Content-Type": "application/json" }) },
        body, redirect: "manual", credentials: "omit", cache: "no-store", signal: controller.signal,
      })
      // Enforce the same deadline for headers and body, even if a binding ignores the signal.
      const aborted = new Promise((_, reject) => controller.signal.addEventListener("abort", reject, { once: true }))
      const work = async () => readResponse(await send(request), controller.signal, binary)
      return await Promise.race([work(), aborted])
    } catch {
      if (signal?.aborted) throw cancelled()
      if (controller.signal.aborted) throw new Fault(504, "backend_timeout", "The backend did not respond in time.")
      throw failed()
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener("abort", stop)
    }
  }

  return Object.freeze({
    // Exact paths only. The remote service never chooses a transport destination.
    channel: (call, { signal } = {}) => exchange("/v1/channel", call, signal, call.operation.op === "next"),
    machine: (call, { signal } = {}) => exchange("/v1/machine", call, signal, call.operation.op === "file"),
    describe: ({ signal } = {}) => exchange("/v1/describe", undefined, signal),
    async invokeWorkspace(call, workspace, { signal } = {}) {
      check(id.safeParse(call.requestId).success, "invalid", "Supply a valid OpenWork request ID.", 400)
      const body = await exchange("/v1/invoke", { ...call, workspace }, signal)
      if (body.requestId !== call.requestId || !Object.hasOwn(body, "result") ||
        Object.keys(body).some(key => !["requestId", "result", "mutation"].includes(key))) throw failed()
      return { result: body.result, mutation: body.mutation }
    },
    async invoke(call, { signal } = {}) {
      const requestId = call?.requestId
      check(id.safeParse(requestId).success, "invalid", "Supply a request ID.", 400)
      const body = await exchange("/v1/invoke", call, signal)
      if (Object.keys(body).length !== 2 || !Object.hasOwn(body, "requestId") || body.requestId !== requestId
        || !Object.hasOwn(body, "result")) throw failed()
      return body.result
    },
  })
}

export function remoteBackend({ origin, token, fetch = globalThis.fetch, timeoutMs } = {}) {
  return backend(pinnedOrigin(origin), fetch, token, timeoutMs)
}

export function workerdBackend({ service, token, timeoutMs } = {}) {
  if (typeof service?.fetch !== "function") throw invalid()
  return backend("https://backend.invalid", service.fetch.bind(service), token, timeoutMs)
}
