import assert from "node:assert/strict"
import { execFile, spawn } from "node:child_process"
import { createHash, randomBytes } from "node:crypto"
import { once } from "node:events"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { promisify } from "node:util"
import { fleetConfig, script } from "./bundle.mjs"
import { callbackRelay } from "./relay.mjs"

const bundle = resolve(process.argv[2])
const bucket = process.env.CELL_HOST_BUCKET
if (bucket && !/^s3:\/\/[^/]+\/(?:[^/]+\/)*ci\/cloud-chats-[0-9-]+$/.test(bucket)) throw new Error("Only a disposable chat CI prefix is allowed.")
const tmp = await mkdtemp(join(tmpdir(), "cloud-chat-check-"))
const cli = resolve(import.meta.dirname, "../../../../packages/cell-host/bin/cell-host.mjs")
const key = () => randomBytes(32).toString("hex")
const token = key(), callback = key(), org = `org_${"1".repeat(26)}`, owner = `${org}:usr_${"2".repeat(26)}`
const additional = `org_${"3".repeat(26)}:usr_${"4".repeat(26)}`
let expectedOwner = owner
const memberHashes = createHash("sha256").update(additional).digest("hex")
const configuredModel = `gwm_${"a".repeat(26)}`
const gatewayToken = `ow_gw_cc_${"A".repeat(32)}.${"B".repeat(43)}`
const defaultModel = { id: `gwm_${"b".repeat(26)}`, name: "Fixture Standard", protocol: "openai", gatewayProviderId: `ipr_${"1".repeat(26)}` }
const messagesModel = { id: `gwm_${"c".repeat(26)}`, name: "Fixture Messages", protocol: "anthropic", gatewayProviderId: `ipr_${"2".repeat(26)}` }
const responsesModel = { id: `gwm_${"d".repeat(26)}`, name: "Fixture Responses", protocol: "openai-responses", gatewayProviderId: `ipr_${"3".repeat(26)}` }
const geminiModel = { id: `gwm_${"e".repeat(26)}`, name: "Fixture Gemini", protocol: "google", gatewayProviderId: `ipr_${"4".repeat(26)}` }
const models = [defaultModel, messagesModel, responsesModel, geminiModel]
const protocolPaths = {
  openai: "/chat/completions",
  anthropic: "/messages",
  "openai-responses": "/responses",
  google: `/models/${geminiModel.id}:streamGenerateContent?alt=sse`,
}
const sessionId = `ses_${randomBytes(16).toString("hex")}`
const marker = randomBytes(10).toString("hex")
const turns = [...models, defaultModel].map((model, index) => ({
  input: {
    id: `msg_${randomBytes(16).toString("hex")}`,
    text: `Return fixture reply ${index + 1}.`,
    expectedBindingRevision: null,
    ...(index === models.length ? { delivery: "queue" } : {}),
    ...(index > 0 ? { modelId: model.id } : {}),
  },
  model,
  context: `private-probe-${marker}-${index + 1}`,
  reply: `reply-probe-${marker}-${index + 1}`,
}))
const skills = [{ name: "fleet-probe", capability: "skill:fleet-probe", description: "Test Library discovery." }]
const skillText = `library-probe-${marker}`
const listArgs = { query: "fleet-probe" }
const getArgs = { name: skills[0].capability }
const callbacks = []
const requests = []
let callbackFailure
let currentTurn = turns[0]

function chatStream(model, turn, name, args) {
  const event = (delta, finish_reason = null) => `data: ${JSON.stringify({
    id: `chatcmpl-${turn.input.id}`, created: 1, object: "chat.completion.chunk", model,
    choices: [{ index: 0, delta, finish_reason }],
  })}\n\n`
  const delta = name ? { tool_calls: [{ index: 0, id: `call_${name}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] }
    : { content: turn.reply }
  return event({ role: "assistant" }) + event(delta) + event({}, name ? "tool_calls" : "stop") + "data: [DONE]\n\n"
}

function messagesStream(model, turn) {
  const event = (type, fields) => `event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`
  return event("message_start", { message: { id: `msg_${turn.input.id}`, type: "message", role: "assistant", model,
    content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 12, output_tokens: 0 } } })
    + event("content_block_start", { index: 0, content_block: { type: "text", text: "" } })
    + event("content_block_delta", { index: 0, delta: { type: "text_delta", text: turn.reply } })
    + event("content_block_stop", { index: 0 })
    + event("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 8 } })
    + event("message_stop")
}

function responsesStream(model, turn) {
  let sequence_number = 0
  const event = (type, fields) => `event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: ++sequence_number, ...fields })}\n\n`
  const response = { id: `resp_${turn.input.id}`, object: "response", model, status: "in_progress", output: [] }
  const item = { id: `msg_${turn.input.id}`, type: "message", role: "assistant", status: "in_progress", content: [] }
  const part = { type: "output_text", text: turn.reply, annotations: [] }
  const complete = { ...item, status: "completed", content: [part] }
  const output_index = 0, content_index = 0, item_id = item.id
  return event("response.created", { response })
    + event("response.output_item.added", { output_index, item })
    + event("response.content_part.added", { output_index, content_index, item_id, part: { ...part, text: "" } })
    + event("response.output_text.delta", { output_index, content_index, item_id, delta: turn.reply, logprobs: [] })
    + event("response.output_text.done", { output_index, content_index, item_id, text: turn.reply, logprobs: [] })
    + event("response.content_part.done", { output_index, content_index, item_id, part })
    + event("response.output_item.done", { output_index, item: complete })
    + event("response.completed", { response: { ...response, status: "completed", output: [complete], usage: {
      input_tokens: 12, output_tokens: 8, total_tokens: 20,
      input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 },
    } } })
}

function geminiStream(turn) {
  const event = fields => `data: ${JSON.stringify(fields)}\n\n`
  return event({ candidates: [{ content: { role: "model", parts: [{ text: turn.reply }] } }] })
    + event({ candidates: [{ finishReason: "STOP" }], usageMetadata: {
      promptTokenCount: 12, candidatesTokenCount: 8, totalTokenCount: 20,
    } })
}

const prefix = "/v1/internal/cloud-chats"
const gatewayFixtureOrigin = "http://inference-private-fixture:10000"
const den = async (url, init) => {
  const parsed = new URL(url)
  if (parsed.origin === gatewayFixtureOrigin) {
    const turn = currentTurn
    const { protocol, gatewayProviderId } = turn.model
    const isMessages = protocol === "anthropic"
    const isResponses = protocol === "openai-responses"
    const isGemini = protocol === "google"
    assert.equal(init.method, "POST")
    assert.equal(`${parsed.pathname}${parsed.search}`, `/api/v1/providers/${gatewayProviderId}${protocolPaths[protocol]}`)
    assert.equal(init.headers["x-openwork-chat-owner"], undefined)
    assert.equal(init.headers["x-openwork-chat-relay"], undefined)
    if (isMessages) assert.equal(init.headers["x-api-key"], gatewayToken)
    else if (isGemini) assert.equal(init.headers["x-goog-api-key"], gatewayToken)
    else assert.equal(init.headers.authorization, `Bearer ${gatewayToken}`)
    const body = await new Response(init.body).json()
    if (!isGemini) {
      assert.equal(body.model, turn.model.id)
      assert.equal(body.stream, true)
    }
    const conversation = isGemini ? body.contents : isResponses ? body.input : body.messages
    assert.ok(Array.isArray(conversation), `${protocol} request is missing its conversation array.`)
    const userContent = message => JSON.stringify(isGemini ? message.parts : message.content)
    const userIndex = conversation.findLastIndex(message => message.role === "user" && userContent(message)?.includes(turn.input.text))
    assert.ok(userIndex >= 0, `${protocol} request is missing the current user prompt.`)
    const instructions = JSON.stringify(isGemini ? body.systemInstruction : isMessages ? body.system
      : conversation.filter(message => message.role === (isResponses ? "developer" : "system")))
    assert.ok(instructions?.includes(turn.context), `${protocol} request is missing server-owned system context.`)
    assert.ok(!conversation.some(message => message.role === "user" && userContent(message)?.includes(turn.context)),
      "Server guidance became user-authored text.")
    for (const other of turns) if (other !== turn) assert.ok(!JSON.stringify(body).includes(other.context), "Historical server instructions leaked into the new turn.")
    assert.ok(!JSON.stringify(body).includes(token) && !JSON.stringify(body).includes(callback) && !JSON.stringify(body).includes(gatewayToken))
    const names = isGemini ? body.tools.flatMap(tool => tool.functionDeclarations?.map(declaration => declaration.name) ?? [])
      : body.tools.map(tool => tool.function?.name ?? tool.name)
    assert.ok(!names.includes("cloud_connector_call"), "A connector write tool was advertised without a write grant.")
    for (const name of ["cloud_skill_list", "cloud_skill_get", "cloud_connector_search", "cloud_connector_read", "question"]) {
      assert.ok(names.includes(name), `Native model request is missing ${name}.`)
    }
    const step = requests.filter(request => request === turn).length
    requests.push(turn)
    let stream
    if (turn === turns[0] && step === 0) {
      stream = chatStream(turn.model.id, turn, "cloud_skill_list", listArgs)
    } else if (turn === turns[0] && step === 1) {
      assert.ok(JSON.stringify(body.messages.slice(userIndex + 1)).includes(skills[0].capability), "Skill listing did not reach the model.")
      stream = chatStream(turn.model.id, turn, "cloud_skill_get", getArgs)
    } else {
      assert.equal(step, turn === turns[0] ? 2 : 0, "Unexpected extra model request.")
      if (turn === turns[0]) assert.ok(JSON.stringify(body.messages.slice(userIndex + 1)).includes(skillText), "Skill content did not reach the model.")
      stream = isGemini ? geminiStream(turn) : isResponses ? responsesStream(turn.model.id, turn)
        : isMessages ? messagesStream(turn.model.id, turn) : chatStream(turn.model.id, turn)
    }
    return new Response(stream, { headers: { "content-type": "text/event-stream" } })
  }

  assert.equal(init.headers["x-openwork-chat-owner"], expectedOwner)
  assert.equal(init.headers.authorization, `Bearer ${callback}`)
  assert.equal(init.headers["x-openwork-chat-relay"], undefined)
  const path = parsed.pathname
  const route = `${init.method} ${path.slice(prefix.length)}`
  assert.ok(path.startsWith(`${prefix}/`))
  callbacks.push(route)
  if (route === "GET /computers") return Response.json({ computers: [] })
  if (route === "GET /catalog") return Response.json({ modelId: defaultModel.id, models })
  if (route === "GET /context") return Response.json({ context: currentTurn.context })
  if (route === "GET /agent/manifest") return Response.json({ version: `sha256:${"0".repeat(64)}`, tools: [] })
  if (route === "POST /gateway-token") return Response.json({ token: gatewayToken, expiresAt: Date.now() + 300_000 })
  const input = await new Response(init.body).json()
  if (route === "POST /changed") {
    assert.deepEqual(input, { sessionId })
    return new Response(null, { status: 204 })
  }
  if (route === "POST /skills") {
    if (input.action === "list") {
      assert.deepEqual(input, { action: "list", ...listArgs })
      return Response.json({ skills })
    }
    assert.deepEqual(input, { action: "get", ...getArgs })
    return Response.json({ name: getArgs.name, content: skillText })
  }
  assert.fail(`Unexpected Den callback: ${route}`)
}
const relay = callbackRelay({ origin: "http://127.0.0.1", gatewayOrigin: gatewayFixtureOrigin, token: callback, org, memberHashes, request: async (url, init) => {
  try {
    return await den(url, init)
  } catch (error) {
    callbackFailure ??= error
    throw error
  }
} })
const env = { ...process.env, WORKERD_CLUSTER_KEY: key() }
const command = (...args) => promisify(execFile)(process.execPath, [cli, ...args], { env, timeout: 120_000 })
const all = []
async function boot(n) {
  const port = 18100 + n, peer = `127.0.0.1:${port + 10}`, address = `127.0.0.1:${port}`
  const args = bucket ? ["node", "--service", script, "--bucket", bucket, "--listen", address, "--cluster-addr", peer] : ["dev", bundle, "--host", "127.0.0.1", "--port", String(port)]
  const proc = spawn(process.execPath, [cli, ...args, "--outbound", "127.0.0.1/32", "--data-dir", join(tmp, bucket ? `peer-${n}` : "standalone")], { env, stdio: ["ignore", "ignore", "inherit"] })
  const exit = once(proc, "exit")
  const stop = async () => {
    if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGTERM")
    const timer = setTimeout(() => proc.kill("SIGKILL"), 13000)
    try { await exit } finally { clearTimeout(timer) }
  }
  all.push(stop)
  const request = (path, body, who = owner, credential = token) => fetch(`http://${address}${path}`, {
    method: body ? "POST" : "GET", headers: { "x-openwork-chat-owner": who, authorization: `Bearer ${credential}`, "content-type": "application/json" },
    body: body && JSON.stringify(body), signal: AbortSignal.timeout(20_000), redirect: "manual",
  })
  if (bucket) await command("ready", "--cluster-addr", peer, "--url", `http://${address}`, "--timeout-ms", "45000")
  else await eventually(async () => (await request("/health")).ok)
  return { stop, request }
}
async function eventually(check) {
  const start = Date.now()
  do {
    if (callbackFailure) throw callbackFailure
    if (await check().catch(() => false)) return
    await delay(500)
  } while (Date.now() - start < 70000)
  throw callbackFailure ?? new Error("The chat check did not settle in time.")
}
const transcript = `/api/session/${sessionId}/message`
const prompt = `/api/session/${sessionId}/prompt`
async function json(response, label) {
  if (callbackFailure) throw callbackFailure
  if (!response.ok) {
    const code = (await response.json().catch(() => null))?.error
    assert.fail(`${label} failed (${response.status}${typeof code === "string" ? ` ${code}` : ""}); callbacks: ${callbacks.join(", ")}`)
  }
  return response.json()
}
async function persisted(node, expected = turns) {
  let runs
  await eventually(async () => {
    const response = await node.request(`/runs/${sessionId}`)
    if (!response.ok) return false
    runs = (await response.json()).runs
    return expected.every(turn => runs?.some(run => run.messageId === turn.input.id && run.status === "completed"))
  })
  assert.equal(runs.length, expected.length)
  for (const turn of expected) {
    const run = runs.find(run => run.messageId === turn.input.id)
    if (turn.input.modelId) assert.equal(run.modelId, turn.input.modelId)
  }
  const { data: messages } = await json(await node.request(transcript), "Transcript")
  const serialized = JSON.stringify(messages)
  for (const turn of expected) {
    assert.equal(messages.find(message => message.id === turn.input.id)?.text, turn.input.text)
    assert.ok(serialized.includes(turn.reply), "Transcript is missing the streamed reply.")
    assert.ok(!serialized.includes(turn.context), "Injected context leaked into the transcript API.")
  }
}
async function replay(node) {
  const before = callbacks.length
  for (const { input } of turns) {
    const receipt = await json(await node.request(prompt, input), "Replay")
    if (input.delivery) assert.deepEqual(receipt.data, { id: input.id, sessionID: sessionId })
    else assert.equal(receipt.alreadyPresent, true)
  }
  const changed = await node.request(prompt, { ...turns[1].input, modelId: defaultModel.id })
  assert.equal(changed.status, 409)
  assert.equal((await changed.json()).error, "cloud_run_message_conflict")
  await persisted(node)
  assert.equal(callbacks.length, before, "Replay unexpectedly sent a Den callback.")
}
try {
  const config = fleetConfig({ OPENWORK_CHAT_MODEL_ID: configuredModel, OPENWORK_CHAT_ORG_ID: org, OPENWORK_CHAT_CELL_TOKEN: token, OPENWORK_CHAT_MEMBER_HASHES: memberHashes })
  assert.equal(config.vars.OPENWORK_CHAT_CATALOG, "1", "The hosted fleet preflight requires dynamic catalog mode.")
  await writeFile(join(bundle, "wrangler.json"), JSON.stringify(config), { mode: 0o600 })
  relay.listen(8789, "127.0.0.1")
  await once(relay, "listening")
  const catalogURL = `http://127.0.0.1:8789${prefix}/catalog`
  const ownerHeader = { "x-openwork-chat-owner": owner }
  for (const headers of [ownerHeader, { ...ownerHeader, "x-openwork-chat-relay": "1", origin: "http://127.0.0.1" }]) {
    assert.equal((await fetch(catalogURL, { headers, signal: AbortSignal.timeout(5_000) })).status, 403)
  }
  assert.deepEqual(callbacks, [])

  if (bucket) await command("deploy", bundle, "--bucket", bucket, "--json")
  const first = await boot(1)
  assert.equal((await first.request("/computers", undefined, "org_other:usr_other")).status, 401)
  assert.equal((await first.request("/computers", undefined, owner, callback)).status, 401)
  assert.deepEqual(callbacks, [])
  assert.equal((await first.request("/computers", undefined, additional.replace("usr_4", "usr_5"))).status, 401)
  assert.equal((await first.request("/computers", undefined, additional.replace("org_3", "org_4"))).status, 401)
  expectedOwner = additional
  assert.equal((await first.request("/computers", undefined, additional)).status, 200)
  assert.equal(callbacks.includes("GET /computers"), true)
  expectedOwner = owner
  assert.equal((await first.request("/computers")).status, 200)
  // The SDK model list is a snapshot and can initially precede provider settlement.
  const expectedCatalog = models.map(model => [model.id, model.name, "openwork"]).sort()
  await eventually(async () => {
    const { data: catalog } = await json(await first.request("/api/model"), "Native catalog")
    assert.deepEqual(catalog.filter(model => model.enabled).map(model => [model.id, model.name, model.providerID]).sort(), expectedCatalog)
    return true
  })
  const { data: nativeDefault } = await json(await first.request("/api/model/default"), "Native default model")
  assert.equal(nativeDefault.id, defaultModel.id)
  const created = await json(await first.request("/api/session", { id: sessionId, title: "Cloud chat fleet check",
    model: { providerID: "openwork", id: configuredModel } }), "Chat create")
  assert.equal(created.data.id, sessionId)
  assert.equal((await first.request(prompt, { ...turns[0].input, modelId: configuredModel })).status, 400)
  for (const [index, turn] of turns.entries()) {
    currentTurn = turn
    const sent = await json(await first.request(prompt, turn.input), `Submit turn ${index + 1}`)
    assert.equal(sent.data.id, turn.input.id)
    await persisted(first, turns.slice(0, index + 1))
  }
  assert.equal(callbacks.filter(route => route === "GET /catalog").length >= 1, true)
  assert.equal(callbacks.filter(route => route === "GET /context").length, turns.length)
  assert.equal(callbacks.filter(route => route === "POST /skills").length, 2)
  assert.deepEqual(requests, [turns[0], turns[0], ...turns])
  await replay(first)
  console.log("Verified member models, switching across all four native protocols, private context, and authenticated Library and Computer callbacks.")

  const beforeRecovery = requests.length
  if (bucket) {
    const second = await boot(2)
    await persisted(second)
    await first.stop()
    await persisted(second)
    await second.stop()
  } else await first.stop()
  const restarted = await boot(bucket ? 2 : 1)
  await persisted(restarted)
  await replay(restarted)
  await restarted.stop()
  if (bucket) {
    // The third peer's data directory has never been used. It must recover from the bucket.
    const fresh = await boot(3)
    await persisted(fresh)
    await replay(fresh)
    console.log("Recovered all turns on a fresh fleet node with an empty disk.")
  }
  assert.equal(requests.length, beforeRecovery, "Recovery reran a completed turn.")
  assert.equal(callbacks.filter(route => route === "GET /context").length, turns.length)
  console.log("Recovered the original replies after restart without replaying any turn.")
} finally {
  await Promise.all(all.map(stop => stop()))
  relay.close()
  relay.closeAllConnections()
  await rm(tmp, { recursive: true, force: true })
}
