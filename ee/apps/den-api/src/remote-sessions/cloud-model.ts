import { parseGatewayModelAlias } from "@openwork-ee/gateway-catalog"
import { CLOUD_CHAT_FREE_GRANT_HEADER } from "@openwork/free-auto"
import { hasOpenWorkModelsAllowanceHttpMarker, INFERENCE_MODEL_ALIASES, isInferenceWindowType, openWorkModelsAllowanceErrorBody } from "@openwork/types/den/inference"
import { CLOUD_FREE_MODEL_ID } from "./cloud-free-id.js"
import type { cloudFreeAccess } from "./cloud-free.js"
import type { cloudPaidAccess } from "./cloud-paid.js"
import { appLogger } from "../observability/logger.js"
import { cloudChatGatewayAccess, type CloudChatGatewayProtocol } from "../workbot/gateway-model.js"
import type { CloudActor } from "./cloud-actor.js"

import { gatewayModelError, GATEWAY_MODEL_ERRORS } from "@openwork/types/den/gateway"

function modelError(status: number, code: string, message: string, source?: "openwork_gateway") {
  return Response.json({ error: { code, message, source } }, { status, headers: { "Cache-Control": "no-store" } })
}

function gatewayFailure(status = 502) {
  return modelError(status, "cloud_model_gateway_unavailable", "The Cloud chat model gateway could not complete the request.")
}

function allowanceReached(paid?: Response, resetsAt?: string | null) {
  const headers = new Headers({ "cache-control": "no-store", "x-openwork-usage-state": "blocked", "x-should-retry": "false" })
  const windowType = paid?.headers.get("x-openwork-limit-window-type")
  const resetAt = paid?.headers.get("x-openwork-limit-reset-at")
  const error = paid ? {
    ...openWorkModelsAllowanceErrorBody().error,
    ...(isInferenceWindowType(windowType) && { windowType }),
    ...(resetAt && Number.isFinite(Date.parse(resetAt)) && { resetAt: new Date(resetAt).toISOString() }),
  }
    : { code: "free_allowance_exhausted", message: "You’ve reached your free model limit.", ...(resetsAt && { resetsAt }) }
  headers.set("x-openwork-error-code", error.code)
  if (paid) {
    for (const name of ["retry-after", "x-openwork-limit-reset-at", "x-openwork-limit-window-type"]) {
      const value = paid.headers.get(name)
      if (value) headers.set(name, value)
    }
  } else if (resetsAt) {
    headers.set("x-openwork-limit-reset-at", resetsAt)
    headers.set("x-openwork-limit-window-type", "weekly")
  }
  return Response.json({ error }, { status: 429, headers })
}

const routes = {
  "/chat/completions": { protocol: "openai", invalid: "A Chat Completions request with messages is required." },
  "/responses": { protocol: "openai-responses", invalid: "A Responses request with input is required." },
  "/messages": { protocol: "anthropic", invalid: "A Messages request with messages is required." },
  "/generate": { protocol: "google", invalid: "A Generate Content request with model, contents and stream is required." },
} satisfies Record<string, { protocol: CloudChatGatewayProtocol; invalid: string }>

const callbackPrefix = "/v1/internal/cloud-chats"
const googleFields = new Set([
  "contents", "tools", "toolConfig", "tool_config", "safetySettings", "safety_settings",
  "systemInstruction", "system_instruction", "generationConfig", "generation_config", "labels",
])

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

const providerErrorByteLimit = 8 * 1024
const providerErrorReadTimeoutMs = 1000
const openAiErrorTypes = [
  "invalid_request_error", "invalid_api_key", "authentication_error", "permission_denied",
  "rate_limit_error", "rate_limit_exceeded", "insufficient_quota", "model_not_found", "server_error", "api_error",
]
const providerErrorTypes: Record<CloudChatGatewayProtocol, readonly string[]> = {
  anthropic: [
    "invalid_request_error", "authentication_error", "permission_error", "not_found_error",
    "request_too_large", "rate_limit_error", "api_error", "overloaded_error",
  ],
  openai: openAiErrorTypes,
  "openai-responses": openAiErrorTypes,
  google: [
    "INVALID_ARGUMENT", "FAILED_PRECONDITION", "UNAUTHENTICATED", "PERMISSION_DENIED", "NOT_FOUND",
    "RESOURCE_EXHAUSTED", "INTERNAL", "UNAVAILABLE",
  ],
}
const providerErrorReasons = [
  ["tool_use_without_result", /tool_use.{0,120}(?:without|followed by|must have|no matching).{0,120}tool_result|tool_result.{0,80}(?:missing|not found).{0,80}tool_use/iu],
  ["tool_result_without_use", /tool_result.{0,120}(?:without|corresponding|matching).{0,120}tool_use|unexpected.{0,24}tool_use_id.{0,120}tool_result/iu],
  ["thinking_block", /\b(?:redacted_thinking|thinking[ _-]+blocks?)\b/iu],
  ["empty_content_block", /empty content blocks?|content blocks? (?:must not|cannot) be empty|text content blocks? must be non-empty/iu],
  ["cache_control_limit", /cache[ _-]+control.{0,120}(?:limit|maximum|at most|too many)|(?:maximum|at most|too many).{0,120}cache[ _-]+control/iu],
  ["context_length", /context[_ -]length|context window|too many input tokens/iu],
  ["max_tokens", /\bmax_(?:output_|completion_)?tokens\b/iu],
  ["tool_schema", /tool[ _-]+schema|(?:input|json)[ _-]+schema|invalid schema for (?:tool|function)/iu],
  ["tool_name", /(?:tool|function)[ _-]+name|(?:tools|functions)\.\d+\.name/iu],
  ["unsupported_parameter", /unsupported[ _-]+parameter|unknown[ _-]+parameter|unrecognized[ _-]+request[ _-]+argument/iu],
  ["image_or_document", /\b(?:image|document) (?:content|block|format|size|source|is|must)|unsupported (?:image|document)\b/iu],
  ["model_not_found", /\bmodel_not_found\b|\bmodel\b.{0,120}(?:not found|does not exist)|(?:not found|does not exist).{0,80}\bmodel\b/iu],
] as const
const diagnosticFields = new Set([
  "messages", "input", "contents", "content", "parts", "role", "type", "text", "thinking", "redacted_thinking",
  "signature", "tools", "tool_calls", "tool_use_id", "tool_choice", "function", "name", "input_schema", "parameters",
  "cache_control", "max_tokens", "max_output_tokens", "max_completion_tokens", "model", "image", "document", "source",
  "adaptive", "enabled", "block_binding", "budget_tokens", "display", "output_config", "effort",
])

async function readProviderError(response: Response): Promise<Record<string, unknown> | undefined> {
  if (!response.body || Number(response.headers.get("content-length")) > providerErrorByteLimit) return
  const reader = response.body.getReader()
  const buffer = new Uint8Array(providerErrorByteLimit)
  let used = 0
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    void reader.cancel().catch(() => {})
  }, providerErrorReadTimeoutMs)
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (timedOut) return
      if (done) break
      if (value.byteLength > buffer.length - used) return
      buffer.set(value, used)
      used += value.byteLength
    }
    const parsed: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, used)))
    return isJsonObject(parsed) ? parsed : undefined
  } catch {
    return undefined
  } finally {
    clearTimeout(timer)
    reader.releaseLock()
  }
}

function diagnosticFieldPath(message: string) {
  const path = /^[a-z_][a-z_0-9.]*(?=[:\s]|$)/u.exec(message)?.[0]
  if (!path || path.length > 80 || !/^[a-z_]+(?:\.(?:\d{1,6}|[a-z_]+)){0,8}$/u.test(path)) return
  return path.split(".").every(field => /^\d/u.test(field) || diagnosticFields.has(field)) ? path : undefined
}

async function warnProviderRejection(response: Response, protocol: CloudChatGatewayProtocol, organizationId: string, stream: boolean) {
  const payload = await readProviderError(response)
  const error = isJsonObject(payload?.error) ? payload.error : undefined
  const type = error?.type ?? (protocol === "google" ? error?.status : undefined) ?? error?.code ?? payload?.type
  const message = typeof error?.message === "string" ? error.message : ""
  const reason = providerErrorReasons.find(([, pattern]) => pattern.test(message))?.[0] ?? "other"
  const path = diagnosticFieldPath(message)
  appLogger.warn("cloud_model_provider_rejected", {
    protocol,
    upstream_status: response.status,
    provider_error_type: providerErrorTypes[protocol].find(known => known === type) ?? "other",
    reason,
    ...(path ? { field_path: path } : {}),
    organization_id: organizationId,
    stream,
  })
}

function googlePayload(envelope: Record<string, unknown>) {
  const { model, body, stream } = envelope
  if (Object.keys(envelope).length !== 3 || typeof model !== "string" || !model || typeof stream !== "boolean" || !isJsonObject(body)) return null
  if (!Object.keys(body).every(key => googleFields.has(key)) || !Array.isArray(body.contents) || body.contents.length === 0) return null
  if (!body.contents.every(content => isJsonObject(content) && Array.isArray(content.parts) && content.parts.every(isJsonObject))) return null
  return { body, stream }
}

function isModelRoute(path: string): path is keyof typeof routes {
  return Object.hasOwn(routes, path)
}

export function createCloudChatModelProxy({ modelId, access, fetchGateway, freeAccess, paidAccess }: {
  freeAccess?: typeof cloudFreeAccess
  paidAccess?: typeof cloudPaidAccess
  modelId: () => string | undefined
  access: typeof cloudChatGatewayAccess
  fetchGateway: typeof fetch
}) {
  return async (actor: CloudActor, request: Request): Promise<Response> => {
    const configured = modelId()?.trim()
    if (!configured) return modelError(503, "cloud_model_not_configured", "Cloud chat inference is not configured.")
    if (request.method !== "POST") return modelError(405, "cloud_model_method_not_allowed", "Only POST is supported.")
    const pathname = new URL(request.url).pathname
    const path = pathname.startsWith(callbackPrefix) ? pathname.slice(callbackPrefix.length) : ""
    if (!isModelRoute(path)) return modelError(404, "cloud_model_route_not_found", "This inference route is not supported.")
    const route = routes[path]

    const body: unknown = await request.json().catch(() => null)
    const invalid = () => modelError(400, "cloud_model_invalid_request", route.invalid)
    if (!isJsonObject(body)) return invalid()
    const google = route.protocol === "google" ? googlePayload(body) : null
    if (route.protocol === "google" ? !google : route.protocol === "openai-responses"
      ? typeof body.input !== "string" && !Array.isArray(body.input)
      : !Array.isArray(body.messages)) return invalid()
    const requested = body.model
    const free = requested === CLOUD_FREE_MODEL_ID
    const managed = configured.startsWith("gwm_")
    const paid = managed && typeof requested === "string" && Object.hasOwn(INFERENCE_MODEL_ALIASES, requested)
    if (typeof requested !== "string" || (free
      ? !managed || !freeAccess || route.protocol !== "openai-responses"
      : paid ? !paidAccess || route.protocol !== "openai"
      : requested !== configured && !(managed && parseGatewayModelAlias(requested)))) {
      return modelError(403, "cloud_model_not_selected", "The requested model is not configured for Cloud chats.")
    }

    const granted = free
      ? await freeAccess?.(actor).catch(() => null)
      : paid ? await paidAccess?.(actor, requested).catch(() => null)
      : await access({ organizationId: actor.organizationId, userId: actor.userId }, requested).catch(() => null)
    if (free && !granted) return modelError(403, "free_model_unavailable", "OpenWork Free is unavailable. Check your allowance or choose another model.")
    if (paid && !granted) return modelError(403, "managed_model_unavailable", "OpenWork Models is unavailable. Choose another model or ask an admin.")
    if (!granted) return modelError(503, "cloud_model_unavailable", "The Cloud chat model is unavailable for this member.")
    if ("exhausted" in granted && granted.exhausted) return allowanceReached(undefined, granted.resetsAt)
    if (granted.protocol !== route.protocol) {
      return modelError(501, "cloud_model_protocol_unsupported", "The requested model does not support this inference route.")
    }

    const base = URL.parse(granted.baseUrl)
    if (!base || base.username || base.password || base.search || base.hash ||
        (base.protocol !== "https:" && !(base.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(base.hostname)))) {
      return gatewayFailure()
    }
    const model = granted.model ?? requested
    if (google && (!model || /[^a-zA-Z0-9_.-]/.test(model))) return gatewayFailure()
    const operation = google ? `/models/${model}:${google.stream ? "streamGenerateContent?alt=sse" : "generateContent"}` : path
    const endpoint = `${base.origin}${base.pathname.replace(/\/+$/, "")}${operation}`
    const credentialHeaders: Record<string, string> = route.protocol === "anthropic"
      ? { "x-api-key": granted.apiKey, "anthropic-version": "2023-06-01" }
      : google ? { "x-goog-api-key": granted.apiKey }
      : { authorization: `Bearer ${granted.apiKey}` }
    const anthropicBeta = route.protocol === "anthropic" ? request.headers.get("anthropic-beta") : null
    try {
      const response = await fetchGateway(endpoint, {
        method: "POST",
        headers: {
          ...credentialHeaders,
          ...(free && "grant" in granted ? { [CLOUD_CHAT_FREE_GRANT_HEADER]: granted.grant } : {}),
          ...(anthropicBeta !== null ? { "anthropic-beta": anthropicBeta } : {}),
          "content-type": "application/json",
          accept: "text/event-stream, application/json",
        },
        body: JSON.stringify(google ? google.body : { ...body, model }),
        redirect: "manual",
        signal: request.signal,
      })
      const contentType = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase()
      if (!response.ok || !response.body || (contentType !== "application/json" && contentType !== "text/event-stream")) {
        const code = response.headers.get("x-openwork-error-code")
        if (!response.ok && gatewayModelError(code)) {
          await response.body?.cancel().catch(() => {})
          const rejection = modelError(response.status, code, GATEWAY_MODEL_ERRORS[code], "openwork_gateway")
          rejection.headers.set("x-should-retry", "false")
          return rejection
        }
        if (response.status >= 400 && response.status < 500 && ![401, 403, 429].includes(response.status)) {
          await warnProviderRejection(response, route.protocol, actor.organizationId, (google?.stream ?? body.stream) === true).catch(() => {})
        }
        await response.body?.cancel().catch(() => {})
        if (paid && hasOpenWorkModelsAllowanceHttpMarker(response)) return allowanceReached(response)
        if (free && response.status === 429 && response.headers.get("x-openwork-error-code") === "free_allowance_exhausted"
          && response.headers.get("x-openwork-usage-state") === "blocked") return allowanceReached()
        if (response.status === 401) {
          return modelError(401, "provider_authentication_failed",
            "Choose another model or ask your admin to check the model connection.", "openwork_gateway")
        }
        if (response.status === 403) {
          return modelError(403, "provider_permission_denied",
            "Choose another model or ask your admin to check access to this model.", "openwork_gateway")
        }
        if (response.status === 400 || response.status === 413 || response.status === 422) {
          return modelError(response.status, "cloud_model_request_rejected", response.status === 413
            ? "The request is too large for this model. Try a shorter message or fewer attachments."
            : "The model rejected this request. Try a new chat or choose a different model.")
        }
        return gatewayFailure(response.status === 429 ? 429 : 502)
      }
      return new Response(response.body, { headers: { "Content-Type": contentType, "Cache-Control": "no-store" } })
    } catch {
      return gatewayFailure()
    }
  }
}

export const proxyChatModel = createCloudChatModelProxy({
  modelId: () => process.env.OPENWORK_CHAT_MODEL_ID,
  access: cloudChatGatewayAccess,
  freeAccess: async actor => (await import("./cloud-free.js")).cloudFreeAccess(actor),
  paidAccess: async (actor, model) => (await import("./cloud-paid.js")).cloudPaidAccess(actor, model),
  fetchGateway: (...args) => fetch(...args),
})
