import test from "node:test"
import assert from "node:assert/strict"
import { once } from "node:events"
import { randomBytes } from "node:crypto"
import { readFileSync } from "node:fs"
import { request as httpRequest } from "node:http"
import { BRANCH, REPOSITORY, RENDER_OWNER_ID, TARGETS } from "../../../../../.github/scripts/production-deploy.mjs"
import { checkBundleSize, fleetConfig, withoutPublicCatalog } from "./bundle.mjs"
import { assertFleet, provisionSpec } from "./render.mjs"
import { callbackRelay, denOrigin, gatewayOrigin } from "./relay.mjs"

const key = () => randomBytes(32).toString("hex")
const org = `org_${"1".repeat(26)}`
const owner = `${org}:usr_${"2".repeat(26)}`
const env = {
  OPENWORK_CHAT_ORG_ID: org, OPENWORK_CHAT_MODEL_ID: `gwm_${"a".repeat(26)}`, OPENWORK_CHAT_CELL_TOKEN: key(),
  OPENWORK_CHAT_DEN_TOKEN: key(), WORKERD_CLUSTER_KEY: key(), CELL_HOST_BUCKET: "s3://fixture/workerd/cloud-chats",
  AWS_ENDPOINT_URL: "https://test.r2.cloudflarestorage.com", AWS_ACCESS_KEY_ID: key(), AWS_SECRET_ACCESS_KEY: key(),
}
const den = {
  id: TARGETS["api-private"].id, name: "api-private", type: "private_service", repo: REPOSITORY, suspended: "not_suspended",
  ownerId: RENDER_OWNER_ID, environmentId: "evm-test", branch: BRANCH, serviceDetails: { url: "api-private-test:10000", region: "virginia" },
}
const gateway = {
  id: TARGETS["inference-private"].id, name: "inference-private", type: "private_service", repo: REPOSITORY, suspended: "not_suspended",
  ownerId: RENDER_OWNER_ID, environmentId: "evm-test", branch: BRANCH, serviceDetails: { url: "inference-private-test:10000", region: "virginia" },
}

test("omit only the hosted SDK's public catalog and reserve space for the deployment envelope", () => {
  const data = `var snapshot_default = '{"meta":{"models":{}}}';`
  const label = "// src/models-dev/snapshot.txt\n"
  assert.equal(withoutPublicCatalog(data), data)
  assert.equal(withoutPublicCatalog(`${label}${data}\ndecode(snapshot_default)`), `${label}var snapshot_default = '{}';\ndecode(snapshot_default)`)
  checkBundleSize(15 * 1024 * 1024)
  assert.throws(() => checkBundleSize(16 * 1024 * 1024), /15 MiB/)
})

test("only the worker verifier is published, never the service or bucket credentials", () => {
  const bundle = fleetConfig(env)
  assert.match(bundle.vars.OPENWORK_CHAT_CELL_DIGEST, /^[a-f0-9]{64}$/)
  for (const [name, value] of Object.entries(env)) if (!name.endsWith("_ID") || name.startsWith("AWS")) assert.ok(!JSON.stringify(bundle).includes(value))
  assert.throws(() => fleetConfig({ ...env, OPENWORK_CHAT_CELL_TOKEN: "" }))
})

test("provision only a private two-node fleet in Den's environment, on its own storage prefix", () => {
  const spec = provisionSpec(den, env, gateway)
  assert.equal(spec.serviceDetails.numInstances, 2)
  assert.equal(spec.serviceDetails.plan, "1c-2g")
  assert.equal(spec.type, "private_service")
  assert.equal(spec.autoDeployTrigger, "off")
  assert.ok(spec.envVars.some(entry => entry.key === "CHAT_GATEWAY_ADDRESS" && entry.value === gateway.serviceDetails.url))
  assert.ok(!JSON.stringify(spec).includes(env.OPENWORK_CHAT_CELL_TOKEN))
  const service = { ...spec, id: "srv-test", suspended: "not_suspended", serviceDetails: { ...spec.serviceDetails, url: "chat-workerd-test:10000" } }
  assert.equal(assertFleet(service, den), service)
  for (const wrong of [{ type: "web_service" }, { repo: "other" }, { ownerId: "other" }, { environmentId: "other" }, { name: "artifact-workerd" }]) {
    assert.throws(() => assertFleet({ ...service, ...wrong }, den))
    assert.throws(() => provisionSpec({ ...den, ...wrong, ...(wrong.environmentId ? { environmentId: "" } : {}) }, env, gateway))
    assert.throws(() => provisionSpec(den, env, { ...gateway, ...wrong }))
  }
  assert.throws(() => provisionSpec(den, { ...env, CELL_HOST_BUCKET: "s3://fixture/workerd/artifact-storage" }, gateway))
  assert.throws(() => denOrigin("api-private.example.org:10000"))
  assert.throws(() => gatewayOrigin("inference-private.example.org:10000"))
})

test("relay forwards only exact chat callbacks and injects its own credentials", async t => {
  const calls = []
  const origin = denOrigin(den.serviceDetails.url)
  const prefix = "/v1/internal/cloud-chats"
  const beta = "interleaved-thinking-2025-05-14, thinking-binding-controls-2026-08-01"
  const relay = callbackRelay({ origin, org, token: env.OPENWORK_CHAT_DEN_TOKEN, request: async (url, init) => {
    const agentTools = init.headers["x-openwork-chat-agent-tools"]
    const anthropicBeta = init.headers["anthropic-beta"]
    calls.push([init.method, url, agentTools, anthropicBeta])
    assert.deepEqual(init.headers, {
      authorization: `Bearer ${env.OPENWORK_CHAT_DEN_TOKEN}`, "x-openwork-chat-owner": owner,
      "content-type": "application/json", accept: "application/json, text/event-stream",
      ...(agentTools === "1" ? { "x-openwork-chat-agent-tools": "1" } : {}),
      ...(anthropicBeta !== undefined ? { "anthropic-beta": anthropicBeta } : {}),
    })
    assert.equal(init.redirect, "manual")
    assert.equal(init.signal.aborted, false)
    if (init.method === "POST") assert.equal(await new Response(init.body).text(), "{}")
    else assert.equal(init.body, undefined)
    return new Response("{}", { headers: { "content-type": "application/json", "set-cookie": "test" } })
  } })
  relay.listen(0, "127.0.0.1")
  await once(relay, "listening")
  t.after(() => relay.close())
  const address = `http://127.0.0.1:${relay.address().port}${prefix}`
  const headers = { "x-openwork-chat-owner": owner, "x-openwork-chat-relay": "1" }
  for (const denied of [
    {}, { ...headers, origin: "https://example.org" }, { ...headers, origin: "" }, { ...headers, cookie: "test=1" },
    { ...headers, "x-openwork-chat-owner": owner.replace(org, `org_${"3".repeat(26)}`) },
    { ...headers, "x-openwork-chat-owner": `${owner}:other` }, { ...headers, authorization: "unexpected" },
    { ...headers, "x-openwork-chat-relay": "0" },
  ]) assert.equal((await fetch(`${address}/catalog`, { headers: denied })).status, 403)
  const callbacks = [
    ["GET", "/computers"], ["POST", "/execute"], ["GET", "/catalog"], ["GET", "/context"], ["POST", "/changed"],
    ["GET", "/agent/manifest"], ["POST", "/agent/call"], ["POST", "/gateway-token"],
    ["POST", "/skills"], ["POST", "/mcp"], ["POST", "/chat/completions"], ["POST", "/responses"], ["POST", "/messages"], ["POST", "/generate"],
  ]
  for (const [method, path] of callbacks) {
    const wrongMethod = method === "GET" ? "POST" : "GET"
    for (const [url, deniedMethod] of [[path, wrongMethod], [path, "HEAD"], [`${path}?x=1`, method], [`${path}/`, method]]) {
      assert.equal((await fetch(address + url, { method: deniedMethod, headers })).status, 403)
    }
  }
  assert.equal((await fetch(`${address}/other`, { headers })).status, 403)
  assert.equal(calls.length, 0)
  for (const [method, path] of callbacks) {
    const response = await fetch(address + path, { method, headers: { ...headers, "anthropic-beta": beta, "x-api-key": "ignored", "x-openwork-chat-agent-tools": "1" },
      body: method === "POST" ? "{}" : undefined })
    assert.equal(response.headers.get("set-cookie"), null)
    assert.equal(response.headers.get("cache-control"), "no-store")
    assert.deepEqual(await response.json(), {})
  }
  const invalidHeader = await fetch(`${address}/context`, { headers: { ...headers, "x-openwork-chat-agent-tools": "true" } })
  assert.equal(invalidHeader.status, 200)
  await invalidHeader.json()
  const oversized = await fetch(`${address}/messages`, { method: "POST", headers: { ...headers, "anthropic-beta": "a".repeat(1025) }, body: "{}" })
  assert.equal(oversized.status, 200)
  await oversized.json()
  const duplicateStatus = await new Promise((resolve, reject) => {
    const request = httpRequest(`${address}/messages`, { method: "POST", headers: { ...headers, "anthropic-beta": [beta, beta] } }, response => {
      response.resume()
      response.once("end", () => resolve(response.statusCode))
      response.once("error", reject)
    })
    request.once("error", reject)
    request.end("{}")
  })
  assert.equal(duplicateStatus, 200)
  assert.deepEqual(calls, [...callbacks.map(([method, path]) => [
    method, `${origin}${prefix}${path}`, path === "/context" ? "1" : undefined, path === "/messages" ? beta : undefined,
  ]),
    ["GET", `${origin}${prefix}/context`, undefined, undefined],
    ["POST", `${origin}${prefix}/messages`, undefined, undefined],
    ["POST", `${origin}${prefix}/messages`, undefined, undefined],
  ])
})

test("only model limit responses carry safe allowance and retry information to the worker", async t => {
  const headers = {
    "x-should-retry": "false", "retry-after": "60", "x-openwork-usage-state": "blocked",
    "x-openwork-error-code": "openwork_models_allowance_reached", "x-openwork-limit-window-type": "weekly",
    "x-openwork-limit-reset-at": new Date().toISOString(),
  }
  const relay = callbackRelay({ origin: denOrigin(den.serviceDetails.url), org, token: env.OPENWORK_CHAT_DEN_TOKEN,
    request: async (_url, init) => {
      await new Response(init.body).text()
      return Response.json({}, { status: 429, headers: { ...headers, "x-openwork-limit-bucket-id": "internal", "set-cookie": "no" } })
    } })
  relay.listen(0, "127.0.0.1")
  await once(relay, "listening")
  t.after(() => relay.close())
  for (const path of ["responses", "chat/completions", "mcp"]) {
    const response = await fetch(`http://127.0.0.1:${relay.address().port}/v1/internal/cloud-chats/${path}`, {
      method: "POST", headers: { "x-openwork-chat-owner": owner, "x-openwork-chat-relay": "1" }, body: "{}",
    })
    assert.equal(response.status, 429)
    for (const [name, value] of Object.entries(headers)) assert.equal(response.headers.get(name), path === "mcp" ? null : value)
    assert.equal(response.headers.has("x-openwork-limit-bucket-id"), false)
    assert.equal(response.headers.has("set-cookie"), false)
    await response.json()
  }
})

test("relay allows the full Computer dispatch window without extending other callbacks or retrying", { timeout: 5_000 }, async t => {
  // AbortSignal.timeout uses internal timers that the test clock cannot advance.
  t.mock.timers.enable({ apis: ["setTimeout"] })
  t.mock.method(AbortSignal, "timeout", ms => {
    const controller = new AbortController()
    setTimeout(() => controller.abort(new DOMException("Timed out", "TimeoutError")), ms)
    return controller.signal
  })
  const calls = []
  let started = Promise.withResolvers()
  const relay = callbackRelay({ origin: denOrigin(den.serviceDetails.url), org, token: env.OPENWORK_CHAT_DEN_TOKEN, request: async (url, init) => {
    const path = new URL(url).pathname
    calls.push(path)
    if (init.body) await new Response(init.body).text()
    const aborted = Promise.withResolvers()
    init.signal.addEventListener("abort", () => aborted.reject(init.signal.reason), { once: true })
    const result = Promise.withResolvers()
    setTimeout(() => result.resolve(new Response("{}", { headers: { "content-type": "application/json" } })), 275_000)
    started.resolve(init.signal)
    return Promise.race([result.promise, aborted.promise])
  } })
  relay.listen(0, "127.0.0.1")
  await once(relay, "listening")
  t.after(() => {
    relay.close()
    relay.closeAllConnections()
  })
  const prefix = "/v1/internal/cloud-chats"
  const address = `http://127.0.0.1:${relay.address().port}${prefix}`
  const headers = { "x-openwork-chat-owner": owner, "x-openwork-chat-relay": "1" }
  const execute = { method: "POST", headers, body: "{}" }

  const completed = fetch(`${address}/execute`, execute)
  await started.promise
  t.mock.timers.tick(275_000)
  const response = await completed
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), {})

  started = Promise.withResolvers()
  const catalog = fetch(`${address}/catalog`, { headers })
  await started.promise
  t.mock.timers.tick(180_000)
  assert.equal((await catalog).status, 503)

  started = Promise.withResolvers()
  const controller = new AbortController()
  const canceled = fetch(`${address}/execute`, { ...execute, signal: controller.signal })
  const signal = await started.promise
  const disconnected = once(signal, "abort")
  controller.abort()
  await assert.rejects(canceled, { name: "AbortError" })
  await disconnected
  assert.deepEqual(calls, ["/execute", "/catalog", "/execute"].map(path => prefix + path))
})

test("relay flushes native model SSE before completion and aborts upstream on disconnect", { timeout: 5_000 }, async t => {
  const event = "data: first\n\n"
  const { promise: aborted, resolve: signalAborted } = Promise.withResolvers()
  const relay = callbackRelay({ origin: denOrigin(den.serviceDetails.url), org, token: env.OPENWORK_CHAT_DEN_TOKEN, request: async (_url, init) => {
    await new Response(init.body).text()
    init.signal.addEventListener("abort", signalAborted, { once: true })
    const body = new ReadableStream({ start(stream) { stream.enqueue(new TextEncoder().encode(event)) } })
    return new Response(body, { headers: { "content-type": "text/event-stream; charset=utf-8" } })
  } })
  relay.listen(0, "127.0.0.1")
  await once(relay, "listening")
  t.after(() => {
    relay.close()
    relay.closeAllConnections()
  })
  const response = await fetch(`http://127.0.0.1:${relay.address().port}/v1/internal/cloud-chats/responses`, {
    method: "POST", headers: { "x-openwork-chat-owner": owner, "x-openwork-chat-relay": "1" }, body: "{}",
  })
  assert.equal(response.headers.get("content-type"), "text/event-stream")
  const reader = response.body.getReader()
  const chunk = await reader.read()
  assert.equal(new TextDecoder().decode(chunk.value), event)
  await reader.cancel()
  await aborted
})

test("the rollout checks answer every callback the chat worker reads at startup", () => {
  const source = name => readFileSync(new URL(name, import.meta.url), "utf8")
  const reads = [...source("./relay.mjs").match(/const routes = new Set\(\[([^]*?)\]\)/)[1].matchAll(/"(GET \/[a-z/-]+)"/g)].map(([, route]) => route)
  assert.equal(reads.includes("GET /catalog") && reads.includes("GET /agent/manifest"), true)
  for (const fixture of ["./continuity.mjs", "./preflight.mjs"]) {
    for (const route of reads) assert.ok(source(fixture).includes(`"${route}"`), `${fixture} has no answer for ${route}`)
  }
})

test("relay transparently forwards /gateway/api/v1/providers/* requests with short-lived Cloud chat tokens", async t => {
  const calls = []
  const gwOrigin = gatewayOrigin(gateway.serviceDetails.url)
  const providerId = `ipr_${"a".repeat(26)}`
  const pin = "test-persistent:1:" + "a".repeat(64)
  const timeout = t.mock.method(AbortSignal, "timeout")
  const token = `ow_gw_cc_${"A".repeat(32)}.${"B".repeat(43)}`
  const beta = "interleaved-thinking-2025-05-14,thinking-binding-controls-2026-08-01"
  const relay = callbackRelay({
    origin: denOrigin(den.serviceDetails.url),
    gatewayOrigin: gwOrigin,
    org,
    token: env.OPENWORK_CHAT_DEN_TOKEN,
    request: async (url, init) => {
      calls.push({ url, method: init.method, headers: init.headers, body: await new Response(init.body).text() })
      return new Response("data: ok\n\n", {
        status: 200,
        headers: {
          "content-type": "text/event-stream; charset=utf-8",
          "set-cookie": "ignored=1",
          "x-openwork-request-id": "req_fixture",
          "retry-after": "3",
        },
      })
    },
  })
  relay.listen(0, "127.0.0.1")
  await once(relay, "listening")
  t.after(() => relay.close())
  const base = `http://127.0.0.1:${relay.address().port}`
  const baseHeaders = { "x-openwork-chat-owner": owner, "x-openwork-chat-relay": "1" }

  const persistent = { ...baseHeaders, authorization: "Bearer " + token, "x-openwork-persistent": pin }
  for (const [method, path, headers] of [
    ["POST", `/gateway/api/v1/providers/${providerId}/responses`, { ...persistent, "x-openwork-persistent": "invalid" }],
    ["POST", `/gateway/api/v1/providers/${providerId}/responses?extra=1`, persistent],
    ["POST", `/gateway/api/v1/providers/${providerId}/models/responses`, persistent],
    ["POST", `/gateway/api/v1/providers/${providerId}/messages`, persistent],
    ["GET", `/gateway/api/v1/providers/${providerId}/messages`, { ...baseHeaders, "x-api-key": token }],
    ["POST", `/gateway/api/v1/providers/${providerId}/messages`, baseHeaders],
    ["POST", `/gateway/api/v1/providers/${providerId}/messages`, { ...baseHeaders, "x-api-key": "ow_gw_permanent_key_rejected" }],
    ["POST", `/gateway/api/v1/providers/${providerId}/messages`, { ...baseHeaders, "x-api-key": token, authorization: `Bearer ${token}` }],
    ["POST", "/gateway/api/v1/providers/invalid/messages", { ...baseHeaders, "x-api-key": token }],
    ["POST", `/gateway/api/v1/providers/${providerId}/../provider-tests`, { ...baseHeaders, "x-api-key": token }],
    ["POST", `/gateway/api/v1/providers/${providerId}/%2e%2e/provider-tests`, { ...baseHeaders, "x-api-key": token }],
    ["POST", "/gateway/api/v1/provider-tests", { ...baseHeaders, "x-api-key": token }],
  ]) {
    assert.equal((await fetch(base + path, { method, headers, body: method === "POST" ? "{}" : undefined })).status, 403, `${method} ${path}`)
  }
  assert.equal(calls.length, 0)

  const anthropic = await fetch(`${base}/gateway/api/v1/providers/${providerId}/messages`, {
    method: "POST",
    headers: {
      ...baseHeaders,
      "x-api-key": token,
      "anthropic-version": "2023-06-01",
      "anthropic-beta": beta,
      "x-stainless-os": "Linux",
      "content-type": "application/json",
    },
    body: '{"model":"gwm_test"}',
  })
  assert.equal(anthropic.status, 200)
  assert.equal(anthropic.headers.get("content-type"), "text/event-stream")
  assert.equal(anthropic.headers.get("cache-control"), "no-store")
  assert.equal(anthropic.headers.get("set-cookie"), null)
  assert.equal(anthropic.headers.get("x-openwork-request-id"), "req_fixture")
  assert.equal(anthropic.headers.get("retry-after"), "3")
  assert.equal(await anthropic.text(), "data: ok\n\n")

  const gemini = await fetch(`${base}/gateway/api/v1/providers/${providerId}/models/gwm_gemini:streamGenerateContent?alt=sse`, {
    method: "POST",
    headers: { ...baseHeaders, "x-goog-api-key": token, "content-type": "application/json" },
    body: '{"contents":[]}',
  })
  assert.equal(gemini.status, 200)
  await gemini.text()

  assert.equal(calls.length, 2)
  assert.equal(calls[0].url, `${gwOrigin}/api/v1/providers/${providerId}/messages`)
  assert.equal(calls[0].headers["x-api-key"], token)
  assert.equal(calls[0].headers["anthropic-version"], "2023-06-01")
  assert.equal(calls[0].headers["anthropic-beta"], beta)
  assert.equal(calls[0].headers["x-stainless-os"], "Linux")
  assert.equal(calls[0].headers["x-openwork-chat-owner"], undefined)
  assert.equal(calls[0].headers["x-openwork-chat-relay"], undefined)
  assert.equal(calls[0].body, '{"model":"gwm_test"}')

  assert.equal(calls[1].url, `${gwOrigin}/api/v1/providers/${providerId}/models/gwm_gemini:streamGenerateContent?alt=sse`)
  assert.equal(calls[1].headers["x-goog-api-key"], token)
  assert.equal(calls[1].body, '{"contents":[]}')
  const responses = `/api/v1/providers/${providerId}/responses`
  const response = await fetch(base + "/gateway" + responses, { method: "POST", headers: persistent, body: "{}" })
  assert.equal(await response.text(), "data: ok\n\n")
  assert.equal(calls[2].url, gwOrigin + responses)
  assert.equal(calls[2].headers["x-openwork-persistent"], pin)
  assert.deepEqual(timeout.mock.calls.map(call => call.arguments[0]), [180_000, 180_000, 86_400_000])
})

test("shared chat operations pin the existing private runner and the chat port", () => {
  const service = { ...provisionSpec(den, env, gateway), id: "srv-runner", name: "headless-workerd", suspended: "not_suspended" }
  Object.assign(service.serviceDetails, { plan: "2c-4g", url: "headless-workerd-test:10000", envSpecificDetails: {
    startCommand: "exec node ee/apps/headless-runner/scripts/workerd-render.mjs",
    buildCommand: "bash ee/apps/headless-runner/scripts/workerd-install-linux.sh .render-bin",
  } })
  assert.equal(assertFleet(service, den, service.id), service)
  assert.throws(() => assertFleet(service, den))
  assert.throws(() => assertFleet(service, den, "srv-wrong"))
  service.serviceDetails.url = "headless-workerd-test:8080"
  assert.throws(() => assertFleet(service, den, service.id))
})

test("a Web move admits exactly the additional owner on both sides of the relay", async t => {
  const { createHash } = await import("node:crypto")
  const second = `org_${"3".repeat(26)}:usr_${"4".repeat(26)}`
  const hash = createHash("sha256").update(second).digest("hex")
  const settings = { ...env, OPENWORK_CHAT_MEMBER_HASHES: hash }
  const config = fleetConfig(settings)
  assert.equal(config.vars.OPENWORK_CHAT_MEMBER_HASHES, hash)
  assert.equal(fleetConfig({ ...env, OPENWORK_CHAT_MEMBER_HASHES: "none" }).vars.OPENWORK_CHAT_MEMBER_HASHES, "")
  assert.ok(provisionSpec(den, settings, gateway).envVars.some(e => e.key === "OPENWORK_CHAT_MEMBER_HASHES" && e.value === hash))
  assert.equal(JSON.stringify(config).includes(second), false)
  for (const invalid of [second, "*", hash.slice(1), hash + ",", "a".repeat(64) + ",*"]) {
    assert.throws(() => fleetConfig({ ...settings, OPENWORK_CHAT_MEMBER_HASHES: invalid }))
  }

  const seen = []
  const relay = callbackRelay({
    origin: denOrigin(den.serviceDetails.url), org, memberHashes: hash, token: env.OPENWORK_CHAT_DEN_TOKEN,
    request: async (_url, init) => {
      seen.push(init.headers["x-openwork-chat-owner"])
      return Response.json({})
    },
  })
  relay.listen(0, "127.0.0.1")
  await once(relay, "listening")
  t.after(() => relay.close())
  const path = `http://127.0.0.1:${relay.address().port}/v1/internal/cloud-chats/catalog`
  for (const [who, status] of [
    [owner, 200], [second, 200], [second.replace("usr_4", "usr_5"), 403], [second.replace("org_3", "org_4"), 403],
  ]) {
    const response = await fetch(path, { headers: { "x-openwork-chat-owner": who, "x-openwork-chat-relay": "1" } })
    assert.equal(response.status, status)
    await response.text()
  }
  assert.deepEqual(seen, [owner, second])
})
