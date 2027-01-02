import assert from "node:assert/strict"
import { mkdtemp, readFile, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import test from "node:test"
import { createSessionRunner } from "@openwork/remote-sessions"
import { createDesktopAutomationRunner, executeDesktopAutomation } from "../electron/automation-runner.mjs"
import { createDesktopSessionAdapter } from "../electron/session-runner-adapter.mjs"
import { createDesktopSessionJournal, desktopSessionRunnerPartition } from "../electron/session-runner-journal.mjs"
import { assertV01879JournalShape, assertV01880JournalShape } from "../../../packages/remote-sessions/test/journal-compatibility.ts"

const den = "https://den.invalid"
const local = "https://native.invalid"
const workspaceId = "ws_fixture"
const account = { organizationId: "org_fixture", memberId: "member_fixture", runnerId: "runner_fixture" }
const token = Buffer.from(JSON.stringify({ v: 2, a: den, o: account.organizationId, m: account.memberId, r: account.runnerId,
  c: ["remote_session_recovery_v1", "remote_session_control_v1"] })).toString("base64url") + ".fixture"
const signal = () => new AbortController().signal
const getLocalRuntime = () => ({ baseUrl: local, token: "fixture" })
const json = (body, status = 200) => Response.json(body, { status })

function nativeFixture() {
  const hits = []
  const rows = Array.from({ length: 2208 }, (_, i) => ({ id: `msg_fixture${2208 - i}`, role: i % 2 ? "user" : "assistant", text: "fixture" }))
  const running = new Set()
  let tailVersion = 0
  const fetch = (input) => {
    const u = new URL(input)
    const p = u.pathname
    assert.equal(u.origin, local)
    const native = `/workspace/${workspaceId}/opencode2/api/session`
    if (p === "/experimental/engine-v2-preview/status") return json({ enabled: true, chatRouting: true })
    if (p === `${native}/active`) return json({ data: Object.fromEntries([...running].map(id => [id, { type: "running" }])) })
    if (p === native && u.searchParams.has("parentID")) return json({ data: [] })
    const [sessionId, action] = p.slice(native.length + 1).split("/")
    if (!action) return json({ data: { id: sessionId, title: "fixture" } })
    if (action === "permission" || action === "form") return json([])
    assert.equal(action, "message")
    const cursor = Number(u.searchParams.get("cursor") ?? 0)
    const limit = Number(u.searchParams.get("limit"))
    hits.push({ sessionId, cursor, limit })
    const data = rows.slice(cursor, cursor + limit)
    if (tailVersion && !cursor) data[0] = { ...data[0], text: `updated ${tailVersion}` }
    return json({ data, cursor: { next: cursor + limit < rows.length ? String(cursor + limit) : null } })
  }
  return { hits, fetch, running, changeTail: () => { tailVersion++ } }
}

async function until(check, message) {
  const deadline = performance.now() + 3000
  while (!await check()) {
    assert.ok(performance.now() < deadline, message)
    await delay(5)
  }
}

test("a claimed Desktop schedule reports runtime and completion status independently", async t => {
  const lifecycle = []
  let claimed = false
  let completions = 0
  const assignment = { runId: "schedule-fixture", attempt: 1, instructions: "private instructions" }
  const runner = createDesktopAutomationRunner({
    getLocalRuntime: () => null,
    onRunLifecycle: event => lifecycle.push(event),
    fetchImpl: async (input, init) => {
      const path = new URL(input).pathname
      if (path === "/v1/automation-runner/work") return json({ items: claimed ? [] : [{ runId: assignment.runId }] })
      if (path.endsWith("/claim")) { claimed = true; return json({ assignment }) }
      if (path.endsWith("/complete")) {
        completions += 1
        assert.equal(JSON.parse(init.body).status, "failed")
        return json({ error: "private delivery failure" }, 503)
      }
      if (path.endsWith(`/${assignment.runId}/events`)) return json({})
      return json({}, 404)
    },
  })
  t.after(() => runner.stop())
  runner.configure({ baseUrl: den, runnerId: account.runnerId, token })
  await until(() => lifecycle.some(event => event.phase === "finished"), "finish lifecycle")
  assert.equal(completions, 2)
  assert.deepEqual(lifecycle, [
    { phase: "started" },
    { phase: "finished", outcome: "failed", failureCategory: "runner", failureStage: "runtime", failureDetail: "runtime_unavailable",
      suspended: false, delivered: false, deliveryFailure: "rejected" },
  ])
})

const scheduleModel = { providerId: "fixture-provider", modelId: "fixture-model" }

async function finishSchedule(t, {
  replies = {}, assignment = {}, runs = 1, record = () => json({}), complete = () => json({}),
  heartbeat = () => json({ leaseValid: true }), ...options
} = {}) {
  const lifecycle = []
  let claimed = 0
  const root = `/workspace/${workspaceId}/opencode`
  const native = {
    "/workspaces": () => json({ activeId: workspaceId, items: [{ id: workspaceId }] }),
    [`${root}/config/providers`]: () => json({ providers: [{ id: scheduleModel.providerId, models: { [scheduleModel.modelId]: {} } }], default: {} }),
    [`${root}/session`]: () => json({ id: "ses_schedule", title: "fixture" }),
    [`${root}/session/ses_schedule`]: () => json({ id: "ses_schedule", title: "fixture" }),
    [`${root}/session/ses_schedule/prompt_async`]: () => new Response(null, { status: 204 }),
    [`${root}/session/ses_schedule/message`]: () => json([]),
    [`${root}/session/ses_schedule/todo`]: () => json([]),
    [`${root}/session/status`]: () => json({ ses_schedule: { type: "busy" } }),
    [`${root}/permission`]: () => json([]),
    [`${root}/question`]: () => json([]),
    ...Object.fromEntries(Object.entries(replies).map(([path, reply]) => [path.replace("$", root), reply])),
  }
  const runner = createDesktopAutomationRunner({
    getLocalRuntime,
    ...options,
    onRunLifecycle: event => lifecycle.push(event),
    fetchImpl: async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input)
      if (url.origin === local) return native[url.pathname]?.() ?? json({}, 404)
      if (url.pathname === "/v1/automation-runner/work") return json({ items: claimed >= runs ? [] : [{ runId: `schedule-${claimed}` }] })
      const runId = url.pathname.split("/").at(-2)
      if (url.pathname.endsWith("/claim")) {
        claimed++
        return json({ assignment: { runId, attempt: 1, automationName: "private name", instructions: "private instructions",
          model: scheduleModel, timeoutMs: 60_000, ...assignment } })
      }
      if (url.pathname.endsWith("/heartbeat")) return heartbeat()
      if (url.pathname.endsWith("/complete")) return complete(JSON.parse(init.body), runId)
      if (url.pathname.startsWith("/v1/automation-runs/") && url.pathname.endsWith("/events")) return record(JSON.parse(init.body), runId, init.signal)
      return json({}, 404)
    },
  })
  t.after(() => runner.stop())
  runner.configure({ baseUrl: den, runnerId: account.runnerId, token })
  await until(() => lifecycle.filter(event => event.phase === "finished").length === runs, "finish lifecycle")
  assert.doesNotMatch(JSON.stringify(lifecycle), /private/)
  const { phase, outcome, ...finished } = lifecycle.at(-1)
  assert.equal(phase, "finished")
  return { outcome, ...finished }
}

const failedTurn = (error) => ({
  "$/session/ses_schedule/message": () => json([{ info: { id: "msg_failed", sessionID: "ses_schedule", role: "assistant", error }, parts: [] }]),
})

for (const engine of ["v1", "v2"]) test(`${engine} scheduled turns report a rejected Gateway key without the provider body`, async t => {
  const completions = []
  const responseBody = JSON.stringify({ error: { source: "openwork_gateway", code: "openwork_gateway_member_key_rejected", message: "private detail" } })
  const failure = { statusCode: 401, message: "private provider text", responseBody }
  const finished = await finishSchedule(t, {
    replies: engine === "v1" ? failedTurn({ name: "APIError", data: failure }) : {
      "/experimental/engine-v2-preview/status": () => json({ enabled: true, chatRouting: true }),
      "$2/api/model": () => json({ data: [{ providerID: scheduleModel.providerId, id: scheduleModel.modelId }] }),
      "$2/api/session": () => json({ data: { id: "ses_schedule" } }),
      "$2/api/session/ses_schedule/model": () => json({}),
      "$2/api/session/ses_schedule/prompt": () => json({}),
      "$2/api/session/ses_schedule": () => json({ data: { id: "ses_schedule" } }),
      "$2/api/session/ses_schedule/message": () => json({ data: [{ id: "msg_failed", type: "assistant", error: { type: "api", ...failure } }] }),
      "$2/api/session/active": () => json({ data: {} }),
    },
    complete: body => { completions.push(body); return json({}) },
  })
  assert.equal(finished.failureCategory, "auth")
  assert.equal(finished.failureDetail, "provider_credentials")
  assert.deepEqual(completions.map(result => result.error), [{
    code: "model_access_lost", message: "Key rejected. Replace your key in AI Providers, or change model.", retryable: false,
  }])
  assert.doesNotMatch(JSON.stringify(completions), /private/)
})

for (const [status, failureCategory, failureDetail] of [
  [400, "engine_model", "provider_request_rejected"],
  [401, "auth", "provider_credentials"],
  [402, "engine_model", "provider_payment_required"],
  [403, "auth", "provider_access_denied"],
  [429, "engine_model", "provider_rate_limited"],
  [503, "engine_model", "provider_unavailable"],
  [504, "timeout", "provider_timeout"],
]) {
  test(`a schedule whose model provider answers ${status} reports ${failureDetail}`, async t => {
    const finished = await finishSchedule(t, { replies: failedTurn({ name: "APIError", data: { message: "private provider text", statusCode: status, isRetryable: false } }) })
    assert.deepEqual(finished, { outcome: "failed", failureCategory, failureStage: "run", failureDetail, suspended: false, delivered: true })
  })
}

for (const [name, failureDetail] of [
  ["ContextOverflowError", "context_overflow"],
  ["MessageOutputLengthError", "output_limit"],
  ["StructuredOutputError", "invalid_output"],
]) {
  test(`a scheduled run separates ${name} from an unknown provider failure`, async t => {
    const finished = await finishSchedule(t, { replies: failedTurn({ name, data: { message: "private provider text" } }) })
    assert.deepEqual(finished, { outcome: "failed", failureCategory: "engine_model", failureStage: "run", failureDetail, suspended: false, delivered: true })
  })
}

test("a schedule names an interrupted turn and an error without a status separately", async t => {
  const interrupted = await finishSchedule(t, { replies: failedTurn({ name: "MessageAbortedError", data: { message: "private" } }) })
  assert.equal(interrupted.failureDetail, "interrupted")
  const unnamed = await finishSchedule(t, { replies: failedTurn({ name: "UnknownError", data: { message: "private" } }) })
  assert.equal(unnamed.failureDetail, "provider_error")
})

test("a schedule that cannot start says which local step refused it", async t => {
  const missingModel = await finishSchedule(t, { replies: { "$/config/providers": () => json({ providers: [], default: {} }) } })
  assert.equal(missingModel.failureCategory, "engine_model")
  assert.deepEqual([missingModel.failureStage, missingModel.failureDetail], ["start", "model_unavailable"])
  const refused = await finishSchedule(t, { replies: { "$/session": () => json({ message: "private path" }, 500) } })
  assert.deepEqual([refused.failureStage, refused.failureDetail], ["start", "local_rejected"])
  const slow = await finishSchedule(t, { replies: {
    "$/config/providers": () => { throw new DOMException("The operation was aborted due to timeout", "TimeoutError") },
  } })
  assert.deepEqual([slow.failureStage, slow.failureDetail], ["start", "local_timeout"])
  const unreachable = await finishSchedule(t, { replies: { "/workspaces": () => { throw new TypeError("fetch failed") } } })
  assert.deepEqual([unreachable.failureStage, unreachable.failureDetail], ["workspace", "local_unreachable"])
  const pinned = await finishSchedule(t, { replies: { "/workspaces": () => json({ items: [] }) } })
  assert.deepEqual([pinned.failureCategory, pinned.failureStage, pinned.failureDetail], ["runner", "workspace", "workspace_unavailable"])
})

const answerPart = { id: "part_answer", type: "text", text: "finished answer" }
const toolPart = { id: "part_tool", type: "tool", tool: "write", state: { status: "completed", input: {}, output: "written" } }
const turn = (parts, time = { created: 1, completed: 2 }) => [{ info: { id: "msg_turn", sessionID: "ses_schedule", role: "assistant", time }, parts }]

const completedSchedule = {
  "$/session/ses_schedule/message": () => json(turn([answerPart])),
  "$/session/status": () => json({}),
}

test("schedule reporting retries the same event without repeating the prompt", async t => {
  let prompts = 0
  const events = []
  const completions = []
  const finished = await finishSchedule(t, {
    replies: { ...completedSchedule, "$/session/ses_schedule/prompt_async": () => { prompts++; return new Response(null, { status: 204 }) } },
    record: event => {
      const first = !events.some(item => item.type === event.type)
      events.push(event)
      if (first && event.type === "assistant") return json({}, 503)
      if (first && event.type === "terminal") throw new TypeError("lost acknowledgement")
      return json({})
    },
    complete: body => { completions.push(body); return json({}) },
  })
  assert.equal(prompts, 1)
  assert.deepEqual(events.map(e => [e.type, e.sequence]), [
    ["user", 1], ["assistant", 2], ["assistant", 2], ["usage", 3], ["terminal", 4], ["terminal", 4],
  ])
  assert.deepEqual(events[1], events[2])
  assert.deepEqual(events[4], events[5])
  assert.deepEqual(completions.map(c => [c.status, c.resultSummary]), [["succeeded", answerPart.text]])
  assert.equal(finished.delivered, true)
})

test("schedule reporting preserves completed work after a lost usage report and proceeds after a conflict", async t => {
  const events = []
  const completions = []
  const finished = await finishSchedule(t, {
    runs: 2,
    replies: completedSchedule,
    record: (event, runId) => {
      if (runId === "schedule-0") {
        events.push(event.type)
        if (event.type === "usage") throw new TypeError("fetch failed")
      }
      return json({})
    },
    complete: (body, runId) => {
      completions.push([runId, body.status, body.sessionId, body.resultSummary])
      return runId === "schedule-0" ? json({ error: "terminal_result_conflict" }, 409) : json({})
    },
  })
  assert.deepEqual(completions, [
    ["schedule-0", "succeeded", "ses_schedule", answerPart.text],
    ["schedule-1", "succeeded", "ses_schedule", answerPart.text],
  ])
  assert.deepEqual(events, ["user", "assistant", "usage", "usage"])
  assert.equal(finished.delivered, true)
})

test("schedule reporting honors cancellation during a pending report", async t => {
  let reporting = false
  const released = Promise.withResolvers()
  const events = []
  const finished = await finishSchedule(t, {
    replies: completedSchedule,
    heartbeatIntervalMs: 10,
    heartbeat: () => {
      if (reporting) setImmediate(released.resolve)
      return json({ leaseValid: true, cancelRequested: reporting })
    },
    record: async event => {
      events.push(event.type)
      if (event.type === "assistant") {
        reporting = true
        await released.promise
      }
      return json({})
    },
  })
  assert.equal(finished.outcome, "cancelled")
  assert.deepEqual(events, ["user", "assistant", "terminal"])
})

test("schedule reporting keeps the event deadline and acknowledges completion separately", async t => {
  const events = []
  const finished = await finishSchedule(t, {
    replies: completedSchedule,
    lifecycleRequestTimeoutMs: 25,
    record: (event, runId, signal) => {
      events.push(event.type)
      if (event.type !== "assistant") return json({})
      return new Promise((resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }))
    },
  })
  assert.deepEqual(events, ["user", "assistant"])
  assert.deepEqual([finished.outcome, finished.eventFailure, finished.delivered], ["succeeded", "unreachable", true])
})

test("schedule reporting never starts work or retries a rejected lease", async t => {
  let starts = 0
  const events = []
  let completions = 0
  const lost = () => json({ error: "runner_lease_lost" }, 409)
  const finished = await finishSchedule(t, {
    getLocalRuntime: () => { starts++; return null },
    record: event => { events.push(event.type); return lost() },
    complete: () => { completions++; return lost() },
  })
  assert.equal(starts, 0)
  assert.deepEqual(events, ["user"])
  assert.equal(completions, 1)
  assert.deepEqual([finished.failureStage, finished.failureDetail, finished.deliveryFailure], ["accept", "lease_lost", "lease_lost"])
})

async function runChat({ read, options = {} }) {
  const root = `/workspace/${workspaceId}/opencode`
  const counts = { created: 0, prompts: 0, reads: 0 }
  const result = await executeDesktopAutomation(
    { automationName: "fixture", instructions: "fixture", model: scheduleModel, timeoutMs: 30_000 },
    {
      getLocalRuntime, signal: signal(), replyGraceMs: 0, ...options,
      fetchImpl: async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input)
        const path = url.pathname.replace(root, "$")
        if (path === "/workspaces") return json({ items: [{ id: workspaceId }] })
        if (path === "$/config/providers") return json({ providers: [{ id: scheduleModel.providerId, models: { [scheduleModel.modelId]: {} } }], default: {} })
        if (path === "$/session") { counts.created += 1; return json({ id: "ses_schedule", title: "fixture" }) }
        if (path === "$/session/ses_schedule") return json({ id: "ses_schedule", title: "fixture" })
        if (path === "$/session/ses_schedule/prompt_async") { counts.prompts += 1; return new Response(null, { status: 204 }) }
        if (path === "$/session/ses_schedule/todo") return json([])
        if (path === "$/session/status") return json({})
        if (path === "$/session/ses_schedule/message") return read(++counts.reads)
        return json({}, 404)
      },
    },
  ).then(value => ({ value }), error => ({ error }))
  return { ...result, counts }
}

for (const [name, failure] of [
  ["dropped", () => { throw new TypeError("fetch failed") }],
  ["refused with a 503", () => json({}, 503)],
]) {
  test(`a schedule keeps its result when one chat read is ${name}, without sending the prompt again`, async () => {
    const { value, error, counts } = await runChat({ read: read => read === 1 ? failure() : json(turn([toolPart, answerPart])) })
    assert.equal(error, undefined)
    assert.equal(value.resultSummary, "finished answer")
    assert.deepEqual(counts, { created: 1, prompts: 1, reads: 2 })
  })
}

test("a schedule cut off while its chat could not be read is not reported as finished", async () => {
  const unfinished = [turn([answerPart, toolPart]), turn([answerPart], { created: 1 }), []]
  for (const messages of unfinished) {
    const { value, error, counts } = await runChat({ read: read => {
      if (read === 1) throw new TypeError("fetch failed")
      return json(messages)
    } })
    assert.equal(value, undefined)
    assert.match(error.message, /fetch failed/)
    assert.equal(counts.prompts, 1)
  }
})

test("a schedule stops rereading a chat that stays unreadable or is gone", async () => {
  const lasting = await runChat({ options: { readRecoveryMs: 600 }, read: () => { throw new TypeError("fetch failed") } })
  assert.match(lasting.error.message, /fetch failed/)
  assert.deepEqual(lasting.counts, { created: 1, prompts: 1, reads: 3 })
  const gone = await runChat({ read: () => json({}, 404) })
  assert.equal(gone.error.status, 404)
  assert.equal(gone.counts.reads, 1)
})

test("a schedule that runs out of time says what its chat was doing", async t => {
  const assignment = { timeoutMs: 50 }
  const request = { id: "request_fixture", sessionID: "ses_schedule" }
  const details = await Promise.all([
    finishSchedule(t, { assignment }),
    finishSchedule(t, { assignment, replies: { "$/permission": () => json([request]) } }),
    finishSchedule(t, { assignment, replies: { "$/question": () => json([request]) } }),
    finishSchedule(t, { assignment, replies: { "$/session/status": () => json({ ses_schedule: { type: "retry", attempt: 1, message: "private", next: 1 } }) } }),
    finishSchedule(t, { assignment, replies: { "$/permission": () => json({}, 500) } }),
  ])
  assert.deepEqual(details.map(({ failureCategory, failureStage, failureDetail }) => [failureCategory, failureStage, failureDetail]), [
    ["timeout", "run", "still_working"],
    ["timeout", "run", "waiting_permission"],
    ["timeout", "run", "waiting_question"],
    ["timeout", "run", "provider_retrying"],
    ["timeout", "run", "status_unread"],
  ])
})

test("a schedule reports a suspended computer and an unreachable completion", async t => {
  let blocked = false
  const finished = await finishSchedule(t, {
    heartbeatIntervalMs: 10,
    heartbeatTimeoutMs: 10,
    suspendedGapMs: 50,
    complete: () => { throw new TypeError("fetch failed") },
    replies: {
      "$/session/ses_schedule/message": () => {
        if (!blocked) {
          blocked = true
          const wakeAt = performance.now() + 150
          while (performance.now() < wakeAt);
        }
        return json([{ info: { id: "msg_done", sessionID: "ses_schedule", role: "assistant" }, parts: [{ id: "part_done", type: "text", text: "private result" }] }])
      },
      "$/session/status": () => json({}),
    },
  })
  assert.deepEqual(finished, { outcome: "succeeded", failureCategory: undefined, suspended: true, delivered: false, deliveryFailure: "unreachable" })
})

async function journalFixture(t, ids = ["retired"]) {
  const root = await mkdtemp(join(tmpdir(), "openwork-session-runner-test-"))
  const runners = []
  t.after(async () => {
    for (const runner of runners) runner.stop()
    await rm(root, { recursive: true, force: true })
  })
  const partition = desktopSessionRunnerPartition(den, account)
  const path = join(root, partition, "journal.json")
  const store = createDesktopSessionJournal(root, partition)
  const seed = createSessionRunner({ store,
    adapter: { create: async ({ commandId }) => ({ sessionId: `ses_${commandId}`, workspaceId }),
      observe: async () => ({ status: "idle", observedAt: 1, finalText: "Previously acknowledged" }) },
    transport: { complete: async () => {}, report: async () => {} },
  })
  for (const commandId of ids) {
    await seed.accept({ commandId, kind: "remote_session_create", title: "fixture", prompt: null, model: null,
      expiresAt: Date.now() + 60_000, workspaceId }, signal())
  }
  await seed.reconcile(signal())
  const bytes = await readFile(path, "utf8")
  assert.doesNotMatch(bytes, /"reportRetirement"/)
  assertV01879JournalShape(bytes)
  return { root, path, store, runners }
}

function startRunner(journal, native, report, options = {}) {
  const counts = { work: 0, pending: 0 }
  const errors = []
  const runner = createDesktopAutomationRunner({
    getJournalRoot: () => journal.root, getLocalRuntime,
    remoteSessionRequestPoll: { activeWindowMs: 0, pollMs: 15 },
    log: message => errors.push(message),
    ...options,
    fetchImpl: async (input, init) => {
      const u = new URL(input)
      if (u.origin === local) return native.fetch(input)
      assert.equal(u.origin, den)
      const path = u.pathname
      if (path === "/v1/automation-runner/work") { counts.work++; return json({ items: [] }) }
      if (path === "/v1/automation-runners/events") return json({}, 404)
      if (path === "/v1/remote-session-requests/pending") { counts.pending++; return json({ items: [] }) }
      assert.match(path, /^\/v1\/remote-session-commands\/[^/]+\/session$/)
      assert.equal(init.method, "POST")
      assert.equal(init.redirect, "error")
      return report(path.split("/").at(-2), JSON.parse(init.body))
    },
  })
  journal.runners.push(runner)
  runner.configure({ baseUrl: den, runnerId: account.runnerId, token })
  return { runner, counts, errors }
}

test("a duplicate access report does not block later opt-in or revocation", async t => {
  const root = await mkdtemp(join(tmpdir(), "openwork-access-report-"))
  const reports = []
  const sessionAccess = { ceiling: "created", optIn: true }
  const runner = createDesktopAutomationRunner({
    getJournalRoot: () => root, getLocalRuntime, sessionReportMinIntervalMs: 0,
    fetchImpl: async (url, init) => {
      const path = new URL(url).pathname
      if (path === "/v1/automation-runner/work") return json({ items: [], sessionAccess })
      if (path === "/v1/session-runners/sessions") {
        const { access, chosen } = JSON.parse(init.body)
        reports.push([access, chosen])
        return json({ sessionAccess })
      }
      return json({}, 404)
    },
  })
  t.after(async () => { runner.stop(); await rm(root, { recursive: true, force: true }) })
  const c = ["remote_session_recovery_v1", "remote_session_control_v1", "remote_session_access_v1", "remote_session_choice_v1"]
  const fixture = Buffer.from(JSON.stringify({ v: 2, a: den, o: account.organizationId, m: account.memberId, r: account.runnerId, c })).toString("base64url") + ".fixture"
  runner.configure({ baseUrl: den, runnerId: account.runnerId, token: fixture })
  await until(() => reports.length === 1, "initial access")
  await runner.setSessionAccess("off")
  await until(() => reports.length === 2, "explicit off")
  await runner.setSessionAccess("off")
  await runner.setSessionAccess("created")
  await until(() => reports.length === 3, "remote opt-in after a duplicate report")
  await runner.setSessionAccess("off")
  await until(() => reports.length === 4, "revocation after opt-in")
  assert.deepEqual(reports, [["off", false], ["off", true], ["created", true], ["off", true]])
})

test("transport reads one bounded V2 message page, explicit read still reads all 12 pages", async (t) => {
  const native = nativeFixture()
  const adapter = createDesktopSessionAdapter({ getLocalRuntime, fetchImpl: native.fetch })
  const receipt = { sessionId: "ses_fixture", workspaceId }
  const tail = await adapter.readTail(receipt, { limit: 20 }, signal())
  assert.deepEqual(native.hits.map(h => [h.cursor, h.limit]), [[0, 50]])
  const full = await adapter.read(receipt, { from: "end", limit: 20, cursor: null }, signal())
  assert.equal(native.hits.length - 1, 12)
  assert.equal(full.messageCount, 2208)
  assert.equal(full.historyScope, "full")
  assert.equal(tail.historyScope, "context")
  assert.equal(tail.nextCursor, full.nextCursor)
  assert.equal(tail.messages.length, 20)
  assert.deepEqual(tail.messages.map(m => m.id), full.messages.map(m => m.id))
  t.diagnostic("12-page fixture: transport /message GETs=1, explicit full-history GETs=12")
})

for (const [http, error] of [[404, "command_not_found"], [409, "command_session_retired"]]) {
  test(`${http} ${error} ends the Electron fast loop, including after cold restart`, async (t) => {
    const native = nativeFixture()
    const journal = await journalFixture(t)
    const original = (await journal.store.load()).commands[0].reportedProgress
    const posts = []
    const report = (id, body) => { posts.push({ id, body }); return json({ error }, http) }
    const hot = startRunner(journal, native, report)
    await until(async () => (await journal.store.load()).commands[0].reportRetirement === error, "expected retirement")
    const retiredBytes = await readFile(journal.path, "utf8")
    assertV01880JournalShape(retiredBytes)
    assert.throws(() => assertV01879JournalShape(retiredBytes), /Unknown journal fields: reportRetirement/)
    const command = (await journal.store.load()).commands[0]
    assert.equal(command.phase, "delivered")
    assert.equal(command.completionAcknowledged, true)
    assert.equal(command.progress, null)
    assert.deepEqual(command.reportedProgress, original)
    assert.equal(posts.length, 1)
    assert.equal(posts[0].body.tail.messages.length, 20)
    assert.equal(posts[0].body.tail.messageCount, posts[0].body.messageCount)
    assert.deepEqual(native.hits.map(h => [h.cursor, h.limit]), [[0, 200], [0, 50]])
    const stamp = async () => { const { ino, mtimeMs } = await stat(journal.path); return { ino, mtimeMs } }
    const retiredStamp = await stamp()
    await delay(60)
    const pending = hot.counts.pending
    await delay(75)
    assert.equal(hot.counts.pending, pending, "retired command leaves no fast request poll active")
    hot.runner.stop()
    const cold = startRunner(journal, native, report)
    await until(() => cold.counts.work > 0, "cold runner authenticated")
    await delay(120)
    assert.equal(cold.counts.pending, 0)
    assert.equal(posts.length, 1)
    assert.equal(native.hits.length, 2)
    assert.deepEqual(await stamp(), retiredStamp, "no further journal replacements or in-place writes")
    assert.deepEqual([...hot.errors, ...cold.errors], [])
    t.diagnostic(`HTTP ${http}: initial /message GETs=2 (observe + 1 tail), posts=1; after retirement and cold restart: /message GETs=0, posts=0, journal writes=0, watching=false (no fast polls)`)
  })
}

test("a rejected active tail refresh also retires the command without writing a progress outbox", async (t) => {
  const native = nativeFixture()
  native.running.add("ses_retired")
  const journal = await journalFixture(t)
  let clock = 100_000
  const posts = []
  const result = startRunner(journal, native, async (_id, body) => {
    posts.push(body)
    if (posts.length === 1) return json({ ok: true })
    assert.equal((await journal.store.load()).commands[0].progress, null)
    return json({ error: "command_session_retired" }, 409)
  }, { now: () => clock })
  await until(async () => (await journal.store.load()).commands[0].reportedProgress.status === "running", "active report acknowledged")
  const baseline = native.hits.length
  native.changeTail()
  clock += 3_005
  await until(async () => (await journal.store.load()).commands[0].reportRetirement === "command_session_retired", "tail refresh retires on Den rejection")
    .catch(error => { t.diagnostic(JSON.stringify({ errors: result.errors, posts: posts.length, lastReads: native.hits.slice(-6) })); throw error })
  const hits = native.hits.length
  await delay(70)
  assert.equal(native.hits.length, hits)
  assert.equal(posts.length, 2)
  assert.ok(posts[1].observedAt > posts[0].observedAt)
  assert.notDeepEqual(posts[1].tail.messages, posts[0].tail.messages)
  assert.deepEqual(native.hits.slice(baseline).filter(h => h.limit !== 200).map(h => [h.cursor, h.limit]), [[0, 50]])
  assert.deepEqual(result.errors, [])
})

test("per-command progress backoff skips native reads and does not stop a healthy command", async (t) => {
  const native = nativeFixture()
  const journal = await journalFixture(t, ["retry", "healthy"])
  native.running.add("ses_healthy")
  let clock = 100_000
  const posts = []
  const { errors } = startRunner(journal, native, (id, body) => {
    posts.push({ id, body, reads: count(id) })
    if (id === "healthy") return json({ ok: true })
    const attempt = posts.filter(p => p.id === "retry").length
    if (attempt === 1) return json({ error: "command_session_conflict" }, 409)
    if (attempt === 2) throw new TypeError("fixture network failure")
    return json({ ok: true })
  }, { now: () => clock, random: () => 0.5 })
  const count = (id) => native.hits.filter(h => h.sessionId === `ses_${id}`).length
  const posted = (id) => posts.filter(p => p.id === id).length
  await until(async () => posted("healthy") === 1 && (await journal.store.load()).commands[0].progress === null, "first reports complete")
  const initial = count("retry")
  clock += 4_999
  await delay(60)
  assert.equal(count("retry"), initial)
  assert.equal(posted("retry"), 1)
  clock++
  await until(() => errors.some(e => e.includes("fixture network failure")), "second attempt backs off on network failure")
  assert.equal(posted("retry"), 2)
  const second = count("retry")
  clock += 9_999
  await delay(60)
  assert.equal(count("retry"), second)
  assert.equal(posted("retry"), 2)
  clock++
  await until(() => posted("retry") === 3, "the deferred retry eventually runs")
  assert.equal(posts.filter(p => p.id === "retry").at(-1).reads, second + 1, "durable retry only reads one tail page before posting")
  assert.ok(count("healthy") > 2, "normal runner reconciliations kept observing the other command")
  t.diagnostic("retry delays: 5s then 10s; zero native reads for backed-off command between retries")
})
