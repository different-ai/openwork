import assert from "node:assert/strict"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { startChatHost } from "./host.mjs"
import { startTestModel } from "./test-model.mjs"

test("the native approval waits before dispatching a Computer action through workerd", {
  skip: !process.env.WORKERD_BIN, timeout: 45_000,
}, async t => {
  const root = await mkdtemp(join(tmpdir(), "ow-registry-test-"))
  const model = await startTestModel()
  let dispatches = 0
  const marker = "Registry fixture marker"
  const bridge = createServer((request, response) => {
    response.setHeader("content-type", "application/json")
    if (request.method === "GET" && request.url === "/computers") {
      response.end(JSON.stringify({ computers: [{ id: "fixture", label: "Fixture", folder: "/shared", online: true }] }))
    } else if (request.method === "POST" && request.url === "/execute") {
      dispatches++
      response.end(JSON.stringify({ output: marker }))
    } else {
      response.writeHead(404).end()
    }
  }).listen(0, "127.0.0.1")
  await once(bridge, "listening")
  let host
  t.after(async () => {
    await host?.close()
    bridge.closeAllConnections()
    await new Promise(resolve => bridge.close(resolve))
    await model.close()
    await rm(root, { recursive: true, force: true })
  })
  const cellToken = "cell-registry-test"
  host = await startChatHost({ root, env: {
    OPENWORK_CHAT_MODEL_URL: model.url, OPENWORK_CHAT_MODEL_ID: "local-test", OPENWORK_CHAT_MODEL_KEY: "local-no-key",
    OPENWORK_CHAT_CELL_TOKEN: cellToken, OPENWORK_CHAT_COMPUTER_TOKEN: "computer-registry-test",
    OPENWORK_CHAT_COMPUTER_URL: `http://127.0.0.1:${bridge.address().port}`,
  } })
  async function api(path, method = "GET", body) {
    const response = await fetch(`${host.url}${path}`, {
      method, body: body && JSON.stringify(body), signal: AbortSignal.any([t.signal, AbortSignal.timeout(8_000)]),
      headers: { authorization: `Bearer ${cellToken}`, "x-openwork-chat-owner": "org_fixture:usr_fixture", "content-type": "application/json" },
    })
    const result = response.status === 204 ? {} : await response.json()
    assert.ok(response.ok, `${method} ${path} returned ${response.status}: ${result.error ?? "unexpected response"}`)
    return result
  }
  const sessionID = "ses_registryworkerd"
  const session = `/api/session/${sessionID}`
  await api("/api/session", "POST", { id: sessionID, title: "Registry fixture" })
  const { revision } = await api(`/binding/${sessionID}`, "PUT", { computerId: "fixture", revision: null, approval: "ask" })
  await api(`${session}/prompt`, "POST", { id: "msg_registryworkerd", text: "Read /shared/notes.txt", expectedBindingRevision: revision })
  let approved = false
  const until = Date.now() + 12_000
  for (;;) {
    const { data: requests } = await api(`${session}/permission`)
    if (!approved && requests.length) {
      assert.equal(dispatches, 0)
      assert.equal(requests.length, 1)
      const [request] = requests
      assert.equal(request.action, "read")
      assert.deepEqual(request.resources, ["/shared/notes.txt"])
      assert.equal(request.metadata.description, 'Computer action: {"computer":"Fixture","call":{"tool":"read","input":{"path":"/shared/notes.txt"}}}')
      await api(`${session}/permission/${request.id}/reply`, "POST", { decision: "once" })
      approved = true
    }
    const { data: transcript } = await api(`${session}/message`)
    if (transcript.some(message => message.type === "idle")) {
      assert.equal(approved, true, "The read must wait for approval")
      assert.equal(dispatches, 1)
      assert.ok(JSON.stringify(transcript).includes(marker), "The tool result must reach the transcript")
      return
    }
    assert.ok(Date.now() < until, `Native tool call did not finish after ${dispatches} dispatches (approved: ${approved})`)
    await delay(150, undefined, { signal: t.signal })
  }
})
