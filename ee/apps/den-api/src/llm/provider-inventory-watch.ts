import { ProviderInventoryError } from "./provider-inventory-error.js"

export const PROVIDER_INVENTORY_POLL_MS = 2_000
export const PROVIDER_INVENTORY_FALLBACK_INITIAL_MS = 15_000
export const PROVIDER_INVENTORY_FALLBACK_JITTER_MS = 5_000
export const PROVIDER_INVENTORY_SLOW_READ_MS = 1_000
export const PROVIDER_INVENTORY_MAX_AGE_MS = 60_000
export const PROVIDER_INVENTORY_HEARTBEAT_MS = 15_000
export const PROVIDER_INVENTORY_TIMEOUT_MS = 5_000

export type InventoryWatchClock = {
  now: () => number
  schedule: (callback: () => void, ms: number) => () => void
}
const clock: InventoryWatchClock = {
  now: Date.now,
  schedule(callback, ms) {
    const timer = setTimeout(callback, ms)
    timer.unref?.()
    return () => clearTimeout(timer)
  },
}

export async function providerInventoryEvents(input: {
  request: Request
  expiresAt: number
  read: () => Promise<string>
  marker?: () => Promise<string | null>
  subscribe?: (onChange: () => void) => () => void
  jitter?: () => number
  clock?: InventoryWatchClock
  onClose?: () => void
}): Promise<Response> {
  const time = input.clock ?? clock
  const random = input.jitter ?? Math.random
  const fallbackPollInterval = (baseMs: number) => {
    const sample = random()
    const clamped = Number.isFinite(sample) ? Math.max(0, Math.min(1, sample)) : 0
    const jitter = Math.floor(clamped * PROVIDER_INVENTORY_FALLBACK_JITTER_MS)
    if (baseMs >= PROVIDER_INVENTORY_MAX_AGE_MS) {
      return Math.max(PROVIDER_INVENTORY_FALLBACK_INITIAL_MS, PROVIDER_INVENTORY_MAX_AGE_MS - jitter)
    }
    return Math.min(PROVIDER_INVENTORY_MAX_AGE_MS, baseMs + jitter)
  }
  const operations = new AbortController()
  const signal = operations.signal
  let pollTimer: (() => void) | undefined
  let expiryTimer: (() => void) | undefined
  let unsubscribe: (() => void) | undefined
  let stream: ReadableStreamDefaultController<Uint8Array> | undefined
  let stopped = false
  const stop = () => {
    if (stopped) return
    stopped = true
    operations.abort()
    pollTimer?.()
    expiryTimer?.()
    unsubscribe?.()
    unsubscribe = undefined
    input.request.signal.removeEventListener("abort", close)
    input.onClose?.()
  }
  const close = () => {
    if (stopped) return
    stop()
    stream?.close()
  }
  const timedOut = new ProviderInventoryError("timeout")
  const checked = async <T>(check: () => Promise<T>) => {
    signal.throwIfAborted()
    let cancelTimeout: (() => void) | undefined
    let onAbort: (() => void) | undefined
    const deadline = new Promise<never>((_resolve, reject) => {
      cancelTimeout = time.schedule(() => reject(timedOut), PROVIDER_INVENTORY_TIMEOUT_MS)
      onAbort = () => reject(signal.reason)
      signal.addEventListener("abort", onAbort, { once: true })
    })
    try {
      return await Promise.race([check(), deadline])
    } finally {
      cancelTimeout?.()
      if (onAbort) signal.removeEventListener("abort", onAbort)
    }
  }
  const readMarker = async () => input.marker
    ? await checked(input.marker).catch((error: unknown) => { if (error === timedOut) return null; throw error })
    : null
  input.request.signal.addEventListener("abort", close, { once: true })
  if (input.request.signal.aborted) close()
  const expires = () => !Number.isFinite(input.expiresAt) || input.expiresAt <= time.now()
  let stage: "marker" | "revision" | "stream" = "marker"
  try {
    signal.throwIfAborted()
    if (expires()) throw new ProviderInventoryError("session_expired")
    let seenMarker = await readMarker()
    stage = "revision"
    let readAt = time.now()
    let fallbackBaseMs = PROVIDER_INVENTORY_FALLBACK_INITIAL_MS
    let revision = await checked(input.read)
    stage = "stream"
    if (seenMarker === null && time.now() - readAt >= PROVIDER_INVENTORY_SLOW_READ_MS) {
      fallbackBaseMs = Math.min(PROVIDER_INVENTORY_MAX_AGE_MS, fallbackBaseMs * 2)
    }
    let fallbackIntervalMs = fallbackPollInterval(fallbackBaseMs)
    signal.throwIfAborted()
    if (expires()) throw new ProviderInventoryError("session_expired")
    let heartbeatAt = time.now()
    let polling = false
    let refreshRequested = false
    const encoder = new TextEncoder()
    const emit = (value: string) => {
      if (!stream || stopped) return
      if (stream.desiredSize !== null && stream.desiredSize <= 0) return close()
      stream.enqueue(encoder.encode(value))
    }
    const changed = () => emit(`event: inventory.changed\ndata: ${JSON.stringify({ revision })}\n\n`)
    const nextPollDelay = () => {
      if (seenMarker !== null) return PROVIDER_INVENTORY_POLL_MS
      const now = time.now()
      const nextReadIn = Math.max(1, readAt + fallbackIntervalMs - now)
      const nextHeartbeatIn = Math.max(1, heartbeatAt + PROVIDER_INVENTORY_HEARTBEAT_MS - now)
      return Math.min(nextReadIn, nextHeartbeatIn)
    }
    const scheduleNext = () => {
      pollTimer?.()
      pollTimer = undefined
      if (!stopped) pollTimer = time.schedule(() => void poll(), nextPollDelay())
    }
    const poll = async (force = false) => {
      if (stopped) return
      if (polling) {
        if (force) refreshRequested = true
        return
      }
      polling = true
      pollTimer?.()
      pollTimer = undefined
      try {
        do {
          const forced = force || refreshRequested
          force = false
          refreshRequested = false
          const marker = await readMarker()
          if (stopped) return
          const now = time.now()
          const age = now - readAt
          const stale = forced
            || age >= PROVIDER_INVENTORY_MAX_AGE_MS
            || (marker !== null ? marker !== seenMarker : age >= fallbackIntervalMs)
          seenMarker = marker
          if (stale) readAt = now
          const readStartedAt = time.now()
          const next = stale ? await checked(input.read) : revision
          const readDurationMs = time.now() - readStartedAt
          if (stopped) return
          if (expires()) return close()
          const revisionChanged = next !== revision
          if (revisionChanged) { revision = next; changed() }
          if (marker !== null) {
            fallbackBaseMs = PROVIDER_INVENTORY_FALLBACK_INITIAL_MS
            fallbackIntervalMs = fallbackPollInterval(fallbackBaseMs)
          } else if (stale) {
            fallbackBaseMs = revisionChanged && readDurationMs < PROVIDER_INVENTORY_SLOW_READ_MS
              ? PROVIDER_INVENTORY_FALLBACK_INITIAL_MS
              : Math.min(PROVIDER_INVENTORY_MAX_AGE_MS, fallbackBaseMs * 2)
            fallbackIntervalMs = fallbackPollInterval(fallbackBaseMs)
          }
          if (time.now() - heartbeatAt >= PROVIDER_INVENTORY_HEARTBEAT_MS) {
            heartbeatAt = time.now()
            emit(": heartbeat\n\n")
          }
        } while (!stopped && refreshRequested)
        scheduleNext()
      } catch { close() }
      finally { polling = false }
    }
    return new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        stream = controller
        changed()
        expiryTimer = time.schedule(close, Math.min(input.expiresAt - time.now(), 2_147_483_647))
        unsubscribe = input.subscribe?.(() => {
          if (!stopped) void poll(true)
        })
        scheduleNext()
      },
      cancel() { stop() },
    }), { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-store", "X-Accel-Buffering": "no" } })
  } catch (error) {
    stop()
    if (input.request.signal.aborted && error === signal.reason) throw new ProviderInventoryError("cancelled")
    if (error instanceof ProviderInventoryError) throw error
    throw new ProviderInventoryError(stage, { cause: error })
  }
}
