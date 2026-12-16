import assert from "node:assert/strict"
import { createHash, randomUUID } from "node:crypto"
import { once } from "node:events"
import { createServer } from "node:http"
import { test } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { startLocalCloud } from "./local.mjs"

const chats = "/v1/cloud/chats"
const engine = `${chats}/engine/opencode2`
const remote = "/v1/remote-sessions"
const id = prefix => `${prefix}_${randomUUID().replaceAll("-", "")}`
const prompt = "Run the fixture connector action"
const marker = "Local issue created once"
const capability = "mcp:emc_fixture:create_issue"

function status(result, expected) {
  assert.equal(result.status, expected, JSON.stringify(result.body))
  return result.body
}

async function eventually(t, label, read) {
  const deadline = Date.now() + 20_000
  while (Date.now() < deadline) {
    const found = await read()
    if (found) return found
    await delay(50, undefined, { signal: t.signal })
  }
  assert.fail(`Timed out waiting for ${label}`)
}

async function fixture({ denUrl, denToken }, calls) {
  const server = createServer(async (request, response) => {
    try {
      const chunks = []
      for await (const chunk of request) chunks.push(chunk)
      const body = Buffer.concat(chunks)
      if (request.url !== "/v1/internal/cloud-chats/mcp") {
        const forwarded = await fetch(`${denUrl}${request.url}`, { method: request.method,
          headers: request.headers, ...(body.length ? { body } : {}) })
        response.writeHead(forwarded.status, { "content-type": forwarded.headers.get("content-type") ?? "application/json" })
        response.end(Buffer.from(await forwarded.arrayBuffer()))
        return
      }
      assert.equal(request.method, "POST")
      assert.equal(request.headers.authorization, `Bearer ${denToken}`)
      calls.push({ owner: request.headers["x-openwork-chat-owner"], input: JSON.parse(body.toString("utf8")) })
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ outcome: "completed", text: marker }))
    } catch {
      response.writeHead(500).end()
    }
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(resolve => {
    server.close(resolve)
    server.closeAllConnections()
  }) }
}

test("Workerd prompts for one connector write and does not repeat a duplicate tool call", { timeout: 240_000 }, async t => {
  assert.ok(!process.env.OPENWORK_CHAT_MODEL_URL?.trim() && !process.env.OPENWORK_CHAT_MODEL_ID?.trim())
  const calls = []
  const { den, request, close, host, orgId, owner } = await startLocalCloud({ web: false, testDenCallback: config => fixture(config, calls) })
  t.after(close)
  const sessionId = id("ses")
  const messageId = id("msg")
  const permissionPath = `${engine}/api/session/${sessionId}/permission`
  const messagesPath = `${engine}/api/session/${sessionId}/message`
  status(await request("POST", chats, { sessionId, title: "Connector fixture" }), 200)
  const send = { cloudChat: true, sessionId, messageId, prompt, expectedBindingRevision: null }
  const accepted = await request("POST", `${remote}/send`, send)
  assert.ok([200, 202].includes(accepted.status), JSON.stringify(accepted.body))

  const pending = await eventually(t, "a one-time connector approval", async () =>
    status(await request("GET", permissionPath), 200).data.find(item => item.action === "openwork.cloud.connector"))
  assert.equal(calls.length, 0)
  assert.deepEqual(pending.resources, [capability])
  assert.equal(pending.metadata.description, `Run a connector action that may change your connected account: ${capability}\nArguments: {"title":"Local connector fixture"}`)
  const approval = await request("POST", `${permissionPath}/${pending.id}/reply`, { decision: "once" })
  assert.ok([200, 204].includes(approval.status), JSON.stringify(approval.body))

  const tool = await eventually(t, "the actual connector result", async () => {
    const response = status(await request("GET", messagesPath), 200)
    return response.data.flatMap(message => message.content ?? []).find(part =>
      part.type === "tool" && part.state?.status === "completed" && JSON.stringify(part.state).includes(marker))
  })
  assert.equal(tool.tool ?? tool.name, "cloud_connector_act")
  assert.equal(calls.length, 1)
  assert.equal(calls[0].owner, `${orgId}:${owner.userId}`)
  assert.equal(calls[0].input.approval.requestId, pending.id)
  const expectedKey = createHash("sha256").update(JSON.stringify([sessionId, pending.source.messageID, pending.source.id])).digest("hex")
  assert.equal(calls[0].input.idempotencyKey, expectedKey)
  assert.deepEqual(calls[0].input.arguments, { title: "Local connector fixture" })
  await eventually(t, "the fixture run to finish", async () => {
    const history = status(await request("GET", `${chats}/${sessionId}/runs`), 200)
    return history.runs.some(run => run.messageId === messageId && run.status === "completed")
  })

  await host.restart()
  const duplicate = await request("POST", `${remote}/send`, send)
  assert.ok([200, 202].includes(duplicate.status), JSON.stringify(duplicate.body))
  const reopened = status(await request("GET", messagesPath), 200)
  assert.match(JSON.stringify(reopened.data), new RegExp(marker))
  assert.equal(calls.length, 1)

  const duplicatedTool = await request("POST", `${remote}/send`, { ...send, messageId: id("msg"), prompt: `${prompt} twice` })
  assert.ok([200, 202].includes(duplicatedTool.status), JSON.stringify(duplicatedTool.body))
  await eventually(t, "the engine to refuse duplicate tool call IDs", async () => {
    const snapshot = status(await request("GET", messagesPath), 200)
    return snapshot.data.some(message => message.outcome === "failed" && /^Duplicate tool input start: /.test(message.error?.message))
  })
  assert.equal(calls.length, 1)

  status(await den.setFeature(orgId, "cloudChats", false), 200)
  const off = await request("POST", chats, { sessionId: id("ses"), title: "Disabled fixture" })
  assert.ok([403, 404].includes(off.status), JSON.stringify(off.body))
  assert.equal(calls.length, 1)
})
