import { createHash, randomBytes } from "node:crypto"
import { hasUncheckedTrueFoundryPrivateRoutePricing, isFreshTrueFoundryPricing, isTrueFoundryAzure, splitTrueFoundryModelId, TRUEFOUNDRY_ROUTE_TARIFF_CHECK_VERSION } from "@openwork-ee/gateway-catalog/truefoundry"
import { createInferenceEgressFetch, validateInferenceUrl } from "@openwork-ee/gateway-upstreams"
import { isDeepStrictEqual } from "node:util"
import { hasModelsDevPrice, hasModelsDevPricing, type ModelsDevProvider } from "./models-dev.js"
import { canReuseTrueFoundryPublicPrice, exactTrueFoundryProviderIds, hasTrueFoundryUpfrontPrice, isPublicTrueFoundryPricing, matchLegacyTrueFoundryCost, matchTrueFoundryConcreteModel, trueFoundryIntegratedModelConfig, trueFoundryPrivateSource, trueFoundryPrivateTargetHistory, type TrueFoundryPrivateSource, matchTrueFoundryFirstPartyDirect, matchTrueFoundryModel, trueFoundryModelConfig, trueFoundryVirtualModelConfig, withoutTrueFoundryPricing, type TrueFoundryConcreteModel, type TrueFoundryServingTarget } from "./truefoundry-models.js"

type JsonRecord = Record<string, unknown>
export type TrueFoundryFetch = typeof fetch

export type TrueFoundryEndpoints = {
  controlPlaneUrl: string
  gatewayBaseUrl: string
}

export type TrueFoundryUser = { id: string; email: string; active: boolean }
export type TrueFoundryModel = { id: string; name: string; config: JsonRecord }
type TrueFoundryListedModel = { id: string; virtual: boolean }

export type TrueFoundryErrorCode =
  | "invalid_url"
  | "unreachable"
  | "unauthorized"
  | "forbidden"
  | "not_admin"
  | "admin_check_unavailable"
  | "personal_token"
  | "user_not_found"
  | "user_limit"
  | "token_limit"
  | "bad_response"
  | "no_models"

export class TrueFoundryError extends Error {
  constructor(readonly code: TrueFoundryErrorCode, message: string, readonly status: number | null = null, readonly timedOut = false) {
    super(message)
    this.name = "TrueFoundryError"
  }
}

export const TRUEFOUNDRY_TOKEN_NAME_PREFIX = "openwork-"
export const TRUEFOUNDRY_TOKEN_LIFETIME_MS = 90 * 24 * 60 * 60 * 1000

const REQUEST_TIMEOUT_MS = 15_000
const CHAT_TYPES = new Set(["chat"])

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function readString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null
}

function isActiveUser(row: JsonRecord): boolean {
  return row.active === true || !Object.hasOwn(row, "active")
}

function readMessage(body: unknown): string | null {
  return isRecord(body) ? readString(body.message) ?? (isRecord(body.error) ? readString(body.error.message) : null) : null
}

function validUrl(raw: string): URL {
  let url: URL
  try { url = new URL(raw.trim()) } catch { throw new TrueFoundryError("invalid_url", "Enter your TrueFoundry address, for example https://acme.truefoundry.cloud.") }
  if (url.username || url.password || url.search || url.hash) {
    throw new TrueFoundryError("invalid_url", "The TrueFoundry address must not include credentials, a query string or a fragment.")
  }
  return url
}

function checkedBase(url: URL, label: string): string {
  const base = url.toString().replace(/\/+$/, "")
  try { validateInferenceUrl(base, { base: true }) } catch {
    throw new TrueFoundryError("invalid_url", `The TrueFoundry ${label} must use HTTPS and a public host, or an origin your operator has approved.`)
  }
  return base
}

export function normalizeTrueFoundryEndpoints(controlPlane: string, gateway?: string | null): TrueFoundryEndpoints {
  const root = validUrl(controlPlane)
  root.pathname = "/"
  const controlPlaneUrl = checkedBase(root, "address")
  let gatewayBaseUrl = `${controlPlaneUrl}/api/llm`
  if (gateway && gateway.trim()) {
    const url = validUrl(gateway)
    url.pathname = url.pathname.replace(/\/+$/, "").replace(/\/(?:chat\/completions|models)$/i, "") || "/"
    gatewayBaseUrl = checkedBase(url, "gateway address")
  }
  try { validateInferenceUrl(gatewayBaseUrl, { base: true }) } catch {
    throw new TrueFoundryError("invalid_url", "The TrueFoundry gateway address must use HTTPS and a public host, or an origin your operator has approved.")
  }
  return { controlPlaneUrl, gatewayBaseUrl }
}

const TOKEN_NAME_MAX = 36
const LEGACY_TOKEN_NAME = /^openwork-[0-9a-f]{12}$/

export function trueFoundryProviderTag(providerId: string): string {
  return createHash("sha256").update(providerId).digest("hex").slice(0, 4)
}

export function trueFoundryTokenName(input: { email: string; providerId: string }): string {
  const suffix = `${trueFoundryProviderTag(input.providerId)}${randomBytes(1).toString("hex")}`
  const room = TOKEN_NAME_MAX - TRUEFOUNDRY_TOKEN_NAME_PREFIX.length - suffix.length - 1
  const slug = input.email.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+/, "").slice(0, room).replace(/-+$/, "")
  return `${TRUEFOUNDRY_TOKEN_NAME_PREFIX}${slug ? `${slug}-` : ""}${suffix}`
}

export function isOpenWorkTrueFoundryToken(name: string, providerTag: string): boolean {
  return LEGACY_TOKEN_NAME.test(name) || name.startsWith(TRUEFOUNDRY_TOKEN_NAME_PREFIX) && new RegExp(`-${providerTag}[0-9a-f]{2}$`).test(name)
}

export function createTrueFoundryClient(endpoints: TrueFoundryEndpoints, fetchImpl: TrueFoundryFetch = createInferenceEgressFetch()) {
  type Options = { method?: "GET" | "POST" | "DELETE"; body?: JsonRecord; base?: "control" | "gateway"; signal?: AbortSignal }
  async function request(path: string, key: string, options: Options = {}): Promise<{ status: number; body: unknown }> {
    const base = options.base === "gateway" ? endpoints.gatewayBaseUrl : endpoints.controlPlaneUrl
    let response: Response
    const signal = options.signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    const unreachable = (timedOut: boolean) => new TrueFoundryError("unreachable", "OpenWork could not reach TrueFoundry. Check the address and that it accepts connections from OpenWork.", null, timedOut)
    try {
      signal.throwIfAborted()
      response = await fetchImpl(`${base}${path}`, {
        method: options.method ?? "GET",
        headers: { authorization: `Bearer ${key}`, accept: "application/json", ...(options.body ? { "content-type": "application/json" } : {}) },
        ...(options.body ? { body: JSON.stringify(options.body) } : {}),
        redirect: "error",
        signal,
      })
    } catch (error) {
      const timedOut = signal.aborted || (error instanceof DOMException && error.name === "TimeoutError")
      throw unreachable(timedOut)
    }
    let body: unknown = null
    const text = await response.text().catch(() => "")
    if (signal.aborted) throw unreachable(true)
    if (text) { try { body = JSON.parse(text) } catch { body = null } }
    return { status: response.status, body }
  }

  function fail(path: string, status: number, body: unknown): never {
    if (status === 401) throw new TrueFoundryError("unauthorized", "TrueFoundry rejected the key.", 401)
    if (status === 403) throw new TrueFoundryError("forbidden", "The TrueFoundry key is not allowed to do this.", 403)
    const detail = readMessage(body)
    throw new TrueFoundryError("bad_response", `TrueFoundry returned HTTP ${status} for ${path.split("?")[0]}${detail ? `: ${detail.slice(0, 200)}` : "."}`, status)
  }

  async function listChatModels(key: string): Promise<TrueFoundryListedModel[]> {
    const { status, body } = await request("/models", key, { base: "gateway" })
    if (status < 200 || status >= 300) fail("/models", status, body)
    if (!isRecord(body) || !Array.isArray(body.data)) throw new TrueFoundryError("bad_response", "TrueFoundry /models returned an unexpected shape.")
    const models = new Map<string, boolean>()
    for (const entry of body.data) {
      if (!isRecord(entry)) continue
      const id = readString(entry.id)
      const types = Array.isArray(entry.model_types) ? entry.model_types.flatMap((type) => readString(type) ?? []) : []
      if (id && (!types.length || types.some((type) => CHAT_TYPES.has(type)))) {
        const owner = readString(entry.owned_by)?.toLowerCase()
        models.set(id, owner === "virtual" || owner === "virtual-model" || models.get(id) === true)
      }
    }
    return [...models.keys()].sort().map((id) => ({ id, virtual: models.get(id) === true }))
  }

  async function listModels(key: string): Promise<string[]> {
    return (await listChatModels(key)).map(({ id }) => id)
  }

  async function listModelIntegrations(adminKey: string): Promise<ModelIntegrationDiscovery> {
    const path = "/api/svc/v1/provider-integrations?type=model&limit=1000"
    const index: ModelIntegrationIndex = new Map()
    const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    let offset = 0
    let total: number | undefined
    do {
      const pagePath = offset ? `${path}&offset=${offset}` : path
      let response: Awaited<ReturnType<typeof request>>
      try { response = await request(pagePath, adminKey, { signal }) } catch (error) {
        return { status: "unavailable", reason: error instanceof TrueFoundryError && error.timedOut ? "timeout" : "request_failed" }
      }
      if (signal.aborted) return { status: "unavailable", reason: "timeout" }
      const { status, body } = response
      if (status < 200 || status >= 300) return { status: "unavailable", reason: "http_error", httpStatus: status }
      if (!isRecord(body) || !Array.isArray(body.data)) return { status: "unavailable", reason: "invalid_response", httpStatus: status }
      if (offset === 0 && body.pagination == null) {
        indexModelIntegrations(index, body.data)
        return { status: "ok", index }
      }
      const page = body.pagination
      if (!isRecord(page) || typeof page.total !== "number" || !Number.isSafeInteger(page.total)
        || (page.offset != null && page.offset !== offset) || (total !== undefined && total !== page.total)) {
        return { status: "unavailable", reason: "invalid_pagination" }
      }
      total = page.total
      offset += body.data.length
      if (offset > total || (!body.data.length && offset < total)) return { status: "unavailable", reason: "incomplete_pagination" }
      indexModelIntegrations(index, body.data)
    } while (offset < total)
    return { status: "ok", index }
  }

  function requireAdminProbeSuccess(status: number) {
    if (status === 200) return
    if (status === 401) throw new TrueFoundryError("unauthorized", "TrueFoundry rejected the key.", 401)
    if (status === 403) throw new TrueFoundryError("not_admin", "This TrueFoundry key can't manage users. Use a virtual account token with the tenant admin role.", 403)
    if (status === 402) throw new TrueFoundryError("admin_check_unavailable", "TrueFoundry returned HTTP 402 while verifying the tenant admin key. Check your TrueFoundry plan and permissions, then try again.", 402)
    throw new TrueFoundryError("bad_response", `TrueFoundry returned HTTP ${status} while verifying the tenant admin key.`, status)
  }

  function unexpectedAdminProbeResponse(): never {
    throw new TrueFoundryError("bad_response", "TrueFoundry returned an unexpected response while verifying the tenant admin key.", 200)
  }

  async function requireAdmin(adminKey: string): Promise<void> {
    if (adminKey.startsWith("tfy_pat_")) {
      throw new TrueFoundryError("personal_token", "This is a personal access token. Use a TrueFoundry virtual account token with the tenant admin role.")
    }
    const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    let offset = 0
    let email: string | null = null
    for (let page = 0; page < 10; page++) {
      const users = await request(`/api/svc/v1/users?limit=100&offset=${offset}`, adminKey, { signal })
      requireAdminProbeSuccess(users.status)
      if (!isRecord(users.body) || !Array.isArray(users.body.data)) unexpectedAdminProbeResponse()
      if (!users.body.data.length) {
        const message = offset === 0
          ? "TrueFoundry returned no users. OpenWork needs an active TrueFoundry user to verify the tenant admin key."
          : "OpenWork needs an active TrueFoundry user to verify the tenant admin key. Check that the virtual account can list users, then try again."
        throw new TrueFoundryError("admin_check_unavailable", message, 200)
      }
      const user = users.body.data.filter(isRecord).find((row) => isActiveUser(row) && readString(row.id) && readString(row.email))
      email = readString(user?.email)
      if (email) break
      offset += users.body.data.length
    }
    if (!email) throw new TrueFoundryError("admin_check_unavailable", "OpenWork reached the TrueFoundry user page limit without finding an active user to verify the tenant admin key.", 200)
    const query = new URLSearchParams({ userEmail: email, limit: "1", offset: "0", nameSearchQuery: "openwork-admin-check" })
    const { status, body } = await request(`/api/svc/v1/personal-access-tokens/for-user?${query}`, adminKey, { signal })
    if (status === 404 || status === 405) throw new TrueFoundryError("admin_check_unavailable", "OpenWork couldn't verify the TrueFoundry tenant admin key. Check that your TrueFoundry version supports listing personal access tokens for another user and that the user still exists, then try again.", status)
    requireAdminProbeSuccess(status)
    if (!isRecord(body) || !Array.isArray(body.data) || !isRecord(body.pagination)
      || typeof body.pagination.total !== "number" || !Number.isSafeInteger(body.pagination.total) || body.pagination.total < 0) {
      unexpectedAdminProbeResponse()
    }
  }

  async function findUserByEmail(adminKey: string, email: string): Promise<TrueFoundryUser | null> {
    const wanted = email.trim().toLowerCase()
    const path = `/api/svc/v1/users?query=${encodeURIComponent(wanted)}&limit=100&offset=0`
    const { status, body } = await request(path, adminKey)
    if (status < 200 || status >= 300) fail(path, status, body)
    if (!isRecord(body) || !Array.isArray(body.data)) throw new TrueFoundryError("bad_response", "TrueFoundry /users returned an unexpected shape.")
    const match = body.data.filter(isRecord).find((row) => readString(row.email)?.toLowerCase() === wanted && readString(row.id))
    if (!match) return null
    return { id: readString(match.id) ?? "", email: readString(match.email) ?? wanted, active: isActiveUser(match) }
  }

  async function registerUser(adminKey: string, email: string): Promise<void> {
    const path = "/api/svc/v1/users/register"
    const { status, body } = await request(path, adminKey, { method: "POST", body: { email: email.trim(), sendInviteEmail: false, skipIfUserExists: true } })
    if (status >= 200 && status < 300) return
    if (status === 403) throw new TrueFoundryError("not_admin", "This TrueFoundry key can't add users. Use a virtual account token with the tenant admin role.", 403)
    if (status === 402 && /current plan supports adding \d+ users?\b/i.test(readMessage(body) ?? "")) {
      throw new TrueFoundryError("user_limit", "TrueFoundry has reached its user limit. Free a seat or upgrade your TrueFoundry plan, then sync again.", 402)
    }
    fail(path, status, body)
  }

  async function createUserToken(adminKey: string, input: { email: string; name: string; now?: Date }): Promise<string> {
    const path = "/api/svc/v1/personal-access-tokens/for-user"
    const base = { name: input.name, userEmail: input.email.trim() }
    const expirationDate = new Date((input.now ?? new Date()).getTime() + TRUEFOUNDRY_TOKEN_LIFETIME_MS).toISOString()
    let { status, body } = await request(path, adminKey, { method: "POST", body: { ...base, expirationDate } })
    if (status === 400 && /expir/i.test(readMessage(body) ?? "")) ({ status, body } = await request(path, adminKey, { method: "POST", body: base }))
    const token = isRecord(body) ? readString(body.token) : null
    if (status >= 200 && status < 300) {
      if (!token) throw new TrueFoundryError("bad_response", "TrueFoundry created no token.")
      return token
    }
    const message = readMessage(body) ?? ""
    if (status === 404) throw new TrueFoundryError("user_not_found", `No TrueFoundry user has the email ${input.email}.`, 404)
    if (status === 400 && /maximum number of personal access tokens/i.test(message)) {
      throw new TrueFoundryError("token_limit", "This person already has the most personal access tokens TrueFoundry allows. Delete one of theirs in TrueFoundry, then check again.", 400)
    }
    if (status === 403 || status === 400 && /personal access token/i.test(message)) {
      throw new TrueFoundryError("not_admin", "This TrueFoundry key can't create tokens for people. Use a virtual account token with the tenant admin role.", status)
    }
    fail(path, status, body)
  }

  async function listOwnTokens(token: string, nameQuery: string): Promise<Array<{ id: string; name: string; createdAt: string | null }> | null> {
    const path = `/api/svc/v1/personal-access-tokens?nameSearchQuery=${encodeURIComponent(nameQuery)}&limit=100&offset=0`
    const { status, body } = await request(path, token)
    if (status === 401) return null
    if (status < 200 || status >= 300) fail(path, status, body)
    const rows = isRecord(body) && Array.isArray(body.data) ? body.data.filter(isRecord) : []
    return rows.flatMap((row) => {
      const id = readString(row.id)
      const name = (isRecord(row.manifest) ? readString(row.manifest.name) : null) ?? readString(row.name)
      return id && name ? [{ id, name, createdAt: readString(row.createdAt) }] : []
    })
  }

  async function ownTokenId(token: string, name: string): Promise<string | null> {
    return (await listOwnTokens(token, name))?.find((row) => row.name === name)?.id ?? null
  }

  async function deleteOwnToken(token: string, tokenId: string): Promise<void> {
    const path = `/api/svc/v1/personal-access-tokens/${encodeURIComponent(tokenId)}`
    const { status, body } = await request(path, token, { method: "DELETE" })
    if (status >= 200 && status < 300 || status === 401 || status === 404) return
    fail(path, status, body)
  }

  async function revokeAllUserTokens(adminKey: string, email: string): Promise<void> {
    const path = "/api/svc/v1/personal-access-tokens/revoke/all"
    const { status, body } = await request(path, adminKey, { method: "DELETE", body: { email: email.trim() } })
    if (status >= 200 && status < 300) return
    if (status === 404) throw new TrueFoundryError("user_not_found", `No TrueFoundry user has the email ${email}.`, 404)
    if (status === 403) throw new TrueFoundryError("not_admin", "This TrueFoundry key can't revoke people's tokens. Use a virtual account token with the tenant admin role.", 403)
    fail(path, status, body)
  }

  return { listModels, listChatModels, listModelIntegrations, requireAdmin, findUserByEmail, registerUser, createUserToken, listOwnTokens, ownTokenId, deleteOwnToken, revokeAllUserTokens }
}

export type TrueFoundryClient = ReturnType<typeof createTrueFoundryClient>

const ROUTING_METADATA = new Set(["description", "name", "metadata", "tags"])
const ROUTING_TARGET_KEYS = new Set(["target", "weight", "tier", "priority", "fallback_candidate", "retry_config", "override_params", "headers_override"])
function hasOnlyRoutingKeys(value: JsonRecord, keys: readonly string[]) {
  return Object.keys(value).every((key) => keys.includes(key) || ROUTING_METADATA.has(key))
}

function isStickyRouting(value: unknown): boolean {
  return isRecord(value) && hasOnlyRoutingKeys(value, ["ttl_seconds", "session_identifiers"])
    && (value.ttl_seconds == null || (typeof value.ttl_seconds === "number" && Number.isFinite(value.ttl_seconds)))
    && (value.session_identifiers == null || (Array.isArray(value.session_identifiers)
      && value.session_identifiers.every((entry: unknown) => isRecord(entry) && hasOnlyRoutingKeys(entry, ["source", "key"])
        && readString(entry.source) && readString(entry.key))))
}

function isClassificationStrategy(value: unknown, allowFallback = true): boolean {
  if (!isRecord(value)) return false
  if (value.type === "heuristic") return hasOnlyRoutingKeys(value, ["type"])
  const setting = value.type === "custom" ? "url" : value.type === "llm-classifier" || value.type === "decision-classifier" ? "model" : null
  return setting !== null && hasOnlyRoutingKeys(value, ["type", setting, "fallback_strategy"])
    && (value[setting] == null || typeof value[setting] === "string")
    && (value.fallback_strategy == null || (allowFallback && isClassificationStrategy(value.fallback_strategy, false)))
}

function readVirtualRouteTargets(route: unknown): string[] {
  if (!isRecord(route) || !Array.isArray(route.load_balance_targets)) return []
  let optional: string | undefined
  switch (route.type) {
    case "weight-based-routing":
      optional = "sticky_routing"
      if (route.sticky_routing != null && !isStickyRouting(route.sticky_routing)) return []
      break
    case "complexity-based-routing":
      optional = "classification_strategy"
      if (route.classification_strategy != null && !isClassificationStrategy(route.classification_strategy)) return []
      break
    case "latency-based-routing":
    case "priority-based-routing":
      break
    default:
      return []
  }
  if (Object.keys(route).some((key) => key !== "type" && key !== "load_balance_targets" && key !== optional && !ROUTING_METADATA.has(key))) return []
  const targets = new Set<string>()
  for (const entry of route.load_balance_targets) {
    if (!isRecord(entry) || Object.keys(entry).some((key) => !ROUTING_TARGET_KEYS.has(key) && !ROUTING_METADATA.has(key))) return []
    for (const key of ["override_params", "headers_override"]) {
      const value = entry[key]
      if (value != null && (!isRecord(value) || Object.keys(value).length > 0)) return []
    }
    if (entry.retry_config != null && (!isRecord(entry.retry_config) || !hasOnlyRoutingKeys(entry.retry_config, ["attempts"])
      || (entry.retry_config.attempts != null && !Number.isSafeInteger(entry.retry_config.attempts)))) return []
    for (const key of ["weight", "priority"]) if (entry[key] != null && !Number.isFinite(entry[key])) return []
    if (entry.tier != null && typeof entry.tier !== "string") return []
    if (entry.fallback_candidate != null && typeof entry.fallback_candidate !== "boolean") return []
    const target = readString(entry.target)
    if (!target) return []
    targets.add(target)
  }
  return [...targets]
}

type ModelIntegration =
  | { kind: "virtual"; targets: readonly string[]; tariff?: "public" | "unsupported" }
  | { kind: "concrete"; model: TrueFoundryConcreteModel; ids: readonly string[] }
const integrationIdPrecedence = { alias: 0, accountName: 1, slug: 2 }
type ModelIntegrationIndex = Map<string, { precedence: number; integration: ModelIntegration | null; virtual: boolean }>

type ModelIntegrationDiscovery =
  | { status: "ok"; index: ModelIntegrationIndex }
  | { status: "unavailable"; reason: "timeout" | "request_failed" | "http_error" | "invalid_response" | "invalid_pagination" | "incomplete_pagination"; httpStatus?: number }

function providerType(value: unknown, namespace: string): string | null {
  const type = readString(value)
  return type?.startsWith(namespace) ? readString(type.slice(namespace.length)) : null
}

function indexModelIntegrations(index: ModelIntegrationIndex, rows: readonly unknown[]): void {
  for (const row of rows) {
    if (!isRecord(row) || !isRecord(row.manifest)) continue
    const manifest = row.manifest
    const accountManifest = isRecord(row.providerAccount) && isRecord(row.providerAccount.manifest) ? row.providerAccount.manifest : null
    const account = readString(accountManifest?.name)
    const accountProvider = providerType(accountManifest?.type, "provider-account/")
    const modelProvider = providerType(manifest.type, "integration/model/")
    const name = readString(manifest.name)
    const slug = readString(manifest.slug)
    const aliases = Array.isArray(manifest.alias) ? manifest.alias.flatMap((alias) => readString(alias) ?? []) : []
    const ids = new Map<string, number>(aliases.map((alias) => [alias, integrationIdPrecedence.alias]))
    if (account && name) ids.set(`${account}/${name}`, integrationIdPrecedence.accountName)
    if (slug) ids.set(slug, integrationIdPrecedence.slug)
    const azureProvider = [modelProvider, accountProvider].find(isTrueFoundryAzure) ?? (isTrueFoundryAzure(account) ? "azure" : null)
    const providerHint = azureProvider ?? modelProvider ?? accountProvider
    if (!providerHint || (!modelProvider && providerHint === "virtual-model")) continue
    const foundationModel = azureProvider ? readString(manifest.foundation_model) : null
    const manifestModelId = readString(manifest.model_id)
    const modelId = foundationModel ?? manifestModelId
    const integration: ModelIntegration = modelProvider === "virtual"
      ? { kind: "virtual", targets: readVirtualRouteTargets(manifest.routing_config),
        ...(manifest.cost == null ? {} : { tariff: isPublicTrueFoundryPricing(manifest.cost) ? "public" : "unsupported" }) }
      : { kind: "concrete", model: { modelId, account, providerHint, foundationModel, manifestModelId, manifestCost: manifest.cost }, ids: [...ids.keys()] }
    for (const [id, precedence] of ids) {
      const previous = index.get(id)
      if (previous && previous.precedence > precedence) continue
      const duplicate = previous?.precedence === precedence
      if (duplicate && previous.integration) console.warn("[truefoundry] Model integration discovery skipped", { reason: "duplicate_integration_id" })
      index.set(id, { precedence, integration: duplicate ? null : integration, virtual: integration.kind === "virtual" || (duplicate && previous.virtual) })
    }
  }
}

export type TrueFoundryCatalogDiscovery = { catalog: TrueFoundryModel[]; discoveryWarning: string | null }

export async function planTrueFoundryCatalog(
  client: Pick<TrueFoundryClient, "requireAdmin" | "listChatModels" | "listModelIntegrations">,
  adminKey: string,
  loadCatalog: () => Promise<readonly ModelsDevProvider[]>,
  previous: readonly TrueFoundryModel[] = [],
  now = Date.now,
): Promise<TrueFoundryCatalogDiscovery> {
  await client.requireAdmin(adminKey)
  const inventory = await client.listChatModels(adminKey)
  if (!inventory.length) throw new TrueFoundryError("no_models", "TrueFoundry lists no chat models for this key. Give the virtual account access to your models in TrueFoundry, then try again.")
  const [catalogResult, discovery] = await Promise.all([
    Promise.resolve().then(loadCatalog).then((providers) => ({ status: hasModelsDevPricing(providers) ? "ok" : "unavailable", providers }))
      .catch(() => ({ status: "unavailable", providers: [] })),
    client.listModelIntegrations(adminKey).catch((): ModelIntegrationDiscovery => ({ status: "unavailable", reason: "request_failed" })),
  ])
  const catalog = catalogResult.providers
  if (discovery.status === "unavailable") console.warn("[truefoundry] Model integration discovery unavailable", {
    reason: "discovery_unavailable", detail: discovery.reason, httpStatus: discovery.httpStatus,
  })
  const index: ModelIntegrationIndex = discovery.status === "ok" ? discovery.index : new Map()
  const virtualIds = new Set(inventory.filter(({ virtual }) => virtual).map(({ id }) => id))
  const cachedById = new Map(previous.map((model) => [model.id, model]))
  const privateSources = new Map<string, { pricingSource: TrueFoundryPrivateSource; aliases: Set<string> }>()
  function rememberPrivateIdentities(id: string, aliases: readonly string[], pricingSource: TrueFoundryPrivateSource) {
    const ids = new Set([id, ...aliases])
    for (const key of ids) {
      const prior = privateSources.get(key)
      privateSources.set(key, { pricingSource, aliases: new Set([...prior?.aliases ?? [], ...ids].filter((alias) => alias !== key)) })
    }
  }
  for (const { id, config } of previous) {
    const source = trueFoundryPrivateSource(config)
    const aliases = Array.isArray(config.pricingAliases) ? config.pricingAliases.filter((value): value is string => typeof value === "string") : []
    if (source) rememberPrivateIdentities(id, aliases, source)
    for (const target of trueFoundryPrivateTargetHistory(config)) rememberPrivateIdentities(target.target, target.aliases, target.pricingSource)
  }
  const verifiedAliases = (id: string, concrete: Extract<ModelIntegration, { kind: "concrete" }>) =>
    concrete.ids.filter((alias) => alias !== id && index.get(alias)?.integration === concrete && !virtualIds.has(alias))
  const verifiedPublicReplacement = (id: string) => {
    const concrete = index.get(id)?.integration
    return concrete?.kind === "concrete" && isPublicTrueFoundryPricing(concrete.model.manifestCost)
      && hasModelsDevPrice(matchTrueFoundryConcreteModel(id, catalog, concrete.model).match?.model.config.cost)
  }
  let nestedRoutes = 0
  let ambiguousRoutes = 0
  let unresolvedRoutes = 0
  const verifiedAt = now()
  const models = inventory.slice(0, 500).map(({ id, virtual }) => {
    const indexed = index.get(id)
    const integration = indexed?.integration
    const cached = cachedById.get(id)
    const knownVirtual = virtual || indexed?.virtual || (!indexed && cached && "pricingTargets" in cached.config)
    const azureAccount = isTrueFoundryAzure(splitTrueFoundryModelId(id).account)
    let config: JsonRecord
    const previousConfig = cached?.config
    const source = privateSources.get(id)
    const privateEvidence = source ? { pricingSource: source.pricingSource, ...(source.aliases.size ? { pricingAliases: [...source.aliases], pricingIdentities: [...source.aliases] } : {}) } : {}
    const unpricedDirect = () => previousConfig ? withoutTrueFoundryPricing(previousConfig)
      : trueFoundryModelConfig(id, azureAccount ? null : matchTrueFoundryModel(id, catalog), false)
    const priorLegacy = previousConfig?.legacyPricingEvidence
    const legacyCost = !knownVirtual && !source && previousConfig && (previousConfig.pricingProvenance == null || previousConfig.pricingProvenance === "legacy_corroborated")
      ? isRecord(priorLegacy) ? priorLegacy.cost : hasModelsDevPrice(previousConfig.cost) ? previousConfig.cost : undefined
      : undefined
    const legacyCorroboratable = !isRecord(priorLegacy) || priorLegacy.corroboratable === true
    const quarantine = (corroboratable = legacyCorroboratable) => legacyCost === undefined ? {}
      : { legacyPricingEvidence: { cost: legacyCost, corroboratable } }
    const unjoinedDirectConfig = () => {
      if (source) return { ...unpricedDirect(), ...privateEvidence }
      if (legacyCost !== undefined) {
        const match = legacyCorroboratable ? matchLegacyTrueFoundryCost(id, catalog, legacyCost) : null
        return match ? { ...trueFoundryModelConfig(id, match), pricingProvenance: "legacy_corroborated" }
          : { ...unpricedDirect(), ...quarantine() }
      }
      if (previousConfig?.pricingProvenance !== "integration") {
        const direct = matchTrueFoundryFirstPartyDirect(id, catalog)
        if (direct) return { ...trueFoundryModelConfig(id, direct), pricingProvenance: "first_party" }
      }
      return { ...unpricedDirect(), ...(previousConfig?.pricingProvenance ? { pricingProvenance: previousConfig.pricingProvenance } : {}) }
    }
    const routeTariff = integration?.kind === "virtual" ? integration.tariff : undefined
    const routePricingUnsupported = routeTariff === "unsupported" || (routeTariff !== "public" && previousConfig?.routePricingUnsupported === true)
    const unpricedVirtual = () => ({ ...(cached ? withoutTrueFoundryPricing(cached.config) : trueFoundryModelConfig(id, null)),
      pricingTargets: [], ...(routePricingUnsupported ? { routePricingUnsupported: true } : {}) })
    const publication = catalogResult.status === "ok" ? catalog : null
    if (discovery.status === "unavailable") {
      const saved = cached?.config
      if (cached && saved?.pricingProvenance === "integration" && !routePricingUnsupported && isFreshTrueFoundryPricing(saved.pricingVerifiedAt, verifiedAt)) {
        if (knownVirtual && Array.isArray(saved.pricingTargets) && !hasUncheckedTrueFoundryPrivateRoutePricing(saved)) {
          const pricingTargets: unknown[] = saved.pricingTargets.map((entry: unknown) => {
            if (!isRecord(entry) || entry.cost == null || canReuseTrueFoundryPublicPrice(entry, publication)) return entry
            const { pricingIdentity: _identity, ...target } = entry
            return { ...target, cost: null }
          })
          const { cost, ...withoutAggregate } = saved
          const uniform = cost != null && pricingTargets.length > 0 && pricingTargets.every((entry) => isRecord(entry) && isDeepStrictEqual(cost, entry.cost))
          return { ...cached, config: { ...withoutAggregate, ...(uniform ? { cost } : {}), pricingTargets, pricingDegraded: true } }
        }
        if (!knownVirtual && (saved.privatePricing != null || canReuseTrueFoundryPublicPrice(saved, publication))) {
          return { ...cached, config: { ...saved, pricingDegraded: true } }
        }
      }
      config = knownVirtual ? unpricedVirtual() : unjoinedDirectConfig()
    } else if (indexed && !integration) {
      config = knownVirtual ? unpricedVirtual() : { ...trueFoundryModelConfig(id, null), ...privateEvidence, ...quarantine(false) }
    } else if (knownVirtual) {
      const targets: TrueFoundryServingTarget[] = []
      const serving = integration?.kind === "virtual" ? integration.targets : []
      if (!serving.length) unresolvedRoutes++
      else if (serving.some((target) => virtualIds.has(target) || index.get(target)?.integration?.kind === "virtual")) nestedRoutes++
      else if (serving.some((target) => index.get(target)?.integration === null)) ambiguousRoutes++
      else for (const target of serving) {
        const concrete = index.get(target)?.integration
        if (concrete?.kind === "concrete") {
          targets.push({ target, integration: concrete.model, aliases: verifiedAliases(target, concrete), priorPrivateSource: privateSources.get(target)?.pricingSource })
        } else {
          const prior = privateSources.get(target)
          const aliases = [...prior?.aliases ?? []].filter((alias) => !verifiedPublicReplacement(alias))
          targets.push({ target, priorPrivateSource: prior?.pricingSource, aliases })
        }
      }
      config = trueFoundryVirtualModelConfig(id, targets, catalog, routePricingUnsupported)
      if (integration?.kind === "virtual" && !routePricingUnsupported) config.routeTariffCheckVersion = TRUEFOUNDRY_ROUTE_TARIFF_CHECK_VERSION
      if (cached) {
        const found = new Set(targets.map(({ target }) => target))
        const privateTargetHistory = trueFoundryPrivateTargetHistory(cached.config).filter(({ target }) => !found.has(target) && !verifiedPublicReplacement(target))
        if (privateTargetHistory.length) config.privateTargetHistory = privateTargetHistory
      }
      if (integration?.kind === "virtual" && Array.isArray(config.pricingTargets)
        && config.pricingTargets.some((target: unknown) => isRecord(target) && (target.cost != null || target.privatePricing != null))) config.pricingProvenance = "integration"
    } else {
      if (integration?.kind === "concrete") {
        const pricing = cached?.config.pricingIdentity
        if (catalogResult.status === "unavailable" && cached?.config.pricingProvenance === "integration" && hasModelsDevPrice(cached.config.cost)
          && isFreshTrueFoundryPricing(cached.config.pricingVerifiedAt, verifiedAt) && isPublicTrueFoundryPricing(integration.model.manifestCost)
          && canReuseTrueFoundryPublicPrice(cached.config, null) && isRecord(pricing) && typeof integration.model.modelId === "string"
          && pricing.nativeId === integration.model.modelId && pricing.hint === integration.model.providerHint && pricing.account === integration.model.account
          && pricing.foundationModel === integration.model.foundationModel && pricing.manifestModelId === integration.model.manifestModelId) {
          return { ...cached, config: { ...cached.config, pricingDegraded: true } }
        }
        config = trueFoundryIntegratedModelConfig(id, catalog, integration.model, verifiedAliases(id, integration))
        if (config.cost != null || config.privatePricing != null) config.pricingProvenance = "integration"
        else {
          if (catalogResult.status === "unavailable" && cached) config = { ...config, ...withoutTrueFoundryPricing(cached.config) }
          if (!config.pricingSource && source) config = { ...config, ...privateEvidence }
          if (!config.pricingSource && legacyCost !== undefined) {
            const { account, model } = splitTrueFoundryModelId(id)
            const sameIdentity = account !== null && account === integration.model.account && !azureAccount
              && model === integration.model.modelId && integration.model.providerHint !== null
              && exactTrueFoundryProviderIds(account).length === 1
              && isDeepStrictEqual(exactTrueFoundryProviderIds(account), exactTrueFoundryProviderIds(integration.model.providerHint))
            config = { ...config, ...quarantine(legacyCorroboratable && sameIdentity) }
          }
          if (previousConfig?.pricingProvenance === "integration") config.pricingProvenance = "integration"
        }
      } else config = unjoinedDirectConfig()
    }
    if (config.pricingProvenance === "integration" && (knownVirtual || config.cost != null || config.privatePricing != null)) config.pricingVerifiedAt = verifiedAt
    return { id, name: typeof config.name === "string" ? config.name : id, config }
  })
  if (nestedRoutes) console.warn("[truefoundry] Virtual route discovery skipped", { reason: "virtual_target", count: nestedRoutes })
  if (ambiguousRoutes) console.warn("[truefoundry] Virtual route discovery skipped", { reason: "ambiguous_target", count: ambiguousRoutes })
  if (unresolvedRoutes) console.warn("[truefoundry] Virtual route discovery skipped", { reason: "missing_or_unsupported_targets", count: unresolvedRoutes })
  const warnings: string[] = []
  const unsupportedRoutes = models.filter(({ config }) => config.routePricingUnsupported === true).length
  if (unsupportedRoutes) warnings.push(`${unsupportedRoutes} ${unsupportedRoutes === 1 ? "virtual route has an unsupported private tariff" : "virtual routes have unsupported private tariffs"}. OpenWork won't substitute target prices.`)
  if (catalogResult.status === "unavailable") {
    warnings.push("Public model pricing could not be refreshed. Previously verified rates may be used for up to one day after verification.")
  }
  if (discovery.status === "unavailable") {
    const detail = discovery.reason === "http_error" && discovery.httpStatus !== undefined ? ` (HTTP ${discovery.httpStatus})` : ""
    warnings.push(discovery.httpStatus === 403
      ? "TrueFoundry denied model integration reads (403). Ask your tenant admin to restore read access for this virtual account, then click Sync."
      : discovery.reason === "timeout"
        ? "TrueFoundry model integration discovery timed out. Try Sync again."
        : `TrueFoundry model integration discovery unavailable${detail}. Try Sync again.`)
  } else {
    const unjoined = models.filter(({ id }) => !index.has(id))
    const unpriced = unjoined.filter((model) => !hasTrueFoundryUpfrontPrice(model)).length
    const incomplete = unpriced ? ` ${unpriced} ${unpriced === 1 ? "model has" : "models have"} no verified upfront price.` : ""
    if (unjoined.length) warnings.push(`${unjoined.length} ${unjoined.length === 1 ? "model was" : "models were"} not found in TrueFoundry's integration list.${incomplete}`)
    const unpricedRoutes = models.filter((model) => index.get(model.id)?.virtual && !hasTrueFoundryUpfrontPrice(model)).length
    if (unpricedRoutes) warnings.push(`${unpricedRoutes} ${unpricedRoutes === 1 ? "joined virtual route has" : "joined virtual routes have"} no verified upfront price. Check for unsupported routing settings, missing targets or different target prices.`)
  }
  return { catalog: models, discoveryWarning: warnings.join(" ") || null }
}
