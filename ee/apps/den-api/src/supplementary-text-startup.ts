import { setTimeout as sleep } from "node:timers/promises"

const STARTUP_BUDGET_MS = 15_000
const CONNECTION_ERRORS = new Set([
  "ECONNREFUSED", "ETIMEDOUT", "ECONNRESET", "PROTOCOL_CONNECTION_LOST", "EPIPE",
  "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH", "ER_CON_COUNT_ERROR",
])

class ProbeTimeout extends Error {}

type StartupLogger = {
  warn: (message: string, details: Record<string, unknown>) => void
  error: (message: string, details: Record<string, unknown>) => void
}

function classify(error: unknown) {
  if (error instanceof ProbeTimeout) return { reason: "timeout" }
  if (typeof error !== "object" || error === null) return { reason: "query_failed" }
  const code = "code" in error ? error.code : undefined
  const errno = "errno" in error ? error.errno : undefined
  if (code === "SUPPLEMENTARY_TEXT_REPAIR_INCOMPLETE") return { reason: "repair_incomplete" }
  return {
    reason: typeof code === "string" && CONNECTION_ERRORS.has(code) ? "db_unreachable" : "query_failed",
    ...(typeof code === "string" && /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? { errorCode: code } : {}),
    ...(typeof errno === "number" && Number.isSafeInteger(errno) ? { errno } : {}),
  }
}

async function probeWithin(probe: () => Promise<string[]>, remainingMs: number) {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new ProbeTimeout()), remainingMs)
    })
    return await Promise.race([probe(), timeout])
  } finally {
    clearTimeout(timer)
  }
}

export async function initializeSupplementaryTextStorage(probe: () => Promise<string[]>, logger: StartupLogger, budgetMs = STARTUP_BUDGET_MS) {
  const deadline = performance.now() + budgetMs
  let backoffMs = 100
  for (;;) {
    try {
      const columns = await probeWithin(probe, Math.max(0, deadline - performance.now()))
      if (columns.length > 0) {
        logger.warn("database columns cannot store emoji; keeping emoji by folding them", {
          component: "server", columns, hint: "Run the den-db bootstrap to convert these columns to utf8mb4.",
        })
      }
      return
    } catch (error) {
      const failure = classify(error)
      if (failure.reason === "db_unreachable" && performance.now() + backoffMs < deadline) {
        await sleep(backoffMs)
        backoffMs = Math.min(backoffMs * 2, 1_000)
        if (performance.now() < deadline) continue
      }
      logger.error("could not check database character sets; refusing to start", { component: "server", ...failure })
      const hint = failure.reason === "repair_incomplete"
        ? "Keep writers stopped and finish the interrupted database migration before restarting Den."
        : "Check the database connection and column metadata access before restarting Den."
      throw new Error(`Could not check database character sets (${failure.reason}). ${hint}`)
    }
  }
}
