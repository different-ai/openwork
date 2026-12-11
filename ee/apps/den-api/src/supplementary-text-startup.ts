import type { HttpBindings, Http2Bindings } from "@hono/node-server"
import { isTransientDbConnectionError, setSupplementaryTextFolding } from "@openwork-ee/den-db"
import { setTimeout as sleep } from "node:timers/promises"

const ATTEMPT_TIMEOUT_MS = 15_000
const RECOVERY_WARNING_MS = 15_000
const RETRY_LOG_INTERVAL_MS = 60_000
const STARTUP_RETRY_CODES = new Set([
  "ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH", "ER_CON_COUNT_ERROR",
  "ER_SERVER_SHUTDOWN", "ER_LOCK_WAIT_TIMEOUT", "ER_LOCK_DEADLOCK",
])
const ACCESS_DENIED_CODES = new Set([
  "ER_ACCESS_DENIED_ERROR", "ER_DBACCESS_DENIED_ERROR", "ER_TABLEACCESS_DENIED_ERROR", "ER_COLUMNACCESS_DENIED_ERROR",
])

class ProbeTimeout extends Error {}

type StartupLogger = {
  info: (message: string, details: Record<string, unknown>) => void
  warn: (message: string, details: Record<string, unknown>) => void
  error: (message: string, details: Record<string, unknown>) => void
}

type Probe = (signal: AbortSignal) => Promise<string[]>
type ErrorDetails = { errorCode?: string; errno?: number }

function errorChain(error: unknown): ErrorDetails[] {
  const seen = new Set<object>()
  const chain: ErrorDetails[] = []
  while (typeof error === "object" && error !== null && !seen.has(error)) {
    seen.add(error)
    const code = "code" in error ? error.code : undefined
    const errno = "errno" in error ? error.errno : undefined
    const details = {
      ...(typeof code === "string" && /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? { errorCode: code } : {}),
      ...(typeof errno === "number" && Number.isSafeInteger(errno) ? { errno } : {}),
    }
    if (details.errorCode || details.errno !== undefined) chain.push(details)
    error = "cause" in error ? error.cause : undefined
  }
  return chain
}

function classify(error: unknown) {
  if (error instanceof ProbeTimeout) return { reason: "timeout" }
  const chain = errorChain(error)
  const has = (code: string) => chain.some(({ errorCode }) => errorCode === code)
  if (has("SUPPLEMENTARY_TEXT_REPAIR_INCOMPLETE")) return { reason: "repair_incomplete" }
  if (has("SUPPLEMENTARY_TEXT_REPAIR_STATE_UNKNOWN")) return { reason: "repair_state_unknown" }
  if (has("SUPPLEMENTARY_TEXT_METADATA_INCOMPLETE")) return { reason: "metadata_incomplete" }
  const denied = chain.find(({ errorCode, errno }) => (errorCode && ACCESS_DENIED_CODES.has(errorCode)) || [1044, 1045, 1142, 1143].some((code) => errno === code))
  if (denied) return { reason: "query_failed", ...denied }
  const retryable = chain.find(({ errorCode }) => errorCode && (STARTUP_RETRY_CODES.has(errorCode) || isTransientDbConnectionError({ code: errorCode })))
  return retryable ? { reason: "transient_db_error", ...retryable } : { reason: "query_failed", ...chain[0] }
}

async function probeWithin(probe: Probe, attemptTimeoutMs: number, signal: AbortSignal) {
  const attempt = new AbortController()
  const attemptSignal = AbortSignal.any([signal, attempt.signal])
  try {
    const timeout = sleep(attemptTimeoutMs, undefined, { signal: attemptSignal }).then(() => { throw new ProbeTimeout() })
    const work = Promise.resolve().then(() => {
      attemptSignal.throwIfAborted()
      return probe(attemptSignal)
    })
    const columns = await Promise.race([work, timeout])
    attemptSignal.throwIfAborted()
    return columns
  } finally {
    attempt.abort()
  }
}

async function inspectStorage(probe: Probe, logger: StartupLogger, attemptTimeoutMs: number, recoveryWarningMs: number, signal: AbortSignal) {
  const started = performance.now()
  let attempt = 0
  let backoffMs = 100
  let lastFailure: ReturnType<typeof classify> | undefined
  let nextRetryLog = started
  const diagnostics = () => ({ component: "server", attempt, elapsed_ms: Math.round(performance.now() - started) })
  const warning = setTimeout(() => {
    if (signal.aborted) return
    logger.error("database character set check is taking longer than expected; API and workers remain fenced while retries continue", {
      ...diagnostics(), ...lastFailure,
    })
    nextRetryLog = performance.now() + RETRY_LOG_INTERVAL_MS
  }, recoveryWarningMs)
  try {
    while (!signal.aborted) {
      attempt++
      try {
        const columns = await probeWithin(probe, attemptTimeoutMs, signal)
        return { columns, details: diagnostics() }
      } catch (error) {
        if (signal.aborted) return
        lastFailure = classify(error)
        if (lastFailure.reason !== "transient_db_error" && lastFailure.reason !== "timeout") {
          const hint = lastFailure.reason === "repair_incomplete" || lastFailure.reason === "repair_state_unknown"
            ? "Keep writers stopped and run the database migration job before restarting Den."
            : "Check the database connection and metadata access before restarting Den."
          logger.error("could not check database character sets; API and workers remain fenced", { ...diagnostics(), ...lastFailure, hint })
          return
        }
        if (performance.now() >= nextRetryLog) {
          logger.warn("retrying the database character set check", { ...diagnostics(), ...lastFailure })
          nextRetryLog = performance.now() + RETRY_LOG_INTERVAL_MS
        }
        try { await sleep(backoffMs, undefined, { signal }) } catch { return }
        backoffMs = Math.min(backoffMs * 2, 5_000)
      }
    }
  } finally {
    clearTimeout(warning)
  }
}

export function createSupplementaryTextStartup(options: {
  probe: Probe
  fetch: (request: Request, bindings: HttpBindings | Http2Bindings) => Response | Promise<Response>
  startBackgroundWork: () => void
  logger: StartupLogger
  version: string
  attemptTimeoutMs?: number
  recoveryWarningMs?: number
}) {
  const generation = new AbortController()
  let startup: Promise<void> | undefined
  let ready = false

  return {
    fetch(request: Request, bindings: HttpBindings | Http2Bindings) {
      if (ready) return options.fetch(request, bindings)
      if ((request.method === "GET" || request.method === "HEAD") && new URL(request.url).pathname === "/health") {
        return Response.json({ ok: true, service: "den-api", version: options.version })
      }
      return Response.json({ ok: false, service: "den-api", checks: { database: "error" } }, { status: 503 })
    },
    start() {
      return startup ??= (async () => {
        const result = await inspectStorage(options.probe, options.logger, options.attemptTimeoutMs ?? ATTEMPT_TIMEOUT_MS,
          options.recoveryWarningMs ?? RECOVERY_WARNING_MS, generation.signal)
        if (!result || generation.signal.aborted) return
        const folding = result.columns.length > 0
        setSupplementaryTextFolding(folding)
        try {
          options.startBackgroundWork()
        } catch (error) {
          options.logger.error("could not start background work; API remains fenced", {
            ...result.details, errorType: error instanceof Error ? "Error" : typeof error, ...errorChain(error)[0],
          })
          return
        }
        ready = true
        options.logger.info("database startup check passed", { ...result.details, codec: folding ? "fold" : "native" })
        if (folding) {
          options.logger.warn("database columns cannot store emoji; keeping emoji by folding them", {
            component: "server", columns: result.columns, hint: "Run the den-db bootstrap to convert these columns to utf8mb4.",
          })
        }
      })()
    },
    invalidate() {
      generation.abort()
    },
  }
}
