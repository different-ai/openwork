import { createHeadlessThreadClient } from "@openwork/headless-threads"
import { parseGatewayModelAlias } from "@openwork-ee/gateway-catalog"
import { z } from "zod"
import type { WebHistoryRequest } from "@openwork/types/den/web-history"
import { extensionSessionChannelWire, type ExtensionSessionChannelWire } from "@openwork/types/extensions"
import { cloudDocumentText } from "./cloud-document-text.js"
import { allowStructuredAttachments } from "@openwork/types/modules"
import { cloudImagePreviews } from "./cloud-image-previews.js"
import { CLOUD_CHAT_MAX_FILES, cloudChatLiveCursorSchema, cloudChatSessionIdSchema, persistentVariantSchema } from "@openwork/types/den/remote-sessions"
import type { RemoteSessionExecuteDeps, RemoteSessionRuntime, RemoteSessionThreadClient } from "../mcp/remote-session-capabilities.js"
import { appLogger } from "../observability/logger.js"

type Scope = { organizationId: string; userId: string; chatAndProjects?: boolean }
type CellConfig = { origin: string; token: string; modelId: string }

const WORKSPACE_ID = "cloud-chats"
const ENGINE_PREFIX = `/workspace/${WORKSPACE_ID}/opencode2`
const REQUEST_TIMEOUT_MS = 10_000
const TRANSFER_TIMEOUT_MS = 90_000
const EVENT_STREAM_LIFETIME_MS = 300_000
const CELL_ERROR_BODY_LIMIT = 64 * 1024
const ENGINE_BODY_LIMIT = 512 * 1024
const ENGINE_PROMPT_BODY_LIMIT = 30 * 1024 * 1024
const ENGINE_METHODS = ["GET", "POST", "PATCH", "DELETE"]
const EVENT_STREAM_TYPE = "text/event-stream"
const UNAVAILABLE = {
  error: "cloud_runtime_unreachable",
  message: "Couldn’t reach Cloud chats on this deployment. Try again.",
  retryable: true,
}
const RUNTIME_FAILED = {
  error: "cloud_runtime_failed",
  message: "The Cloud chat service couldn’t complete the request. Try again.",
  retryable: true,
}
const CATALOG_UNAVAILABLE = {
  error: "cloud_catalog_unavailable",
  message: "Couldn’t load the Cloud chat models. Try again.",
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

export function hostedChatAddress(url: URL | null) {
  return process.env.RENDER === "true" && url?.protocol === "http:" && url.port === "10000"
    && /^(?:chat|headless)-workerd(?:-[a-z0-9]{4,12})?$/.test(url.hostname) && url.href === `${url.origin}/`
}

function cellConfig(): CellConfig | null {
  const url = URL.parse(process.env.OPENWORK_CHAT_CELL_URL?.trim() ?? "")
  const token = process.env.OPENWORK_CHAT_CELL_TOKEN?.trim()
  const modelId = process.env.OPENWORK_CHAT_MODEL_ID?.trim()
  if (!url || url.protocol !== "http:" || !(hostedChatAddress(url) || ["127.0.0.1", "[::1]"].includes(url.hostname))
    || url.username || url.password || url.href !== `${url.origin}/`
    || !token || !/^[!-~]+$/.test(token) || !modelId) return null
  return { origin: url.origin, token, modelId }
}

export function cloudChatConfigured() {
  return cellConfig() !== null
}

function ownerKey({ organizationId, userId }: Scope): string | null {
  const id = /^[a-zA-Z0-9_-]+$/
  return id.test(organizationId) && id.test(userId) ? `${organizationId}:${userId}` : null
}

function cellPathKind(path: string): string {
  if (["/internal/capabilities", "/internal/session-channels", "/computers", "/api/event", "/api/model", "/api/session", "/api/session/active"].includes(path)) return path
  if (/^\/files\/[^/]+\/[^/]+\/\d+$/.test(path)) return "/files/:id/:messageId/:index"
  if (/^\/live\/[^/]+$/.test(path)) return "/live/:id"
  const binding = /^\/binding\/[^/]+(\/file(?:\/target)?)?$/.exec(path)
  if (binding) return `/binding/:id${binding[1] ?? ""}`
  if (/^\/runs\/[^/]+$/.test(path)) return "/runs/:id"
  const session = /^\/api\/session\/[^/]+(\/(?:prompt|message|model|interrupt|inbox))?$/.exec(path)
  if (session) return `/api/session/:id${session[1] ?? ""}`
  if (/^\/api\/session\/[^/]+\/permission\/[^/]+\/reply$/.test(path)) return "/api/session/:id/permission/:requestId/reply"
  if (path.startsWith("/api/session/")) return "/api/session/:id/:route"
  return "/api/:route"
}

async function requestCell(
  config: CellConfig, owner: string, path: string, init?: RequestInit,
  { accept = "application/json", contentType = "application/json", lifetimeMs, member = false, chatAndProjects }: { chatAndProjects?: boolean; accept?: string; contentType?: string; lifetimeMs?: number; member?: boolean } = {},
): Promise<Response> {
  const queryStart = path.indexOf("?")
  const pathname = queryStart === -1 ? path : path.slice(0, queryStart)
  const transfer = pathname.endsWith("/prompt") || pathname.startsWith("/files/")
  const timeout = AbortSignal.timeout(lifetimeMs ?? (transfer ? TRANSFER_TIMEOUT_MS : REQUEST_TIMEOUT_MS))
  const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout
  const method = init?.method ?? "GET"
  const logFailure = (kind: "unreachable" | "timeout" | "cell_status", status: number | null) => {
    appLogger.warn("cloud_chat_cell_request_failed", {
      kind, cell_status: status, method, path_kind: cellPathKind(pathname), organization_id: owner.split(":", 1)[0],
    })
  }
  let response: Response
  try {
    response = await fetch(`${config.origin}${path}`, {
      method,
      headers: {
        Accept: accept,
        Authorization: `Bearer ${config.token}`,
        "X-OpenWork-Chat-Owner": owner,
        ...(chatAndProjects ? { "X-OpenWork-Chat-Projects": "1" } : {}),
        ...(member ? { "X-OpenWork-Chat-Surface": "member" } : {}),
        ...(init?.body == null ? {} : { "Content-Type": contentType }),
      },
      body: init?.body,
      signal,
      redirect: "error",
    })
  } catch {
    init?.signal?.throwIfAborted()
    logFailure(timeout.aborted ? "timeout" : "unreachable", null)
    return Response.json(UNAVAILABLE, { status: 503 })
  }
  if (response.status !== 401 && response.status < 500) return response
  if (response.status === 503 && response.body) {
    try {
      const bytes = await readBoundedBody(response.body, CELL_ERROR_BODY_LIMIT, signal)
      const body: unknown = bytes ? JSON.parse(new TextDecoder().decode(bytes)) : null
      if (body && typeof body === "object" && "error" in body && body.error === CATALOG_UNAVAILABLE.error) {
        return Response.json({ ...CATALOG_UNAVAILABLE, retryable: "retryable" in body && body.retryable === true }, { status: 503 })
      }
    } catch {
      init?.signal?.throwIfAborted()
    }
  }
  await response.body?.cancel().catch(() => { init?.signal?.throwIfAborted() })
  logFailure("cell_status", response.status)
  return Response.json(RUNTIME_FAILED, { status: 503 })
}

const capabilities = z.object({ fileContinuation: z.boolean(), refreshModels: z.boolean() })
const previousWorkerRouteMissing = z.object({ error: z.literal("not_found") })
export type ChatCellCapabilities = z.infer<typeof capabilities>

export async function chatCellCapabilities(scope: Scope): Promise<ChatCellCapabilities | null> {
  const config = cellConfig()
  const owner = ownerKey(scope)
  if (!config || !owner) return null
  try {
    const response = await requestCell(config, owner, "/internal/capabilities", {}, { lifetimeMs: 2500 })
    if (!response.body) return null
    const bytes = await readBoundedBody(response.body, 1024)
    if (!bytes) return null
    const body: unknown = JSON.parse(new TextDecoder().decode(bytes))
    if (response.status === 404 && previousWorkerRouteMissing.safeParse(body).success) {
      return { fileContinuation: false, refreshModels: false }
    }
    return response.status === 200 ? capabilities.safeParse(body).data ?? null : null
  } catch {
    return null
  }
}

export async function chatCellChannelRequest(scope: Scope, payload: ExtensionSessionChannelWire, signal?: AbortSignal): Promise<Response> {
  const parsed = extensionSessionChannelWire.safeParse(payload)
  if (!parsed.success) return Response.json({ error: "invalid_cloud_chat_request" }, { status: 400 })
  const config = cellConfig()
  const owner = ownerKey(scope)
  if (!config || !owner) return Response.json(NOT_CONFIGURED, { status: 503 })
  signal?.throwIfAborted()
  return requestCell(config, owner, "/internal/session-channels", {
    method: "POST", body: JSON.stringify(parsed.data), signal,
  })
}

export async function chatCellHistoryRequest(scope: Scope, payload: WebHistoryRequest, signal?: AbortSignal): Promise<Response> {
  const config = cellConfig()
  const owner = ownerKey(scope)
  if (!config || !owner) return Response.json(NOT_CONFIGURED, { status: 503 })
  return requestCell(config, owner, "/internal/history", {
    method: "POST", body: JSON.stringify(payload), signal,
  }, { lifetimeMs: payload.mode === "lookup" ? REQUEST_TIMEOUT_MS : TRANSFER_TIMEOUT_MS })
}

export async function hasWebHistoryCopy(scope: Scope, sessionId: string, signal?: AbortSignal) {
  const response = await chatCellHistoryRequest(scope, { mode: "lookup", sessionId }, signal)
  if (!response.ok) throw new Error("history_lookup_failed")
  return z.object({ copied: z.boolean() }).parse(await response.json()).copied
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
  return requestCell(config, owner, path, init, {
    ...(download ? { accept: "*/*" } : {}),
    chatAndProjects: prompt && scope.chatAndProjects === true,
  })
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

async function readBoundedBody(body: ReadableStream<Uint8Array>, limit: number, signal?: AbortSignal) {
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
  if (path === "/api/chat-projects" && scope.chatAndProjects !== true) {
    return Response.json({ error: "feature_disabled", feature: "chatAndProjects" }, { status: 404 })
  }
  if (!ENGINE_METHODS.includes(method)) {
    return Response.json({ error: "method_not_allowed" }, { status: 405, headers: { Allow: ENGINE_METHODS.join(", ") } })
  }
  const config = cellConfig()
  const owner = ownerKey(scope)
  if (!config || !owner) return Response.json(NOT_CONFIGURED, { status: 503 })
  signal?.throwIfAborted()

  let bytes: Awaited<ReturnType<typeof readBoundedBody>>
  if (body) {
    if (method === "GET") return Response.json({ error: "invalid_cloud_chat_request" }, { status: 400 })
    try {
      bytes = await readBoundedBody(body, path.endsWith("/prompt") ? ENGINE_PROMPT_BODY_LIMIT : ENGINE_BODY_LIMIT, signal)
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

const engineModels = z.object({ data: z.array(z.object({
  id: z.string(),
  providerID: z.string(),
  enabled: z.boolean().optional(),
  variants: z.array(z.object({
    id: z.string(),
    disabled: z.boolean().optional(),
    settings: z.object({ openworkPersistent: z.unknown().optional(), openworkBehavior: z.object({ pin: z.string(), variant: z.string(), behaviorId: z.string() }).optional() }).optional(),
  })).optional(),
})) })

export async function supportedPersistentModels(scope: Scope, models: Awaited<ReturnType<LoadCatalog>>["models"], signal?: AbortSignal) {
  const supported = new Set<string>()
  const candidates = models.filter(model => (model.persistent || model.behaviors?.length) && model.protocol === "openai-responses" && model.provider === "openai"
    && model.gatewayProviderId && parseGatewayModelAlias(model.id))
  if (!candidates.length) return supported
  try {
    const response = await chatCellEngineRequest(scope, { method: "GET", path: "/api/model", signal })
    if (!response.ok || !response.body) {
      await response.body?.cancel()
      return supported
    }
    const bytes = await readBoundedBody(response.body, ENGINE_BODY_LIMIT, signal)
    if (!bytes) return supported
    const result = engineModels.safeParse(JSON.parse(new TextDecoder().decode(bytes)))
    if (!result.success) return supported
    for (const { id, persistent, behaviors } of candidates) {
      const matches = result.data.data.filter(model => model.id === id && model.providerID === "openwork")
      if (matches.length !== 1 || !matches[0]?.enabled) continue
      for (const choice of behaviors ?? []) {
        const options = matches[0].variants?.filter(item => item.id === choice.variant)
        const entry = options?.[0]?.settings?.openworkBehavior
        if (options?.length === 1 && !options[0]?.disabled && entry?.pin === choice.pin &&
          entry.variant === choice.variant && entry.behaviorId === choice.behaviorId) supported.add(id + ":" + choice.variant)
      }
      if (!persistent) continue
      const variants = matches[0].variants?.filter(variant => variant.id === persistent.variant)
      if (variants?.length === 1 && !variants[0]?.disabled && variants[0]?.settings?.openworkPersistent === persistent.pin) {
        supported.add(id)
      }
    }
  } catch {
    signal?.throwIfAborted()
    supported.clear()
  }
  return supported
}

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
  return {
    ...client,
    async createThread(input) {
      input.signal?.throwIfAborted()
      if (!managed) {
        if (input.model && (input.model.providerId !== "openwork" || input.model.modelId !== config.modelId)) {
          throw Object.assign(new Error(MODEL_NOT_AVAILABLE.message), { code: MODEL_NOT_AVAILABLE.error })
        }
        return client.createThread(input)
      }
      const { modelId, models, start } = await loadCatalog(scope)
      input.signal?.throwIfAborted()
      if (input.model) {
        if (input.model.providerId !== "openwork" || !models.some(model => model.id === input.model?.modelId)) {
          throw Object.assign(new Error(MODEL_NOT_AVAILABLE.message), { code: MODEL_NOT_AVAILABLE.error })
        }
        return client.createThread(input)
      }
      if (start?.unavailable) throw Object.assign(new Error("Change model to start this chat."), { code: "model_not_available" })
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
    getOpenWorkWebAccess: deps.getCloudChatAccess ?? deps.getOpenWorkWebAccess,
    cloudAvailable: cloudChatConfigured,
    async sendCloudChatTurn(scope, { sessionId, messageId, prompt, expectedBindingRevision, continueAfterMessageId, model, files, agent, promptContext, delivery }) {
      if (files?.length && !allowStructuredAttachments(process.env.OPENWORK_REQUIRED_ATTACHMENT_RULES, scope.organizationId)) {
        return Response.json({ error: "attachments_denied", message: "Your organization does not allow attachments here." }, { status: 403 })
      }
      let modelId: string | undefined
      let requireStoredModel: true | undefined
      if (model) {
        const config = cellConfig()
        if (model.providerId !== "openwork" || (model.variant !== undefined && !persistentVariantSchema.safeParse(model.variant).success)) {
          return Response.json(MODEL_NOT_AVAILABLE, { status: 409 })
        }
        if (config?.modelId.startsWith("gwm_")) {
          if (!ownerKey(scope)) return Response.json(NOT_CONFIGURED, { status: 503 })
          try {
            scope.signal?.throwIfAborted()
            const { models } = await loadCatalog({ organizationId: scope.organizationId, userId: scope.userId })
            scope.signal?.throwIfAborted()
            const selected = models.find(entry => entry.id === model.modelId)
            const variant = model.variant
            if (!selected || (variant !== undefined && (
              (variant !== selected.persistent?.variant && !selected.behaviors?.some(choice => choice.variant === variant))
              || !(await supportedPersistentModels(scope, [selected], scope.signal)).has(
                variant === selected.persistent?.variant ? selected.id : selected.id + ":" + variant)))) {
              return Response.json(MODEL_NOT_AVAILABLE, { status: 409 })
            }
            modelId = model.modelId
          } catch (error) {
            scope.signal?.throwIfAborted()
            const code = error instanceof Error && "code" in error ? error.code : undefined
            if (code === "no_models_available") {
              return Response.json({
                error: code,
                message: "No models are available to you for Cloud chats. Ask an admin for model access.",
              }, { status: 409 })
            }
            if (code === "cloud_model_not_configured") {
              return Response.json({
                error: code,
                message: "Cloud chats don’t have a model configured. Contact an admin.",
                retryable: false,
              }, { status: 503 })
            }
            if (code !== "cloud_catalog_unavailable" || model.variant !== undefined || !(error instanceof Error)
              || !("status" in error && error.status === 503 && "retryable" in error && error.retryable === true)) {
              return Response.json(CATALOG_UNAVAILABLE, { status: 503 })
            }
            modelId = model.modelId
            requireStoredModel = true
          }
        } else if (model.variant !== undefined || model.modelId !== config?.modelId) {
          return Response.json(MODEL_NOT_AVAILABLE, { status: 409 })
        }
      }
      const documentText = files?.length ? await cloudDocumentText(files, scope.signal) : undefined
      let imagePreviews
      try {
        imagePreviews = files?.length ? await cloudImagePreviews(files, scope.signal) : undefined
      } catch {
        scope.signal?.throwIfAborted()
        return Response.json({ error: "image_preview_failed", message: "Couldn’t prepare this image for the model. Try a smaller PNG or JPEG." }, { status: 400 })
      }
      return chatCellRequest(scope, `/api/session/${sessionId}/prompt`, {
        method: "POST",
        body: JSON.stringify({
          id: messageId, text: prompt, expectedBindingRevision, continueAfterMessageId, files, imagePreviews, agent, documentText, promptContext, modelId, requireStoredModel,
          modelVariant: model?.variant, delivery: model?.variant && delivery === "steer" ? "queue" : delivery,
        }),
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
