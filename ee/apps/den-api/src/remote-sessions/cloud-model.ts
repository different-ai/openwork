import { cloudAgentGatewayAccess } from "../workbot/gateway-model.js"
import type { CloudActor } from "./cloud-actor.js"

function modelError(status: number, code: string, message: string) {
  return Response.json({ error: { code, message } }, { status, headers: { "Cache-Control": "no-store" } })
}

function gatewayFailure(status = 502) {
  return modelError(status, "cloud_model_gateway_unavailable", "The Cloud chat model gateway could not complete the request.")
}

export function createCloudChatModelProxy({ modelId, access, fetchGateway }: {
  modelId: () => string | undefined
  access: typeof cloudAgentGatewayAccess
  fetchGateway: typeof fetch
}) {
  return async (actor: CloudActor, request: Request): Promise<Response> => {
    const id = modelId()?.trim()
    if (!id) return modelError(503, "cloud_model_not_configured", "Cloud chat inference is not configured.")
    if (request.method !== "POST") return modelError(405, "cloud_model_method_not_allowed", "Only POST is supported.")
    const body: unknown = await request.json().catch(() => null)
    if (typeof body !== "object" || !body || !("messages" in body) || !Array.isArray(body.messages)) {
      return modelError(400, "cloud_model_invalid_request", "A Chat Completions request with messages is required.")
    }
    if (!("model" in body) || body.model !== id) {
      return modelError(403, "cloud_model_not_selected", "The requested model is not configured for Cloud chats.")
    }

    const granted = await access({ organizationId: actor.organizationId, userId: actor.userId }, id).catch(() => null)
    if (!granted) return modelError(503, "cloud_model_unavailable", "The Cloud chat model is unavailable for this member.")
    if (granted.protocol !== "openai") {
      return modelError(501, "cloud_model_protocol_unsupported", "Cloud chats currently support only Chat Completions models.")
    }

    const base = URL.parse(granted.baseUrl)
    if (!base || base.username || base.password || base.search || base.hash ||
        (base.protocol !== "https:" && !(base.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(base.hostname)))) {
      return gatewayFailure()
    }
    const endpoint = `${base.href.replace(/\/+$/, "")}/chat/completions`
    try {
      const response = await fetchGateway(endpoint, {
        method: "POST",
        headers: {
          authorization: `Bearer ${granted.apiKey}`,
          "content-type": "application/json",
          accept: "text/event-stream, application/json",
        },
        body: JSON.stringify({ ...body, model: granted.model ?? id }),
        redirect: "manual",
        signal: request.signal,
      })
      const contentType = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase()
      if (!response.ok || !response.body || (contentType !== "application/json" && contentType !== "text/event-stream")) {
        await response.body?.cancel()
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
  access: cloudAgentGatewayAccess,
  fetchGateway: (...args) => fetch(...args),
})
