import { callbackHeaders } from "./den-callback.mjs"

// The pinned OpenCode SDK maps these packages to its native Chat Completions,
// Responses, Messages, and Gemini transports, respectively.
const transports = new Map([
  ["openai", { providerID: "openwork", package: "@ai-sdk/openai-compatible", path: "/chat/completions" }],
  ["openai-responses", { providerID: "openwork-responses", package: "@ai-sdk/openai", path: "/responses" }],
  ["anthropic", { providerID: "openwork-anthropic", package: "@ai-sdk/anthropic", path: "/messages" }],
  ["google", { providerID: "openwork-google", package: "@ai-sdk/google", path: "/generate" }],
])
const loopback = new Set(["127.0.0.1", "[::1]", "localhost"])

function usesCatalog(env) {
  return env.OPENWORK_CHAT_CATALOG === "1" && env.OPENWORK_CHAT_MODEL_URL === undefined
}

function denRoute(env, owner) {
  const headers = callbackHeaders(env, owner)
  if (!headers) throw new Error("Cloud chat model configuration is incomplete")
  return { baseURL: `${new URL(env.OPENWORK_CHAT_DEN_URL).origin}/v1/internal/cloud-chats`, headers }
}

function validModelId(id) {
  return typeof id === "string" && id.length <= 240 && id.trim() === id &&
    /^(?:[a-z0-9_][a-z0-9_.+-]*\/)*[a-z0-9_][a-z0-9_.+-]*(?::[a-z0-9_][a-z0-9_.+-]*)?$/i.test(id) &&
    id !== "prototype" && !Object.hasOwn(Object.prototype, id)
}

function checkedCatalog(catalog) {
  const invalid = () => new Error("Invalid Cloud chat model catalog")
  if (!Array.isArray(catalog?.models)) throw invalid()
  const ids = new Set()
  const models = catalog.models.map(model => {
    const { id, name, protocol, provider } = model ?? {}
    if (!validModelId(id) || ids.has(id) || typeof name !== "string" || !name.trim() ||
        !transports.has(protocol) || (provider !== undefined && typeof provider !== "string")) throw invalid()
    ids.add(id)
    return { id, name, protocol, ...(provider === undefined ? {} : { provider }) }
  })
  if (!ids.has(catalog.modelId)) throw invalid()
  return { modelId: catalog.modelId, models }
}

export async function loadModelCatalog(env, owner) {
  if (!usesCatalog(env)) return undefined
  const { baseURL, headers } = denRoute(env, owner)
  const response = await globalThis.fetch(`${baseURL}/catalog`, {
    method: "GET", headers: { ...headers, accept: "application/json" },
    redirect: "manual", signal: AbortSignal.timeout(8_000),
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error("Cloud chat model catalog is unavailable")
  }
  return checkedCatalog(await response.json().catch(() => null))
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
    return { baseURL: base.href.replace(/\/+$/, ""), headers: { authorization: `Bearer ${apiKey}` } }
  }

  return denRoute(env, owner)
}

export function modelOptions(env, owner, catalog) {
  if (env.OPENWORK_CHAT_MODEL_URL !== undefined && catalog !== undefined) throw new Error("A local Cloud chat model cannot use the Den catalog")
  if (catalog === undefined && (usesCatalog(env) || !env.OPENWORK_CHAT_MODEL_ID?.trim())) throw new Error("Cloud chat model configuration is incomplete")
  if (catalog !== undefined) catalog = checkedCatalog(catalog)
  const { providerID, id } = nativeModel(env, catalog)
  const { baseURL, headers } = modelRoute(env, owner)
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
    provider.models[model.id] = { name: model.name, capabilities: { tools: true }, limit: { context: 32000, output: 1024 } }
    if (model.protocol === "google") {
      // Gemini puts the model and streaming mode in the URL, not the JSON body.
      routes.set(`${baseURL}/models/${model.id}:streamGenerateContent?alt=sse`, { endpoint, model: model.id, stream: true })
      routes.set(`${baseURL}/models/${model.id}:generateContent`, { endpoint, model: model.id, stream: false })
    } else {
      if (!routes.has(endpoint)) routes.set(endpoint, { endpoint, models: new Set() })
      routes.get(endpoint).models.add(model.id)
    }
  }

  return {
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

      let body
      try {
        body = await request.json()
      } catch {
        return new Response(null, { status: 400 })
      }
      if (route.models) {
        if (!route.models.has(body?.model)) return new Response(null, { status: 403 })
      } else {
        if (!body || typeof body !== "object" || Array.isArray(body)) return new Response(null, { status: 400 })
        body = { model: route.model, body, stream: route.stream }
      }

      const response = await globalThis.fetch(route.endpoint, {
        method: "POST",
        headers: {
          ...headers,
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
