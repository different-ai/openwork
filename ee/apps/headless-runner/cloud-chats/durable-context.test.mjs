import assert from "node:assert/strict"
import { registerHooks } from "node:module"
import { delimiter, join } from "node:path"
import { pathToFileURL } from "node:url"
import { test } from "node:test"

const hook = registerHooks({ resolve(specifier, context, nextResolve) {
  try {
    return nextResolve(specifier, context)
  } catch (error) {
    if (specifier !== "@opencode/plugin" || error.code !== "ERR_MODULE_NOT_FOUND") throw error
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
const { durableContextPlugin } = await import("./durable-context.mjs").finally(() => hook.deregister())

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
    assert.deepEqual(request.system, expected)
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
