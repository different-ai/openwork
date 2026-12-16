import { createHeadlessThreadClient } from "@openwork/headless-threads"
import { cloudDocumentText } from "./cloud-document-text.js"
import { CLOUD_CHAT_MAX_FILES, cloudChatLiveCursorSchema, cloudChatSessionIdSchema } from "@openwork/types/den/remote-sessions"
import type { RemoteSessionExecuteDeps, RemoteSessionRuntime, RemoteSessionThreadClient } from "../mcp/remote-session-capabilities.js"

type Scope = { organizationId: string; userId: string }
type CellConfig = { origin: string; token: string; modelId: string }

const WORKSPACE_ID = "cloud-chats"
const ENGINE_PREFIX = `/workspace/${WORKSPACE_ID}/opencode2`
const REQUEST_TIMEOUT_MS = 10_000
const TRANSFER_TIMEOUT_MS = 90_000
const EVENT_STREAM_LIFETIME_MS = 300_000
const ENGINE_BODY_LIMIT = 512 * 1024
const ENGINE_PROMPT_BODY_LIMIT = 30 * 1024 * 1024
const ENGINE_METHODS = ["GET", "POST", "PATCH", "DELETE"]
const EVENT_STREAM_TYPE = "text/event-stream"
const UNAVAILABLE = {
  error: "cloud_runtime_unreachable",
  message: "Couldn’t reach Cloud chats on this deployment. Try again.",
  retryable: true,
}
const MODEL_NOT_AVAILABLE = {
  error: "model_not_available",
  message: "That model is not available for Cloud chats.",
}
const NOT_CONFIGURED = {
  error: "cloud_not_available",
  message: "Cloud chats are not configured on this deployment.",
  retryable: false,
} satisfies { error: "cloud_not_available"; message: string; retryable: boolean }

function cellConfig(): CellConfig | null {
  const url = URL.parse(process.env.OPENWORK_CHAT_CELL_URL?.trim() ?? "")
  const token = process.env.OPENWORK_CHAT_CELL_TOKEN?.trim()
  const modelId = process.env.OPENWORK_CHAT_MODEL_ID?.trim()
  const privateFleet = process.env.RENDER === "true" && url?.port === "10000" && /^chat-workerd(?:-[a-z0-9]{4,12})?$/.test(url.hostname)
  if (!url || url.protocol !== "http:" || !(privateFleet || ["127.0.0.1", "[::1]"].includes(url.hostname))
    || url.username || url.password || url.href !== `${url.origin}/`
    || !token || !/^[!-~]+$/.test(token) || !modelId) return null
  return { origin: url.origin, token, modelId }
}

function ownerKey({ organizationId, userId }: Scope): string | null {
  const id = /^[a-zA-Z0-9_-]+$/
  return id.test(organizationId) && id.test(userId) ? `${organizationId}:${userId}` : null
}

async function requestCell(
  config: CellConfig, owner: string, path: string, init?: RequestInit,
  { accept = "application/json", contentType = "application/json", lifetimeMs, member = false }: { accept?: string; contentType?: string; lifetimeMs?: number; member?: boolean } = {},
): Promise<Response> {
  const queryStart = path.indexOf("?")
  const pathname = queryStart === -1 ? path : path.slice(0, queryStart)
  const transfer = pathname.endsWith("/prompt") || pathname.startsWith("/files/")
  const timeout = AbortSignal.timeout(lifetimeMs ?? (transfer ? TRANSFER_TIMEOUT_MS : REQUEST_TIMEOUT_MS))
  const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout
  try {
    const response = await fetch(`${config.origin}${path}`, {
      method: init?.method ?? "GET",
      headers: {
        Accept: accept,
        Authorization: `Bearer ${config.token}`,
        "X-OpenWork-Chat-Owner": owner,
        ...(member ? { "X-OpenWork-Chat-Surface": "member" } : {}),
        ...(init?.body == null ? {} : { "Content-Type": contentType }),
      },
      body: init?.body,
      signal,
      redirect: "error",
    })
    if (response.status !== 401 && response.status < 500) return response
    await response.body?.cancel()
  } catch {
    init?.signal?.throwIfAborted()
  }
  return Response.json(UNAVAILABLE, { status: 503 })
}

export async function chatCellRequest(scope: Scope, path: string, init?: RequestInit): Promise<Response> {
  const method = init?.method ?? "GET"
  const sessionPath = /^\/(binding|runs)\/ses_[a-zA-Z0-9]{1,236}$/.exec(path)
  const livePath = method === "GET" ? /^\/live\/([^/?]+)\?cursor=([^&]+)$/.exec(path) : null
  const live = livePath?.[0] === path && cloudChatSessionIdSchema.safeParse(livePath[1]).success && cloudChatLiveCursorSchema.safeParse(livePath[2]).success
  const read = method === "GET" && (path === "/computers" || sessionPath !== null || live)
  const downloadPath = /^\/files\/ses_[a-zA-Z0-9]{1,236}\/msg_[a-zA-Z0-9_-]{1,236}\/(0|[1-9][0-9]*)$/.exec(path)
  const download = method === "GET" && downloadPath?.[0] === path && Number(downloadPath[1]) < CLOUD_CHAT_MAX_FILES
  const bind = method === "PUT" && sessionPath?.[1] === "binding"
  const prompt = method === "POST" && /^\/api\/session\/ses_[a-zA-Z0-9]{1,236}\/prompt$/.test(path)
  const sharedFile = method === "POST" && /^\/binding\/ses_[a-zA-Z0-9]{1,236}\/file(?:\/target)?$/.test(path)
  if (!read && !download && !bind && !prompt && !sharedFile) {
    return Response.json({ error: "invalid_cloud_chat_request" }, { status: 400 })
  }
  const config = cellConfig()
  const owner = ownerKey(scope)
  if (!config || !owner) return Response.json(NOT_CONFIGURED, { status: 503 })
  return requestCell(config, owner, path, init, download ? { accept: "*/*" } : undefined)
}

type EngineRequest = {
  method: string
  path: string
  search?: string
  body?: ReadableStream<Uint8Array> | null
  contentType?: string
  signal?: AbortSignal
}

function validEnginePath(path: string): boolean {
  if (!path.startsWith("/api/") || /\/\/|%2f|%5c|[\\?#\s]/i.test(path)) return false
  const dots = path.replace(/%2e/gi, ".")
  return !dots.includes("..") && !/\/\.(?:\/|$)/.test(dots)
}

async function readEngineBody(body: ReadableStream<Uint8Array>, limit: number, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const reader = body.getReader()
  const cancel = () => { void reader.cancel().catch(() => {}) }
  signal?.addEventListener("abort", cancel, { once: true })
  try {
    let size = 0
    let bytes = new Uint8Array(0)
    for (;;) {
      const { value, done } = await reader.read()
      signal?.throwIfAborted()
      if (done) break
      const nextSize = size + value.byteLength
      if (nextSize > limit) {
        cancel()
        return null
      }
      if (nextSize > bytes.byteLength) {
        const grown = new Uint8Array(Math.min(limit, Math.max(nextSize, bytes.byteLength * 2)))
        grown.set(bytes)
        bytes = grown
      }
      bytes.set(value, size)
      size = nextSize
    }
    return size ? bytes.subarray(0, size) : undefined
  } finally {
    signal?.removeEventListener("abort", cancel)
    reader.releaseLock()
  }
}

export async function chatCellEngineRequest(scope: Scope, { method, path, search = "", body, contentType, signal }: EngineRequest): Promise<Response> {
  if (!validEnginePath(path) || (search && (!search.startsWith("?") || search.includes("#")))) {
    return Response.json({ error: "invalid_cloud_chat_request" }, { status: 400 })
  }
  if (!ENGINE_METHODS.includes(method)) {
    return Response.json({ error: "method_not_allowed" }, { status: 405, headers: { Allow: ENGINE_METHODS.join(", ") } })
  }
  const config = cellConfig()
  const owner = ownerKey(scope)
  if (!config || !owner) return Response.json(NOT_CONFIGURED, { status: 503 })
  signal?.throwIfAborted()

  let bytes: Awaited<ReturnType<typeof readEngineBody>>
  if (body) {
    if (method === "GET") return Response.json({ error: "invalid_cloud_chat_request" }, { status: 400 })
    try {
      bytes = await readEngineBody(body, path.endsWith("/prompt") ? ENGINE_PROMPT_BODY_LIMIT : ENGINE_BODY_LIMIT, signal)
    } catch {
      signal?.throwIfAborted()
      return Response.json({ error: "invalid_cloud_chat_request" }, { status: 400 })
    }
    if (bytes === null) return Response.json({ error: "payload_too_large" }, { status: 413 })
  }

  const eventStream = method === "GET" && path === "/api/event"
  const response = await requestCell(config, owner, `${path}${search}`, { method, body: bytes, signal }, {
    contentType, member: true, ...(eventStream ? { accept: EVENT_STREAM_TYPE, lifetimeMs: EVENT_STREAM_LIFETIME_MS } : {}),
  })
  const headers = new Headers({ "Cache-Control": "no-store" })
  const responseType = response.headers.get("Content-Type")
  if (eventStream && response.ok && response.body) {
    headers.set("Content-Type", EVENT_STREAM_TYPE)
    headers.set("X-Accel-Buffering", "no")
  } else if (responseType) {
    headers.set("Content-Type", responseType)
  }
  return new Response(response.body, { status: response.status, headers })
}

type LoadCatalog = typeof import("./cloud-catalog.js").cloudChatCatalog

function threadClient(config: CellConfig, owner: string, scope: Scope, loadCatalog: LoadCatalog): RemoteSessionThreadClient {
  const managed = config.modelId.startsWith("gwm_")
  const client = createHeadlessThreadClient({
    baseUrl: config.origin,
    workspaceId: WORKSPACE_ID,
    token: "",
    engine: "v2",
    ...(managed ? { requireModelAvailability: true } : { defaultModel: { providerId: "openwork", modelId: config.modelId } }),
    requestTimeoutMs: REQUEST_TIMEOUT_MS,
    fetch: (input, init) => {
      const url = URL.parse(input)
      if (!url || url.origin !== config.origin || !url.pathname.startsWith(`${ENGINE_PREFIX}/api/`)) {
        return Promise.resolve(Response.json({ error: "invalid_cloud_chat_request" }, { status: 400 }))
      }
      return requestCell(config, owner, `${url.pathname.slice(ENGINE_PREFIX.length)}${url.search}`, init)
    },
  })
  if (!managed) return client
  return {
    ...client,
    async createThread(input) {
      if (input.model) return client.createThread(input)
      input.signal?.throwIfAborted()
      const { modelId } = await loadCatalog(scope)
      input.signal?.throwIfAborted()
      return client.createThread({ ...input, model: { providerId: "openwork", modelId } })
    },
  }
}

export function chatCellDeps(
  deps: RemoteSessionExecuteDeps,
  loadCatalog: LoadCatalog = async scope => (await import("./cloud-catalog.js")).cloudChatCatalog(scope),
): RemoteSessionExecuteDeps {
  const clients = new WeakMap<RemoteSessionRuntime, RemoteSessionThreadClient>()
  return {
    ...deps,
    cloudAvailable: () => cellConfig() !== null,
    async sendCloudChatTurn(scope, { sessionId, messageId, prompt, expectedBindingRevision, model, files, agent, promptContext, delivery }) {
      let modelId: string | undefined
      if (model) {
        const config = cellConfig()
        if (model.providerId !== "openwork" || model.variant !== undefined) {
          return Response.json(MODEL_NOT_AVAILABLE, { status: 409 })
        }
        if (config?.modelId.startsWith("gwm_")) {
          if (!ownerKey(scope)) return Response.json(NOT_CONFIGURED, { status: 503 })
          try {
            scope.signal?.throwIfAborted()
            const { models } = await loadCatalog({ organizationId: scope.organizationId, userId: scope.userId })
            scope.signal?.throwIfAborted()
            if (!models.some(entry => entry.id === model.modelId)) {
              return Response.json(MODEL_NOT_AVAILABLE, { status: 409 })
            }
            modelId = model.modelId
          } catch {
            scope.signal?.throwIfAborted()
            return Response.json(UNAVAILABLE, { status: 503 })
          }
        } else if (model.modelId !== config?.modelId) {
          return Response.json(MODEL_NOT_AVAILABLE, { status: 409 })
        }
      }
      const documentText = files?.length ? await cloudDocumentText(files, scope.signal) : undefined
      return chatCellRequest(scope, `/api/session/${sessionId}/prompt`, {
        method: "POST",
        body: JSON.stringify({ id: messageId, text: prompt, expectedBindingRevision, files, agent, documentText, promptContext, modelId, delivery }),
        signal: scope.signal,
      })
    },
    async resolveRuntime(scope) {
      const config = cellConfig()
      const owner = ownerKey(scope)
      if (!config || !owner) return { ok: false, ...NOT_CONFIGURED }
      const runtime = {
        workerId: WORKSPACE_ID,
        baseUrl: config.origin,
        workspaceId: WORKSPACE_ID,
        clientToken: "",
        hostToken: "",
      }
      const { organizationId, userId } = scope
      clients.set(runtime, threadClient(config, owner, { organizationId, userId }, loadCatalog))
      return { ok: true, runtime }
    },
    createClient(runtime) {
      const client = clients.get(runtime)
      if (!client) throw new Error("Cloud chat runtime was not resolved by the chat cell transport")
      return client
    },
  }
}
