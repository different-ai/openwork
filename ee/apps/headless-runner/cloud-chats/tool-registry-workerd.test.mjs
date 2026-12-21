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

async function startFixture(t, result, modelOptions) {
  const root = await mkdtemp(join(tmpdir(), "ow-registry-test-"))
  const model = await startTestModel(modelOptions)
  const dispatches = []
  const bridge = createServer(async (request, response) => {
    response.setHeader("content-type", "application/json")
    if (request.method === "GET" && request.url === "/computers") {
      response.end(JSON.stringify({ computers: [{ id: "fixture", label: "Fixture", folder: "/shared", online: true }] }))
    } else if (request.method === "POST" && request.url === "/execute") {
      try {
        request.setEncoding("utf8")
        let body = ""
        for await (const chunk of request) body += chunk
        dispatches.push(JSON.parse(body).call)
        // No commands run on the test host: only workerd and the native tool pipeline are real.
        response.end(JSON.stringify(result))
      } catch {
        response.writeHead(400).end(JSON.stringify({ error: "Invalid fixture dispatch" }))
      }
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
  return { api, dispatches, revision, session }
}

async function approveTool(t, fixture, { prompt, call, resource, checkApproval }) {
  const { api, dispatches, revision, session } = fixture
  await api(`${session}/prompt`, "POST", { id: "msg_registryworkerd", text: prompt, expectedBindingRevision: revision })
  let approved = false
  const until = Date.now() + 12_000
  for (;;) {
    const { data: requests } = await api(`${session}/permission`)
    if (!approved && requests.length) {
      assert.deepEqual(dispatches, [], "The Computer must not receive a dispatch before approval")
      assert.equal(requests.length, 1)
      const [request] = requests
      assert.equal(request.action, call.tool)
      assert.deepEqual(request.resources, [resource])
      assert.equal(request.metadata.description, `Computer action: ${JSON.stringify({ computer: "Fixture", call })}`)
      checkApproval?.(request.metadata)
      await api(`${session}/permission/${request.id}/reply`, "POST", { decision: "once" })
      approved = true
    }
    const { data: transcript } = await api(`${session}/message`)
    if (transcript.some(message => message.type === "idle")) {
      assert.equal(approved, true, `The ${call.tool} must wait for approval`)
      assert.deepEqual(dispatches, [call], "Only the approved Computer call may be dispatched")
      return transcript
    }
    assert.ok(Date.now() < until, `Native ${call.tool} call did not finish after ${dispatches.length} dispatches (approved: ${approved})`)
    await delay(150, undefined, { signal: t.signal })
  }
}

const nativeOptions = { skip: !process.env.WORKERD_BIN, timeout: 45_000 }

test("the native approval waits before dispatching a Computer action through workerd", nativeOptions, async t => {
  const path = "/shared/notes.txt"
  const output = "Registry fixture marker"
  const fixture = await startFixture(t, { output })
  const transcript = await approveTool(t, fixture, {
    prompt: `Read ${path}`, call: { tool: "read", input: { path } }, resource: path,
  })
  assert.ok(JSON.stringify(transcript).includes(output), "The tool result must reach the transcript")
})

test("native shell approval defaults omitted cwd and keeps nonzero Computer results through workerd", nativeOptions, async t => {
  const prompt = "Run the shell result fixture"
  const command = "printf 'shell fixture\\n' >&2; exit 7"
  const result = { output: "Registry fixture stderr preview\n", truncated: true, exitCode: 7 }
  const fixture = await startFixture(t, result, {
    extend: ({ prompt: input, offered, toolCall }) => {
      if (input === prompt && offered("shell")) return toolCall("shell", { command })
    },
  })
  const transcript = await approveTool(t, fixture, {
    prompt, call: { tool: "shell", input: { command, cwd: "/shared" } }, resource: command,
    checkApproval(metadata) {
      assert.equal(metadata.path, "/shared", "The approval must already show the effective cwd")
      assert.equal(metadata.command, command)
    },
  })
  const shell = transcript.flatMap(message => message.type === "assistant" ? message.content : [])
    .filter(part => part.type === "tool" && part.name === "shell")
  assert.equal(shell.length, 1)
  const [{ state }] = shell
  assert.equal(state.status, "completed", "A nonzero exit is a completed shell call, not a transport error")
  assert.deepEqual(state.content, [{ type: "text", text: result.output }])
  assert.equal(state.metadata?.truncated, result.truncated)
  assert.equal(state.metadata?.exitCode, result.exitCode)
  t.diagnostic("Shell cwd omitted by model; /shared shown before approval and sent once after approval; native output retained with exitCode=7 and truncated=true")
})
