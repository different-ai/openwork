export type ModelAttemptOutcome = "ok" | "error" | "timeout" | "cancelled"

export type ModelAttemptEvent =
  | { phase: "started"; key: object; at: number }
  | { phase: "opened"; key: object; at: number; ms: number; httpStatus: number; requestId: string | null }
  | { phase: "ended"; key: object; at: number; ms: number; outcome: ModelAttemptOutcome; httpStatus: number | null; requestId: string | null; error: unknown }

export type ModelAttemptObserver = (event: ModelAttemptEvent) => void

const REQUEST_ID = /^[A-Za-z0-9_-]{8,64}$/

function outcomeOf(signal: AbortSignal | null | undefined): ModelAttemptOutcome {
  if (!signal?.aborted) return "error"
  const reason: unknown = signal.reason
  return reason instanceof Error && /timed out|went quiet/.test(reason.message) ? "timeout" : "cancelled"
}

export function observedFetch(base: typeof fetch, observer: ModelAttemptObserver | undefined, now: () => number = Date.now): typeof fetch {
  if (!observer) return base
  const tell = (event: ModelAttemptEvent) => {
    try {
      observer(event)
    } catch {
      return
    }
  }
  return async (input, init) => {
    const key = {}
    const startedAt = now()
    tell({ phase: "started", key, at: startedAt })
    let response: Response
    try {
      response = await base(input, init)
    } catch (error) {
      tell({ phase: "ended", key, at: now(), ms: now() - startedAt, outcome: outcomeOf(init?.signal), httpStatus: null, requestId: null, error })
      throw error
    }
    const header = response.headers.get("x-openwork-request-id") ?? response.headers.get("request-id")
    const requestId = header && REQUEST_ID.test(header) ? header : null
    const httpStatus = response.status
    tell({ phase: "opened", key, at: now(), ms: now() - startedAt, httpStatus, requestId })
    let settled = false
    const ended = (outcome: ModelAttemptOutcome, error: unknown) => {
      if (settled) return
      settled = true
      tell({ phase: "ended", key, at: now(), ms: now() - startedAt, outcome, httpStatus, requestId, error })
    }
    if (!response.body) {
      ended(response.ok ? "ok" : "error", null)
      return response
    }
    const reader = response.body.getReader()
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const { value, done } = await reader.read()
          if (done) {
            ended(response.ok ? "ok" : "error", null)
            controller.close()
            return
          }
          controller.enqueue(value)
        } catch (error) {
          ended(outcomeOf(init?.signal), error)
          controller.error(error)
        }
      },
      async cancel(reason) {
        ended(outcomeOf(init?.signal) === "timeout" ? "timeout" : "cancelled", reason)
        await reader.cancel(reason)
      },
    })
    return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers })
  }
}
