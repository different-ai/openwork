import { createInferenceEgressFetch, validateInferenceUrl } from "@openwork-ee/gateway-upstreams"
import {
  GATEWAY_CUSTOM_MATCH_PROVIDER_ID,
  GATEWAY_CUSTOM_MAX_MODELS,
  databricksChatBaseUrl,
  gatewayCustomModelSchema,
  gatewayCustomReasoningOptionSchema,
  type GatewayCustomDiscoverResponse,
  type GatewayCustomDiscoveredModel,
  type GatewayCustomDiscoveryStatus,
  type GatewayCustomDiscoverySource,
  type GatewayCustomModality,
  type GatewayCustomModel,
  type GatewayCustomModelMatch,
  type GatewayCustomReasoningOption,
} from "@openwork/types/den/gateway-custom-providers"
import type { ModelsDevModel } from "./models-dev.js"

type JsonRecord = Record<string, unknown>

export const CUSTOM_DISCOVERY_TIMEOUT_MS = 10_000
export const CUSTOM_DISCOVERY_MAX_BYTES = 5 * 1024 * 1024
const MAX_CATALOG_PAGES = 100
export const CUSTOM_DEFAULT_CONTEXT = 128_000
export const CUSTOM_DEFAULT_OUTPUT = 8_192

const DETAIL_KEYS = ["name", "context_length", "pricing", "architecture", "top_provider", "supported_parameters"] as const

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function readString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null
}

function readPositiveInt(value: unknown): number | null {
  const number = typeof value === "string" && value.trim() ? Number(value) : value
  return typeof number === "number" && Number.isFinite(number) && number >= 1 ? Math.floor(number) : null
}

function readStringList(value: unknown): string[] | null {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : null
}

export function mapModalities(value: unknown): GatewayCustomModality[] | null {
  const list = readStringList(value)
  if (!list) return null
  const mapped: GatewayCustomModality[] = []
  for (const raw of list) {
    const name = raw.trim().toLowerCase()
    const modality: GatewayCustomModality | null = name === "text" ? "text" : name === "image" ? "image" : name === "audio" ? "audio"
      : name === "video" ? "video" : name === "pdf" || name === "file" ? "pdf" : null
    if (modality && !mapped.includes(modality)) mapped.push(modality)
  }
  return mapped
}

export function perTokenToPerMillion(value: unknown): number | null {
  const number = typeof value === "string" && value.trim() ? Number(value) : value
  if (typeof number !== "number" || !Number.isFinite(number) || number <= 0) return null
  return Number((number * 1_000_000).toPrecision(12))
}

export type CustomModelsEntry = {
  id: string
  canonicalSlug: string | null
  detailed: boolean
  name: string | null
  context: number | null
  output: number | null
  input: GatewayCustomModality[] | null
  outputModalities: GatewayCustomModality[] | null
  parameters: string[] | null
  cost: NonNullable<GatewayCustomModel["cost"]> | null
}

export type ParsedModelsResponse =
  | { status: "detailed" | "basic"; entries: CustomModelsEntry[] }
  | { status: "unavailable"; reason: string }

function readEntry(raw: JsonRecord): CustomModelsEntry | null {
  const id = readString(raw.id)
  if (!id || id.length > 255) return null
  const architecture = isRecord(raw.architecture) ? raw.architecture : {}
  const topProvider = isRecord(raw.top_provider) ? raw.top_provider : {}
  const pricing = isRecord(raw.pricing) ? raw.pricing : {}
  const cost: NonNullable<GatewayCustomModel["cost"]> = {}
  const input = perTokenToPerMillion(pricing.prompt)
  const output = perTokenToPerMillion(pricing.completion)
  const cacheRead = perTokenToPerMillion(pricing.input_cache_read)
  const cacheWrite = perTokenToPerMillion(pricing.input_cache_write)
  if (input !== null) cost.input = input
  if (output !== null) cost.output = output
  if (cacheRead !== null) cost.cache_read = cacheRead
  if (cacheWrite !== null) cost.cache_write = cacheWrite
  const inputModalities = mapModalities(architecture.input_modalities)
  const outputModalities = mapModalities(architecture.output_modalities)
  return {
    id,
    canonicalSlug: readString(raw.canonical_slug),
    detailed: DETAIL_KEYS.some((key) => raw[key] !== undefined && raw[key] !== null),
    name: readString(raw.name)?.slice(0, 255) ?? null,
    context: readPositiveInt(raw.context_length) ?? readPositiveInt(topProvider.context_length),
    output: readPositiveInt(topProvider.max_completion_tokens),
    input: inputModalities?.length ? inputModalities : null,
    outputModalities: outputModalities?.length ? outputModalities : null,
    parameters: readStringList(raw.supported_parameters),
    cost: Object.keys(cost).length ? cost : null,
  }
}

export function parseModelsResponse(body: unknown): ParsedModelsResponse {
  if (!isRecord(body) || !Array.isArray(body.data)) return { status: "unavailable", reason: "The provider's model list has no data list." }
  const entries: CustomModelsEntry[] = []
  const seen = new Set<string>()
  for (const raw of body.data) {
    if (entries.length >= GATEWAY_CUSTOM_MAX_MODELS) break
    const entry = isRecord(raw) ? readEntry(raw) : null
    if (!entry || seen.has(entry.id)) continue
    seen.add(entry.id)
    entries.push(entry)
  }
  if (!entries.length) return { status: "unavailable", reason: "The provider's model list is empty." }
  return { status: entries.some((entry) => entry.detailed) ? "detailed" : "basic", entries }
}

function lastSegment(id: string): string {
  return id.slice(id.lastIndexOf("/") + 1)
}

function loose(value: string): string {
  return value.toLowerCase().replace(/[-_.:]/g, "")
}

export function matchOpenRouterModel(entry: { id: string; canonicalSlug?: string | null }, catalog: readonly ModelsDevModel[]): { model: ModelsDevModel; by: GatewayCustomModelMatch["by"] } | null {
  const exact = catalog.find((model) => model.id === entry.id)
  if (exact) return { model: exact, by: "id" }
  const slug = entry.canonicalSlug
  if (slug) {
    const bySlug = catalog.find((model) => model.id === slug) ?? catalog.find((model) => model.config.canonical_model_id === slug)
    if (bySlug) return { model: bySlug, by: "canonical_slug" }
  }
  const suffix = lastSegment(entry.id)
  if (!suffix) return null
  const bySuffix = catalog.filter((model) => lastSegment(model.id) === suffix)
  if (bySuffix.length === 1 && bySuffix[0]) return { model: bySuffix[0], by: "suffix" }
  if (bySuffix.length > 1) return null
  const key = loose(suffix)
  if (!key) return null
  const byLoose = catalog.filter((model) => loose(lastSegment(model.id)) === key)
  return byLoose.length === 1 && byLoose[0] ? { model: byLoose[0], by: "loose" } : null
}

function readBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null
}

function readCost(value: unknown): NonNullable<GatewayCustomModel["cost"]> | null {
  if (!isRecord(value)) return null
  const cost: NonNullable<GatewayCustomModel["cost"]> = {}
  for (const key of ["input", "output", "cache_read", "cache_write"] as const) {
    const number = value[key]
    if (typeof number === "number" && Number.isFinite(number) && number >= 0) cost[key] = number
  }
  return Object.keys(cost).length ? cost : null
}

function readReasoningOptions(value: unknown): GatewayCustomReasoningOption[] | null {
  if (!Array.isArray(value)) return null
  const options = value.flatMap((entry) => {
    const parsed = gatewayCustomReasoningOptionSchema.safeParse(entry)
    return parsed.success ? [parsed.data] : []
  }).slice(0, 4)
  return options.length ? options : null
}

function limits(context: number | null, output: number | null): GatewayCustomModel["limit"] {
  const resolvedContext = context ?? CUSTOM_DEFAULT_CONTEXT
  return { context: resolvedContext, output: Math.min(output ?? CUSTOM_DEFAULT_OUTPUT, resolvedContext) }
}

export function customModelFromModelsDev(id: string, record: JsonRecord): GatewayCustomModel | null {
  const modalities = isRecord(record.modalities) ? record.modalities : {}
  const input = mapModalities(modalities.input)
  const output = mapModalities(modalities.output)
  const limit = isRecord(record.limit) ? record.limit : {}
  const reasoning = readBoolean(record.reasoning) ?? false
  const reasoningOptions = reasoning ? readReasoningOptions(record.reasoning_options) : null
  const cost = readCost(record.cost)
  const candidate: GatewayCustomModel = {
    id,
    ...(readString(record.name) ? { name: readString(record.name)?.slice(0, 255) } : {}),
    attachment: readBoolean(record.attachment) ?? false,
    reasoning,
    ...(reasoningOptions ? { reasoning_options: reasoningOptions } : {}),
    tool_call: readBoolean(record.tool_call) ?? false,
    structured_output: readBoolean(record.structured_output) ?? false,
    temperature: readBoolean(record.temperature) ?? true,
    modalities: { input: input?.length ? input : ["text"], output: output?.length ? output : ["text"] },
    limit: limits(readPositiveInt(limit.context), readPositiveInt(limit.output)),
    ...(cost ? { cost } : {}),
  }
  const parsed = gatewayCustomModelSchema.safeParse(candidate)
  return parsed.success ? parsed.data : null
}

export function suggestCustomModel(entry: CustomModelsEntry, match: ModelsDevModel | null): GatewayCustomModel | null {
  const base = match ? customModelFromModelsDev(entry.id, match.config) : null
  if (!base && !entry.detailed) return null
  const parameters = entry.parameters
  const has = (...names: string[]) => parameters ? names.some((name) => parameters.includes(name)) : null
  const input = entry.input ?? base?.modalities.input ?? ["text"]
  const output = entry.outputModalities ?? base?.modalities.output ?? ["text"]
  const cost = base?.cost || entry.cost ? { ...base?.cost, ...entry.cost } : null
  const reasoning = base ? base.reasoning : has("reasoning", "include_reasoning") ?? false
  const name = entry.name ?? base?.name
  const candidate: GatewayCustomModel = {
    id: entry.id,
    ...(name ? { name } : {}),
    attachment: entry.input ? input.some((modality) => modality !== "text") : base?.attachment ?? false,
    reasoning,
    ...(reasoning && base?.reasoning_options ? { reasoning_options: base.reasoning_options } : {}),
    tool_call: base ? base.tool_call : has("tools") ?? false,
    structured_output: base ? base.structured_output : has("response_format", "structured_outputs") ?? false,
    temperature: base ? base.temperature : has("temperature") ?? true,
    modalities: { input, output },
    limit: limits(entry.context ?? base?.limit.context ?? null, entry.output ?? base?.limit.output ?? null),
    ...(cost && Object.keys(cost).length ? { cost } : {}),
  }
  const parsed = gatewayCustomModelSchema.safeParse(candidate)
  return parsed.success ? parsed.data : base
}

export function discoveredModels(entries: readonly CustomModelsEntry[], catalog: readonly ModelsDevModel[]): GatewayCustomDiscoveredModel[] {
  return entries.map((entry) => {
    const match = matchOpenRouterModel(entry, catalog)
    return {
      id: entry.id,
      model: suggestCustomModel(entry, match?.model ?? null),
      match: match ? { providerId: GATEWAY_CUSTOM_MATCH_PROVIDER_ID, modelId: match.model.id, by: match.by } : null,
    }
  })
}

type FetchOutcome =
  | { status: "ok"; upstreamStatus: number; body: unknown }
  | { status: "unavailable"; upstreamStatus: number | null; reason: string }

function upstreamStatusReason(status: number): string {
  if (status === 401 || status === 403) return "The provider refused the API key."
  if (status === 404) return "This address has no model list (/models)."
  if (status === 429) return "The provider is rate limiting requests. Try again in a moment."
  return `The provider answered with HTTP ${status}.`
}

async function readCappedBody(response: Response, maxBytes: number): Promise<Buffer | null> {
  const length = Number(response.headers.get("content-length"))
  if (Number.isFinite(length) && length > maxBytes) {
    await response.body?.cancel().catch(() => {})
    return null
  }
  if (!response.body) return Buffer.alloc(0)
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel().catch(() => {})
      return null
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks, total)
}

type PageOutcome = (Extract<FetchOutcome, { status: "ok" }> & { bytes: number }) | Extract<FetchOutcome, { status: "unavailable" }>

async function fetchModelsPage(url: string, fetcher: typeof fetch, apiKey: string | null, signal: AbortSignal, maxBytes: number): Promise<PageOutcome> {
  let response: Response
  try {
    response = await fetcher(url, {
      method: "GET",
      headers: { ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}), accept: "application/json" },
      redirect: "error",
      signal,
    })
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")
    return { status: "unavailable", upstreamStatus: null, reason: timedOut ? "The provider took too long to list its models." : "Couldn't connect to the provider at this address." }
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    return { status: "unavailable", upstreamStatus: response.status, reason: upstreamStatusReason(response.status) }
  }
  let body: Buffer | null
  try { body = await readCappedBody(response, maxBytes) } catch {
    return { status: "unavailable", upstreamStatus: response.status, reason: "The provider's model list could not be read." }
  }
  if (body === null) return { status: "unavailable", upstreamStatus: response.status, reason: "The provider's model list is too large." }
  try {
    return { status: "ok", upstreamStatus: response.status, body: JSON.parse(body.toString("utf8")), bytes: body.byteLength }
  } catch {
    return { status: "unavailable", upstreamStatus: response.status, reason: "The provider's model list is not JSON." }
  }
}

function databricksChatModel(service: unknown) {
  if (!isRecord(service) || !readStringList(service.supported_api_types)?.includes("mlflow/v1/chat/completions")) return null
  const name = readString(service.name)
  if (!name?.startsWith("model-services/system.ai.")) return null
  const id = name.slice("model-services/".length)
  if (id === "system.ai." || id.length > 255) return null
  const capabilities = isRecord(service.capabilities) ? service.capabilities : {}
  return {
    id,
    architecture: { input_modalities: capabilities.image_input === true ? ["text", "image"] : ["text"] },
    supported_parameters: [
      ...(capabilities.function_calling === true ? ["tools"] : []),
      ...(capabilities.reasoning === true ? ["reasoning"] : []),
    ],
  }
}

function jsonField(value: unknown, path: string): unknown {
  if (path === "$") return value
  for (const part of path.split(".")) {
    if (!isRecord(value) || !Object.hasOwn(value, part)) return undefined
    value = value[part]
  }
  return value
}

function mapCatalogResponse(page: Extract<FetchOutcome, { status: "ok" }>, source: GatewayCustomDiscoverySource): FetchOutcome {
  const items = jsonField(page.body, source.listPath)
  if (!Array.isArray(items)) return { status: "unavailable", upstreamStatus: page.upstreamStatus, reason: "The model list field does not contain a JSON array. Check the list field path." }
  const data = []
  const seen = new Set<string>()
  for (const item of items) {
    const id = readString(jsonField(item, source.idPath))
    if (!id || id.length > 255 || seen.has(id)) continue
    seen.add(id)
    data.push(isRecord(item) ? { ...item, id } : { id })
    if (data.length === GATEWAY_CUSTOM_MAX_MODELS) break
  }
  if (items.length && !data.length) return { status: "unavailable", upstreamStatus: page.upstreamStatus, reason: "The model ID field did not return any model IDs. Check the ID field path." }
  return { ...page, body: { data } }
}

export function customCatalogUrl(baseUrl: string, source: GatewayCustomDiscoverySource): URL | null {
  try {
    return validateInferenceUrl(new URL(source.endpoint || `${baseUrl.replace(/\/+$/, "")}/models`, baseUrl), { base: true })
  } catch {
    return null
  }
}

export async function fetchCustomProviderModels(input: { baseUrl: string; apiKey: string; discoverySource?: GatewayCustomDiscoverySource | null }, deps: { fetch?: typeof fetch; timeoutMs?: number; maxBytes?: number } = {}): Promise<FetchOutcome> {
  const fetcher = deps.fetch ?? createInferenceEgressFetch()
  const signal = AbortSignal.timeout(deps.timeoutMs ?? CUSTOM_DISCOVERY_TIMEOUT_MS)
  let remainingBytes = deps.maxBytes ?? CUSTOM_DISCOVERY_MAX_BYTES
  const baseUrl = input.baseUrl.replace(/\/+$/, "")
  if (input.discoverySource) {
    const source = input.discoverySource
    const url = customCatalogUrl(baseUrl, source)
    if (!url) return { status: "unavailable", upstreamStatus: null, reason: "Use a public HTTPS model list URL or an origin approved by your operator." }
    const sameOrigin = url.origin === new URL(baseUrl).origin
    const page = await fetchModelsPage(url.href, fetcher, sameOrigin ? input.apiKey : null, signal, remainingBytes)
    if (page.status === "ok") return mapCatalogResponse(page, source)
    if (page.upstreamStatus === 404) return { ...page, reason: "The configured model list endpoint was not found." }
    if (!sameOrigin && (page.upstreamStatus === 401 || page.upstreamStatus === 403)) {
      return { ...page, reason: "The catalog requires sign-in. A catalog on another origin must allow access without the inference key." }
    }
    return page
  }
  const databricksBase = databricksChatBaseUrl(baseUrl)
  if (!databricksBase || new URL(baseUrl).pathname === "/") {
    return fetchModelsPage(`${baseUrl}/models`, fetcher, input.apiKey, signal, remainingBytes)
  }

  const url = new URL("/api/2.1/unity-catalog/model-services", databricksBase)
  url.searchParams.set("parent", "schemas/system.ai")
  url.searchParams.set("page_size", "100")
  const models = new Map<string, NonNullable<ReturnType<typeof databricksChatModel>>>()
  const cursors = new Set<string>()
  for (;;) {
    const page = await fetchModelsPage(url.href, fetcher, input.apiKey, signal, remainingBytes)
    if (page.status === "unavailable") {
      if (page.upstreamStatus === 403) return { ...page, reason: "This key cannot list model services in Unity Catalog." }
      if (page.upstreamStatus === 404) return { ...page, reason: "This workspace does not expose the Unity Catalog model service list." }
      return page
    }
    remainingBytes -= page.bytes
    const body = page.body
    if (!isRecord(body) || (body.model_services !== undefined && !Array.isArray(body.model_services))
      || (body.next_page_token != null && typeof body.next_page_token !== "string")) {
      return { status: "unavailable", upstreamStatus: page.upstreamStatus, reason: "Databricks returned an invalid model service list." }
    }
    for (const service of body.model_services ?? []) {
      const model = databricksChatModel(service)
      if (model) models.set(model.id, model)
      if (models.size >= GATEWAY_CUSTOM_MAX_MODELS) break
    }
    const token = body.next_page_token
    if (!token || models.size >= GATEWAY_CUSTOM_MAX_MODELS) {
      if (!models.size) return { status: "unavailable", upstreamStatus: page.upstreamStatus, reason: "No chat models were listed in system.ai." }
      return { status: "ok", upstreamStatus: page.upstreamStatus, body: { data: [...models.values()] } }
    }
    if (cursors.has(token) || cursors.size + 1 >= MAX_CATALOG_PAGES) {
      return { status: "unavailable", upstreamStatus: page.upstreamStatus, reason: "Databricks could not finish paging through its model service list." }
    }
    cursors.add(token)
    url.searchParams.set("page_token", token)
  }
}

export async function discoverCustomProviderModels(
  input: { baseUrl: string; apiKey: string; discoverySource?: GatewayCustomDiscoverySource | null },
  deps: { fetch?: typeof fetch; timeoutMs?: number; maxBytes?: number; loadMatchCatalog: () => Promise<readonly ModelsDevModel[]> },
): Promise<GatewayCustomDiscoverResponse> {
  const fetched = await fetchCustomProviderModels(input, deps)
  if (fetched.status === "unavailable") return { status: "unavailable", baseUrl: input.baseUrl, reason: fetched.reason, upstreamStatus: fetched.upstreamStatus, models: [] }
  const parsed = parseModelsResponse(fetched.body)
  if (parsed.status === "unavailable") return { status: "unavailable", baseUrl: input.baseUrl, reason: parsed.reason, upstreamStatus: fetched.upstreamStatus, models: [] }
  const catalog = await deps.loadMatchCatalog().catch((): readonly ModelsDevModel[] => [])
  const status: GatewayCustomDiscoveryStatus = parsed.status
  return { status, baseUrl: input.baseUrl, reason: null, upstreamStatus: fetched.upstreamStatus, models: discoveredModels(parsed.entries, catalog) }
}
