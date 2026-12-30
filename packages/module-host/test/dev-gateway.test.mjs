import assert from "node:assert/strict"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { request } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { DEFAULT_API_URL, writeStore } from "../../cli/src/config.ts"
import { openDevAccount } from "../../cli/src/dev-account.ts"
import { connect } from "../client.mjs"
import { serveGateway } from "../dev/gateway.mjs"
import { localServices } from "../dev/worker-client.mjs"
import { publish, review } from "../source/build.mjs"

const models = ["openai-compatible", "openai", "anthropic", "google"].map((providerName, i) => ({
  provider: "ipr_" + i, model: "gwm_model_" + i, name: "Example " + i, providerName, npm: "@ai-sdk/" + providerName,
  context: 128_000, output: 1024,
}))
const suffixes = ["/chat/completions", "/responses", "/messages", "/models/gwm_model_3:generateContent"]
const prompt = "What color was approved?"
const messages = [{ role: "user", content: prompt }]
const googlePrompt = { contents: [{ role: "user", parts: [{ text: prompt }] }] }
const googleStream = "/models/gwm_model_3:streamGenerateContent?alt=sse"
const secret = "fixture-credential-should-stay-private"

async function fixture(t, answer, chosen = models[0], grants = models) {
  const calls = []
  const account = {
    userId: "user", organizationId: "team", token: secret, verify: async () => {},
    models: grants.map(model => ({ ...model, apiKey: secret, providerConfig: { headers: { authorization: secret } } })),
    async request(...args) {
      const [model, suffix, body, signal] = args
      calls.push({ model, suffix, body: JSON.parse(body), signal, count: args.length })
      return answer(calls.at(-1))
    },
  }
  const bridge = await serveGateway(account, chosen)
  t.after(bridge.close)
  const { token, origin } = bridge.gateway
  function post(i = 0, overrides = {}) {
    const { path, method = "POST", headers = {}, body } = overrides
    const url = origin + (path ?? "/providers/" + models[i].provider + suffixes[i])
    const auth = i === 3 ? { "x-goog-api-key": token } : i === 2 ? { "x-api-key": token } : { authorization: "Bearer " + token }
    return fetch(url, { method, headers: { "content-type": "application/json", ...auth, ...headers },
      body: body ?? JSON.stringify(i === 3 ? googlePrompt : { model: models[i].model, stream: true, messages }) })
  }
  return { ...bridge, calls, post }
}

test("the native engine gets an ephemeral loopback credential and a projected model catalog", async t => {
  const { gateway } = await fixture(t, () => {}, models[1])
  assert.match(gateway.origin, /^http:\/\/127\.0\.0\.1:\d+$/)
  assert.match(gateway.token, /^[\w-]{43}$/)
  assert.deepEqual(JSON.parse(JSON.stringify(gateway)), {
    token: gateway.token, origin: gateway.origin, models, chosen: { provider: "ipr_1", model: "gwm_model_1" },
  })
  const second = await fixture(t, () => {})
  assert.notEqual(gateway.token, second.gateway.token)
  assert.equal((await second.post(0, { headers: { authorization: "Bearer " + gateway.token } })).status, 401)
  await assert.rejects(serveGateway({ models }, { ...models[0], model: "gwm_unlisted" }), { status: 403 })
  await assert.rejects(serveGateway({ models: [{ ...models[0], npm: "arbitrary" }] }, models[0]), { status: 400 })
})

test("changing the native selection cannot redirect extension calls or add an ungranted alias", async t => {
  const extra = { ...models[0], model: "gwm_alternate" }
  const { gateway, post, generate, calls } = await fixture(t,
    () => Response.json({ choices: [{ message: { content: "teal" } }] }), models[0], [...models, extra])
  gateway.models[0].model = "gwm_unlisted"
  gateway.chosen.model = extra.model
  const switchTo = model => post(0, { body: JSON.stringify({ model, messages }) })
  assert.equal((await switchTo("gwm_unlisted")).status, 403)
  assert.equal((await switchTo(extra.model)).status, 200)
  assert.equal(await generate(prompt, t.signal), "teal")
  assert.deepEqual(calls.map(call => call.model), [extra, models[0]])
})

test("native chat selects the requested grant, streams raw bytes before completion and strips custom headers",
  { timeout: 5000 }, async t => {
    const raw = Buffer.from(": heartbeat\r\n\r\ndata: {\"delta\":\"🔵\"}\n\ndata: [DONE]\n\n")
    const split = raw.indexOf("🔵") + 1
    let stream
    const { calls, post } = await fixture(t, () => new Response(new ReadableStream({
      start(controller) { stream = controller; stream.enqueue(raw.subarray(0, split)) },
    }), { headers: {
      "content-type": "text/event-stream; charset=utf-8", "set-cookie": secret, "x-upstream": secret,
      "access-control-allow-origin": "*", location: "https://example.invalid",
    } }))
    for (const i of [0, 1, 2, 3]) {
      const suffix = i === 3 ? googleStream : suffixes[i]
      const response = await post(i, {
        path: "/providers/" + models[i].provider + suffix,
        headers: { "x-openwork-org-id": "other", "x-opencode-session": "other", cookie: secret },
      })
      assert.equal(response.status, 200)
      assert.equal(response.headers.get("cache-control"), "no-store")
      assert.equal(response.headers.get("content-type"), "text/event-stream")
      for (const header of ["set-cookie", "x-upstream", "access-control-allow-origin", "location"]) {
        assert.equal(response.headers.get(header), null)
      }
      const reader = response.body.getReader()
      const first = await reader.read()
      assert.deepEqual(Buffer.from(first.value), raw.subarray(0, split))
      stream.enqueue(raw.subarray(split))
      stream.close()
      const chunks = [first.value]
      for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) chunks.push(chunk.value)
      assert.deepEqual(Buffer.concat(chunks), raw)
      assert.equal(calls[i].count, 4)
      assert.deepEqual(calls[i].model, models[i])
      assert.equal(calls[i].suffix, suffix)
      assert.deepEqual(calls[i].body, i === 3 ? googlePrompt : { model: models[i].model, stream: true, messages })
    }
  })

test("Google uses only the granted model in the path and an exact operation and query", async t => {
  const answer = { candidates: [{ content: { parts: [{ text: "teal" }] } }] }
  const { post, calls, gateway } = await fixture(t, () => Response.json(answer))
  assert.deepEqual(await (await post(3)).json(), answer)
  assert.equal(calls[0].suffix, suffixes[3])
  assert.deepEqual(calls[0].body, googlePrompt)
  const path = "/providers/ipr_3"
  for (const suffix of [
    googleStream + "&key=" + gateway.token, googleStream + "&alt=sse", googleStream.replace("alt=sse", "alt=json"),
    "/models/gwm_model_3:streamGenerateContent", suffixes[3] + "?alt=sse", suffixes[3] + "?key=" + gateway.token,
    "/models/gwm_model_3:countTokens", "/models/gwm_model_3%2Fother:generateContent", "/v1beta" + suffixes[3],
  ]) assert.equal((await post(3, { path: path + suffix })).status, 404)
  for (const model of [null, "gwm_model_3", "gwm_model_1"]) {
    assert.equal((await post(3, { body: JSON.stringify({ ...googlePrompt, model }) })).status, 400)
  }
  assert.equal((await post(3, { path: path + "/models/gwm_unlisted:generateContent" })).status, 403)
  assert.equal((await post(3, { path: "/providers/ipr_1/models/gwm_model_1:generateContent" })).status, 403)
  assert.equal((await post(3, { path: path + "/responses", body: '{"model":"gwm_model_3"}' })).status, 403)
  assert.equal((await post(3, { headers: { "x-goog-api-key": "wrong" } })).status, 401)
  assert.equal((await post(3, { headers: { authorization: "Bearer " + gateway.token } })).status, 401)
  assert.equal(calls.length, 1)
})

test("native Anthropic variants normalize to the account's messages endpoint only", async t => {
  const { post, calls } = await fixture(t, () => Response.json({}))
  const send = suffix => post(2, { path: "/providers/ipr_2" + suffix })
  for (const path of ["/messages", "/messages?beta=true", "/v1/messages", "/v1/messages?beta=true"]) {
    assert.equal((await send(path)).status, 200)
  }
  for (const path of ["/messages?beta=false", "/messages?beta=true&beta=true", "/v1/messages?key=test", "/v1/messages/"]) {
    assert.equal((await send(path)).status, 404)
  }
  assert.equal((await post(0, { path: "/providers/ipr_0/v1/messages?beta=true" })).status, 403)
  assert.deepEqual(calls.map(call => call.suffix), Array(4).fill("/messages"))
})

test("requests cannot use another host, origin, credential, model or path", async t => {
  const { post, gateway, calls } = await fixture(t, () => Response.json({}))
  const denied = [
    [{ method: "OPTIONS" }, 404],
    [{ headers: { origin: gateway.origin } }, 403],
    [{ headers: { origin: "https://example.invalid" } }, 403],
    [{ headers: { authorization: "" } }, 401],
    [{ headers: { authorization: "Bearer " + "a".repeat(43) } }, 401],
    [{ headers: { "x-api-key": "other" } }, 401],
    [{ headers: { "content-type": "text/plain" } }, 415],
    [{ headers: { "content-encoding": "gzip" } }, 415],
    [{ body: "{" }, 400],
    [{ body: "null" }, 400],
    [{ body: '{"model":["gwm_model_0"]}' }, 400],
    [{ body: '{"model":"gwm_model_0","stream":1}' }, 400],
    [{ body: '{"model":"gwm_model_1"}' }, 403],
    [{ body: '{"model":"gwm_model_0","model":"gwm_unlisted"}' }, 403],
    [{ path: "/providers/ipr_0/responses" }, 403],
    [{ path: "/providers/ipr_0/chat/completions?key=test" }, 404],
    [{ path: "/providers/ipr_0/v1/chat/completions" }, 404],
    [{ path: "/providers/ipr_0/chat%2Fcompletions" }, 404],
    [{ path: "/providers/ipr_0/chat/completions/" }, 404],
    [{ path: "/providers/ipr_0/connect" }, 404],
  ]
  for (const [options, status] of denied) {
    const response = await post(0, options)
    assert.equal(response.status, status, JSON.stringify(options))
    assert.equal(response.headers.get("access-control-allow-origin"), null)
    assert.ok((await response.json()).error.code)
  }
  const send = headers => new Promise((resolve, reject) => {
    const req = request(gateway.origin + "/providers/ipr_0/chat/completions", { method: "POST", headers: {
      authorization: "Bearer " + gateway.token, "content-type": "application/json", ...headers,
    } }, res => { res.resume(); resolve(res.statusCode) })
    req.once("error", reject)
    req.end('{"model":"gwm_model_0"}')
  })
  assert.equal(await send({ host: "example.invalid" }), 403)
  assert.equal(await send({ "content-length": 64 * 1024 * 1024 + 1 }), 413)
  assert.equal(calls.length, 0)
})

test("nonstream generation speaks each granted protocol and excludes reasoning and tool calls", async t => {
  const answers = [
    { choices: [{ message: { content: "  teal\nblue ", reasoning: "hidden" } }] },
    { output: [{ type: "reasoning", content: [{ type: "output_text", text: "hidden" }] }, { type: "message", content: [
      { type: "output_text", text: "teal" }, { type: "refusal", text: "hidden" }, { type: "output_text", text: "blue" },
    ] }] },
    { content: [{ type: "text", text: "teal" }, { type: "thinking", text: "hidden" }, { type: "text", text: "blue" }] },
    { candidates: [{ content: { parts: [{ thought: true, text: "hidden" }, { text: "teal" }, { functionCall: {} }, { text: "blue" }] } }] },
  ]
  const bodies = [
    { model: models[0].model, messages, stream: false },
    { model: models[1].model, input: prompt, stream: false, store: false },
    { model: models[2].model, messages, stream: false, max_tokens: models[2].output },
    { contents: [{ role: "user", parts: [{ text: prompt }] }] },
  ]
  for (const [i, chosen] of models.entries()) {
    const { generate, calls } = await fixture(t, () => Response.json(answers[i]), chosen)
    assert.equal(await generate(prompt, t.signal), "teal\nblue")
    assert.equal(calls.length, 1)
    assert.deepEqual(calls[0].model, chosen)
    assert.equal(calls[0].suffix, suffixes[i])
    assert.deepEqual(calls[0].body, bodies[i])
  }
})

test("generation refuses malformed, blank and oversized content before returning it to an extension", async t => {
  let result
  const { generate, calls } = await fixture(t, () => result)
  for (const value of [null, "", "   ", "a".repeat(16_385)]) await assert.rejects(generate(value, t.signal), { status: 400 })
  assert.equal(calls.length, 0)
  for (const body of ["not json", JSON.stringify({}), ...[{}, null, " ", "a".repeat(32_769), "a".repeat(1_048_577)]
    .map(content => JSON.stringify({ choices: [{ message: { content } }] }))]) {
    result = new Response(body)
    await assert.rejects(generate(prompt, t.signal), { status: 502, code: "gateway_unavailable" })
  }
})

test("the account checks every native and extension request and errors disclose no upstream details", async t => {
  let reply = () => Response.json({ choices: [{ message: { content: "teal" } }] })
  const { post, generate, calls } = await fixture(t, () => reply())
  assert.equal(await generate(prompt, t.signal), "teal")
  assert.equal((await (await post()).json()).choices[0].message.content, "teal")
  for (const [status, next] of [
    [403, () => { throw Object.assign(new Error(secret), { status: 403 }) }],
    [429, () => new Response(secret, { status: 429, headers: { "set-cookie": secret } })],
    [502, () => { throw new Error(secret) }],
    [502, () => Response.redirect("https://example.invalid")],
    [502, () => new Response(secret, { headers: { "content-type": "text/html" } })],
  ]) {
    reply = next
    const response = await post()
    assert.equal(response.status, status)
    assert.ok(!(await response.text()).includes(secret))
    assert.equal(response.headers.get("set-cookie"), null)
    await assert.rejects(generate(prompt, t.signal), error => error.status === status && !error.message.includes(secret))
  }
  assert.equal(calls.length, 12)
})

test("disconnect and shutdown cancel native streams and extension requests", { timeout: 5000 }, async t => {
  const aborted = Promise.withResolvers()
  const { post, generate, close, calls } = await fixture(t, ({ signal }) => {
    signal.addEventListener("abort", aborted.resolve, { once: true })
    return new Response(new ReadableStream({ start(controller) { controller.enqueue(Buffer.from(": start\n\n")) } }),
      { headers: { "content-type": "text/event-stream" } })
  })
  const response = await post()
  await response.body.cancel()
  await aborted.promise
  assert.ok(calls[0].signal.aborted)
  const controller = new AbortController()
  const first = generate(prompt, controller.signal)
  controller.abort()
  await assert.rejects(first, { name: "AbortError" })
  assert.ok(calls[1].signal.aborted)
  const second = assert.rejects(generate(prompt, t.signal), { name: "AbortError" })
  await close()
  await second
  assert.ok(calls[2].signal.aborted)
  await assert.rejects(generate(prompt, t.signal), { name: "AbortError" })
  assert.equal(calls.length, 3)
})

// Keep the real profile resolver, grants, worker, RPC transport and SQLite.
// Only the remote Den and Gateway endpoints are simulated.
async function offlineAccount(homeDir) {
  const user = { id: "user_one", email: "member@example.test" }
  const org = { id: "org_one", slug: "one" }
  const api = "https://models.openworklabs.com/api/v1/providers/ipr_chat"
  const provider = {
    id: "ipr_chat", name: "Chat", source: "openwork_gateway", status: "active", credentialStatus: "ready",
    providerConfig: { npm: "@ai-sdk/openai-compatible", api }, models: [{ id: "gwm_chat", name: "Example" }],
  }
  const state = { member: true, granted: true, modules: true, inferences: [] }
  const io = {
    homeDir, env: {},
    async fetch(url, { method, headers, body }) {
      if (url === api + "/chat/completions") {
        assert.equal(method, "POST")
        assert.equal(new Headers(headers).get("authorization"), "Bearer ow_gw_fixture_key")
        const payload = JSON.parse(body)
        if (state.limited) return new Response(secret, { status: 429 })
        state.inferences.push(payload)
        return payload.stream
          ? new Response("data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } })
          : Response.json({ choices: [{ message: { content: "Approved teal." } }] })
      }
      assert.equal(method, "GET")
      assert.equal(new Headers(headers).get("authorization"), "Bearer " + secret)
      const location = new URL(url)
      assert.equal(location.origin, DEFAULT_API_URL)
      switch (location.pathname) {
        case "/v1/me": return Response.json({ user })
        case "/v1/me/orgs": return Response.json({ orgs: state.member ? [org] : [], activeOrgId: org.id })
        case "/v1/org": return Response.json({
          organization: org, currentMember: { userId: user.id, id: "member_one" }, features: { openworkModules: state.modules },
        })
        case "/v1/inference-providers": return Response.json({ inferenceProviders: state.granted ? [provider] : [] })
        case "/v1/inference-providers/ipr_chat/connect":
          return Response.json({ inferenceProvider: { ...provider, apiKey: "ow_gw_fixture_key" } })
        default: assert.fail("Unexpected remote request")
      }
    },
  }
  writeStore(io, { active: "synthetic", profiles: { synthetic: {
    user, baseUrl: DEFAULT_API_URL, orgId: org.id, orgSlug: org.slug, accessToken: secret, expiresAt: null,
  } } })
  return { account: await openDevAccount({ io, flags: {} }), state }
}

test("a reviewed Handoff server and native chat share one CLI account, with isolated SQLite and durable replay", async t => {
  const cleanup = new AsyncDisposableStack()
  t.after(() => cleanup.disposeAsync())
  const home = await mkdtemp(join(tmpdir(), "openwork-gateway-"))
  cleanup.defer(() => rm(home, { recursive: true, force: true }))
  const release = await review(fileURLToPath(new URL("../../../examples/modules/composition/functions.json", import.meta.url)))
  const directory = join(home, "approved")
  const database = join(home, "modules.sqlite")
  const { digest } = release
  await publish(release, digest, directory)
  const { account, state } = await offlineAccount(home)
  const { gateway, close, generate } = await serveGateway(account, account.models[0])
  cleanup.defer(close)
  const { userId, organizationId, verify } = account
  const localAccount = { userId, organizationId, installation: "dev-workspace" }
  const options = { directory, digest, database, localAccount, speech: false, inference: true }
  async function start(file = database) {
    const worker = await localServices({ ...options, database: file }, { verify, generate }, join(home, "worker"))
    cleanup.defer(worker.close)
    const { binding } = worker
    for (const credential of [secret, "ow_gw_fixture_key", gateway.token]) {
      assert.ok(!JSON.stringify(binding).includes(credential))
    }
    const client = connect(binding.origin, binding.token)
    cleanup.defer(client.close)
    return { client, worker }
  }
  const { worker, client } = await start()
  const { operations, identity } = await client.discover()
  assert.deepEqual(identity, { org: organizationId, actor: userId, member: userId, kind: "person", app: localAccount.installation })
  assert.ok(operations.every(operation => !operation.tool && !operation.action.startsWith("gateway.")))
  const api = Object.fromEntries(operations.map(operation => [operation.export, operation.action]))
  const id = "note"
  assert.deepEqual(await client.call(api.saveHandoff, { id, text: prompt, revision: 0 }), { text: prompt, revision: 1, member: userId })
  const summarize = remote => remote.call(api.summarize, { id }, { request: "same-request" })
  const expected = { summary: "Approved teal.", revision: 1, cents: 0 }
  assert.deepEqual(await summarize(client), expected)
  assert.deepEqual(await summarize(client), expected)
  assert.deepEqual(state.inferences, [{ model: "gwm_chat", stream: false, messages }])
  await worker.close()
  const other = await start(join(home, "other.sqlite"))
  assert.deepEqual(await other.client.call(api.readHandoff, { id }), { text: "", revision: 0, member: userId })
  await other.worker.close()
  const restarted = await start()
  assert.notEqual(restarted.worker.binding.token, worker.binding.token)
  assert.deepEqual(await restarted.client.call(api.downloadHandoff, { id }), { text: prompt, revision: 1 })
  assert.deepEqual(await summarize(restarted.client), expected)
  assert.equal(state.inferences.length, 1)

  const chat = () => fetch(gateway.origin + "/providers/ipr_chat/chat/completions", {
    method: "POST", headers: { authorization: "Bearer " + gateway.token, "content-type": "application/json" },
    body: JSON.stringify({ model: "gwm_chat", stream: true, messages }),
  })
  assert.equal(await (await chat()).text(), "data: [DONE]\n\n")
  assert.deepEqual(state.inferences[1], { model: "gwm_chat", stream: true, messages })
  state.limited = true
  await assert.rejects(restarted.client.call(api.summarize, { id }), { code: "request_limited", status: 429 })
  state.limited = false
  state.granted = false
  assert.equal((await chat()).status, 403)
  await assert.rejects(restarted.client.call(api.summarize, { id }), { code: "operation_denied" })
  state.member = false
  await assert.rejects(summarize(restarted.client), { status: 403 })
  assert.equal(state.inferences.length, 2)
  await restarted.worker.close()

  const db = new DatabaseSync(database, { readOnly: true })
  cleanup.defer(() => db.close())
  const rows = db.prepare("SELECT * FROM results WHERE operation='gateway.chat@1'").all()
  assert.equal(rows.length, 1)
  const receipt = JSON.parse(rows[0].output)
  assert.equal(receipt.result, expected.summary)
  assert.equal(receipt.cents, 0)
  assert.match(receipt.operation, /^[a-f0-9]{64}$/)
  const audit = db.prepare("SELECT org,actor,member,app FROM audit WHERE operation='gateway.chat@1' AND status='succeeded'").all()
  assert.deepEqual(audit.map(row => ({ ...row })), [{ org: organizationId, actor: userId, member: userId, app: localAccount.installation }])
  const bytes = await readFile(database)
  for (const credential of [secret, "ow_gw_fixture_key", gateway.token, worker.binding.token]) assert.ok(!bytes.includes(credential))
})

for (const clientOnly of [true, false]) {
  test(`a ${clientOnly ? "client-only" : "tool-enabled"} preview retires on loss of the member module grant`, async t => {
    const cleanup = new AsyncDisposableStack()
    t.after(() => cleanup.disposeAsync())
    const home = await mkdtemp(join(tmpdir(), "openwork-grant-"))
    cleanup.defer(() => rm(home, { recursive: true, force: true }))
    const file = clientOnly ? "board.json" : "functions.json"
    const release = await review(fileURLToPath(new URL("../../../examples/modules/composition/" + file, import.meta.url)))
    const directory = join(home, "approved")
    const { digest } = release
    await publish(release, digest, directory)
    const { account, state } = await offlineAccount(home)
    const relay = await serveGateway(account, account.models[0])
    cleanup.defer(relay.close)
    const { organizationId, userId, verify, confirmMember } = account
    const localAccount = { organizationId, userId, installation: "dev-workspace" }
    const worker = await localServices({
      directory, digest, database: join(home, "preview.sqlite"), localAccount, speech: false,
      inference: !clientOnly, grants: clientOnly ? [] : ["handoff.readHandoff"],
    }, { verify, confirm: confirmMember, current: confirmMember, generate: relay.generate }, join(home, "worker"))
    cleanup.defer(worker.close)
    const { binding, agent } = worker
    const client = connect(binding.origin, binding.token)
    cleanup.defer(client.close)
    const { identity, operations } = await client.discover()
    assert.equal(identity.member, userId)
    assert.equal(identity.app, localAccount.installation)
    assert.equal(binding.localAccount.organizationId, organizationId)
    const checks = [() => client.discover()]
    if (clientOnly) {
      assert.equal(agent, undefined)
      assert.deepEqual(operations, [])
      await assert.rejects(client.call("board.list@1"), { status: 403 })
    } else {
      const delegated = connect(binding.origin, agent.token)
      cleanup.defer(delegated.close)
      const api = Object.fromEntries(operations.map(row => [row.export, row.action]))
      const save = () => client.call(api.saveHandoff, { id: "shift", text: "saved", revision: 0 }, { request: "same-write" })
      await save()
      const read = () => delegated.call(api.readHandoff, { id: "shift" })
      assert.equal((await read()).text, "saved")
      checks.unshift(() => delegated.discover(), read, save, () => client.call(api.summarize, { id: "shift" }))
    }
    state.modules = clientOnly ? undefined : false
    for (const check of checks) await assert.rejects(check(), { status: 403 })
    assert.equal(account.revoked.aborted, true)
    const status = clientOnly ? 503 : 403
    await assert.rejects(relay.generate(prompt, t.signal), { status })
    const { gateway } = relay
    const reply = await fetch(gateway.origin + "/providers/ipr_chat/chat/completions", {
      method: "POST", headers: { authorization: "Bearer " + gateway.token, "content-type": "application/json" },
      body: JSON.stringify({ model: "gwm_chat", stream: true, messages }),
    })
    assert.equal(reply.status, status)
    assert.equal(state.inferences.length, 0)
  })
}
