import { startNativeEventWorker } from "./native-mcp-events/worker.js"
import { startMcpEventWorker } from "./mcp-events/worker.js"
import { startListenerWorker } from "./listeners/worker.js"
import app from "./app.js"
import { startTeamsBot } from "./teams-assistant/index.js"
import { startSlackAssistantWorker } from "./slack-assistant/worker.js"
import { startCloudCodingSlackNoticeWorker } from "./cloud-coding/slack/notices.js"
import { startSlackDesktopHandoffWorker } from "./slack-assistant/desktop-handoff.js"
import { startWorkbotProactiveWorker } from "./workbot-proactive/worker.js"
import { startHarnessFeedbackWorker } from "./harness-feedback/worker.js"
import { startSupportTriageWorker } from "./support-triage/worker.js"
import { startScimMaintenanceLoop } from "./scim-maintenance.js"
import { startDriveMaintenance } from "./drives/artifacts.js"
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
import { externalToolCatalogCacheUsage } from "./mcp/external-tool-catalog-cache.js"
import { externalToolsSearchCacheUsage } from "./mcp/external-tools-search-cache.js"
import { startMcpRegistrationProbeLoop } from "./mcp-registration/probe.js"
import { startAdminMetricsRefreshLoop } from "./admin-metrics/worker.js"
import { startComputerFleetSampler } from "./computer-fleet/service.js"
import { startRunnerFleetSampler } from "./runner-fleet/service.js"
import { startConfigBlobWorker } from "./config-blobs/worker.js"
import { configureRemoteSessionSignalRedis } from "./remote-sessions/work-signal.js"
import { startRemoteSessionTailSweepLoop } from "./remote-sessions/tails.js"
import { env } from "./env.js"
import { appLogger } from "./observability/logger.js"
import { trackEventStreams } from "./graceful-shutdown.js"
import { describeRedisCacheConfig } from "./cache.js"

export const fetch = trackEventStreams(app.fetch)

const stopLoops: Array<() => unknown> = []

export function startBackgroundWork() {
  if (process.env.OPENWORK_RESTRICTED_ORGANIZATION_ID) {
    for (const start of [startScimMaintenanceLoop, startBillingInvitationExpiryLoop, startRemoteSessionTailSweepLoop]) {
      const stop = start()
      if (typeof stop === "function") stopLoops.push(stop)
    }
    return
  }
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
    startDriveMaintenance,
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
}

export async function stopBackgroundLoops() {
  const results = await Promise.allSettled(stopLoops.splice(0).reverse().map(async (stop) => stop()))

  for (const result of results) {
    if (result.status === "rejected") {
      appLogger.error("A background worker could not stop. Check worker health before restarting Den.", { component: "server" })
    }
  }
}
