// A provider the Gateway cannot reach is answered to the caller in plain words,
// recorded in the request log, and never reported to Sentry as a Gateway error.
import assert from "node:assert/strict"
import { request as httpRequest } from "node:http"
import { test } from "node:test"
import { setImmediate } from "node:timers/promises"
import { Hono } from "hono"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { GatewayUsageError } from "@openwork-ee/den-db/gateway-usage-limits"
import type { GatewayRouteDependencies } from "../src/gateway.js"
import type { GatewayAccessRow } from "../src/provider-access.js"
import type { GatewayCredential, GatewayProvider } from "../src/provider-credentials.js"
import type { GatewayRequestLogRow } from "../src/request-log.js"
import type { InferenceHandledErrorReport } from "../src/inference-reporting.js"
import type { InferenceAuthVariables } from "../src/middleware/inference-auth.js"
import type { OrganizationVariables } from "../src/middleware/org-context.js"

// env.ts validates at import; nothing here touches a database.
process.env.DATABASE_URL ??= "mysql://fixture:fixture@127.0.0.1:1/fixture"
process.env.DEN_DB_ENCRYPTION_KEY ??= "fixture-encryption-key-0000000000000000"
const { registerGatewayRoutes, gatewayPathPrefix } = await import("../src/gateway.js")
const { createProviderCatalog } = await import("@openwork-ee/gateway-catalog")
const { describeUpstreamFetchFailure } = await import("../src/relay.js")
const { serveGatewayHttp } = await import("../src/http-server.js")
const { describeOutcome, requestOutcome } = await import("../src/request-outcome.js")
const { gatewayUsageWrites } = await import("../src/usage-write-queue.js")

const organizationId = createDenTypeId("organization")
const orgMembershipId = createDenTypeId("member")
const gatewayKeyId = createDenTypeId("gatewayKey")
const providerId = createDenTypeId("inferenceProvider")
const now = new Date("2026-11-16T12:00:00Z")

const provider: GatewayProvider = {
  id: providerId,
  organization_id: organizationId,
  provider_id: "openwork-custom",
  provider_config: { id: "openwork-custom", name: "Acme AI", npm: "@ai-sdk/openai-compatible", env: ["OPENWORK_CUSTOM_API_KEY"] },
  settings: { upstreamBaseUrl: "https://api.acme.example/v1" },
  status: "active",
}

function accessRow(): GatewayAccessRow {
  const groupId = createDenTypeId("gatewayModelGroup")
  const setId = createDenTypeId("gatewayCredentialSet")
  return {
    grant: { id: createDenTypeId("inferenceProviderAccess"), gateway_provider_id: providerId, model_group_id: groupId, credential_set_id: setId, audience_key: "organization", org_membership_id: null, team_id: null, created_at: now },
    group: { id: groupId, gateway_provider_id: providerId, name: "Default", description: null, status: "active", created_at: now, updated_at: now },
    credentialSet: { id: setId, gateway_provider_id: providerId, created_by_org_membership_id: null, name: "Organization key", credential_mode: "org", oauth_client_id: null, oauth_client_secret: null, oauth_tenant_id: null, aws_sso: null, status: "active", created_at: now, updated_at: now },
    model: { id: createDenTypeId("inferenceProviderModel"), gateway_provider_id: providerId, model_id: "acme-large", name: "Acme Large", created_at: now, model_config: { id: "acme-large", name: "Acme Large" } },
  }
}

const credential: GatewayCredential = { id: createDenTypeId("inferenceProviderCredential"), kind: "api_key", secret: "sk-custom-fixture-0000000", expires_at: null, status: "active" }

function fetchFailed(code: string) {
  return new TypeError("fetch failed", { cause: Object.assign(new Error("socket"), { code }) })
}

function createGatewayTestApp(overrides: Partial<GatewayRouteDependencies> = {}) {
  const reported: InferenceHandledErrorReport[] = []
  const updated = Promise.withResolvers<GatewayRequestLogRow>()
  const row = accessRow()
  const api = new Hono<{ Variables: InferenceAuthVariables & OrganizationVariables }>()
  api.use("*", async (c, next) => {
    c.set("inference", { kind: "gateway", organizationId, orgMembershipId, keySource: "member", gatewayKeyId })
    c.set("openworkRequestId", "owr_fixture")
    c.set("organization", { id: organizationId, metadata: null })
    await next()
  })
  registerGatewayRoutes(api, {
    fetch: async () => { throw fetchFailed("ECONNRESET") },
    insertRequestLog: async () => {},
    updateRequestLog: async (log) => { updated.resolve(log); return true },
    reporter: { request: () => {}, handledError: (report) => { reported.push(report) } },
    checkUsage: async () => null,
    loadGatewayProvider: async () => provider,
    loadGatewayAccess: async () => [row],
    loadProviderCredential: async () => credential,
    catalog: createProviderCatalog({}),
    now: () => now,
    ...overrides,
  })
  return { api, reported, updated: updated.promise }
}

const path = `${gatewayPathPrefix}/${providerId}/chat/completions`

function chatRequest(init?: RequestInit) {
  return new Request(`http://localhost${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "acme-large", messages: [] }),
    ...init,
  })
}

test("an unreachable provider is answered in plain words and not reported as a Gateway error", async () => {
  const { api, reported, updated } = createGatewayTestApp()
  const response = await api.request(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "acme-large", messages: [{ role: "user", content: "hi" }] }),
  })

  assert.equal(response.status, 502)
  assert.equal(response.headers.get("x-openwork-request-id"), "owr_fixture")
  const body: unknown = await response.json()
  const error: unknown = typeof body === "object" && body !== null ? Reflect.get(body, "error") : undefined
  assert.ok(typeof error === "object" && error !== null)
  assert.equal(Reflect.get(error, "code"), "upstream_unreachable")
  assert.equal(Reflect.get(error, "message"), "Couldn't reach the model provider at api.acme.example: the connection was dropped. Your work is preserved; try again in a moment.")
  assert.deepEqual(reported, [])
  const finished = await updated
  assert.equal(finished?.outcome, "upstream_unreachable")
  assert.equal(finished?.error_code, "upstream_unreachable")
})

test("a client disconnect while uploading does not reach the provider or enter usage accounting", { timeout: 5000 }, async () => {
  const accessed = Promise.withResolvers<void>()
  const handled = Promise.withResolvers<{ request: Request; response: Response }>()
  const listening = Promise.withResolvers<number>()
  const effects: string[] = []
  const row = accessRow()
  const { api, reported } = createGatewayTestApp({
    loadGatewayAccess: async () => { accessed.resolve(); return [row] },
    fetch: async () => { effects.push("fetch"); throw fetchFailed("ECONNRESET") },
    checkUsage: async () => { effects.push("admit"); return null },
    insertRequestLog: (log, options) => {
      effects.push("insert")
      return gatewayUsageWrites.start(log.org_membership_id, log.openwork_request_id, async () => {}, options?.signal)
    },
    updateRequestLog: async () => { effects.push("update"); return true },
  })
  const server = serveGatewayHttp({ hostname: "127.0.0.1", port: 0, fetch: async (request) => {
    const response = await api.fetch(request)
    handled.resolve({ request, response })
    return response
  } }, (info) => listening.resolve(info.port))
  const client = httpRequest(`http://127.0.0.1:${await listening.promise}${path}`, {
    method: "POST", headers: { "content-type": "application/json", "content-length": "100" },
  })
  client.on("error", () => {})
  try {
    client.write('{"model":')
    await accessed.promise
    await setImmediate()
    client.destroy()
    const { request, response } = await handled.promise
    await setImmediate()
    assert.equal(request.signal.aborted, true)
    assert.equal(response.status, 502)
    assert.deepEqual(describeOutcome(requestOutcome(request), response.status), {
      final_outcome: "client_aborted", reason: "client_disconnected", responsible: "user_action",
    })
    assert.equal(requestOutcome(request).errorCode, "request_cancelled")
    assert.equal(response.headers.get("x-openwork-request-id"), "owr_fixture")
    assert.deepEqual(effects, [])
    assert.deepEqual(reported, [])
  } finally {
    client.destroy()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

test("a body stream failure without client cancellation remains observable and logged", { timeout: 5000 }, async () => {
  const { api, reported, updated } = createGatewayTestApp()
  const init = {
    body: new ReadableStream<Uint8Array>({ pull(controller) { controller.error(new Error("body read failed")) } }),
    duplex: "half",
  }
  const response = await api.fetch(chatRequest(init))
  assert.equal(response.status, 400)
  assert.deepEqual(reported.map(({ reason }) => reason), ["request_body_failed"])
  const finished = await updated
  assert.equal(finished.outcome, "rejected")
  assert.equal(finished.error_code, "request_body_failed")
})

test("cancellation during a request-log start is not an accounting failure", { timeout: 5000 }, async () => {
  const abort = new AbortController()
  const effects: string[] = []
  const { api, reported } = createGatewayTestApp({
    checkUsage: async () => { effects.push("admit"); return null },
    insertRequestLog: async (_, options) => {
      effects.push("insert")
      abort.abort()
      options?.signal?.throwIfAborted()
    },
    updateRequestLog: async () => { effects.push("update"); return true },
    fetch: async () => { effects.push("fetch"); throw fetchFailed("ECONNRESET") },
  })
  const request = chatRequest({ signal: abort.signal })
  const response = await api.fetch(request)
  assert.equal(response.status, 502)
  assert.equal(requestOutcome(request).outcome, "client_aborted")
  assert.equal(requestOutcome(request).errorCode, "request_cancelled")
  assert.deepEqual(reported, [])
  assert.deepEqual(effects, ["admit", "insert"])
})

test("a committed request-log start is finalized after a client disconnect before dispatch", { timeout: 5000 }, async () => {
  const abort = new AbortController()
  const effects: string[] = []
  const { api, reported, updated } = createGatewayTestApp({
    insertRequestLog: async () => { effects.push("insert"); abort.abort() },
    fetch: async () => { effects.push("fetch"); throw fetchFailed("ECONNRESET") },
  })
  const response = await api.fetch(chatRequest({ signal: abort.signal }))
  assert.equal(response.status, 502)
  const finished = await updated
  assert.equal(finished.outcome, "client_aborted")
  assert.equal(finished.error_code, "request_cancelled")
  assert.deepEqual(effects, ["insert"])
  assert.deepEqual(reported, [])
})

test("a genuine request-log start failure stays observable and blocks dispatch even when the client also disconnects", { timeout: 5000 }, async () => {
  const abort = new AbortController()
  const effects: string[] = []
  const { api, reported } = createGatewayTestApp({
    insertRequestLog: async () => {
      effects.push("insert")
      abort.abort()
      throw new GatewayUsageError("tracking_scope", 409, "Tracking row belongs to another organization.")
    },
    updateRequestLog: async () => { effects.push("update"); return true },
    fetch: async () => { effects.push("fetch"); throw fetchFailed("ECONNRESET") },
  })
  const response = await api.fetch(chatRequest({ signal: abort.signal }))
  assert.equal(response.status, 503)
  assert.deepEqual(reported.map(({ reason }) => reason), ["request_log_insert_failed", "request_log_unavailable"])
  assert.deepEqual(effects, ["insert"])
})

test("fetch failures are described by what happened", () => {
  const target = "the model provider"
  assert.deepEqual(describeUpstreamFetchFailure(fetchFailed("ENOTFOUND"), { clientAborted: false, timedOut: false, target }), {
    outcome: "upstream_unreachable", status: 502, code: "upstream_unreachable", cause: "ENOTFOUND",
    message: "Couldn't reach the model provider: its address could not be found. Your work is preserved; try again in a moment.",
  })
  const unknown = describeUpstreamFetchFailure(new TypeError("fetch failed"), { clientAborted: false, timedOut: false, target })
  assert.equal(unknown.message, "Couldn't reach the model provider. Your work is preserved; try again in a moment.")
  assert.equal(unknown.cause, "TypeError")
  const timeout = describeUpstreamFetchFailure(new DOMException("aborted", "AbortError"), { clientAborted: false, timedOut: true, target })
  assert.equal(timeout.status, 504)
  assert.equal(timeout.code, "upstream_timeout")
  const cancelled = describeUpstreamFetchFailure(new DOMException("aborted", "AbortError"), { clientAborted: true, timedOut: false, target })
  assert.equal(cancelled.outcome, "client_aborted")
  assert.equal(cancelled.code, "request_cancelled")
})
