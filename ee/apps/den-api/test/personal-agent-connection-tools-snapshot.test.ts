import assert from "node:assert/strict"
import { test } from "node:test"
import type { AgentConnectionToolsSnapshot } from "../src/cache.js"
import { CONNECTION_TOOLS_FRESH_MS, readConnectionToolsSnapshot, type ListedTool } from "../src/personal-agents/connection-tools-snapshot.js"

const KEY = "a".repeat(64)
const OLD: ListedTool[] = [{ name: "search", title: "Search", write: false }]
const NEW: ListedTool[] = [...OLD, { name: "send", title: "Send", write: true }]

function store(initial?: AgentConnectionToolsSnapshot) {
  let saved = initial ?? null
  return {
    saved: () => saved,
    load: async () => saved,
    save: async (_key: string, snapshot: AgentConnectionToolsSnapshot) => { saved = snapshot },
  }
}

function app(answer: () => Promise<ListedTool[]>) {
  let asked = 0
  return { asked: () => asked, list: () => { asked++; return answer() } }
}

const settle = () => new Promise((resolve) => setImmediate(resolve))

test("with no stored copy, the app is asked once and its answer is stored for every instance", async () => {
  const shared = store()
  const tracker = app(async () => NEW)
  assert.deepEqual(await readConnectionToolsSnapshot({ key: KEY, store: shared, list: tracker.list, now: () => 1_000 }), NEW)
  assert.deepEqual(shared.saved(), { savedAt: 1_000, tools: NEW })
  assert.equal(tracker.asked(), 1)
})

test("a recent stored copy answers without asking the app", async () => {
  const tracker = app(async () => NEW)
  const tools = await readConnectionToolsSnapshot({ key: KEY, store: store({ savedAt: 1_000, tools: OLD }), list: tracker.list, now: () => 1_000 + CONNECTION_TOOLS_FRESH_MS - 1 })
  assert.deepEqual(tools, OLD)
  assert.equal(tracker.asked(), 0)
})

test("an older stored copy answers at once and is replaced in the background", async () => {
  const shared = store({ savedAt: 1_000, tools: OLD })
  let answer!: (tools: ListedTool[]) => void
  const tracker = app(() => new Promise((resolve) => { answer = resolve }))
  const now = () => 1_000 + CONNECTION_TOOLS_FRESH_MS
  assert.deepEqual(await readConnectionToolsSnapshot({ key: KEY, store: shared, list: tracker.list, now }), OLD)
  assert.deepEqual(await readConnectionToolsSnapshot({ key: KEY, store: shared, list: tracker.list, now }), OLD)
  assert.equal(tracker.asked(), 1, "one refresh at a time")
  answer(NEW)
  await settle()
  assert.deepEqual(shared.saved()?.tools, NEW)
})

test("a refresh that fails keeps the last good copy", async () => {
  const shared = store({ savedAt: 1_000, tools: OLD })
  const tracker = app(async () => { throw new Error("app did not answer") })
  assert.deepEqual(await readConnectionToolsSnapshot({ key: KEY, store: shared, list: tracker.list, now: () => 1_000 + CONNECTION_TOOLS_FRESH_MS }), OLD)
  await settle()
  assert.deepEqual(shared.saved(), { savedAt: 1_000, tools: OLD })
})

test("with no stored copy, an app that fails is reported as failing", async () => {
  const tracker = app(async () => { throw new Error("app did not answer") })
  await assert.rejects(readConnectionToolsSnapshot({ key: "b".repeat(64), store: store(), list: tracker.list }))
})
