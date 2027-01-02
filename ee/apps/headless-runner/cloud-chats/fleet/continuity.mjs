import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import { once } from "node:events"
import { copyFile, mkdtempDisposable, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { webHistoryDigest } from "@openwork/types/den/web-history"
import { relayOrigin } from "../den-callback.mjs"
import { fleetConfig } from "./bundle.mjs"
import { callbackRelay } from "./relay.mjs"

const [bundle] = process.argv.slice(2)
if (!bundle) throw new Error("Usage: node continuity.mjs <built cloud-chat bundle directory>")
const cli = resolve(import.meta.dirname, "../../../../packages/cell-host/bin/cell-host.mjs")
const token = randomBytes(32).toString("hex"), callback = randomBytes(32).toString("hex")
const org = `org_${"1".repeat(26)}`, owner = `${org}:usr_${"2".repeat(26)}`
const model = { id: `gwm_${"a".repeat(26)}`, name: "Continuity Fixture", protocol: "openai" }
const sessionId = "ses_connectorcontinuity"
const path = `/api/session/${sessionId}`
const permission = `${path}/permission`
const match = {
  name: "mcp:fixture:read-note", schemaDigest: `sha256:${"a".repeat(64)}`, readOnly: true,
  summary: "Read a fixture note.", argumentsSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
}
const query = { query: "fixture note" }
const read = { name: match.name, schemaDigest: match.schemaDigest, arguments: { id: "local-fixture" } }
const note = "Fixture note contents: the blue folder is empty."
const denial = "The user rejected this tool call."
const turns = [
  { action: "search", args: query, result: match.name },
  { action: "call", args: read, decision: "once", result: note },
  { action: "call", args: read, decision: "reject", result: denial },
  { action: "call", args: read, cold: true, result: "Tool execution interrupted: cloud_connector_read" },
].map((turn, index) => ({
  ...turn, ordinal: index + 1, reply: `Continuity fixture reply ${index + 1}.`,
  input: { id: `msg_continuity${index + 1}`, text: `Run continuity fixture step ${index + 1}.`, expectedBindingRevision: null },
  tool: turn.action === "search" ? "cloud_connector_search" : "cloud_connector_read",
  callId: `call_continuity${index + 1}`, modelCalls: 0,
}))
const dispatches = []
let turn, callbackFailure

function chatStream(call) {
  const event = (delta, finish_reason = null) => `data: ${JSON.stringify({
    id: `chatcmpl-${turn.input.id}-${turn.modelCalls}`, created: 1, object: "chat.completion.chunk", model: model.id,
    choices: [{ index: 0, delta, finish_reason }],
  })}\n\n`
  const delta = call ? { tool_calls: [{ index: 0, id: turn.callId, type: "function",
    function: { name: turn.tool, arguments: JSON.stringify(turn.args) } }] } : { content: turn.reply }
  return new Response(event({ role: "assistant" }) + event(delta) + event({}, call ? "tool_calls" : "stop") + "data: [DONE]\n\n",
    { headers: { "content-type": "text/event-stream" } })
}

const relay = callbackRelay({ origin: "http://127.0.0.1", token: callback, org, request: async (url, init) => {
  try {
    assert.equal(init.headers["x-openwork-chat-owner"], owner)
    assert.ok(init.headers.authorization === `Bearer ${callback}`, "Fixture Den callback was not authenticated.")
    const route = `${init.method} ${new URL(url).pathname.replace(/^\/v1\/internal\/cloud-chats/, "")}`
    if (route === "GET /catalog") return Response.json({ modelId: model.id, models: [model] })
    if (route === "GET /context") return Response.json({ context: "" })
    if (route === "GET /computers") return Response.json({ computers: [] })
    if (route === "GET /agent/manifest") return Response.json({ version: `sha256:${"0".repeat(64)}`, tools: [] })
    if (route === "POST /changed") return new Response(null, { status: 204 })
    const input = await new Response(init.body).json()
    if (route === "POST /mcp") {
      dispatches.push(input)
      assert.deepEqual(input, { action: turn.action, ...turn.args })
      if (turn.action !== "search") assert.equal(turn.answered, "once", "Connector dispatched without current one-time approval.")
      assert.equal(turn.dispatched, undefined, "Connector dispatched more than once.")
      turn.dispatched = true
      return Response.json(turn.action === "search" ? { matches: [match] } : { text: note })
    }
    assert.equal(route, "POST /chat/completions")
    assert.equal(input.model, model.id)
    assert.equal(input.stream, true)
    const user = input.messages.findLastIndex(message => message.role === "user" && JSON.stringify(message.content).includes(turn.input.text))
    assert.ok(user >= 0, "Missing current fixture turn in native model request.")
    const step = turn.modelCalls++
    if (step === 0) {
      assert.ok(input.tools.some(tool => tool.function?.name === turn.tool), "Native connector tool is missing.")
      if (turn.ordinal > 1) assert.ok(JSON.stringify(input.messages.slice(0, user)).includes(match.name), "Search result is missing from history.")
    } else {
      assert.ok(step === 1 && (turn.dispatched || turn.answered || turn.restarting), "The model replayed a request before decision or after completion.")
      const tail = input.messages.slice(user + 1)
      const output = tail.find(message => message.role === "tool" && message.tool_call_id === turn.callId)
      assert.ok(output && JSON.stringify(output.content).includes(turn.result), "The model did not receive the decided tool outcome.")
      if (turn.restarting) {
        assert.deepEqual(JSON.parse(output.content).error, { type: "aborted", message: turn.result })
        assert.ok(tail.some(message => message.role === "user" && message.content.includes("The server restarted")), "The model did not receive the restart notice.")
      }
    }
    return chatStream(step === 0)
  } catch (error) {
    callbackFailure ??= error
    throw error
  }
} })

await using tmp = await mkdtempDisposable(join(tmpdir(), "cloud-chat-continuity-"))
let node, port = 18203

async function eventually(label, read) {
  const until = Date.now() + 60_000
  do {
    if (callbackFailure) throw callbackFailure
    const value = await read()
    if (callbackFailure) throw callbackFailure
    if (value) return value
    await delay(250)
  } while (Date.now() < until)
  throw new Error(`Timed out: ${label}. Connector calls: ${dispatches.map(call => call.action).join(", ") || "none"}.`)
}

async function boot() {
  port = port === 18201 ? 18203 : 18201
  const proc = spawn(process.execPath, [cli, "dev", tmp.path, "--host", "127.0.0.1", "--port", String(port),
    "--outbound", "127.0.0.1/32", "--data-dir", join(tmp.path, "standalone")], { stdio: ["ignore", "ignore", "inherit"] })
  const exit = once(proc, "exit")
  void exit.catch(() => {})
  node = { proc, exit }
  assert.ok(proc.pid, "Could not spawn workerd.")
  await eventually(`workerd listening on ${port}`, async () => {
    assert.equal(proc.exitCode, null, "workerd exited during startup.")
    assert.equal(proc.signalCode, null, "workerd was killed during startup.")
    const response = await request("/health").catch(() => null)
    await response?.body?.cancel()
    return response?.ok
  })
}

async function stop() {
  if (!node) return
  const { proc, exit } = node
  node = undefined
  // Simulate a process loss, not suspension or a graceful in-process reconnect.
  if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGKILL")
  await exit
}

const request = (route, body, method = body === undefined ? "GET" : "POST") => fetch(`http://127.0.0.1:${port}${route}`, {
  method, redirect: "manual", signal: AbortSignal.timeout(5_000),
  // Every request uses a fresh connection; native permission lifetime is not HTTP connection lifetime.
  headers: { connection: "close", "x-openwork-chat-owner": owner, authorization: `Bearer ${token}`, "content-type": "application/json" },
  body: body === undefined ? undefined : JSON.stringify(body),
})

async function json(route, body) {
  const response = await request(route, body)
  if (callbackFailure) throw callbackFailure
  assert.ok(response.ok, `${route} returned HTTP ${response.status}`)
  return response.json()
}

const permissions = async () => (await json(permission)).data
const runs = async () => (await json(`/runs/${sessionId}`)).runs
const currentRun = async () => (await runs()).find(run => run.messageId === turn.input.id)
const replay = async () => assert.equal((await json(`${path}/prompt`, turn.input)).alreadyPresent, true)

async function importLongChat() {
  const chat = {
    id: "ses_longhistory", title: "Long conversation", time: { created: 1000, updated: 2000 }, cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    messages: Array.from({ length: 201 }, (_, i) => ({
      id: `msg_history${i}`, type: "user", text: `Entry ${i}`, time: { created: 1000 + i },
    })),
  }
  const digest = await webHistoryDigest(owner, chat)
  const entry = { sessionId: chat.id, digest }
  const copy = { ...entry, mode: "copy", chat }
  const endpoint = "/internal/history"
  assert.deepEqual(await json(endpoint, copy), { digest, imported: true })
  return async () => {
    assert.equal((await json(`/api/session/${chat.id}`)).data.id, chat.id)
    assert.deepEqual(await json(endpoint, { ...entry, mode: "verify" }), { digest, imported: false })
    assert.deepEqual(await json(endpoint, copy), { digest, imported: false })
    console.log("Verified a 201-message chat after restart and retry.")
  }
}

async function waitForPermission(label) {
  return eventually(label, async () => {
    const items = await permissions()
    if (!items.length) return false
    assert.equal(items.length, 1)
    const [item] = items
    assert.match(item.id, /^per_/)
    assert.equal(item.sessionID, sessionId)
    assert.equal(item.action, "openwork.cloud.connector")
    assert.deepEqual(item.resources, [turn.args.name])
    assert.ok(item.save === undefined || item.save.length === 0, "Connector approval could be saved.")
    assert.equal(item.source?.type, "tool")
    assert.match(item.source?.messageID, /^msg/)
    assert.equal(item.source?.id, turn.callId)
    assert.equal(item.metadata?.description, `Read from a connected account: ${match.name}\nArguments: ${JSON.stringify(read.arguments)}`)
    return item
  })
}

try {
  for (const file of ["index.js", "quickjs.wasm"]) await copyFile(resolve(bundle, file), join(tmp.path, file))
  await writeFile(join(tmp.path, "wrangler.json"), JSON.stringify(fleetConfig({ OPENWORK_CHAT_ORG_ID: org,
    OPENWORK_CHAT_MODEL_ID: model.id, OPENWORK_CHAT_CELL_TOKEN: token })), { mode: 0o600 })
  const address = new URL(relayOrigin)
  relay.listen(Number(address.port), address.hostname)
  await once(relay, "listening")
  await boot()
  assert.deepEqual(await json("/internal/capabilities"), { fileContinuation: true, refreshModels: true })
  const unlisted = await fetch(`http://127.0.0.1:${port}/internal/capabilities`, {
    headers: { "x-openwork-chat-owner": `org_${"3".repeat(26)}:usr_${"2".repeat(26)}`, authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(5_000),
  })
  assert.equal(unlisted.status, 401)
  await unlisted.body?.cancel()
  const verifyHistory = await importLongChat()
  const created = await json("/api/session", { id: sessionId, title: "Connector continuity fixture", model: { providerID: "openwork", id: model.id } })
  assert.equal(created.data.id, sessionId)
  const mode = await request(`/binding/${sessionId}`, { computerId: null, revision: null, approval: "ask" }, "PUT")
  assert.equal(mode.status, 200)
  assert.equal((await mode.json()).approval, "ask")
  const expectedDispatches = []
  let consumedReply
  for (turn of turns) {
    const discovery = turn.action === "search"
    const label = `${turn.tool} step ${turn.ordinal} (${turn.cold ? "cold process loss" : turn.decision ?? "discovery"})`
    assert.equal((await json(`${path}/prompt`, turn.input)).data.id, turn.input.id)
    const pending = discovery ? null : await waitForPermission(`original permission for ${label}`)
    const originalRun = await currentRun()
    if (pending) {
      assert.equal(originalRun?.status, "waiting")
      assert.deepEqual(dispatches, expectedDispatches, "Unexpected connector dispatch before decision.")
    }
    const reply = pending && `${permission}/${pending.id}/reply`
    if (discovery) {
      expectedDispatches.push({ action: "search", ...query })
    } else if (turn.cold) {
      await stop()
      turn.restarting = true
      await boot()
      assert.equal((await request(`${permission}/${pending.id}`)).status, 404, "The interrupted permission was still readable after cold boot.")
      assert.equal((await request(reply, { decision: "once" })).status, 404, "The interrupted permission could still be approved after cold boot.")
    } else {
      const reconnected = await waitForPermission(`live reconnect for ${label}`)
      assert.deepEqual(reconnected, pending, "A live reconnect changed the pending native request.")
      assert.deepEqual(await currentRun(), originalRun, "A live reconnect changed the waiting run.")
      await replay()
      assert.equal(turn.modelCalls, 1, "Prompt retry regenerated the waiting tool call.")
      if (consumedReply) assert.equal((await request(consumedReply, { decision: "once" })).status, 404, "A stale approval could be applied to a new request.")
      assert.equal((await request(reply, { decision: "always" })).status, 400)
      assert.deepEqual(dispatches, expectedDispatches, "A reconnect or invalid approval dispatched an unapproved request.")
      turn.answered = turn.decision
      assert.equal((await request(reply, { decision: turn.decision })).status, 204)
      assert.equal((await request(reply, { decision: "once" })).status, 404, "A consumed permission was accepted again.")
      consumedReply = reply
      if (turn.decision === "once") expectedDispatches.push({ action: turn.action, ...turn.args })
    }
    const settled = await eventually(`run settlement for ${label}`, async () => {
      const run = await currentRun()
      if (discovery) assert.notEqual(run?.status, "waiting", "Catalog discovery asked for permission in Ask mode.")
      return ["completed", "failed", "cancelled"].includes(run?.status) && run
    })
    assert.equal(settled.id, originalRun.id)
    assert.deepEqual(await permissions(), [])
    const { data: messages } = await json(`${path}/message?order=asc`)
    const userIndex = messages.findIndex(message => message.id === turn.input.id)
    assert.ok(userIndex >= 0 && messages[userIndex].text === turn.input.text)
    const output = messages.slice(userIndex + 1)
    const tool = output.flatMap(message => message.type === "assistant" ? message.content : [])
      .find(part => part.type === "tool" && part.id === turn.callId && part.name === turn.tool)
    const success = discovery || turn.decision === "once"
    assert.equal(tool?.state.status, success ? "completed" : "error")
    assert.ok(JSON.stringify(tool.state).includes(turn.result), "Transcript did not retain the decided tool outcome.")
    if (turn.cold) assert.deepEqual(tool.state.error, { type: "aborted", message: turn.result })
    if (turn.cold || success || settled.status === "completed") {
      assert.equal(settled.status, "completed")
      assert.equal(turn.modelCalls, 2)
      assert.ok(JSON.stringify(output).includes(turn.reply), "Transcript is missing the final fixture reply.")
    } else {
      assert.equal(settled.status, "failed")
      assert.equal(turn.modelCalls, 1)
    }
    const modelCalls = turn.modelCalls
    await replay()
    assert.equal(turn.modelCalls, modelCalls)
    assert.equal((await runs()).length, turn.ordinal)
    assert.deepEqual(dispatches, expectedDispatches, "Decision or retry changed the exact connector dispatch count.")
    if (discovery) console.log("Verified catalog search in Ask mode without an approval.")
    else console.log(turn.cold
      ? `Verified cold boot on port ${port}: original run resumed with an interrupted tool, and its old approval was refused.`
      : `Verified live reconnect: ${label} used the original approval and run IDs.`)
  }
  await verifyHistory()
  await stop()
  assert.deepEqual(dispatches, [{ action: "search", ...query }, { action: "call", ...read }])
  if (callbackFailure) throw callbackFailure
  console.log("Verified one connector search and one read; neither denial nor retry dispatched another request.")
} catch (error) {
  throw callbackFailure ?? error
} finally {
  try { await stop() } finally {
    relay.close()
    relay.closeAllConnections()
  }
}
