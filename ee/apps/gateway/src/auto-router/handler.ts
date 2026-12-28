import { createHash } from "node:crypto"
import { createGatewayModelAlias } from "@openwork-ee/gateway-catalog"
import {
  AUTO_ROUTER_THINKING_LABELS,
  AUTO_ROUTER_THINKING_LEVELS,
  type AutoRouterThinkingLevel,
  autoRouterThinkingLevels,
  AUTO_ROUTER_RESPONSE_MODEL_HEADER,
  AUTO_ROUTER_RESPONSE_MODEL_NAME_HEADER,
  AUTO_ROUTER_RESPONSE_PROVIDER_HEADER,
  AUTO_ROUTER_RESPONSE_REASON_HEADER,
  AUTO_ROUTER_RESPONSE_THINKING_HEADER,
} from "@openwork/types/den/auto-router"
import type { GatewayRequestProtocol } from "@openwork/types/den/gateway"
import { createExtensionBindings } from "@openwork/types/extension-points"
import { classifyProtocolFamily, type ProtocolFamily } from "@openwork-ee/gateway-upstreams"
import type { GatewayMemberAccessRow } from "../provider-access.js"
import type { GatewayContext } from "../middleware/gateway-auth.js"
import type { ProviderCatalog } from "@openwork-ee/gateway-catalog"
import { isEventStreamContentType, isJsonContentType, responseTransformationRejection, rewrittenResponseHeaders } from "../relay.js"
import { isAwsEventStreamContentType, anthropicTranslator, bedrockTranslator, isJsonObject, openAiChatTranslator, readAutoPrompt, type AutoRouteInfo, type JsonObject, googleTranslator, prepareGeminiContinuation, openAiResponsesTranslator, chatToolCallIds, type AutoTranslator, type TranslateResponseInput } from "@openwork-ee/gateway-protocols"
import type { ReasoningStore } from "@openwork-ee/gateway-protocols"
import type { AutoRouterConfigModel, LoadAutoRouterConfig } from "./config.js"
import { decideAutoRoute, type AutoCandidate, type SharedTurnChoices } from "./decide.js"
import type { AutoRouterConfig } from "./config.js"
import type { AskJev } from "./jev.js"
import { selectSmartRoute, type ResolveSmartSelector } from "./selector.js"


export type AutoTarget = {
  checkSmartRoute?: (modelId: string | null) => Promise<boolean>
  inferenceProviderId: string
  family: ProtocolFamily
  request: Request
  model: string
  rest: string
  search: string
  protocol: GatewayRequestProtocol
}

export type AutoRouterDependencies = {
  resolveSelector?: ResolveSmartSelector
  fundedAccess?: () => Promise<Response | null> | undefined
  loadConfig: LoadAutoRouterConfig
  loadMemberGatewayAccess: (identity: GatewayContext) => Promise<GatewayMemberAccessRow[]>
  catalog: ProviderCatalog
  resolveTranslator?: ResolveGatewayTranslator
  askJev: AskJev
  reasoningStore: ReasoningStore
  routingConfigured: boolean
  forward: (target: AutoTarget) => Promise<Response>
  onJevError?: (error: unknown) => void
}

export type RoutedCandidate = AutoCandidate & {
  route: AutoRouterConfigModel
  row: GatewayMemberAccessRow
  family: ProtocolFamily
  translator: AutoTranslator
}

const builtInTranslators: Record<ProtocolFamily, (npm: string | null) => AutoTranslator> = {
  anthropic: () => anthropicTranslator,
  google_vertex_anthropic: () => anthropicTranslator,
  microsoft_foundry: () => anthropicTranslator,
  openai: () => openAiResponsesTranslator({ rest: "responses" }),
  openai_compatible: (npm) => openAiChatTranslator({
    rest: "chat/completions",
    reasoningStyle: npm === "@openrouter/ai-sdk-provider" ? "openrouter" : "reasoning_effort",
  }),
  mistral: () => openAiChatTranslator({ rest: "chat/completions", reasoningStyle: "none" }),
  azure: () => openAiResponsesTranslator({ rest: "v1/responses" }),
  bedrock_mantle: () => openAiChatTranslator({ rest: "chat/completions", reasoningStyle: "reasoning_effort" }),
  google: () => googleTranslator,
  google_vertex: () => googleTranslator,
  bedrock: () => bedrockTranslator,
}

export function translatorFor(family: ProtocolFamily, npm: string | null): AutoTranslator | null {
  return Object.hasOwn(builtInTranslators, family) ? builtInTranslators[family](npm) : null
}

export type GatewayTranslatorBindingV1 = Readonly<{
  version: 1
  inferenceProviderId: string
  family: ProtocolFamily
  extend: (original: Readonly<AutoTranslator>) => AutoTranslator
}>

export type ResolveGatewayTranslator = (inferenceProviderId: string, family: ProtocolFamily, npm: string | null) => AutoTranslator | null

export function createGatewayTranslatorRegistry(bindings: readonly GatewayTranslatorBindingV1[] = []): ResolveGatewayTranslator {
  if (!Array.isArray(bindings)) throw new Error("Invalid bindings for gateway.translator")
  const entries = createExtensionBindings<Pick<GatewayTranslatorBindingV1, "family" | "extend">>(
    { id: "gateway.translator", version: 1, kind: "provider" },
    Array.from(bindings, (binding: GatewayTranslatorBindingV1) => {
      if (!isJsonObject(binding) || typeof binding.family !== "string" || !Object.hasOwn(builtInTranslators, binding.family)
        || typeof binding.extend !== "function") throw new Error("Invalid binding for gateway.translator")
      const { version, inferenceProviderId, family, extend } = binding
      return { version, key: inferenceProviderId, value: Object.freeze({ family, extend }) }
    }),
  )
  return (inferenceProviderId, family, npm) => {
    const binding = entries.get(inferenceProviderId)
    if (binding && binding.family !== family) return null
    const original = translatorFor(family, npm)
    if (!binding || !original) return original
    try {
      const translator = binding.extend(Object.freeze({ ...original }))
      if (!translator || typeof translator.toUpstream !== "function" || typeof translator.jsonToChat !== "function"
        || typeof translator.streamToChat !== "function" || typeof translator.errorToChat !== "function") return null
      return translator
    } catch {
      return null
    }
  }
}

export const defaultGatewayTranslator = createGatewayTranslatorRegistry()

function isThinkingLevel(value: string): value is AutoRouterThinkingLevel {
  return AUTO_ROUTER_THINKING_LEVELS.some((level) => level === value)
}

export function accessPriority(row: GatewayMemberAccessRow) {
  return row.grant.org_membership_id !== null ? 3 : row.grant.team_id !== null ? 2 : 1
}

function autoError(status: number, code: string, message: string) {
  return Response.json({ error: { message, type: status >= 500 ? "api_error" : "invalid_request_error", code } }, { status })
}

const AUTO_ROUTER_ERRORS = {
  notConfigured: { status: 404, code: "auto_router_not_configured", message: "Smart models aren't available yet: the AI Gateway is missing its routing key. Ask your administrator, or choose another model." },
  unavailable: { status: 404, code: "auto_router_unavailable", message: "This Smart model isn't available to you anymore. Choose another model." },
} as const

export function autoRouterError(kind: keyof typeof AUTO_ROUTER_ERRORS) {
  const error = AUTO_ROUTER_ERRORS[kind]
  return autoError(error.status, error.code, error.message)
}

function modelName(row: GatewayMemberAccessRow) {
  return row.model?.name ?? row.model?.model_id ?? "model"
}

export function maxOutputTokens(row: GatewayMemberAccessRow) {
  const config = row.model?.model_config
  const limit = config && isJsonObject(config.limit) ? config.limit.output : null
  return typeof limit === "number" && Number.isInteger(limit) && limit > 0 ? Math.min(limit, 128_000) : null
}

export function autoCandidates(
  config: AutoRouterConfig,
  rows: GatewayMemberAccessRow[],
  catalog: ProviderCatalog,
  resolveTranslator: ResolveGatewayTranslator = defaultGatewayTranslator,
): RoutedCandidate[] {
  const candidates: RoutedCandidate[] = []
  config.models.forEach((route, modelIndex) => {
    const matches = rows
      .filter((row) => row.group.profile == null && row.provider.id === route.providerId && row.model?.model_id === route.modelId && row.model.gateway_provider_id === row.provider.id)
      .sort((a, b) => accessPriority(b) - accessPriority(a) || a.grant.id.localeCompare(b.grant.id))
    const row = matches[0]
    if (!row) return
    const catalogProvider = catalog.getCatalogProvider(row.provider.provider_id)
    const family = classifyProtocolFamily(catalogProvider)
    const translator = family ? resolveTranslator(row.provider.id, family, catalogProvider?.npm ?? null) : null
    if (!family || !translator) return
    candidates.push({
      modelIndex,
      routeId: route.id,
      modelName: modelName(row),
      tasks: route.tasks,
      thinkingLevels: row.model ? autoRouterThinkingLevels(row.model.model_id, row.model.model_config) : ["default"],
      route,
      row,
      family,
      translator,
    })
  })
  return candidates
}

export function forwardedHeaders(request: Request, extra: Record<string, string>) {
  const headers = new Headers()
  for (const name of ["content-type", "accept", "user-agent", "x-opencode-session-id", "x-openwork-session-id"]) {
    const value = request.headers.get(name)
    if (value) headers.set(name, value)
  }
  headers.set("content-type", "application/json")
  for (const [name, value] of Object.entries(extra)) headers.set(name, value)
  return headers
}

export function withRouteHeaders(response: Response, route: AutoRouteInfo, body: BodyInit | null, contentType?: string) {
  const headers = contentType ? rewrittenResponseHeaders(response.headers) : new Headers(response.headers)
  headers.set(AUTO_ROUTER_RESPONSE_PROVIDER_HEADER, route.provider)
  headers.set(AUTO_ROUTER_RESPONSE_MODEL_HEADER, route.model)
  headers.set(AUTO_ROUTER_RESPONSE_THINKING_HEADER, route.thinking)
  headers.set(AUTO_ROUTER_RESPONSE_REASON_HEADER, route.reason)
  if (route.name) headers.set(AUTO_ROUTER_RESPONSE_MODEL_NAME_HEADER, encodeURIComponent(route.name))
  if (contentType) headers.set("content-type", contentType)
  return new Response(body, { status: response.status, statusText: response.statusText, headers })
}

function sharedTurns(store: ReasoningStore, organizationId: string): SharedTurnChoices {
  const key = (turnKey: string) => `turn:${createHash("sha256").update(turnKey).digest("base64url")}`
  return {
    async recall(turnKey) {
      const id = key(turnKey)
      const found = (await store.recall(organizationId, [id])).get(id)
      const block = found?.kind === "turn" ? found.blocks[0] : undefined
      const routeId = block?.routeId
      const thinking = block?.thinking
      if (typeof routeId !== "string") return null
      return { routeId, thinking: typeof thinking === "string" && isThinkingLevel(thinking) ? thinking : "default" }
    },
    remember: (turnKey, choice) => store.remember(organizationId, [key(turnKey)], { kind: "turn", blocks: [{ routeId: choice.routeId, thinking: choice.thinking }] }),
  }
}

export function autoRouteNote(route: AutoRouteInfo) {
  const name = route.name ?? route.model
  return route.thinking === "default" ? `Smart chose ${name}.` : `Smart chose ${name} · ${AUTO_ROUTER_THINKING_LABELS[route.thinking]} thinking.`
}

export function annotateChatError(body: JsonObject, route: AutoRouteInfo): JsonObject {
  if (!isJsonObject(body.error)) return body
  const message = typeof body.error.message === "string" && body.error.message ? body.error.message : "The provider failed."
  return { ...body, error: { ...body.error, message: `${message} (${autoRouteNote(route)})` }, openwork_route: route }
}

export function annotateChatStreamErrors(body: ReadableStream<Uint8Array>, route: AutoRouteInfo): ReadableStream<Uint8Array> {
  const decoder = new TextDecoder()
  const encoder = new TextEncoder()
  let buffer = ""
  const rewrite = (line: string) => {
    if (!line.startsWith("data:") || !line.includes("\"error\"")) return line
    try {
      const parsed: unknown = JSON.parse(line.slice(5).trim())
      return isJsonObject(parsed) && isJsonObject(parsed.error) ? `data: ${JSON.stringify(annotateChatError(parsed, route))}` : line
    } catch {
      return line
    }
  }
  return body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      buffer += decoder.decode(chunk, { stream: true })
      const lines = buffer.split("\n")
      buffer = lines.pop() ?? ""
      if (lines.length) controller.enqueue(encoder.encode(`${lines.map(rewrite).join("\n")}\n`))
    },
    flush(controller) {
      buffer += decoder.decode()
      if (buffer) controller.enqueue(encoder.encode(rewrite(buffer)))
    },
  }))
}

async function readErrorBodyOfAnyContentType(response: Response): Promise<unknown> {
  const text = await response.text().catch(() => "")
  const parse = (value: string): unknown => { try { return JSON.parse(value) } catch { return null } }
  const whole = parse(text)
  if (whole !== null) return whole
  for (const line of text.split("\n")) {
    if (!line.startsWith("data:")) continue
    const event = parse(line.slice(5).trim())
    if (event !== null) return event
  }
  return null
}

export async function translateResponse(response: Response, translator: AutoTranslator, input: TranslateResponseInput, options: { smart: boolean } = { smart: true }): Promise<Response> {
  const contentType = response.headers.get("content-type")
  const { route } = input
  const passthrough = () => options.smart ? withRouteHeaders(response, route, response.body) : response
  const rewritten = (body: BodyInit, type: string) => {
    if (options.smart) return withRouteHeaders(response, route, body, type)
    const headers = rewrittenResponseHeaders(response.headers)
    headers.set("content-type", type)
    return new Response(body, { status: response.status, statusText: response.statusText, headers })
  }
  const translateStream = response.body && (isEventStreamContentType(contentType) || isAwsEventStreamContentType(contentType) || (input.stream && !isJsonContentType(contentType)))
    ? response.body : null
  if (response.ok && !translateStream && !isJsonContentType(contentType)) return passthrough()
  const fail = (message: string) => {
    const failure = autoError(502, "upstream_error", message)
    const requestId = response.headers.get("x-openwork-request-id")
    if (requestId) failure.headers.set("x-openwork-request-id", requestId)
    return options.smart ? withRouteHeaders(failure, route, failure.body) : failure
  }
  const rejection = responseTransformationRejection(response.headers)
  if (rejection) {
    await response.body?.cancel(rejection).catch(() => {})
    return fail(rejection.message)
  }
  const error = (body: JsonObject) => options.smart ? annotateChatError(body, route) : body
  const stream = (body: ReadableStream<Uint8Array>) => options.smart ? annotateChatStreamErrors(body, route) : body
  if (!response.ok) {
    const body = await readErrorBodyOfAnyContentType(response)
    return rewritten(JSON.stringify(error(translator.errorToChat(body, response.status))), "application/json")
  }
  if (translateStream) {
    return rewritten(stream(translator.streamToChat(translateStream, input)), "text/event-stream; charset=utf-8")
  }
  let body: unknown
  try {
    body = await response.json()
  } catch {
    return fail("The provider returned an unreadable JSON response.")
  }
  if (input.stream && Array.isArray(body)) {
    return rewritten(stream(translator.streamToChat(new Response(`data: ${body.map((item) => JSON.stringify(item)).join("\n\ndata: ")}\n\n`).body ?? new ReadableStream(), input)), "text/event-stream; charset=utf-8")
  }
  return rewritten(JSON.stringify(translator.jsonToChat(body, input)), "application/json")
}

export async function handleAutoRequest(input: {
  request: Request
  body: JsonObject
  routerId: string
  identity: GatewayContext
  dependencies: AutoRouterDependencies
}): Promise<Response> {
  const { request, body, routerId, identity, dependencies } = input
  const denied = await dependencies.fundedAccess?.()
  if (denied) return denied
  const selector = dependencies.resolveSelector?.(routerId)
  if (!selector && !dependencies.routingConfigured) {
    return autoRouterError("notConfigured")
  }
  const load = () => identity.orgMembershipId
    ? dependencies.loadConfig({ organizationId: identity.organizationId, routerId, memberId: identity.orgMembershipId,
      ...(selector ? { consistency: "primary" } : {}) })
    : Promise.resolve(null)
  const config = selector ? await load().catch(() => null) : await load()
  if (!config || config.id !== routerId) return autoRouterError("unavailable")
  const candidates = autoCandidates(config, await dependencies.loadMemberGatewayAccess(identity), dependencies.catalog, dependencies.resolveTranslator)
  if (!candidates.length) return autoError(403, "auto_router_no_models", "None of this Smart model's models are available to you. Choose another model, or ask your administrator for access.")

  const prompt = readAutoPrompt(body)
  const session = request.headers.get("x-opencode-session-id") ?? request.headers.get("x-openwork-session-id")
  const shared = sharedTurns(dependencies.reasoningStore, identity.organizationId)
  const local = selector && await selectSmartRoute(selector, {
    candidates, signal: request.signal, continuation: prompt.continuation, shared,
    turn: JSON.stringify([identity.gatewayKeyId, identity.orgMembershipId, config.id, session, prompt.turnFingerprint]),
    shape: { promptLength: prompt.prompt.length, stream: body.stream === true, hasTools: Array.isArray(body.tools) && body.tools.length > 0 },
  })
  const decision = selector ? local : await decideAutoRoute({
    candidates,
    prompt: prompt.prompt,
    context: prompt.context,
    continuation: prompt.continuation,
    turnKey: `${identity.gatewayKeyId}:${config.id}:${session ?? ""}:${prompt.turnFingerprint}`,
    askJev: dependencies.askJev,
    signal: request.signal,
    onJevError: dependencies.onJevError,
    shared,
  })
  const chosen = decision ? candidates.find((candidate) => candidate.routeId === decision.candidate.routeId) : undefined
  if (!decision || !chosen?.row.model) return autoError(503, "auto_router_no_decision", "Smart couldn't choose a model. Try again, or choose a model yourself.")

  const alias = createGatewayModelAlias({ modelGroupId: chosen.row.group.id, credentialSetId: chosen.row.credentialSet.id, gatewayProviderModelId: chosen.row.model.id })
  const route: AutoRouteInfo = {
    provider: chosen.row.provider.provider_id,
    model: chosen.row.model.model_id,
    thinking: decision.thinkingLevel,
    reason: decision.reason,
    name: chosen.modelName,
  }
  const reasoning = await dependencies.reasoningStore.recall(identity.organizationId, chatToolCallIds(body))
  const translated = chosen.translator.toUpstream({
    body,
    model: alias,
    upstreamModel: chosen.row.model.model_id,
    thinkingLevel: decision.thinkingLevel,
    thinkingLevels: chosen.thinkingLevels,
    maxOutputTokens: maxOutputTokens(chosen.row),
    reasoning,
  })
  if (translated.protocol === "google_generate_content") {
    const error = prepareGeminiContinuation(body, translated.body)
    if (error) {
      const response = autoError(400, error.code, error.message)
      return withRouteHeaders(response, route, response.body)
    }
  }
  const forwarded = new Request(request.url, {
    method: "POST",
    headers: forwardedHeaders(request, translated.headers),
    body: JSON.stringify(translated.body),
    signal: request.signal,
  })
  const response = await dependencies.forward({
    checkSmartRoute: selector ? async modelId => {
      if (request.signal.aborted || modelId !== chosen.route.modelId) return false
      const current = await load().catch(() => null)
      return current?.id === routerId && current.models.some(route => route.id === chosen.routeId
        && route.providerId === chosen.row.provider.id && route.modelId === modelId)
    } : undefined,
    inferenceProviderId: chosen.row.provider.id,
    family: chosen.family,
    request: forwarded,
    model: alias,
    rest: translated.rest,
    search: translated.search,
    protocol: translated.protocol,
  })
  if (local && response.ok && !request.signal.aborted) await local.remember().catch(() => undefined)
  return translateResponse(response, chosen.translator, {
    route,
    stream: body.stream === true,
    remember: (toolCallIds, payload) => { void dependencies.reasoningStore.remember(identity.organizationId, toolCallIds, payload) },
  })
}
