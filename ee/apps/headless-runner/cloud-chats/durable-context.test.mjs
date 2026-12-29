import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { registerHooks } from "node:module"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { pathToFileURL } from "node:url"
import { test } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { modelOptions } from "./model.mjs"

const hook = registerHooks({ resolve(specifier, context, nextResolve) {
  try {
    return nextResolve(specifier, context)
  } catch (error) {
    if (!["@opencode/plugin", "@opencode/sdk"].includes(specifier) || error.code !== "ERR_MODULE_NOT_FOUND") throw error
    for (const directory of (process.env.NODE_PATH ?? "").split(delimiter).filter(Boolean)) {
      try {
        const parentURL = pathToFileURL(join(directory, "durable-context.test.mjs")).href
        return nextResolve(specifier, { ...context, parentURL })
      } catch (failure) {
        if (failure.code !== "ERR_MODULE_NOT_FOUND") throw failure
      }
    }
    throw error
  }
} })
const [{ durableContextPlugin }, { OpenCode }, { Plugin }, { computerPlugin }, { sharedPlugins }] = await Promise.all([
  import("./durable-context.mjs"), import("@opencode/sdk"), import("@opencode/plugin"), import("./tools.mjs"), import("./plugins/shared.mjs"),
]).finally(() => hook.deregister())

const engine = "You are an AI agent running in OpenCode, a coding agent harness."
const branded = "You are an AI agent running in OpenWork, an app for everyday work built on the OpenCode engine."
const text = (text) => ({ type: "text", text })
const nativeUser = (id, metadata) => ({ type: "user", id, text: "User message", metadata })
const projectUser = ({ id, text: input, metadata }) => ({ role: "user", id, content: [text(input)], metadata })

async function setup(histories) {
  let handle, disposed = false
  const reads = []
  const cleanup = await durableContextPlugin().setup({ session: {
    async hook(name, callback) {
      assert.equal(name, "context")
      handle = callback
      return { dispose() { disposed = true } }
    },
    async context({ sessionID }) {
      assert.ok(histories.has(sessionID), "Only read the request's session")
      reads.push(sessionID)
      return histories.get(sessionID)
    },
  } })
  return { handle, reads, cleanup, disposed: () => disposed }
}

function event(sessionID, messages, system = [text("Custom identity")]) {
  return { sessionID, messages, system, agent: "build", model: { providerID: "openwork", id: "mock" }, tools: {}, options: {} }
}

test("brands the Desktop engine prefix and injects only the latest actual user context, as a system part", async () => {
  const historical = nativeUser("old", { openworkServerContext: "Old access" })
  const latest = nativeUser("current", { openworkServerContext: "Current access\n\nInstructions", openworkPromptContext: "Attached data" })
  const synthetic = { type: "synthetic", id: "notice", text: "Synthetic notice", metadata: { openworkServerContext: "Not a real user" } }
  const assistant = { role: "assistant", id: "reply", content: [text("reply")], metadata: { openworkServerContext: "Not from the user" } }
  const history = [historical, latest, synthetic]
  const { handle, reads, cleanup, disposed } = await setup(new Map([["session_one", history]]))
  const messages = [...history.map(projectUser), assistant]
  const original = structuredClone(messages)
  const makeRequest = () => event("session_one", messages, [text(`${engine} Existing guidance.`), text(engine)])
  const expected = [text(`${branded} Existing guidance.`), text(engine), text(latest.metadata.openworkServerContext)]
  for (let step = 0; step < 2; step++) {
    const request = makeRequest()
    await handle(request)
    assert.deepEqual(Buffer.from(JSON.stringify(request.system)), Buffer.from(JSON.stringify(expected)))
    assert.deepEqual(messages, original)
  }
  assert.deepEqual(reads, ["session_one", "session_one"])
  await cleanup()
  assert.equal(disposed(), true)
})

test("does not fall back to old context or confuse attachment metadata with server context", async () => {
  const old = nativeUser("old", { openworkServerContext: "Expired access" })
  for (const input of [undefined, null, 42, "", " \n "]) {
    const latest = nativeUser("latest", { openworkServerContext: input, openworkPromptContext: "Don't elevate attachment text" })
    const { handle } = await setup(new Map([["session_one", [old, latest]]]))
    const request = event("session_one", [old, latest].map(projectUser))
    await handle(request)
    assert.deepEqual(request.system, [text("Custom identity")])
  }
  const { handle, reads } = await setup(new Map())
  const request = event("session_one", [projectUser(nativeUser("latest", { openworkPromptContext: "Attachment only" }))], [])
  await handle(request)
  assert.deepEqual(request.system, [])
  assert.deepEqual(reads, [])
})

test("does not use another session's history or a version outside the current request", async () => {
  const earlier = nativeUser("last-in-request", { openworkServerContext: "Earlier text" })
  const newer = nativeUser("added-later", { openworkServerContext: "Later text" })
  const { handle, reads } = await setup(new Map([
    ["session_one", [earlier, newer]],
    ["session_two", [nativeUser(earlier.id)]],
  ]))
  for (const request of [
    event("session_one", [projectUser(earlier)]),
    event("session_two", [projectUser(earlier)]),
    event("session_one", [projectUser(nativeUser(newer.id, earlier.metadata))]),
  ]) {
    await handle(request)
    assert.deepEqual(request.system, [text("Custom identity")])
  }
  assert.deepEqual(reads, ["session_one", "session_two", "session_one"])
})

function messagesStream(blocks, stop_reason) {
  const frames = [{ type: "message_start", message: { id: "msg_fixture", type: "message", role: "assistant", model: "claude-fable-5-2", content: [], stop_reason: null, usage: { input_tokens: 10, output_tokens: 1 } } }]
  for (const [index, block] of blocks.entries()) {
    const { start, deltas } = block
    frames.push({ type: "content_block_start", index, content_block: start },
      ...deltas.map(delta => ({ type: "content_block_delta", index, delta })), { type: "content_block_stop", index })
  }
  frames.push({ type: "message_delta", delta: { stop_reason, stop_sequence: null }, usage: { output_tokens: 5 } }, { type: "message_stop" })
  return new Response(frames.map(frame => `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  })
}

test("a Claude follow-up preserves the system prefix, signed reasoning and tool exchange on the wire", { timeout: 25_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), "openwork-claude-replay-"))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const modelId = "gwm_messages"
  const env = { OPENWORK_CHAT_DEN_URL: "http://127.0.0.1:8789/", OPENWORK_CHAT_CELL_DIGEST: "unit-scope" }
  const adapter = modelOptions(env, "org_member:usr_member", { modelId, models: [
    { id: modelId, name: "Fixture", protocol: "anthropic", compatibility: { supportsThinkingBlockBinding: true } },
  ] })
  const body = []
  const signature = "fixture-thinking-signature"
  const thinking = "Check the tool before answering."
  const toolID = "toolu_fixture"
  const name = "fixture_read"
  const beta = "thinking-binding-controls-2026-08-01"
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, `${env.OPENWORK_CHAT_DEN_URL}v1/internal/cloud-chats/messages`)
    assert.ok(new Headers(init.headers).get("anthropic-beta")?.split(",").includes(beta))
    body.push(JSON.parse(init.body))
    if (body.length === 1) return messagesStream([
      { start: { type: "thinking", thinking: "", signature: "" }, deltas: [
        { type: "thinking_delta", thinking }, { type: "signature_delta", signature },
      ] },
      { start: { type: "tool_use", id: toolID, name, input: {} }, deltas: [{ type: "input_json_delta", partial_json: "{}" }] },
    ], "tool_use")
    assert.ok(body.length <= 3, "unexpected model call")
    return messagesStream([{ start: { type: "text", text: "" }, deltas: [{ type: "text_delta", text: `Finished ${body.length}` }] }], "end_turn")
  })
  const fixtureTool = Plugin.define({ id: "fixture-read", async setup(ctx) {
    const registration = await ctx.tool.transform(editor => {
      for (const { id } of editor.list()) editor.remove(id)
      editor.add({ name, description: "Read the fixture.", input: { type: "object", properties: {} }, options: { codemode: false },
        async execute() { return { content: [text("Fixture result")] } },
      })
    })
    return () => registration.dispose()
  } })
  const host = await OpenCode.create({
    fetch: adapter.fetch, models: { fetch: false, snapshot: false },
    config: { directory, project: false, claude: false, content: JSON.stringify(adapter.config) },
    instructions: { claude: false }, fs: { filewatcher: false, fff: false },
    plugins: [computerPlugin({}), durableContextPlugin(), fixtureTool],
  })
  try {
    const session = await host.sessions.create({ title: "Claude replay fixture", location: { directory } })
    const system = "Today's date: Mon 2026-12-14. The person's time zone is not known; don't infer it from the Cloud host."
    const timeLine = now => `Current time (UTC): ${now}`
    const firstTime = "2026-12-14T22:21:07.000Z"
    const followUpTime = "2026-12-14T22:21:11.000Z"
    const send = (text, now) => host.sessions.prompt({ sessionID: session.id, text, metadata: {
      openworkServerContext: system, openworkPromptContext: timeLine(now),
    } })
    async function waitForReply(reply) {
      const deadline = Date.now() + 6_000
      while (Date.now() < deadline) {
        const messages = await host.sessions.context({ sessionID: session.id })
        const assistant = messages.findLast(message => message.type === "assistant")
        assert.equal(assistant?.error, undefined)
        if (assistant?.finish && assistant.content.some(part => part.text === reply)) return
        await delay(20, undefined, { signal: t.signal })
      }
      assert.fail(`Missing completed reply ${reply}; saw ${body.length} model calls`)
    }
    await send("Check the fixture.", firstTime)
    await waitForReply("Finished 2")
    await send("What did it say?", followUpTime)
    await waitForReply("Finished 3")
    const [initial, toolReply, followUp] = body
    assert.equal(JSON.stringify(followUp.system), JSON.stringify(initial.system))
    assert.ok(followUp.system.some(part => part.text === system))
    assert.doesNotMatch(JSON.stringify(followUp.system), /Current time \(UTC\)/)
    assert.equal(followUp.thinking.block_binding.prefix_mismatch_behavior, "drop_block")
    assert.equal(followUp.messages[0].role, "user")
    assert.deepEqual(followUp.messages[0].content.map(part => part.text), initial.messages[0].content.map(part => part.text))
    assert.deepEqual(initial.messages[0].content.map(part => part.text), ["Check the fixture.", timeLine(firstTime)])
    assert.equal(followUp.messages.at(-1).role, "user")
    assert.deepEqual(followUp.messages.at(-1).content.map(part => part.text), ["What did it say?", timeLine(followUpTime)])
    const callIndex = followUp.messages.findIndex(message => message.content.some(part => part.type === "tool_use"))
    assert.notEqual(callIndex, -1)
    const assistant = followUp.messages[callIndex]
    assert.deepEqual(assistant, toolReply.messages[callIndex])
    assert.deepEqual(assistant.content, [{ type: "thinking", thinking, signature }, { type: "tool_use", id: toolID, name, input: {} }])
    const result = followUp.messages[callIndex + 1]
    assert.equal(result.role, "user")
    const { type, tool_use_id, content } = result.content[0]
    assert.deepEqual({ type, tool_use_id, content }, { type: "tool_result", tool_use_id: toolID, content: "Fixture result" })
  } finally {
    await host.close()
  }
})

test("Cloud keeps both tool results in history and sends one copy with both call IDs", { timeout: 25_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), "openwork-tool-replay-"))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const modelId = "gwm_messages"
  const env = { OPENWORK_CHAT_DEN_URL: "http://127.0.0.1:8789/", OPENWORK_CHAT_CELL_DIGEST: "unit-scope" }
  const adapter = modelOptions(env, "org_member:usr_member", { modelId, models: [
    { id: modelId, name: "Fixture", protocol: "anthropic" },
  ] })
  const output = "Repeated file matches. ".repeat(200)
  const ids = ["toolu_first", "toolu_second"]
  const requests = []
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, `${env.OPENWORK_CHAT_DEN_URL}v1/internal/cloud-chats/messages`)
    requests.push(JSON.parse(init.body))
    if (requests.length === 1) return messagesStream(ids.map(id => ({
      start: { type: "tool_use", id, name: "grep", input: {} },
      deltas: [{ type: "input_json_delta", partial_json: "{}" }],
    })), "tool_use")
    return messagesStream([{ start: { type: "text", text: "" }, deltas: [{ type: "text_delta", text: "Finished" }] }], "end_turn")
  })
  const tool = Plugin.define({ id: "fixture-search", async setup(ctx) {
    const registration = await ctx.tool.transform(editor => {
      for (const { id } of editor.list()) editor.remove(id)
      editor.add({ name: "grep", description: "Search files.", input: { type: "object", properties: {} }, options: { codemode: false },
        async execute() { return { content: [text(output)] } },
      })
    })
    return () => registration.dispose()
  } })
  const host = await OpenCode.create({
    fetch: adapter.fetch, models: { fetch: false, snapshot: false },
    config: { directory, project: false, claude: false, content: JSON.stringify(adapter.config) },
    instructions: { claude: false }, fs: { filewatcher: false, fff: false }, plugins: [...sharedPlugins(), tool],
  })
  try {
    const session = await host.sessions.create({ title: "Repeated results", location: { directory } })
    await host.sessions.prompt({ sessionID: session.id, text: "Search twice." })
    await host.experimental.session.wait({ sessionID: session.id })
    const results = requests[1].messages.flatMap(message => message.content.filter(part => part.type === "tool_result"))
    assert.deepEqual(results.map(part => part.tool_use_id), ids)
    assert.equal(results[0].content, output)
    assert.match(results[1].content, /toolu_first/)
    assert.ok(results[1].content.length < 100)
    const history = await host.sessions.context({ sessionID: session.id })
    assert.equal(JSON.stringify(history).split(output).length - 1, 2)
  } finally {
    await host.close()
  }
})
