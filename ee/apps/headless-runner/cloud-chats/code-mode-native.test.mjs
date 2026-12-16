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

test("the Cloud cell runs scripts through its native model tool and approval boundary", { skip: !process.env.WORKERD_BIN, timeout: 60_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "ow-code-mode-native-"))
  const model = await startTestModel()
  const dispatches = []
  const bridge = createServer(async (request, response) => {
    response.setHeader("content-type", "application/json")
    if (request.method === "GET" && request.url === "/computers") {
      response.end(JSON.stringify({ computers: [{ id: "fixture", label: "Fixture", folder: "/shared", online: true }] }))
      return
    }
    if (request.method === "POST" && request.url === "/execute") {
      const requestText = await new Response(request).text()
      dispatches.push(JSON.parse(requestText))
      response.end(JSON.stringify({ output: "registry-fixture-output" }))
      return
    }
    response.writeHead(404).end()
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
  const cellToken = "cell-script-test"
  host = await startChatHost({ root, env: {
    OPENWORK_CHAT_MODEL_URL: model.url, OPENWORK_CHAT_MODEL_ID: "local-test", OPENWORK_CHAT_MODEL_KEY: "local-no-key",
    OPENWORK_CHAT_CELL_TOKEN: cellToken, OPENWORK_CHAT_COMPUTER_TOKEN: "computer-script-test",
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
  const sessionID = "ses_scriptworkerd"
  const session = `/api/session/${sessionID}`
  await api("/api/session", "POST", { id: sessionID, title: "Script fixture" })
  const { revision } = await api(`/binding/${sessionID}`, "PUT", { computerId: "fixture", revision: null, approval: "ask" })
  const code = 'return await tools.read({path:"/shared/notes.txt"});'
  await api(`${session}/prompt`, "POST", { id: "msg_scriptworkerd", text: `script: ${code}`, expectedBindingRevision: revision })
  const approvals = []
  const deadline = Date.now() + 20_000
  for (;;) {
    const { data: requests } = await api(`${session}/permission`)
    assert.ok(requests.length <= 1)
    const [request] = requests
    if (request && !approvals.some(item => item.id === request.id)) {
      assert.deepEqual(dispatches, [])
      approvals.push(request)
      await api(`${session}/permission/${request.id}/reply`, "POST", { decision: "once" })
    }
    const { data: transcript } = await api(`${session}/message`)
    if (transcript.some(message => message.type === "idle")) {
      assert.ok(JSON.stringify(transcript).includes("registry-fixture-output"), JSON.stringify(transcript))
      assert.deepEqual(approvals.map(item => item.action), ["Run a script", "read"])
      assert.deepEqual(approvals[0].resources, [code])
      assert.equal(approvals[0].metadata.description, code)
      assert.deepEqual(approvals[1].resources, ["/shared/notes.txt"])
      assert.match(approvals[1].metadata.description, /^Computer action: /)
      assert.equal(dispatches.length, 1)
      break
    }
    assert.ok(Date.now() < deadline, "The script did not finish")
    await delay(100, undefined, { signal: t.signal })
  }
  await api(`/binding/${sessionID}`, "PUT", { computerId: "fixture", revision, approval: "auto" })
  const autoCode = `const one = await tools.read({path:"/shared/one.txt"});
const two = await tools.read({path:"/shared/two.txt"});
await tools.write({path:"/shared/combined.txt", content:one + "\\n" + two});
return "combined fixture output";`
  const id = "msg_scriptworkerd_auto"
  await api(`${session}/prompt`, "POST", { id, text: `script: ${autoCode}`, expectedBindingRevision: revision })
  for (;;) {
    const { data: requests } = await api(`${session}/permission`)
    assert.deepEqual(requests, [])
    const { data: transcript } = await api(`${session}/message?order=asc`)
    const index = transcript.findIndex(message => message.id === id)
    if (index >= 0 && transcript.slice(index + 1).some(message => message.type === "idle")) {
      assert.equal(dispatches.length, 4, JSON.stringify(transcript.slice(index + 1)))
      break
    }
    assert.ok(Date.now() < deadline, "The Auto script did not finish")
    await delay(100, undefined, { signal: t.signal })
  }
  const interrupted = { id: "msg_scriptworkerd_restart", expectedBindingRevision: revision,
    text: 'script: await tools.write({path:"/shared/completed.txt",content:"done"}); await tools.shell({cwd:"/shared",command:"chmod -R u+w ."});' }
  await api(`${session}/prompt`, "POST", interrupted)
  for (;;) {
    const { data: requests } = await api(`${session}/permission`)
    if (requests.length) {
      assert.equal(requests.length, 1)
      assert.equal(requests[0].action, "shell")
      assert.equal(requests[0].metadata.caution, "change permissions or ownership broadly")
      break
    }
    assert.ok(Date.now() < deadline, "The script did not pause at the risky command")
    await delay(100, undefined, { signal: t.signal })
  }
  assert.equal(dispatches.length, 5)
  await host.restart()
  assert.deepEqual((await api(`${session}/permission`)).data, [])
  assert.equal((await api(`${session}/prompt`, "POST", interrupted)).alreadyPresent, true)
  assert.equal(dispatches.length, 5)
})
