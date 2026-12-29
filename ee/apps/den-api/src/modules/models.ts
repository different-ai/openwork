import { parseGatewayModelAlias } from "@openwork-ee/gateway-catalog"
import type { Actor } from "./registry.js"
import { withPrimaryReads } from "../read-routing.js"
import { withRequestReads } from "../request-reads.js"
import { cloudAgentGatewayCatalogModels, cloudChatGatewayAccess, type CloudChatGatewayProtocol } from "../workbot/gateway-model.js"

const byteLimit = 1024 * 1024
const timeoutMs = 30_000

class ModelRequestError extends Error {}

export async function listModels(actor: Actor, allowed: ReadonlySet<string>) {
  const catalog = await withPrimaryReads(() => withRequestReads(() => cloudAgentGatewayCatalogModels({
    organizationId: actor.organizationId, userId: actor.userId,
  })))
  const available = new Map(catalog.map(entry => [entry.id, entry]))
  const models = [...allowed].flatMap(id => {
    const model = available.get(id)
    return model ? [{ id, name: model.name, protocol: model.protocol }] : []
  })
  return { models }
}

const openAiOperations = new Set([
  "chat/completions", "completions", "responses", "embeddings", "rerank", "moderations",
  "images/generations", "images/edits", "images/variations",
  "audio/speech", "audio/transcriptions", "audio/translations",
])
const operations: Record<CloudChatGatewayProtocol, ReadonlySet<string>> = {
  openai: openAiOperations,
  "openai-responses": openAiOperations,
  anthropic: new Set(["messages", "messages/count_tokens"]),
  google: new Set(["generateContent", "embedContent", "countTokens"]),
}
const operationNames = new Set(Object.values(operations).flatMap(set => [...set]))

const resourceFields = new Set([
  "previousresponseid", "responseid", "conversation", "conversationid", "threadid", "assistantid",
  "fileid", "fileids", "fileuri", "fileurl", "vectorstoreid", "vectorstoreids", "container", "containerid",
  "cachedcontent", "cachename", "s3location", "s3uri", "gcsuri", "toolresources", "datasources",
  "mcpservers", "connectorid", "promptarn", "sessionid", "guardrailidentifier", "guardrailconfig",
])
const routingFields = new Set([
  "modelid", "models", "deployment", "deploymentid", "fallbacks", "preset", "route", "accessprograms",
  "apikey", "authorization", "accesstoken", "headers", "baseurl", "endpoint",
])
const dataFields = new Set([
  "metadata", "schema", "input_schema", "output_schema", "response_format", "responseSchema", "response_schema",
  "responseJsonSchema", "response_json_schema", "parameters", "functions", "functionCall", "function_call",
  "tool_calls", "toolUse", "json",
])

function isRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function readInput(args: unknown) {
  const invalid = () => new ModelRequestError("module_model_invalid_request")
  if (!isRecord(args) || Object.keys(args).length !== 3 || !["model", "operation", "body"].every(key => Object.hasOwn(args, key))) throw invalid()
  const { model, operation, body } = args
  if (typeof model !== "string" || !parseGatewayModelAlias(model) || !isRecord(body)) throw invalid()
  if (typeof operation !== "string" || !operationNames.has(operation)) throw new ModelRequestError("module_model_operation_unsupported")
  let remaining = byteLimit
  function debit(size: number) {
    remaining -= size
    if (remaining < 0) throw new ModelRequestError("module_model_request_too_large")
  }
  function copy(value: unknown, depth: number, inspect: boolean): unknown {
    if (depth > 64) throw invalid()
    debit(1)
    if (typeof value === "string") { debit(value.length); return value }
    if (value === null || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))) return value
    if (Array.isArray(value)) {
      if (value.length > remaining) throw new ModelRequestError("module_model_request_too_large")
      return Array.from(value, item => copy(item, depth + 1, inspect))
    }
    if (!isRecord(value)) throw invalid()
    if (inspect && value.type === "item_reference") throw new ModelRequestError("module_model_resource_unsupported")
    const result: Record<string, unknown> = Object.create(null)
    for (const key of Object.keys(value)) {
      debit(key.length)
      const descriptor = Object.getOwnPropertyDescriptor(value, key)
      if (!descriptor || !("value" in descriptor)) throw invalid()
      const child: unknown = descriptor.value
      const field = key.replace(/[_-]/g, "").toLowerCase()
      if (inspect) {
        if (field === "model" && (depth !== 0 || key !== "model" || child !== model)) throw new ModelRequestError("module_model_selection_unsupported")
        if (depth === 0 && ((field === "stream" && child !== false) || field === "streamoptions" || (field === "background" && child !== false))) {
          throw new ModelRequestError("module_model_stream_unsupported")
        }
        if (resourceFields.has(field) || (field === "prompt" && isRecord(child)) || (field === "audio" && isRecord(child) && Object.hasOwn(child, "id"))) {
          throw new ModelRequestError("module_model_resource_unsupported")
        }
        if (routingFields.has(field) || (depth === 0 && field === "url")) throw new ModelRequestError("module_model_selection_unsupported")
      }
      const toolInput = value.type === "tool_use" && key === "input"
      const inlineFunctionResponse = (key === "functionResponse" || key === "function_response") && isRecord(child)
      result[key] = copy(child, depth + 1, inspect && !dataFields.has(key) && !toolInput && !inlineFunctionResponse)
    }
    return result
  }
  const payload = copy(body, 0, true)
  if (!isRecord(payload)) throw invalid()
  return { model, operation, body: payload }
}

function gatewayEndpoint(baseUrl: string, operation: string, protocol: CloudChatGatewayProtocol, model: string) {
  const base = URL.parse(baseUrl)
  if (!base || base.username || base.password || base.search || base.hash ||
    (base.protocol !== "https:" && !(base.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(base.hostname)))) {
    throw new ModelRequestError("module_model_unavailable")
  }
  const path = protocol === "google" ? `models/${model}:${operation}` : operation
  return `${base.origin}${base.pathname.replace(/\/+$/, "")}/${path}`
}

function cancelBody(body: ReadableStream | null) {
  void body?.cancel().catch(() => {})
}

async function readResult(response: Response, signal: AbortSignal, key: string): Promise<unknown> {
  const { body } = response
  const type = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() ?? ""
  if (!body || !/^application\/(?:[\w.+-]+\+)?json$/.test(type)) {
    cancelBody(body)
    throw new ModelRequestError("module_model_response_not_json")
  }
  if (Number(response.headers.get("content-length")) > byteLimit) {
    cancelBody(body)
    throw new ModelRequestError("module_model_response_too_large")
  }

  const reader = body.getReader()
  const cancel = () => { void reader.cancel().catch(() => {}) }
  signal.addEventListener("abort", cancel, { once: true })
  let text = ""
  let size = 0
  let result: unknown
  try {
    const decoder = new TextDecoder("utf-8", { fatal: true })
    for (;;) {
      signal.throwIfAborted()
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      if (done) break
      size += value.byteLength
      if (size > byteLimit) throw new ModelRequestError("module_model_response_too_large")
      try { text += decoder.decode(value, { stream: true }) } catch { throw new ModelRequestError("module_model_response_not_json") }
    }
    try { result = JSON.parse(text + decoder.decode()) } catch { throw new ModelRequestError("module_model_response_not_json") }
  } finally {
    cancel()
    signal.removeEventListener("abort", cancel)
    reader.releaseLock()
  }
  function validateResult(value: unknown, depth: number) {
    if (depth > 128) throw new ModelRequestError("module_model_response_too_deep")
    if (typeof value === "string" && value.includes(key)) throw new ModelRequestError("module_model_gateway_failed")
    if (value && typeof value === "object") {
      for (const [name, child] of Object.entries(value)) {
        if (name.includes(key)) throw new ModelRequestError("module_model_gateway_failed")
        validateResult(child, depth + 1)
      }
    }
  }
  validateResult(result, 0)
  return result
}

export function createModelRequester({ access, fetchGateway, deadlineMs = timeoutMs }: {
  access: typeof cloudChatGatewayAccess
  fetchGateway: typeof fetch
  deadlineMs?: number
}) {
  return async function request(actor: Actor, args: unknown, signal: AbortSignal, check: () => Promise<void>): Promise<unknown> {
    if (signal.aborted) throw new ModelRequestError("module_model_cancelled")
    let input: ReturnType<typeof readInput>
    try { input = readInput(args) } catch (error) {
      if (error instanceof ModelRequestError) throw error
      throw new ModelRequestError("module_model_invalid_request")
    }

    const timeout = new AbortController()
    const deadline = AbortSignal.any([signal, timeout.signal])
    const cancelled = () => new ModelRequestError(signal.aborted ? "module_model_cancelled" : "module_model_timeout")
    const timer = setTimeout(() => timeout.abort(), deadlineMs)
    const assertAccess = async () => {
      deadline.throwIfAborted()
      try { await check() } catch { throw new ModelRequestError("module_model_access_changed") }
      deadline.throwIfAborted()
    }
    const run = async () => {
      await assertAccess()
      deadline.throwIfAborted()
      const grant = await access({ organizationId: actor.organizationId, userId: actor.userId }, input.model)
        .catch(() => { throw new ModelRequestError("module_model_unavailable") })
      deadline.throwIfAborted()
      if (!operations[grant.protocol]?.has(input.operation)) throw new ModelRequestError("module_model_operation_unsupported")
      const model = grant.model ?? input.model
      if (!parseGatewayModelAlias(model) || !grant.apiKey) throw new ModelRequestError("module_model_unavailable")
      const endpoint = gatewayEndpoint(grant.baseUrl, input.operation, grant.protocol, model)
      if (grant.protocol === "google") delete input.body.model
      else input.body.model = model
      const payload = JSON.stringify(input.body)
      if (Buffer.byteLength(payload) > byteLimit) throw new ModelRequestError("module_model_request_too_large")
      const headers = new Headers({ "content-type": "application/json", accept: "application/json" })
      if (grant.protocol === "google") headers.set("x-goog-api-key", grant.apiKey)
      else if (grant.protocol === "anthropic") {
        headers.set("x-api-key", grant.apiKey)
        headers.set("anthropic-version", "2023-06-01")
      } else headers.set("authorization", `Bearer ${grant.apiKey}`)

      await assertAccess()
      deadline.throwIfAborted()
      const response = await fetchGateway(endpoint, { method: "POST", headers, body: payload, redirect: "error", signal: deadline })
      if (deadline.aborted) { cancelBody(response.body); throw cancelled() }
      if (!response.ok || response.redirected) {
        cancelBody(response.body)
        throw new ModelRequestError(response.status === 429 ? "module_model_rate_limited" : "module_model_gateway_rejected")
      }
      const result = await readResult(response, deadline, grant.apiKey)
      await assertAccess()
      return result
    }
    let abort: () => void = () => {}
    const stopped = new Promise<never>((_, reject) => {
      abort = () => reject(cancelled())
      deadline.addEventListener("abort", abort, { once: true })
    })
    try {
      return await Promise.race([run(), stopped])
    } catch (error) {
      if (deadline.aborted) throw cancelled()
      if (error instanceof ModelRequestError) throw error
      throw new ModelRequestError("module_model_gateway_failed")
    } finally {
      clearTimeout(timer)
      deadline.removeEventListener("abort", abort)
    }
  }
}

export const requestModel = createModelRequester({ access: cloudChatGatewayAccess, fetchGateway: (...args) => fetch(...args) })
