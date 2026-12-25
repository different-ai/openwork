import assert from "node:assert/strict"
import { mkdtemp, readFile, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import test from "node:test"
import { createSessionRunner } from "@openwork/remote-sessions"
import { createDesktopAutomationRunner } from "../electron/automation-runner.mjs"
import { renameWithRetry } from "../electron/rename-with-retry.mjs"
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

test("replacing the journal waits for another program to let go of the file on Windows only", async () => {
  const held = Object.assign(new Error("fixture file in use"), { code: "EPERM" })
  const heldFor = (times) => {
    const calls = []
    return { calls, renameImpl: async (...paths) => { calls.push(paths); if (calls.length <= times) throw held } }
  }
  const windows = heldFor(3)
  await renameWithRetry("temporary", "journal", { platform: "win32", ...windows })
  assert.deepEqual(windows.calls, Array.from({ length: 4 }, () => ["temporary", "journal"]))
  const posix = heldFor(3)
  await assert.rejects(renameWithRetry("temporary", "journal", { platform: "linux", ...posix }), held)
  assert.equal(posix.calls.length, 1)
  const missing = Object.assign(new Error("fixture missing"), { code: "ENOENT" })
  await assert.rejects(renameWithRetry("temporary", "journal", { platform: "win32", renameImpl: async () => { throw missing } }), missing)
})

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
    { phase: "finished", outcome: "failed", failureCategory: "runner", delivered: false },
  ])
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
