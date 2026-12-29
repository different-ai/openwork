import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { DEFAULT_API_URL, readStore, writeStore, type Profile } from "../src/config.ts"
import type { Context } from "../src/context.ts"
import { openDevAccount, type DevAccount } from "../src/dev-account.ts"
import { harness } from "./harness.ts"

const token = "synthetic-cli-token"
const key = "ow_gw_synthetic_gateway_key"
const gateway = "https://models.openworklabs.com"
const inventory = "/v1/inference-providers?scope=usable&provision=false"
const settings = "/v1/org?view=settings"
const connect = "/v1/inference-providers/ipr_chat/connect"
const selected = { model: "gwm_chat", messages: [{ role: "user", content: "Synthetic prompt" }], stream: true }

function provider(id: string, sdk: string) {
  const api = `${gateway}/api/v1/providers/ipr_${id}`
  return {
    id: `ipr_${id}`, name: `Provider ${id}`, source: "openwork_gateway", status: "active", credentialStatus: "ready",
    providerConfig: { npm: `@ai-sdk/${sdk}`, api, options: { baseURL: api, headers: { "x-secret": token } } },
    models: [{
      id: `gwm_${id}`, name: `Model ${id}`, upstreamModelId: "private-upstream-id",
      config: { modalities: { output: ["text"] }, limit: { context: 128000, output: 4096 }, headers: { authorization: token } },
    }],
    authorizationRequests: [{ models: [{ id: "gwm_needs_login", name: "Pending" }] }],
    pinnedModelIds: ["gwm_pinned"],
  }
}

type Call = { url: string; path: string; headers: Headers; init: RequestInit }
type Handler = (request: Call) => Response | Promise<Response> | undefined

/** Uses only the harness's temporary profile store and an injected, offline fetch implementation. */
function fixture() {
  const cli = harness()
  const profile: Profile = {
    accessToken: token, baseUrl: DEFAULT_API_URL, user: { id: "user_1", email: "member@example.test" },
    orgId: "org_one", orgSlug: "first", createdAt: "2026-01-01T00:00:00Z", expiresAt: null,
  }
  const saved = { active: "current", profiles: { current: profile, second: { ...profile, accessToken: "different" } } }
  const save = () => writeStore(cli.io, saved)
  save()
  const context: Context = {
    io: cli.io, args: [], json: false,
    flags: {
      json: false, force: false, dryRun: false, everyone: false, all: false, reset: false, lock: false, unlock: false,
      pending: false, mine: false, start: false, createTeam: false, clear: false,
    },
  }
  const registry = [
    provider("chat", "openai-compatible"), provider("messages", "anthropic"), provider("openai", "openai"), provider("google", "google"),
  ]
  const calls: Call[] = []
  const state: { handle: Handler } = { handle: () => undefined }
  cli.io.fetch = async (input, init = {}) => {
    const url = new URL(String(input))
    const path = url.pathname + url.search
    const headers = new Headers(init.headers)
    const request = { url: url.href, path, headers, init }
    calls.push(request)
    const intercepted = state.handle(request)
    if (intercepted) return intercepted
    if (url.origin === gateway) return Response.json({ result: "test" })
    if (url.origin !== DEFAULT_API_URL) return new Response(null, { status: 404 })
    if (path === "/v1/me") return Response.json({ user: profile.user, session: { token } })
    if (path === "/v1/me/orgs") return Response.json({
      orgs: [{ id: "org_one", slug: "first" }, { id: "org_two", slug: "second" }], activeOrgId: "org_two",
    })
    if (path === settings) return Response.json({
      organization: { id: headers.get("x-openwork-org-id") }, currentMember: { id: "member_1", userId: "user_1" },
      features: { openworkModules: true },
    })
    if (path === inventory) return Response.json({ inferenceProviders: registry })
    const selectedProvider = registry.find(row => path === `/v1/inference-providers/${row.id}/connect`)
    if (selectedProvider) return Response.json({ inferenceProvider: { ...selectedProvider, apiKey: key, apiKeys: { INTERNAL_KEY: key } } })
    return new Response(null, { status: 404 })
  }
  return { cli, context, profile, saved, save, registry, calls, state, open: () => openDevAccount(context) }
}

function infer(account: DevAccount, signal = new AbortController().signal) {
  return account.request(account.models[0]!, "/chat/completions", JSON.stringify(selected), signal)
}

test("startup reads the saved account and usable aliases without connecting, sending prompts or changing profiles", async () => {
  const f = fixture()
  const before = readFileSync(f.cli.profilesPath, "utf8")
  const account = await f.open()
  assert.equal(account.userId, "user_1")
  assert.equal(account.memberId, "member_1")
  assert.equal(account.organizationId, "org_one")
  assert.deepEqual(account.models.map(model => model.model), ["gwm_chat", "gwm_messages", "gwm_openai", "gwm_google"])
  assert.deepEqual(account.models[0], {
    provider: "ipr_chat", model: "gwm_chat", name: "Model chat", providerName: "Provider chat",
    npm: "@ai-sdk/openai-compatible", context: 128000, output: 4096,
  })
  assert.doesNotMatch(JSON.stringify(account), /synthetic|authorization|apiKey|providerConfig|upstream|pending|pinned|example.test|openworklabs/i)
  assert.equal(readFileSync(f.cli.profilesPath, "utf8"), before)
  assert.deepEqual(f.calls.map(call => call.path), ["/v1/me", "/v1/me/orgs", settings, inventory])
  for (const { url, path, headers, init } of f.calls) {
    assert.equal(url, DEFAULT_API_URL + path)
    assert.equal(init.method, "GET")
    assert.equal(init.redirect, "error")
    assert.equal(init.cache, "no-store")
    assert.equal(init.body, undefined)
    assert.equal(headers.get("authorization"), `Bearer ${token}`)
    assert.equal(headers.get("x-openwork-org-id"), path === "/v1/me" ? null : "org_one")
  }
  assert.deepEqual([...f.cli.out, ...f.cli.err, ...f.cli.started], [])
})

const effective = (flag: unknown) => Response.json({
  organization: { id: "org_one", features: { openworkModules: true } },
  currentMember: { id: "member_1", userId: "user_1" },
  features: { openworkModules: flag },
})

test("only a literal true effective module grant enables connected previews, before inventory or connect", async () => {
  const f = fixture()
  f.cli.io.env.VITE_OPENWORK_MODULES_DEV = "1"
  for (const flag of [false, null, "true", 1, {}, undefined]) {
    f.state.handle = call => call.path === settings ? effective(flag) : undefined
    await assert.rejects(f.open(), { code: flag === false ? "dev_modules_disabled" : "dev_modules_unverified" })
  }
  for (const answer of [() => new Response(null, { status: 503 }), () => new Response("{"), () => Promise.reject(new Error(token))]) {
    f.state.handle = call => call.path === settings ? answer() : undefined
    await assert.rejects(f.open(), { code: "dev_account_failed" })
  }
  assert.ok(f.calls.every(call => ["/v1/me", "/v1/me/orgs", settings].includes(call.path)))
})

test("revocation or verification failure retires discovery, dispatch, writes and Gateway until restart", async () => {
  for (const check of ["verify", "confirmMember", "request"] as const) {
    for (const [answer, code] of [
      [() => effective(false), "dev_modules_disabled"],
      [() => effective(undefined), "dev_modules_unverified"],
      [() => new Response(null, { status: 502 }), "dev_account_failed"],
    ] as const) {
      const f = fixture()
      const account = await f.open()
      f.state.handle = call => call.path === settings ? answer() : undefined
      await assert.rejects(check === "request" ? infer(account) : account[check](), { code })
      assert.equal(account.revoked.aborted, true)
      f.state.handle = () => undefined
      await assert.rejects(infer(account), { code })
      await assert.rejects(account.confirmMember(), { code })
      assert.ok(f.calls.every(call => call.init.method === "GET" && call.path !== connect))
    }
  }
})

test("revocation during credential lookup or while awaiting Gateway blocks delivery", async () => {
  for (const phase of ["connect", "response"]) {
    const f = fixture()
    const account = await f.open()
    let revoked = false
    let cancelled = false
    f.state.handle = call => {
      if (phase === "connect" && call.path === connect) revoked = true
      if (revoked && call.path === settings) return effective(false)
      if (call.init.method !== "POST") return
      revoked = true
      return new Response(new ReadableStream({ cancel() { cancelled = true } }), { headers: { "content-type": "application/json" } })
    }
    await assert.rejects(infer(account), { code: "dev_modules_disabled" })
    assert.equal(f.calls.some(call => call.init.method === "POST"), phase === "response")
    assert.equal(cancelled, phase === "response")
  }
})

test("a failed live member check cancels pending streamed bytes immediately", async () => {
  const f = fixture()
  const account = await f.open()
  let cancelled = false
  f.state.handle = call => call.init.method === "POST" ? new Response(new ReadableStream({
    cancel() { cancelled = true },
  }), { headers: { "content-type": "text/event-stream" } }) : undefined
  const response = await infer(account)
  const pending = assert.rejects(response.text(), { code: "dev_modules_disabled" })
  f.state.handle = call => call.path === settings ? effective(false) : undefined
  await assert.rejects(account.confirmMember(), { code: "dev_modules_disabled" })
  await pending
  assert.equal(cancelled, true)
})

test("explicit org selection must be an actual membership, and missing selections never fall back to another org", async () => {
  const f = fixture()
  f.context.flags.org = "second"
  assert.equal((await f.open()).organizationId, "org_two")
  f.context.flags.org = "missing"
  await assert.rejects(f.open(), { code: "dev_account_changed" })
  delete f.context.flags.org
  f.profile.orgId = "org_gone"
  f.save()
  await assert.rejects(f.open(), { code: "dev_account_changed" })
  f.profile.orgId = null
  f.save()
  assert.equal((await f.open()).organizationId, "org_two")
  assert.equal(readStore(f.cli.io).profiles.current?.orgId, null)
})

test("OpenWork Models from the OpenRouter catalog use Gateway Chat Completions on both reads", async () => {
  const f = fixture()
  const row = provider("chat", "openai-compatible")
  row.providerConfig.npm = "@openrouter/ai-sdk-provider"
  f.registry.splice(0, f.registry.length, row)
  const account = await f.open()
  assert.equal(account.models[0]?.npm, "@ai-sdk/openai-compatible")
  const response = await infer(account)
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { result: "test" })
  assert.equal(f.calls.at(-2)?.url, gateway + "/api/v1/providers/ipr_chat/chat/completions")
  assert.equal(f.calls.at(-2)?.headers.get("authorization"), "Bearer " + key)
})

test("only supported, active, ready text grants with exact trusted destinations enter the picker", async () => {
  const f = fixture()
  const row = provider("chat", "openai-compatible")
  const variants = [
    { ...row, status: "disabled" }, { ...row, source: "external" }, { ...row, credentialStatus: "member_auth_required" },
    { ...row, id: "ipr_../bad" }, { ...row, models: [] }, provider("bad", "unapproved"),
    ...["gwm_../bad", "real-upstream-id"].map(id => ({ ...row, models: [{ id }] })),
    { ...row, models: [{ id: "gwm_old", config: { status: "deprecated" } }] },
    { ...row, models: [{ id: "gwm_image", config: { modalities: { output: ["image"] } } }] },
    ...["https://models.openworklabs.com.evil.test", "https://models.openworklabs.com@evil.test", "http://models.openworklabs.com"]
      .map(origin => ({ ...row, providerConfig: { npm: row.providerConfig.npm, api: origin + "/api/v1/providers/ipr_chat" } })),
    { ...row, providerConfig: { ...row.providerConfig, api: row.providerConfig.api + "?secret=" + token } },
    { ...row, providerConfig: { ...row.providerConfig, options: { baseURL: "https://blocked.test" } } },
  ]
  f.state.handle = ({ path }) => path === inventory ? Response.json({ inferenceProviders: variants }) : undefined
  await assert.rejects(f.open(), { code: "dev_models_empty" })
  variants.push({ ...row, name: token, models: [{ ...row.models[0]!, name: key }] })
  const account = await f.open()
  assert.equal(account.models.length, 1)
  assert.equal(account.models[0]?.name, "gwm_chat")
  assert.equal(account.models[0]?.providerName, "ipr_chat")
})

test("sign-in sources, untrusted API URLs, and expired profiles fail before sending any credential", async () => {
  const f = fixture()
  for (const variable of ["OPENWORK_API_KEY", "OPENWORK_API_TOKEN"]) {
    f.cli.io.env[variable] = "override"
    await assert.rejects(f.open(), { code: "dev_profile_required" })
    delete f.cli.io.env[variable]
  }
  for (const baseUrl of ["http://api.openworklabs.com", DEFAULT_API_URL + "@evil.test", DEFAULT_API_URL + "/redirect", "https://den.test"]) {
    f.profile.baseUrl = baseUrl
    f.save()
    await assert.rejects(f.open(), { code: "dev_account_origin" })
  }
  f.profile.baseUrl = DEFAULT_API_URL
  f.profile.expiresAt = "2001-01-01T00:00:00Z"
  f.save()
  await assert.rejects(f.open(), { code: "sign_in_expired" })
  assert.equal(f.calls.length, 0)
})

test("a changed profile, token, user, or saved org cannot transfer an existing preview", async () => {
  for (const change of ["profile", "token", "user", "org"]) {
    const f = fixture()
    const account = await f.open()
    if (change === "profile") f.saved.active = "second"
    if (change === "token") f.profile.accessToken = "new-token"
    if (change === "user") f.profile.user.id = "someone_else"
    if (change === "org") f.profile.orgId = "org_two"
    f.save()
    await assert.rejects(infer(account), { code: "dev_account_changed" })
    assert.equal(f.calls.length, 4)
  }
})

test("simultaneous checks share a single read, while each later check still verifies the current member", async () => {
  const f = fixture()
  const account = await f.open()
  await Promise.all([account.verify(), account.verify(), account.verify()])
  assert.equal(f.calls.length, 7)
  const liveMember = { id: "member_1", userId: "user_1" }
  for (const [path, body] of [
    ["/v1/me", { user: { id: "user_2" } }],
    ["/v1/me/orgs", { orgs: [] }],
    ["/v1/me/orgs", { orgs: [{ id: "org_one", membershipId: "member_rejoined" }] }],
    [settings, { organization: { id: "org_two" }, currentMember: liveMember }],
    [settings, { organization: { id: "org_one" }, currentMember: { ...liveMember, userId: "user_2" } }],
    [settings, { organization: { id: "org_one" }, currentMember: { ...liveMember, id: "member_rejoined" } }],
  ] as const) {
    const current = await f.open()
    f.state.handle = call => call.path === path ? Response.json({ ...body, features: { openworkModules: true } }) : undefined
    await assert.rejects(infer(current), { status: 403, code: "dev_account_changed" })
    assert.equal(current.revoked.aborted, true)
    f.state.handle = () => undefined
  }
  assert.ok(f.calls.every(call => call.init.method === "GET" && !call.path.endsWith("/connect")))
})

test("all four provider protocols use fresh grants, the exact Gateway alias and server-side headers only", async () => {
  const f = fixture()
  const account = await f.open()
  for (const [index, suffix, auth] of [
    [0, "/chat/completions", "authorization"], [1, "/messages", "x-api-key"], [2, "/responses", "authorization"],
    [3, "/models/gwm_google:generateContent", "x-goog-api-key"], [3, "/models/gwm_google:streamGenerateContent?alt=sse", "x-goog-api-key"],
  ] as const) {
    const model = account.models[index]!
    const body = JSON.stringify(index === 3 ? { contents: [] } : { model: model.model, stream: true })
    const signal = new AbortController().signal
    const response = await account.request(model, suffix, body, signal)
    assert.deepEqual(await response.json(), { result: "test" })
    const call = f.calls.at(-2)!
    assert.deepEqual(f.calls.slice(-8).map(item => item.path), [
      "/v1/me", "/v1/me/orgs", settings, inventory, `/v1/inference-providers/${model.provider}/connect`,
      settings, `/api/v1/providers/${model.provider}${suffix}`, settings,
    ])
    assert.equal(call.url, `${gateway}/api/v1/providers/${model.provider}${suffix}`)
    assert.equal(call.init.method, "POST")
    assert.equal(call.init.body, body)
    assert.equal(call.init.signal?.aborted, false)
    assert.equal(call.init.redirect, "error")
    assert.equal(call.headers.get(auth), auth === "authorization" ? `Bearer ${key}` : key)
    assert.equal(call.headers.get("anthropic-version"), index === 1 ? "2023-06-01" : null)
    assert.equal(call.headers.get("x-openwork-gateway-request-model"), model.model)
    assert.equal(call.headers.get("x-openwork-org-id"), null)
    assert.doesNotMatch(JSON.stringify([...call.headers]), /synthetic-cli|x-secret/)
  }
  assert.deepEqual(readStore(f.cli.io), f.saved)
})

test("requests cannot target an unadvertised route, a different body model, or a modified public descriptor", async () => {
  const f = fixture()
  const account = await f.open()
  const [chat, , , google] = account.models
  for (const suffix of ["/responses", "/messages", "/chat/completions?key=secret", "/../chat/completions", "//evil.test/"]) {
    await assert.rejects(account.request(chat!, suffix, JSON.stringify(selected), new AbortController().signal), { code: "dev_model_request" })
  }
  for (const body of ["[]", "bad", "{}", JSON.stringify({ model: "gwm_pinned" })]) {
    await assert.rejects(account.request(chat!, "/chat/completions", body, new AbortController().signal), { code: "dev_model_request" })
  }
  await assert.rejects(account.request(google!, "/models/gwm_chat:generateContent", "{}", new AbortController().signal), { code: "dev_model_request" })
  chat!.model = "gwm_ungranted"
  await assert.rejects(infer(account), { code: "dev_model_unavailable" })
  assert.equal(f.calls.length, 4)
})

test("grant removal, wrong provider, changed protocol, secret type, or Gateway destination stop before inference", async () => {
  const f = fixture()
  const account = await f.open()
  const row = { ...f.registry[0]!, apiKey: key }
  f.state.handle = call => call.path === inventory ? Response.json({ inferenceProviders: [] }) : undefined
  await assert.rejects(infer(account), { code: "dev_model_unavailable" })
  assert.equal(f.calls.at(-1)?.path, inventory)
  for (const inferenceProvider of [
    { ...row, models: [] }, { ...row, id: "ipr_other" }, { ...row, apiKey: token }, { ...row, credentialStatus: "member_auth_required" },
    { ...row, providerConfig: { ...row.providerConfig, npm: "@ai-sdk/openai" } },
    { ...row, providerConfig: { npm: row.providerConfig.npm, api: "https://inference.openworklabs.com/api/v1/providers/ipr_chat" } },
    { ...row, providerConfig: { npm: row.providerConfig.npm, api: "https://evil.test/api/v1/providers/ipr_chat" } },
  ]) {
    f.state.handle = call => call.path === connect ? Response.json({ inferenceProvider }) : undefined
    await assert.rejects(infer(account), { status: 403, code: "dev_model_unavailable" })
  }
  f.state.handle = call => {
    if (call.path === connect) { f.saved.active = "second"; f.save() }
    return undefined
  }
  await assert.rejects(infer(account), { code: "dev_account_changed" })
  assert.ok(f.calls.every(call => call.init.method === "GET"))
})

test("Den and Gateway failures expose only safe status; redirects are never followed", async () => {
  const f = fixture()
  const account = await f.open()
  const secret = token + key
  for (const status of [401, 403, 429, 502, 307]) {
    const errorResponse = () => new Response(secret, { status, statusText: secret, headers: { location: "https://evil.test", "set-cookie": secret } })
    f.state.handle = call => call.path === connect ? errorResponse() : undefined
    await assert.rejects(infer(account), error => {
      assert.equal((error as { status: number }).status, status === 307 ? 502 : status)
      assert.doesNotMatch(String(error) + JSON.stringify(error), /synthetic/)
      return true
    })
    f.state.handle = call => call.init.method === "POST" ? errorResponse() : undefined
    if (status === 307) await assert.rejects(infer(account), { code: "dev_gateway_failed" })
    else {
      const response = await infer(account)
      assert.equal(response.status, status)
      assert.equal(await response.text(), "")
      assert.deepEqual([...response.headers], [])
      assert.equal(response.statusText, "")
    }
  }
  for (const failure of [connect, "/api/v1/providers/ipr_chat/chat/completions"]) {
    f.state.handle = call => call.path === failure ? Promise.reject(new Error(secret)) : undefined
    await assert.rejects(infer(account), error => {
      assert.doesNotMatch(String(error) + JSON.stringify(error), /synthetic/)
      return true
    })
  }
  f.state.handle = call => call.init.method === "POST" ? new Response(secret, { headers: { "content-type": "text/html" } }) : undefined
  await assert.rejects(infer(account), { code: "dev_gateway_failed" })
  f.state.handle = call => call.path === "/v1/me" ? Promise.reject(new Error(secret)) : undefined
  await assert.rejects(infer(account), error => {
    assert.doesNotMatch(String(error) + JSON.stringify(error), /synthetic/)
    return true
  })
  assert.equal(account.revoked.aborted, true)
  assert.ok(f.calls.every(call => call.init.redirect === "error" && !call.url.includes("evil.test")))
  assert.deepEqual([...f.cli.out, ...f.cli.err], [])
})

test("SSE streams immediately and preserves UTF-8 bytes, without forwarding credential-bearing headers", async () => {
  const f = fixture()
  const account = await f.open()
  let source!: ReadableStreamDefaultController<Uint8Array>
  f.state.handle = call => call.init.method === "POST" ? new Response(new ReadableStream<Uint8Array>({
    start(controller) { source = controller },
  }), { headers: { "content-type": "text/event-stream; charset=utf-8", "x-secret": key, "set-cookie": token } }) : undefined
  const response = await infer(account)
  assert.equal(response.headers.get("content-type"), "text/event-stream")
  assert.doesNotMatch(JSON.stringify([...response.headers]), /synthetic/)
  const reader = response.body!.getReader()
  const first = Buffer.from("data: first\n\n")
  source.enqueue(first)
  assert.deepEqual(Buffer.from((await reader.read()).value!), first)
  const next = Buffer.from("data: 🖊\n\ndata: [DONE]\n\n")
  source.enqueue(next.subarray(0, 7))
  source.enqueue(next.subarray(7))
  source.close()
  const rest: Uint8Array[] = []
  for (;;) {
    const chunk = await reader.read()
    if (chunk.done) break
    rest.push(chunk.value)
  }
  assert.deepEqual(Buffer.concat(rest), next)
})

test("switching profiles during the Gateway POST cancels the response before returning any body", async () => {
  const f = fixture()
  const account = await f.open()
  let cancelled = false
  f.state.handle = call => {
    if (call.init.method !== "POST") return undefined
    f.saved.active = "second"
    f.save()
    return new Response(new ReadableStream({ cancel() { cancelled = true } }), { headers: { "content-type": "application/json" } })
  }
  await assert.rejects(infer(account), { status: 403, code: "dev_account_changed" })
  assert.equal(cancelled, true)
  assert.equal(f.calls.at(-1)?.init.method, "POST")
})

for (const buffered of [false, true]) {
  test(`a profile switch between SSE chunks blocks ${buffered ? "buffered" : "in-flight"} bytes and cancels the upstream without a remote check`, async () => {
    const f = fixture()
    const account = await f.open()
    let cancelled = false
    let source!: ReadableStreamDefaultController<Uint8Array>
    f.state.handle = call => call.init.method === "POST" ? new Response(new ReadableStream<Uint8Array>({
      start(controller) { source = controller },
      cancel() { cancelled = true },
    }), { headers: { "content-type": "text/event-stream" } }) : undefined
    const response = await infer(account)
    const requests = f.calls.length
    const reader = response.body!.getReader()
    const first = Buffer.from("data: first\n\n")
    source.enqueue(first)
    assert.deepEqual(Buffer.from((await reader.read()).value!), first)
    const next = Buffer.from("data: confidential to the original account\n\n")
    if (buffered) source.enqueue(next)
    const pending = buffered ? undefined : reader.read()
    await new Promise(resolve => setImmediate(resolve))
    f.saved.active = "second"
    f.save()
    if (!buffered) source.enqueue(next)
    await assert.rejects(pending ?? reader.read(), { status: 403, code: "dev_account_changed" })
    assert.equal(cancelled, true)
    assert.equal(f.calls.length, requests)
  })
}

test("a secret echoed across SSE chunks or a JSON value fails closed without leaking the key or token", async () => {
  const f = fixture()
  const account = await f.open()
  for (const value of [token, key]) {
    for (const type of ["text/event-stream", "application/json"]) {
      const chunks = type === "text/event-stream"
        ? ["data: safe\n\ndata: " + value.slice(0, 3), value.slice(3, -1), value.slice(-1) + "\n\n"]
        : [JSON.stringify({ result: value })]
      f.state.handle = call => call.init.method === "POST" ? new Response(ReadableStream.from(chunks.map(chunk => Buffer.from(chunk))), {
        headers: { "content-type": type },
      }) : undefined
      const response = await infer(account)
      let output = ""
      await assert.rejects(async () => {
        for await (const bytes of response.body!) output += Buffer.from(bytes).toString()
      }, { code: "dev_gateway_failed" })
      assert.doesNotMatch(output, /synthetic|ow_gw/)
    }
  }
})

test("cancellation stops verification, connect, and an in-flight response stream", async () => {
  const f = fixture()
  const account = await f.open()
  await assert.rejects(infer(account, AbortSignal.abort()), { name: "AbortError" })
  assert.equal(f.calls.length, 4)
  const during = new AbortController()
  f.state.handle = call => {
    if (call.path === connect) during.abort()
    return undefined
  }
  await assert.rejects(infer(account, during.signal), { name: "AbortError" })
  assert.ok(f.calls.every(call => call.init.method === "GET"))
  const streaming = new AbortController()
  let cancelled = false
  f.state.handle = call => call.init.method === "POST" ? new Response(new ReadableStream({ cancel() { cancelled = true } }), {
    headers: { "content-type": "text/event-stream" },
  }) : undefined
  const response = await infer(account, streaming.signal)
  const pending = response.text()
  await new Promise(resolve => setImmediate(resolve))
  streaming.abort()
  await assert.rejects(pending, { name: "AbortError" })
  assert.equal(cancelled, true)

  // Dropping a streaming response must also cancel the upstream even if a first token never arrives.
  cancelled = false
  const abandoned = await infer(account)
  await abandoned.body!.cancel()
  assert.equal(cancelled, true)
})
