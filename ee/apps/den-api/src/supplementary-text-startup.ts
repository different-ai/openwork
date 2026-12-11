import type { HttpBindings, Http2Bindings } from "@hono/node-server"
import { isTransientDbConnectionError, setSupplementaryTextFolding } from "@openwork-ee/den-db"
import { setTimeout as sleep } from "node:timers/promises"

const STARTUP_BUDGET_MS = 15_000
const STARTUP_RETRY_CODES = new Set([
  "ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH", "ER_CON_COUNT_ERROR",
  "ER_SERVER_SHUTDOWN", "ER_LOCK_WAIT_TIMEOUT", "ER_LOCK_DEADLOCK",
])

class ProbeTimeout extends Error {}

type StartupLogger = {
  info: (message: string, details: Record<string, unknown>) => void
  warn: (message: string, details: Record<string, unknown>) => void
  error: (message: string, details: Record<string, unknown>) => void
}

function classify(error: unknown) {
  if (error instanceof ProbeTimeout) return { reason: "timeout" }
  if (typeof error !== "object" || error === null) return { reason: "query_failed" }
  const code = "code" in error ? error.code : undefined
  const errno = "errno" in error ? error.errno : undefined
  if (code === "SUPPLEMENTARY_TEXT_REPAIR_INCOMPLETE") return { reason: "repair_incomplete" }
  if (code === "SUPPLEMENTARY_TEXT_REPAIR_STATE_UNKNOWN") return { reason: "repair_state_unknown" }
  if (code === "SUPPLEMENTARY_TEXT_METADATA_INCOMPLETE") return { reason: "metadata_incomplete" }
  const retryable = isTransientDbConnectionError(error) || (typeof code === "string" && STARTUP_RETRY_CODES.has(code))
  return {
    reason: retryable ? "transient_db_error" : "query_failed",
    ...(typeof code === "string" && /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? { errorCode: code } : {}),
    ...(typeof errno === "number" && Number.isSafeInteger(errno) ? { errno } : {}),
  }
}

async function probeWithin(probe: () => Promise<string[]>, deadline: number, signal: AbortSignal) {
  const timer = new AbortController()
  try {
    signal.throwIfAborted()
    const timeout = sleep(Math.max(0, deadline - performance.now()), undefined, {
      signal: AbortSignal.any([signal, timer.signal]),
    }).then(() => { throw new ProbeTimeout() })
    const columns = await Promise.race([probe(), timeout])
    signal.throwIfAborted()
    if (performance.now() >= deadline) throw new ProbeTimeout()
    return columns
  } finally {
    timer.abort()
  }
}

async function inspectStorage(probe: () => Promise<string[]>, logger: StartupLogger, budgetMs: number, signal: AbortSignal) {
  const started = performance.now()
  const deadline = started + budgetMs
  const diagnostics = (attempt: number) => ({ component: "server", attempt, elapsed_ms: Math.round(performance.now() - started) })
  let backoffMs = 100
  for (let attempt = 1;; attempt++) {
    try {
      const columns = await probeWithin(probe, deadline, signal)
      return { columns, details: diagnostics(attempt) }
    } catch (error) {
      if (signal.aborted) return
      const failure = classify(error)
      if (failure.reason === "transient_db_error" && performance.now() + backoffMs < deadline) {
        logger.warn("retrying the database character set check", { ...diagnostics(attempt), ...failure })
        try { await sleep(backoffMs, undefined, { signal }) } catch { return }
        backoffMs = Math.min(backoffMs * 2, 1_000)
        if (performance.now() < deadline) continue
      }
      const hint = failure.reason === "repair_incomplete" || failure.reason === "repair_state_unknown"
        ? "Keep writers stopped and run the database migration job before restarting Den."
        : "Check the database connection and metadata access before restarting Den."
      logger.error("could not check database character sets; API and workers remain fenced", { ...diagnostics(attempt), ...failure, hint })
      return
    }
  }
}

export function createSupplementaryTextStartup(options: {
  probe: () => Promise<string[]>
  fetch: (request: Request, bindings: HttpBindings | Http2Bindings) => Response | Promise<Response>
  startBackgroundWork: () => void
  logger: StartupLogger
  version: string
  budgetMs?: number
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
        const result = await inspectStorage(options.probe, options.logger, options.budgetMs ?? STARTUP_BUDGET_MS, generation.signal)
        if (!result || generation.signal.aborted) return
        const folding = result.columns.length > 0
        setSupplementaryTextFolding(folding)
        try {
          options.startBackgroundWork()
        } catch {
          options.logger.error("could not start background work; API remains fenced", { component: "server" })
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
