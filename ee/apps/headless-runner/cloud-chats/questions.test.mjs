import assert from "node:assert/strict"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { questionDescription } from "@openwork/agent-rules/instructions/agent-questions"
import { startChatHost } from "./host.mjs"
import { isNativeQuestionTool } from "./questions.mjs"

const question = { header: "Format", question: "Which format should I use?", options: [
  { label: "Summary", description: "A short overview" }, { label: "Table", description: "A structured overview" },
] }

test("the allowlist keeps only the pinned native question registration", () => {
  const native = { id: "question", name: "question", options: { codemode: false } }
  assert.equal(isNativeQuestionTool(native), true)
  for (const tool of [
    { ...native, id: "read", name: "read" },
    { ...native, id: "mcp_question" },
    { ...native, name: "bash" },
    { ...native, options: { codemode: true } },
    { ...native, options: undefined },
  ]) assert.equal(isNativeQuestionTool(tool), false)
})

test("the real worker waits for its session's native form across client reconnects", { timeout: 60_000 }, async t => {
  const modelId = "local-question-test"
  const offered = []
  const unavailableCodeMarker = "unexpected-code-mode-result"
  const server = createServer(async (request, response) => {
    assert.equal(request.url, "/v1/chat/completions")
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const { messages, tools } = JSON.parse(Buffer.concat(chunks))
    const last = messages.at(-1)
    const names = tools?.map(tool => tool.function.name) ?? []
    if (last.role === "user") offered.push(names)
    const nativeQuestion = tools?.find(tool => tool.function.name === "question")
    if (nativeQuestion) assert.equal(nativeQuestion.function.description, questionDescription)
    const content = typeof last.content === "string" ? last.content : JSON.stringify(last.content)
    const probe = last.role === "user" && content.includes("Probe unavailable tool.")
    const delegates = last.role === "user" && content.includes("Delegate a fixture task.")
    const asks = last.role === "user" && names.includes("question")
    const call = delegates ? { id: "call_delegate_fixture", name: "subagent", input: {
      agent: "general", description: "Fixture task", prompt: "Summarize the fixture.",
    } } : probe ? { id: "call_probe_execute", name: "execute", input: {
      code: `return '${unavailableCodeMarker.slice(0, 10)}' + '${unavailableCodeMarker.slice(10)}'`,
    } }
      : asks ? { id: "call_choose_format", name: "question", input: { questions: [question] } } : null
    const delta = call ? { tool_calls: [{ index: 0, id: call.id, type: "function", function: {
      name: call.name, arguments: JSON.stringify(call.input),
    } }] } : { content }
    const frame = (part, reason) => `data: ${JSON.stringify({ id: "chatcmpl-question", object: "chat.completion.chunk",
      created: 1, model: modelId, choices: [{ index: 0, delta: part, finish_reason: reason }],
    })}\n\n`
    response.writeHead(200, { "content-type": "text/event-stream" })
    response.end(frame({ role: "assistant" }, null) + frame(delta, null) + frame({}, call ? "tool_calls" : "stop") + "data: [DONE]\n\n")
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  let root, host
  t.after(async () => {
    try { await host?.close() }
    finally {
      try { await new Promise(resolve => server.close(resolve)) }
      finally { if (root) await rm(root, { recursive: true, force: true }) }
    }
  })
  root = await mkdtemp(join(tmpdir(), "ow-cloud-question-"))
  host = await startChatHost({ root, env: {
    OPENWORK_CHAT_CELL_TOKEN: "local-chat-fixture",
    OPENWORK_CHAT_MODEL_KEY: "local-model-fixture",
    OPENWORK_CHAT_MODEL_URL: `http://127.0.0.1:${server.address().port}/v1`,
    OPENWORK_CHAT_MODEL_ID: modelId,
  } })

  function client(owner = "testorg:member") {
    return async (path, method = "GET", body) => {
      const response = await fetch(`${host.url}${path}`, { method, signal: t.signal, headers: {
        authorization: "Bearer local-chat-fixture", "x-openwork-chat-owner": owner, "content-type": "application/json",
      }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
      const text = await response.text()
      return { status: response.status, body: text ? JSON.parse(text) : null }
    }
  }
  async function until(check, label) {
    for (let attempt = 0; attempt < 100; attempt++) {
      const result = await check()
      if (result) return result
      await delay(100, undefined, { signal: t.signal })
    }
    assert.fail(label)
  }

  const author = client()
  const reopened = client()
  const first = "/api/session/ses_questiontest"
  const second = "/api/session/ses_otherquestiontest"
  for (const id of ["ses_questiontest", "ses_otherquestiontest"]) {
    const create = await author("/api/session", "POST", { id, title: "Test chat" })
    assert.equal(create.body?.data?.id, id)
  }
  const prompt = await author(`${first}/prompt`, "POST", { id: "msg_questiontest", text: "Choose a format." })
  assert.ok(prompt.status < 300)
  await until(() => offered.length > 0, "Model did not receive the turn")
  assert.ok(offered[0].includes("question"), "Native question tool must be advertised")
  assert.ok(offered[0].includes("subagent"), "Native delegation must be advertised")
  assert.deepEqual(offered[0].filter(name => !["question", "subagent", "run_script", "shell", "read", "write", "edit", "glob", "grep"].includes(name)), [],
    "Other native tools must not be exposed")

  const form = await until(async () => (await reopened(`${first}/form`)).body?.data?.[0], "No pending native form")
  assert.equal(form.sessionID, "ses_questiontest")
  assert.equal(form.metadata.kind, "question")
  assert.equal(form.fields[0].description, question.question)
  assert.equal((await reopened("/runs/ses_questiontest")).body?.runs?.[0]?.status, "waiting")
  assert.equal((await reopened(`${first}/prompt`, "POST", { id: "msg_other", text: "A second turn." })).body?.error, "cloud_run_busy")
  const suffix = `/form/${form.id}/reply`
  const reply = { answer: { q0: "Table" } }
  assert.equal((await client("testorg:another")(`${first}${suffix}`, "POST", reply)).status, 404)
  assert.equal((await reopened(`${second}${suffix}`, "POST", reply)).status, 404)
  assert.deepEqual((await reopened(`${first}/permission`)).body?.data, [])
  assert.equal((await reopened(`${first}${suffix}`, "POST", reply)).status, 204)
  assert.deepEqual((await reopened(`${first}/form`)).body?.data, [])
  await until(async () => (await reopened("/runs/ses_questiontest")).body?.runs?.[0]?.status === "completed", "Answer did not resume the same run")
  assert.match(JSON.stringify((await reopened(`${first}/message`)).body), /Which format should I use\?[^\n]*Table/)

  const forced = await reopened(`${second}/prompt`, "POST", { id: "msg_forced", text: "Probe unavailable tool." })
  assert.ok(forced.status < 300)
  await until(async () => (await reopened("/runs/ses_otherquestiontest")).body?.runs?.[0]?.status === "completed", "Forced Code Mode probe did not finish")
  const messages = (await reopened(`${second}/message`)).body?.data
  assert.match(JSON.stringify(messages), /No tool named [^\w]*execute|not available for this request/)
  assert.ok(!messages.some(message => message.type === "assistant" && JSON.stringify(message).includes(unavailableCodeMarker)),
    "A forged Code Mode call must not execute JavaScript")

  const selection = await author("/binding/ses_otherquestiontest", "PUT", { computerId: null, revision: null, approval: "ask" })
  assert.equal(selection.status, 200)
  const delegate = await author(`${second}/prompt`, "POST", { id: "msg_delegate", text: "Delegate a fixture task." })
  assert.ok(delegate.status < 300)
  const approval = await until(async () => (await reopened(`${second}/permission`)).body?.data?.[0], "Ask mode did not pause delegation")
  assert.equal(approval.action, "subagent")
  assert.equal((await reopened(`${second}/permission/${approval.id}/reply`, "POST", { decision: "reject" })).status, 204)
  await until(async () => {
    const run = (await reopened("/runs/ses_otherquestiontest")).body?.runs?.find(run => run.messageId === "msg_delegate")
    return ["completed", "failed"].includes(run?.status)
  }, "Declined delegation did not finish")
  const childSessions = await reopened(`/api/session?parentID=ses_otherquestiontest`)
  assert.equal(childSessions.status, 200)
  assert.deepEqual(childSessions.body?.data, [])
})
