import assert from "node:assert/strict"
import { test } from "node:test"
import { setImmediate } from "node:timers/promises"
import { createDelegation, rootPermission } from "./delegation.mjs"
import { memberSessionAccess } from "./native-routes.mjs"

const input = { agent: "general", description: "Test delegated task", prompt: "A synthetic task" }
const root = { id: "ses_root" }
const binding = { computerId: "managed", revision: "revision" }
const bindings = {
  async get(id) { assert.equal(id, root.id); return binding },
  async approval(id) { assert.equal(id, root.id); return "ask" },
}

function harness(t, options, sessions = new Map([[root.id, root]])) {
  const policy = createDelegation(bindings, options)
  let emit
  const eventStream = new ReadableStream({ start(controller) { emit = event => controller.enqueue(event) } })
  const stop = policy.connect({
    session: {
      async get({ sessionID }) { return sessions.get(sessionID) },
      async interrupt({ sessionID }) { emit({ type: "session.execution.interrupted", data: { sessionID } }) },
    },
    event: { subscribe: ({ signal }) => eventStream.values({ preventCancel: signal.aborted }) },
  })
  t.after(stop)
  const run = policy.wrap(async (_, context) => {
    const id = `ses_task${sessions.size}`
    sessions.set(id, { id, parentID: context.sessionID })
    await context.progress({ sessionID: id })
    return id
  })
  const launch = (sessionID = root.id, agent = "build", raw = input) =>
    run(raw, { sessionID, agent, signal: new AbortController().signal, progress: async () => {} })
  return { policy, launch, emit, sessions }
}

test("reserves all four child slots before concurrent launches and releases them at terminal events", async t => {
  const { launch, policy, emit } = harness(t)
  const launched = await Promise.all(Array.from({ length: 5 }, () => launch()))
  assert.equal(new Set(launched.slice(0, 4)).size, 4)
  assert.match(launched[4].content[0].text, /4 delegated tasks at once/)
  assert.equal(policy.running(root.id), true)
  emit({ type: "session.execution.succeeded", data: { sessionID: launched[0] } })
  await setImmediate()
  assert.equal(typeof await launch(), "string")
})

test("child completion frees a slot but keeps the root busy until it receives the result", async t => {
  const { launch, policy, emit } = harness(t)
  const childID = await launch()
  emit({ type: "session.execution.succeeded", data: { sessionID: childID } })
  const inboxID = "msg_report"
  emit({ type: "session.inbox.enqueued", data: { sessionID: root.id, inboxID, item: {
    type: "synthetic", payload: { metadata: { source: "subagent", childID } },
  } } })
  emit({ type: "session.inbox.delivered", data: { sessionID: "ses_other", inboxID } })
  await setImmediate()
  assert.equal(policy.running(root.id), true)
  await assert.rejects(policy.inheritedContext(childID), /was stopped/)
  emit({ type: "session.inbox.delivered", data: { sessionID: root.id, inboxID } })
  await setImmediate()
  assert.equal(policy.running(root.id), false)
})

test("children inherit Plan, root binding, and approval; stale children fail closed after restart", async t => {
  const { launch, policy, sessions } = harness(t)
  const child = await launch(root.id, "plan")
  assert.deepEqual(await policy.inheritedContext(child, { agent: "general" }), {
    rootID: root.id, depth: 1, readOnly: true, rootAgent: "plan", binding, approval: "ask",
  })
  await assert.rejects(policy.checkTool({ sessionID: child, agent: "general", tool: "write" }), /read-only/)
  await assert.rejects(policy.checkTool({ sessionID: child, agent: "general", tool: "execute" }), /read-only/)
  await policy.checkTool({ sessionID: child, agent: "general", tool: "read" })
  assert.match((await launch(child, "general")).content[0].text, /cannot delegate any further/)
  assert.match((await launch(root.id, "build", { ...input, sessionID: child })).content[0].text, /Start a new/)
  assert.match((await launch(root.id, "build", { ...input, model: "other/model" })).content[0].text, /current model/)
  const restarted = harness(t, undefined, sessions).policy
  assert.equal(await restarted.rootOf(child), root.id)
  await assert.rejects(restarted.inheritedContext(child, { agent: "general" }), /was stopped/)
  sessions.set("ses_cycle", { id: "ses_cycle", parentID: "ses_cycle" })
  await assert.rejects(restarted.rootOf("ses_cycle"), /Could not find/)
})

test("a child stop leaves siblings; a root stop closes all descendants; configured limits fail closed", async t => {
  const { policy, launch } = harness(t, { maxDepth: "2", maxConcurrent: "3" })
  const child = await launch()
  const grandchild = await launch(child, "general")
  const sibling = await launch()
  assert.deepEqual(await policy.stop(child), [child, grandchild])
  await assert.rejects(policy.inheritedContext(grandchild), /was stopped/)
  assert.equal((await policy.inheritedContext(sibling)).rootID, root.id)
  assert.deepEqual(await policy.stop(root.id), [child, grandchild, sibling])
  await assert.rejects(launch(), /was stopped/)
  await policy.acceptPrompt({ sessionID: root.id })
  assert.equal((await policy.inheritedContext(root.id)).rootID, root.id)
  assert.throws(() => createDelegation(bindings, { maxDepth: "100" }), /Invalid Cloud delegation limit/)
})

test("reopening the host interrupts recovered native child jobs without prompting them", async t => {
  const { policy, launch, sessions } = harness(t)
  const active = await launch()
  const orphan = "ses_orphan"
  sessions.set(orphan, { id: orphan, parentID: root.id })
  const recovery = []
  await policy.attachHost({
    async fetch(request) {
      assert.equal(new URL(request.url).searchParams.get("status"), "running")
      return Response.json({ data: [
        { kind: "subagent", childSessionID: active },
        { kind: "subagent", childSessionID: orphan },
        { kind: "shell", childSessionID: root.id },
      ] })
    },
    sessions: {
      async get({ sessionID }) { return sessions.get(sessionID) },
      async interrupt({ sessionID }) { recovery.push(["interrupt", sessionID]) },
    },
    experimental: { session: { async wait({ sessionID }) { recovery.push(["wait", sessionID]) } } },
  })
  assert.deepEqual(recovery, [["interrupt", orphan], ["wait", orphan]])
  assert.equal(await policy.rootOf(orphan), root.id)
  await assert.rejects(policy.inheritedContext(orphan), /was stopped/)
})

test("child history and interrupt are allowed; permissions are routed through the root", () => {
  const id = "ses_child"
  const base = `/api/session/${id}`
  for (const [method, path] of [["GET", ""], ["GET", "/message"], ["GET", "/message/msg_1"], ["POST", "/interrupt"]]) {
    assert.equal(memberSessionAccess(`${base}${path}`, method).child, true)
  }
  for (const [method, path] of [["PATCH", ""], ["POST", "/prompt"], ["GET", "/inbox"], ["GET", "/permission"], ["POST", "/permission/per_1/reply"]]) {
    assert.equal(memberSessionAccess(`${base}${path}`, method).child, false)
  }
  assert.deepEqual(rootPermission({ sessionID: id, metadata: { description: "Edit file" } }, root.id), {
    sessionID: root.id, metadata: { description: "Edit file", openworkChildSessionID: id },
  })
})
