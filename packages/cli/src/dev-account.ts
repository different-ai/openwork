import type { GATEWAY_REQUEST_MODEL_HEADER } from "@openwork/types/den/gateway"
import { authHeaders } from "./api.ts"
import { DEFAULT_API_URL, readStore, resolveSession, type Session } from "./config.ts"
import type { Context } from "./context.ts"
import { CliError, type Io } from "./io.ts"
import { field, isRecord, items, text } from "./json.ts"

export type DevModel = {
  provider: string
  model: string
  name: string
  providerName: string
  npm: string
  context?: number
  output?: number
}

export type DevAccount = {
  userId: string
  memberId: string
  organizationId: string
  models: DevModel[]
  readonly revoked: AbortSignal
  verify(signal?: AbortSignal): Promise<void>
  confirmMember(signal?: AbortSignal): Promise<void>
  assertCurrent(): void
  request(model: DevModel, suffix: string, body: string, signal: AbortSignal): Promise<Response>
}

const denOrigins = new Set([DEFAULT_API_URL, "https://api.app.openworklabs.com"])
const gatewayOrigins = ["https://models.openworklabs.com", "https://gateway.openworklabs.com", "https://inference.openworklabs.com"]
const supported = new Set(["@ai-sdk/openai", "@ai-sdk/openai-compatible", "@ai-sdk/anthropic", "@ai-sdk/google"])
const inventoryPath = "/v1/inference-providers?scope=usable&provision=false"
const modelHeader: typeof GATEWAY_REQUEST_MODEL_HEADER = "x-openwork-gateway-request-model"
const failure = (status: number, code: string, message: string) => Object.assign(new CliError(code, message), { status })
const accountChanged = () => failure(403, "dev_account_changed", "The current profile or organization membership changed. Restart the preview.")
const accessChanged = () => failure(403, "dev_model_unavailable", "This Gateway model is unavailable. Check your grants and restart the preview.")
const gatewayFailure = () => failure(502, "dev_gateway_failed", "OpenWork Gateway did not return a usable response.")

function currentProfile(context: Context) {
  let session: Session
  try {
    session = resolveSession(context.io, context.flags)
  } catch (error) {
    if (error instanceof CliError && error.code === "sign_in_expired") throw failure(401, error.code, "Run `openwork auth login` to renew your sign-in.")
    throw failure(401, "not_signed_in", "Run `openwork auth login` and select a current CLI profile.")
  }
  if (session.source !== "profile" || !session.profile) {
    throw new CliError("dev_profile_required", "Use a signed-in CLI profile for --account current. Unset OPENWORK_API_KEY and OPENWORK_API_TOKEN.")
  }
  if (!denOrigins.has(session.baseUrl)) {
    throw new CliError("dev_account_origin", "The current account preview supports hosted OpenWork sign-ins only.")
  }
  const store = readStore(context.io)
  const saved = store.profiles[session.profile]
  if (!saved || saved.accessToken !== session.auth.value || saved.baseUrl !== session.baseUrl || saved.orgId !== session.orgId) throw accountChanged()
  return { session, userId: saved.user.id, active: store.active }
}

async function den(io: Io, session: Session, path: string, signal?: AbortSignal): Promise<unknown> {
  signal?.throwIfAborted()
  const timeout = AbortSignal.timeout(15_000)
  const unavailable = (): never => {
    signal?.throwIfAborted()
    throw failure(502, "dev_account_failed", "Could not verify the current account with OpenWork.")
  }
  const response = await io.fetch(session.baseUrl + path, {
    method: "GET", headers: { ...authHeaders(session), origin: session.baseUrl, accept: "application/json" },
    cache: "no-store", redirect: "error", signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  }).catch(unavailable)
  if (!response.ok || response.redirected || signal?.aborted) {
    void response.body?.cancel().catch(() => {})
    signal?.throwIfAborted()
    if (response.status === 401) throw failure(401, "not_signed_in", "Run `openwork auth login` to renew your sign-in.")
    if (response.status === 403) throw failure(403, "dev_account_forbidden", "OpenWork denied access. Check your organization membership and grants.")
    if (response.status === 429) throw failure(429, "dev_account_rate_limited", "OpenWork rate limit reached. Try again later.")
    unavailable()
  }
  const data: unknown = await response.json().catch(unavailable)
  signal?.throwIfAborted()
  return data
}

function requireModules(details: unknown) {
  const features = field(details, "features")
  const enabled = isRecord(features) && Object.hasOwn(features, "openworkModules") ? features.openworkModules : undefined
  if (enabled === false) throw failure(403, "dev_modules_disabled", "OpenWork Modules is disabled for this member. Use --once for offline review.")
  if (enabled !== true) throw failure(503, "dev_modules_unverified", "Could not verify OpenWork Modules access. Retry or use --once for offline review.")
}

async function verifyMember(context: Context, profile: ReturnType<typeof currentProfile>, signal?: AbortSignal, expectedMember?: string) {
  const session = { ...profile.session, orgId: null }
  const membershipsSession = profile.session.requestedOrg ? session : profile.session
  const [me, memberships] = await Promise.all([
    den(context.io, session, "/v1/me", signal),
    den(context.io, membershipsSession, "/v1/me/orgs", signal),
  ])
  if (text(field(me, "user"), "id") !== profile.userId) throw accountChanged()
  const requested = session.requestedOrg
  const preferred = profile.session.orgId ?? text(memberships, "activeOrgId")
  const matching = items(memberships, "orgs").filter(org => requested
    ? text(org, "id") === requested || text(org, "slug") === requested
    : text(org, "id") === preferred)
  const orgId = text(matching[0], "id")
  if (matching.length !== 1 || !orgId) throw accountChanged()
  const scoped = { ...session, orgId }
  const details = await den(context.io, scoped, "/v1/org?view=settings", signal)
  const member = field(details, "currentMember")
  const memberId = text(member, "id")
  if (!memberId || text(member, "userId") !== profile.userId || text(field(details, "organization"), "id") !== orgId) throw accountChanged()
  if (["membershipId", "orgMemberId"].some(key => text(matching[0], key) && text(matching[0], key) !== memberId)) throw accountChanged()
  if (expectedMember && memberId !== expectedMember) throw accountChanged()
  requireModules(details)
  return { scoped, memberId }
}

type Route = { model: DevModel; base: string }

function label(value: string, fallback: string, token: string) {
  return value.trim() && value.length <= 240 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value) && !value.includes(token) && !value.includes("ow_gw_")
    ? value.trim() : fallback
}

function limit(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 100_000_000 ? value : undefined
}

function routes(row: unknown, token: string): Route[] {
  const provider = text(row, "id")
  const config = field(row, "providerConfig")
  const adapter = text(config, "npm")
  const npm = adapter === "@openrouter/ai-sdk-provider" ? "@ai-sdk/openai-compatible" : adapter
  if (!/^ipr_[a-z0-9]{1,128}$/.test(provider) || field(row, "source") !== "openwork_gateway" ||
      field(row, "status") !== "active" || field(row, "credentialStatus") !== "ready" || !supported.has(npm)) return []
  const urls = [field(config, "api"), field(field(config, "options"), "baseURL")].filter(value => value !== undefined)
  const base = gatewayOrigins.map(origin => `${origin}/api/v1/providers/${provider}`)
    .find(path => urls.length > 0 && urls.every(url => url === path || url === `${path}/`))
  if (!base) return []
  const providerName = label(text(row, "name"), provider, token)
  return items(row, "models").flatMap(entry => {
    const model = text(entry, "id")
    const settings = field(entry, "config")
    const modalities = field(field(settings, "modalities"), "output")
    if (!/^gwm_[a-z0-9_]{1,160}$/.test(model) || field(settings, "status") === "deprecated" ||
        (modalities !== undefined && (!Array.isArray(modalities) || !modalities.includes("text")))) return []
    const name = label(text(entry, "name"), model, token)
    const context = limit(field(field(settings, "limit"), "context"))
    const output = limit(field(field(settings, "limit"), "output"))
    return [{ base, model: { provider, model, name, providerName, npm, ...(context && { context }), ...(output && { output }) } }]
  })
}

function matches(route: Route, candidate: DevModel) {
  return route.model.provider === candidate.provider && route.model.model === candidate.model && route.model.npm === candidate.npm
}

function payload(model: DevModel, suffix: string, body: string) {
  const google = model.npm === "@ai-sdk/google"
  const allowed = google
    ? [`/models/${model.model}:generateContent`, `/models/${model.model}:streamGenerateContent?alt=sse`]
    : model.npm === "@ai-sdk/anthropic" ? ["/messages"]
    : model.npm === "@ai-sdk/openai" ? ["/responses"] : ["/chat/completions"]
  const invalid = () => new CliError("dev_model_request", "The request must target the selected Gateway model and protocol.")
  if (!allowed.includes(suffix)) throw invalid()
  let data: unknown
  try { data = JSON.parse(body) } catch { throw invalid() }
  if (!isRecord(data) || (google ? "model" in data : data.model !== model.model)) throw invalid()
  return JSON.stringify(data)
}

function safeLength(bytes: Buffer, secrets: Buffer[]) {
  let length = bytes.length
  for (const secret of secrets) {
    const first = secret.readUInt8(0)
    if (bytes.includes(secret)) throw gatewayFailure()
    for (let start = bytes.indexOf(first, Math.max(0, bytes.length - secret.length + 1)); start >= 0 && start < length; start = bytes.indexOf(first, start + 1)) {
      if (bytes.subarray(start).equals(secret.subarray(0, bytes.length - start))) { length = start; break }
    }
  }
  return length
}

function guardedBody(body: NonNullable<Response["body"]>, secrets: string[], signal: AbortSignal, current: () => boolean) {
  const reader = body.getReader()
  const needles = secrets.map(secret => Buffer.from(secret))
  let held = Buffer.alloc(0)
  let stopped = false
  let abort: () => void
  function stop() {
    if (stopped) return
    stopped = true
    signal.removeEventListener("abort", abort)
    void reader.cancel().catch(() => {})
    reader.releaseLock()
  }
  return new ReadableStream<Uint8Array>({
    start(controller) {
      abort = () => { controller.error(signal.reason); stop() }
      signal.addEventListener("abort", abort, { once: true })
    },
    async pull(controller) {
      try {
        while (!stopped) {
          const { value, done } = await reader.read()
          if (stopped) return
          if (!current()) {
            controller.error(accountChanged())
            stop()
            return
          }
          if (done) {
            if (held.length) controller.enqueue(held)
            controller.close()
            stop()
            return
          }
          const bytes = held.length ? Buffer.concat([held, value]) : Buffer.from(value)
          const length = safeLength(bytes, needles)
          held = bytes.subarray(length)
          if (length) { controller.enqueue(bytes.subarray(0, length)); return }
        }
      } catch {
        if (!stopped) controller.error(gatewayFailure())
        stop()
      }
    },
    cancel: stop,
  }, { highWaterMark: 0 })
}

async function post(io: Io, route: Route, suffix: string, body: string, signal: AbortSignal, key: string, token: string, current: () => boolean) {
  const headers = new Headers({ "content-type": "application/json", [modelHeader]: route.model.model })
  if (route.model.npm === "@ai-sdk/anthropic") {
    headers.set("x-api-key", key)
    headers.set("anthropic-version", "2023-06-01")
  } else if (route.model.npm === "@ai-sdk/google") headers.set("x-goog-api-key", key)
  else headers.set("authorization", `Bearer ${key}`)
  signal.throwIfAborted()
  const response = await io.fetch(route.base + suffix, { method: "POST", body, headers, signal, cache: "no-store", redirect: "error" })
    .catch(() => { signal.throwIfAborted(); throw gatewayFailure() })
  const status = response.status
  const stillCurrent = current()
  if (!response.ok || response.redirected || signal.aborted || !stillCurrent) {
    void response.body?.cancel().catch(() => {})
    signal.throwIfAborted()
    if (!stillCurrent) throw accountChanged()
    if (response.redirected || status < 400) throw gatewayFailure()
    return new Response(null, { status })
  }
  const mediaType = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase()
  if (!response.body || (mediaType !== "application/json" && mediaType !== "text/event-stream")) {
    void response.body?.cancel().catch(() => {})
    throw gatewayFailure()
  }
  const guarded = guardedBody(response.body, [token, key], signal, current)
  return new Response(guarded, { status, headers: { "content-type": mediaType, "cache-control": "no-store" } })
}

export async function openDevAccount(context: Context): Promise<DevAccount> {
  const profile = currentProfile(context)
  const { session, userId } = profile
  const token = session.auth.value
  const access = new AbortController()
  const revoked = access.signal
  function assertCurrent() {
    revoked.throwIfAborted()
    const now = currentProfile(context)
    if (now.active !== profile.active || now.userId !== userId || now.session.profile !== session.profile ||
        now.session.orgId !== session.orgId || now.session.requestedOrg !== session.requestedOrg ||
        now.session.baseUrl !== session.baseUrl || now.session.auth.value !== token) throw accountChanged()
  }
  function current() {
    try { assertCurrent(); return true } catch { return false }
  }
  const { scoped, memberId } = await verifyMember(context, profile)
  const organizationId = scoped.orgId
  async function inventory(signal?: AbortSignal) {
    assertCurrent()
    const data = await den(context.io, scoped, inventoryPath, signal)
    return items(data, "inferenceProviders").flatMap(provider => routes(provider, token))
  }
  const initial = await inventory()
  assertCurrent()
  if (!initial.length) throw new CliError("dev_models_empty", "No supported text models are available. Check your Gateway grants with `openwork models check`.")

  async function checkAccess(signal: AbortSignal | undefined, check: () => Promise<void>) {
    signal?.throwIfAborted()
    try {
      assertCurrent()
      await check()
      assertCurrent()
    } catch (error) {
      if (!signal?.aborted) access.abort(error)
      throw error
    }
  }
  const inFlight = new Map<AbortSignal | undefined, Promise<void>>()
  async function verify(signal?: AbortSignal) {
    const pending = inFlight.get(signal)
    if (pending) return pending
    const task = checkAccess(signal, async () => {
      const member = await verifyMember(context, profile, signal, memberId)
      if (member.scoped.orgId !== organizationId) throw accountChanged()
    }).finally(() => inFlight.delete(signal))
    inFlight.set(signal, task)
    return task
  }
  function confirmMember(signal?: AbortSignal) {
    return checkAccess(signal, async () => {
      const details = await den(context.io, scoped, "/v1/org?view=settings", signal)
      const member = field(details, "currentMember")
      if (text(field(details, "organization"), "id") !== organizationId ||
          text(member, "userId") !== userId || text(member, "id") !== memberId) throw accountChanged()
      requireModules(details)
    })
  }
  return {
    userId, memberId, organizationId, models: initial.map(route => ({ ...route.model })), revoked, verify, confirmMember, assertCurrent,
    async request(candidate, suffix, body, caller) {
      const signal = AbortSignal.any([caller, revoked])
      signal.throwIfAborted()
      const original = initial.find(route => matches(route, candidate))
      if (!original) throw accessChanged()
      const data = payload(original.model, suffix, body)
      await verify(signal)
      const granted = (route: Route) => matches(route, original.model) && route.base === original.base
      if (!(await inventory(signal)).some(granted)) throw accessChanged()
      assertCurrent()
      const connection = await den(context.io, scoped, `/v1/inference-providers/${original.model.provider}/connect`, signal)
      const provider = field(connection, "inferenceProvider")
      const key = text(provider, "apiKey")
      if (!routes(provider, token).some(granted) || !/^ow_gw_[A-Za-z0-9_-]+$/.test(key)) throw accessChanged()
      await confirmMember(signal)
      const response = await post(context.io, original, suffix, data, signal, key, token, current)
      if (response.ok) {
        try { await confirmMember(signal) }
        catch (error) {
          void response.body?.cancel().catch(() => {})
          throw error
        }
      }
      return response
    },
  }
}
