import { parseGatewayModelAlias } from "@openwork-ee/gateway-catalog"
import { cloudChatGatewayAccess, type CloudChatGatewayProtocol } from "../workbot/gateway-model.js"
import type { CloudActor } from "./cloud-actor.js"

function modelError(status: number, code: string, message: string, source?: "openwork_gateway") {
  return Response.json({ error: { code, message, source } }, { status, headers: { "Cache-Control": "no-store" } })
}

function gatewayFailure(status = 502) {
  return modelError(status, "cloud_model_gateway_unavailable", "The Cloud chat model gateway could not complete the request.")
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

export function createCloudChatModelProxy({ modelId, access, fetchGateway }: {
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
    if (typeof requested !== "string" || (requested !== configured &&
        !(configured.startsWith("gwm_") && parseGatewayModelAlias(requested)))) {
      return modelError(403, "cloud_model_not_selected", "The requested model is not configured for Cloud chats.")
    }

    const granted = await access({ organizationId: actor.organizationId, userId: actor.userId }, requested).catch(() => null)
    if (!granted) return modelError(503, "cloud_model_unavailable", "The Cloud chat model is unavailable for this member.")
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
        await response.body?.cancel().catch(() => {})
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
  fetchGateway: (...args) => fetch(...args),
})
