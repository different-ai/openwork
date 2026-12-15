import { Server } from "node:http"
import { DEN_HTTP_KEEP_ALIVE_TIMEOUT_MS, serveDenHttp } from "./http-server.js"
import { DEN_SHUTDOWN_DRAIN_MS, installGracefulShutdown } from "./graceful-shutdown.js"
import { markDraining } from "./drain-state.js"
import { env } from "./env.js"
import { client } from "./db.js"
import { probeSupplementaryTextStorage } from "@openwork-ee/den-db"
import { createSupplementaryTextStartup } from "./supplementary-text-startup.js"
import { appLogger } from "./observability/logger.js"
import { shutdownObservability } from "./observability/runtime.js"
import { markServerListening } from "./server-start.js"

let runtime: typeof import("./guarded-startup.js") | undefined
const startup = createSupplementaryTextStartup({
  probe: (signal) => probeSupplementaryTextStorage(client, signal),
  async initializeAuth() {
    const { auth } = await import("./auth.js")
    await auth.$context
  },
  async loadRuntime() {
    runtime = await import("./guarded-startup.js")
    return runtime
  },
  logger: appLogger,
  version: env.serviceVersion,
})

const bindHost = process.env.DEN_BIND_HOST?.trim()
const server = serveDenHttp({ fetch: startup.fetch, port: env.port, ...(bindHost ? { hostname: bindHost } : {}) }, (info) => {
  markServerListening()
  appLogger.info("server listening", {
    component: "server",
    port: info.port,
    keep_alive_timeout_ms: DEN_HTTP_KEEP_ALIVE_TIMEOUT_MS,
    scim_rate_limit_enabled: !env.devMode,
    scim_rate_limit_max: env.scimRateLimitMax,
  })
  void startup.start().then(
    (result) => { if (result === "failed") return stopAfterStartupFailure() },
    () => {
      if (shutdown.isDraining()) return
      appLogger.error("An unexpected startup error stopped Den. Check the Den image and service configuration before restarting.", { component: "server", phase: "startup" })
      return stopAfterStartupFailure()
    },
  )
})

if (!(server instanceof Server)) throw new Error("den-api expects an HTTP/1.1 server")

const OBSERVABILITY_SHUTDOWN_TIMEOUT_MS = 2_500

const STARTUP_DRAIN_TIMEOUT_MS = 1_000
const STARTUP_SHUTDOWN_TIMEOUT_MS = 5_000
let startupFailed = false

const shutdown = installGracefulShutdown(server, {
  get drainTimeoutMs() { return startupFailed ? STARTUP_DRAIN_TIMEOUT_MS : DEN_SHUTDOWN_DRAIN_MS },
  onDrainStart: () => {
    startup.invalidate()
    markDraining()
  },
  stopBackgroundWork: async () => runtime?.stopBackgroundLoops(),
  afterStop: shutdownObservability,
  afterStopTimeoutMs: OBSERVABILITY_SHUTDOWN_TIMEOUT_MS,
  log: (message, details) => {
    // Shutdown hooks may fail with provider errors; never log their raw messages.
    const { error, ...safeDetails } = details ?? {}
    appLogger.info(`shutdown: ${message}`, { component: "server", ...safeDetails })
  },
})

async function stopAfterStartupFailure() {
  // Leave room for the shorter drain, listener close, and telemetry flush.
  startupFailed = true
  const deadline = setTimeout(() => process.exit(1), STARTUP_SHUTDOWN_TIMEOUT_MS)
  try {
    await shutdown.shutdown("startup_failure")
    await new Promise<void>((resolve) => process.stdout.write("", () => resolve()))
  } catch {
    appLogger.error("Startup cleanup failed. Check that the previous Den process has stopped before restarting.", { component: "server" })
  } finally {
    clearTimeout(deadline)
    process.exit(1)
  }
}
