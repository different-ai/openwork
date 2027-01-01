import { callbackHeaders } from "./den-callback.mjs"
import { behaviorGrants, createPersistentPolicy, persistentGrant, persistentSignal } from "./persistent.mjs"

// The pinned OpenCode SDK maps these packages to its native Chat Completions,
// Responses, Messages, and Gemini transports, respectively.
const transports = new Map([
  ["openai", { providerID: "openwork", package: "@ai-sdk/openai-compatible", path: "/chat/completions" }],
  ["openai-responses", { providerID: "openwork-responses", package: "@ai-sdk/openai", path: "/responses" }],
  ["anthropic", { providerID: "openwork-anthropic", package: "@ai-sdk/anthropic", path: "/messages" }],
  ["google", { providerID: "openwork-google", package: "@ai-sdk/google", path: "/generate" }],
])
const loopback = new Set(["127.0.0.1", "[::1]", "localhost"])
const inputModalities = new Set(["text", "image", "audio", "video", "pdf"])
const outputModalities = new Set([...inputModalities, "reasoning"])
const capabilityFlags = ["tools", "reasoning", "attachment", "temperature"]
const capabilityKeys = [...capabilityFlags, "input", "output"]
const reasoningEfforts = new Set(["none", "minimal", "low", "medium", "high", "xhigh", "max"])
const gatewayProviderIdPattern = /^ipr_[0-9a-z]{26}$/
const cloudChatTokenPrefix = "ow_gw_cc_"
const tokenRefreshBufferMs = 60_000
const maxTokens = 100_000_000
const maxVariants = 40
const strippedGatewayHeaders = new Set([
  "host", "connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
  "te", "trailer", "transfer-encoding", "upgrade", "content-length", "expect",
  "cookie", "origin", "authorization", "x-api-key", "x-goog-api-key", "api-key",
  "x-openwork-chat-owner", "x-openwork-chat-relay",
])

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function optionalFacts(value, keys, valid, invalid) {
  if (value === undefined) return {}
  if (!isRecord(value)) throw invalid()
  const result = {}
  for (const key of keys) {
    if (!Object.hasOwn(value, key)) continue
    if (value[key] !== null && !valid(key, value[key])) throw invalid()
    result[key] = value[key]
  }
  return result
}

function validCapability(key, value) {
  if (capabilityFlags.includes(key)) return typeof value === "boolean"
  const allowed = key === "input" ? inputModalities : outputModalities
  return Array.isArray(value) && value.length > 0 && value.length <= allowed.size &&
    value.every(modality => allowed.has(modality)) && new Set(value).size === value.length
}

function checkedVariants(variants, protocol, invalid) {
  if (variants === undefined) return undefined
  if (!Array.isArray(variants) || variants.length > maxVariants) throw invalid()
  const ids = new Set()
  return variants.map(variant => {
    const { id, effort } = variant ?? {}
    if (typeof id !== "string" || !/^[a-z0-9_-]{1,40}$/.test(id) || ids.has(id) || !reasoningEfforts.has(effort) ||
        (protocol === "anthropic" && effort === "minimal")) throw invalid()
    ids.add(id)
    return { id, effort }
  })
}

function nativeVariant(protocol, { id, effort }) {
  switch (protocol) {
    case "openai": return { id, settings: { reasoningEffort: effort } }
    case "openai-responses": return { id, settings: { reasoningEffort: effort, reasoningSummary: "auto", include: ["reasoning.encrypted_content"] } }
    case "anthropic": return { id, settings: effort === "none"
      ? { thinking: { type: "disabled" } }
      : { thinking: { type: "adaptive", display: "summarized" }, effort } }
    case "google": return { id, settings: { thinkingConfig: { includeThoughts: true, thinkingLevel: effort } } }
  }
}

function usesCatalog(env) {
  return env.OPENWORK_CHAT_CATALOG === "1" && env.OPENWORK_CHAT_MODEL_URL === undefined
}

function denRoute(env, owner) {
  const headers = callbackHeaders(env, owner)
  if (!headers) throw new Error("Cloud chat model configuration is incomplete")
  const origin = new URL(env.OPENWORK_CHAT_DEN_URL).origin
  return { origin, baseURL: `${origin}/v1/internal/cloud-chats`, headers }
}

function validModelId(id) {
  return typeof id === "string" && id.length <= 240 && id.trim() === id &&
    /^(?:[a-z0-9_][a-z0-9_.+-]*\/)*[a-z0-9_][a-z0-9_.+-]*(?::[a-z0-9_][a-z0-9_.+-]*)?$/i.test(id) &&
    id !== "prototype" && !Object.hasOwn(Object.prototype, id)
}

export function catalogUnavailable() {
  return Object.assign(new Error("Cloud chat models are temporarily unavailable. Try again shortly."), {
    code: "cloud_catalog_unavailable", status: 503, retryable: true,
  })
}

function noModels() {
  return Object.assign(new Error("No models are available for Cloud chats."), {
    code: "no_models_available", status: 409, retryable: false,
  })
}

function checkedCatalog(catalog) {
  const invalid = () => new Error("Invalid Cloud chat model entry")
  if (!Array.isArray(catalog?.models)) throw catalogUnavailable()
  const ids = new Set()
  const models = []
  for (const model of catalog.models) {
    if (!isRecord(model)) continue
    const { id, name, protocol, provider, gatewayProviderId, limit, capabilities, variants, compatibility } = model
    if (!validModelId(id) || ids.has(id) || typeof name !== "string" || !name.trim() ||
        !transports.has(protocol) || (provider !== undefined && typeof provider !== "string") ||
        (gatewayProviderId !== undefined && (typeof gatewayProviderId !== "string" || !gatewayProviderIdPattern.test(gatewayProviderId)))) continue
    try {
      const limits = optionalFacts(limit, ["context", "output"], (_, tokens) => Number.isInteger(tokens) && tokens > 0 && tokens <= maxTokens, invalid)
      const flags = optionalFacts(capabilities, capabilityKeys, validCapability, invalid)
      const choices = checkedVariants(variants, protocol, invalid)
      const { supportsThinkingBlockBinding } = protocol === "anthropic"
        ? optionalFacts(compatibility, ["supportsThinkingBlockBinding"], (_, value) => typeof value === "boolean", invalid)
        : {}
      if (flags.reasoning === false && choices?.length) continue
      const persistent = persistentGrant(model)
      const behaviors = behaviorGrants(model)
      ids.add(id)
      models.push({
        id, name, protocol,
        ...(persistent ? { persistent } : {}),
        ...(behaviors.length ? { behaviors } : {}),
        ...(provider === undefined ? {} : { provider }),
        ...(typeof model.providerName === "string" && model.providerName.length <= 240 ? { providerName: model.providerName } : {}),
        ...(["key_rejected", "out_of_credit", "sign_in_required"].includes(model.problem)
          ? { problem: model.problem, credentialOwner: model.credentialOwner === "member" ? "member" : "org" } : {}),
        ...(gatewayProviderId === undefined ? {} : { gatewayProviderId }),
        ...(typeof supportsThinkingBlockBinding === "boolean" ? { compatibility: { supportsThinkingBlockBinding } } : {}),
        ...(limit === undefined ? {} : { limit: limits }),
        ...(capabilities === undefined ? {} : { capabilities: flags }),
        ...(choices === undefined ? {} : { variants: choices }),
      })
    } catch {
      continue
    }
  }
  if (!models.length) throw noModels()
  if (!ids.has(catalog.modelId)) throw catalogUnavailable()
  const start = catalog.start
  const known = ["personal", "team", "organization", "deployment"]
  return { modelId: catalog.modelId, models,
    ...([...known, "fallback"].includes(start?.source) ? { start: {
      source: start.source, ...(start.locked === true && { locked: true }),
      ...(start.unavailable === true && { unavailable: true }), ...(known.includes(start.skipped) && { skipped: start.skipped }),
    } } : {}),
  }
}

export async function loadModelCatalog(env, owner, signal) {
  if (!usesCatalog(env)) return undefined
  let payload
  let status
  try {
    const { baseURL, headers } = denRoute(env, owner)
    const response = await globalThis.fetch(`${baseURL}/catalog`, {
      method: "GET", headers: { ...headers, accept: "application/json" },
      redirect: "manual", signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(8_000)]) : AbortSignal.timeout(8_000),
    })
    status = response.status
    if (status === 200 || status === 409 || status === 503) payload = await response.json()
    else await response.body?.cancel()
  } catch {
    throw catalogUnavailable()
  }
  if ([400, 401, 403, 404].includes(status) ||
      (status === 409 && payload?.error === "no_models_available") ||
      (status === 503 && payload?.error === "cloud_model_not_configured" && payload.retryable === false)) throw noModels()
  if (status !== 200) throw catalogUnavailable()
  return checkedCatalog(payload)
}

export function nativeModel(env, catalog, modelId) {
  const defaultId = catalog === undefined ? env.OPENWORK_CHAT_MODEL_ID?.trim() : catalog?.modelId
  const id = modelId === undefined ? defaultId : modelId
  let protocol
  if (catalog === undefined && id === defaultId) protocol = "openai"
  if (Array.isArray(catalog?.models)) protocol = catalog.models.find(model => model?.id === id)?.protocol
  const transport = transports.get(protocol)
  if (!validModelId(id) || !transport) {
    throw Object.assign(new Error("That model is not available for Cloud chats."), { status: 400, code: "model_not_available" })
  }
  return { providerID: transport.providerID, id }
}

function modelRoute(env, owner) {
  const localURL = env.OPENWORK_CHAT_MODEL_URL
  if (localURL !== undefined) {
    const apiKey = env.OPENWORK_CHAT_MODEL_KEY
    if (!apiKey?.trim()) throw new Error("Cloud chat model configuration is incomplete")
    const base = URL.parse(localURL)
    if (!base || base.username || base.password || base.search || base.hash ||
        (base.protocol !== "https:" && !(base.protocol === "http:" && loopback.has(base.hostname)))) {
      throw new Error("Invalid Cloud chat model URL")
    }
    return { origin: null, baseURL: base.href.replace(/\/+$/, ""), headers: { authorization: `Bearer ${apiKey}` } }
  }

  return denRoute(env, owner)
}

function gatewayAuthHeader(protocol, token) {
  switch (protocol) {
    case "anthropic": return ["x-api-key", token]
    case "google": return ["x-goog-api-key", token]
    default: return ["authorization", `Bearer ${token}`]
  }
}

function forwardGatewayHeaders(requestHeaders, relayHeaders, protocol, token) {
  const outgoing = new Headers()
  for (const [name, value] of requestHeaders.entries()) {
    if (!strippedGatewayHeaders.has(name.toLowerCase())) outgoing.append(name, value)
  }
  if (!outgoing.has("content-type")) outgoing.set("content-type", "application/json")
  if (!outgoing.has("accept")) outgoing.set("accept", "text/event-stream, application/json")
  for (const name of ["x-openwork-chat-owner", "x-openwork-chat-relay"]) {
    if (relayHeaders[name] !== undefined) outgoing.set(name, relayHeaders[name])
  }
  const [authName, authValue] = gatewayAuthHeader(protocol, token)
  outgoing.set(authName, authValue)
  return outgoing
}

async function isExpiredTokenResponse(response) {
  if (response.status !== 401) return false
  try {
    const payload = await response.clone().json()
    return payload?.error?.code === "invalid_api_key"
  } catch {
    return false
  }
}

export function modelOptions(env, owner, catalog) {
  if (env.OPENWORK_CHAT_MODEL_URL !== undefined && catalog !== undefined) throw new Error("A local Cloud chat model cannot use the Den catalog")
  if (catalog === null) return {
    config: { providers: {}, policies: [{ action: "provider.use", resource: "*", effect: "deny" }] },
    models: { snapshot: false, fetch: false },
    fetch: async () => new Response(null, { status: 403 }),
  }
  if (catalog === undefined && (usesCatalog(env) || !env.OPENWORK_CHAT_MODEL_ID?.trim())) throw new Error("Cloud chat model configuration is incomplete")
  if (catalog !== undefined) catalog = checkedCatalog(catalog)
  const { providerID, id } = nativeModel(env, catalog)
  const { origin, baseURL, headers } = modelRoute(env, owner)
  const models = catalog?.models ?? [{ id, name: id, protocol: "openai" }]
  const providers = {}
  const routes = new Map()
  for (const model of models) {
    const transport = transports.get(model.protocol)
    const endpoint = `${baseURL}${transport.path}`
    const provider = providers[transport.providerID] ??= {
      name: "OpenWork",
      package: transport.package,
      settings: { name: transport.providerID, baseURL, apiKey: "openwork-chat" },
      models: {},
    }
    const { tools, reasoning, attachment, temperature, input, output } = model.capabilities ?? {}
    provider.models[model.id] = {
      name: model.name,
      capabilities: {
        tools: tools ?? true,
        ...(input ? { input } : attachment === false ? { input: ["text"] } : {}),
        ...(reasoning === true ? { output: [...new Set([...(output ?? ["text"]), "reasoning"])] } : output ? { output } : {}),
        ...(typeof temperature === "boolean" ? { temperature } : {}),
        ...(typeof reasoning === "boolean" ? { reasoning: { supported: reasoning } } : {}),
      },
      limit: { context: model.limit?.context ?? 32_000, output: model.limit?.output ?? 1_024 },
      ...(model.compatibility ? { compatibility: model.compatibility } : {}),
      ...(model.variants === undefined ? {} : { variants: model.variants.map(variant => nativeVariant(model.protocol, variant)) }),
    }
    if (model.protocol === "google") {
      // Gemini puts the model and streaming mode in the URL, not the JSON body.
      const streamPath = `/models/${model.id}:streamGenerateContent?alt=sse`
      const unaryPath = `/models/${model.id}:generateContent`
      routes.set(`${baseURL}${streamPath}`, {
        endpoint, protocol: "google", model: model.id, stream: true,
        gatewayProviderId: model.gatewayProviderId ?? null, gatewayPath: streamPath,
      })
      routes.set(`${baseURL}${unaryPath}`, {
        endpoint, protocol: "google", model: model.id, stream: false,
        gatewayProviderId: model.gatewayProviderId ?? null, gatewayPath: unaryPath,
      })
    } else {
      if (!routes.has(endpoint)) {
        routes.set(endpoint, { endpoint, protocol: model.protocol, gatewayPath: transport.path, models: new Map() })
      }
      routes.get(endpoint).models.set(model.id, model.gatewayProviderId ?? null)
    }
  }

  const persistent = usesCatalog(env)
    ? createPersistentPolicy(catalog, `${baseURL}/responses`, signal => loadModelCatalog(env, owner, signal))
    : undefined
  let cachedToken = null
  let inflightToken = null

  async function obtainGatewayToken(forceRefresh, signal) {
    if (!forceRefresh && cachedToken && Date.now() < cachedToken.expiresAt - tokenRefreshBufferMs) {
      return { token: cachedToken.token, fresh: false }
    }
    if (forceRefresh) cachedToken = null
    if (!inflightToken) {
      inflightToken = (async () => {
        const response = await globalThis.fetch(`${baseURL}/gateway-token`, {
          method: "POST",
          headers: { ...headers, accept: "application/json" },
          redirect: "manual",
          signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(8_000)]) : AbortSignal.timeout(8_000),
        })
        if (response.status !== 200) {
          await response.body?.cancel()
          return null
        }
        let payload
        try {
          payload = await response.json()
        } catch {
          return null
        }
        const token = typeof payload?.token === "string" && payload.token.startsWith(cloudChatTokenPrefix) ? payload.token : null
        const expiresAt = typeof payload?.expiresAt === "number" && Number.isFinite(payload.expiresAt) ? payload.expiresAt : null
        if (!token || !expiresAt || expiresAt <= Date.now()) return null
        cachedToken = { token, expiresAt }
        return token
      })().finally(() => { inflightToken = null })
    }
    const token = await inflightToken
    return token ? { token, fresh: true } : null
  }

  return {
    ...(persistent ? { persistent } : {}),
    config: {
      model: { providerID, model: id },
      policies: [
        { action: "provider.use", resource: "*", effect: "deny" },
        ...Object.keys(providers).map(resource => ({ action: "provider.use", resource, effect: "allow" })),
      ],
      providers,
    },
    async fetch(input, init) {
      const request = new Request(input, init)
      const route = routes.get(request.url)
      if (request.method !== "POST" || !route) return new Response(null, { status: 403 })

      let rawBody
      let body
      try {
        rawBody = await request.text()
        body = JSON.parse(rawBody)
      } catch {
        return new Response(null, { status: 400 })
      }

      let gatewayProviderId = null
      if (route.models) {
        if (!route.models.has(body?.model)) return new Response(null, { status: 403 })
        gatewayProviderId = route.models.get(body.model)
      } else {
        if (!body || typeof body !== "object" || Array.isArray(body)) return new Response(null, { status: 400 })
        gatewayProviderId = route.gatewayProviderId
      }

      const signal = persistentSignal(request, body, persistent)
      if (!signal) return new Response(null, { status: 403 })
      if (gatewayProviderId && origin) {
        const target = `${origin}/gateway/api/v1/providers/${gatewayProviderId}${route.gatewayPath}`
        let grant
        try {
          grant = await obtainGatewayToken(false, signal)
        } catch {
          return new Response(null, { status: 503 })
        }
        if (!grant) return new Response(null, { status: 503 })

        const send = (token) => globalThis.fetch(target, {
          method: "POST",
          headers: forwardGatewayHeaders(request.headers, headers, route.protocol, token),
          body: rawBody,
          redirect: "manual",
          signal,
        })

        let response = await send(grant.token)
        if (!grant.fresh && await isExpiredTokenResponse(response)) {
          await response.body?.cancel()
          const refreshed = await obtainGatewayToken(true, signal).catch(() => null)
          if (!refreshed) return new Response(null, { status: 503 })
          response = await send(refreshed.token)
        }
        if (response.status >= 300 && response.status < 400) {
          await response.body?.cancel()
          return new Response(null, { status: 502 })
        }
        return response
      }

      if (!route.models) body = { model: route.model, body, stream: route.stream }
      const anthropicBeta = route.protocol === "anthropic" ? request.headers.get("anthropic-beta") : null
      const response = await globalThis.fetch(route.endpoint, {
        method: "POST",
        headers: {
          ...headers,
          ...(anthropicBeta !== null ? { "anthropic-beta": anthropicBeta } : {}),
          "content-type": "application/json",
          accept: "text/event-stream, application/json",
        },
        body: JSON.stringify(body),
        redirect: "manual",
        signal: request.signal,
      })
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel()
        return new Response(null, { status: 502 })
      }
      return response
    },
  }
}
