import type { HttpBindings, Http2Bindings } from "@hono/node-server"
import { isTransientDbConnectionError, setSupplementaryTextFolding } from "@openwork-ee/den-db"
import { setTimeout as sleep } from "node:timers/promises"

const ATTEMPT_TIMEOUT_MS = 15_000
const AUTH_CONTEXT_TIMEOUT_MS = 15_000
// Imports include CPU-heavy application code, even when the database is healthy.
const MODULE_LOAD_TIMEOUT_MS = 120_000
const RECOVERY_WARNING_MS = 15_000
const RETRY_LOG_INTERVAL_MS = 60_000
const STARTUP_RETRY_CODES = new Set([
  "ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH", "ER_CON_COUNT_ERROR",
  "ER_SERVER_SHUTDOWN", "ER_LOCK_WAIT_TIMEOUT", "ER_LOCK_DEADLOCK",
])
const ACCESS_DENIED_CODES = new Set([
  "ER_ACCESS_DENIED_ERROR", "ER_DBACCESS_DENIED_ERROR", "ER_TABLEACCESS_DENIED_ERROR", "ER_COLUMNACCESS_DENIED_ERROR",
])
const ACCESS_DENIED_ERRNOS = new Set([1044, 1045, 1142, 1143])

const TLS_CODES = new Set([
  "HANDSHAKE_NO_SSL_SUPPORT", "HANDSHAKE_SSL_ERROR", "ERR_TLS_CERT_ALTNAME_INVALID",
  "CERT_HAS_EXPIRED", "CERT_NOT_YET_VALID", "DEPTH_ZERO_SELF_SIGNED_CERT", "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "UNABLE_TO_GET_ISSUER_CERT", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "CERT_SIGNATURE_FAILURE", "INVALID_CA", "CERT_REVOKED",
])

class StartupTimeout extends Error {}

type StartupLogger = {
  info: (message: string, details: Record<string, unknown>) => void
  warn: (message: string, details: Record<string, unknown>) => void
  error: (message: string, details: Record<string, unknown>) => void
}

type Probe = (signal: AbortSignal) => Promise<string[]>
type ErrorDetails = { errorCode?: string; errno?: number }
type DenFetch = (request: Request, bindings: HttpBindings | Http2Bindings) => Response | Promise<Response>
type StartupRuntime = { fetch: DenFetch; startBackgroundWork: () => void }
const initializationSteps = {
  auth_load: "Authentication module loading",
  auth: "Authentication initialization",
  application: "Application loading",
  workers: "Background worker startup",
}
type InitializationPhase = keyof typeof initializationSteps
type StartupResult = "ready" | "failed" | "cancelled"
type StorageDiagnostics = { component: string; attempt: number; elapsed_ms: number }
type StorageResult = { status: "passed"; columns: string[]; details: StorageDiagnostics } | { status: "failed" }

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
  if (error instanceof StartupTimeout) return { reason: "timeout" }
  const chain = errorChain(error)
  const tls = chain.find(({ errorCode }) => errorCode && TLS_CODES.has(errorCode))
  if (tls) return { reason: "tls_verification_failed", errorCode: tls.errorCode }
  const has = (code: string) => chain.some(({ errorCode }) => errorCode === code)
  if (has("SUPPLEMENTARY_TEXT_REPAIR_INCOMPLETE")) return { reason: "repair_incomplete" }
  if (has("SUPPLEMENTARY_TEXT_REPAIR_STATE_UNKNOWN")) return { reason: "repair_state_unknown" }
  if (has("SUPPLEMENTARY_TEXT_METADATA_INCOMPLETE")) return { reason: "metadata_incomplete" }
  // Match only known fields, never raw error names, messages, SQL or parameters.
  for (const { errorCode, errno } of chain) {
    const safeCode = errorCode && ACCESS_DENIED_CODES.has(errorCode) ? errorCode : undefined
    const safeErrno = errno !== undefined && ACCESS_DENIED_ERRNOS.has(errno) ? errno : undefined
    if (safeCode || safeErrno !== undefined) return { reason: "access_denied", errorCode: safeCode, errno: safeErrno }
  }
  const retryable = chain.find(({ errorCode }) => errorCode && (STARTUP_RETRY_CODES.has(errorCode) || isTransientDbConnectionError({ code: errorCode })))
  if (retryable) return { reason: "transient_db_error", errorCode: retryable.errorCode }
  for (const { errorCode, errno } of chain) {
    const safeCode = errorCode && /^ER_[A-Z0-9_]{1,60}$/.test(errorCode) ? errorCode : undefined
    const safeErrno = errno !== undefined && errno >= 1000 && errno <= 4999 ? errno : undefined
    if (safeCode || safeErrno !== undefined) return { reason: "query_failed", errorCode: safeCode, errno: safeErrno }
  }
  return { reason: "query_failed" }
}

function tlsHint(errorCode: string | undefined) {
  return errorCode === "HANDSHAKE_NO_SSL_SUPPORT"
    ? "Connect Den to a MySQL endpoint that supports TLS, then restart Den. Keep TLS verification enabled."
    : "Check that Den trusts the MySQL certificate chain, the certificate is valid, and the configured database hostname matches a certificate SAN. If the certificate and hostname are correct, check that the database endpoint or proxy completes TLS connections from Den. Keep TLS verification enabled and restart Den after correcting the problem."
}

async function runWithin<T>(work: (signal: AbortSignal) => Promise<T>, timeoutMs: number, signal: AbortSignal) {
  const attempt = new AbortController()
  const attemptSignal = AbortSignal.any([signal, attempt.signal])
  try {
    const timeout = sleep(timeoutMs, undefined, { signal: attemptSignal }).then(() => { throw new StartupTimeout() })
    const pending = Promise.resolve().then(() => {
      attemptSignal.throwIfAborted()
      return work(attemptSignal)
    })
    const result = await Promise.race([pending, timeout])
    attemptSignal.throwIfAborted()
    return result
  } finally {
    attempt.abort()
  }
}

async function inspectStorage(probe: Probe, logger: StartupLogger, attemptTimeoutMs: number, recoveryWarningMs: number, signal: AbortSignal): Promise<StorageResult | undefined> {
  const started = performance.now()
  let attempt = 0
  let backoffMs = 100
  let lastFailure: ReturnType<typeof classify> | undefined
  let nextRetryLog = started
  const diagnostics = () => ({ component: "server", attempt, elapsed_ms: Math.round(performance.now() - started) })
  const warning = setTimeout(() => {
    if (signal.aborted) return
    logger.error("The database storage check is taking longer than expected. Den is not serving traffic yet; retries continue.", {
      ...diagnostics(), ...lastFailure, hint: "Check database availability and network access. Den will keep retrying.",
    })
    nextRetryLog = performance.now() + RETRY_LOG_INTERVAL_MS
  }, recoveryWarningMs)
  try {
    while (!signal.aborted) {
      attempt++
      try {
        const columns = await runWithin(probe, attemptTimeoutMs, signal)
        return { status: "passed", columns, details: diagnostics() }
      } catch (error) {
        if (signal.aborted) return
        lastFailure = classify(error)
        if (lastFailure.reason !== "transient_db_error" && lastFailure.reason !== "timeout") {
          const { reason, errorCode } = lastFailure
          const hint = reason === "tls_verification_failed" ? tlsHint(errorCode)
            : reason === "repair_incomplete" || reason === "repair_state_unknown"
              ? "Keep writers stopped and run the packaged database migration job to verify the repair state before restarting Den."
              : reason === "access_denied"
                ? "Check database credentials and make sure the runtime database account can SELECT from den_instance and read column metadata, then restart Den."
                : "Check that the migration job completed and the runtime database account can read den_instance and column metadata before restarting Den."
          const message = reason === "tls_verification_failed" ? "MySQL TLS handshake failed; Den cannot start."
            : reason === "repair_state_unknown" ? "The database repair record is missing or invalid; Den cannot start."
              : reason === "repair_incomplete" ? "The database text repair is incomplete; Den cannot start."
                : reason === "access_denied" ? "The database denied access during the storage check; Den cannot start."
                  : reason === "metadata_incomplete" ? "Database column metadata is incomplete; Den cannot start."
                    : "The database storage query failed; Den cannot start."
          logger.error(message, { ...diagnostics(), phase: "storage", ...lastFailure, hint })
          return { status: "failed" }
        }
        if (performance.now() >= nextRetryLog) {
          logger.warn("The database storage check could not complete. Check database availability and network access; Den will retry.", { ...diagnostics(), ...lastFailure })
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
  loadAuth: () => Promise<{ auth: { $context: Promise<unknown> } }>
  loadRuntime: () => Promise<StartupRuntime>
  logger: StartupLogger
  version: string
  attemptTimeoutMs?: number
  recoveryWarningMs?: number
  authContextTimeoutMs?: number
  moduleLoadTimeoutMs?: number
}) {
  const generation = new AbortController()
  let startup: Promise<StartupResult> | undefined
  let activeRuntime: StartupRuntime | undefined

  return {
    fetch(request: Request, bindings: HttpBindings | Http2Bindings) {
      if (activeRuntime) return activeRuntime.fetch(request, bindings)
      if ((request.method === "GET" || request.method === "HEAD") && new URL(request.url).pathname === "/health") {
        return Response.json({ ok: true, service: "den-api", version: options.version })
      }
      return Response.json({ ok: false, service: "den-api", checks: { database: "error" } }, { status: 503 })
    },
    start() {
      return startup ??= (async (): Promise<StartupResult> => {
        const started = performance.now()
        const result = await inspectStorage(options.probe, options.logger, options.attemptTimeoutMs ?? ATTEMPT_TIMEOUT_MS,
          options.recoveryWarningMs ?? RECOVERY_WARNING_MS, generation.signal)
        if (!result || generation.signal.aborted) return "cancelled"
        if (result.status === "failed") return "failed"
        const folding = result.columns.length > 0
        setSupplementaryTextFolding(folding)
        const moduleTimeoutMs = options.moduleLoadTimeoutMs ?? MODULE_LOAD_TIMEOUT_MS
        const authTimeoutMs = options.authContextTimeoutMs ?? AUTH_CONTEXT_TIMEOUT_MS
        let phase: InitializationPhase = "auth_load"
        let phaseStarted = performance.now()
        const timings: Partial<Record<`${InitializationPhase}_elapsed_ms`, number>> = {}
        const recordPhase = () => {
          const elapsed = Math.round(performance.now() - phaseStarted)
          timings[`${phase}_elapsed_ms`] = elapsed
          return elapsed
        }
        const enter = (next: InitializationPhase) => {
          recordPhase()
          phaseStarted = performance.now()
          return next
        }
        const diagnostics = () => ({
          ...result.details,
          ...timings,
          storage_elapsed_ms: result.details.elapsed_ms,
          elapsed_ms: Math.round(performance.now() - started),
        })
        try {
          const { auth } = await runWithin(options.loadAuth, moduleTimeoutMs, generation.signal)
          phase = enter("auth")
          await runWithin(() => auth.$context, authTimeoutMs, generation.signal)
          phase = enter("application")
          const runtime = await runWithin(options.loadRuntime, moduleTimeoutMs, generation.signal)
          generation.signal.throwIfAborted()
          phase = enter("workers")
          runtime.startBackgroundWork()
          activeRuntime = runtime
        } catch (error) {
          if (generation.signal.aborted) return "cancelled"
          const { reason, ...safeDetails } = classify(error)
          const tls = reason === "tls_verification_failed"
          const timedOut = reason === "timeout"
          const phaseElapsed = recordPhase()
          options.logger.error(tls ? "MySQL TLS handshake failed; Den cannot start." : `${initializationSteps[phase]} ${timedOut ? "timed out" : "failed"}; Den cannot start.`, {
            ...diagnostics(), phase, phase_elapsed_ms: phaseElapsed, ...safeDetails,
            reason: tls || timedOut ? reason : "initialization_failed",
            hint: tls ? tlsHint(safeDetails.errorCode) : phase === "auth"
              ? "Check the authentication configuration, database availability, and access to the authentication tables, then restart Den."
              : "Check the Den image and service configuration, then restart Den.",
          })
          return "failed"
        }
        recordPhase()
        options.logger.info("database startup check passed", { ...diagnostics(), codec: folding ? "fold" : "native" })
        if (folding) {
          options.logger.warn("database columns cannot store emoji; keeping emoji by folding them", {
            component: "server", columns: result.columns, hint: "Run the den-db bootstrap to convert these columns to utf8mb4.",
          })
        }
        return "ready"
      })()
    },
    invalidate() {
      generation.abort()
    },
  }
}
