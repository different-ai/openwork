import assert from "node:assert/strict"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import { z } from "zod"
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context"
import { createModels } from "@earendil-works/pi-ai/models"
import { CompactionEntry, createRegistry, Harness, ROOT_CONVERSATION_ID, ToolResultEntry, type Cursor, type EntryRecord, type Storage } from "@earendil-works/pi-durable"
import { createHeadlessRunnerClient } from "@openwork-ee/headless-protocol"
import { createApp } from "../src/app.js"
import { SessionEvents, type SessionEvent } from "../src/events.js"
import type { McpConnector } from "../src/mcp.js"
import { ModelError, type ModelClient, type ModelRequest, type Usage } from "../src/model.js"
import { nodeSqlite } from "../src/node-sqlite.js"
import { PI_ENGINE } from "../src/pi/contract.js"
import { PiEngine } from "../src/pi/engine.js"
import { nodePiStorageHost } from "../src/pi/node-host.js"
import { Runner } from "../src/runner.js"
import { Store } from "../src/store.js"

const sessionId = "hs_compaction_fixture"
const owner = "fixture-owner"
const apiToken = "fixture-compaction-runner-token-0123456789"
const agentChatToken = "fixture-compaction-chat-token"
const turns = 48
const budget = 24_000
const context = BACKGROUND_CONTEXT
const fact = "Atlas verification word = COBALT-FERN"
const missing = "Atlas verification word is not in context."
const checkpoint = "[Fixture compaction checkpoint]"
const tool = { name: "search_capabilities", description: "Read a synthetic ledger", inputSchema: { type: "object" } }
const toolTurn = (turn: number) => turn % 3 === 0 && turn < turns
const toolOutput = (turn: number) => `Ledger ${turn}: ${"open balance recorded; ".repeat(220)}[end of ledger ${turn}]`
const messageId = (turn: number) => `turn-${turn}`
const prompt = (turn: number, scale: number) => `[[turn:${turn}]] ${turn === 1 ? `Remember this fact: ${fact}.` : turn === turns ? "What is the Atlas verification word?" : "Continue the synthetic ledger review."}\n${"Check the open balance against the booked amount. ".repeat(24 * scale)}`
const shortAnswer = (turn: number) => `Reviewed ledger for turn ${turn}.`
const turnNumber = (text: string) => Number(text.match(/\[\[turn:(\d+)\]\]/)?.[1])
const budgetChars = (messages: ModelRequest["messages"]) => messages.reduce((size, entry) => size + (entry.role === "tool" ? entry.output.length + 200 : JSON.stringify(entry).length), 0)
const total = (calls: Call[]) => calls.reduce((sum, { usage }) => ({
  inputTokens: sum.inputTokens + usage.inputTokens,
  cachedInputTokens: sum.cachedInputTokens + usage.cachedInputTokens,
  outputTokens: sum.outputTokens + usage.outputTokens,
}), { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 })

type Call = Pick<ModelRequest, "system" | "messages" | "tools"> & {
  turn: number
  summary: boolean
  chars: number
  usage: Usage
  rejected?: boolean
}

function rawTurns(call: Call) {
  return call.messages.flatMap(message => message.role === "user" && /^\[Sent /.test(message.text) ? [turnNumber(message.text)] : [])
}

function latch() {
  let resolve = () => {}
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}

async function fixture(t: TestContext, pi: boolean, options: {
  failSummary?: boolean
  holdSummary?: boolean
  overflowAt?: [number, number]
  unscaledCompaction?: boolean
  contextCharBudget?: number
  scale?: number
} = {}) {
  const root = join(tmpdir(), "opencode", "headless-runner")
  await mkdir(root, { recursive: true })
  const dir = await mkdtemp(join(root, "pi-compaction-"))
  const dbPath = join(dir, "runner.sqlite")
  const store = new Store(nodeSqlite(dbPath))
  const host = nodePiStorageHost(dbPath)
  let activeStorage: Storage | undefined
  const events = new SessionEvents()
  const emitted: SessionEvent[] = []
  const unsubscribe = events.subscribe(sessionId, event => emitted.push(event))
  const calls: Call[] = []
  const beginSummary = latch()
  const release = latch()
  const agentChatMcp: McpConnector = async () => ({
    tools: [tool], close: async () => {},
    call: async (name, args) => {
      assert.equal(name, tool.name)
      return { output: toolOutput(Number(args.turn)), isError: false }
    },
  })
  const model: ModelClient = { complete: async request => {
    const { system, messages, tools } = request
    const summary = system.startsWith("You are a context summarization assistant.")
    const rawUser = messages.findLast(message => message.role === "user")
    const turn = !summary && rawUser ? turnNumber(rawUser.text) : 0
    const captured = structuredClone({ system, messages, tools })
    const chars = JSON.stringify(captured).length
    const usage = { inputTokens: Math.ceil(chars / 4), cachedInputTokens: 0, outputTokens: 0 }
    const call: Call = { ...captured, summary, turn, chars, usage }
    calls.push(call)
    if (summary) {
      if (options.holdSummary) {
        beginSummary.resolve()
        await release.promise
      }
      if (options.failSummary && calls.filter(call => call.summary).length === 1) {
        call.rejected = true
        request.onText?.(checkpoint)
        request.onReset?.()
        throw new ModelError("model_http_400", "fixture summarizer refused", false, undefined, "fixture summarizer refused")
      }
      const text = `${checkpoint}\n## Critical Context\n${JSON.stringify(messages).includes(fact) ? fact : "(none)"}`
      usage.outputTokens = Math.ceil(text.length / 4)
      request.onReset?.()
      request.onText?.(text)
      return { text, toolCalls: [], usage }
    }
    const [low, high] = options.overflowAt ?? [Infinity, Infinity]
    if (usage.inputTokens >= low && usage.inputTokens <= high && !calls.some(call => call.rejected)) {
      call.rejected = true
      throw new ModelError("model_http_413", "fixture context overflow", false)
    }
    const hasResult = messages.some(message => message.role === "tool" && message.callId === `call-${turn}`)
    const toolCalls = toolTurn(turn) && !hasResult ? [{ name: tool.name, id: `call-${turn}`, input: { turn } }] : []
    const text = toolCalls.length ? "" : turn === turns ? (JSON.stringify(messages).includes(fact) ? fact : missing) : shortAnswer(turn)
    usage.outputTokens = Math.ceil((text.length + (toolCalls.length ? JSON.stringify(toolCalls).length : 0)) / 4)
    if (text) request.onText?.(text)
    return { text, toolCalls, usage }
  } }
  const common = { store, events, model, agentChatMcp, defaultModel: "test-model", defaultModelApiKey: "fixture-key",
    limits: { maxConcurrentTurns: 1, maxSteps: 5, turnTimeoutMs: Infinity, credentialRefreshMs: Infinity, contextCharBudget: options.contextCharBudget ?? budget },
  }
  const runner = new Runner({ ...common, memory: () => assert.fail("agent chats do not use workspace memory") })
  const engine = pi ? new PiEngine({ ...common, idleGraceMs: 30_000, host: {
    ...host, open: async id => { activeStorage = await host.open(id); return activeStorage },
  } }) : undefined
  const app = createApp({ store, runner, engine, events, apiToken })
  t.after(async () => {
    release.resolve()
    unsubscribe()
    try {
      await Promise.all([engine?.shutdown(), runner.shutdown()])
    } finally {
      store.close()
      await rm(dir, { recursive: true, force: true })
    }
  })
  const client = createHeadlessRunnerClient({ config: { url: "http://127.0.0.1", token: apiToken }, maxTokenTtlMs: 1000,
    mintToken: async () => assert.fail("must not mint a generic token"), fetch: async (url, init) => app.request(String(url), init),
  })
  const created = await app.request(`/v1/sessions/${sessionId}`, { method: "PUT", headers: { authorization: `Bearer ${apiToken}` },
    body: JSON.stringify({ profile: "agent_chat", owner, title: "Compaction fixture", ...(pi ? { engine: PI_ENGINE } : {}) }),
  })
  assert.equal(created.status, 201)
  if (options.unscaledCompaction) {
    const harness = await Harness.open(await host.open(sessionId), { models: createModels(), registry: createRegistry() }, context)
    try {
      await (await harness.root(context)).configure({ compaction: { enabled: true, reserveTokens: 16_384, keepRecentTokens: 20_000, backgroundTokens: 32_768 } }, context)
    } finally {
      await harness.close(context)
    }
  }
  return {
    calls, emitted, beginSummary: beginSummary.promise, release: release.resolve,
    contextFrom: () => store.contextFrom(sessionId),
    storage: () => { assert.ok(activeStorage); return activeStorage },
    async reopenStorage() {
      assert.ok(engine)
      await engine.shutdown()
      return host.open(sessionId)
    },
    async send(turn: number) {
      const admitted = await client.sendAgentChatTurn({ sessionId, messageId: messageId(turn), prompt: prompt(turn, options.scale ?? 1), agentChatToken })
      assert.ok(admitted.ok, JSON.stringify(admitted))
    },
    async read(turn?: number) {
      const read = await client.readSession(sessionId, { expectedOwner: owner, turns, limit: 500, ...(turn === undefined ? {} : { messageId: messageId(turn) }) })
      assert.ok(read.ok, JSON.stringify(read))
      return read.value
    },
    idle: () => (engine ?? runner).idle(),
  }
}

async function document(storage: Storage, kind: string) {
  const scope = { kind: "conversation", conversationId: ROOT_CONVERSATION_ID } as const
  const record = await storage.findDocument({ kind, scope }, "current", context)
  assert.ok(record, `${kind} exists`)
  return (await storage.document(record.id, "current", context))?.value
}

async function entries(storage: Storage) {
  const all: EntryRecord[] = []
  let cursor: Cursor | undefined
  do {
    const page = await storage.scanEntries({ conversationId: ROOT_CONVERSATION_ID, order: "ascending" }, 128, cursor, context)
    all.push(...page.items)
    cursor = page.next
  } while (cursor !== undefined)
  return all
}

function cuts(chatCalls: Call[]) {
  return chatCalls.flatMap((call, index) => {
    if (index === 0) return []
    const before = chatCalls[index - 1]
    const from = rawTurns(call)[0]
    if (from <= rawTurns(before)[0]) return []
    return [{ turn: call.turn, from, kept: rawTurns(call).length, charsBefore: budgetChars(before.messages), charsAfter: budgetChars(call.messages) }]
  })
}

function range(call: Call) {
  const raw = rawTurns(call)
  return `${raw[0]}–${raw.at(-1)}`
}

function report(t: TestContext, calls: Call[]) {
  const chatCalls = calls.filter(call => !call.summary)
  const summaries = calls.filter(call => call.summary)
  const drops = cuts(chatCalls)
  const sizes = chatCalls.slice(chatCalls.findIndex(call => call.turn === drops[0]?.turn)).map(call => budgetChars(call.messages))
  const last = chatCalls.at(-1)
  assert.ok(last)
  const source = last.messages.find(message => message.role === "user" && message.text.includes(fact))
  t.diagnostic(JSON.stringify({
    chatCalls: chatCalls.length, summaryCalls: summaries.length, calls: calls.length,
    cuts: drops, lateRawTurns: range(last),
    lateFactSource: !source ? "none" : source.role === "user" && source.text.startsWith("[Sent ") ? "original" : "checkpoint",
    postCutTranscriptChars: [Math.min(...sizes), Math.max(...sizes)],
    firstRequestChars: calls[0]?.chars, maxChatRequestChars: Math.max(...chatCalls.map(call => call.chars)),
    firstSummary: summaries[0] && {
      sourceTurns: [...JSON.stringify(summaries[0].messages).matchAll(/\[\[turn:(\d+)\]\]/g)].map(match => Number(match[1])),
      inputTokens: summaries[0].usage.inputTokens,
      outputTokens: summaries[0].usage.outputTokens,
    },
    allUsage: total(calls), chatUsage: total(chatCalls), summaryUsage: total(summaries),
  }))
}

for (const pi of [false, true]) {
  test(`long agent chat sheds context without deleting history [${pi ? PI_ENGINE : "default"}]`, { timeout: 25_000 }, async t => {
    const chat = await fixture(t, pi, { holdSummary: pi })
    let heldAt: number | undefined
    for (let turn = 1; turn <= turns; turn += 1) {
      await chat.send(turn)
      const idle = chat.idle()
      if (pi && heldAt === undefined && await Promise.race([idle.then(() => false), chat.beginSummary.then(() => true)])) {
        heldAt = turn
        try {
          const live = await document(chat.storage(), "pi.live")
          assert.partialDeepStrictEqual(live?.compactions, [{ trigger: "threshold", blocking: true }])
          const callsAtHold = chat.calls.length
          await chat.send(turn + 1)
          const waiting = await chat.read()
          const blocked = waiting.turns.find(row => row.messageId === messageId(turn))
          const queued = waiting.turns.find(row => row.messageId === messageId(turn + 1))
          assert.equal(blocked?.status, "running")
          assert.equal(queued?.status, "queued")
          assert.equal(chat.calls.length, callsAtHold, "no further chat call starts until summary returns")
          t.diagnostic(`threshold compaction on turn ${turn}: ${blocked.status}; follower ${turn + 1}: ${queued.status}`)
        } finally {
          chat.release()
        }
        turn += 1
      }
      await idle
    }
    const read = await chat.read()
    const chatCalls = chat.calls.filter(call => !call.summary)
    const summaries = chat.calls.filter(call => call.summary)
    const drops = cuts(chatCalls)
    const late = chatCalls.at(-1)
    assert.ok(late)
    report(t, chat.calls)
    assert.equal(read.turns.length, turns)
    assert.equal(read.messages.length, 2 * turns + 2 * Array.from({ length: turns }, (_, i) => i + 1).filter(toolTurn).length)
    assert.deepEqual(read.turns.map(row => row.status), Array(turns).fill("completed"))
    assert.ok(read.messages.some(message => message.role === "user" && message.text.includes(fact)))
    assert.ok(read.messages.some(message => message.role === "tool" && message.output === toolOutput(3)))
    assert.ok(!JSON.stringify(read.messages).includes(checkpoint))
    assert.ok(drops.length > 1)
    assert.ok(!rawTurns(late).includes(1))
    assert.equal(chatCalls.length, turns + Array.from({ length: turns }, (_, i) => i + 1).filter(toolTurn).length)
    for (const [index, turn] of read.turns.entries()) assert.deepEqual(turn.usage, total(chatCalls.filter(call => call.turn === index + 1)))
    for (const call of chatCalls) {
      const toolCallIds = new Set<string>()
      for (const message of call.messages) {
        if (message.role === "assistant") for (const item of message.toolCalls) toolCallIds.add(item.id)
        if (message.role === "tool") assert.ok(toolCallIds.has(message.callId), "a retained tool result has its call")
      }
    }
    if (!pi) {
      assert.equal(chat.contextFrom(), read.messages.find(message => message.messageId === messageId(rawTurns(late)[0]))?.seq)
      assert.equal(drops.length, 4)
      assert.equal(summaries.length, 0)
      assert.ok(drops.every(cut => cut.charsAfter <= 0.6 * budget))
      assert.ok(chatCalls.every(call => budgetChars(call.messages) <= budget))
      assert.ok(chatCalls.some(call => call.messages.some(message => message.role === "tool" && message.output.includes("[Earlier result cut from"))))
      assert.ok(!JSON.stringify(late.messages).includes(fact))
      assert.equal(read.finalAssistantText, missing)
      return
    }
    assert.equal(chat.contextFrom(), null, "Pi does not advance the default engine's context cursor")
    assert.ok(heldAt)
    assert.equal(chat.calls[chat.calls.indexOf(summaries[0]) + 1]?.turn, heldAt, "waiting generation resumes before the follower")
    assert.equal(summaries.length, 14)
    assert.ok(summaries.every(call => call.tools.length === 0 && call.messages.length === 1 && call.messages[0].role === "user"))
    const firstSource = JSON.stringify(summaries[0].messages)
    assert.match(firstSource, /<conversation>.*structured context checkpoint/s)
    assert.match(firstSource, /\[Assistant tool calls\]:.*\[Tool result\]:.*more characters truncated/s)
    assert.ok(firstSource.includes(fact))
    assert.ok(!firstSource.includes("[end of ledger 3]"))
    assert.ok(chatCalls.some(call => call.messages.some(message => message.role === "tool" && message.output === toolOutput(3) && call.turn > 3)))
    assert.match(JSON.stringify(late.messages[0]), /<summary>/)
    assert.ok(JSON.stringify(late.messages[0]).includes(fact))
    assert.equal(read.finalAssistantText, fact)
    const streamed = chat.emitted.filter(event => event.type === "text" && event.delta.includes(checkpoint))
    assert.equal(streamed.length, 0, "the live stream must not publish a checkpoint")
    assert.ok(!chat.emitted.some(event => event.type === "text" && event.reset), "a checkpoint must not reset the live reply")
    assert.ok(chat.emitted.some(event => event.type === "text" && event.messageId === messageId(turns) && event.delta === fact))
    t.diagnostic(`read model: ${read.turns.length} turns, ${read.messages.length} messages; streamed checkpoint deltas: ${streamed.length}`)
    const storage = await chat.reopenStorage()
    try {
      const saved = await entries(storage)
      const summariesSaved = saved.filter(entry => CompactionEntry.is(entry))
      assert.equal(summariesSaved.length, summaries.length)
      const firstKept = saved.find(entry => entry.id === summariesSaved[0].head)
      assert.ok(firstKept)
      assert.ok(JSON.stringify(saved.find(entry => entry.kind === "pi.user")).includes(fact))
      assert.ok(saved.some(entry => ToolResultEntry.is(entry) && JSON.stringify(entry.model).includes("[end of ledger 3]")))
      const projected = read.messages.length
      const conversationEntries = saved.filter(entry => entry.model?.some(message => message.role !== "system") && !CompactionEntry.is(entry)).length
      assert.equal(conversationEntries, projected)
      const usage = (await document(storage, "pi.usage"))?.models
      const all = total(chat.calls)
      assert.match(JSON.stringify(usage), /"openwork\/runner"/)
      const model = z.record(z.string(), z.unknown()).parse(usage)["openwork/runner"]
      assert.partialDeepStrictEqual(model, { input: all.inputTokens, output: all.outputTokens, totalTokens: all.inputTokens + all.outputTokens })
      const firstRetained = firstKept.model?.[0]
      const retainedText = firstRetained?.role === "assistant" ? firstRetained.content.flatMap(part => part.type === "text" ? [part.text] : []).join("") : ""
      t.diagnostic(`Pi storage after reopen: ${conversationEntries} transcript entries + ${summariesSaved.length} compactions; first retained entry: ${firstKept.kind} (${retainedText})`)
    } finally {
      await storage.close(context)
    }
  })
}

test("a failed blocking summary fails the turn before generation; the next turn can compact again", { timeout: 10_000 }, async t => {
  const chat = await fixture(t, true, { failSummary: true })
  for (let turn = 1; turn < turns; turn += 1) {
    await chat.send(turn)
    await chat.idle()
    const failedSummary = chat.calls.find(call => call.summary && call.rejected)
    if (!failedSummary) continue
    const read = await chat.read(turn)
    const live = await document(chat.storage(), "pi.live")
    const submission = await chat.storage().submissionByRequest(ROOT_CONVERSATION_ID, messageId(turn), context)
    const errors = { status: read.turns[0].status, error: read.turns[0].error, detail: read.turns[0].errorDetail, final: read.finalAssistantText }
    t.diagnostic(JSON.stringify({ turn, errors, compactionFailure: live?.compactionFailure, durableDetail: submission?.detail }))
    assert.deepEqual(errors, { status: "failed", error: "model_http_400", detail: "fixture summarizer refused", final: "" })
    assert.equal(chat.calls.at(-1), failedSummary, "no normal request follows the failed checkpoint")
    assert.ok(!chat.emitted.some(event => event.type === "text" && event.messageId === messageId(turn)))
    assert.partialDeepStrictEqual(live?.compactionFailure, { trigger: "threshold", error: "Summarization failed: Model request failed." })
    assert.equal(submission?.status, "unanswered")
    assert.equal(submission.reason, "model_error")
    assert.equal(typeof submission.detail, "string")
    assert.match(String(submission.detail), /^Compaction failed:/)
    const normalCalls = chat.calls.filter(call => !call.summary && call.turn === turn)
    assert.deepEqual(read.turns[0].usage, total(normalCalls))
    await chat.send(turn + 1)
    await chat.idle()
    const next = await chat.read(turn + 1)
    assert.equal(next.turns[0].status, "completed")
    assert.equal((await document(chat.storage(), "pi.live"))?.compactionFailure, undefined)
    return
  }
  assert.fail("no blocking summary was reached")
})

test("a simulated provider overflow below the blocking threshold compacts and retries once", { timeout: 10_000 }, async t => {
  const chat = await fixture(t, true, { holdSummary: true, overflowAt: [3_800, 4_350] })
  for (let turn = 1; turn <= turns; turn += 1) {
    await chat.send(turn)
    const idle = chat.idle()
    if (!await Promise.race([idle.then(() => false), chat.beginSummary.then(() => true)])) continue
    const calls = chat.calls.slice()
    try {
      const live = await document(chat.storage(), "pi.live")
      assert.partialDeepStrictEqual(live?.compactions, [{ trigger: "overflow", blocking: true }])
      assert.equal(calls.at(-1)?.summary, true)
      assert.equal(calls.at(-2)?.rejected, true)
    } finally {
      chat.release()
    }
    await idle
    const rejected = calls.at(-2)
    assert.ok(rejected)
    const retries = chat.calls.slice(calls.length)
    assert.ok(retries[0] && !retries[0].summary && !retries[0].rejected)
    assert.equal(retries[0].turn, turn)
    assert.ok(retries[0].chars < rejected.chars)
    assert.ok(JSON.stringify(retries[0].messages[0]).includes(checkpoint))
    assert.equal((await chat.read(turn)).turns[0].status, "completed")
    t.diagnostic(`turn ${turn}: simulated HTTP 413 at ${rejected.usage.inputTokens} estimated tokens; ${calls.at(-1)?.usage.inputTokens} summary input tokens; retry at ${retries[0].usage.inputTokens} tokens`)
    return
  }
  assert.fail("no overflow compaction was reached")
})

test("unscaled library defaults find no legal cut at a simulated 6,000-token provider limit", { timeout: 10_000 }, async t => {
  const window = budget / 4
  const chat = await fixture(t, true, { unscaledCompaction: true, overflowAt: [window + 1, Infinity] })
  for (let turn = 1; turn <= turns; turn += 1) {
    await chat.send(turn)
    await chat.idle()
    const failed = chat.calls.at(-1)
    if (!failed?.rejected) continue
    assert.ok(!chat.calls.some(call => call.summary))
    const read = await chat.read(turn)
    assert.equal(read.turns[0].status, "failed")
    assert.equal(read.turns[0].error, "model_http_413")
    t.diagnostic(`unscaled policy: turn ${turn} failed on the first overflow (${failed.usage.inputTokens} estimated tokens) without a summary or retry`)
    return
  }
  assert.fail("no overflow under the unscaled policy")
})

test("Pi also compacts under the production 400,000-character budget", { timeout: 15_000 }, async t => {
  const chat = await fixture(t, true, { contextCharBudget: 400_000, scale: 17 })
  for (let turn = 1; turn <= turns; turn += 1) {
    await chat.send(turn)
    await chat.idle()
  }
  report(t, chat.calls)
  assert.ok(chat.calls.filter(call => call.summary).length > 1)
  const read = await chat.read()
  assert.deepEqual(read.turns.map(row => row.status), Array(turns).fill("completed"))
  assert.equal(read.finalAssistantText, fact)
})
