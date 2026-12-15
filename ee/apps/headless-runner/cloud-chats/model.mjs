const providerID = "openwork"
const loopback = new Set(["127.0.0.1", "[::1]", "localhost"])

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

  const token = env.OPENWORK_CHAT_DEN_TOKEN
  const base = URL.parse(env.OPENWORK_CHAT_DEN_URL ?? "")
  if (!base || !["http:", "https:"].includes(base.protocol) || base.hostname !== "127.0.0.1" || base.href !== `${base.origin}/` ||
      !token || !/^[!-~]+$/.test(token) || !owner || !/^[a-zA-Z0-9_-]+:[a-zA-Z0-9_-]+$/.test(owner)) {
    throw new Error("Cloud chat model configuration is incomplete")
  }
  return {
    baseURL: `${base.origin}/v1/internal/cloud-chats`,
    headers: { authorization: `Bearer ${token}`, "x-openwork-chat-owner": owner },
  }
}

export function modelOptions(env, owner) {
  const id = env.OPENWORK_CHAT_MODEL_ID?.trim()
  if (!id) throw new Error("Cloud chat model configuration is incomplete")
  const { baseURL, headers } = modelRoute(env, owner)
  const endpoint = `${baseURL}/chat/completions`

  return {
    config: {
      model: { providerID, model: id },
      policies: [
        { action: "provider.use", resource: "*", effect: "deny" },
        { action: "provider.use", resource: providerID, effect: "allow" },
      ],
      providers: {
        [providerID]: {
          name: "OpenWork",
          package: "@ai-sdk/openai-compatible",
          settings: { name: providerID, baseURL, apiKey: "openwork-chat" },
          models: { [id]: { name: id, capabilities: { tools: true }, limit: { context: 32000, output: 1024 } } },
        },
      },
    },
    async fetch(input, init) {
      const request = new Request(input, init)
      if (request.url !== endpoint || request.method !== "POST") return new Response(null, { status: 403 })

      let body
      try {
        body = await request.json()
      } catch {
        return new Response(null, { status: 400 })
      }
      if (body?.model !== id) return new Response(null, { status: 403 })

      const response = await globalThis.fetch(endpoint, {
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
