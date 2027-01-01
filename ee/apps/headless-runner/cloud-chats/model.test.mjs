import assert from "node:assert/strict"
import { Server } from "node:http"
import { Readable } from "node:stream"
import test from "node:test"
import { loadModelCatalog, modelOptions, nativeModel } from "./model.mjs"
import { startTestModel } from "./test-model.mjs"

const env = {
  OPENWORK_CHAT_MODEL_URL: "http://127.0.0.1:12345/v1/",
  OPENWORK_CHAT_MODEL_ID: "local-test",
  OPENWORK_CHAT_MODEL_KEY: "local-only",
}
const url = "http://127.0.0.1:12345/v1/chat/completions"

function input(model = "local-test") {
  return { method: "POST", body: JSON.stringify({ model, stream: true }), headers: { authorization: "Bearer untrusted", cookie: "untrusted" } }
}

test("Anthropic native variants retain explicit effort and summarized display across catalog IDs", () => {
  const ids = ["gwm_anthropic_fixture", "claude-opus-4-6", "claude-fable-5-2"]
  const efforts = ["none", "low", "medium", "high", "xhigh", "max"]
  const { config } = modelOptions({ OPENWORK_CHAT_DEN_URL: "http://127.0.0.1:8789/", OPENWORK_CHAT_CELL_DIGEST: "fixture" }, "org_fixture:usr_fixture", {
    modelId: ids[0], models: ids.map(id => ({ id, name: "Fixture", protocol: "anthropic", variants: efforts.map(effort => ({ id: effort, effort })) })),
  })
  for (const id of ids) assert.deepEqual(config.providers["openwork-anthropic"].models[id].variants, efforts.map(effort => ({
    id: effort, settings: effort === "none" ? { thinking: { type: "disabled" } } : { thinking: { type: "adaptive", display: "summarized" }, effort },
  })))
})

test("the workerd model adapter uses only the configured model endpoint and key", async t => {
  const adapter = modelOptions(env)
  const { providers, model } = adapter.config
  assert.deepEqual(model, { providerID: "openwork", model: "local-test" })
  assert.deepEqual(Object.keys(providers.openwork.models), ["local-test"])
  assert.equal(providers.openwork.settings.baseURL, "http://127.0.0.1:12345/v1")
  const stream = new Response("data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } })
  const outbound = t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, "http://127.0.0.1:12345/v1/chat/completions")
    assert.equal(init.method, "POST")
    assert.equal(init.redirect, "manual")
    assert.deepEqual(JSON.parse(init.body), { model: "local-test", stream: true })
    assert.equal(init.headers.authorization, "Bearer local-only")
    assert.equal(init.headers.cookie, undefined)
    return stream
  })
  for (const other of ["https://example.invalid/v1/chat/completions", `${url}?extra=1`, `${url}/extra`]) {
    assert.equal((await adapter.fetch(other, input())).status, 403)
  }
  assert.equal((await adapter.fetch(url, input("different-model"))).status, 403)
  assert.equal((await adapter.fetch(url, { method: "POST", body: "invalid JSON" })).status, 400)
  assert.equal((await adapter.fetch(url)).status, 403)
  assert.equal(outbound.mock.callCount(), 0)
  assert.equal(await adapter.fetch(new Request(url, input())), stream)
  assert.equal(outbound.mock.callCount(), 1)
  outbound.mock.mockImplementation(async () => Response.redirect("https://example.invalid/", 307))
  assert.equal((await adapter.fetch(url, input())).status, 502)
  assert.equal(outbound.mock.callCount(), 2)
})

test("model URL fails closed when unset, plaintext off-loopback, or ambiguous", () => {
  for (const value of ["", "http://example.invalid/v1", "http://user:pass@localhost/v1", "http://localhost/v1?other", "http://localhost/v1#other"]) {
    assert.throws(() => modelOptions({ ...env, OPENWORK_CHAT_MODEL_URL: value }), /Cloud chat model/)
  }
})

test("managed model calls only the Den service as the configured owner", async t => {
  const managed = {
    OPENWORK_CHAT_DEN_URL: "http://127.0.0.1:9999/",
    OPENWORK_CHAT_DEN_TOKEN: "service-test-token",
    OPENWORK_CHAT_MODEL_ID: "gwm_test-alias",
  }
  const adapter = modelOptions(managed, "org_owner:user_current")
  const baseURL = "http://127.0.0.1:9999/v1/internal/cloud-chats"
  const endpoint = `${baseURL}/chat/completions`
  assert.equal(adapter.config.providers.openwork.settings.baseURL, baseURL)
  assert.doesNotMatch(JSON.stringify(adapter.config), /service-test-token/)
  const outbound = t.mock.method(globalThis, "fetch", async (address, init) => {
    assert.equal(address, endpoint)
    assert.equal(init.headers.authorization, "Bearer service-test-token")
    assert.equal(init.headers["x-openwork-chat-owner"], "org_owner:user_current")
    assert.equal(init.redirect, "manual")
    return new Response("data: [DONE]\n\n")
  })
  const request = input("gwm_test-alias")
  request.headers["x-openwork-chat-owner"] = "org_invalid:user_other"
  assert.equal((await adapter.fetch(`${baseURL}/responses`, request)).status, 403)
  assert.equal((await adapter.fetch(endpoint, input("other-alias"))).status, 403)
  assert.equal(outbound.mock.callCount(), 0)
  assert.equal((await adapter.fetch(endpoint, request)).status, 200)
  assert.equal(outbound.mock.callCount(), 1)
  assert.throws(() => modelOptions(managed), /Cloud chat model/)
  assert.throws(() => modelOptions({ ...managed, OPENWORK_CHAT_DEN_URL: `${baseURL}/` }, "org_owner:user_current"), /Cloud chat model/)
  assert.throws(() => modelOptions({ ...managed, OPENWORK_CHAT_DEN_TOKEN: "" }, "org_owner:user_current"), /Cloud chat model/)
  assert.throws(() => modelOptions({ ...managed, OPENWORK_CHAT_MODEL_URL: "" }, "org_owner:user_current"), /Cloud chat model/)
  assert.equal(modelOptions({ ...managed, ...env }).config.providers.openwork.settings.baseURL, env.OPENWORK_CHAT_MODEL_URL.slice(0, -1))
})

const owner = "org_member:usr_member"
const den = {
  OPENWORK_CHAT_DEN_URL: "http://127.0.0.1:8789/",
  OPENWORK_CHAT_CELL_DIGEST: "unit-scope",
  OPENWORK_CHAT_CATALOG: "1",
  OPENWORK_CHAT_MODEL_ID: "gwm_legacy",
}
const callback = `${den.OPENWORK_CHAT_DEN_URL}v1/internal/cloud-chats`
const catalog = {
  modelId: "gwm_responses",
  models: [
    { id: "gwm_chat", name: "Chat", protocol: "openai" },
    { id: "gwm_chat_second", name: "Chat Second", protocol: "openai" },
    { id: "gwm_responses", name: "Responses", provider: "OpenAI", protocol: "openai-responses" },
    { id: "gwm_messages", name: "Messages", provider: "Anthropic", protocol: "anthropic" },
    { id: "gwm_gemini", name: "Gemini", provider: "Google", protocol: "google" },
  ],
}

test("loads only the configured owner's Den catalog and fails closed", async t => {
  const outbound = t.mock.method(globalThis, "fetch", async (address, init) => {
    assert.equal(address, `${callback}/catalog`)
    assert.equal(init.method, "GET")
    assert.equal(init.redirect, "manual")
    assert.deepEqual(init.headers, {
      "x-openwork-chat-owner": owner, "x-openwork-chat-relay": "1", accept: "application/json",
    })
    return Response.json({ ...catalog, unneeded: true, models: catalog.models.map(model => ({ ...model, baseURL: "https://untrusted.invalid" })) })
  })
  assert.equal(await loadModelCatalog({ ...den, OPENWORK_CHAT_CATALOG: "0" }, owner), undefined)
  assert.equal(await loadModelCatalog({ ...den, ...env }, owner), undefined)
  const unavailable = { code: "cloud_catalog_unavailable", status: 503, retryable: true }
  await assert.rejects(loadModelCatalog({ ...den, OPENWORK_CHAT_DEN_URL: "http://localhost:8789/" }, owner), unavailable)
  await assert.rejects(loadModelCatalog(den, "invalid"), unavailable)
  assert.throws(() => modelOptions(den, owner), /configuration is incomplete/)
  assert.equal(outbound.mock.callCount(), 0)
  assert.deepEqual(await loadModelCatalog(den, owner), catalog)
  assert.equal(outbound.mock.callCount(), 1)

  for (const failure of [
    () => Response.redirect("https://untrusted.invalid/catalog", 307),
    () => new Response("invalid JSON"),
    () => Response.json({ models: null }),
    () => Response.json({ error: "different_error" }, { status: 409 }),
    () => Response.json({ error: "no_models_available" }, { status: 503 }),
    () => { throw new Error("Connection reset") },
  ]) {
    outbound.mock.mockImplementation(async () => failure())
    await assert.rejects(loadModelCatalog(den, owner), unavailable)
  }

  for (const response of [
    ...[400, 401, 403, 404].map(status => new Response(null, { status })),
    Response.json({ error: "cloud_model_not_configured", retryable: false }, { status: 503 }),
    Response.json({ error: "cloud_catalog_unavailable", retryable: false }, { status: 503 }),
    Response.json({ error: "no_models_available" }, { status: 409 }),
    Response.json({ models: [] }),
    Response.json({ modelId: "__proto__", models: [
      { id: "__proto__", name: "Invalid", protocol: "openai" },
      { id: "gwm_bad", name: "Unsupported", protocol: "unknown" },
    ] }),
  ]) {
    outbound.mock.mockImplementation(async () => response)
    await assert.rejects(loadModelCatalog(den, owner), { code: "no_models_available", status: 409, retryable: false })
  }
})

test("drops invalid entries but requires Den to choose a valid default", async t => {
  const model = catalog.models[0]
  const mixed = { ...catalog, models: [null, { ...model, name: "" }, model,
    { ...model, protocol: "anthropic" }, { ...catalog.models[2], limit: { context: -1 } }, catalog.models[4]] }
  const outbound = t.mock.method(globalThis, "fetch", async () => Response.json(mixed))
  await assert.rejects(loadModelCatalog(den, owner), { code: "cloud_catalog_unavailable" })
  assert.throws(() => modelOptions(den, owner, mixed), { code: "cloud_catalog_unavailable" })
  outbound.mock.mockImplementation(async () => Response.json({ ...mixed, models: [...mixed.models, catalog.models[2]] }))
  assert.equal((await loadModelCatalog(den, owner)).modelId, catalog.modelId)
})

test("providerless mode cannot send inference or fall back to a default provider", async t => {
  const outbound = t.mock.method(globalThis, "fetch", () => assert.fail("Unexpected model request"))
  const adapter = modelOptions(den, owner, null)
  assert.deepEqual(adapter.config, { providers: {}, policies: [{ action: "provider.use", resource: "*", effect: "deny" }] })
  assert.deepEqual(adapter.models, { snapshot: false, fetch: false })
  assert.equal((await adapter.fetch(`${callback}/chat/completions`, input("gwm_legacy"))).status, 403)
  assert.equal(outbound.mock.callCount(), 0)
})

test("registers authorized aliases behind four native provider transports", async t => {
  const adapter = modelOptions(den, owner, catalog)
  assert.deepEqual(adapter.config.model, { providerID: "openwork-responses", model: catalog.modelId })
  assert.deepEqual(nativeModel(den, catalog), { providerID: "openwork-responses", id: catalog.modelId })
  assert.deepEqual(nativeModel(den, catalog, "gwm_messages"), { providerID: "openwork-anthropic", id: "gwm_messages" })
  assert.deepEqual(nativeModel(env), { providerID: "openwork", id: env.OPENWORK_CHAT_MODEL_ID })
  for (const id of [null, "", "gwm_legacy", "openwork/gwm_chat", "https://untrusted.invalid", "toString"]) {
    assert.throws(() => nativeModel(den, catalog, id), { status: 400 })
  }
  assert.throws(() => nativeModel(env, undefined, "gwm_chat"), { status: 400 })

  const { providers, policies } = adapter.config
  assert.deepEqual(Object.keys(providers), ["openwork", "openwork-responses", "openwork-anthropic", "openwork-google"])
  assert.deepEqual(policies, [
    { action: "provider.use", resource: "*", effect: "deny" },
    ...Object.keys(providers).map(resource => ({ action: "provider.use", resource, effect: "allow" })),
  ])
  assert.equal(providers.openwork.package, "@ai-sdk/openai-compatible")
  assert.deepEqual(Object.keys(providers.openwork.models), ["gwm_chat", "gwm_chat_second"])
  assert.equal(providers["openwork-responses"].package, "@ai-sdk/openai")
  assert.equal(providers["openwork-responses"].models.gwm_responses.name, "Responses")
  assert.equal(providers["openwork-anthropic"].package, "@ai-sdk/anthropic")
  assert.equal(providers["openwork-anthropic"].models.gwm_messages.name, "Messages")

  const routes = new Map([
    ["gwm_chat", ["/chat/completions", { messages: [] }]],
    ["gwm_chat_second", ["/chat/completions", { messages: [] }]],
    ["gwm_responses", ["/responses", { input: [] }]],
    ["gwm_messages", ["/messages", { messages: [], max_tokens: 1024 }]],
  ])
  const outbound = t.mock.method(globalThis, "fetch", async (address, options) => {
    const body = JSON.parse(options.body)
    const [path, params] = routes.get(body.model)
    assert.equal(address, callback + path)
    assert.deepEqual(body, { model: body.model, stream: true, ...params })
    assert.deepEqual(options.headers, {
      "x-openwork-chat-owner": owner, "x-openwork-chat-relay": "1",
      "content-type": "application/json", accept: "text/event-stream, application/json",
    })
    assert.equal(options.method, "POST")
    assert.equal(options.redirect, "manual")
    return new Response(`data: ${body.model}\n\n`, { headers: { "content-type": "text/event-stream" } })
  })
  for (const [id, [path, params]] of routes) {
    const request = input(id)
    request.body = JSON.stringify({ model: id, stream: true, ...params })
    request.headers["x-api-key"] = "untrusted"
    request.headers["x-openwork-chat-owner"] = "org_other:usr_other"
    request.headers["x-openwork-chat-relay"] = "untrusted"
    for (const forbidden of ["/catalog", "/messages?beta=true", `${path}?x=1`, `${path}/`, "/responses/other", ...["/chat/completions", "/responses", "/messages"].filter(other => path !== other)]) {
      assert.equal((await adapter.fetch(callback + forbidden, request)).status, 403)
    }
    const response = await adapter.fetch(callback + path, request)
    assert.equal(response.headers.get("content-type"), "text/event-stream")
    assert.equal(await response.text(), `data: ${id}\n\n`)
  }
  assert.equal((await adapter.fetch(`${callback}/responses`, input("gwm_legacy"))).status, 403)
  assert.equal(outbound.mock.callCount(), routes.size)
})

test("uses Desktop's thinking-block compatibility for opaque Claude aliases and relays only Anthropic's beta header", async t => {
  const [openai, , , anthropic] = catalog.models
  const scoped = { modelId: anthropic.id, models: [
    { ...anthropic, compatibility: { supportsThinkingBlockBinding: true, unrelated: "ignored" } },
    { ...anthropic, id: "gwm_disabled", compatibility: { supportsThinkingBlockBinding: false } },
    { ...anthropic, id: "gwm_unspecified" },
    { ...openai, compatibility: { supportsThinkingBlockBinding: true } },
  ] }
  const outbound = t.mock.method(globalThis, "fetch", async () => Response.json(scoped))
  const adapter = modelOptions(den, owner, await loadModelCatalog(den, owner))
  const { models } = adapter.config.providers["openwork-anthropic"]
  assert.deepEqual(models[anthropic.id].compatibility, { supportsThinkingBlockBinding: true })
  assert.deepEqual(models.gwm_disabled.compatibility, { supportsThinkingBlockBinding: false })
  assert.equal(models.gwm_unspecified.compatibility, undefined)
  assert.equal(adapter.config.providers.openwork.models[openai.id].compatibility, undefined)

  const beta = "interleaved-thinking-2025-05-14,thinking-binding-controls-2026-08-01"
  outbound.mock.mockImplementation(async () => Response.json({}))
  for (const [model, path, expectedBeta] of [[anthropic, "/messages", beta], [openai, "/chat/completions", null]]) {
    const init = input(model.id)
    Object.assign(init.headers, { "Anthropic-Beta": beta, "anthropic-version": "untrusted", "x-api-key": "untrusted" })
    assert.equal((await adapter.fetch(callback + path, init)).status, 200)
    const sent = new Headers(outbound.mock.calls.at(-1).arguments[1].headers)
    assert.equal(sent.get("anthropic-beta"), expectedBeta)
    for (const name of ["authorization", "cookie", "x-api-key", "anthropic-version"]) assert.equal(sent.get(name), null)
  }
})

test("registers catalog capabilities, limits, and provider-native variant settings", async t => {
  const enriched = {
    ...catalog,
    models: catalog.models.map(model => ({
      ...model,
      limit: model.id === "gwm_chat_second" ? { output: 8_192 } : { context: 200_000, output: null },
      capabilities: model.id === "gwm_chat_second" ? { attachment: false } : {
        tools: false, temperature: false, attachment: true, reasoning: true, input: ["text", "pdf", "image"], output: ["text"],
      },
      variants: model.id === "gwm_chat_second" ? [] : [{ id: "high_effort", effort: "high" }],
    })),
  }
  t.mock.method(globalThis, "fetch", async () => Response.json(enriched))
  assert.deepEqual(await loadModelCatalog(den, owner), enriched)
  const { providers } = modelOptions(den, owner, enriched).config
  for (const [providerID, id, settings] of [
    ["openwork", "gwm_chat", { reasoningEffort: "high" }],
    ["openwork-responses", "gwm_responses", { reasoningEffort: "high", reasoningSummary: "auto", include: ["reasoning.encrypted_content"] }],
    ["openwork-anthropic", "gwm_messages", { effort: "high", thinking: { type: "adaptive", display: "summarized" } }],
    ["openwork-google", "gwm_gemini", { thinkingConfig: { includeThoughts: true, thinkingLevel: "high" } }],
  ]) {
    const model = providers[providerID].models[id]
    assert.deepEqual(model.limit, { context: 200_000, output: 1_024 })
    assert.deepEqual(model.capabilities, { tools: false, temperature: false, reasoning: { supported: true }, input: ["text", "pdf", "image"], output: ["text", "reasoning"] })
    assert.deepEqual(model.variants, [{ id: "high_effort", settings }])
  }
  assert.deepEqual(providers.openwork.models.gwm_chat_second, {
    name: "Chat Second", capabilities: { tools: true, input: ["text"] }, limit: { context: 32_000, output: 8_192 }, variants: [],
  })
  assert.deepEqual(modelOptions(den, owner, catalog).config.providers.openwork.models.gwm_chat, {
    name: "Chat", capabilities: { tools: true }, limit: { context: 32_000, output: 1_024 },
  })
})

test("validates new metadata without forwarding unexpected model or variant fields", async t => {
  const model = catalog.models[0]
  const payload = metadata => ({ modelId: model.id, models: [{ ...model, ...metadata }] })
  const response = t.mock.method(globalThis, "fetch", async () => Response.json(payload({
    limit: { context: 128_000, futureLimit: "unused" },
    capabilities: { tools: true, unknown: "unused" },
    variants: [{ id: "low", effort: "low", settings: { apiKey: "unused" }, body: { model: "unused" } }],
  })))
  assert.deepEqual(await loadModelCatalog(den, owner), payload({ limit: { context: 128_000 }, capabilities: { tools: true }, variants: [{ id: "low", effort: "low" }] }))
  for (const metadata of [
    { limit: [] }, { limit: { context: -1 } }, { limit: { output: 0 } }, { limit: { output: 1.5 } },
    { limit: { context: 100_000_001 } }, { limit: { context: "128000" } },
    { capabilities: { tools: 0 } }, { capabilities: [] },
    { capabilities: { input: ["text", "url"] } }, { capabilities: { output: ["text", "text"] } },
    { variants: {} }, { variants: [{ id: "bad/id", effort: "low" }] },
    { variants: [{ id: "x".repeat(41), effort: "low" }] },
    { variants: [{ id: "low", effort: "unsupported" }] },
    { variants: [{ id: "low", effort: "low" }, { id: "low", effort: "high" }] },
    { capabilities: { reasoning: false }, variants: [{ id: "low", effort: "low" }] },
  ]) {
    response.mock.mockImplementation(async () => Response.json(payload(metadata)))
    await assert.rejects(loadModelCatalog(den, owner), { code: "no_models_available" })
    assert.throws(() => modelOptions(den, owner, payload(metadata)), { code: "no_models_available" })
  }
})

test("Gemini only wraps the authorized model URL for the private generation callback", async t => {
  const adapter = modelOptions(den, owner, catalog)
  const id = "gwm_gemini"
  assert.deepEqual(nativeModel(den, catalog, id), { providerID: "openwork-google", id })
  const provider = adapter.config.providers["openwork-google"]
  assert.equal(provider.package, "@ai-sdk/google")
  assert.equal(provider.settings.baseURL, callback)
  assert.deepEqual(Object.keys(provider.models), [id])

  const streaming = `/models/${id}:streamGenerateContent?alt=sse`
  const unary = `/models/${id}:generateContent`
  const payload = { contents: [{ role: "user", parts: [{ text: "Gemini input" }] }], generationConfig: { maxOutputTokens: 42 } }
  const headers = { "x-goog-api-key": "untrusted", cookie: "untrusted", "x-openwork-chat-owner": "org_other:usr_other" }
  const request = { method: "POST", body: JSON.stringify(payload), headers }
  const outbound = t.mock.method(globalThis, "fetch", async (address, options) => {
    assert.equal(address, `${callback}/generate`)
    assert.equal(options.method, "POST")
    assert.equal(options.redirect, "manual")
    assert.deepEqual(options.headers, {
      "x-openwork-chat-owner": owner, "x-openwork-chat-relay": "1",
      "content-type": "application/json", accept: "text/event-stream, application/json",
    })
    const { stream } = JSON.parse(options.body)
    return stream ? new Response("data: {}\n\n", { headers: { "content-type": "text/event-stream" } }) : Response.json({ candidates: [] })
  })
  for (const path of ["/generate", unary + "?alt=sse", streaming + "&extra=1", streaming.replace("alt=sse", "alt=json"),
    streaming.replace(id, "gwm_chat"), unary.replace(id, "gwm_not_granted"), `/models/${id}:streamGenerateContent`]) {
    assert.equal((await adapter.fetch(callback + path, request)).status, 403)
  }
  assert.equal((await adapter.fetch(`https://untrusted.invalid${streaming}`, request)).status, 403)
  assert.equal((await adapter.fetch(callback + streaming)).status, 403)
  for (const invalidBody of ["invalid JSON", "[]", "null"]) {
    assert.equal((await adapter.fetch(callback + streaming, { ...request, body: invalidBody })).status, 400)
  }
  assert.equal(outbound.mock.callCount(), 0)
  assert.equal(await (await adapter.fetch(callback + streaming, request)).text(), "data: {}\n\n")
  assert.deepEqual(await (await adapter.fetch(callback + unary, request)).json(), { candidates: [] })
  assert.deepEqual(outbound.mock.calls.map(({ arguments: [, options] }) => JSON.parse(options.body)), [
    { model: id, body: payload, stream: true },
    { model: id, body: payload, stream: false },
  ])
})

test("test model emits deterministic SSE and relays the supplied read result", async t => {
  let handler
  t.mock.method(Server.prototype, "listen", function (port, host) {
    assert.equal(port, 0)
    assert.equal(host, "127.0.0.1")
    handler = this.listeners("request")[0]
    queueMicrotask(() => this.emit("listening"))
    return this
  })
  t.mock.method(Server.prototype, "address", () => ({ port: 12345 }))
  t.mock.method(Server.prototype, "close", callback => callback())
  const fixture = await startTestModel()
  t.after(() => fixture.close())
  assert.equal(fixture.url, "http://127.0.0.1:12345/v1")

  async function request(messages, options = {}) {
    const req = Readable.from([Buffer.from(JSON.stringify({ model: "local-test", stream: true, messages, ...options }))])
    req.url = "/v1/chat/completions"
    req.method = "POST"
    const chunks = []
    let status, headers
    await handler(req, {
      writeHead(code, head) { status = code; headers = head },
      write(chunk) { chunks.push(chunk) },
      end(chunk) { chunks.push(chunk) },
    })
    if (status !== 200) return { status }
    assert.match(headers["content-type"], /^text\/event-stream/)
    const events = chunks.join("").trim().split("\n\n")
    assert.equal(events.pop(), "data: [DONE]")
    return events.map(event => JSON.parse(event.slice(6)).choices[0])
  }

  const echo = [{ role: "user", content: [{ type: "text", text: "demonstration marker" }] }]
  const expectedEcho = await request(echo)
  assert.deepEqual(await request(echo), expectedEcho)
  assert.equal(expectedEcho[1].delta.content, "Echo: demonstration marker")
  assert.equal(expectedEcho[2].finish_reason, "stop")
  const marker = await request([{ role: "user", content: "Echo exactly this marker: proof-123" }])
  assert.equal(marker[1].delta.content, "proof-123")

  const read = { role: "user", content: "Please read `/shared/notes.txt`." }
  const events = await request([read], { tools: [{ type: "function", function: { name: "read" } }] })
  assert.equal(events[2].finish_reason, "tool_calls")
  const [call] = events[1].delta.tool_calls
  assert.equal(call.function.name, "read")
  assert.deepEqual(JSON.parse(call.function.arguments), { path: "/shared/notes.txt" })
  const assistant = { role: "assistant", tool_calls: [call] }
  for (const content of ["laptop marker\nline 2", "studio marker", "Permission denied"]) {
    const tool = { role: "tool", content, tool_call_id: call.id }
    const result = await request([read, assistant, tool])
    assert.equal(result[1].delta.content, content)
    assert.equal(result[2].finish_reason, "stop")
    const next = await request([read, assistant, tool, ...echo])
    assert.equal(next[1].delta.content, "Echo: demonstration marker")
  }
  assert.deepEqual(await request(echo, { model: "different" }), { status: 404 })
  assert.deepEqual(await request(echo, { stream: false }), { status: 400 })
})

test("gateway models forward natively to /gateway/api/v1/providers/:providerId/* with a cached short-lived token and all protocol headers", async t => {
  const providerAnthropic = `ipr_${"a".repeat(26)}`
  const providerOpenAi = `ipr_${"b".repeat(26)}`
  const providerGoogle = `ipr_${"c".repeat(26)}`
  const gwCatalog = {
    modelId: "gwm_messages",
    models: [
      { id: "gwm_chat", name: "Chat", protocol: "openai", gatewayProviderId: providerOpenAi },
      { id: "gwm_responses", name: "Responses", protocol: "openai-responses", gatewayProviderId: providerOpenAi },
      { id: "gwm_messages", name: "Messages", protocol: "anthropic", gatewayProviderId: providerAnthropic },
      { id: "gwm_gemini", name: "Gemini", protocol: "google", gatewayProviderId: providerGoogle },
    ],
  }
  const token1 = `ow_gw_cc_${"A".repeat(32)}.${"B".repeat(43)}`
  const token2 = `ow_gw_cc_${"C".repeat(32)}.${"D".repeat(43)}`
  let tokenCount = 0
  let failNextOnce = false
  const gatewayCalls = []
  const outbound = t.mock.method(globalThis, "fetch", async (address, options) => {
    if (address === `${callback}/catalog`) return Response.json(gwCatalog)
    if (address === `${callback}/gateway-token`) {
      assert.equal(options.method, "POST")
      assert.equal(options.headers["x-openwork-chat-owner"], owner)
      assert.equal(options.headers["x-openwork-chat-relay"], "1")
      tokenCount++
      return Response.json({ token: tokenCount === 1 ? token1 : token2, expiresAt: Date.now() + 300_000 })
    }
    const headers = new Headers(options.headers)
    gatewayCalls.push({ address, headers: Object.fromEntries(headers), body: options.body })
    if (failNextOnce) {
      failNextOnce = false
      return Response.json({ error: { code: "invalid_api_key", message: "Expired" } }, { status: 401 })
    }
    return new Response("data: ok\n\n", { headers: { "content-type": "text/event-stream" } })
  })

  const loaded = await loadModelCatalog(den, owner)
  assert.deepEqual(loaded, gwCatalog)
  const adapter = modelOptions(den, owner, loaded)

  // Anthropic forwards all protocol headers (anthropic-beta, anthropic-version, x-stainless-*) and raw body untouched
  const beta = "interleaved-thinking-2025-05-14,thinking-binding-controls-2026-08-01"
  const anthropicRaw = '{"model":"gwm_messages","thinking":{"type":"adaptive","block_binding":{"prefix_mismatch_behavior":"drop_block"}},"messages":[]}'
  const anthropicRes = await adapter.fetch(`${callback}/messages`, {
    method: "POST",
    headers: {
      "anthropic-beta": beta,
      "anthropic-version": "2023-06-01",
      "x-stainless-os": "Linux",
      "x-api-key": "openwork-chat",
      cookie: "untrusted",
    },
    body: anthropicRaw,
  })
  assert.equal(anthropicRes.status, 200)
  assert.equal(tokenCount, 1)

  // OpenAI Responses reuses cached token
  const responsesRes = await adapter.fetch(`${callback}/responses`, {
    method: "POST",
    headers: { authorization: "Bearer openwork-chat", "openai-beta": "responses=v1" },
    body: '{"model":"gwm_responses","input":"hi"}',
  })
  assert.equal(responsesRes.status, 200)
  assert.equal(tokenCount, 1)

  // Google Gemini sends raw body directly to :streamGenerateContent?alt=sse without envelope wrapping
  const geminiRaw = '{"contents":[{"role":"user","parts":[{"text":"hi"}]}]}'
  const geminiRes = await adapter.fetch(`${callback}/models/gwm_gemini:streamGenerateContent?alt=sse`, {
    method: "POST",
    headers: { "x-goog-api-key": "openwork-chat" },
    body: geminiRaw,
  })
  assert.equal(geminiRes.status, 200)
  assert.equal(tokenCount, 1)

  // Cached token returning 401 invalid_api_key refreshes once and retries
  failNextOnce = true
  const retriedRes = await adapter.fetch(`${callback}/chat/completions`, {
    method: "POST",
    headers: { authorization: "Bearer openwork-chat" },
    body: '{"model":"gwm_chat","messages":[]}',
  })
  assert.equal(retriedRes.status, 200)
  assert.equal(tokenCount, 2)

  // Upstream provider 401 (provider_authentication_failed) is NOT retried
  outbound.mock.mockImplementation(async (address) => {
    if (address === `${callback}/gateway-token`) assert.fail("Must not refresh token for upstream provider 401")
    return Response.json({ error: { code: "provider_authentication_failed" } }, { status: 401 })
  })
  const provider401 = await adapter.fetch(`${callback}/messages`, {
    method: "POST",
    body: '{"model":"gwm_messages","messages":[]}',
  })
  assert.equal(provider401.status, 401)
  assert.equal(tokenCount, 2)

  assert.equal(gatewayCalls[0].address, `http://127.0.0.1:8789/gateway/api/v1/providers/${providerAnthropic}/messages`)
  assert.equal(gatewayCalls[0].headers["x-api-key"], token1)
  assert.equal(gatewayCalls[0].headers["anthropic-beta"], beta)
  assert.equal(gatewayCalls[0].headers["anthropic-version"], "2023-06-01")
  assert.equal(gatewayCalls[0].headers["x-stainless-os"], "Linux")
  assert.equal(gatewayCalls[0].headers.cookie, undefined)
  assert.equal(gatewayCalls[0].body, anthropicRaw)

  assert.equal(gatewayCalls[1].address, `http://127.0.0.1:8789/gateway/api/v1/providers/${providerOpenAi}/responses`)
  assert.equal(gatewayCalls[1].headers.authorization, `Bearer ${token1}`)
  assert.equal(gatewayCalls[1].headers["openai-beta"], "responses=v1")

  assert.equal(gatewayCalls[2].address, `http://127.0.0.1:8789/gateway/api/v1/providers/${providerGoogle}/models/gwm_gemini:streamGenerateContent?alt=sse`)
  assert.equal(gatewayCalls[2].headers["x-goog-api-key"], token1)
  assert.equal(gatewayCalls[2].body, geminiRaw)

  assert.equal(gatewayCalls[3].headers.authorization, `Bearer ${token1}`)
  assert.equal(gatewayCalls[4].headers.authorization, `Bearer ${token2}`)
})
