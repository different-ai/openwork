import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { test } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { renderConfig } from "../../../packages/cell-host/src/workerd-config.mjs"
import { run, writeConfig } from "../../../packages/cell-host/src/workerd-process.mjs"

const owner = "org_fixture:usr_fixture"
const model = { id: "gwm_fixture_member_default", name: "Fixture model", protocol: "openai" }
const sessionId = "ses_durableFixture"
const messageId = "msg_durableFixture"
const sessionPath = `/api/session/${sessionId}`
const serverContext = "Server fixture context"
const userContext = "User fixture context"
const callbackPrefix = "/v1/internal/cloud-chats/"
const cellToken = "fixture-cell-token"
const denToken = "fixture-den-token"
const appLaunch = { connectionId: "fixture_artifact", toolName: "open_app", resourceUri: "ui://fixture/app", arguments: { input: {} } }
const publishedTool = { name: "create_app", title: "Create an artifact", description: "Publish a fixture artifact.", effect: "write",
  inputSchema: { type: "object", required: ["title"], properties: { title: { type: "string" } }, additionalProperties: false } }

function reply(request, callTool) {
  const event = (delta, finish_reason = null) => `data: ${JSON.stringify({ id: "completion", object: "chat.completion.chunk",
    model: request.model, created: 1, choices: [{ index: 0, delta, finish_reason }] })}\n\n`
  const first = event({ role: "assistant" })
  if (callTool) return [first + event({ tool_calls: [{ index: 0, id: "call_fixture_artifact", type: "function",
    function: { name: publishedTool.name, arguments: JSON.stringify({ title: "A fixture calculator" }) },
  }] }), event({}, "tool_calls") + "data: [DONE]\n\n"]
  return [first + event({ content: "Fixture reply" }), event({}, "stop") + "data: [DONE]\n\n"]
}

async function publicJSON(response) {
  const text = await response.text()
  assert.equal(response.ok, true, `${response.status}: ${text}`)
  for (const value of ["openworkPromptContext", "openworkServerContext", serverContext, userContext]) assert.ok(!text.includes(value))
  return JSON.parse(text)
}

test("cold managed chat returns partial replies and keeps private context off public views across restart", {
  skip: !process.env.WORKERD_BIN || !process.env.NODE_PATH, timeout: 105_000,
}, async t => {
  const root = await mkdtemp(join(tmpdir(), "ow-durable-chat-"))
  const disk = join(root, "disk")
  let child
  let failCatalog = true
  let available = [model]
  const paid = { id: "z-ai/glm-5.2", name: "OpenWork: GLM-5.2", protocol: "openai" }
  let catalogFailedAt
  let redirectContext = true
  let error
  const callbacks = []
  const modelRequests = []
  const contextHeaders = []
  const agentCalls = []
  let manifestAvailable = false
  let ownerManifestAt
  let invokeArtifact = false
  const finishReply = Promise.withResolvers()
  const den = createServer(async (request, response) => {
    try {
      assert.equal(request.headers.authorization, `Bearer ${denToken}`)
      const directModel = request.url === "/fixture-model/chat/completions"
      if (!directModel) {
        assert.match(request.headers["x-openwork-chat-owner"], /^org_fixture:usr_(fixture|other|empty)$/)
        assert.ok(request.url.startsWith(callbackPrefix))
      }
      const route = directModel ? "chat/completions" : request.url.slice(callbackPrefix.length)
      callbacks.push(route)
      if (route === "catalog") {
        if (request.headers["x-openwork-chat-owner"] === "org_fixture:usr_empty") {
          response.writeHead(409, { "content-type": "application/json" }).end(JSON.stringify({ error: "no_models_available" }))
        } else if (failCatalog) {
          failCatalog = false
          catalogFailedAt = Date.now()
          response.writeHead(503).end()
        } else {
          response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ modelId: model.id, models: available }))
        }
      } else if (route === "computers") {
        response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ computers: [] }))
      } else if (route === "agent/manifest") {
        assert.equal(request.method, "GET")
        if (request.headers["x-openwork-chat-owner"] === owner) ownerManifestAt = Date.now()
        const status = manifestAvailable ? 200 : 503
        const data = manifestAvailable ? { version: `sha256:${"1".repeat(64)}`, tools: [publishedTool] }
          : { error: "cloud_agent_tools_unavailable", retryable: true }
        response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(data))
      } else if (route === "agent/call") {
        assert.equal(request.method, "POST")
        const chunks = []
        for await (const chunk of request) chunks.push(chunk)
        agentCalls.push(JSON.parse(Buffer.concat(chunks).toString("utf8")))
        response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ text: "Fixture artifact published",
          meta: { "openwork/mcpApp": appLaunch },
        }))
      } else if (route === "context") {
        contextHeaders.push(request.headers["x-openwork-chat-agent-tools"])
        if (redirectContext) response.writeHead(302, { location: `${callbackPrefix}unexpected` }).end()
        else response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ context: serverContext }))
      } else if (route === "changed") {
        request.resume()
        response.writeHead(204).end()
      } else if (route === "chat/completions") {
        const chunks = []
        for await (const chunk of request) chunks.push(chunk)
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"))
        modelRequests.push(body)
        const callTool = invokeArtifact
        invokeArtifact = false
        const [partial, end] = reply(body, callTool)
        response.writeHead(200, { "content-type": "text/event-stream" }).write(partial)
        await finishReply.promise
        response.end(end)
      } else {
        assert.fail("Unexpected outbound callback")
      }
    } catch (cause) {
      error ??= cause
      response.writeHead(500).end()
    }
  })
  den.listen(0, "127.0.0.1")
  await once(den, "listening")
  const stop = async () => {
    if (!child) return
    if (child.exitCode === null && child.signalCode === null) {
      const closed = once(child, "close")
      child.kill("SIGKILL")
      await closed
    }
    child = undefined
  }
  t.after(async () => {
    await stop()
    await new Promise(resolve => den.close(resolve))
    await rm(root, { recursive: true, force: true })
  })
  const indexPath = join(root, "index.js")
  await mkdir(disk)
  await run(join(import.meta.dirname, "../node_modules/.bin/esbuild"), [join(import.meta.dirname, "worker.mjs"),
    "--bundle", "--conditions=workerd,browser", "--main-fields=module,main", "--platform=node", "--format=esm",
    "--external:cloudflare:*", `--outfile=${indexPath}`], { discard: true })
  const config = join(root, "chat.capnp")
  async function boot(catalogMode = "1", directModel = false) {
    await writeConfig(config, renderConfig({ kind: "standalone", outbound: "127.0.0.1/32", bundle: {
      name: "durable-chat-test", main: "index.js", compatibility_date: "2026-09-24",
      vars: { OPENWORK_CHAT_CATALOG: catalogMode, OPENWORK_CHAT_CELL_TOKEN: cellToken, OPENWORK_CHAT_DEN_TOKEN: denToken,
        OPENWORK_CHAT_DEN_URL: `http://127.0.0.1:${den.address().port}`, OPENWORK_CHAT_MODEL_ID: "gwm_fixture_deployment_default",
        ...(directModel ? { OPENWORK_CHAT_MODEL_URL: `http://127.0.0.1:${den.address().port}/fixture-model`, OPENWORK_CHAT_MODEL_KEY: denToken } : {}),
      },
      durable_objects: { bindings: [{ name: "CHATS", class_name: "ChatCell" }] },
      migrations: [{ tag: "v1", new_sqlite_classes: ["ChatCell"] }],
    } }))
    child = spawn(process.env.WORKERD_BIN, ["serve", config, "--socket-addr=http=127.0.0.1:0",
      `--directory-path=do-storage=${disk}`, "--control-fd=3"], { cwd: root, stdio: ["ignore", "ignore", "inherit", "pipe"] })
    const lines = createInterface({ input: child.stdio[3], signal: AbortSignal.timeout(15_000) })
    for await (const line of lines) {
      const listener = JSON.parse(line)
      if (listener.event !== "listen" || listener.socket !== "http") continue
      return (path, body, member = owner, { method, surface } = {}) => fetch(`http://127.0.0.1:${listener.port}${path}`, {
        method: method ?? (body === undefined ? "GET" : "POST"),
        headers: { authorization: `Bearer ${cellToken}`, "x-openwork-chat-owner": member, "content-type": "application/json",
          ...(surface ? { "x-openwork-chat-surface": surface } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(15_000),
      })
    }
    throw new Error("No workerd listener")
  }

  let request = await boot("0")
  const create = { id: sessionId, title: "Durable chat fixture", model: { providerID: "openwork", id: "gwm_fixture_deployment_default" } }
  const history = { ...create, id: "ses_historyFixture" }
  assert.equal((await publicJSON(await request("/api/session", history))).data.model.id, create.model.id)
  assert.ok(!callbacks.includes("catalog"))
  assert.ok(callbacks.includes("agent/manifest"), "The manifest loads even with catalog mode off")
  await stop()
  request = await boot()

  async function expectCatalogError(response, status, error, retryable) {
    assert.equal(response.status, status)
    const result = await response.json()
    assert.deepEqual(result, { error, message: result.message, retryable })
    assert.ok(result.message)
  }
  const memberSurface = { surface: "member" }
  const historyPath = `/api/session/${history.id}`
  const bindingPath = `/binding/${history.id}`
  const unavailable = (response) => expectCatalogError(response, 503, "cloud_catalog_unavailable", true)
  await unavailable(await request("/api/session", create))
  assert.deepEqual(await publicJSON(await request("/computers")), { computers: [] })
  assert.ok((await publicJSON(await request("/api/session", undefined, owner, memberSurface))).data.some(session => session.id === history.id))
  assert.equal((await publicJSON(await request(bindingPath))).revision, null)
  await publicJSON(await request(bindingPath, { computerId: null, revision: null }, owner, { method: "PUT" }))
  assert.ok((await publicJSON(await request("/api/agent", undefined, owner, memberSurface))).data.some(agent => agent.id === "build"))
  const events = await request("/api/event", undefined, owner, memberSurface)
  assert.equal(events.status, 200)
  assert.match(events.headers.get("content-type"), /^text\/event-stream/)
  const reader = events.body.getReader()
  assert.match(new TextDecoder().decode((await reader.read()).value), /server\.connected/)
  await reader.cancel()
  const emptyModels = await publicJSON(await request("/api/model"))
  assert.deepEqual(emptyModels.data, [])
  await unavailable(await request(`${historyPath}/prompt`, { text: "A draft" }))
  await unavailable(await request(`${historyPath}/model`, { model: create.model }))
  assert.equal(callbacks.filter(route => route === "catalog").length, 1)
  assert.deepEqual(modelRequests, [])

  const emptyOwner = "org_fixture:usr_empty"
  assert.deepEqual((await publicJSON(await request("/api/model", undefined, emptyOwner))).data, [])
  await expectCatalogError(await request("/api/session", create, emptyOwner), 409, "no_models_available", false)
  assert.equal(callbacks.filter(route => route === "catalog").length, 2)

  await delay(Math.max(0, catalogFailedAt + 15_100 - Date.now()))
  const [models, defaultModel] = await Promise.all(["/api/model", "/api/model/default"].map(async path =>
    publicJSON(await request(path))))
  assert.deepEqual(emptyModels.location, models.location)
  assert.ok(models.data.some(item => item.enabled && item.id === model.id && item.providerID === "openwork"))
  assert.equal(defaultModel.data.id, model.id)
  assert.equal(callbacks.filter(route => route === "catalog").length, 3)
  assert.equal((await publicJSON(await request(historyPath))).data.title, history.title)
  const created = await publicJSON(await request("/api/session", create))
  assert.equal(created.data.model.id, model.id)
  assert.equal((await request(sessionPath, undefined, "org_fixture:usr_other")).status, 404)

  const livePath = `/live/${sessionId}`
  for (const [path, status, member] of [
    [livePath, 404, "org_fixture:usr_other"],
    ["/live/ses_missing", 404],
    ["/api/event", 404],
    ...["", "%20", "ok%0A", "x".repeat(81), "0&cursor=1"].map(cursor => [`${livePath}?cursor=${cursor}`, 400]),
  ]) {
    const response = await request(path, undefined, member)
    assert.equal(response.status, status, path)
    await response.body?.cancel()
  }

  const turn = { id: messageId, text: "Fixture user message", promptContext: userContext, showReasoning: false }
  const invalidReasoning = await request(`${sessionPath}/prompt`, { ...turn, showReasoning: "false" })
  assert.equal(invalidReasoning.status, 400)
  await invalidReasoning.body?.cancel()
  const denied = await request(`${sessionPath}/prompt`, turn)
  assert.equal(denied.status, 503)
  await denied.body?.cancel()
  assert.ok(!callbacks.includes("unexpected"))
  assert.deepEqual(modelRequests, [])

  redirectContext = false
  try {
    const receipts = await Promise.all([request(`${sessionPath}/prompt`, turn), request(`${sessionPath}/prompt`, turn)])
    const sendResults = await Promise.all(receipts.map(publicJSON))
    assert.equal(sendResults.filter(receipt => receipt.alreadyPresent === true).length, 1)
    assert.ok(sendResults.some(receipt => receipt.data?.id === messageId))
    const live = await request(livePath)
    assert.equal(live.headers.get("cache-control"), "no-store")
    assert.equal((await publicJSON(live)).reply?.text, "Fixture reply")
    available = [model, paid]
    const onStream = await publicJSON(await request("/api/model"))
    assert.deepEqual(onStream.data.map(item => item.id), [model.id], "do not close the host during a partial reply")
    redirectContext = true
    const steer = { id: "msg_rejectedSteer", text: "Keep this draft", delivery: "steer" }
    for (let attempt = 0; attempt < 2; attempt++) {
      const rejected = await request(`${sessionPath}/prompt`, steer)
      assert.equal(rejected.status, 409)
      assert.equal((await rejected.json()).error, "cloud_steer_rejected")
    }
    redirectContext = false
    const { data: inbox } = await publicJSON(await request(`${sessionPath}/inbox`))
    assert.ok(!inbox.some(item => item.id === steer.id))
    assert.deepEqual(contextHeaders, [undefined, undefined, undefined])
    assert.ok(!modelRequests[0].tools?.some(tool => tool.function?.name === publishedTool.name))
    assert.ok(ownerManifestAt, "The cell attempted a manifest read before starting the host")

  } finally {
    finishReply.resolve()
  }
  async function untilObserved(check, why) {
    const until = Date.now() + 15_000
    for (;;) {
      const value = await check()
      if (value) return value
      assert.ok(Date.now() < until, error?.message ?? why)
      await delay(100)
    }
  }
  function transcript(turns = 1, path = sessionPath) {
    return untilObserved(async () => {
      const { data } = await publicJSON(await request(`${path}/message`))
      return data.filter(message => message.type === "idle" && message.outcome === "succeeded").length >= turns && data
    }, "Native turn did not complete")
  }
  const messages = await transcript()
  await untilObserved(async () => (await publicJSON(await request("/api/model"))).data.some(item => item.id === paid.id),
    "The completed turn should allow refreshing the catalog")
  assert.equal((await publicJSON(await request(sessionPath))).data.model.id, model.id)
  const userMessages = messages.filter(message => message.type === "user" && message.id === messageId)
  assert.equal(userMessages.length, 1)
  assert.equal(userMessages[0].metadata?.openwork?.showReasoning, false)
  assert.equal(modelRequests.length, 1)
  const messagesForModel = modelRequests[0].messages
  assert.ok(messagesForModel.some(message => message.role === "system" && JSON.stringify(message.content).includes(serverContext)))
  assert.ok(messagesForModel.some(message => message.role === "user" && JSON.stringify(message.content).includes(userContext)))
  assert.ok(!messagesForModel.some(message => message.role === "user" && JSON.stringify(message.content).includes(serverContext)))
  await publicJSON(await request(`${sessionPath}/message/${messageId}`))
  await publicJSON(await request(`${sessionPath}/inbox`))
  assert.equal(callbacks.filter(route => route === "context").length, 3)

  // A healthy manifest replaces the running host without replacing its sessions.
  manifestAvailable = true
  const previousManifests = callbacks.filter(route => route === "agent/manifest").length
  await delay(Math.max(0, ownerManifestAt + 60_100 - Date.now()))
  assert.equal((await publicJSON(await request(historyPath))).data.title, history.title)
  assert.equal(callbacks.filter(route => route === "agent/manifest").length, previousManifests + 1)
  await publicJSON(await request(`/binding/${sessionId}`, { computerId: null, revision: null, approval: "auto" }, owner, { method: "PUT" }))
  invokeArtifact = true
  await publicJSON(await request(`${sessionPath}/prompt`, { id: "msg_createArtifact", text: "Build the fixture calculator" }))
  const approval = await untilObserved(async () => {
    const { data } = await publicJSON(await request(`${sessionPath}/permission`))
    return data.find(item => item.action === "openwork.cloud.agent_tool")
  }, "The artifact write did not ask in Auto")
  assert.equal(approval.metadata.description, "Create an artifact: A fixture calculator\nIt uses no connected tools.")
  assert.equal(agentCalls.length, 0)
  available = [model]
  assert.ok((await publicJSON(await request("/api/model"))).data.some(item => item.id === paid.id),
    "a pending permission must keep the current host alive")
  const allowed = await request(`${sessionPath}/permission/${approval.id}/reply`, { decision: "once" })
  assert.equal(allowed.ok, true, await allowed.text())
  const afterPublish = await transcript(2)
  await untilObserved(async () => !(await publicJSON(await request("/api/model"))).data.some(item => item.id === paid.id),
    "the idle host should pick up the withdrawal")
  assert.ok(afterPublish.some(message => message.type === "user" && message.id === messageId))
  assert.ok(modelRequests[1].tools.some(tool => tool.function?.name === publishedTool.name))
  assert.equal(contextHeaders.at(-1), "1")
  assert.equal(agentCalls.length, 1)
  assert.deepEqual(agentCalls[0], { name: publishedTool.name, arguments: { title: "A fixture calculator" }, agent: "build",
    idempotencyKey: agentCalls[0].idempotencyKey, approval: { requestId: approval.id, approvedAt: agentCalls[0].approval?.approvedAt },
  })
  assert.ok(Number.isFinite(Date.parse(agentCalls[0].approval.approvedAt)))
  assert.match(agentCalls[0].idempotencyKey, /^[a-f0-9]{64}$/)
  const artifactPart = afterPublish.flatMap(message => message.content ?? []).find(part =>
    part.type === "tool" && part.name === publishedTool.name)
  assert.equal(artifactPart?.state.status, "completed", JSON.stringify(artifactPart))
  assert.deepEqual(artifactPart.state.metadata?.["openwork/mcpApp"], appLaunch)

  await stop()
  failCatalog = true
  manifestAvailable = false
  request = await boot()
  await transcript(2)
  assert.equal(failCatalog, false, "The restarted host tried the live catalog before recovering stored model IDs")
  const sentCount = modelRequests.length
  const contextCount = contextHeaders.length
  assert.equal((await publicJSON(await request(`${sessionPath}/prompt`, turn))).alreadyPresent, true)
  await unavailable(await request("/api/session", { ...create, id: "ses_catalogOffline" }))
  await unavailable(await request(`${sessionPath}/prompt`, { id: "msg_changed", text: "Change model", modelId: "gwm_other" }))
  assert.equal(modelRequests.length, sentCount)
  assert.equal(contextHeaders.length, contextCount)
  await publicJSON(await request(`${sessionPath}/prompt`, {
    id: "msg_snapshot", text: "A turn using the saved manifest", modelId: model.id, requireStoredModel: true,
  }))
  await transcript(3)
  await publicJSON(await request(`${sessionPath}/prompt`, { id: "msg_implicit", text: "Keep using this model" }))
  await transcript(4)
  assert.equal(contextHeaders.at(-1), "1", "A failed manifest read used the previously saved tools")
  assert.ok(modelRequests.at(-1).tools.some(tool => tool.function?.name === publishedTool.name))
  assert.equal(agentCalls.length, 1)

  await stop()
  const catalogCount = callbacks.filter(route => route === "catalog").length
  request = await boot("0", true)
  await publicJSON(await request(`${historyPath}/prompt`, { id: "msg_directModel", text: "A turn using the direct model URL" }))
  await transcript(1, historyPath)
  assert.equal(contextHeaders.at(-1), "1")
  assert.ok(modelRequests.at(-1).tools.some(tool => tool.function?.name === publishedTool.name))
  assert.equal(callbacks.filter(route => route === "catalog").length, catalogCount)
  assert.ifError(error)
})
