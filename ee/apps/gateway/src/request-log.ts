import { modelFamily, requestOutcome } from "./request-outcome.js"
import { GatewayRequestLogTable } from "@openwork-ee/den-db"
import { GatewayUsageError, startGatewayUsageLog, safeUsageDatabaseCode, type GatewayUsageSnapshot } from "@openwork-ee/den-db/gateway-usage-limits"
import { eq, sql } from "@openwork-ee/den-db/drizzle"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import type {
  GatewayRequestOutcome,
  GatewayRequestProtocol,
  GatewayRequestRoute,
  GatewayUsageSource,
} from "@openwork/types/den/gateway"
import type { InferenceReporter } from "./inference-reporting.js"
import type { InferenceContext } from "./middleware/inference-auth.js"
import type { GatewayContext } from "./middleware/gateway-auth.js"
import { estimateCostMicroUsd, loadPricingCatalogFromFile, type PricingCatalog } from "./pricing.js"
import { gatewayUsageWrites, UsageWriteAdmissionError } from "./usage-write-queue.js"

export type GatewayRequestLogRow = typeof GatewayRequestLogTable.$inferInsert

export type InsertRequestLog = (row: GatewayRequestLogRow, options?: { signal?: AbortSignal }) => Promise<void>
export type UpdateRequestLog = (row: GatewayRequestLogRow) => Promise<boolean>

export type RequestLogStartInput = {
  identity: Pick<InferenceContext, "kind" | "organizationId" | "orgMembershipId" | "inferenceKeyId"> | GatewayContext
  openworkRequestId: string
  route: GatewayRequestRoute
  protocol: GatewayRequestProtocol
  upstreamProviderId: string
  upstreamHost: string
  upstreamPath: string
  method: string
  requestedModel: string | null
  requestedModelSource?: "request" | "header"
  upstreamModel: string | null
  stream: boolean
  gatewayProviderId?: GatewayRequestLogRow["gateway_provider_id"]
  gatewayProviderCredentialId?: GatewayRequestLogRow["gateway_provider_credential_id"]
  modelGroupId?: GatewayRequestLogRow["model_group_id"]
  credentialSetId?: GatewayRequestLogRow["credential_set_id"]
  accessGrantId?: GatewayRequestLogRow["access_grant_id"]
  requestBytes?: number | null
  startedAt?: Date
  gatewayUsage?: GatewayUsageSnapshot
  headlessSession?: string | null
  signal?: AbortSignal
  pricing?: PricingCatalog
  spendTracking?: boolean
  chatCodecRevision?: string
  transcription?: { revision: string; priceMicroUsd: number }
}

export type RequestLogUsageInput = {
  complete?: boolean
  usageSource: GatewayUsageSource
  upstreamModel?: string | null
  inputTokens?: number | null
  outputTokens?: number | null
  totalTokens?: number | null
  cacheReadTokens?: number | null
  cacheWriteTokens?: number | null
  reasoningTokens?: number | null
  costUsd?: number | null
  upstreamRequestId?: string | null
  streamError?: "upstream_stream_error"
}

export type RequestLogFinishInput = {
  status: number | null
  outcome: GatewayRequestOutcome
  errorCode?: string | null
  upstreamRequestId?: string | null
  responseBytes?: number | null
  reportedCostOnly?: boolean
  resolvedModel?: string | null
}

export type RequestLogRecorderDependencies = {
  insertRequestLog: InsertRequestLog
  updateRequestLog?: UpdateRequestLog
  reporter: InferenceReporter
  now?: () => Date
  pricing?: PricingCatalog
  request?: Request
  startDeadlineMs?: number
}

export const REQUEST_LOG_START_DEADLINE_MS = 30_000
export const REQUEST_LOG_UNAVAILABLE_MESSAGE = "AI Gateway unavailable."

const START_RETRY_DELAYS_MS = [25, 100, 250, 500, 1000, 2000]

function isPermanentStartFailure(error: unknown) {
  return error instanceof GatewayUsageError && error.status < 500
}

function waitOrAbort(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    if (signal.aborted) return resolve()
    const done = () => { clearTimeout(timer); signal.removeEventListener("abort", done); resolve() }
    const timer = setTimeout(done, ms)
    signal.addEventListener("abort", done, { once: true })
  })
}

export type RequestLogRecorder = {
  start(input: RequestLogStartInput): void
  whenStarted?(): Promise<boolean>
  markFirstByte(): void
  setUsage(input: RequestLogUsageInput): void
  finish(input: RequestLogFinishInput): Promise<void>
}

export const insertRequestLogIntoDb: InsertRequestLog = async (row, options) => {
  const { db, usageWriteDatabase } = await import("./db.js")
  if (row.route === "org_provider") {
    return gatewayUsageWrites.start(row.org_membership_id, row.openwork_request_id, () => usageWriteDatabase().transaction((tx) => startGatewayUsageLog(tx, row, new Date(), options?.signal)), options?.signal)
  }
  await db.insert(GatewayRequestLogTable).values(row)
    .onDuplicateKeyUpdate({ set: { id: sql`${GatewayRequestLogTable.id}` } })
}

export async function updateRequestLogInDb(row: GatewayRequestLogRow): Promise<boolean> {
  const { db, usageWriteDatabase } = await import("./db.js")
  if (row.route === "org_provider") {
    const { createGatewayUsageLimits } = await import("@openwork-ee/den-db/gateway-usage-limits")
    return gatewayUsageWrites.settle(row.org_membership_id, row.openwork_request_id, () => createGatewayUsageLimits(usageWriteDatabase()).record(row))
  }
  return db.transaction(async (tx) => {
    const [existing] = await tx.select({ id: GatewayRequestLogTable.id }).from(GatewayRequestLogTable)
      .where(eq(GatewayRequestLogTable.id, row.id)).for("update")
    if (!existing) return false
    await tx.update(GatewayRequestLogTable).set(row).where(eq(GatewayRequestLogTable.id, row.id))
    return true
  })
}

function totalTokens(usage: RequestLogUsageInput, protocol: GatewayRequestProtocol) {
  if (typeof usage.totalTokens === "number") return usage.totalTokens
  if (typeof usage.inputTokens === "number" && typeof usage.outputTokens === "number") {
    return usage.inputTokens + usage.outputTokens
      + (protocol === "anthropic_messages" || protocol === "bedrock_converse" ? (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0) : 0)
      + (protocol === "google_generate_content" ? usage.reasoningTokens ?? 0 : 0)
  }
  return null
}

function costMicroUsd(costUsd: number | null | undefined) {
  return typeof costUsd === "number" && costUsd >= 0 && Number.isSafeInteger(Math.round(costUsd * 1_000_000)) ? Math.round(costUsd * 1_000_000) : null
}

function hasUsageTokens(usage: RequestLogUsageInput) {
  return [usage.inputTokens, usage.outputTokens, usage.totalTokens, usage.cacheReadTokens, usage.cacheWriteTokens, usage.reasoningTokens, usage.costUsd]
    .some((value) => typeof value === "number")
}

function estimateCost(started: RequestLogStartInput, usage: RequestLogUsageInput | null, upstreamModel: string | null, pricing: PricingCatalog, resolvedModel: string | null | undefined) {
  if (!usage || !upstreamModel || !hasUsageTokens(usage)) return null
  return estimateCostMicroUsd({
    providerId: started.upstreamProviderId,
    modelId: upstreamModel,
    responseModel: usage.upstreamModel,
    resolvedModel,
    protocol: started.protocol,
    inputTokens: usage.inputTokens ?? null,
    outputTokens: usage.outputTokens ?? null,
    cacheReadTokens: usage.cacheReadTokens ?? null,
    cacheWriteTokens: usage.cacheWriteTokens ?? null,
    reasoningTokens: usage.reasoningTokens ?? null,
  }, pricing)
}

type RequestLogStartResult = "started" | "cancelled" | "failed"

export function createRequestLogRecorder(dependencies: RequestLogRecorderDependencies): RequestLogRecorder & {
  startResult(): Promise<RequestLogStartResult>
} {
  const now = dependencies.now ?? (() => new Date())
  let started: RequestLogStartInput | null = null
  let startedAt: Date | null = null
  let firstByteAt: Date | null = null
  let usage: RequestLogUsageInput | null = null
  let finished = false
  let pending: GatewayRequestLogRow | null = null
  let startWrite: Promise<RequestLogStartResult> = Promise.resolve("failed")
  let finishWrite: Promise<void> | null = null

  function report(reason: string) {
    try {
      dependencies.reporter.handledError({ reason, route: "request_log", method: "WRITE" })
    } catch {
    }
  }

  async function persist(write: () => Promise<boolean>, reason: string, signal?: AbortSignal) {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const started = performance.now()
      try { return await write() } catch (error) {
        console.warn("[gateway-usage]", { stage: "request_log_persist", durationMs: Math.round(performance.now() - started), code: error instanceof UsageWriteAdmissionError ? error.code : safeUsageDatabaseCode(error) })
        if (signal?.aborted || error instanceof UsageWriteAdmissionError) { report(reason); return false }
        if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, attempt === 0 ? 25 : 100))
      }
    }
    report(reason)
    return false
  }

  async function persistStart(write: (signal: AbortSignal) => Promise<void>, clientSignal?: AbortSignal): Promise<RequestLogStartResult> {
    const deadline = AbortSignal.timeout(dependencies.startDeadlineMs ?? REQUEST_LOG_START_DEADLINE_MS)
    const signal = clientSignal ? AbortSignal.any([clientSignal, deadline]) : deadline
    for (let attempt = 0; ; attempt += 1) {
      const began = performance.now()
      try {
        await write(signal)
        return "started"
      } catch (error) {
        if (clientSignal?.aborted && signal.reason === clientSignal.reason &&
            (error === signal.reason || error instanceof UsageWriteAdmissionError && error.code === "usage_start_cancelled")) {
          return "cancelled"
        }
        console.warn("[gateway-usage]", {
          stage: "request_log_persist",
          attempt: attempt + 1,
          durationMs: Math.round(performance.now() - began),
          code: error instanceof UsageWriteAdmissionError ? error.code : safeUsageDatabaseCode(error),
        })
        if (signal.aborted || isPermanentStartFailure(error)) break
      }
      const delay = START_RETRY_DELAYS_MS[Math.min(attempt, START_RETRY_DELAYS_MS.length - 1)] ?? 2000
      await waitOrAbort(Math.round(delay * (0.75 + Math.random() * 0.5)), signal)
      if (signal.aborted) break
    }
    report("request_log_insert_failed")
    return "failed"
  }

  return {
    start(input) {
      if (started) return
      started = input
      if (dependencies.request) {
        const state = requestOutcome(dependencies.request)
        state.protocol = input.protocol
        state.routeFamily ??= input.route
        state.modelFamily = modelFamily(input.upstreamModel ?? input.requestedModel)
        state.streamed = input.stream
      }
      startedAt = input.startedAt ?? now()
      pending = {
        id: createDenTypeId("inferenceRequestLog"),
        organization_id: input.identity.organizationId,
        org_membership_id: input.identity.orgMembershipId,
        inference_key_id: input.identity.kind === "models" ? input.identity.inferenceKeyId : null,
        gateway_key_id: input.identity.kind === "gateway" && input.identity.keySource === "member" ? input.identity.gatewayKeyId : null,
        gateway_api_key_id: input.identity.kind === "gateway" && input.identity.keySource === "api_key" ? input.identity.gatewayKeyId : null,
        gateway_provider_id: input.identity.kind === "gateway" ? input.gatewayProviderId ?? null : null,
        gateway_provider_credential_id: input.identity.kind === "gateway" ? input.gatewayProviderCredentialId ?? null : null,
        model_group_id: input.identity.kind === "gateway" ? input.modelGroupId ?? null : null,
        credential_set_id: input.identity.kind === "gateway" ? input.credentialSetId ?? null : null,
        access_grant_id: input.identity.kind === "gateway" ? input.accessGrantId ?? null : null,
        route: input.route, protocol: input.protocol,
        upstream_provider_id: input.upstreamProviderId, upstream_host: input.upstreamHost,
        upstream_path: input.upstreamPath, method: input.method,
        requested_model: input.requestedModel, upstream_model: input.upstreamModel,
        stream: input.stream, started_at: startedAt, completed_at: null,
        outcome: "client_aborted", usage_source: "missing",
        openwork_request_id: input.openworkRequestId, request_bytes: input.requestBytes ?? null,
        metadata: {
          ...(input.requestedModelSource ? { requested_model_source: input.requestedModelSource } : {}),
          ...(input.chatCodecRevision ? { chat_codec_revision: input.chatCodecRevision } : {}),
          ...(input.transcription ? { transcription_revision: input.transcription.revision, clip_price_micro_usd: input.transcription.priceMicroUsd } : {}),
          ...(input.gatewayUsage ? { gateway_usage: input.gatewayUsage } : {}),
          ...(input.headlessSession ? { headless_session: input.headlessSession } : {}),
        },
      }
      const row = pending
      startWrite = persistStart((signal) => dependencies.insertRequestLog(row, { signal }), input.signal)
    },
    async whenStarted() {
      return await startWrite === "started"
    },
    startResult() {
      return startWrite
    },
    markFirstByte() {
      if (!firstByteAt) firstByteAt = now()
    },
    setUsage(input) {
      const routerCostExtension = started?.protocol === "openai_responses" || started?.protocol === "anthropic_messages"
      usage = routerCostExtension && !started?.pricing && started?.route === "org_provider" ? { ...input, costUsd: null } : input
    },
    finish(input) {
      if (finishWrite) return finishWrite
      if (finished || !started || !startedAt || !pending) return Promise.resolve()
      finished = true
      const state = dependencies.request && requestOutcome(dependencies.request)
      const outcome = input.outcome === "ok" && usage?.streamError ? "upstream_error" : input.outcome
      if (state) {
        state.outcome = outcome
        state.errorCode = input.errorCode ?? usage?.streamError
        if (usage?.upstreamModel) state.modelFamily = modelFamily(usage.upstreamModel)
      }
      let pricing: PricingCatalog
      try { pricing = started.pricing ?? dependencies.pricing ?? loadPricingCatalogFromFile() } catch {
        report("request_log_pricing_unavailable")
        pricing = { getModelPrice: () => null }
      }
      const responseModel = usage?.upstreamModel
      const upstreamModel = (started.pricing ? null : responseModel) ?? started.upstreamModel
        ?? (started.identity.kind === "models" && started.protocol !== "passthrough" ? started.requestedModel : null)
      const reported = costMicroUsd(usage?.costUsd)
      const tracking = started.spendTracking !== false
      const resolvedModel = input.resolvedModel
      const resolved = resolvedModel != null ? pricing.resolveUpstreamModel?.(resolvedModel) : undefined
      const verifiedResolvedModel = resolved?.kind === "target" ? resolved.id : null
      const resolvedModelUnverified = tracking && reported === null && pricing.kind === "virtual_route" && resolved?.kind === "unverified"
      const cost = tracking ? reported ?? (input.reportedCostOnly ? null : estimateCost(started, usage, upstreamModel, pricing, resolvedModel)) : null
      if (resolvedModelUnverified) {
        console.warn("[gateway-usage] TrueFoundry resolved model could not be verified", {
          stage: "settlement", reason: "resolved_model_unverified", costSource: cost === null ? "unknown" : "selected_model_estimate",
        })
      }
      let costSource = "unknown"
      if (cost !== null) {
        costSource = reported !== null ? "upstream" : resolvedModelUnverified ? "selected_model_estimate" : "catalog_estimate"
        if (reported === null && !resolvedModelUnverified && upstreamModel && pricing.getModelPrice(started.upstreamProviderId, upstreamModel, responseModel, resolvedModel)?.source === "provider_manifest") costSource = "provider_manifest"
        if (costSource === "catalog_estimate" && started.pricing && started.pricing.kind !== "virtual_route" && responseModel && started.upstreamModel &&
            started.pricing.getModelPrice(started.upstreamProviderId, started.upstreamModel)) {
          const selectedFamily = modelFamily(started.upstreamModel)
          const responseFamily = modelFamily(responseModel)
          if (selectedFamily !== "unknown" && responseFamily !== "unknown" && selectedFamily !== responseFamily) costSource = "selected_model_estimate"
        }
      }
      const row: GatewayRequestLogRow = {
        id: pending.id,
        organization_id: started.identity.organizationId,
        org_membership_id: started.identity.orgMembershipId,
        inference_key_id: pending.inference_key_id,
        gateway_key_id: pending.gateway_key_id,
        gateway_api_key_id: pending.gateway_api_key_id,
        gateway_provider_id: pending.gateway_provider_id,
        gateway_provider_credential_id: pending.gateway_provider_credential_id,
        model_group_id: pending.model_group_id,
        credential_set_id: pending.credential_set_id,
        access_grant_id: pending.access_grant_id,
        route: started.route,
        protocol: started.protocol,
        upstream_provider_id: started.upstreamProviderId,
        upstream_host: started.upstreamHost,
        upstream_path: started.upstreamPath,
        method: started.method,
        requested_model: started.requestedModel,
        upstream_model: upstreamModel,
        stream: started.stream,
        status: state ? state.committedStatus ?? input.status : input.status,
        outcome,
        error_code: input.errorCode ?? usage?.streamError ?? null,
        input_tokens: usage?.inputTokens ?? null,
        output_tokens: usage?.outputTokens ?? null,
        total_tokens: usage ? totalTokens(usage, started.protocol) : null,
        cache_read_tokens: usage?.cacheReadTokens ?? null,
        cache_write_tokens: usage?.cacheWriteTokens ?? null,
        reasoning_tokens: usage?.reasoningTokens ?? null,
        usage_source: usage && hasUsageTokens(usage) ? usage.usageSource : "missing",
        cost_micro_usd: cost,
        upstream_request_id: input.upstreamRequestId ?? usage?.upstreamRequestId ?? null,
        openwork_request_id: started.openworkRequestId,
        started_at: startedAt,
        first_byte_at: firstByteAt,
        completed_at: now(),
        request_bytes: started.requestBytes ?? null,
        response_bytes: input.responseBytes ?? null,
        metadata: {
          ...pending.metadata,
          ...(started.pricing && responseModel ? { response_model: responseModel } : {}),
          ...(verifiedResolvedModel ? { resolved_model: verifiedResolvedModel } : {}),
          ...(resolvedModelUnverified ? { resolved_model_unverified: true } : {}),
          ...(!tracking ? { spend_tracking: "disabled" } : {}),
          ...(cost !== null && reported === null && pricing.operatorRevision ? { operator_price_revision: pricing.operatorRevision } : {}),
          cost_source: started.transcription && reported !== null ? "transcription_fee" : costSource,
          cost_complete: outcome === "ok" && !resolvedModelUnverified && cost !== null && usage?.complete !== false &&
            (reported !== null || typeof usage?.inputTokens === "number" && typeof usage?.outputTokens === "number"),
        },
      }
      finishWrite = (async () => {
        try {
          if (await startWrite !== "started") return
          const saved = await persist(() => (dependencies.updateRequestLog ?? updateRequestLogInDb)(row), "request_log_update_failed")
          if (!saved) report("request_log_not_finalized")
        } finally { gatewayUsageWrites.releaseFailedSettlement(row.openwork_request_id) }
      })()
      return finishWrite
    },
  }
}
