import assert from "node:assert/strict"
import { test } from "node:test"
import { gzipSync } from "node:zlib"
import { GATEWAY_EARLY_BUDGET_HEADER, GATEWAY_EARLY_UPSTREAM_READY } from "@openwork/types/den/inference"
import { assertRewrittenHeaders, representationHeaders, withEncodingUpstream } from "./fixtures/encoding-http.js"
import { Hono } from "hono"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import type { GatewayAccessRow } from "../src/provider-access.js"
import type { GatewayCredential, GatewayProvider } from "../src/provider-credentials.js"
import type { GatewayRequestLogRow } from "../src/request-log.js"
import type { InferenceAuthVariables } from "../src/middleware/inference-auth.js"
import type { OrganizationVariables } from "../src/middleware/org-context.js"

process.env.DATABASE_URL ??= "mysql://fixture:fixture@127.0.0.1:1/fixture"
process.env.DEN_DB_ENCRYPTION_KEY ??= "fixture-encryption-key-0000000000000000"
const { registerGatewayRoutes, gatewayPathPrefix } = await import("../src/gateway.js")
const { parseRelayKeepaliveMs } = await import("../src/env.js")
const { serveGatewayHttp } = await import("../src/http-server.js")
const { createLeadingUtf8BomStripper, createSseFrameBoundaryTracker, isIdentityContentEncoding, trackStream, upstreamLifetime } = await import("../src/relay.js")
const { createProviderCatalog } = await import("@openwork-ee/gateway-catalog")
const { encodeEventStreamFrame, readEventStreamFrames } = await import("@openwork-ee/gateway-protocols")

const organizationId = createDenTypeId("organization")
const orgMembershipId = createDenTypeId("member")
const gatewayKeyId = createDenTypeId("gatewayKey")
const customProviderId = createDenTypeId("inferenceProvider")
const bedrockProviderId = createDenTypeId("inferenceProvider")
const now = new Date("2026-11-30T12:00:00Z")
const encoder = new TextEncoder()
const decoder = new TextDecoder()

const customProvider: GatewayProvider = {
  id: customProviderId,
  organization_id: organizationId,
  provider_id: "openwork-custom",
  provider_config: { id: "openwork-custom", name: "Fixture AI", npm: "@ai-sdk/openai-compatible", env: ["OPENWORK_CUSTOM_API_KEY"] },
  settings: { upstreamBaseUrl: "https://api.fixture.example/v1" },
  status: "active",
}

const bedrockProvider: GatewayProvider = {
  id: bedrockProviderId,
  organization_id: organizationId,
  provider_id: "amazon-bedrock",
  provider_config: { id: "amazon-bedrock", name: "Amazon Bedrock", npm: "@ai-sdk/amazon-bedrock", env: ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY"] },
  settings: { region: "us-west-2" },
  status: "active",
}

function customAccessRow(): GatewayAccessRow {
  const groupId = createDenTypeId("gatewayModelGroup")
  const setId = createDenTypeId("gatewayCredentialSet")
  return {
    grant: { id: createDenTypeId("inferenceProviderAccess"), gateway_provider_id: customProviderId, model_group_id: groupId, credential_set_id: setId, audience_key: "organization", org_membership_id: null, team_id: null, created_at: now },
    group: { id: groupId, gateway_provider_id: customProviderId, name: "Default", description: null, status: "active", created_at: now, updated_at: now },
    credentialSet: { id: setId, gateway_provider_id: customProviderId, created_by_org_membership_id: null, name: "Organization key", credential_mode: "org", oauth_client_id: null, oauth_client_secret: null, oauth_tenant_id: null, aws_sso: null, status: "active", created_at: now, updated_at: now },
    model: { id: createDenTypeId("inferenceProviderModel"), gateway_provider_id: customProviderId, model_id: "fixture-model", name: "Fixture Model", created_at: now, model_config: { id: "fixture-model", name: "Fixture Model" } },
  }
}

function bedrockAccessRow(): GatewayAccessRow {
  const groupId = createDenTypeId("gatewayModelGroup")
  const setId = createDenTypeId("gatewayCredentialSet")
  return {
    grant: { id: createDenTypeId("inferenceProviderAccess"), gateway_provider_id: bedrockProviderId, model_group_id: groupId, credential_set_id: setId, audience_key: "organization", org_membership_id: null, team_id: null, created_at: now },
    group: { id: groupId, gateway_provider_id: bedrockProviderId, name: "Default", description: null, status: "active", created_at: now, updated_at: now },
    credentialSet: { id: setId, gateway_provider_id: bedrockProviderId, created_by_org_membership_id: null, name: "Organization key", credential_mode: "org", oauth_client_id: null, oauth_client_secret: null, oauth_tenant_id: null, aws_sso: null, status: "active", created_at: now, updated_at: now },
    model: { id: createDenTypeId("inferenceProviderModel"), gateway_provider_id: bedrockProviderId, model_id: "fixture.bedrock-v1", name: "Fixture Bedrock", created_at: now, model_config: { id: "fixture.bedrock-v1", name: "Fixture Bedrock" } },
  }
}

const apiKeyCredential: GatewayCredential = {
  id: createDenTypeId("inferenceProviderCredential"),
  kind: "api_key",
  secret: "sk-fixture-000000000000",
  expires_at: null,
  status: "active",
}

const awsCredential: GatewayCredential = {
  id: createDenTypeId("inferenceProviderCredential"),
  kind: "aws_keys",
  secret: JSON.stringify({ accessKeyId: "AKIAFIXTURE000000000", secretAccessKey: "fixture-secret-access-key" }),
  expires_at: null,
  status: "active",
}

const catalog = createProviderCatalog({
  "amazon-bedrock": { npm: "@ai-sdk/amazon-bedrock", env: ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY"] },
})

function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms))
}

function createGatewayTestApp(options: {
  fetch: typeof fetch
  provider?: GatewayProvider
  accessRow?: GatewayAccessRow
  credential?: GatewayCredential
  responseStartMs?: number
  responseHeartbeatMs?: number
  relayKeepaliveMs?: number
}) {
  const logs: GatewayRequestLogRow[] = []
  const provider = options.provider ?? customProvider
  const row = options.accessRow ?? customAccessRow()
  const credential = options.credential ?? apiKeyCredential
  const api = new Hono<{ Variables: InferenceAuthVariables & OrganizationVariables }>()
  api.use("*", async (c, next) => {
    c.set("inference", { kind: "gateway", organizationId, orgMembershipId, keySource: "member", gatewayKeyId })
    c.set("openworkRequestId", "owr_sse_fixture")
    c.set("organization", { id: organizationId, metadata: null })
    await next()
  })
  registerGatewayRoutes(api, {
    fetch: options.fetch,
    insertRequestLog: async (log) => { logs.push(log) },
    updateRequestLog: async (log) => { logs.push(log); return true },
    reporter: { request: () => {}, handledError: () => {} },
    checkUsage: async () => null,
    loadGatewayProvider: async () => provider,
    loadGatewayAccess: async () => [row],
    loadProviderCredential: async () => credential,
    catalog,
    now: () => now,
    responseStartMs: options.responseStartMs ?? 5_000,
    responseHeartbeatMs: options.responseHeartbeatMs ?? 35,
    relayKeepaliveMs: options.relayKeepaliveMs,
  })
  return { api, logs }
}

async function waitForCompletedLog(logs: GatewayRequestLogRow[]) {
  for (let attempt = 0; attempt < 100 && !logs.some((log) => log.completed_at); attempt += 1) {
    await sleep(10)
  }
  return logs.find((log) => log.completed_at)
}

function parseSseDataEvents(raw: string): string[] {
  const events: string[] = []
  for (const block of raw.split(/\r?\n\r?\n/)) {
    const dataLines = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).replace(/^ /, ""))
    if (dataLines.length > 0) events.push(dataLines.join("\n"))
  }
  return events
}

test("createSseFrameBoundaryTracker tracks LF, CRLF, multi-line frames, comments, and split UTF-8 bytes", () => {
  const tracker = createSseFrameBoundaryTracker()
  assert.equal(tracker.atBoundary, true)

  tracker.push(encoder.encode("data: {\"text\":\"hel"))
  assert.equal(tracker.atBoundary, false)

  tracker.push(encoder.encode("lo\"}\n"))
  assert.equal(tracker.atBoundary, false)

  tracker.push(encoder.encode("\n"))
  assert.equal(tracker.atBoundary, true)

  // Multi-line event (event + data) is not at boundary until the blank line.
  tracker.push(encoder.encode("event: content_block_delta\n"))
  assert.equal(tracker.atBoundary, false)
  tracker.push(encoder.encode("data: {\"ok\":true}\r\n"))
  assert.equal(tracker.atBoundary, false)
  tracker.push(encoder.encode("\r"))
  assert.equal(tracker.atBoundary, false)
  tracker.push(encoder.encode("\n"))
  assert.equal(tracker.atBoundary, true)

  // Standalone comment line at boundary returns to boundary once its newline arrives.
  tracker.push(encoder.encode(": processing"))
  assert.equal(tracker.atBoundary, false)
  tracker.push(encoder.encode("\n"))
  assert.equal(tracker.atBoundary, true)

  // Multi-byte UTF-8 emoji split across chunks stays non-boundary until frame ends.
  const emoji = encoder.encode("😀")
  tracker.push(encoder.encode("data: {\"emoji\":\""))
  tracker.push(emoji.slice(0, 2))
  assert.equal(tracker.atBoundary, false)
  tracker.push(emoji.slice(2))
  tracker.push(encoder.encode("\"}\n\n"))
  assert.equal(tracker.atBoundary, true)
})

test("normal relayed text/event-stream sets x-accel-buffering: no and cache-control defaults without overriding existing cache-control", async () => {
  const { api: defaultCacheApi } = createGatewayTestApp({
    fetch: async () => new Response(
      "data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"hi\"}}]}\n\ndata: [DONE]\n\n",
      {
        status: 200,
        headers: {
          "content-type": "text/event-stream; charset=utf-8",
          "x-accel-buffering": "yes",
        },
      },
    ),
  })

  const res1 = await defaultCacheApi.request(`${gatewayPathPrefix}/${customProviderId}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "fixture-model", stream: true, messages: [{ role: "user", content: "hi" }] }),
  })
  assert.equal(res1.status, 200)
  assert.equal(res1.headers.get("x-accel-buffering"), "no")
  assert.equal(res1.headers.get("cache-control"), "no-cache")
  await res1.text()

  const { api: customCacheApi } = createGatewayTestApp({
    fetch: async () => new Response(
      "data: [DONE]\n\n",
      {
        status: 200,
        headers: {
          "content-type": "text/event-stream",
          "cache-control": "no-store, no-transform",
        },
      },
    ),
  })

  const res2 = await customCacheApi.request(`${gatewayPathPrefix}/${customProviderId}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "fixture-model", stream: true, messages: [{ role: "user", content: "hi" }] }),
  })
  assert.equal(res2.status, 200)
  assert.equal(res2.headers.get("x-accel-buffering"), "no")
  assert.equal(res2.headers.get("cache-control"), "no-store, no-transform")
  await res2.text()
})

test("relayed SSE emits keepalive comments over loopback HTTP during quiet pauses between frames without affecting usage accounting", async () => {
  const frame1 = "data: {\"id\":\"chatcmpl-1\",\"model\":\"fixture-model\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"Hello — café 🚀\"}}]}\n\n"
  const frame2 = "data: {\"id\":\"chatcmpl-1\",\"model\":\"fixture-model\",\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":120,\"completion_tokens\":45,\"total_tokens\":165}}\n\n"
  const doneFrame = "data: [DONE]\n\n"
  const expectedUpstreamBytes = encoder.encode(frame1 + frame2 + doneFrame).byteLength

  const { api, logs } = createGatewayTestApp({
    responseHeartbeatMs: 30,
    fetch: async () => {
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          controller.enqueue(encoder.encode(frame1))
          await sleep(110)
          controller.enqueue(encoder.encode(frame2))
          controller.enqueue(encoder.encode(doneFrame))
          controller.close()
        },
      })
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "text/event-stream; charset=utf-8" },
      })
    },
  })

  let port = 0
  let server: ReturnType<typeof serveGatewayHttp> | undefined
  await new Promise<void>((resolve) => {
    server = serveGatewayHttp({ fetch: api.fetch, port: 0, hostname: "127.0.0.1" }, (info) => {
      port = info.port
      resolve()
    })
  })
  try {
    assert.ok(port > 0)
    const response = await fetch(`http://127.0.0.1:${port}${gatewayPathPrefix}/${customProviderId}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "fixture-model", stream: true, messages: [{ role: "user", content: "think" }] }),
    })

    assert.equal(response.status, 200)
    assert.equal(response.headers.get("x-accel-buffering"), "no")
    assert.equal(response.headers.get("cache-control"), "no-cache")

    const raw = await response.text()
    const keepaliveMatches = raw.match(/: keepalive\n\n/g) ?? []
    assert.ok(keepaliveMatches.length >= 2, `expected at least 2 keepalive comments, got ${keepaliveMatches.length} in: ${JSON.stringify(raw)}`)

    const events = parseSseDataEvents(raw)
    assert.equal(events.length, 3)
    const parsedFirst: unknown = JSON.parse(events[0])
    assert.ok(typeof parsedFirst === "object" && parsedFirst !== null)
    const choices = Reflect.get(parsedFirst, "choices")
    assert.ok(Array.isArray(choices) && choices.length === 1)
    assert.equal(Reflect.get(Reflect.get(choices[0], "delta"), "content"), "Hello — café 🚀")
    assert.equal(events[2], "[DONE]")

    const log = await waitForCompletedLog(logs)
    assert.equal(log?.outcome, "ok")
    assert.equal(log?.usage_source, "stream")
    assert.equal(log?.input_tokens, 120)
    assert.equal(log?.output_tokens, 45)
    assert.equal(log?.total_tokens, 165)
    assert.equal(log?.response_bytes, expectedUpstreamBytes)
  } finally {
    await new Promise<void>((resolve) => {
      if (!server) { resolve(); return }
      server.close(() => resolve())
    })
  }
})

test("quiet pause inside a split mid-line chunk, split UTF-8 character, or multi-line event never injects a keepalive mid-frame", async () => {
  const emoji = encoder.encode("🌍")
  const part1 = encoder.encode("event: message\ndata: {\"text\":\"hel")
  const part2 = new Uint8Array([...encoder.encode("lo "), ...emoji.slice(0, 2)])
  const part3 = new Uint8Array([...emoji.slice(2), ...encoder.encode("\"}\n")])
  const part4 = encoder.encode("\n")
  const part5 = encoder.encode("data: [DONE]\n\n")

  const { api } = createGatewayTestApp({
    responseHeartbeatMs: 25,
    fetch: async () => {
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          controller.enqueue(part1)
          await sleep(80)
          controller.enqueue(part2)
          await sleep(80)
          controller.enqueue(part3)
          await sleep(80)
          controller.enqueue(part4)
          await sleep(90)
          controller.enqueue(part5)
          controller.close()
        },
      })
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "text/event-stream; charset=utf-8" },
      })
    },
  })

  const response = await api.request(`${gatewayPathPrefix}/${customProviderId}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "fixture-model", stream: true, messages: [{ role: "user", content: "split" }] }),
  })
  assert.equal(response.status, 200)
  const raw = await response.text()

  const firstEvent = "event: message\ndata: {\"text\":\"hello 🌍\"}\n\n"
  assert.ok(raw.startsWith(firstEvent), `mid-frame keepalive corrupted event: ${JSON.stringify(raw)}`)
  const afterFirst = raw.slice(firstEvent.length)
  assert.ok(afterFirst.includes(": keepalive\n\n"), `expected keepalive after frame boundary, got: ${JSON.stringify(afterFirst)}`)
  assert.ok(afterFirst.endsWith("data: [DONE]\n\n"))

  const events = parseSseDataEvents(raw)
  assert.equal(events.length, 2)
  assert.deepEqual(JSON.parse(events[0]), { text: "hello 🌍" })
  assert.equal(events[1], "[DONE]")
})

test("non-SSE JSON responses receive zero keepalive comments and no x-accel-buffering header", async () => {
  const payload = JSON.stringify({
    id: "chatcmpl-json",
    object: "chat.completion",
    model: "fixture-model",
    choices: [{ index: 0, message: { role: "assistant", content: "OK" }, finish_reason: "stop" }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  })
  const half = Math.floor(payload.length / 2)

  const { api } = createGatewayTestApp({
    responseHeartbeatMs: 25,
    fetch: async () => {
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          controller.enqueue(encoder.encode(payload.slice(0, half)))
          await sleep(80)
          controller.enqueue(encoder.encode(payload.slice(half)))
          controller.close()
        },
      })
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    },
  })

  const response = await api.request(`${gatewayPathPrefix}/${customProviderId}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "fixture-model", messages: [{ role: "user", content: "hi" }] }),
  })
  assert.equal(response.status, 200)
  assert.equal(response.headers.get("x-accel-buffering"), null)
  const text = await response.text()
  assert.equal(text, payload)
  assert.equal(text.includes("keepalive"), false)
})

test("binary AWS Bedrock application/vnd.amazon.eventstream receives zero injected comments and no x-accel-buffering header", async () => {
  const frames = [
    encodeEventStreamFrame(
      new Map([[":message-type", "event"], [":event-type", "messageStart"], [":content-type", "application/json"]]),
      encoder.encode(JSON.stringify({ role: "assistant" })),
    ),
    encodeEventStreamFrame(
      new Map([[":message-type", "event"], [":event-type", "contentBlockDelta"], [":content-type", "application/json"]]),
      encoder.encode(JSON.stringify({ contentBlockIndex: 0, delta: { text: "OK" } })),
    ),
    encodeEventStreamFrame(
      new Map([[":message-type", "event"], [":event-type", "metadata"], [":content-type", "application/json"]]),
      encoder.encode(JSON.stringify({ usage: { inputTokens: 14, outputTokens: 3, totalTokens: 17 } })),
    ),
  ]
  const expectedBinary = Buffer.concat(frames)

  const { api, logs } = createGatewayTestApp({
    provider: bedrockProvider,
    accessRow: bedrockAccessRow(),
    credential: awsCredential,
    responseHeartbeatMs: 25,
    fetch: async () => {
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          controller.enqueue(frames[0])
          await sleep(90)
          controller.enqueue(frames[1])
          controller.enqueue(frames[2])
          controller.close()
        },
      })
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "application/vnd.amazon.eventstream" },
      })
    },
  })

  const response = await api.request(`${gatewayPathPrefix}/${bedrockProviderId}/model/fixture.bedrock-v1/converse-stream`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: [{ text: "hi" }] }] }),
  })

  assert.equal(response.status, 200)
  assert.equal(response.headers.get("x-accel-buffering"), null)
  const actual = Buffer.from(await response.arrayBuffer())
  assert.equal(Buffer.compare(actual, expectedBinary), 0)
  const decodedFrames: unknown[] = []
  readEventStreamFrames(actual, (frame) => { decodedFrames.push(frame) })
  assert.equal(decodedFrames.length, 3)

  const log = await waitForCompletedLog(logs)
  assert.equal(log?.outcome, "ok")
  assert.equal(log?.input_tokens, 14)
  assert.equal(log?.output_tokens, 3)
})

test("client cancellation of a relayed SSE stream cleans up the keepalive timer without unhandled rejections and logs client_aborted", async () => {
  const unhandled: unknown[] = []
  const onUnhandled = (reason: unknown) => { unhandled.push(reason) }
  process.on("unhandledRejection", onUnhandled)

  let upstreamCancelled = false
  let upstreamAborted = false
  const { api, logs } = createGatewayTestApp({
    responseHeartbeatMs: 25,
    fetch: async (_input, init) => {
      init?.signal?.addEventListener("abort", () => { upstreamAborted = true }, { once: true })
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode("data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"start\"}}]}\n\n"))
        },
        cancel() {
          upstreamCancelled = true
        },
      })
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "text/event-stream; charset=utf-8" },
      })
    },
  })

  try {
    const response = await api.request(`${gatewayPathPrefix}/${customProviderId}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "fixture-model", stream: true, messages: [{ role: "user", content: "cancel me" }] }),
    })
    assert.equal(response.status, 200)
    assert.ok(response.body)
    const reader = response.body.getReader()
    const first = await reader.read()
    assert.equal(first.done, false)
    assert.ok(decoder.decode(first.value).includes("start"))

    // Wait for at least one keepalive to confirm timer is active before cancelling.
    const beat = await reader.read()
    assert.equal(beat.done, false)
    assert.equal(decoder.decode(beat.value), ": keepalive\n\n")

    await reader.cancel("client closed")
    await sleep(90)

    assert.equal(upstreamAborted, true)
    assert.equal(upstreamCancelled, true)
    const log = await waitForCompletedLog(logs)
    assert.equal(log?.outcome, "client_aborted")
    assert.deepEqual(unhandled, [])
  } finally {
    process.off("unhandledRejection", onUnhandled)
  }
})

test("cancelling an early-committed SSE stream before upstream headers arrive classifies as client_aborted even when request.signal is not aborted", async () => {
  const unhandled: unknown[] = []
  const onUnhandled = (reason: unknown) => { unhandled.push(reason) }
  process.on("unhandledRejection", onUnhandled)

  let upstreamSignalAborted = false
  const { api, logs } = createGatewayTestApp({
    responseStartMs: 25,
    responseHeartbeatMs: 25,
    fetch: async (_input, init) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        upstreamSignalAborted = true
        reject(new DOMException("The operation was aborted.", "AbortError"))
      }, { once: true })
    }),
  })

  try {
    const response = await api.request(`${gatewayPathPrefix}/${customProviderId}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "fixture-model", stream: true, messages: [{ role: "user", content: "slow headers" }] }),
    })
    assert.equal(response.status, 200)
    assert.equal(response.headers.get("x-accel-buffering"), "no")
    assert.ok(response.body)

    const reader = response.body.getReader()
    const first = await reader.read()
    assert.equal(first.done, false)
    assert.equal(decoder.decode(first.value), ": processing\n\n")

    // Cancel the response body directly without aborting the incoming Request signal.
    await reader.cancel("client disconnected")
    await sleep(60)

    assert.equal(upstreamSignalAborted, true)
    const log = await waitForCompletedLog(logs)
    assert.equal(log?.outcome, "client_aborted")
    assert.equal(log?.error_code, "request_cancelled")
    assert.deepEqual(unhandled, [])
  } finally {
    process.off("unhandledRejection", onUnhandled)
  }
})

test("trackStream clears keepalive timer on upstream completion and upstream error without leaking", async () => {
  const ac = new AbortController()
  const lifetime = upstreamLifetime(ac.signal, 10_000)
  let failed = 0
  let done = 0
  const upstream = new ReadableStream<Uint8Array>({
    async start(controller) {
      controller.enqueue(encoder.encode("data: ok\n\n"))
      await sleep(10)
      controller.error(new Error("boom"))
    },
  })
  const tracked = trackStream(upstream, {
    chunk() {},
    done() { done += 1 },
    fail() { failed += 1 },
  }, lifetime, { sseKeepaliveMs: 25 })

  const reader = tracked.getReader()
  const first = await reader.read()
  assert.equal(first.done, false)
  await assert.rejects(() => reader.read(), /Inference upstream body failed/)
  await sleep(70)
  assert.equal(done, 0)
  assert.equal(failed, 1)
})

test("isIdentityContentEncoding allows absent or identity encodings and rejects compressed or custom encodings", () => {
  assert.equal(isIdentityContentEncoding(null), true)
  assert.equal(isIdentityContentEncoding(""), true)
  assert.equal(isIdentityContentEncoding("   "), true)
  assert.equal(isIdentityContentEncoding("identity"), true)
  assert.equal(isIdentityContentEncoding("Identity, identity"), true)
  assert.equal(isIdentityContentEncoding(",\tidentity, ,"), true)
  assert.equal(isIdentityContentEncoding("\u00a0identity"), false)
  assert.equal(isIdentityContentEncoding("gzip"), false)
  assert.equal(isIdentityContentEncoding("br"), false)
  assert.equal(isIdentityContentEncoding("zstd"), false)
  assert.equal(isIdentityContentEncoding("gzip, identity"), false)
  assert.equal(isIdentityContentEncoding("x-custom"), false)
})

test("relayed SSE skips keepalive injection when upstream carries a non-identity content-encoding, while still injecting for identity", async () => {
  const opaquePayload = new Uint8Array([0x1f, 0x8b, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x03])
  const { api: compressedApi } = createGatewayTestApp({
    responseHeartbeatMs: 25,
    fetch: async () => {
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          controller.enqueue(opaquePayload.slice(0, 5))
          await sleep(80)
          controller.enqueue(opaquePayload.slice(5))
          controller.close()
        },
      })
      return new Response(stream, {
        status: 200,
        headers: {
          "content-type": "text/event-stream; charset=utf-8",
          "content-encoding": "gzip",
        },
      })
    },
  })

  const compressedRes = await compressedApi.request(`${gatewayPathPrefix}/${customProviderId}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "fixture-model", stream: true, messages: [{ role: "user", content: "hi" }] }),
  })
  assert.equal(compressedRes.status, 200)
  assert.equal(compressedRes.headers.get("x-accel-buffering"), "no")
  assert.equal(compressedRes.headers.get("content-encoding"), "gzip")
  const actualCompressed = new Uint8Array(await compressedRes.arrayBuffer())
  assert.deepEqual(actualCompressed, opaquePayload)

  const { api: identityApi } = createGatewayTestApp({
    responseHeartbeatMs: 25,
    fetch: async () => {
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          controller.enqueue(encoder.encode("data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"ok\"}}]}\n\n"))
          await sleep(85)
          controller.enqueue(encoder.encode("data: [DONE]\n\n"))
          controller.close()
        },
      })
      return new Response(stream, {
        status: 200,
        headers: {
          "content-type": "text/event-stream; charset=utf-8",
          "content-encoding": "identity",
        },
      })
    },
  })

  const identityRes = await identityApi.request(`${gatewayPathPrefix}/${customProviderId}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "fixture-model", stream: true, messages: [{ role: "user", content: "hi" }] }),
  })
  assert.equal(identityRes.status, 200)
  const identityRaw = await identityRes.text()
  assert.ok(identityRaw.includes(": keepalive\n\n"))
})

function requestEncodedStream(api: ReturnType<typeof createGatewayTestApp>["api"]) {
  return api.request(`${gatewayPathPrefix}/${customProviderId}/chat/completions`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "fixture-model", stream: true, messages: [{ role: "user", content: "hi" }] }),
  })
}

const usageFrame = 'data: {"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":5,"total_tokens":17}}\n\n'

test("opaque mixed-case encoding preserves bytes and skips usage parsing", async () => {
  const { api, logs } = createGatewayTestApp({ fetch: async () => new Response(usageFrame, {
    headers: { "content-type": "text/event-stream", "content-encoding": "GZip", etag: '"opaque"' },
  }) })
  const response = await requestEncodedStream(api)
  assert.equal(response.headers.get("content-encoding"), "GZip")
  assert.equal(response.headers.get("etag"), '"opaque"')
  assert.equal(await response.text(), usageFrame)
  const log = await waitForCompletedLog(logs)
  assert.equal(log?.outcome, "ok")
  assert.ok(!log?.total_tokens)
})

test("identity coding lists allow keepalives", async () => {
  const { promise, resolve } = Promise.withResolvers<void>()
  const { api } = createGatewayTestApp({ relayKeepaliveMs: 15, fetch: async () => new Response(new ReadableStream({
    async start(controller) {
      await promise
      controller.enqueue(encoder.encode(usageFrame))
      controller.close()
    },
  }), { headers: { ...representationHeaders, "content-type": "text/event-stream" } }) })
  const response = await requestEncodedStream(api)
  assertRewrittenHeaders(response)
  const reader = response.body!.getReader()
  try {
    // The timer is unref'd, so keep a deadline active until the heartbeat arrives.
    const deadline = setTimeout(() => { void reader.cancel() }, 2_000)
    try { assert.equal(decoder.decode((await reader.read()).value), ": keepalive\n\n") }
    finally { clearTimeout(deadline) }
    resolve()
    assert.equal(decoder.decode((await reader.read()).value), usageFrame)
    assert.equal((await reader.read()).done, true)
  } finally { resolve() }
})

test("no-transform SSE preserves the leading BOM and representation without keepalives", async () => {
  const bytes = encoder.encode(`\ufeff${usageFrame}data: [DONE]\n\n`)
  const headers = { ...representationHeaders, "content-type": "text/event-stream", "content-length": String(bytes.length), "cache-control": "no-transform" }
  const { promise, resolve } = Promise.withResolvers<void>()
  const { api } = createGatewayTestApp({ relayKeepaliveMs: 10, fetch: async () => new Response(new ReadableStream({
    async start(controller) {
      await promise
      controller.enqueue(bytes.slice(0, 2))
      controller.enqueue(bytes.slice(2))
      controller.close()
    },
  }), { headers }) })
  const response = await requestEncodedStream(api)
  const raw = response.arrayBuffer()
  await sleep(60)
  resolve()
  assert.equal(response.status, 200)
  for (const [name, value] of Object.entries(headers)) assert.equal(response.headers.get(name), value, name)
  assert.deepEqual(new Uint8Array(await raw), bytes)
})

for (const coding of ["GZip", "x-custom", "no-transform"]) {
  for (const status of [200, 422]) {
    test(`early SSE rejects ${coding} at upstream HTTP ${status} without logging an abort`, async () => {
      const { promise, resolve } = Promise.withResolvers<Response>()
      let cancelled = false
      const { api, logs } = createGatewayTestApp({ responseStartMs: 10, fetch: async () => promise })
      const response = await requestEncodedStream(api)
      assert.equal(response.status, 200)
      const text = response.text()
      resolve(new Response(new ReadableStream({
        start(controller) { controller.enqueue(encoder.encode("OPAQUE-SENTINEL")) },
        cancel() { cancelled = true },
      }), { status, headers: {
        "content-type": "text/event-stream",
        ...(coding === "no-transform" ? { "cache-control": coding } : { "content-encoding": coding }),
      } }))
      const transcript = await text
      assert.ok(transcript.startsWith(": processing\n\n"))
      assert.ok(!transcript.includes("OPAQUE-SENTINEL"))
      const events = parseSseDataEvents(transcript)
      assert.equal(events.length, 1)
      assert.equal(JSON.parse(events[0]).error.code, `http_${status === 200 ? 502 : status}`)
      assert.equal(cancelled, true)
      const log = await waitForCompletedLog(logs)
      assert.equal(log?.outcome, "upstream_error")
      assert.equal(log?.error_code, coding === "no-transform" ? "upstream_no_transform" : "upstream_unsupported_encoding")
    })
  }
}

test("held SSE rejects encoded and no-transform responses before the upstream-ready marker or error-body parsing", async () => {
  const { respondBeforeUpstream } = await import("../src/early-response.js")
  const cases: [number, Record<string, string>][] = [
    [200, { "content-encoding": "x-custom" }], [422, { "content-encoding": "x-custom" }],
    [200, { "cache-control": "no-transform" }], [422, { "cache-control": "no-transform" }],
  ]
  for (const [status, headers] of cases) {
    const { promise, resolve } = Promise.withResolvers<Response>()
    let failures = 0
    let cancelled = false
    const held = await respondBeforeUpstream({
      pending: promise, protocol: "openai_responses", commitAfterMs: 1, heartbeatMs: 20,
      headers: { [GATEWAY_EARLY_BUDGET_HEADER]: "1" },
      onFailure() { failures++ },
    })
    resolve(new Response(new ReadableStream({
      start(controller) { controller.enqueue(encoder.encode('{"error":{"message":"OPAQUE-SENTINEL"}}')) },
      cancel() { cancelled = true },
    }), { status, headers: { ...headers, "content-type": "text/event-stream" } }))
    const raw = await held.text()
    assert.ok(!raw.includes(GATEWAY_EARLY_UPSTREAM_READY))
    assert.ok(!raw.includes("OPAQUE-SENTINEL"))
    assert.equal(parseSseDataEvents(raw).length, 1)
    assert.equal(JSON.parse(parseSseDataEvents(raw)[0]).code, `http_${status === 200 ? 502 : status}`)
    assert.equal(failures, 1)
    assert.equal(cancelled, true)
  }
})

test("early SSE accepts GZip decoded by the egress transport", async () => {
  const { promise, resolve } = Promise.withResolvers<void>()
  await withEncodingUpstream(async (req, res) => {
    req.resume()
    await promise
    res.writeHead(200, { "content-type": "text/event-stream", "content-encoding": "GZip" }).end(gzipSync(usageFrame))
  }, async (origin, fetch) => {
    const { api, logs } = createGatewayTestApp({
      provider: { ...customProvider, settings: { upstreamBaseUrl: `${origin}/v1` } },
      responseStartMs: 10, fetch,
    })
    const response = await requestEncodedStream(api)
    try {
      const transcript = response.text()
      assert.equal(response.status, 200)
      assert.equal(response.headers.get("content-encoding"), null)
      resolve()
      const raw = await transcript
      assert.ok(raw.startsWith(": processing\n\n"))
      assert.deepEqual(parseSseDataEvents(raw), parseSseDataEvents(usageFrame))
      assert.equal((await waitForCompletedLog(logs))?.total_tokens, 17)
    } finally { resolve() }
  })
})

test("createLeadingUtf8BomStripper strips a single leading UTF-8 BOM across split chunks and preserves non-BOM prefixes", () => {
  const splitBom = createLeadingUtf8BomStripper()
  assert.deepEqual(splitBom.push(new Uint8Array([0xef])), new Uint8Array(0))
  assert.deepEqual(splitBom.push(new Uint8Array([0xbb])), new Uint8Array(0))
  assert.deepEqual(
    decoder.decode(splitBom.push(new Uint8Array([0xbf, ...encoder.encode("data: ok\n\n")]))),
    "data: ok\n\n",
  )
  assert.deepEqual(splitBom.flush(), new Uint8Array(0))

  const doubleBom = createLeadingUtf8BomStripper()
  const doubleInput = new Uint8Array([0xef, 0xbb, 0xbf, 0xef, 0xbb, 0xbf, ...encoder.encode("data: 2\n\n")])
  assert.deepEqual(doubleBom.push(doubleInput), doubleInput.subarray(3))

  const nonBomPrefix = createLeadingUtf8BomStripper()
  assert.deepEqual(nonBomPrefix.push(new Uint8Array([0xef, 0xbb])), new Uint8Array(0))
  assert.deepEqual(nonBomPrefix.push(new Uint8Array([0x80, 0x61])), new Uint8Array([0xef, 0xbb, 0x80, 0x61]))

  const truncated = createLeadingUtf8BomStripper()
  assert.deepEqual(truncated.push(new Uint8Array([0xef, 0xbb])), new Uint8Array(0))
  assert.deepEqual(truncated.flush(), new Uint8Array([0xef, 0xbb]))
})

test("a leading UTF-8 BOM split across chunks is stripped after an emitted keepalive or early-response heartbeat", async () => {
  // Case 1: Midstream keepalive emitted before first upstream bytes arrive.
  const { api: keepaliveFirstApi } = createGatewayTestApp({
    responseStartMs: 5_000,
    responseHeartbeatMs: 25,
    fetch: async () => {
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          await sleep(75)
          controller.enqueue(new Uint8Array([0xef]))
          controller.enqueue(new Uint8Array([0xbb]))
          controller.enqueue(new Uint8Array([0xbf, ...encoder.encode("data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"after-keepalive\"}}]}\n\n")]))
          controller.enqueue(encoder.encode("data: [DONE]\n\n"))
          controller.close()
        },
      })
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "text/event-stream; charset=utf-8" },
      })
    },
  })

  const res1 = await keepaliveFirstApi.request(`${gatewayPathPrefix}/${customProviderId}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "fixture-model", stream: true, messages: [{ role: "user", content: "bom" }] }),
  })
  assert.equal(res1.status, 200)
  const raw1 = await res1.text()
  assert.ok(raw1.startsWith(": keepalive\n\n"))
  assert.equal(raw1.includes("\uFEFF"), false)
  const events1 = parseSseDataEvents(raw1)
  assert.equal(events1.length, 2)
  const parsed1: unknown = JSON.parse(events1[0])
  assert.ok(typeof parsed1 === "object" && parsed1 !== null)
  const choices1 = Reflect.get(parsed1, "choices")
  assert.ok(Array.isArray(choices1) && choices1.length === 1)
  assert.equal(Reflect.get(Reflect.get(choices1[0], "delta"), "content"), "after-keepalive")

  // Case 2: Early-response heartbeat emitted before upstream headers arrive, even with relayed keepalives disabled (0).
  const { api: earlyCommitApi } = createGatewayTestApp({
    responseStartMs: 25,
    responseHeartbeatMs: 25,
    relayKeepaliveMs: 0,
    fetch: async () => {
      await sleep(65)
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array([0xef, 0xbb]))
          controller.enqueue(new Uint8Array([0xbf, ...encoder.encode("data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"after-early\"}}]}\n\n")]))
          controller.enqueue(encoder.encode("data: [DONE]\n\n"))
          controller.close()
        },
      })
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "text/event-stream; charset=utf-8" },
      })
    },
  })

  const res2 = await earlyCommitApi.request(`${gatewayPathPrefix}/${customProviderId}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "fixture-model", stream: true, messages: [{ role: "user", content: "early bom" }] }),
  })
  assert.equal(res2.status, 200)
  const raw2 = await res2.text()
  assert.ok(raw2.startsWith(": processing\n\n"))
  assert.equal(raw2.includes("\uFEFF"), false)
  assert.equal(raw2.includes(": keepalive\n\n"), false)
  const events2 = parseSseDataEvents(raw2)
  assert.equal(events2.length, 2)
  const parsed2: unknown = JSON.parse(events2[0])
  assert.ok(typeof parsed2 === "object" && parsed2 !== null)
  const choices2 = Reflect.get(parsed2, "choices")
  assert.ok(Array.isArray(choices2) && choices2.length === 1)
  assert.equal(Reflect.get(Reflect.get(choices2[0], "delta"), "content"), "after-early")
})

test("parseRelayKeepaliveMs accepts 0 or 1000..90000 and defaults to responseHeartbeatMs", () => {
  assert.equal(parseRelayKeepaliveMs(undefined, 15000), 15000)
  assert.equal(parseRelayKeepaliveMs(undefined, 12000), 12000)
  assert.equal(parseRelayKeepaliveMs("0", 15000), 0)
  assert.equal(parseRelayKeepaliveMs("1000", 15000), 1000)
  assert.equal(parseRelayKeepaliveMs("90000", 15000), 90000)
  assert.throws(() => parseRelayKeepaliveMs("500", 15000), /GATEWAY_RELAY_KEEPALIVE_MS/)
  assert.throws(() => parseRelayKeepaliveMs("-1", 15000), /GATEWAY_RELAY_KEEPALIVE_MS/)
  assert.throws(() => parseRelayKeepaliveMs("90001", 15000), /GATEWAY_RELAY_KEEPALIVE_MS/)
  assert.throws(() => parseRelayKeepaliveMs("abc", 15000), /GATEWAY_RELAY_KEEPALIVE_MS/)
})

test("setting relayKeepaliveMs to 0 disables relayed SSE keepalives while keeping x-accel-buffering: no", async () => {
  const frame1 = "data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"quiet\"}}]}\n\n"
  const frame2 = "data: [DONE]\n\n"
  const { api } = createGatewayTestApp({
    responseStartMs: 5_000,
    responseHeartbeatMs: 25,
    relayKeepaliveMs: 0,
    fetch: async () => {
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          controller.enqueue(encoder.encode(frame1))
          await sleep(95)
          controller.enqueue(encoder.encode(frame2))
          controller.close()
        },
      })
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "text/event-stream; charset=utf-8" },
      })
    },
  })

  const response = await api.request(`${gatewayPathPrefix}/${customProviderId}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "fixture-model", stream: true, messages: [{ role: "user", content: "quiet" }] }),
  })
  assert.equal(response.status, 200)
  assert.equal(response.headers.get("x-accel-buffering"), "no")
  assert.equal(response.headers.get("cache-control"), "no-cache")
  const raw = await response.text()
  assert.equal(raw, frame1 + frame2)
  assert.equal(raw.includes(": keepalive\n\n"), false)
})
