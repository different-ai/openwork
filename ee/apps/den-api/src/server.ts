import { startNativeEventWorker } from "./native-mcp-events/worker.js"
import { startMcpEventWorker } from "./mcp-events/worker.js"
import { startListenerWorker } from "./listeners/worker.js"
import { Server } from "node:http"
import { DEN_HTTP_KEEP_ALIVE_TIMEOUT_MS, serveDenHttp } from "./http-server.js"
import { DEN_SHUTDOWN_DRAIN_MS, installGracefulShutdown, trackEventStreams } from "./graceful-shutdown.js"
import { markDraining } from "./drain-state.js"
import app from "./app.js"
import { startSlackAssistantWorker } from "./slack-assistant/worker.js"
import { startCloudCodingSlackNoticeWorker } from "./cloud-coding/slack/notices.js"
import { startSlackDesktopHandoffWorker } from "./slack-assistant/desktop-handoff.js"
import { startWorkbotProactiveWorker } from "./workbot-proactive/worker.js"
import { startHarnessFeedbackWorker } from "./harness-feedback/worker.js"
import { startSupportTriageWorker } from "./support-triage/worker.js"
import { env } from "./env.js"
import { client } from "./db.js"
import { configureSupplementaryTextStorage } from "@openwork-ee/den-db"
import { describeRedisCacheConfig } from "./cache.js"
import { appLogger } from "./observability/logger.js"
import { shutdownObservability } from "./observability/runtime.js"
import { startScimMaintenanceLoop } from "./scim-maintenance.js"
import { startArtifactMigration } from "./mcp-app-storage/migration.js"
import { startMcpAppStorageDeleteRetries } from "./mcp-app-storage/lifecycle.js"
import { startBillingInvitationExpiryLoop } from "./billing-invitation-expiry.js"
import { startSandboxExpiryLoop } from "./sandbox-organizations.js"
import { startLifecycleEmailLoop } from "./lifecycle-emails/index.js"
import { startCloudIdleStopLoop } from "./workers/cloud-lifecycle.js"
import { startWorkerProvisioningReconcileLoop } from "./workers/reconciler.js"
import { startGithubSyncWorker } from "./workers/github-sync.js"
import { externalMcpClientRuntimeName } from "./capability-sources/external-mcp-client-runtime.js"
import { startAutomationSchedulerLoop } from "./automations/scheduler-loop.js"
import { startModelsAnalyticsExportLoop } from "./models-analytics-export.js"
import { markServerListening } from "./server-start.js"
import { externalToolCatalogCacheUsage } from "./mcp/external-tool-catalog-cache.js"
import { externalToolsSearchCacheUsage } from "./mcp/external-tools-search-cache.js"
import { startMcpRegistrationProbeLoop } from "./mcp-registration/probe.js"
import { startAdminMetricsRefreshLoop } from "./admin-metrics/worker.js"
import { startComputerFleetSampler } from "./computer-fleet/service.js"
import { startRunnerFleetSampler } from "./runner-fleet/service.js"
import { startConfigBlobWorker } from "./config-blobs/worker.js"
import { configureRemoteSessionSignalRedis } from "./remote-sessions/work-signal.js"
import { startRemoteSessionTailSweepLoop } from "./remote-sessions/tails.js"

configureRemoteSessionSignalRedis(env.databaseRedisUrl)

const SUPPLEMENTARY_TEXT_PROBE_TIMEOUT_MS = 15_000

async function initializeSupplementaryTextStorage() {
  let timer: ReturnType<typeof setTimeout> | undefined
  let timedOut = false
  try {
    const columns = await Promise.race([
      configureSupplementaryTextStorage(client),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true
          reject(new Error("database character set check timed out"))
        }, SUPPLEMENTARY_TEXT_PROBE_TIMEOUT_MS)
      }),
    ])
    if (columns.length > 0) {
      appLogger.warn("database columns cannot store emoji; keeping emoji by folding them", { component: "server", columns, hint: "Run the den-db bootstrap to convert these columns to utf8mb4." })
    }
  } catch {
    const reason = timedOut ? "timeout" : "query_failed"
    appLogger.error("could not check database character sets; refusing to start", { component: "server", reason })
    throw new Error(`Could not check database character sets (${reason}). Check the connection and column metadata access, and finish any interrupted database migration before restarting Den.`)
  } finally {
    clearTimeout(timer)
  }
}

await initializeSupplementaryTextStorage()

const stopSlackAssistantWorker = startSlackAssistantWorker()
const stopSlackDesktopHandoffWorker = startSlackDesktopHandoffWorker()
const stopCloudCodingSlackNoticeWorker = startCloudCodingSlackNoticeWorker()
const stopMcpEventWorker = startMcpEventWorker()
const stopListenerWorker = startListenerWorker()
const stopNativeEventWorker = startNativeEventWorker()
const stopWorkbotProactiveWorker = startWorkbotProactiveWorker()
const stopHarnessFeedbackWorker = startHarnessFeedbackWorker()
const stopSupportTriageWorker = startSupportTriageWorker()
const stopScimMaintenanceLoop = startScimMaintenanceLoop()
const stopArtifactMigration = startArtifactMigration()
const stopMcpAppStorageDeleteRetries = startMcpAppStorageDeleteRetries()
const stopBillingInvitationExpiryLoop = startBillingInvitationExpiryLoop()
const stopSandboxExpiryLoop = startSandboxExpiryLoop()
const stopLifecycleEmailLoop = startLifecycleEmailLoop()
const stopCloudIdleStopLoop = startCloudIdleStopLoop()
const stopWorkerProvisioningReconcileLoop = startWorkerProvisioningReconcileLoop()
const stopGithubSyncWorker = startGithubSyncWorker()
const stopModelsAnalyticsExportLoop = startModelsAnalyticsExportLoop()
const stopMcpRegistrationProbeLoop = startMcpRegistrationProbeLoop()
const stopAdminMetricsRefreshLoop = startAdminMetricsRefreshLoop()
const stopRunnerFleetSampler = startRunnerFleetSampler()
const stopComputerFleetSampler = startComputerFleetSampler()
const stopConfigBlobWorker = startConfigBlobWorker()
const stopRemoteSessionTailSweepLoop = startRemoteSessionTailSweepLoop()
const automationScheduler = startAutomationSchedulerLoop({ enabled: env.automations.runtimeEnabled })
const toolCacheMaintenance = setInterval(() => {
  const memory = process.memoryUsage()
  appLogger.info("external MCP tool cache usage", {
    component: "mcp_tool_cache",
    catalog: externalToolCatalogCacheUsage(),
    search: externalToolsSearchCacheUsage(),
    rss_bytes: memory.rss,
    heap_used_bytes: memory.heapUsed,
    heap_total_bytes: memory.heapTotal,
    external_bytes: memory.external,
  })
}, 60_000)
toolCacheMaintenance.unref()

appLogger.info("external mcp implementation selected", { component: "server", runtime: externalMcpClientRuntimeName })

const redisCacheConfig = describeRedisCacheConfig(env.databaseRedisUrl)
appLogger.info("redis cache configured", {
  component: "server",
  redis_cache: redisCacheConfig.enabled ? "enabled" : "disabled",
  ...(redisCacheConfig.enabled ? {
    scheme: redisCacheConfig.scheme,
    host: redisCacheConfig.host,
    port: redisCacheConfig.port,
    tls: redisCacheConfig.tls,
  } : {}),
})

const bindHost = process.env.DEN_BIND_HOST?.trim()
const server = serveDenHttp({ fetch: trackEventStreams(app.fetch), port: env.port, ...(bindHost ? { hostname: bindHost } : {}) }, (info) => {
  markServerListening()
  appLogger.info("server listening", {
    component: "server",
    port: info.port,
    keep_alive_timeout_ms: DEN_HTTP_KEEP_ALIVE_TIMEOUT_MS,
    scim_rate_limit_enabled: !env.devMode,
    scim_rate_limit_max: env.scimRateLimitMax,
  })
})

if (!(server instanceof Server)) throw new Error("den-api expects an HTTP/1.1 server")

const OBSERVABILITY_SHUTDOWN_TIMEOUT_MS = 2_500

async function stopBackgroundLoops() {
  clearInterval(toolCacheMaintenance)
  stopModelsAnalyticsExportLoop()
  stopArtifactMigration()
  stopMcpAppStorageDeleteRetries()
  const results = await Promise.allSettled([
    stopScimMaintenanceLoop(),
    stopBillingInvitationExpiryLoop(),
    stopSandboxExpiryLoop(),
    stopLifecycleEmailLoop(),
    stopSlackAssistantWorker(),
    stopSlackDesktopHandoffWorker(),
    stopCloudCodingSlackNoticeWorker(),
    stopWorkbotProactiveWorker(),
    stopHarnessFeedbackWorker(),
    stopSupportTriageWorker(),
    stopMcpEventWorker(),
    stopListenerWorker(),
    stopNativeEventWorker(),
    stopCloudIdleStopLoop(),
    stopWorkerProvisioningReconcileLoop(),
    stopGithubSyncWorker(),
    stopMcpRegistrationProbeLoop(),
    stopAdminMetricsRefreshLoop(),
    stopRunnerFleetSampler(),
    stopComputerFleetSampler(),
    stopConfigBlobWorker(),
    stopRemoteSessionTailSweepLoop(),
    automationScheduler.stop(),
  ])

  for (const result of results) {
    if (result.status === "rejected") {
      appLogger.error("background loop shutdown failed", { component: "server", error: result.reason })
    }
  }
}

installGracefulShutdown(server, {
  drainTimeoutMs: DEN_SHUTDOWN_DRAIN_MS,
  onDrainStart: markDraining,
  stopBackgroundWork: stopBackgroundLoops,
  afterStop: shutdownObservability,
  afterStopTimeoutMs: OBSERVABILITY_SHUTDOWN_TIMEOUT_MS,
  log: (message, details) => appLogger.info(`shutdown: ${message}`, { component: "server", ...details }),
})
