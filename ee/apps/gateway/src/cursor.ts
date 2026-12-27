import { createGatewayModelAlias } from "@openwork-ee/gateway-catalog"
import { AUTO_ROUTER_THINKING_LEVELS, autoRouterThinkingLevels, type AutoRouterThinkingLevel } from "@openwork/types/den/auto-router"
import { cursorModelName, matchCursorModel, parseCursorModelName } from "@openwork/types/den/gateway-cursor"
import {
  accessPriority, defaultGatewayTranslator, forwardedHeaders, maxOutputTokens, translateResponse, type AutoTarget, type ResolveGatewayTranslator,
} from "./auto-router/handler.js"
import { isJsonObject, type JsonObject, chatToolCallIds, type AutoTranslator, chatStreamToResponses, chatToResponses, responsesReasoningEffort, responsesToChat, type ResponsesToolNames } from "@openwork-ee/gateway-protocols"
import type { ReasoningStore } from "@openwork-ee/gateway-protocols"
import type { GatewayContext } from "./middleware/gateway-auth.js"
import { classifyProtocolFamily, type ProtocolFamily } from "@openwork-ee/gateway-upstreams"
import type { GatewayMemberAccessRow } from "./provider-access.js"
import type { ProviderCatalog } from "@openwork-ee/gateway-catalog"
import { isEventStreamContentType, isJsonContentType, responseTransformationRejection, rewrittenResponseHeaders } from "./relay.js"
import { resolveSmartRouter, type SmartToolDependencies, type SmartToolRouter } from "./smart-tools.js"

export const cursorPathPrefix = "/api/v1/cursor"
export const cursorModelsPath = `${cursorPathPrefix}/models`
export const cursorApiPaths = {
  [`${cursorPathPrefix}/chat/completions`]: "chat",
  [`${cursorPathPrefix}/responses`]: "responses",
} as const satisfies Record<string, CursorApi>
export type CursorApi = "chat" | "responses"

export type CursorDependencies = {
  loadMemberGatewayAccess: (identity: GatewayContext) => Promise<GatewayMemberAccessRow[]>
  catalog: ProviderCatalog
  resolveTranslator?: ResolveGatewayTranslator
  reasoningStore: ReasoningStore
  forward: (target: AutoTarget) => Promise<Response>
  smart?: SmartToolDependencies
}

export type CursorModel = {
  modelId: string
  family: ProtocolFamily
  name: string
  row: GatewayMemberAccessRow
  translator: AutoTranslator
  thinkingLevels: AutoRouterThinkingLevel[]
}

export function cursorModels(
  rows: GatewayMemberAccessRow[],
  catalog: ProviderCatalog,
  resolveTranslator: ResolveGatewayTranslator = defaultGatewayTranslator,
): CursorModel[] {
  const best = new Map<string, GatewayMemberAccessRow>()
  for (const row of rows) {
    if (row.group.profile != null || !row.model || row.model.gateway_provider_id !== row.provider.id) continue
    const current = best.get(row.model.id)
    if (!current || accessPriority(row) > accessPriority(current)
      || (accessPriority(row) === accessPriority(current) && row.grant.id.localeCompare(current.grant.id) < 0)) best.set(row.model.id, row)
  }
  const models: CursorModel[] = []
  for (const row of best.values()) {
    if (!row.model) continue
    const catalogProvider = catalog.getCatalogProvider(row.provider.provider_id)
    const family = classifyProtocolFamily(catalogProvider)
    const translator = family ? resolveTranslator(row.provider.id, family, catalogProvider?.npm ?? null) : null
    if (!family || !translator) continue
    models.push({
      modelId: row.model.id,
      family,
      name: row.model.name || row.model.model_id,
      row,
      translator,
      thinkingLevels: autoRouterThinkingLevels(row.model.model_id, row.model.model_config),
    })
  }
  return models.sort((a, b) => a.name.localeCompare(b.name) || a.modelId.localeCompare(b.modelId))
}

export function listCursorModels(models: CursorModel[], routers: SmartToolRouter[] = []) {
  return {
    object: "list" as const,
    data: [...models.map((model) => ({
      id: cursorModelName(model),
      object: "model" as const,
      created: model.row.model ? Math.floor(model.row.model.created_at.getTime() / 1000) : 0,
      owned_by: model.row.provider.provider_id,
      name: model.name,
      openwork: {
        provider_name: model.row.provider.name,
        thinking_levels: model.thinkingLevels,
      },
    })), ...routers.map((router) => ({
      id: router.toolName,
      object: "model" as const,
      created: 0,
      owned_by: "openwork",
      name: router.name,
      openwork: {
        provider_name: "OpenWork",
        thinking_levels: ["default" as const],
        smart_router: true,
      },
    }))],
  }
}

export function cursorError(status: number, code: string, message: string) {
  return Response.json({ error: { message, type: status >= 500 ? "api_error" : "invalid_request_error", code } }, { status })
}

export function normalizeCursorChatBody(body: JsonObject): JsonObject {
  const next: JsonObject = { ...body }
  if (Array.isArray(body.tools)) {
    next.tools = body.tools.map((tool) => {
      if (!isJsonObject(tool) || tool.type !== "function" || isJsonObject(tool.function) || typeof tool.name !== "string") return tool
      const { type, name, description, parameters, strict, ...rest } = tool
      return { ...rest, type, function: {
        name,
        ...(description === undefined ? {} : { description }),
        ...(parameters === undefined ? {} : { parameters }),
        ...(strict === undefined ? {} : { strict }),
      } }
    })
  }
  const choice = body.tool_choice
  if (isJsonObject(choice) && choice.type === "function" && !isJsonObject(choice.function) && typeof choice.name === "string") {
    next.tool_choice = { type: "function", function: { name: choice.name } }
  }
  return next
}

export function requestedEffort(body: JsonObject, levels: readonly AutoRouterThinkingLevel[]): AutoRouterThinkingLevel | null {
  const effort = responsesReasoningEffort(body)
  return AUTO_ROUTER_THINKING_LEVELS.find((level) => level === effort && levels.includes(level)) ?? null
}

export async function asResponses(response: Response, model: string, tools?: ResponsesToolNames): Promise<Response> {
  if (!response.ok) return response
  const contentType = response.headers.get("content-type")
  const json = isJsonContentType(contentType)
  const eventStream = response.body && isEventStreamContentType(contentType) ? response.body : null
  if (!json && !eventStream) return response
  const fail = (message: string) => {
    const failure = cursorError(502, "upstream_error", message)
    const requestId = response.headers.get("x-openwork-request-id")
    if (requestId) failure.headers.set("x-openwork-request-id", requestId)
    return failure
  }
  const rejection = responseTransformationRejection(response.headers)
  if (rejection) {
    await response.body?.cancel(rejection).catch(() => {})
    return fail(rejection.message)
  }
  const headers = rewrittenResponseHeaders(response.headers)
  if (eventStream) {
    headers.set("content-type", "text/event-stream; charset=utf-8")
    return new Response(chatStreamToResponses(eventStream, model, tools), { status: response.status, headers })
  }
  let body: unknown
  try {
    body = await response.json()
  } catch {
    return fail("The provider returned an unreadable JSON response.")
  }
  headers.set("content-type", "application/json")
  return new Response(JSON.stringify(chatToResponses(body, model, tools)), { status: response.status, headers })
}

export async function sendTranslatedChat(input: {
  request: Request
  body: JsonObject
  model: CursorModel
  thinking: AutoRouterThinkingLevel
  identity: GatewayContext
  dependencies: CursorDependencies
  reason: string
}): Promise<Response> {
  const { request, body, model, thinking, identity, dependencies } = input
  const row = model.row
  const providerModel = row.model
  if (!providerModel) return cursorError(404, "model_not_found", `${model.name} is not one of your OpenWork models.`)
  const alias = createGatewayModelAlias({ modelGroupId: row.group.id, credentialSetId: row.credentialSet.id, gatewayProviderModelId: providerModel.id })
  const translated = model.translator.toUpstream({
    body,
    model: alias,
    upstreamModel: providerModel.model_id,
    thinkingLevel: thinking,
    thinkingLevels: model.thinkingLevels,
    maxOutputTokens: maxOutputTokens(row),
    reasoning: await dependencies.reasoningStore.recall(identity.organizationId, chatToolCallIds(body)),
  })
  const response = await dependencies.forward({
    inferenceProviderId: row.provider.id,
    family: model.family,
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
  return translateResponse(response, model.translator, {
    route: { provider: row.provider.provider_id, model: providerModel.model_id, thinking, reason: input.reason, name: model.name },
    stream: body.stream === true,
    remember: (toolCallIds, payload) => { void dependencies.reasoningStore.remember(identity.organizationId, toolCallIds, payload) },
  }, { smart: false })
}

export async function handleCursorChat(input: {
  request: Request
  body: JsonObject
  api: CursorApi
  identity: GatewayContext
  dependencies: CursorDependencies
}): Promise<Response> {
  const { request, identity, dependencies, api } = input
  const requested = input.body.model
  const smart = await resolveSmartRouter(requested, identity, dependencies.smart)
  if (smart.kind === "router" && dependencies.smart) {
    const body = normalizeCursorChatBody(api === "responses" ? responsesToChat(input.body) : input.body)
    const chat = await dependencies.smart.route({ request, body, routerId: smart.routerId })
    return api === "responses" ? asResponses(chat, typeof requested === "string" ? requested : "smart") : chat
  }
  const parsed = parseCursorModelName(requested)
  if (!parsed) {
    return cursorError(400, "invalid_cursor_model", "model must be an OpenWork model name for Cursor, such as openwork/claude-opus-5.5-k3f9. Copy it from Set up Cursor in your OpenWork Library.")
  }
  const models = cursorModels(await dependencies.loadMemberGatewayAccess(identity), dependencies.catalog, dependencies.resolveTranslator)
  const match = matchCursorModel(parsed, models)
  if (match.kind === "ambiguous") {
    return cursorError(400, "ambiguous_cursor_model", `More than one of your models matches ${String(requested)}. Copy the name again from Set up Cursor in your OpenWork Library.`)
  }
  if (match.kind === "none" || !match.model.row.model) {
    if (smart.kind === "unavailable") return smart.error()
    return cursorError(404, "model_not_found", `${String(requested)} is not one of your OpenWork models. Copy the name from Set up Cursor in your OpenWork Library.`)
  }
  const { model } = match
  const thinking = parsed.thinking === "default" && api === "responses" ? requestedEffort(input.body, model.thinkingLevels) ?? "default" : parsed.thinking
  if (!model.thinkingLevels.includes(thinking)) {
    const levels = model.thinkingLevels.filter((level) => level !== "default")
    return cursorError(400, "unsupported_thinking_level", levels.length
      ? `${model.name} doesn't have a ${parsed.thinking} thinking level. Use one of: ${levels.join(", ")}, or leave the level off.`
      : `${model.name} doesn't take a thinking level. Remove :${parsed.thinking} from the model name.`)
  }

  const body = normalizeCursorChatBody(api === "responses" ? responsesToChat(input.body) : input.body)
  const chat = await sendTranslatedChat({ request, body, model, thinking, identity, dependencies, reason: "cursor" })
  return api === "responses" ? asResponses(chat, typeof requested === "string" ? requested : model.name) : chat
}
