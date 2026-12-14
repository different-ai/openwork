import * as Sentry from "@sentry/node"
import { requestOutcome } from "../../request-outcome.js"
import { INFERENCE_USAGE_CONVERSION_FACTOR } from "@openwork/types/den/inference"
import type { FreeAllowanceStore, FreeUsageReceipt } from "./allowance.js"
import { FREE_OPENAI_CHAT_URL, FREE_OPENAI_RESPONSES_URL, type AutoConfig } from "./config.js"
import { freeSafetyIdentifier, type FreePrincipal } from "./principal.js"
import { isPolicyRefusal, meterFreeResponse, upstreamErrorDetails, type UpstreamErrorDetails } from "./meter.js"
import { retryFreeSettlement } from "./settlement.js"
import { freeError } from "./errors.js"
import type { FreeProtocol } from "./request.js"
import { REQUEST_LOG_UNAVAILABLE_MESSAGE, type RequestLogRecorder } from "../../request-log.js"
import { gatewayLog } from "../../log.js"
import { hasNoTransformCacheControl, isIdentityContentEncoding } from "../../relay.js"

const log = gatewayLog.child({ component: "free-auto" })
const UPSTREAM_ERROR_BODY_BYTES = 16 * 1024
const UPSTREAM_ERROR_BODY_TIMEOUT_MS = 2_000

async function readUpstreamError(response: Response, controller: AbortController): Promise<UpstreamErrorDetails> {
  if (!isIdentityContentEncoding(response.headers.get("content-encoding"))) {
    controller.abort()
    await response.body?.cancel().catch(() => undefined)
    return {}
  }
  const timeout = setTimeout(() => controller.abort(), UPSTREAM_ERROR_BODY_TIMEOUT_MS)
  const reader = response.body?.getReader()
  try {
    if (!reader) return {}
    const decoder = new TextDecoder()
    let text = ""
    while (text.length < UPSTREAM_ERROR_BODY_BYTES) {
      const chunk = await reader.read()
      if (chunk.done) break
      text += decoder.decode(chunk.value, { stream: true })
    }
    return upstreamErrorDetails(JSON.parse(text))
  } catch {
    return {}
  } finally {
    clearTimeout(timeout)
    controller.abort()
    await reader?.cancel().catch(() => undefined)
  }
}
function errorCode(error: unknown) {
  const cause = error instanceof Error && typeof error.cause === "object" && error.cause !== null ? error.cause : undefined
  const code = cause && "code" in cause ? cause.code : undefined
  return typeof code === "string" && /^[\w.-]{1,64}$/.test(code) ? code : undefined
}

export async function dispatchFreeCompletion(input: {
  config: AutoConfig; store: FreeAllowanceStore; fetch: typeof fetch;
  principal: FreePrincipal; desktopHash?: string; prepared: { body: string; stream: boolean; choices?: number; protocol?: FreeProtocol };
  signal: AbortSignal; controller: AbortController; request: Request;
  startUsageLog?: (requestId: string, stream: boolean) => RequestLogRecorder;
}) {
  const { config, store, principal, prepared, signal, controller } = input
  signal.throwIfAborted()
  const attribution = requestOutcome(input.request)
  const requestId = attribution.id
  attribution.protocol = prepared.protocol === "responses" ? "openai_responses" : "openai_chat"
  attribution.routeFamily = principal.kind === "member" ? "openwork_free" : "anonymous_free"
  attribution.modelFamily = "auto"
  attribution.streamed = prepared.stream
  const admission = await store.admit(principal, requestId, prepared.choices ?? 1, input.desktopHash)
  if (!admission.ok) {
    const sharedMessage = admission.code === "free_desktop_budget_exhausted" ? "This desktop has reached its weekly free model limit."
      : admission.code === "free_founder_budget_exhausted" ? "Organizations created by the same account have reached their shared weekly free model limit." : undefined
    const response = freeError(admission.code === "free_principal_rejected" ? 403 : 429, admission.code, sharedMessage)
    if (principal.kind === "member" && (admission.code === "anonymous_limit_exceeded" || sharedMessage)) {
      response.headers.set("X-OpenWork-Error-Code", "free_allowance_exhausted")
      response.headers.set("X-OpenWork-Usage-State", "blocked")
    }
    return response
  }
  const charge = (receipt: FreeUsageReceipt | null, release = false) => retryFreeSettlement(
    () => store.charge({ requestId, principal, windows: admission.windows, receipt, reserved: admission.reserved, release }),
    () => Sentry.captureMessage("Free Auto charge pending database recovery", {
      level: "error", tags: { route: principal.kind === "member" ? "openwork_free" : "anonymous_free" },
      extra: { requestId, receipt, principal, windows: admission.windows },
    }),
  )
  const usageLog = input.startUsageLog?.(requestId, prepared.stream) ?? null
  const startedAt = Date.now()
  const logFailure = (level: "info" | "error", message: string, fields: Record<string, string | number | undefined>) => log[level](message, {
    request_id: requestId, route: principal.kind === "member" ? "openwork_free" : "anonymous_free", safety_identifier: freeSafetyIdentifier(principal),
    organization_id: principal.kind === "member" ? principal.organizationId : undefined,
    model: config.upstreamModel, protocol: prepared.protocol ?? "chat", stream: prepared.stream,
    duration_ms: Date.now() - startedAt, ...fields,
  })
  const upstreamFields = (details: UpstreamErrorDetails) => ({
    upstream_error_type: details.type, upstream_error_code: details.code,
  })
  if (usageLog && await usageLog.whenStarted?.() === false) {
    if (admission.reserved) await charge(null, true)
    return freeError(503, "request_log_unavailable", `${REQUEST_LOG_UNAVAILABLE_MESSAGE} No allowance was consumed.`)
  }
  let paused: boolean
  try {
    paused = await store.safetyPaused(principal)
  } catch {
    if (admission.reserved) await charge(null, true)
    await usageLog?.finish({ status: 503, outcome: "upstream_error", errorCode: "free_safety_check_unavailable" })
    return freeError(503, "free_safety_check_unavailable")
  }
  if (paused) {
    if (admission.reserved) await charge(null, true)
    await usageLog?.finish({ status: 403, outcome: "upstream_error", errorCode: "free_safety_paused" })
    return freeError(403, "free_safety_paused", "Free model access is restricted. Contact OpenWork support for review.")
  }
  let response: Response
  let headerTimedOut = false
  const headerTimeout = setTimeout(() => { headerTimedOut = true; controller.abort() }, config.requestTimeoutMs)
  try {
    signal.throwIfAborted()
    response = await input.fetch(prepared.protocol === "responses" ? FREE_OPENAI_RESPONSES_URL : FREE_OPENAI_CHAT_URL, {
      method: "POST", redirect: "error", signal,
      headers: { authorization: `Bearer ${config.apiKey}`, "content-type": "application/json", accept: prepared.stream ? "text/event-stream" : "application/json" },
      body: prepared.body,
    })
  } catch (error) {
    clearTimeout(headerTimeout)
    const reason = headerTimedOut ? "upstream_timeout" : signal.aborted ? "client_cancelled" : "upstream_unreachable"
    logFailure(reason === "client_cancelled" ? "info" : "error", "free Auto request did not reach OpenAI", {
      reason, error_name: error instanceof Error ? error.name : undefined, error_code: errorCode(error),
    })
    attribution.outcome = reason === "client_cancelled" ? "client_aborted" : "upstream_unreachable"
    attribution.errorCode = reason
    controller.abort()
    await charge(null)
    await usageLog?.finish({ status: 502, outcome: attribution.outcome, errorCode: reason }).catch(() => undefined)
    return freeError(502, "free_inference_upstream_error", "Auto did not finish.")
  }
  clearTimeout(headerTimeout)
  const contentType = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase()
  const upstreamRequestId = response.headers.get("x-request-id")?.slice(0, 128)
  attribution.upstreamStatus = response.status
  if (hasNoTransformCacheControl(response.headers.get("cache-control"))) {
    attribution.outcome = "upstream_error"
    attribution.errorCode = "upstream_no_transform"
    controller.abort()
    await response.body?.cancel().catch(() => undefined)
    if (admission.reserved) await charge(null, true)
    await usageLog?.finish({ status: 502, outcome: "upstream_error", errorCode: attribution.errorCode, upstreamRequestId }).catch(() => undefined)
    const failure = freeError(502, "free_inference_upstream_error", "Auto did not finish.")
    failure.headers.set("x-openwork-request-id", requestId)
    return failure
  }
  if (!response.ok) {
    attribution.outcome = "upstream_error"
    if (admission.reserved) await charge(null, true)
    const details = await readUpstreamError(response, controller)
    logFailure("error", "free Auto upstream request failed", {
      reason: "upstream_status", http_status_code: response.status, upstream_request_id: upstreamRequestId, ...upstreamFields(details),
    })
    if (isPolicyRefusal(details)) {
      await usageLog?.finish({ status: 403, outcome: "upstream_error", errorCode: "free_policy_refusal" })
      return freeError(403, "free_policy_refusal", "This request was stopped by the model provider's safety policy.")
    }
    await usageLog?.finish({ status: 503, outcome: "upstream_error", errorCode: "free_inference_upstream_unavailable" }).catch(() => undefined)
    return freeError(503, "free_inference_upstream_unavailable", "Auto is temporarily unavailable. No allowance was consumed.")
  }
  if (!isIdentityContentEncoding(response.headers.get("content-encoding")) || !response.body || contentType !== (prepared.stream ? "text/event-stream" : "application/json")) {
    attribution.outcome = "upstream_error"
    logFailure("error", "free Auto upstream response was unreadable", {
      reason: "invalid_response", http_status_code: response.status, upstream_request_id: upstreamRequestId, content_type: contentType?.slice(0, 80),
    })
    controller.abort()
    await response.body?.cancel().catch(() => undefined)
    await charge(null)
    await usageLog?.finish({ status: 502, outcome: "upstream_error", errorCode: "free_usage_unconfirmed" }).catch(() => undefined)
    return freeError(502, "free_inference_upstream_error", "Auto did not finish.")
  }
  usageLog?.markFirstByte()
  const body = meterFreeResponse(response.body, { config, protocol: prepared.protocol, streaming: prepared.stream, choices: prepared.choices, maxBytes: config.maxResponseBytes, signal,
    onFailure: (failure) => {
      attribution.outcome = failure.reason === "client_cancelled" ? "client_aborted" : "upstream_error"
      logFailure(failure.reason === "client_cancelled" ? "info" : "error",
        failure.reason === "client_cancelled" ? "free Auto response cancelled" : "free Auto response failed", {
          reason: failure.reason, http_status_code: response.status, upstream_request_id: upstreamRequestId, ...upstreamFields(failure.upstream),
        })
    },
    settle: async (receipt) => {
      attribution.outcome ??= receipt ? "ok" : "upstream_error"
      await charge(receipt)
      if (!usageLog) return
      if (receipt) usageLog.setUsage({ complete: true, usageSource: prepared.stream ? "stream" : "json", inputTokens: receipt.inputTokens, outputTokens: receipt.outputTokens,
        costUsd: receipt.amount / INFERENCE_USAGE_CONVERSION_FACTOR, upstreamRequestId: receipt.eventId })
      await usageLog.finish(receipt ? { status: 200, outcome: "ok" } : { status: 200, outcome: attribution.outcome, errorCode: attribution.outcome === "client_aborted" ? "client_disconnected" : "free_usage_unconfirmed" })
    } })
  return new Response(body, { headers: { "content-type": contentType!, "cache-control": "no-store", "x-openwork-request-id": requestId } })
}
