import * as Sentry from "@sentry/node"
import { createMiddleware } from "hono/factory"
import { isSentryEnabled, shouldEmitSentryLog } from "./instrumentation.js"
import { describeOutcome, matchedGatewayRoute, observeResponseBody, requestIdHeader, requestOutcome, statusClass } from "./request-outcome.js"
import { gatewayLog } from "./log.js"
import type { ChatCompletionReport } from "./chat-response.js"

export type PayloadLogMode = "summary"

export type InferenceRequestReport = {
  organizationId: string
  orgMembershipId: string
  inferenceKeyId: string
  gatewayKeyId?: never
  openworkRequestId: string
  route: string
  method: string
  incomingModel: string | null
  resolvedUpstreamModel: string | null
  headers: Record<string, string>
  payloadMode: PayloadLogMode
  payload: unknown
}

export type InferenceHandledErrorReport = {
  reason: string
  organizationId?: string
  orgMembershipId?: string
  inferenceKeyId?: string
  gatewayKeyId?: string
  openworkRequestId?: string
  route: string
  method: string
  incomingModel?: string | null
  resolvedUpstreamModel?: string | null
  headers?: Record<string, string>
  status?: number
  statusText?: string
  upstreamUrl?: string
  error?: string
  exception?: unknown
}

export type InferenceReporter = {
  request(report: InferenceRequestReport): void
  handledError(report: InferenceHandledErrorReport): void
  completion?(report: ChatCompletionReport & { openworkRequestId: string; organizationId: string; orgMembershipId: string; modelAlias: string }): void
}

export function sanitizeIncomingHeaders(headers: Headers) {
  return Object.fromEntries([...headers.keys()].map((name) => [name, "[REDACTED]"]))
}

export function safeAccessUrl(input: string) {
  try { const url = new URL(input); return `${url.origin}${url.pathname}` } catch { return "[invalid-url]" }
}

const httpLog = gatewayLog.child({ component: "http" })

export const inferenceAccessLogger = createMiddleware(async (c, next) => {
  const startedAt = Date.now()
  const state = requestOutcome(c.req.raw)
  c.header(requestIdHeader, state.id)
  await next()
  const response = c.res
  c.header(requestIdHeader, state.id)
  const route = matchedGatewayRoute(c)
  const status = response.status
  const stream = state.streamed === true || response.headers.get("content-type")?.split(";", 1)[0] === "text/event-stream"
  state.streamed = stream
  const finish = (end: "done" | "failed" | "cancelled") => {
    if (end === "cancelled" || (end === "failed" && c.req.raw.signal.aborted)) state.outcome = "client_aborted"
    else if (end === "failed" && (!state.outcome || state.outcome === "ok")) state.outcome = "upstream_error"
    state.errorCode ??= response.headers.get("x-openwork-error-code")
    const outcome = describeOutcome(state, status)
    const counter = { http_route: route, http_status_class: statusClass(status), final_outcome: outcome.final_outcome }
    httpLog.info("request completed", {
      ...counter, ...outcome,
      request_id: state.id, attempt_id: state.id,
      http_method: c.req.method, http_status_code: status, duration_ms: Date.now() - startedAt,
      protocol: state.protocol ?? "none", route_family: state.routeFamily ?? "none", model_family: state.modelFamily ?? "none",
      upstream_status_class: statusClass(state.upstreamStatus), streamed: stream,
    })
    if (isSentryEnabled) Sentry.metrics.count("openwork.gateway.requests", 1, { attributes: counter })
  }
  if (response.body && (stream || state.protocol !== undefined && state.outcome === undefined)) {
    c.res = new Response(observeResponseBody(response.body, finish), { status, statusText: response.statusText, headers: response.headers })
  } else finish("done")
})

export function safeInferenceReporter(reporter: InferenceReporter): InferenceReporter {
  return {
    completion(report) {
      try { reporter.completion?.(report) } catch {}
    },
    request(report) {
      try { reporter.request(report) } catch {}
    },
    handledError(report) {
      const { error, exception, statusText, ...safe } = report
      try { reporter.handledError({ ...safe, upstreamUrl: safe.upstreamUrl ? safeAccessUrl(safe.upstreamUrl) : undefined }) } catch {}
    },
  }
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function buildInferencePayloadLog(_organizationId: string, payload: unknown): { mode: PayloadLogMode; payload: unknown } {
  return { mode: "summary", payload: {
    bodyType: payload === null ? "null" : Array.isArray(payload) ? "array" : typeof payload,
    messageCount: isJsonObject(payload) && Array.isArray(payload.messages) ? payload.messages.length : 0,
    toolCount: isJsonObject(payload) && Array.isArray(payload.tools) ? payload.tools.length : 0,
    stream: isJsonObject(payload) && payload.stream === true,
  } }
}

export function buildUnparsedPayloadLog(reason: string, contentType: string | null): { mode: PayloadLogMode; payload: unknown } {
  return { mode: "summary", payload: { bodyType: "unparsed", reason, hasContentType: contentType !== null } }
}

function reportAttributes(report: InferenceRequestReport | InferenceHandledErrorReport) {
  return {
    organizationId: report.organizationId,
    orgMembershipId: report.orgMembershipId,
    inferenceKeyId: report.inferenceKeyId,
    gatewayKeyId: report.gatewayKeyId,
    openworkRequestId: report.openworkRequestId,
    route: report.route,
    method: report.method,
    incomingModel: report.incomingModel,
    resolvedUpstreamModel: report.resolvedUpstreamModel,
    headers: report.headers,
  }
}

export const sentryInferenceReporter: InferenceReporter = {
  completion(report) {
    if (shouldEmitSentryLog(report.outcome === "completed" ? "info" : "error")) {
      if (report.outcome === "completed") Sentry.logger.info("OpenWork inference completion", report)
      else Sentry.logger.error("OpenWork inference completion", report)
    }
  },
  request(report) {
    if (!shouldEmitSentryLog("info")) return
    Sentry.logger.info("OpenWork Gateway chat completions request", {
      ...reportAttributes(report), payloadMode: report.payloadMode, payload: report.payload,
    })
  },
  handledError(report) {
    const attributes = {
      ...reportAttributes(report), reason: report.reason, status: report.status,
      upstreamUrl: report.upstreamUrl ? safeAccessUrl(report.upstreamUrl) : undefined,
    }
    if (shouldEmitSentryLog("error")) Sentry.logger.error("OpenWork Gateway handled error", attributes)
    Sentry.captureMessage(`OpenWork Gateway handled error: ${report.reason}`, {
      level: "error",
      tags: { organization_id: report.organizationId, inference_key_id: report.inferenceKeyId, openwork_request_id: report.openworkRequestId, route: report.route, method: report.method },
      contexts: { inference: attributes },
    })
  },
}
