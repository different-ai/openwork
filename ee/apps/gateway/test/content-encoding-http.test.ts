import assert from "node:assert/strict"
import { request as httpRequest } from "node:http"
import { test } from "node:test"
import { brotliCompressSync, createGzip, deflateSync, gzipSync } from "node:zlib"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { createProviderCatalog } from "@openwork-ee/gateway-catalog"
import { Hono } from "hono"
import type { InferenceAuthVariables } from "../src/middleware/inference-auth.js"
import type { OrganizationVariables } from "../src/middleware/org-context.js"
import type { GatewayAccessRow } from "../src/provider-access.js"
import { assertRewrittenHeaders, noTransformResponse, opaqueResponse, representationHeaders, withEncodingUpstream } from "./fixtures/encoding-http.js"

const previousDb = process.env.DATABASE_URL
const previousKey = process.env.DEN_DB_ENCRYPTION_KEY
process.env.DATABASE_URL ??= "mysql://fixture:fixture@127.0.0.1:1/fixture"
process.env.DEN_DB_ENCRYPTION_KEY ??= "fixture-encryption-key-0000000000000000"
const [{ registerGatewayRoutes, gatewayPathPrefix }, { registerProxyRoutes }] = await Promise.all([
  import("../src/gateway.js"), import("../src/proxy.js"),
]).finally(() => {
  if (previousDb === undefined) delete process.env.DATABASE_URL
  if (previousKey === undefined) delete process.env.DEN_DB_ENCRYPTION_KEY
})
const { serveGatewayHttp } = await import("../src/http-server.js")

const organizationId = createDenTypeId("organization")
const orgMembershipId = createDenTypeId("member")
const providerId = createDenTypeId("inferenceProvider")
const gatewayKeyId = createDenTypeId("gatewayKey")
const credentialId = createDenTypeId("inferenceProviderCredential")
const groupId = createDenTypeId("gatewayModelGroup")
const setId = createDenTypeId("gatewayCredentialSet")
const now = new Date("2026-11-30T12:00:00Z")
const access: GatewayAccessRow = {
  grant: { id: createDenTypeId("inferenceProviderAccess"), gateway_provider_id: providerId, model_group_id: groupId, credential_set_id: setId, audience_key: "organization", org_membership_id: null, team_id: null, created_at: now },
  group: { id: groupId, gateway_provider_id: providerId, name: "Default", description: null, status: "active", created_at: now, updated_at: now },
  credentialSet: { id: setId, gateway_provider_id: providerId, created_by_org_membership_id: null, name: "Organization key", credential_mode: "org", oauth_client_id: null, oauth_client_secret: null, oauth_tenant_id: null, aws_sso: null, status: "active", created_at: now, updated_at: now },
  model: { id: createDenTypeId("inferenceProviderModel"), gateway_provider_id: providerId, model_id: "fixture-model", name: "Fixture Model", created_at: now, model_config: { id: "fixture-model", name: "Fixture Model" } },
}

async function withGateway(origin: string, egressFetch: typeof fetch, responseStartMs: number, run: (url: string) => Promise<void>) {
  const api = new Hono<{ Variables: InferenceAuthVariables & OrganizationVariables }>()
  api.use("*", async (c, next) => {
    c.set("inference", { kind: "gateway", organizationId, orgMembershipId, keySource: "member", gatewayKeyId })
    c.set("organization", { id: organizationId, metadata: null })
    c.set("openworkRequestId", "owr_encoding_fixture")
    await next()
  })
  registerGatewayRoutes(api, {
    fetch: egressFetch,
    reporter: { request: () => {}, handledError: () => {} },
    checkUsage: async () => null,
    insertRequestLog: async () => {},
    updateRequestLog: async () => true,
    loadGatewayProvider: async () => ({
      id: providerId, organization_id: organizationId, provider_id: "openwork-custom", status: "active",
      provider_config: { id: "openwork-custom", name: "Fixture", npm: "@ai-sdk/openai-compatible", env: ["OPENWORK_CUSTOM_API_KEY"] },
      settings: { upstreamBaseUrl: `${origin}/v1` },
    }),
    loadGatewayAccess: async () => [access],
    loadProviderCredential: async () => ({ id: credentialId, kind: "api_key", secret: "fixture-key", status: "active", expires_at: null }),
    catalog: createProviderCatalog({}),
    now: () => now,
    responseStartMs,
    responseHeartbeatMs: 20,
    relayKeepaliveMs: 20,
  })
  const { promise, resolve } = Promise.withResolvers<number>()
  const server = serveGatewayHttp({ fetch: api.fetch, port: 0, hostname: "127.0.0.1" }, ({ port }) => resolve(port))
  try {
    await run(`http://127.0.0.1:${await promise}${gatewayPathPrefix}/${providerId}/chat/completions`)
  } finally {
    const closed = new Promise<void>((resolve) => server.close(() => resolve()))
    if ("closeAllConnections" in server) server.closeAllConnections()
    await closed
  }
}

const json = { choices: [{ index: 0, message: { role: "assistant", content: "café" }, finish_reason: "stop" }] }
const firstFrame = 'data: {"choices":[{"index":0,"delta":{"content":"café"}}]}\n\n'
const lastFrame = "data: [DONE]\n\n"
const opaque = Buffer.from([0x00, 0xff, 0x1f, 0x8b])

function input(mode: string, stream = false) {
  return JSON.stringify({ model: "fixture-model", stream, messages: [{ role: "user", content: mode }] })
}

function send(url: string, mode: string, stream = false) {
  return fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: input(mode, stream), signal: AbortSignal.timeout(5_000) })
}

async function readWire(url: string, mode: string) {
  const body = input(mode)
  return new Promise<{
    headers: Record<string, string | string[] | undefined>
    bytes: Buffer
  }>((resolve, reject) => {
    const req = httpRequest(url, { method: "POST", agent: false, signal: AbortSignal.timeout(5_000), headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body) } }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (chunk: Buffer) => chunks.push(chunk))
      res.on("error", reject)
      res.on("end", () => resolve({ headers: res.headers, bytes: Buffer.concat(chunks) }))
    })
    req.on("error", reject)
    req.end(body)
  })
}

const compression = new Map<string, (body: string) => Buffer>([
  ["gzip", gzipSync], ["GZip", gzipSync], ["BR", brotliCompressSync], ["Deflate", deflateSync], ["X-GZip", gzipSync],
  ["gzip, br", (body) => brotliCompressSync(gzipSync(body))],
])

async function readUntil(reader: ReadableStreamDefaultReader<Uint8Array>, needle: string) {
  const decoder = new TextDecoder()
  let text = ""
  while (!text.includes(needle)) {
    const next = await reader.read()
    assert.equal(next.done, false, `stream ended before ${JSON.stringify(needle)}: ${text}`)
    text += decoder.decode(next.value, { stream: true })
  }
  return text
}

test("gateway HTTP normalizes encoded JSON, errors and live SSE without rewriting opaque wire bytes", { timeout: 15_000 }, async () => {
  const tail = Promise.withResolvers<void>()
  const acceptedEncodings: Array<string | undefined> = []
  await withEncodingUpstream(async (req, res) => {
    acceptedEncodings.push(req.headers["accept-encoding"])
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk)
    const mode: string = JSON.parse(Buffer.concat(chunks).toString()).messages[0].content
    if (mode === "live") {
      res.writeHead(200, { "content-type": "text/event-stream", "content-encoding": "GZip", etag: '"stale"' })
      const gzip = createGzip()
      res.on("close", () => gzip.destroy())
      gzip.pipe(res)
      gzip.write(firstFrame)
      gzip.flush()
      await tail.promise
      if (!res.destroyed) gzip.end(lastFrame)
      return
    }
    const status = mode === "400" || mode === "422" ? Number(mode) : 200
    const coding = mode === "400" ? "GZip" : mode === "422" ? "BR" : mode
    const payload = status === 200 ? json : { error: { message: "Invalid temperature.", code: "invalid_value" } }
    const wire = compression.get(coding)?.(JSON.stringify(payload)) ?? opaque
    res.writeHead(status, { ...representationHeaders, "content-length": wire.length, "content-encoding": coding, "content-type": "application/json" }).end(wire)
  }, async (origin, transport) => {
    await withGateway(origin, transport, 4_000, async (url) => {
      for (const coding of compression.keys()) {
        const response = await send(url, coding)
        assert.equal(response.status, 200)
        for (const name of Object.keys(representationHeaders)) assert.equal(response.headers.get(name), null, name)
        assert.deepEqual(await response.json(), json)
      }
      const decodedWire = await readWire(url, "gzip, br")
      assert.equal(decodedWire.headers["content-encoding"], undefined)
      assert.deepEqual(decodedWire.bytes, Buffer.from(JSON.stringify(json)))
      for (const status of [400, 422]) {
        const response = await send(url, String(status))
        assert.equal(response.status, status)
        for (const name of Object.keys(representationHeaders).filter((name) => name !== "content-length")) assert.equal(response.headers.get(name), null, name)
        const text = await response.text()
        assert.equal(JSON.parse(text).error.message, "Invalid temperature.")
        const length = response.headers.get("content-length")
        if (length !== null) assert.equal(Number(length), Buffer.byteLength(text))
      }
      const wire = await readWire(url, "x-custom")
      assert.equal(wire.headers["content-encoding"], "x-custom")
      assert.equal(wire.headers.etag, representationHeaders.etag)
      assert.deepEqual(wire.bytes, opaque)
      const response = await send(url, "live", true)
      try {
        assert.equal(response.headers.get("content-encoding"), null)
        assert.equal(response.headers.get("etag"), null)
        const reader = response.body!.getReader()
        const first = await readUntil(reader, firstFrame)
        const live = first.slice(first.indexOf(firstFrame) + firstFrame.length).includes(": keepalive\n\n")
          ? first : first + await readUntil(reader, ": keepalive\n\n")
        assert.ok(live.includes(firstFrame))
        assert.ok(!live.includes(lastFrame))
        tail.resolve()
        assert.ok((await readUntil(reader, lastFrame)).includes(lastFrame))
        assert.equal((await reader.read()).done, true)
      } finally { tail.resolve() }
    })
  })
  assert.equal(acceptedEncodings.length, 11)
  assert.ok(acceptedEncodings.every((encoding) => encoding === "identity"))
})

test("gateway HTTP preserves protected gzip and replaces unsafe protected errors", async () => {
  const wire = gzipSync(JSON.stringify(json))
  const protectedHeaders = { ...representationHeaders, "content-type": "application/json", "cache-control": "no-transform" }
  const reserved = '{ "error": { "message": "upstream-only text", "source": "openwork_gateway" } }'
  await withEncodingUpstream(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk)
    const mode = JSON.parse(Buffer.concat(chunks).toString()).messages[0].content
    if (mode === "safe-gzip") res.writeHead(200, { ...protectedHeaders, "content-encoding": "gzip", "content-length": wire.length }).end(wire)
    else if (mode === "opaque-error") res.writeHead(422, { ...protectedHeaders, "content-encoding": "gzip", "content-length": wire.length }).end(wire)
    else res.writeHead(422, { ...protectedHeaders, "content-length": Buffer.byteLength(reserved) }).end(reserved)
  }, async (origin, egress) => {
    await withGateway(origin, egress, 1_000, async (url) => {
      const original = await readWire(url, "safe-gzip")
      assert.deepEqual(original.bytes, wire)
      assert.equal(original.headers["content-encoding"], "gzip")
      assert.equal(original.headers["content-length"], String(wire.length))
      for (const name of ["etag", "content-md5", "content-digest", "repr-digest"]) {
        assert.equal(original.headers[name], new Headers(protectedHeaders).get(name))
      }
      for (const mode of ["reserved-error", "opaque-error"]) {
        const failure = await send(url, mode)
        assert.equal(failure.status, 422)
        assert.equal(failure.headers.get("x-openwork-request-id"), "owr_encoding_fixture")
        for (const name of ["content-encoding", "etag", "content-md5", "content-digest", "repr-digest"]) assert.equal(failure.headers.get(name), null, name)
        const body = await failure.text()
        const length = failure.headers.get("content-length")
        if (length !== null) assert.equal(length, String(Buffer.byteLength(body)))
        assert.doesNotMatch(body, /upstream-only text/)
        assert.equal(JSON.parse(body).error.code, "upstream_error")
      }
    })
  })
})

test("managed proxy rejects opaque success bodies and skips encoded context-length inspection", async () => {
  const timestamps = { created_at: now, updated_at: now, revoked_at: null, status: "active" as const, key_prefix: null }
  const inferenceKey = {
    ...timestamps, id: createDenTypeId("inferenceKey"), organization_id: organizationId, org_membership_id: orgMembershipId,
    key_hash: "fixture", name: null, encrypted_key: null,
  }
  const providerKey = {
    ...timestamps, id: createDenTypeId("inferenceOrgProviderKey"), organization_id: organizationId, provider: "openrouter",
    external_key_hash: null, external_workspace_id: null, encrypted_api_key: "fixture",
  }
  const api = new Hono()
  let upstream: Response
  registerProxyRoutes(api, {
    findActiveInferenceKey: async () => inferenceKey,
    assertOrganizationManagedModelsAllowed: async () => {},
    getOpenRouterProviderKey: async () => providerKey,
    ensureUsableBuckets: async () => ({ ok: true, admittedAt: now }),
    loadOrganization: async () => ({ id: organizationId, metadata: { inference: { enabled: true } } }),
    reporter: { request: () => {}, handledError: () => {} },
    insertRequestLog: async () => {}, updateRequestLog: async () => true,
    fetch: async () => upstream,
    gateway: { catalog: createProviderCatalog({}) },
  })
  const post = (stream: boolean) => api.request("/api/v1/chat/completions", {
    method: "POST", headers: { authorization: "Bearer ow_inf_fixture", "content-type": "application/json" },
    body: JSON.stringify({ model: "z-ai/glm-5.2", stream, messages: [{ role: "user", content: "hi" }] }),
  })
  for (const stream of [false, true]) {
    const opaque = opaqueResponse(stream ? "text/event-stream" : "application/json")
    upstream = opaque.response
    const response = await post(stream)
    assert.equal(response.status, 502)
    assertRewrittenHeaders(response)
    assert.equal((await response.json()).error.code, stream ? "upstream_malformed_stream" : "upstream_malformed_response")
    assert.equal(opaque.cancelled(), true)
  }
  const protectedCases: [string, boolean, number][] = [["application/json", false, 200], ["text/event-stream", true, 200], ["application/json", false, 400]]
  for (const [type, stream, status] of protectedCases) {
    const protectedBody = noTransformResponse("fixture", type, status)
    upstream = protectedBody.response
    const response = await post(stream)
    assert.equal(response.status, 502)
    assertRewrittenHeaders(response)
    assert.equal((await response.json()).error.code, "upstream_no_transform")
    assert.equal(protectedBody.cancelled(), true)
  }
  const refusal = { error: { code: "context_length_exceeded", message: "maximum context length" } }
  for (const [encoding, expected] of [["x-custom", "upstream_request_rejected"], ["identity", "context_length_exceeded"]]) {
    upstream = Response.json(refusal, { status: 400, headers: { ...representationHeaders, "content-encoding": encoding } })
    const response = await post(false)
    assert.equal(response.status, 400)
    assertRewrittenHeaders(response)
    assert.equal((await response.json()).error.code, expected)
  }
})

test("early gateway HTTP SSE splices decoded GZip but rejects opaque x-custom in-band", { timeout: 15_000 }, async () => {
  const gates = new Map(["GZip", "x-custom"].map((coding) => [coding, Promise.withResolvers<void>()]))
  await withEncodingUpstream(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk)
    const coding: string = JSON.parse(Buffer.concat(chunks).toString()).messages[0].content
    await gates.get(coding)?.promise
    const body = coding === "GZip" ? gzipSync(firstFrame + lastFrame) : Buffer.from("OPAQUE-BYTES")
    res.writeHead(200, { "content-type": "text/event-stream", "content-encoding": coding }).end(body)
  }, async (origin, transport) => {
    await withGateway(origin, transport, 10, async (url) => {
      try {
        for (const [coding, gate] of gates) {
          const response = await send(url, coding, true)
          assert.equal(response.status, 200)
          assert.equal(response.headers.get("content-encoding"), null)
          const reader = response.body!.getReader()
          assert.ok((await readUntil(reader, ": processing\n\n")).startsWith(": processing\n\n"))
          gate.resolve()
          const raw = await new Response(new ReadableStream({
            async pull(controller) {
              const part = await reader.read()
              if (part.done) controller.close()
              else controller.enqueue(part.value)
            },
          })).text()
          if (coding === "GZip") {
            assert.ok(raw.includes(firstFrame + lastFrame))
            assert.ok(!raw.includes('"error"'))
          } else {
            assert.ok(!raw.includes("OPAQUE-BYTES"))
            assert.equal(raw.split("\n").filter((line) => line.startsWith("data:")).length, 1)
            assert.match(raw, /"code":"http_502"/)
          }
        }
      } finally { for (const gate of gates.values()) gate.resolve() }
    })
  })
})
