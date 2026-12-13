import { startNativeEventWorker } from "./native-mcp-events/worker.js"
import { startMcpEventWorker } from "./mcp-events/worker.js"
import { startListenerWorker } from "./listeners/worker.js"
import { Server } from "node:http"
import { DEN_HTTP_KEEP_ALIVE_TIMEOUT_MS, serveDenHttp } from "./http-server.js"
import { DEN_SHUTDOWN_DRAIN_MS, installGracefulShutdown, trackEventStreams } from "./graceful-shutdown.js"
import { markDraining } from "./drain-state.js"
import app from "./app.js"
import { startTeamsBot } from "./teams-assistant/index.js"
import { startSlackAssistantWorker } from "./slack-assistant/worker.js"
import { startCloudCodingSlackNoticeWorker } from "./cloud-coding/slack/notices.js"
import { startSlackDesktopHandoffWorker } from "./slack-assistant/desktop-handoff.js"
import { startWorkbotProactiveWorker } from "./workbot-proactive/worker.js"
import { startHarnessFeedbackWorker } from "./harness-feedback/worker.js"
import { startSupportTriageWorker } from "./support-triage/worker.js"
import { env } from "./env.js"
import { client } from "./db.js"
import { probeSupplementaryTextStorage } from "@openwork-ee/den-db"
import { createSupplementaryTextStartup } from "./supplementary-text-startup.js"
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

const stopLoops: Array<() => unknown> = []

function startBackgroundWork() {
  try {
    configureRemoteSessionSignalRedis(env.databaseRedisUrl)
    stopLoops.push(() => configureRemoteSessionSignalRedis(null))
    for (const start of [
      startSlackAssistantWorker,
      startTeamsBot,
      startSlackDesktopHandoffWorker,
      startCloudCodingSlackNoticeWorker,
      startMcpEventWorker,
      startListenerWorker,
      startNativeEventWorker,
      startWorkbotProactiveWorker,
      startHarnessFeedbackWorker,
      startSupportTriageWorker,
      startScimMaintenanceLoop,
      startArtifactMigration,
      startMcpAppStorageDeleteRetries,
      startBillingInvitationExpiryLoop,
      startSandboxExpiryLoop,
      startLifecycleEmailLoop,
      startCloudIdleStopLoop,
      startWorkerProvisioningReconcileLoop,
      startGithubSyncWorker,
      startModelsAnalyticsExportLoop,
      startMcpRegistrationProbeLoop,
      startAdminMetricsRefreshLoop,
      startRunnerFleetSampler,
      startComputerFleetSampler,
      startConfigBlobWorker,
      startRemoteSessionTailSweepLoop,
    ]) stopLoops.push(start())
    const automationScheduler = startAutomationSchedulerLoop({ enabled: env.automations.runtimeEnabled })
    stopLoops.push(() => automationScheduler.stop())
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
    stopLoops.push(() => clearInterval(toolCacheMaintenance))
  } catch (error) {
    void stopBackgroundLoops()
    throw error
  }
}

const startup = createSupplementaryTextStartup({
  probe: (signal) => probeSupplementaryTextStorage(client, signal),
  fetch: trackEventStreams(app.fetch),
  startBackgroundWork,
  logger: appLogger,
  version: env.serviceVersion,
})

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
const server = serveDenHttp({ fetch: startup.fetch, port: env.port, ...(bindHost ? { hostname: bindHost } : {}) }, (info) => {
  markServerListening()
  appLogger.info("server listening", {
    component: "server",
    port: info.port,
    keep_alive_timeout_ms: DEN_HTTP_KEEP_ALIVE_TIMEOUT_MS,
    scim_rate_limit_enabled: !env.devMode,
    scim_rate_limit_max: env.scimRateLimitMax,
  })
  void startup.start()
})

if (!(server instanceof Server)) throw new Error("den-api expects an HTTP/1.1 server")

const OBSERVABILITY_SHUTDOWN_TIMEOUT_MS = 2_500

async function stopBackgroundLoops() {
  const results = await Promise.allSettled(stopLoops.splice(0).reverse().map(async (stop) => stop()))

  for (const result of results) {
    if (result.status === "rejected") {
      appLogger.error("background loop shutdown failed", { component: "server", error: result.reason })
    }
  }
}

installGracefulShutdown(server, {
  drainTimeoutMs: DEN_SHUTDOWN_DRAIN_MS,
  onDrainStart: () => {
    startup.invalidate()
    markDraining()
  },
  stopBackgroundWork: stopBackgroundLoops,
  afterStop: shutdownObservability,
  afterStopTimeoutMs: OBSERVABILITY_SHUTDOWN_TIMEOUT_MS,
  log: (message, details) => appLogger.info(`shutdown: ${message}`, { component: "server", ...details }),
})
