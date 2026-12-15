import { OpenCodeWorkerd } from "@opencode/sdk/workerd"
import { prepareNativeFiles, readNativeAttachment, writeOriginals } from "./attachments.mjs"
import { createBindingStore } from "./bindings.mjs"
import { connectorPlugin } from "./connectors.mjs"
import { createConversationStore } from "./conversations.mjs"
import { modelOptions } from "./model.mjs"
import { createRunStore } from "./runs.mjs"
import { computerPlugin } from "./tools.mjs"

const ownerKey = "cloud-chat:owner"
const ownerPattern = /^[a-zA-Z0-9_-]{1,128}:[a-zA-Z0-9_-]{1,128}$/
const sessionPattern = /^ses_[a-zA-Z0-9]{1,236}$/
const messagePattern = /^msg_[a-zA-Z0-9_-]{1,236}$/
const encoder = new TextEncoder()
const maxBodyBytes = 512 * 1024
const maxPromptBodyBytes = 30 * 1024 * 1024

function error(status, code, message) {
  return Response.json({ error: code, message }, { status })
}

const unauthorized = () => error(401, "unauthorized", "Cloud chat requires service authentication.")
const notFound = () => error(404, "not_found", "Cloud chat route or session not found.")
const unavailable = () => error(503, "chat_cell_unavailable", "Cloud chat is temporarily unavailable.")
const alreadyPresent = () => Response.json({ alreadyPresent: true })
const outcomeUnknown = () => error(409, "cloud_run_outcome_unknown", "Cloud chat did not confirm this turn. It may have started and will not be sent again.")

async function authorizedOwner(request, env) {
  const token = env.OPENWORK_CHAT_CELL_TOKEN
  const value = request.headers.get("authorization")
  const owner = request.headers.get("x-openwork-chat-owner")
  if (!value?.startsWith("Bearer ") || !ownerPattern.test(owner ?? "")) return null
  const digest = env.OPENWORK_CHAT_CELL_DIGEST
  if (digest && (token || !/^[0-9a-f]{64}$/.test(digest) || !env.OPENWORK_CHAT_ORG_ID || owner.split(":")[0] !== env.OPENWORK_CHAT_ORG_ID)) return null
  if (!digest && !token) return null
  const received = await crypto.subtle.digest("SHA-256", encoder.encode(value.slice(7)))
  const expected = digest ? Uint8Array.from(digest.match(/../g), byte => parseInt(byte, 16))
    : await crypto.subtle.digest("SHA-256", encoder.encode(token))
  return crypto.subtle.timingSafeEqual(received, expected) ? owner : null
}

function routeFor(path, method) {
  if (path === "/computers" && method === "GET") return { kind: "computers" }
  const file = /^\/files\/([^/]+)\/([^/]+)\/(\d|1\d)$/.exec(path)
  if (method === "GET" && file && sessionPattern.test(file[1]) && messagePattern.test(file[2])) {
    return { kind: "file", sessionId: file[1], messageId: file[2], index: Number(file[3]) }
  }
  const runs = /^\/runs\/([^/]+)$/.exec(path)
  if (runs && sessionPattern.test(runs[1]) && method === "GET") return { kind: "runs", sessionId: runs[1] }
  const binding = /^\/binding\/([^/]+)$/.exec(path)
  if (binding && sessionPattern.test(binding[1]) && (method === "GET" || method === "PUT")) {
    return { kind: "binding", sessionId: binding[1] }
  }
  if (method === "GET" && ["/api/info", "/api/model", "/api/model/default", "/api/session/active"].includes(path)) {
    return { kind: "native" }
  }
  if (path === "/api/session") {
    if (method === "GET") return { kind: "native", query: ["limit", "cursor", "parentID", "archived"] }
    if (method === "POST") return { kind: "create" }
  }
  const session = /^\/api\/session\/([^/]+)(.*)$/.exec(path)
  if (!session || !sessionPattern.test(session[1])) return null
  const [, sessionId, suffix] = session
  if (method === "GET") {
    if (suffix === "/message") return { kind: "native", query: ["limit", "cursor", "order", "type"] }
    if (["", "/permission", "/form", "/inbox"].includes(suffix) ||
      /^\/(message|permission|form)\/[a-zA-Z0-9_-]{1,240}$/.test(suffix)) return { kind: "native" }
  }
  if (method === "POST") {
    if (suffix === "/prompt") return { kind: "prompt", sessionId }
    if (suffix === "/model") return { kind: "model" }
    if (suffix === "/interrupt") return { kind: "interrupt", sessionId }
    if (/^\/permission\/[a-zA-Z0-9_-]{1,240}\/reply$/.test(suffix)) return { kind: "permissionReply" }
    if (/^\/form\/[a-zA-Z0-9_-]{1,240}\/reply$/.test(suffix)) return { kind: "formReply" }
  }
  if (method === "DELETE") {
    if (/^\/form\/[a-zA-Z0-9_-]{1,240}$/.test(suffix)) return { kind: "native" }
    if (suffix.startsWith("/inbox/") && messagePattern.test(suffix.slice(7))) {
      return { kind: "inboxCancel", sessionId, messageId: suffix.slice(7) }
    }
  }
  return null
}

function nativeRequest(path, method = "GET", query = "", body) {
  const headers = new Headers({ accept: "application/json" })
  if (body !== undefined) headers.set("content-type", "application/json")
  if (method === "GET" && /\/(?:inbox|message(?:\/[^/]+)?)$/.test(path)) {
    headers.set("x-opencode-capabilities", "experimental-media-uri")
  }
  return new Request(`https://chat.invalid${path}${query}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

async function nativeData(host, path, shape, missing = false) {
  const response = await host.fetch(nativeRequest(path))
  if (missing && response.status === 404) {
    await response.body?.cancel()
    return null
  }
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error("Cloud chat state is unavailable.")
  }
  const payload = await response.json()
  const data = payload?.data
  if (!data || typeof data !== "object" || Array.isArray(data) !== (shape === "list")) {
    throw new Error("Invalid Cloud chat state.")
  }
  return data
}

async function transcriptOutcome(host, path, messageId) {
  const seen = new Set()
  let query = "?limit=100&order=desc"
  let outcome
  for (;;) {
    const response = await host.fetch(nativeRequest(`${path}/message`, "GET", query))
    if (!response.ok) {
      await response.body?.cancel()
      throw new Error("Cloud chat transcript is unavailable.")
    }
    const { data, cursor } = await response.json()
    if (!Array.isArray(data)) throw new Error("Invalid Cloud chat transcript.")
    for (const message of data) {
      if (message.type === "user") return message.id === messageId ? outcome : undefined
      if (message.type === "idle" && outcome === undefined) {
        if (message.outcome === "succeeded") outcome = "completed"
        if (message.outcome === "failed") outcome = "failed"
        if (message.outcome === "interrupted") outcome = "cancelled"
      }
    }
    const next = cursor?.next
    if (!next || !data.length) return undefined
    if (seen.has(next)) throw new Error("Invalid Cloud chat transcript cursor.")
    seen.add(next)
    query = `?limit=100&cursor=${encodeURIComponent(next)}`
  }
}

function invalidBody() {
  return Object.assign(new Error("Invalid Cloud chat request body."), { status: 400 })
}

function isRevision(value) {
  return value === null || (typeof value === "string" && value.length > 0 && value.length <= 240)
}

async function jsonBody(request, fields, limit = maxBodyBytes) {
  const reader = request.body?.getReader()
  if (!reader) throw invalidBody()
  let bytes = 0
  let text = ""
  const decoder = new TextDecoder("utf-8", { fatal: true })
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > limit) {
        await reader.cancel()
        throw Object.assign(new Error("Cloud chat request is too large."), { status: 413 })
      }
      text += decoder.decode(value, { stream: true })
    }
    const body = JSON.parse(text + decoder.decode())
    if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some(key => !fields.includes(key))) throw invalidBody()
    return body
  } catch (cause) {
    throw cause?.status === 413 ? cause : invalidBody()
  } finally {
    reader.releaseLock()
  }
}

function selectedModel(value, env) {
  const id = env.OPENWORK_CHAT_MODEL_ID
  if (!id || (value !== undefined && (value?.providerID !== "openwork" || value?.id !== id ||
    Object.keys(value).some(key => key !== "providerID" && key !== "id")))) {
    throw Object.assign(new Error("That model is not available for Cloud chats."), { status: 400 })
  }
  return { providerID: "openwork", id }
}

export class ChatCell {
  #ready
  #locks = new Map()

  constructor(ctx, env) {
    this.ctx = ctx
    this.env = env
  }

  #initialize(owner) {
    this.#ready ??= this.ctx.blockConcurrencyWhile(async () => {
      const stored = await this.ctx.storage.get(ownerKey)
      if (stored !== undefined && !ownerPattern.test(stored)) throw new Error("Invalid stored chat owner")
      const resolved = stored ?? owner
      if (!resolved) return null
      if (stored === undefined) await this.ctx.storage.put(ownerKey, resolved)
      const storage = this.ctx.storage
      const bindings = createBindingStore(this.ctx, this.env, resolved)
      const conversations = createConversationStore(storage, resolved)
      const runs = createRunStore(storage, resolved)
      const plugins = [computerPlugin(bindings)]
      if (this.env.OPENWORK_CHAT_DEN_URL) plugins.push(connectorPlugin(this.env, resolved))
      const host = await OpenCodeWorkerd.create({ ...modelOptions(this.env, resolved), storage, plugins })
      return { owner: resolved, bindings, conversations, runs, host }
    })
    return this.#ready
  }

  async #serialize(sessionId, run) {
    const previous = this.#locks.get(sessionId)
    let release
    const current = new Promise(resolve => { release = resolve })
    this.#locks.set(sessionId, current)
    try {
      await previous
      return await run()
    } finally {
      release()
      if (this.#locks.get(sessionId) === current) this.#locks.delete(sessionId)
    }
  }

  #hasDurableExecutionClaim(sessionId) {
    return this.ctx.storage.sql.exec(
      "SELECT id FROM session_v2 WHERE id = ? AND time_suspended IS NOT NULL", sessionId,
    ).toArray().length > 0
  }

  async #nativeState(host, sessionId) {
    const path = `/api/session/${sessionId}`
    const [inbox, permissions, forms] = await Promise.all([
      nativeData(host, `${path}/inbox`, "list"),
      nativeData(host, `${path}/permission`, "list"),
      nativeData(host, `${path}/form`, "list"),
    ])
    const active = await nativeData(host, "/api/session/active", "record")
    const running = active[sessionId]?.type === "running" || this.#hasDurableExecutionClaim(sessionId)
    return { inbox, running, waiting: permissions.length > 0 || forms.length > 0 }
  }

  async #reconcile({ host, runs }, sessionId, state) {
    const run = await runs.active(sessionId)
    if (!run) return null
    const { inbox, running, waiting } = state ?? await this.#nativeState(host, sessionId)
    const status = waiting ? "waiting" : running ? "running" : inbox.some(item => item.id === run.messageId) ? "queued"
      : (await transcriptOutcome(host, `/api/session/${sessionId}`, run.messageId)) ?? "unknown"
    return status === run.status ? run : runs.transition(sessionId, run.messageId, status)
  }

  async #changeBinding(cell, sessionId, selection) {
    const state = await this.#nativeState(cell.host, sessionId)
    await this.#reconcile(cell, sessionId, state)
    if (state.running || state.waiting || state.inbox.length || await cell.runs.active(sessionId)) {
      return error(409, "computer_busy", "Wait for the current turn to finish before changing computers.")
    }
    return Response.json(await cell.bindings.set(sessionId, selection))
  }

  async #prompt(cell, sessionId, { id, text, expectedBindingRevision, files, agent, documentText, promptContext }, attachments) {
    const { bindings, conversations, host, runs } = cell
    const path = `/api/session/${sessionId}`
    const session = await nativeData(host, path, "record", true)
    if (session?.id !== sessionId || session.parentID != null) return notFound()
    const existing = id === undefined ? null : await runs.get(sessionId, id)
    const conversation = await conversations.ensure(sessionId)
    const turn = { conversation, messageId: id, prompt: text, files, agent, promptContext }
    if (existing) {
      await runs.admit(turn)
      if (["completed", "cancelled"].includes(existing.status)) return alreadyPresent()
    }

    const state = await this.#nativeState(host, sessionId)
    if (id !== undefined) {
      const inboxItem = state.inbox.find(item => item.id === id)
      const message = inboxItem ?? await nativeData(host, `${path}/message/${id}`, "record", true)
      if (message) {
        const original = inboxItem ? message.payload : message
        // Older text-only sends can be matched by text. A native user message alone
        // does not prove the requested files and agent match this turn.
        if (message.id !== id || message.type !== "user" || (!existing && (
          files !== undefined || agent !== undefined || promptContext !== undefined || original?.files?.length || original?.text !== text
        ))) {
          return error(409, "cloud_run_message_conflict", "This message ID belongs to a different Cloud run request.")
        }
        return alreadyPresent()
      }
      if (existing) return outcomeUnknown()
    }

    await this.#reconcile(cell, sessionId, state)
    if (state.running || state.waiting || state.inbox.length || await runs.active(sessionId)) {
      return error(409, "cloud_run_busy", "Wait for the current turn to finish before sending another message.")
    }
    const binding = await bindings.get(sessionId)
    if (expectedBindingRevision !== undefined && expectedBindingRevision !== binding.revision) {
      return error(409, "binding_changed", "The Computer selection changed. Refresh and try again.")
    }
    if (agent !== undefined && (session.agent ?? "build") !== agent) {
      const response = await host.fetch(nativeRequest(`${path}/agent`, "POST", "", { agent }))
      await response.body?.cancel()
      if (!response.ok) return unavailable()
    }
    const context = [promptContext, documentText].filter(Boolean).join("\n\n")
    const metadata = context || attachments.manifest ? { openworkPromptContext: context || undefined, openworkStoredFiles: attachments.manifest } : undefined
    const forward = () => host.fetch(nativeRequest(`${path}/prompt`, "POST", "", { id, text, files: attachments.inline, metadata }))
    if (id === undefined) return forward()
    const admitted = await runs.admit({ ...turn, binding })
    if (admitted.duplicate) return outcomeUnknown()
    try {
      await writeOriginals(this.ctx.storage, sessionId, id, attachments.originals)
    } catch {
      await runs.transition(sessionId, id, "failed")
      return unavailable()
    }
    try {
      const response = await forward()
      if (!response.ok) {
        const status = response.status >= 400 && response.status < 500 ? "failed" : "unknown"
        await runs.transition(sessionId, id, status)
        if (!attachments.inline && !context) return response
        await response.body?.cancel()
        return response.status === 409
          ? error(409, "cloud_run_message_conflict", "This message ID belongs to a different Cloud run request.")
          : status === "failed" ? error(response.status, "chat_request_refused", "Cloud chat could not accept the files.") : error(503, "native_files_failed", "Cloud chat could not confirm the files.")
      }
      if (!attachments.inline && !context) return response
      const { data } = await response.json()
      if (data?.id !== id || data.sessionID !== sessionId) throw new Error("Invalid Cloud prompt receipt.")
      return Response.json({ data: { id, sessionID: sessionId } }, { status: response.status })
    } catch {
      await runs.transition(sessionId, id, "unknown")
      return outcomeUnknown()
    }
  }

  async fetch(request) {
    const owner = await authorizedOwner(request, this.env)
    if (!owner) return unauthorized()
    const url = new URL(request.url)
    const method = request.method
    const route = routeFor(url.pathname, method)
    if (!route) return notFound()
    const seen = new Set()
    for (const [key] of url.searchParams) {
      if (!route.query?.includes(key) || seen.has(key)) return error(400, "invalid_query", "Invalid Cloud chat query.")
      seen.add(key)
    }

    try {
      const cell = await this.#initialize(owner)
      if (cell?.owner !== owner) return unauthorized()
      const { host, bindings, conversations, runs } = cell
      const { kind, sessionId } = route
      if (kind === "computers") return Response.json(await bindings.list())
      if (["binding", "file", "runs"].includes(kind)) {
        const session = await nativeData(host, `/api/session/${sessionId}`, "record", true)
        if (session?.id !== sessionId || session.parentID != null) return notFound()
      }
      if (kind === "file") return await readNativeAttachment(host, sessionId, route.messageId, route.index, this.ctx.storage)
      if (kind === "runs") {
        return await this.#serialize(sessionId, async () => {
          const conversation = await conversations.ensure(sessionId)
          await this.#reconcile(cell, sessionId)
          return Response.json({ conversation, ...await runs.list(sessionId) })
        })
      }
      if (kind === "binding") {
        if (method === "GET") return Response.json(await bindings.get(sessionId))
        const selection = await jsonBody(request, ["computerId", "revision"])
        if (!isRevision(selection.computerId) || !isRevision(selection.revision)) throw invalidBody()
        return await this.#serialize(sessionId, () => this.#changeBinding(cell, sessionId, selection))
      }
      if (kind === "prompt") {
        const body = await jsonBody(request, ["id", "text", "expectedBindingRevision", "files", "agent", "documentText", "promptContext"], maxPromptBodyBytes)
        if (body.promptContext !== undefined && (!body.id || typeof body.promptContext !== "string" || body.promptContext.length > 100_000)) throw invalidBody()
        if (body.documentText !== undefined && (!body.files?.length || typeof body.documentText !== "string" || body.documentText.length > 320_000)) throw invalidBody()
        if (typeof body.text !== "string" || !body.text.trim() || body.text.length > 100_000 ||
          (body.id !== undefined && (typeof body.id !== "string" || !messagePattern.test(body.id))) ||
          (body.expectedBindingRevision !== undefined && !isRevision(body.expectedBindingRevision)) ||
          (body.agent !== undefined && body.agent !== "build" && body.agent !== "plan") ||
          (body.id === undefined && (body.files !== undefined || body.agent !== undefined))) throw invalidBody()
        const attachments = prepareNativeFiles(body.files)
        return await this.#serialize(sessionId, () => this.#prompt(cell, sessionId, body, attachments))
      }

      let body
      if (kind === "create") {
        body = await jsonBody(request, ["id", "title", "metadata", "model"])
        if (body.id !== undefined && (typeof body.id !== "string" || !sessionPattern.test(body.id))) throw invalidBody()
        body.model = selectedModel(body.model, this.env)
      } else if (kind === "model") {
        body = await jsonBody(request, ["model"])
        body.model = selectedModel(body.model, this.env)
      } else if (kind === "formReply") {
        body = await jsonBody(request, ["answer"])
      } else if (kind === "permissionReply") {
        const reply = await jsonBody(request, ["decision", "reply"])
        if (!["once", "reject"].includes(reply.decision) || (reply.reply !== undefined && reply.reply !== reply.decision)) throw invalidBody()
        body = reply.decision === "reject"
          ? { decision: "reject", message: "The user rejected this tool call. Do not retry it or use another computer." }
          : { decision: "once" }
      }
      const forward = () => host.fetch(nativeRequest(url.pathname, method, url.search, body))
      if (kind === "create") {
        const response = await forward()
        if (response.ok) {
          const { data } = await response.clone().json()
          if (!sessionPattern.test(data?.id ?? "") || data.parentID != null) return unavailable()
          await conversations.ensure(data.id)
        }
        return response
      }
      if (kind === "inboxCancel") {
        return await this.#serialize(sessionId, async () => {
          const response = await forward()
          if (response.ok) await runs.transition(sessionId, route.messageId, "cancelled")
          return response
        })
      }
      return await forward()
    } catch (cause) {
      return Number.isInteger(cause?.status) && cause.status >= 400 && cause.status < 500
        ? error(cause.status, cause.code ?? "chat_request_refused", cause.message)
        : unavailable()
    }
  }

  async alarm() {
    const cell = await this.#initialize()
    await cell?.host?.alarm()
  }
}

export default {
  async fetch(request, env) {
    const { pathname, search } = new URL(request.url)
    if (request.method === "GET" && pathname === "/health" && !search) return Response.json({ ok: true })
    const owner = await authorizedOwner(request, env)
    if (!owner) return unauthorized()
    if (!routeFor(pathname, request.method)) return notFound()
    try {
      return await env.CHATS.get(env.CHATS.idFromName(owner)).fetch(request)
    } catch {
      return unavailable()
    }
  },
}
