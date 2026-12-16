import { rootPermission } from "./delegation.mjs"

const maxFrameBytes = 2 * 1024 * 1024
const internalProviders = new Set(["openwork-responses", "openwork-anthropic", "openwork-google"])
const publicTypes = /^(?:server\.connected$|session\.|permission\.|form\.)/

async function publicFrame(bytes, decoder, encoder, allowBOM, rootOf) {
  const text = decoder.decode(bytes)
  const bom = allowBOM && text.startsWith("\uFEFF") ? "\uFEFF" : ""
  const frame = text.slice(bom.length)
  const lines = /[^\r\n]*(\r\n|[\r\n])/g
  const dataLine = /^data(?:: ?([^\r\n]*))?(?![\s\S])/
  const data = []
  for (const [line, ending] of frame.matchAll(lines)) {
    const match = dataLine.exec(line.slice(0, -ending.length))
    if (match) data.push(match[1] ?? "")
  }
  if (!data.length) return bytes

  let payload
  try {
    payload = JSON.parse(data.join("\n"))
  } catch {
    return null
  }
  if (!payload || typeof payload !== "object" || typeof payload.type !== "string") return null
  const childJob = payload.type === "experimental.job.updated" && payload.data?.info?.kind === "subagent"
  if (!publicTypes.test(payload.type) && !childJob) return null

  let changed = false
  if (rootOf && ["permission.asked", "permission.replied"].includes(payload.type) && typeof payload.data?.sessionID === "string") {
    const rootID = await rootOf(payload.data.sessionID).catch(() => null)
    if (!rootID) return null
    if (rootID !== payload.data.sessionID) {
      payload.data = rootPermission(payload.data, rootID)
      changed = true
    }
  }
  let json
  try {
    json = JSON.stringify(payload, (key, value) => {
      if (key === "openworkPromptContext" || key === "openworkServerContext") {
        changed = true
        return undefined
      }
      if (key === "providerID" && internalProviders.has(value)) {
        changed = true
        return "openwork"
      }
      return value
    })
  } catch {
    return null
  }
  if (!changed) return bytes

  let written = false
  const sanitized = encoder.encode(bom + frame.replace(lines, (line, ending) => {
    if (!dataLine.test(line.slice(0, -ending.length))) return line
    if (written) return ""
    written = true
    return `data: ${json}${ending}`
  }))
  return sanitized.length <= maxFrameBytes ? sanitized : null
}

export function publicEventStream(response, { signal, maxMs = 240_000, inboxEvents, rootOf } = {}) {
  const options = {
    status: response.status,
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-store",
      "x-accel-buffering": "no",
    },
  }
  if (!response.body) return new Response(null, options)

  const reader = response.body.getReader()
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true })
  const encoder = new TextEncoder()
  let buffer = new Uint8Array(4096)
  let buffered = 0
  let dropping = false
  let firstInput = true
  let firstOutput = true
  let lineEmpty = true
  let pendingCR = false
  let chunk
  let offset = 0
  let controller
  let stopped = false
  let timer
  let unsubscribe

  function append(bytes) {
    if (dropping) return
    const length = buffered + bytes.length
    if (length > maxFrameBytes) {
      dropping = true
      return
    }
    if (length > buffer.length) {
      const grown = new Uint8Array(Math.min(maxFrameBytes, Math.max(length, buffer.length * 2)))
      grown.set(buffer.subarray(0, buffered))
      buffer = grown
    }
    buffer.set(bytes, buffered)
    buffered = length
  }

  async function flush() {
    const frame = dropping ? null : await publicFrame(buffer.slice(0, buffered), decoder, encoder, firstInput || firstOutput, rootOf)
    if (stopped) return false
    firstInput = false
    dropping = false
    buffered = 0
    if (!frame) return false
    firstOutput = false
    controller.enqueue(frame)
    return true
  }

  async function drain() {
    let start = offset
    while (offset < chunk.length) {
      const byte = chunk[offset]
      if (!pendingCR && byte === 13) {
        pendingCR = true
        offset++
        continue
      }
      if (pendingCR || byte === 10) {
        if (byte === 10) offset++
        pendingCR = false
        const boundary = lineEmpty
        lineEmpty = true
        if (boundary) {
          append(chunk.subarray(start, offset))
          start = offset
          if (await flush() || stopped) return true
        }
        continue
      }
      lineEmpty = false
      offset++
    }
    append(chunk.subarray(start, offset))
    return false
  }

  function stop(cancelUpstream, reason) {
    if (stopped) return
    stopped = true
    clearTimeout(timer)
    unsubscribe?.()
    signal?.removeEventListener("abort", abort)
    const cancellation = cancelUpstream ? reader.cancel(reason).catch(() => {}) : undefined
    reader.releaseLock()
    chunk = null
    buffer = null
    return cancellation
  }

  function abort() {
    controller.close()
    stop(true, signal?.reason)
  }

  return new Response(new ReadableStream({
    start(streamController) {
      controller = streamController
      if (signal?.aborted) return abort()
      signal?.addEventListener("abort", abort, { once: true })
      timer = setTimeout(abort, maxMs)
      unsubscribe = inboxEvents?.subscribe(event => {
        const bytes = encoder.encode(`data: ${JSON.stringify(event)}\n\n`)
        void publicFrame(bytes, decoder, encoder, false).then(frame => {
          if (stopped || !frame) return
          if (controller.desiredSize <= -32) return abort()
          controller.enqueue(frame)
        }).catch(() => {})
      })
    },
    async pull() {
      try {
        while (!stopped) {
          if (chunk && await drain()) return
          chunk = null
          const { done, value } = await reader.read()
          if (stopped) return
          if (done) {
            if (pendingCR && lineEmpty) await flush()
            if (stopped) return
            controller.close()
            stop(false)
            return
          }
          chunk = value
          offset = 0
        }
      } catch (error) {
        if (stopped) return
        controller.error(error)
        stop(true, error)
      }
    },
    cancel(reason) {
      return stop(true, reason)
    },
  }), options)
}
