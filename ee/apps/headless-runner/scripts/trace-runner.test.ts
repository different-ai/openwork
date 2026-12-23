/**
 * The lifecycle trace (TRACE.md) as the real runner writes it, with faults injected at each boundary. Every model,
 * tool and computer here is a local fake; nothing leaves the process. The stalls are representative of a step that
 * stops crossing boundaries; they are not a record of any particular incident.
 */
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import type { McpConnector } from "../src/mcp.js"
import type { ModelClient, ModelRequest } from "../src/model.js"
import { nodeSqlite } from "../src/node-sqlite.js"
import { Runner, type RunnerOptions } from "../src/runner.js"
import type { SqlDriver, SqlValue } from "../src/sql.js"
import { Store } from "../src/store.js"
import { traceEventSchema, type TraceEvent } from "../src/trace/events.js"
import { TraceJournal } from "../src/trace/journal.js"
import { recordedTools, ReplayExternalEffectError, replayTrace } from "../src/trace/replay.js"
import { summarizeTrace } from "../src/trace/summary.js"
import { buildTrajectories, trajectorySchema } from "../src/trace/trajectory.js"
import type { Message, SessionComputer, ToolResult } from "../src/types.js"

const usage = { inputTokens: 3, cachedInputTokens: 1, outputTokens: 2 }
const limits: RunnerOptions["limits"] = { maxConcurrentTurns: 4, maxSteps: 20, turnTimeoutMs: Number.POSITIVE_INFINITY, credentialRefreshMs: Number.POSITIVE_INFINITY, contextCharBudget: 100_000 }
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
/** A model call or tool that never settles. */
const never = <T>() => new Promise<T>(() => undefined)
const CANARY = "sk-synthetic-not-a-key-0000"

const resultsOf = (request: ModelRequest) => {
  const index = request.messages.findLastIndex((message) => message.role === "user")
  return request.messages.slice(index + 1).filter((message): message is Extract<Message, { role: "tool" }> => message.role === "tool")
}
const isTask = (request: ModelRequest) => request.system.includes("# Your background task")
const isReport = (request: ModelRequest) => request.system.includes("Only deliver the background task's result")
/** Whether a conversation turn has already used a tool. Task state is appended as a later user message, so position is no guide. */
const usedTool = (request: ModelRequest) => request.messages.some((message) => message.role === "tool")

function tempDir() {
  const directory = mkdtempSync(join(tmpdir(), "headless-trace-"))
  return { directory, [Symbol.dispose]: () => rmSync(directory, { recursive: true, force: true }) }
}

/** A database whose matching statements fail the way a full or broken disk fails them. */
function faulty(db: SqlDriver, fails: (sql: string, params: SqlValue[]) => boolean): SqlDriver {
  return {
    exec: (sql) => db.exec(sql),
    prepare(sql) {
      const statement = db.prepare(sql)
      const guard = (params: SqlValue[]) => {
        if (fails(sql, params)) throw new Error("disk I/O error")
      }
      return {
        get: (...params) => (guard(params), statement.get(...params)),
        all: (...params) => (guard(params), statement.all(...params)),
        run: (...params) => (guard(params), statement.run(...params)),
        iterate: (...params) => (guard(params), statement.iterate(...params)),
      }
    },
    transaction: (fn) => db.transaction(fn),
    close: () => db.close(),
  }
}

type WorldInput = {
  model: ModelClient
  mcp?: McpConnector
  computer?: SessionComputer
  alarm?: boolean
  trace?: boolean
  quietMs?: number
  runnerVersion?: string
  driver?: (db: SqlDriver) => SqlDriver
}

function world(directory: string, input: WorldInput) {
  const db = nodeSqlite(join(directory, "runner.sqlite"))
  const store = new Store(input.driver ? input.driver(db) : db)
  const failures: string[] = []
  const journal = new TraceJournal(store.db, { enabled: input.trace !== false, transaction: (fn) => store.transaction(fn), onError: (operation) => void failures.push(operation) })
  if (journal.enabled) store.trace = journal
  store.recoverInterruptedTurns()
  const runner = new Runner({
    store,
    model: input.model,
    defaultModel: "test-model",
    defaultModelApiKey: "test-key",
    limits,
    mcp: input.mcp,
    computer: input.computer,
    stepAlarm: input.alarm,
    ...(journal.enabled ? { trace: journal } : {}),
    ...(input.quietMs === undefined ? {} : { traceQuietMs: input.quietMs }),
    ...(input.runnerVersion ? { runnerVersion: input.runnerVersion } : {}),
  })
  runner.recoverSteps()
  const events = (sessionId: string, messageId?: string): TraceEvent[] => journal.list(sessionId, { ...(messageId ? { messageId } : {}), limit: 1_000 }).events
  const types = (sessionId: string, messageId: string) => events(sessionId, messageId).map((event) => event.type)
  return { store, runner, journal, failures, events, types }
}

/** Runs due steps without waiting for them, until `check` holds: a step that hangs must not hang the test. */
async function pump(runner: Runner, check: () => boolean, label: string, ms = 5_000) {
  const deadline = Date.now() + ms
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`)
    void runner.runDueSteps()
    await sleep(5)
  }
}

async function drain(runner: Runner, store: Store, max = 50) {
  for (let round = 0; round < max; round += 1) {
    const due = store.nextStepAt()
    if (due === null || due > Date.now()) return
    await runner.runDueSteps()
  }
}

const count = (store: Store, table: string) => {
  const row = store.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()
  return typeof row === "object" && row !== null && "n" in row ? Number(row.n) : -1
}

const notesModel: ModelClient = {
  async complete(request) {
    const results = resultsOf(request)
    if (results.length === 0) return { text: "Writing it down.", toolCalls: [{ id: "call_write", name: "write_file", input: { path: "notes.md", content: "milk, eggs" } }], usage }
    if (results.length === 1) return { text: "", toolCalls: [{ id: "call_read", name: "read_file", input: { path: "notes.md" } }], usage }
    return { text: `Your list: ${results[1]?.output ?? "?"}`, toolCalls: [], usage }
  },
}

function fakeComputer(run: SessionComputer["run"], names: string[] = ["look", "bash"]): SessionComputer {
  return {
    prompt: "",
    tools: names.map((name) => ({ name, description: "A computer tool", inputSchema: { type: "object" } })),
    toolNames: new Set(names),
    image: "test",
    run,
    known: () => true,
    prewarm: () => undefined,
    release: () => undefined,
    delete: async () => undefined,
    previewSavedFile: async () => undefined,
  }
}

test("a traced step-mode turn journals each boundary once, in order, with sizes and no content", async () => {
  using temp = tempDir()
  const { store, runner, events, types } = world(temp.directory, { model: notesModel })
  const session = store.createSession({})
  runner.send({ sessionId: session.id, messageId: "m1", prompt: "Remember milk and eggs", credentials: {}, execution: "steps" })
  await runner.idle()
  const step = ["step.attempt_started", "model.answer_received", "step.answer_saved", "tool.dispatched", "tool.returned", "tool.result_recorded", "transcript.prepared", "step.committed"]
  assert.deepEqual(types(session.id, "m1"), ["turn.admitted", "turn.started", ...step, ...step, "step.attempt_started", "model.answer_received", "turn.ended"])
  const all = events(session.id)
  for (const event of all) assert.deepEqual(traceEventSchema.parse(event), event)
  assert.deepEqual(all.map((event) => event.seq), all.map((_, index) => index + 1))
  const stored = JSON.stringify(all)
  for (const content of ["milk", "notes.md", "Remember", "Writing it down"]) assert.equal(stored.includes(content), false, `${content} is not in the trace`)
  const committed = all.filter((event) => event.type === "step.committed")
  assert.deepEqual(committed.map((event) => [event.step, event.attempt, event.data.stepsCommitted, event.data.files, event.data.fileBytes]), [[0, 1, 1, 1, 10], [1, 1, 2, 1, 10]])
  const returned = all.filter((event) => event.type === "tool.returned")
  assert.deepEqual(returned.map((event) => [event.callId, event.outcome, event.data.tool]), [["call_write", "ok", "write_file"], ["call_read", "ok", "read_file"]])
  assert.ok(returned.every((event) => all.find((other) => other.seq === event.causeSeq)?.type === "tool.dispatched"))
  const ended = all.at(-1)
  assert.deepEqual([ended?.type, ended?.outcome, ended?.data.status], ["turn.ended", "ok", "completed"])
  const [turn] = summarizeTrace(all, { now: Date.now() }).turns
  assert.equal(turn?.state, "ended")
  assert.deepEqual(turn?.progress.verified.stepsCommitted, 2)
  assert.equal(turn?.openBoundary, null)
  assert.deepEqual(turn?.anomalies, [])
})

test("the runner's own trace builds a strict trajectory with no feedback or reward, and replays without touching a tool", async () => {
  using temp = tempDir()
  const { store, runner, events } = world(temp.directory, { model: taskModel, runnerVersion: "synthetic.1" })
  const session = store.createSession({ tasks: true })
  runner.send({ sessionId: session.id, messageId: "m1", prompt: "Look into the market", credentials: {}, execution: "steps" })
  await runner.idle()
  const all = events(session.id)
  const trajectories = buildTrajectories(all)
  assert.equal(trajectories.length, 1)
  const [trajectory] = trajectories
  assert.deepEqual(trajectorySchema.parse(trajectory), trajectory)
  assert.deepEqual(trajectory?.turns.map((turn) => [turn.messageId, turn.kind, turn.terminal?.status]), [["m1", "message", "completed"], ["m1.t1", "task", "completed"], ["m1.t1.r", "report", "completed"]])
  assert.deepEqual([trajectory?.feedback, trajectory?.reward], [[], null], "an outcome is not a reward")
  assert.deepEqual([trajectory?.policy.runnerVersion, trajectory?.provenance.anomalies], ["synthetic.1", []])
  assert.deepEqual(buildTrajectories(all), trajectories, "the same events give the same trajectory")
  const replayed = replayTrace(all)
  assert.ok(replayed.checks.every((check) => check.ok))
  assert.deepEqual(recordedTools(all).call("call_task").contentRef.access, "restricted")
  assert.throws(() => recordedTools(all).call("call_never_made"), ReplayExternalEffectError)
})

test("with tracing off nothing is journaled and model requests are not observed", async () => {
  using temp = tempDir()
  const seen: boolean[] = []
  const model: ModelClient = { complete: async (request) => (seen.push(request.onAttempt !== undefined), { text: "Done.", toolCalls: [], usage }) }
  const off = world(temp.directory, { model, trace: false })
  const session = off.store.createSession({})
  off.runner.send({ sessionId: session.id, messageId: "m1", prompt: "Hello", credentials: {}, execution: "steps" })
  await off.runner.idle()
  assert.equal(off.store.getTurn(session.id, "m1")?.status, "completed")
  assert.equal(count(off.store, "trace_events"), 0)
  assert.equal(count(off.store, "trace_cursors"), 0)
  assert.deepEqual(seen, [false])
  using other = tempDir()
  const on = world(other.directory, { model })
  const traced = on.store.createSession({})
  on.runner.send({ sessionId: traced.id, messageId: "m1", prompt: "Hello", credentials: {}, execution: "steps" })
  await on.runner.idle()
  assert.deepEqual(seen, [false, true])
})

test("representative stall in a model request: the trace shows an opened response nothing closed, and counts are not progress", async () => {
  using temp = tempDir()
  const model: ModelClient = {
    async complete(request) {
      if (isReport(request)) return { text: "Done.", toolCalls: [], usage }
      if (!isTask(request)) {
        if (!usedTool(request)) return { text: "", toolCalls: [{ id: "call_task", name: "start_task", input: { title: "Prototype", brief: "Build the prototype" } }], usage }
        return { text: "Started it.", toolCalls: [], usage }
      }
      if (resultsOf(request).length === 0) return { text: "", toolCalls: [{ id: "call_list", name: "list_files", input: {} }], usage }
      const observe = request.onAttempt
      assert.ok(observe)
      for (const _ of [1, 2]) {
        const key = {}
        observe({ phase: "started", key, at: Date.now() })
        observe({ phase: "opened", key, at: Date.now(), ms: 1, httpStatus: 200, requestId: "req_synthetic_0001" })
        observe({ phase: "ended", key, at: Date.now(), ms: 2, outcome: "timeout", httpStatus: 200, requestId: "req_synthetic_0001", error: new Error("The model stream went quiet.") })
      }
      const key = {}
      observe({ phase: "started", key, at: Date.now() })
      observe({ phase: "opened", key, at: Date.now(), ms: 1, httpStatus: 200, requestId: "req_synthetic_0002" })
      return never()
    },
  }
  const { store, runner, events } = world(temp.directory, { model, alarm: true, quietMs: 20 })
  const session = store.createSession({ tasks: true })
  runner.send({ sessionId: session.id, messageId: "m1", prompt: "Make the prototype", credentials: {}, execution: "steps" })
  const task = "m1.t1"
  await pump(runner, () => events(session.id, task).some((event) => event.type === "progress.none"), "the quiet step to be written down")
  const trace = events(session.id, task)
  assert.equal(store.getTurn(session.id, task)?.status, "running", "the durable record still says running")
  assert.equal(trace.some((event) => event.type === "turn.ended"), false)
  assert.deepEqual(trace.filter((event) => event.type.startsWith("model.request") || event.type === "model.response_opened").map((event) => [event.type, event.modelAttempt, event.outcome]), [
    ["model.request_started", 1, null], ["model.response_opened", 1, "ok"], ["model.request_ended", 1, "timeout"],
    ["model.request_started", 2, null], ["model.response_opened", 2, "ok"], ["model.request_ended", 2, "timeout"],
    ["model.request_started", 3, null], ["model.response_opened", 3, "ok"],
  ])
  const quiet = trace.find((event) => event.type === "progress.none")
  assert.deepEqual([quiet?.data.phase, quiet?.data.held, quiet?.step, quiet?.attempt], ["model_request", true, 1, 1])
  assert.ok((quiet?.data.quietMs ?? 0) >= 20)
  const summary = summarizeTrace(events(session.id), { now: Date.now() }).turns.find((turn) => turn.messageId === task)
  assert.equal(summary?.classification, "stalled")
  assert.deepEqual([summary?.openBoundary?.kind, summary?.openBoundary?.modelAttempt, summary?.openBoundary?.responseOpened], ["model_request", 3, true])
  assert.deepEqual(summary?.counts.modelRequests, { started: 3, ok: 0, error: 0, timeout: 2, cancelled: 0, open: 1 })
  assert.equal(summary?.progress.rawToolCalls, 1, "one tool call was made")
  assert.deepEqual([summary?.progress.verified.stepsCommitted, summary?.progress.durableOutputs.files], [1, 0], "one step committed and nothing durable was written")
  assert.notEqual(summary?.delivery.state, "delivered")
  assert.equal(events(session.id, `${task}.r`).length, 0, "no report was ever queued")
})

test("representative stall in a tool call: a dispatched call that nothing answered is the open boundary", async () => {
  using temp = tempDir()
  const model: ModelClient = { complete: async () => ({ text: "", toolCalls: [{ id: "call_look", name: "look", input: { path: "shot.png" } }], usage }) }
  const { store, runner, events } = world(temp.directory, { model, alarm: true, quietMs: 1, computer: fakeComputer(() => never()) })
  const session = store.createSession({ computer: true })
  runner.send({ sessionId: session.id, messageId: "m1", prompt: "Check the screen", credentials: {}, execution: "steps" })
  await pump(runner, () => events(session.id).some((event) => event.type === "tool.dispatched"), "the call to be dispatched")
  await sleep(5)
  runner.nextStepAt()
  const trace = events(session.id, "m1")
  const dispatched = trace.find((event) => event.type === "tool.dispatched")
  assert.deepEqual([dispatched?.callId, dispatched?.data.tool, dispatched?.data.toolSource], ["call_look", "look", "computer"])
  assert.equal(trace.some((event) => event.type === "tool.returned" || event.type === "tool.threw"), false)
  assert.equal(trace.find((event) => event.type === "progress.none")?.data.phase, "tool_call")
  const [turn] = summarizeTrace(trace, { now: Date.now() }).turns
  assert.deepEqual([turn?.state, turn?.openBoundary?.kind, turn?.openBoundary?.tool, turn?.openBoundary?.callId], ["stalled", "tool_call", "look", "call_look"])
  assert.equal(JSON.stringify(trace).includes("shot.png"), false)
})

test("a tool that rejects with something that is not an Error keeps a safe description of it", async () => {
  using temp = tempDir()
  const model: ModelClient = {
    async complete(request) {
      const results = resultsOf(request)
      if (results.length === 0) return { text: "", toolCalls: [{ id: "call_a", name: "bash", input: { command: "one" } }], usage }
      if (results.length === 1) return { text: "", toolCalls: [{ id: "call_b", name: "bash", input: { command: "two" } }], usage }
      return { text: "Both failed.", toolCalls: [], usage }
    },
  }
  let calls = 0
  const computer = fakeComputer(async () => {
    calls += 1
    if (calls === 1) return Promise.reject({ code: "sandbox_gone", message: `the person's text and ${CANARY}` })
    return Promise.reject(`plain string with ${CANARY}`)
  })
  const { store, runner, events } = world(temp.directory, { model, computer })
  const session = store.createSession({ computer: true })
  runner.send({ sessionId: session.id, messageId: "m1", prompt: "Run both", credentials: {}, execution: "steps" })
  await runner.idle()
  assert.equal(store.getTurn(session.id, "m1")?.status, "completed")
  const returned = events(session.id).filter((event) => event.type === "tool.returned")
  assert.deepEqual(returned.map((event) => [event.outcome, event.data.isError, event.error?.kind, event.error?.valueType, event.error?.code, event.error?.message]), [
    ["error", true, "non_error", "object", "sandbox_gone", null],
    ["error", true, "non_error", "string", null, null],
  ])
  assert.ok(returned.every((event) => (event.error?.messageChars ?? 0) > 20))
  assert.equal(JSON.stringify(events(session.id)).includes(CANARY), false)
})

test("an oversized image result is journaled by count and size, never by its bytes", async () => {
  using temp = tempDir()
  const image = "QUJD".repeat(100_000)
  const model: ModelClient = {
    async complete(request) {
      if (resultsOf(request).length === 0) return { text: "", toolCalls: [{ id: "call_look", name: "look", input: {} }], usage }
      return { text: "Seen.", toolCalls: [], usage }
    },
  }
  const computer = fakeComputer(async (): Promise<ToolResult> => ({ output: "one image", isError: false, images: [{ mediaType: "image/png", data: image }] }))
  const { store, runner, events } = world(temp.directory, { model, computer })
  const session = store.createSession({ computer: true })
  runner.send({ sessionId: session.id, messageId: "m1", prompt: "Look", credentials: {}, execution: "steps" })
  await runner.idle()
  const returned = events(session.id).find((event) => event.type === "tool.returned")
  assert.deepEqual([returned?.data.imageCount, returned?.data.imageBytes, returned?.data.outputChars], [1, 300_000, 9])
  const stored = JSON.stringify(events(session.id))
  assert.ok(stored.length < 20_000)
  assert.equal(stored.includes("QUJDQUJD"), false)
})

test("a step whose commit fails is journaled as failed in the commit phase with its cause, then the turn's ending", async () => {
  using temp = tempDir()
  let failed = false
  const driver = (db: SqlDriver) => faulty(db, (sql) => !failed && sql.startsWith("UPDATE step_schedule SET due_at = ?, attempt = 0") && (failed = true))
  const { store, runner, events } = world(temp.directory, { model: notesModel, driver })
  const session = store.createSession({})
  runner.send({ sessionId: session.id, messageId: "m1", prompt: "Remember milk and eggs", credentials: {}, execution: "steps" })
  await runner.idle()
  const trace = events(session.id, "m1")
  const failure = trace.find((event) => event.type === "step.failed")
  assert.deepEqual([failure?.outcome, failure?.data.phase, failure?.data.errorCode, failure?.error?.kind, failure?.error?.name, failure?.error?.message], ["error", "commit", "runner_error", "error", "Error", null])
  assert.ok((failure?.error?.frames.length ?? 0) > 0)
  assert.ok(failure?.error?.frames.every((frame) => !frame.includes("/")), "frames name files, not install paths")
  assert.equal(trace.some((event) => event.type === "step.committed"), false, "a step that did not commit is never journaled as committed")
  const ended = trace.at(-1)
  assert.deepEqual([ended?.type, ended?.outcome, ended?.data.status, ended?.data.errorCode], ["turn.ended", "error", "failed", "runner_error"])
})

test("an ending that cannot be written is journaled as unrecorded and never as ended", async () => {
  using temp = tempDir()
  const driver = (db: SqlDriver) => faulty(db, (sql, params) => sql.startsWith("UPDATE turns SET status = ?") && params[0] !== "running" && params[0] !== "queued")
  const model: ModelClient = { complete: async () => ({ text: "Done.", toolCalls: [], usage }) }
  const { store, runner, events } = world(temp.directory, { model, driver })
  const session = store.createSession({})
  runner.send({ sessionId: session.id, messageId: "m1", prompt: "Hello", credentials: {}, execution: "steps" })
  await runner.idle()
  const trace = events(session.id, "m1")
  assert.equal(store.getTurn(session.id, "m1")?.status, "running")
  assert.equal(trace.some((event) => event.type === "turn.ended"), false)
  const unrecorded = trace.find((event) => event.type === "turn.end_unrecorded")
  assert.deepEqual([unrecorded?.outcome, unrecorded?.data.status, unrecorded?.error?.kind], ["error", "failed", "error"])
  assert.deepEqual(trace.filter((event) => event.type === "step.failed").map((event) => event.data.phase), ["commit"])
  const [turn] = summarizeTrace(trace, { now: Date.now() }).turns
  assert.notEqual(turn?.state, "ended")
})

test("cleanup that throws after a committed step is journaled as its own failed boundary", async () => {
  using temp = tempDir()
  const model: ModelClient = {
    async complete(request) {
      if (resultsOf(request).length === 0) return { text: "", toolCalls: [{ id: "call_lookup", name: "lookup", input: {} }], usage }
      return { text: "Found.", toolCalls: [], usage }
    },
  }
  const mcp: McpConnector = async () => ({
    tools: [{ name: "lookup", description: "Looks something up", inputSchema: { type: "object" } }],
    call: async () => ({ output: "found", isError: false }),
    close: async () => {
      throw new TypeError("close exploded")
    },
  })
  const { store, runner, events, types } = world(temp.directory, { model, mcp })
  const session = store.createSession({})
  runner.send({ sessionId: session.id, messageId: "m1", prompt: "Look it up", credentials: { mcpToken: "token" }, execution: "steps" })
  await runner.idle()
  assert.deepEqual(types(session.id, "m1").slice(-5), ["step.committed", "cleanup.started", "cleanup.ended", "step.failed", "turn.ended"])
  const trace = events(session.id, "m1")
  const cleanup = trace.find((event) => event.type === "cleanup.ended")
  assert.deepEqual([cleanup?.outcome, cleanup?.error?.name, cleanup?.error?.message], ["error", "TypeError", null])
  assert.equal(trace.find((event) => event.type === "step.failed")?.data.phase, "cleanup")
  assert.equal(trace.find((event) => event.type === "tool.dispatched")?.data.toolSource, "mcp")
  assert.equal(store.getTurn(session.id, "m1")?.status, "failed")
})

test("a step found in progress by a runner that does not hold it is journaled as abandoned before it runs again", async () => {
  using temp = tempDir()
  const first = world(temp.directory, { model: { complete: () => never() }, alarm: true })
  const session = first.store.createSession({})
  first.runner.send({ sessionId: session.id, messageId: "m1", prompt: "Hello", credentials: {}, execution: "steps" })
  await pump(first.runner, () => first.events(session.id).some((event) => event.type === "step.attempt_started"), "the first attempt to start")
  const second = world(temp.directory, { model: { complete: async () => ({ text: "Done.", toolCalls: [], usage }) }, alarm: true })
  await drain(second.runner, second.store)
  const trace = second.events(session.id, "m1")
  const after = trace.slice(trace.findIndex((event) => event.type === "step.attempt_abandoned"))
  assert.deepEqual(after.map((event) => [event.type, event.attempt, event.outcome]), [
    ["step.attempt_abandoned", 1, "abandoned"],
    ["step.attempt_started", 2, null],
    ["model.answer_received", 2, "ok"],
    ["turn.ended", null, "ok"],
  ])
  assert.equal(after[0]?.data.held, false)
  assert.ok((after[0]?.ingestedAt ?? 0) >= (trace.find((event) => event.type === "step.attempt_started")?.at ?? Infinity), "written after the attempt it is about")
  const [turn] = summarizeTrace(trace, { now: Date.now() }).turns
  assert.equal(turn?.counts.steps.attemptsAbandoned, 1)
})

test("stopping a task journals a cancelled ending and a report that was skipped, not delivered", async () => {
  using temp = tempDir()
  const model: ModelClient = {
    async complete(request) {
      if (!isTask(request)) {
        if (!usedTool(request)) return { text: "", toolCalls: [{ id: "call_task", name: "start_task", input: { title: "Research", brief: "Research it" } }], usage }
        return { text: "Started it.", toolCalls: [], usage }
      }
      return new Promise((_, reject) => request.signal.addEventListener("abort", () => reject(request.signal.reason), { once: true }))
    },
  }
  const { store, runner, events } = world(temp.directory, { model })
  const session = store.createSession({ tasks: true })
  runner.send({ sessionId: session.id, messageId: "m1", prompt: "Research it", credentials: {}, execution: "steps" })
  const deadline = Date.now() + 5_000
  while (!events(session.id, "m1.t1").some((event) => event.type === "step.attempt_started")) {
    if (Date.now() > deadline) throw new Error("timed out waiting for the task to start")
    await sleep(5)
  }
  assert.equal(runner.abort(session.id, "m1.t1"), true)
  await runner.idle()
  const trace = events(session.id, "m1.t1")
  const failure = trace.find((event) => event.type === "step.failed")
  assert.deepEqual([failure?.outcome, failure?.data.errorCode, failure?.data.phase], ["cancelled", "aborted", "setup"])
  const ended = trace.find((event) => event.type === "turn.ended")
  assert.deepEqual([ended?.outcome, ended?.data.status], ["cancelled", "aborted"])
  assert.deepEqual(trace.filter((event) => event.type.startsWith("delivery.")).map((event) => [event.type, event.data.reason]), [["delivery.report_skipped", "aborted"]])
  const summary = summarizeTrace(events(session.id), { now: Date.now() }).turns.find((turn) => turn.messageId === "m1.t1")
  assert.equal(summary?.classification, "cancelled")
})

const taskModel: ModelClient = {
  async complete(request) {
    if (isReport(request)) return { text: "Your research is done.", toolCalls: [], usage }
    if (isTask(request)) return { text: "Market is up.", toolCalls: [], usage }
    if (!usedTool(request)) return { text: "", toolCalls: [{ id: "call_task", name: "start_task", input: { title: "Market", brief: "Research the market" } }], usage }
    return { text: "Started it.", toolCalls: [], usage }
  },
}

test("a finished task counts as delivered only once its report turn has ended", async () => {
  using temp = tempDir()
  const { store, runner, events } = world(temp.directory, { model: taskModel })
  const session = store.createSession({ tasks: true })
  runner.send({ sessionId: session.id, messageId: "m1", prompt: "Look into the market", credentials: {}, execution: "steps" })
  await runner.idle()
  const delivery = events(session.id, "m1.t1").filter((event) => event.type.startsWith("delivery."))
  assert.deepEqual(delivery.map((event) => [event.type, event.outcome]), [["delivery.report_admitted", "ok"], ["delivery.report_ended", "ok"]])
  assert.deepEqual(events(session.id, "m1.t1.r").map((event) => [event.kind, event.parentMessageId])[0], ["report", "m1.t1"])
  const all = events(session.id)
  const task = summarizeTrace(all, { now: Date.now() }).turns.find((turn) => turn.messageId === "m1.t1")
  assert.deepEqual([task?.classification, task?.delivery.state], ["delivered", "delivered"])
  const beforeReportEnded = all.filter((event) => event.type !== "delivery.report_ended" && event.messageId !== "m1.t1.r")
  const undelivered = summarizeTrace(beforeReportEnded, { now: Date.now() }).turns.find((turn) => turn.messageId === "m1.t1")
  assert.equal(undelivered?.classification, "finished_undelivered", "an admitted report is not a delivered one")
  assert.equal(JSON.stringify(all).includes("Market"), false)
})

test("a finished task whose report cannot be queued is journaled as finished and undelivered", async () => {
  using temp = tempDir()
  const driver = (db: SqlDriver) => faulty(db, (sql, params) => sql.startsWith("INSERT INTO turns") && typeof params[1] === "string" && params[1].endsWith(".r"))
  const { store, runner, events } = world(temp.directory, { model: taskModel, driver })
  const session = store.createSession({ tasks: true })
  runner.send({ sessionId: session.id, messageId: "m1", prompt: "Look into the market", credentials: {}, execution: "steps" })
  await runner.idle()
  assert.equal(store.getTurn(session.id, "m1.t1")?.status, "completed")
  assert.equal(store.getTurn(session.id, "m1.t1.r"), null)
  const skipped = events(session.id, "m1.t1").find((event) => event.type === "delivery.report_skipped")
  assert.deepEqual([skipped?.outcome, skipped?.data.reason, skipped?.error?.kind], ["error", "report_admission_failed", "error"])
  const task = summarizeTrace(events(session.id), { now: Date.now() }).turns.find((turn) => turn.messageId === "m1.t1")
  assert.equal(task?.classification, "finished_undelivered")
  assert.equal(task?.terminal?.status, "completed")
})

test("a journal that cannot be written changes nothing about the turn it describes", async () => {
  using plain = tempDir()
  using broken = tempDir()
  const untraced = world(plain.directory, { model: notesModel, trace: false })
  const failing = world(broken.directory, { model: notesModel, driver: (db) => faulty(db, (sql) => sql.includes("trace_events") || sql.includes("trace_cursors")) })
  for (const { store, runner } of [untraced, failing]) {
    store.putSession("hs_same_conversation", {})
    runner.send({ sessionId: "hs_same_conversation", messageId: "m1", prompt: "Remember milk and eggs", credentials: {}, execution: "steps" })
    await runner.idle()
  }
  const read = (store: Store) => ({
    turn: [store.getTurn("hs_same_conversation", "m1")?.status, store.getTurn("hs_same_conversation", "m1")?.usage],
    transcript: store.turnMessages("hs_same_conversation", "m1").map(({ message }) => message),
    file: store.readFile("hs_same_conversation", "notes.md"),
  })
  assert.deepEqual(read(failing.store), read(untraced.store))
  assert.ok(failing.journal.failures > 0)
  assert.ok(failing.failures.includes("append"))
})
