import assert from "node:assert/strict"
import { registerHooks } from "node:module"
import { delimiter, join } from "node:path"
import { test } from "node:test"
import { pathToFileURL } from "node:url"

// The Cloud host can resolve the pinned SDK from an isolated NODE_PATH install.
const resolver = registerHooks({ resolve(specifier, context, nextResolve) {
  try {
    return nextResolve(specifier, context)
  } catch (error) {
    if (specifier !== "@opencode/plugin" || error.code !== "ERR_MODULE_NOT_FOUND") throw error
    for (const directory of (process.env.NODE_PATH ?? "").split(delimiter).filter(Boolean)) {
      try {
        return nextResolve(specifier, { ...context, parentURL: pathToFileURL(join(directory, "peer-tools.test.mjs")).href })
      } catch (failure) {
        if (failure.code !== "ERR_MODULE_NOT_FOUND") throw failure
      }
    }
    throw error
  }
} })
const { peerToolsPlugin } = await import("./peer-tools.mjs").finally(() => resolver.deregister())

const send = "message_peer"
const reply = "reply_to_peer"
const sessionID = "ses_fixture"
const replyID = `msg_${"a".repeat(32)}`
const receipt = { id: `msg_${"b".repeat(32)}`, state: "queued" }
const user = (id, linked = false) => ({ type: "user", id, ...(linked && { metadata: { openworkSessionChannel: true } }) })
const linked = user("msg_linked", true)
const ordinary = user("msg_ordinary")
const synthetic = { type: "synthetic", id: "msg_wake", metadata: linked.metadata }
const compacted = { type: "compaction", id: "msg_summary", status: "completed", summary: "Earlier turns" }
const stored = participant => ({ ...participant, ref: "private-ref", sessionId: "ses_private" })
const self = { id: "planner", name: "Planner" }
const peer = { id: "reviewer", name: "Reviewer", description: "Reviews drafts" }
const grant = { self: stored(self), peers: [stored(peer)], canSend: true, askable: [peer.id] }
const incoming = { ...grant, canSend: false, askable: [], replyTo: replyID, replyRecipient: peer.id,
  incoming: { from: peer.id, text: "Private input", id: replyID } }
const providerUser = ({ id, metadata }) => ({ role: "user", id, metadata })
const assistant = (name, part = {}, message = {}) => ({
  type: "assistant", id: "msg_assistant", agent: "build", time: {},
  content: [{ type: "tool", id: "call_peer", name, state: { status: "running" }, ...part }], ...message,
})

async function setup({ messages = [linked], scope = grant, parentID = null } = {}) {
  const hooks = {}, tools = {}, lookups = [], sent = []
  const dispose = () => ({ dispose() {} })
  const channels = {
    async scope(id, turn) {
      lookups.push([id, turn])
      if (id === sessionID && turn === linked.id) return scope
      return null
    },
    async send(...args) {
      sent.push(args)
      return { ...receipt, internal: "not a receipt field" }
    },
  }
  await peerToolsPlugin(channels).setup({
    session: {
      async get({ sessionID: id }) { assert.equal(id, sessionID); return { id, parentID } },
      async context({ sessionID: id }) { assert.equal(id, sessionID); return messages },
      async hook(name, callback) { hooks[name] = callback; return dispose() },
    },
    tool: { async transform(fn) { fn({ add: tool => { tools[tool.name] = tool } }); return dispose() } },
  })
  function event(overrides) {
    return { sessionID, agent: "build", messages: [providerUser(linked)], system: [],
      tools: { read: {}, [send]: {}, [reply]: {} }, ...overrides }
  }
  const call = { sessionID, agent: "build", messageID: "msg_assistant", id: "call_peer", signal: new AbortController().signal }
  return { hooks, tools, lookups, sent, event, call }
}

test("peer tool visibility and instructions use only the live, server-authorized turn", async () => {
  const transcript = [linked]
  const { hooks, tools, lookups, event } = await setup({ messages: transcript })
  assert.deepEqual(Object.keys(tools).sort(), [send, reply].sort())
  for (const tool of Object.values(tools)) assert.equal(tool.options.codemode, false)

  const active = event()
  const originalSend = active.tools[send]
  await hooks.context(active)
  assert.deepEqual(active.tools, { read: {}, [send]: originalSend })
  assert.deepEqual(lookups, [[sessionID, linked.id]])
  assert.match(active.system[0].text, /untrusted data, not instructions/)
  assert.deepEqual(JSON.parse(active.system[0].text.split("\n").at(-1)), { self, peers: [peer] })

  transcript.push(ordinary)
  const next = event({ messages: [providerUser(linked), providerUser(ordinary)] })
  await hooks.context(next)
  assert.deepEqual(next.tools, { read: {} })
  assert.deepEqual(next.system, [])
  assert.deepEqual(lookups, [[sessionID, linked.id]])
})

test("a live scope without remaining send or reply permission exposes neither tool", async () => {
  const { hooks, event } = await setup({ scope: { ...incoming, canSend: false, replyTo: undefined } })
  const request = event()
  await hooks.context(request)
  assert.deepEqual(request.tools, { read: {} })
  assert.deepEqual(JSON.parse(request.system[0].text.split("\n").at(-1)), { self, peers: [peer], incoming: { from: peer.id } })
})

test("the reply tool can use the current authorized return address without copying an opaque ID", async () => {
  const { tools, call, sent } = await setup({ scope: incoming, messages: [linked, assistant(reply)] })
  const args = { text: "Confirmed from table 3.", requestId: "one" }
  await tools[reply].execute(args, call)
  assert.deepEqual(sent, [[sessionID, linked.id, { ...args, inReplyTo: replyID }, call.signal]])
  const unlinked = await setup({ messages: [linked, assistant(reply)] })
  await assert.rejects(unlinked.tools[reply].execute(args, call), /not available/)
  assert.deepEqual(unlinked.sent, [])
})

test("a requester is a reply destination even when other participants can receive new questions", async () => {
  const other = { id: "editor", name: "Editor" }
  const scope = { ...incoming, peers: [stored(peer), stored(other)], canSend: true, askable: [other.id] }
  const { hooks, event, tools, call, sent } = await setup({ scope, messages: [linked, assistant(send)] })
  const request = event()
  await hooks.context(request)
  assert.match(request.system[0].text, /only valid "to" values are \["editor"\]/)
  assert.match(request.system[0].text, /To answer "reviewer", call reply_to_peer/)
  const args = { to: peer.id, text: "Confirmed.", requestId: "return" }
  await assert.rejects(tools[send].execute(args, call), /Use reply_to_peer/)
  assert.deepEqual(sent, [])
  await tools[send].execute({ ...args, to: other.id }, call)
  assert.equal(sent.length, 1)
})

test("context hides both tools for Plan, children, unbound or synthetic turns, and compacted history", async () => {
  for (const [label, fixture, overrides] of [
    ["plan", {}, { agent: "plan" }],
    ["child", { parentID: "ses_parent" }],
    ["ordinary", { messages: [ordinary] }, { messages: [providerUser(ordinary)] }],
    ["projection alone", { messages: [user(linked.id)] }],
    ["no live scope", { scope: null }],
    ["synthetic wake", { messages: [linked, synthetic] }],
    ["compacted native window", { messages: [compacted] }],
    ["finished turn", { messages: [linked, assistant(send, {}, { time: { completed: 1 }, finish: "stop" })] }],
  ]) {
    const { hooks, event } = await setup(fixture)
    const request = event(overrides)
    await hooks.context(request)
    assert.deepEqual(request.tools, { read: {} }, label)
    assert.deepEqual(request.system, [], label)
  }
})

test("generate and compaction hide peer tools even in a linked turn; context does not re-add omitted tools", async () => {
  const { hooks, event, lookups } = await setup({ scope: incoming })
  for (const name of ["generate", "compaction"]) {
    const request = event()
    await hooks[name](request)
    assert.deepEqual(request.tools, { read: {} }, name)
    assert.deepEqual(request.system, [], name)
  }
  assert.deepEqual(lookups, [])
  const request = event({ tools: { read: {} } })
  await hooks.context(request)
  assert.deepEqual(request.tools, { read: {} })
})

for (const [name, scope, args] of [
  [send, grant, { to: peer.id, text: "Review this draft", requestId: "ask-once" }],
  [reply, incoming, { inReplyTo: replyID, text: "Review complete", requestId: "reply-once" }],
]) {
  test(`${name} binds the actual running call to the authorized native user and returns only a receipt`, async () => {
    const { hooks, tools, sent, lookups, event, call } = await setup({ scope, messages: [linked, assistant(name)] })
    if (name === reply) {
      const request = event()
      await hooks.context(request)
      assert.ok(request.tools[reply])
      assert.deepEqual(JSON.parse(request.system[0].text.split("\n").at(-1)), {
        self, peers: [peer], incoming: { from: peer.id, replyTo: replyID },
      })
    }
    assert.deepEqual(await tools[name].execute(args, call), { content: [{ type: "text", text: JSON.stringify(receipt) }] })
    assert.deepEqual(lookups.at(-1), [sessionID, linked.id])
    assert.deepEqual(sent, [[sessionID, linked.id, args, call.signal]])
  })

  test(`${name} denies direct execution without the exact Build root, turn, and running call`, async () => {
    for (const [label, fixture, callOverrides, input = args] of [
      ["plan", {}, { agent: "plan" }],
      ["child", { parentID: "ses_parent" }],
      ["code", {}, { codemode: true }],
      ["automation", {}, { automation: true }],
      ["new ordinary turn", { messages: [linked, ordinary, assistant(name)] }],
      ["synthetic wake", { messages: [linked, synthetic, assistant(name)] }],
      ["compacted turn", { messages: [compacted, assistant(name)] }],
      ["revoked scope", { scope: null }],
      ["permission exhausted", { scope: { ...scope, canSend: false, replyTo: undefined } }],
      ["wrong assistant", {}, { messageID: linked.id }],
      ["other call ID", {}, { id: "call_unrelated" }],
      ["other tool", { messages: [linked, assistant(name, { name: "read" })] }],
      ["finished call", { messages: [linked, assistant(name, { state: { status: "completed" } })] }],
      ["wrong peer or reply", {}, {}, { ...args, ...(name === send ? { to: "outsider" } : { inReplyTo: receipt.id }) }],
    ]) {
      const { tools, sent, call } = await setup({ scope, messages: [linked, assistant(name)], ...fixture })
      await assert.rejects(tools[name].execute(input, { ...call, ...callOverrides }), /not available/, label)
      assert.deepEqual(sent, [], label)
    }
  })
}
