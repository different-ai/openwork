import type { Context } from "hono"
import { matchedRoutes } from "hono/route"
import type { GatewayRequestOutcome, GatewayRequestProtocol } from "@openwork/types/den/gateway"
import { buildRequestId } from "./relay.js"

export const requestIdHeader = "x-openwork-request-id"

type Attribution = {
  protocol?: GatewayRequestProtocol
  routeFamily?: string
  modelFamily?: string
  upstreamStatus?: number
  committedStatus?: number
  outcome?: GatewayRequestOutcome
  errorCode?: string | null
  streamed?: boolean
}

const requests = new WeakMap<Request, Attribution & { id: string }>()
export function requestOutcome(request: Request) {
  let state = requests.get(request)
  if (!state) {
    state = { id: buildRequestId() }
    requests.set(request, state)
  }
  return state
}

export function matchedGatewayRoute(c: Context) {
  const routes = matchedRoutes(c).map(({ path }) => path).filter((path) => path !== "/*")
  return routes.filter((path) => !path.endsWith("/*")).at(-1)
    ?? routes.filter((path) => path !== "/api/v1/*").at(-1)
    ?? routes.at(-1)
    ?? "unmatched"
}

export function modelFamily(model: string | null) {
  const name = model?.toLowerCase().split(/[/.]/).filter((part) => /^(claude|gpt|o[134](?:-|$)|gemini|deepseek|qwen|llama|mistral|mixtral|grok|nova|command|glm|kimi|minimax|auto)/.test(part)).at(-1)
  if (!name) return model ? "unknown" : "none"
  if (/^(gpt|o[134])/.test(name)) return "gpt"
  if (name.startsWith("mixtral")) return "mistral"
  return /^(claude|gemini|deepseek|qwen|llama|mistral|grok|nova|command|glm|kimi|minimax|auto)/.exec(name)?.[0] ?? "unknown"
}

export function statusClass(status?: number) {
  return status !== undefined && status >= 100 && status < 600 ? `${Math.floor(status / 100)}xx` : "none"
}

export function describeOutcome(state: Attribution, status: number) {
  const final_outcome = state.outcome ?? (status < 400 ? "ok" : status < 500 ? "rejected" : "failed")
  const code = state.errorCode
  const fields = (reason: string, responsible: "openwork" | "provider" | "user_account" | "user_action" | "unknown") => ({ final_outcome, reason, responsible })
  if (final_outcome === "client_aborted") return fields("client_disconnected", "user_action")
  if (final_outcome === "ok") return fields("none", "unknown")
  switch (code) {
    case "upstream_timeout": case "upstream_idle_timeout": return fields("upstream_timeout", "provider")
    case "provider_authentication_failed": case "provider_permission_denied": return fields("provider_authentication_failed", "user_account")
    case "free_allowance_exhausted": case "free_desktop_budget_exhausted": case "free_founder_budget_exhausted": case "anonymous_limit_exceeded":
    case "openwork_gateway_usage_limit_exceeded": case "openwork_models_allowance_reached": return fields("allowance_exhausted", "openwork")
    case "internal_server_error": case "request_log_unavailable": case "openwork_gateway_accounting_unavailable":
    case "free_safety_check_unavailable": return fields("internal_error", "openwork")
    case "free_safety_paused": return fields("policy_block", "openwork")
    case "free_policy_refusal": return fields("policy_block", "provider")
  }
  if (final_outcome === "upstream_unreachable") return fields("upstream_unreachable", "provider")
  if (final_outcome === "upstream_error") return fields(status < 400 && state.streamed ? "upstream_stream_error" : "upstream_error", "provider")
  if (status === 401) return fields("authentication_failed", "user_account")
  if (status === 403) return fields("policy_block", "openwork")
  if (status === 404) return fields("not_found", "unknown")
  if (status === 400 || status === 413 || status === 422) return fields("invalid_request", "user_action")
  if (status === 429) return fields("rate_limited", "openwork")
  if (final_outcome === "rejected") return fields("policy_block", "openwork")
  if (status === 500) return fields("internal_error", "openwork")
  return fields("unknown", "unknown")
}

export function observeResponseBody(body: ReadableStream<Uint8Array>, complete: (end: "done" | "failed" | "cancelled") => void) {
  const reader = body.getReader()
  let ended = false
  const finish = (end: "done" | "failed" | "cancelled") => {
    if (ended) return
    ended = true
    complete(end)
  }
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const chunk = await reader.read()
        if (ended) return
        if (chunk.done) { finish("done"); controller.close() }
        else controller.enqueue(chunk.value)
      } catch (error) {
        if (!ended) { finish("failed"); controller.error(error) }
      }
    },
    async cancel(reason) {
      finish("cancelled")
      await reader.cancel(reason)
    },
  }, { highWaterMark: 0 })
}
