import assert from "node:assert/strict"
import test from "node:test"
import { createJsonStdoutLogger } from "@openwork-ee/utils/observability"
import { createGatewayApp } from "../src/app.js"

const path = "/api/den/v1/cloud/chats/computers"

test("only availability checks ask Den for an already-running computer", async () => {
  const resolutions: (string | null)[] = []
  const app = createGatewayApp({
    gatewayKey: "test-gateway",
    logRequests: false,
    fetchImpl: async (_url, init) => {
      resolutions.push(new Headers(init?.headers).get("x-openwork-gateway-passive"))
      return Response.json({ status: "failed", url: null, clientToken: null, hostToken: null, expiresAt: null })
    },
  })
  for (const target of [
    "/experimental/ui-control/pending?wait=1", "/experimental/ui-control/surfaces/pending",
    "/experimental/engine-v2-preview/status", "/opencode/global/health", "/opencode/session",
  ]) {
    const response = await app.request(target, {
      method: target.includes("surfaces") ? "POST" : "GET",
      headers: { authorization: "Bearer example", "x-openwork-gateway-passive": "1" },
    })
    assert.equal(response.status, 503)
  }
  assert.deepEqual(resolutions, ["1", "1", "1", "1", null])
})

async function proxy(fetchImpl: typeof fetch, init?: RequestInit) {
  const logs: string[] = []
  const logger = createJsonStdoutLogger({ serviceName: "den-gateway", write: line => logs.push(line) })
  const app = createGatewayApp({ fetchImpl, logger, logRequests: true })
  const response = await app.request(path, init)
  assert.equal(logs.length, 1)
  const log = JSON.parse(logs[0])
  assert.equal(log.status, response.status)
  return { response, level: log.level }
}

function assertClientClosed({ response, level }: Awaited<ReturnType<typeof proxy>>) {
  assert.equal(response.status, 499)
  assert.equal(response.statusText, "Client Closed Request")
  assert.equal(response.headers.get("cache-control"), "no-store")
  assert.equal(response.body, null)
  assert.equal(level, "info")
}

test("an already canceled GET skips the Den API fetch", async () => {
  let calls = 0
  const result = await proxy(async (_, init) => {
    calls++
    init?.signal?.throwIfAborted()
    return new Response()
  }, { signal: AbortSignal.abort() })
  assertClientClosed(result)
  assert.equal(calls, 0)
})

test("a GET canceled while waiting for Den closes without a server error", async () => {
  const client = new AbortController()
  const result = await proxy(async (_, init) => {
    client.abort(new Error("client disconnected"))
    init?.signal?.throwIfAborted()
    return new Response()
  }, { signal: client.signal })
  assertClientClosed(result)
})

for (const error of [
  new TypeError("fetch failed"),
  new DOMException("timed out", "TimeoutError"),
  new DOMException("upstream aborted", "AbortError"),
]) {
  test(`an upstream ${error.name} remains a gateway failure`, async () => {
    const { response, level } = await proxy(async () => { throw error })
    assert.equal(response.status, 502)
    assert.deepEqual(await response.json(), { error: "gateway_den_api_failed" })
    assert.equal(level, "error")
  })
}

test("a client disconnect does not hide an unrelated transport error", async () => {
  const client = new AbortController()
  const { response, level } = await proxy(async () => {
    client.abort()
    throw new TypeError("fetch failed")
  }, { signal: client.signal })
  assert.equal(response.status, 502)
  assert.equal(level, "error")
})

test("a Den 502 response survives a concurrent client cancellation", async () => {
  const client = new AbortController()
  const { response, level } = await proxy(async () => {
    client.abort()
    return new Response("upstream failure", { status: 502 })
  }, { signal: client.signal })
  assert.equal(response.status, 502)
  assert.equal(await response.text(), "upstream failure")
  assert.equal(level, "error")
})

test("a POST still runs without the client signal and reports transport failures", async () => {
  const signals: RequestInit["signal"][] = []
  const { response, level } = await proxy(async (_, init) => {
    signals.push(init?.signal)
    throw new TypeError("fetch failed")
  }, { method: "POST", signal: AbortSignal.abort() })
  assert.deepEqual(signals, [undefined])
  assert.equal(response.status, 502)
  assert.equal(level, "error")
})
