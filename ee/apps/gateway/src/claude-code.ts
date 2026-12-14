import { createGatewayModelAlias } from "@openwork-ee/gateway-catalog"
import { AUTO_ROUTER_THINKING_LEVELS, type AutoRouterThinkingLevel } from "@openwork/types/den/auto-router"
import { claudeCodeModelName, matchCursorModel, parseClaudeCodeModelName } from "@openwork/types/den/gateway-cursor"
import { forwardedHeaders, maxOutputTokens, translateResponse, type AutoTarget } from "./auto-router/handler.js"
import { isJsonObject, type JsonObject, chatToolCallIds, chatErrorToMessages, chatStreamToMessages, chatToMessages, estimateMessagesTokens, messagesReasoningEffort, messagesToChat } from "@openwork-ee/gateway-protocols"
import type { ReasoningStore } from "@openwork-ee/gateway-protocols"
import { cursorModels, type CursorModel } from "./cursor.js"
import type { GatewayContext } from "./middleware/gateway-auth.js"
import type { ProtocolFamily } from "@openwork-ee/gateway-upstreams"
import type { GatewayMemberAccessRow } from "./provider-access.js"
import type { ProviderCatalog } from "@openwork-ee/gateway-catalog"
import { hasNoTransformCacheControl, isEventStreamContentType, isIdentityContentEncoding, isJsonContentType, readBoundedBody, responseTransformationError, rewrittenResponseHeaders } from "./relay.js"
import { resolveSmartRouter, type SmartToolDependencies, type SmartToolRouter } from "./smart-tools.js"

export const claudeCodePathPrefix = "/api/v1/claude-code"
export const claudeCodeModelsPath = `${claudeCodePathPrefix}/v1/models`
export const claudeCodeMessagesPath = `${claudeCodePathPrefix}/v1/messages`
export const claudeCodeCountTokensPath = `${claudeCodePathPrefix}/v1/messages/count_tokens`

export type ClaudeCodeDependencies = {
  loadMemberGatewayAccess: (identity: GatewayContext) => Promise<GatewayMemberAccessRow[]>
  catalog: ProviderCatalog
  reasoningStore: ReasoningStore
  forward: (target: AutoTarget) => Promise<Response>
  smart?: SmartToolDependencies
}

const MESSAGES_FAMILIES: ReadonlySet<ProtocolFamily> = new Set(["anthropic", "google_vertex_anthropic", "microsoft_foundry"])

const MESSAGES_HEADERS = ["anthropic-version", "anthropic-beta"]

export function claudeCodeError(status: number, type: string, message: string) {
  return Response.json({ type: "error", error: { type, message } }, { status })
}

function contextWindow(model: CursorModel): number | null {
  const limit = model.row.model?.model_config.limit
  const context = isJsonObject(limit) ? limit.context : null
  return typeof context === "number" && Number.isFinite(context) ? context : null
}

export function claudeCodeName(model: CursorModel) {
  return claudeCodeModelName({ name: model.name, modelId: model.modelId, contextWindow: contextWindow(model) })
}

export function listClaudeCodeModels(models: CursorModel[], routers: SmartToolRouter[] = []) {
  const data = [...models.map((model) => ({
    type: "model" as const,
    id: claudeCodeName(model),
    display_name: model.name,
    created_at: (model.row.model?.created_at ?? new Date(0)).toISOString(),
  })), ...routers.map((router) => ({
    type: "model" as const,
    id: router.toolName,
    display_name: router.name,
    created_at: new Date(0).toISOString(),
  }))]
  return { data, has_more: false, first_id: data[0]?.id ?? null, last_id: data[data.length - 1]?.id ?? null }
}

function resolveModel(requested: unknown, models: CursorModel[], smartError?: () => Response): { model: CursorModel } | { error: Response } {
  const parsed = parseClaudeCodeModelName(requested)
  if (parsed) {
    const match = matchCursorModel(parsed, models)
    if (match.kind === "found") return { model: match.model }
    if (match.kind === "ambiguous") return { error: claudeCodeError(400, "invalid_request_error", `More than one of your models matches ${String(requested)}. Copy the settings again from Set up Claude Code in your OpenWork Library.`) }
  }
  const raw = typeof requested === "string" ? requested.replace(/\[[^\]]*\]\s*$/, "").trim().toLowerCase() : ""
  const byCatalogId = raw ? models.filter((model) => model.row.model?.model_id.toLowerCase() === raw) : []
  if (byCatalogId.length === 1 && byCatalogId[0]) return { model: byCatalogId[0] }
  if (smartError) return { error: smartError() }
  return { error: claudeCodeError(404, "not_found_error", `${String(requested)} is not one of your OpenWork models. Copy the settings from Set up Claude Code in your OpenWork Library, or pick a model with /model.`) }
}

function requestedEffort(body: JsonObject, levels: readonly AutoRouterThinkingLevel[]): AutoRouterThinkingLevel {
  const effort = messagesReasoningEffort(body)
  return AUTO_ROUTER_THINKING_LEVELS.find((level) => level === effort && levels.includes(level)) ?? "default"
}

function unreadableMessagesResponse(response: Response, message: string) {
  const failure = claudeCodeError(502, "api_error", message)
  const requestId = response.headers.get("x-openwork-request-id")
  if (requestId) failure.headers.set("x-openwork-request-id", requestId)
  return failure
}

async function asMessagesError(response: Response, native = false): Promise<Response> {
  if (response.ok || !isJsonContentType(response.headers.get("content-type"))) return response
  const transformationError = responseTransformationError(response.headers)
  if (native && hasNoTransformCacheControl(response.headers.get("cache-control")) && isIdentityContentEncoding(response.headers.get("content-encoding"))) {
    try {
      const bytes = await readBoundedBody({ body: response.body, signal: AbortSignal.timeout(5000) }, 1_048_576)
      const body: unknown = JSON.parse(new TextDecoder().decode(bytes))
      if (isJsonObject(body) && body.type === "error") {
        return new Response(bytes, { status: response.status, statusText: response.statusText, headers: response.headers })
      }
    } catch {}
  }
  if (transformationError) {
    await response.body?.cancel().catch(() => {})
    return unreadableMessagesResponse(response, transformationError)
  }
  const body: unknown = await response.json().catch(() => null)
  const headers = rewrittenResponseHeaders(response.headers)
  const converted = isJsonObject(body) && body.type === "error" ? body : chatErrorToMessages(body, response.status)
  return new Response(JSON.stringify(converted), { status: response.status, headers })
}

async function asMessages(response: Response, model: string): Promise<Response> {
  if (!response.ok) return asMessagesError(response)
  const contentType = response.headers.get("content-type")
  const json = isJsonContentType(contentType)
  const eventStream = response.body && isEventStreamContentType(contentType) ? response.body : null
  if (!json && !eventStream) return response
  const transformationError = responseTransformationError(response.headers)
  if (transformationError) {
    await response.body?.cancel().catch(() => {})
    return unreadableMessagesResponse(response, transformationError)
  }
  const headers = rewrittenResponseHeaders(response.headers)
  if (eventStream) {
    headers.set("content-type", "text/event-stream; charset=utf-8")
    return new Response(chatStreamToMessages(eventStream, model), { status: response.status, headers })
  }
  let body: unknown
  try {
    body = await response.json()
  } catch {
    return unreadableMessagesResponse(response, "The provider returned an unreadable JSON response.")
  }
  headers.set("content-type", "application/json")
  return new Response(JSON.stringify(chatToMessages(body, model)), { status: response.status, headers })
}

function messagesHeaders(request: Request): Record<string, string> {
  const headers: Record<string, string> = {}
  for (const name of MESSAGES_HEADERS) {
    const value = request.headers.get(name)
    if (value) headers[name] = value
  }
  return headers
}

export async function handleClaudeCodeMessages(input: {
  request: Request
  body: JsonObject
  identity: GatewayContext
  dependencies: ClaudeCodeDependencies
}): Promise<Response> {
  const { request, body, identity, dependencies } = input
  const smart = await resolveSmartRouter(body.model, identity, dependencies.smart)
  if (smart.kind === "router" && dependencies.smart) {
    const answer = await dependencies.smart.route({ request, body: messagesToChat(body), routerId: smart.routerId })
    return asMessages(answer, typeof body.model === "string" ? body.model : "smart")
  }
  const models = cursorModels(await dependencies.loadMemberGatewayAccess(identity), dependencies.catalog)
  const resolved = resolveModel(body.model, models, smart.kind === "unavailable" ? smart.error : undefined)
  if ("error" in resolved) return asMessagesError(resolved.error)
  const { model } = resolved
  const providerModel = model.row.model
  if (!providerModel) return claudeCodeError(404, "not_found_error", `${String(body.model)} is not one of your OpenWork models.`)
  const alias = createGatewayModelAlias({ modelGroupId: model.row.group.id, credentialSetId: model.row.credentialSet.id, gatewayProviderModelId: providerModel.id })
  const requestedName = typeof body.model === "string" ? body.model : claudeCodeName(model)

  if (MESSAGES_FAMILIES.has(model.family)) {
    const response = await dependencies.forward({
      inferenceProviderId: model.row.provider.id,
      request: new Request(request.url, {
        method: "POST",
        headers: forwardedHeaders(request, messagesHeaders(request)),
        body: JSON.stringify({ ...body, model: alias }),
        signal: request.signal,
      }),
      model: alias,
      rest: "messages",
      search: "",
      protocol: "anthropic_messages",
    })
    return asMessagesError(response, true)
  }

  const chat = messagesToChat(body)
  const thinking = requestedEffort(body, model.thinkingLevels)
  const translated = model.translator.toUpstream({
    body: chat,
    model: alias,
    upstreamModel: providerModel.model_id,
    thinkingLevel: thinking,
    thinkingLevels: model.thinkingLevels,
    maxOutputTokens: maxOutputTokens(model.row),
    reasoning: await dependencies.reasoningStore.recall(identity.organizationId, chatToolCallIds(chat)),
  })
  const response = await dependencies.forward({
    inferenceProviderId: model.row.provider.id,
    request: new Request(request.url, {
      method: "POST",
      headers: forwardedHeaders(request, translated.headers),
      body: JSON.stringify(translated.body),
      signal: request.signal,
    }),
    model: alias,
    rest: translated.rest,
    search: translated.search,
    protocol: translated.protocol,
  })
  const answer = await translateResponse(response, model.translator, {
    route: { provider: model.row.provider.provider_id, model: providerModel.model_id, thinking, reason: "claude-code", name: model.name },
    stream: chat.stream === true,
    remember: (toolCallIds, payload) => { void dependencies.reasoningStore.remember(identity.organizationId, toolCallIds, payload) },
  }, { smart: false })
  return asMessages(answer, requestedName)
}

export function claudeCodeCountTokens(body: JsonObject) {
  return { input_tokens: estimateMessagesTokens(body) }
}
