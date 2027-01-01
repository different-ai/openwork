import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import test, { type TestContext } from "node:test"
import { transferWebHistory, WebHistoryError } from "../src/web-history/index.js"

const owner = { organizationId: "org_example", userId: "usr_one" }
const bytes = Buffer.from("An attached note.\n")
const hash = createHash("sha256").update(bytes).digest("hex")
const root = "ses_oldChat"
const child = "ses_child"
const sensitive = "Content that must never appear in a receipt"
const model = { id: "historical", providerID: "local" }

function fixture(t: TestContext, fill: (db: DatabaseSync) => void) {
  const dir = mkdtempSync(join(tmpdir(), "ow-web-history-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, "opencode.db")
  const db = new DatabaseSync(path)
  try { fill(db) } finally { db.close() }
  return path
}

function v1(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE session (id TEXT PRIMARY KEY, parent_id TEXT, title TEXT, time_created INTEGER, time_updated INTEGER, permission TEXT);
    CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
    CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, data TEXT);
  `)
  db.prepare("INSERT INTO session VALUES (?,NULL,?,1000,2100,?)").run(root, sensitive, '[{"action":"*","effect":"allow"}]')
  const message = db.prepare("INSERT INTO message VALUES (?,?,?,?,?)")
  message.run("msg_oldResponse", root, 1400, 2050, JSON.stringify({
    role: "assistant", time: { created: 1400, completed: 2050 }, agent: "build", modelID: model.id, providerID: model.providerID, finish: "stop",
  }))
  message.run("msg_oldPrompt", root, 1100, 1100, JSON.stringify({ role: "user" }))
  const part = db.prepare("INSERT INTO part VALUES (?,?,?,?)")
  part.run("prt_2", "msg_oldPrompt", root, JSON.stringify({ type: "file", filename: "note.txt", mime: "text/plain", url: "data:text/plain,An%20attached%20note.%0A" }))
  part.run("prt_1", "msg_oldPrompt", root, JSON.stringify({ type: "text", text: "Read this" }))
  part.run("prt_3", "msg_oldResponse", root, JSON.stringify({ type: "text", text: "I read this." }))
}

function v2(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE session_v2 (id TEXT PRIMARY KEY, parent_id TEXT, title TEXT, time_created INTEGER, time_updated INTEGER, time_archived INTEGER);
    CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, data TEXT);
    CREATE TABLE session_part (message_id TEXT, session_id TEXT, ordinal INTEGER, type TEXT, data TEXT);
    CREATE TABLE blob (hash TEXT PRIMARY KEY, data BLOB);
  `)
  db.prepare("INSERT INTO session_v2 VALUES (?,?,?,3000,4000,NULL)").run(child, root, "Task")
  db.prepare("INSERT INTO blob VALUES (?,?)").run(hash, bytes)
  const message = db.prepare("INSERT INTO session_message VALUES (?,?,?,?,?)")
  message.run("msg_newPrompt", child, "user", 0, JSON.stringify({
    time: { created: 3100 }, text: "Check this too", files: [{ name: "note.txt", uri: "media:" + hash, mime: "text/plain", source: { type: "inline" } }],
  }))
  message.run("msg_newResponse", child, "assistant", 1, JSON.stringify({
    time: { created: 3200, completed: 3500 }, agent: "build", model, content: [{ type: "text", text: "second" }], finish: "stop",
  }))
  db.prepare("INSERT INTO session_part VALUES (?,?,0,'text',?)").run("msg_newResponse", child, JSON.stringify({ type: "text", text: "first" }))
}

function configure(t: TestContext) {
  const env = {
    OPENWORK_CHAT_CELL_URL: "http://127.0.0.1:17777", OPENWORK_CHAT_CELL_TOKEN: "example-only", OPENWORK_CHAT_MODEL_ID: "local-test",
    DATABASE_URL: "mysql://test:test@127.0.0.1:3306/history_unit_test", DB_MODE: "mysql", DATABASE_REDIS_URL: "",
    BETTER_AUTH_URL: "http://unit.test", OPENWORK_DEV_MODE: "1", OTEL_SDK_DISABLED: "true",
    BETTER_AUTH_SECRET: "synthetic-history-test-auth-secret",
    DEN_DB_ENCRYPTION_KEY: "synthetic-history-test-encryption-key",
  }
  for (const [key, value] of Object.entries(env)) {
    const prior = process.env[key]
    process.env[key] = value
    t.after(() => { if (prior === undefined) delete process.env[key]; else process.env[key] = prior })
  }
}

test("inspect v1 and v2 as one revision without modifying a source, returning chat data or reaching the cell", async t => {
  const databases = [fixture(t, v2), fixture(t, v1)]
  const before = databases.map(path => readFileSync(path))
  t.mock.method(globalThis, "fetch", () => assert.fail("inspection must be local"))
  const receipt = await transferWebHistory({ ...owner, mode: "inspect", databases })
  assert.deepEqual(receipt, { sessions: 2, messages: 4, attachments: 2, imported: 0, verified: 0, digest: receipt.digest })
  assert.match(receipt.digest, /^[0-9a-f]{64}$/)
  assert.deepEqual(await transferWebHistory({ ...owner, mode: "inspect", databases: [...databases.reverse(), fixture(t, v2)] }), receipt)
  assert.notEqual((await transferWebHistory({ ...owner, userId: "usr_other", mode: "inspect", databases })).digest, receipt.digest)
  assert.deepEqual(databases.reverse().map(path => readFileSync(path)), before)
})

test("copy transfers parents first, preserves content and uses only the private service route", async t => {
  configure(t)
  const databases = [fixture(t, v2), fixture(t, v1)]
  const sent = []
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, "http://127.0.0.1:17777/internal/history")
    assert.equal(init.method, "POST")
    assert.equal(init.redirect, "error")
    const headers = new Headers(init.headers)
    assert.equal(headers.get("authorization"), "Bearer example-only")
    assert.equal(headers.get("x-openwork-chat-owner"), "org_example:usr_one")
    const body = JSON.parse(init.body)
    sent.push(body)
    return Response.json({ digest: body.digest, imported: body.mode === "copy" })
  })
  const receipt = await transferWebHistory({ ...owner, mode: "copy", databases })
  assert.equal(receipt.imported, 2)
  assert.equal(receipt.verified, 2)
  assert.deepEqual(sent.map(x => x.sessionId), [root, child])
  assert.equal(sent[0].chat.title, sensitive)
  assert.equal(sent[0].chat.permissions, undefined)
  assert.equal(sent[0].chat.messages[0].text, "Read this")
  assert.equal(sent[1].chat.parentID, root)
  assert.deepEqual(sent[1].chat.messages[1].content.map(p => p.text), ["first", "second"])
  for (const { chat } of sent) assert.equal(chat.messages[0].files[0].data, bytes.toString("base64"))
  const verified = await transferWebHistory({ ...owner, mode: "verify", databases, expectedDigest: receipt.digest })
  assert.deepEqual(verified, { ...receipt, imported: 0 })
  assert.deepEqual(sent.slice(2), sent.slice(0, 2).map(({ digest, sessionId }) => ({ mode: "verify", digest, sessionId })))
})

test("conflicting revisions, corrupt bytes, dangling children and pending work fail before the first write", async t => {
  const databases = [fixture(t, v1)]
  let requests = 0
  t.mock.method(globalThis, "fetch", () => { requests++; throw new Error(sensitive) })
  const conflict = fixture(t, db => { v1(db); db.exec("UPDATE session SET title='Another revision'") })
  const corrupt = fixture(t, db => { v2(db); db.exec("UPDATE blob SET data=x'0011'") })
  const busy = fixture(t, db => { v2(db); db.exec("UPDATE session_message SET data=json_remove(data, '$.time.completed') WHERE type='assistant'") })
  for (const paths of [[...databases, conflict], [...databases, corrupt], [...databases, busy], [fixture(t, v2)]]) {
    await assert.rejects(transferWebHistory({ ...owner, mode: "copy", databases: paths }), WebHistoryError)
  }
  await assert.rejects(transferWebHistory({ ...owner, mode: "copy", databases, expectedDigest: "0".repeat(64) }), WebHistoryError)
  assert.equal(requests, 0)
})

test("refuse conflicts, mismatched receipts and transport failure without echoing private content", async t => {
  configure(t)
  const databases = [fixture(t, v1)]
  for (const response of [
    () => Response.json({ digest: "1".repeat(64), imported: true }),
    () => Response.json({ error: sensitive }, { status: 409 }),
    () => { throw new Error(sensitive) },
  ]) {
    const mocked = t.mock.method(globalThis, "fetch", response)
    await assert.rejects(transferWebHistory({ ...owner, mode: "copy", databases }), error => (
      error instanceof WebHistoryError && !String(error).includes(sensitive) && !JSON.stringify(error).includes(sensitive)
    ))
    mocked.mock.restore()
  }
})

test("native completed upgrades do not bring back deleted chats from leftover v1 tables", async t => {
  const database = fixture(t, db => {
    v1(db)
    v2(db)
    db.exec(`
      CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT);
      INSERT INTO kv VALUES ('migration.v1-v2', '{"phase":"completed"}');
      UPDATE session_v2 SET parent_id=NULL;
    `)
  })
  const receipt = await transferWebHistory({ ...owner, databases: [database], mode: "inspect" })
  assert.equal(receipt.sessions, 1)
  assert.equal(receipt.messages, 2)
  assert.equal(receipt.attachments, 1)
  const incomplete = fixture(t, db => {
    v2(db)
    db.exec(`CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT);
      INSERT INTO kv VALUES ('migration.v1-v2', '{"phase":"sessions"}');`)
  })
  await assert.rejects(transferWebHistory({ ...owner, databases: [incomplete], mode: "inspect" }), { code: "web_history_incomplete_migration" })
})

test("empty histories require a valid, readable snapshot and no unresolved references", async t => {
  const empty = fixture(t, db => {
    v1(db)
    db.exec("DELETE FROM part; DELETE FROM message; DELETE FROM session")
  })
  const receipt = await transferWebHistory({ ...owner, mode: "inspect", databases: [empty] })
  assert.equal(receipt.sessions, 0)
  const current = fixture(t, db => {
    v2(db)
    db.exec("DELETE FROM session_part; DELETE FROM session_message; DELETE FROM session_v2")
  })
  const prepared = { ...owner, databases: [current], expectedDigest: receipt.digest }
  t.mock.method(globalThis, "fetch", () => assert.fail("empty snapshots must not contact the cell"))
  assert.deepEqual(await transferWebHistory({ ...prepared, mode: "copy" }), receipt)
  assert.deepEqual(await transferWebHistory({ ...prepared, mode: "verify" }), receipt)
  const orphan = fixture(t, db => { v1(db); db.exec("DELETE FROM message") })
  const unresolved = fixture(t, db => { v1(db); db.exec("UPDATE part SET data=json_set(data,'$.url','file:///missing') WHERE id='prt_2'") })
  const cycle = fixture(t, db => { v1(db); db.exec("UPDATE session SET parent_id=id") })
  const unknown = fixture(t, db => db.exec("CREATE TABLE unrelated (id TEXT)"))
  const queued = fixture(t, db => { v1(db); db.exec("CREATE TABLE session_inbox (id TEXT); INSERT INTO session_inbox VALUES ('msg_waiting')") })
  for (const databases of [[], [orphan], [unresolved], [cycle], [unknown], [queued]]) {
    await assert.rejects(transferWebHistory({ ...owner, mode: "inspect", databases }), WebHistoryError)
  }
})

test("real workerd imports v1 and v2 into private Cloud history and can continue after restart", {
  timeout: 120_000, skip: !process.env.WORKERD_BIN || !process.env.NODE_PATH,
}, async t => {
  const { startChatHost } = await import("../../headless-runner/cloud-chats/host.mjs")
  const { startTestModel } = await import("../../headless-runner/cloud-chats/test-model.mjs")
  const { setTimeout: delay } = await import("node:timers/promises")
  const dir = mkdtempSync(join(tmpdir(), "ow-history-cell-"))
  const modelServer = await startTestModel()
  t.after(async () => { await modelServer.close(); rmSync(dir, { recursive: true, force: true }) })
  const host = await startChatHost({ root: dir, env: {
    OPENWORK_CHAT_CELL_TOKEN: "example-only", OPENWORK_CHAT_MODEL_ID: "local-test",
    OPENWORK_CHAT_MODEL_URL: modelServer.url, OPENWORK_CHAT_MODEL_KEY: "example-model",
  } })
  t.after(() => host.close())
  configure(t)
  process.env.OPENWORK_CHAT_CELL_URL = host.url
  const large = Buffer.alloc(530_000, 65)
  const database = fixture(t, db => {
    v1(db)
    db.exec("UPDATE message SET data=json_remove(data, '$.time.completed', '$.finish') WHERE id='msg_oldResponse'")
    const partialTool = {
      type: "tool", tool: "read", callID: "call_interrupted",
      state: { status: "running", input: { path: "example.txt" }, time: { start: 1500 } },
    }
    db.prepare("INSERT INTO part VALUES (?,?,?,?)").run("prt_5", "msg_oldResponse", root, JSON.stringify(partialTool))
    const file = { type: "file", filename: "../another.txt", mime: "text/plain", url: "data:text/plain;base64," + large.toString("base64") }
    db.prepare("INSERT INTO part VALUES (?,?,?,?)").run("prt_4", "msg_oldPrompt", root, JSON.stringify(file))
  })
  const input = { ...owner, databases: [database, fixture(t, v2)], stoppedAtMs: 1_700_000_000_000 }
  const inspect = await transferWebHistory({ ...input, mode: "inspect" })
  const headers = { authorization: "Bearer example-only", "x-openwork-chat-owner": "org_example:usr_one", "content-type": "application/json" }
  const member = { ...headers, "x-openwork-chat-surface": "member" }
  const get = async (path: string, auth = member) => {
    const response = await fetch(host.url + path, { headers: auth })
    assert.equal(response.status, 200, path)
    return response.json()
  }
  const path = `/api/session/${root}`
  const nativeSource = { ...headers, "x-openwork-chat-owner": "org_example:usr_native" }
  const local = { ...owner, userId: "usr_another" }
  const nativeId = "ses_71234abedab1c23d0aca124c38892984"
  const disk = join(dir, "chat-host", "disk")
  const snapshots = () => readdirSync(disk, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith(".sqlite"))
    .map(entry => join(entry.parentPath, entry.name))
    .filter(path => {
      const db = new DatabaseSync(path, { readOnly: true })
      try { return !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='session_v2'").get() }
      finally { db.close() }
    })
  assert.deepEqual((await get("/api/session", nativeSource)).data, [])
  await host.restart()
  const sourceFiles = snapshots()
  assert.equal(sourceFiles.length, 1)
  const empty = await transferWebHistory({ ...local, mode: "inspect", databases: sourceFiles })
  assert.equal(empty.sessions, 0)
  assert.equal((await fetch(host.url + "/internal/history", { method: "POST", body: "{}" })).status, 401)
  for (const route of ["/internal/history", "/api/experimental/session/import"]) {
    assert.equal((await fetch(host.url + route, { headers: member, method: "POST", body: "{}" })).status, 404)
  }
  const nativePost = async (route: string, body: unknown) => {
    const response = await fetch(host.url + route, { method: "POST", headers: nativeSource, body: JSON.stringify(body) })
    await response.body?.cancel()
    assert.equal(response.status, 200, route)
  }
  await nativePost("/api/session", { id: nativeId, title: "Written by the current engine" })
  await nativePost(`/api/session/${nativeId}/prompt`, { id: "msg_native", text: "Remember this message." })
  const settled = Date.now() + 15_000
  while (!(await get(`/runs/${nativeId}`, nativeSource)).runs.some(run => run.messageId === "msg_native" && run.status === "completed")) {
    if (Date.now() >= settled) assert.fail("Native response did not settle.")
    await delay(75, undefined, { signal: t.signal })
  }
  await host.restart()
  const nativeRequest = { ...local, databases: sourceFiles }
  const generated = await transferWebHistory({ ...nativeRequest, mode: "copy" })
  assert.equal(generated.sessions, 1)
  assert.equal(generated.imported, 1)
  assert.ok(generated.messages >= 2)
  const copied = await get(`/api/session/${nativeId}/message?order=asc`, { ...member, "x-openwork-chat-owner": "org_example:usr_another" })
  assert.ok(copied.data.some(message => message.id === "msg_native" && message.text === "Remember this message."))
  const request = { ...input, expectedDigest: inspect.digest }
  const receipt = await transferWebHistory({ ...request, mode: "copy" })
  assert.deepEqual(receipt, { ...inspect, verified: 2, imported: 2 })
  await host.restart()
  assert.deepEqual(await transferWebHistory({ ...nativeRequest, mode: "verify", expectedDigest: generated.digest }), { ...generated, imported: 0 })
  assert.deepEqual(await transferWebHistory({ ...request, mode: "verify" }), { ...inspect, verified: 2 })
  assert.deepEqual(await transferWebHistory({ ...request, mode: "copy" }), { ...inspect, verified: 2 })
  assert.equal((await get("/api/session")).data.length, 1)
  const { data: info } = await get(path)
  assert.equal(info.title, sensitive)
  assert.equal(info.time.updated, 2100)
  assert.equal(info.outcome, "interrupted")
  const [promptMessage, historical] = (await get(path + "/message?order=asc")).data
  assert.equal(promptMessage.files[1].name, "another.txt")
  assert.equal(promptMessage.metadata?.openworkHistoryFileNames, undefined)
  assert.equal(historical.error.type, "aborted")
  assert.equal(historical.content[0].text, "I read this.")
  assert.equal(historical.content[1].state.error.type, "tool.interrupted")
  assert.equal(info.time.created, 1000)
  assert.equal(info.permissions, undefined)
  assert.equal(info.location.directory, "/")
  const { conversation } = await get(`/runs/${root}`, headers)
  assert.equal(conversation.createdBy, owner.userId)
  assert.equal(conversation.visibility, "private")
  for (const other of ["org_example:usr_two", "org_other:usr_one"]) {
    assert.equal((await fetch(host.url + path, { headers: { ...member, "x-openwork-chat-owner": other } })).status, 404)
  }
  assert.equal((await get(`/api/session/${child}`)).data.parentID, root)
  assert.deepEqual((await get(`/api/session/${child}/message?order=asc`)).data[1].content,
    [{ type: "text", text: "first" }, { type: "text", text: "second" }])
  for (const [index, expected] of [bytes, large].entries()) {
    const response = await fetch(host.url + `/files/${root}/msg_oldPrompt/${index}`, { headers })
    assert.equal(response.status, 200)
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), expected)
  }
  const prompt = await fetch(host.url + path + "/prompt", {
    headers, method: "POST", body: JSON.stringify({ id: "msg_followup", text: "Continue here." }),
  })
  assert.equal(prompt.status, 200)
  const deadline = Date.now() + 15_000
  while (!(await get(`/runs/${root}`, headers)).runs.some(run => run.messageId === "msg_followup" && run.status === "completed")) {
    if (Date.now() >= deadline) assert.fail("Follow-up did not settle.")
    await delay(75, undefined, { signal: t.signal })
  }
  await assert.rejects(transferWebHistory({ ...request, mode: "copy" }), { code: "web_history_destination_conflict" })
  const after = await get(path + "/message?order=asc")
  assert.deepEqual(after.data.filter(item => item.type === "user").map(item => item.id), ["msg_oldPrompt", "msg_followup"])
  assert.equal((await fetch(host.url + path, { headers: member, method: "DELETE" })).status, 204)
  await assert.rejects(transferWebHistory({ ...request, mode: "copy" }), { code: "web_history_destination_conflict" })
  assert.equal((await fetch(host.url + path, { headers: member })).status, 404)
  const { copyAutomationChat } = await import("../src/automations/cloud-chat-history.js")
  const { hasWebHistoryCopy } = await import("../src/remote-sessions/chat-cell.js")
  const { normalizeDenTypeId } = await import("@openwork-ee/utils/typeid")
  const actor = { organizationId: normalizeDenTypeId("organization", "org_00000000000000000000000001"), userId: "usr_calendar" }
  const run = {
    id: "run_calendar", providerId: "local", modelId: "local-test", status: "succeeded" as const,
    startedAt: 1000, createdAt: 1000, finishedAt: 2000, updatedAt: 2000,
    usage: { inputTokens: 4, outputTokens: 2, costMicros: 0 }, resultSummary: "Meeting notes",
  }
  const sessionId = "ses_calendar"
  assert.equal(await hasWebHistoryCopy(actor, sessionId), false)
  const copy = () => copyAutomationChat(actor, { sessionId, run, name: "Meeting prep", instructions: "Prepare for the meeting" })
  await copy()
  await copy()
  assert.equal(await hasWebHistoryCopy(actor, sessionId), true)
  assert.equal(await hasWebHistoryCopy(owner, sessionId), false)
  const calendar = await get("/api/session/ses_calendar/message?order=asc", { ...member, "x-openwork-chat-owner": `${actor.organizationId}:${actor.userId}` })
  assert.equal(calendar.data.length, 2)
  assert.equal(calendar.data[0].text, "Prepare for the meeting")
  assert.equal(calendar.data[1].content[0].text, "Meeting notes")
  const { DEFAULT_REMOTE_SESSION_DEPS, executeRemoteSessionCapability } = await import("../src/mcp/remote-session-capabilities.js")
  const { client, readClient } = await import("../src/db.js")
  t.after(async () => {
    if (readClient && "getConnection" in readClient) await readClient.end()
    if ("getConnection" in client) await client.end()
  })
  const deps = {
    ...DEFAULT_REMOTE_SESSION_DEPS,
    commandStore: { ...DEFAULT_REMOTE_SESSION_DEPS.commandStore, findDesktopSession: async () => null },
    getOpenWorkWebAccess: async () => ({ hasAccess: true }),
    cloudChatsEnabled: async () => true,
    resolveRuntime: async () => assert.fail("must not send the reply to the Web computer"),
  }
  const reply = await executeRemoteSessionCapability({
    ...actor, action: "send", hasWriteScope: true, chatAndProjects: false,
    body: { sessionId, prompt: "Summarize these notes", messageId: "msg_calendarFollowup" },
  }, deps)
  assert.ok(!reply.isError, JSON.stringify(reply.structuredContent))
  const calendarHeaders = { ...headers, "x-openwork-chat-owner": `${actor.organizationId}:${actor.userId}` }
  const until = Date.now() + 15_000
  while (!(await get(`/runs/${sessionId}`, calendarHeaders)).runs.some(run => run.messageId === "msg_calendarFollowup" && run.status === "completed")) {
    if (Date.now() >= until) assert.fail("Calendar follow-up did not settle.")
    await delay(75, undefined, { signal: t.signal })
  }
  const status = await executeRemoteSessionCapability({
    ...actor, action: "status", hasWriteScope: false, body: { threads: [{ sessionId }] },
  }, deps)
  const threads = status.structuredContent?.threads
  assert.ok(Array.isArray(threads))
  assert.equal(threads[0].state, "idle")
  await assert.rejects(copy(), /automation_chat_copy_failed/)
  assert.equal(await hasWebHistoryCopy(actor, sessionId), true)
})

test("inspect binds archived, viewed, outcome and staged revert boundaries, without carrying the computer's settings", async t => {
  const database = fixture(t, db => {
    v2(db)
    db.exec(`
      UPDATE session_v2 SET parent_id = NULL, time_archived = 5000;
      ALTER TABLE session_v2 ADD COLUMN time_idle INTEGER DEFAULT 3600;
      ALTER TABLE session_v2 ADD COLUMN time_viewed INTEGER DEFAULT 3600;
      ALTER TABLE session_v2 ADD COLUMN time_busy INTEGER DEFAULT 3100;
      ALTER TABLE session_v2 ADD COLUMN idle_outcome TEXT DEFAULT 'succeeded';
      ALTER TABLE session_v2 ADD COLUMN revert TEXT DEFAULT '{"messageID":"msg_newPrompt","snapshot":"private-worktree"}';
      ALTER TABLE session_v2 ADD COLUMN directory TEXT DEFAULT '/old/computer';
    `)
  })
  configure(t)
  let received
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    const { digest, chat } = JSON.parse(init.body)
    received = chat
    return Response.json({ digest, imported: true })
  })
  await transferWebHistory({ ...owner, databases: [database], mode: "copy" })
  assert.deepEqual(received.time, { created: 3000, busy: 3100, idle: 3600, viewed: 3600, updated: 4000, archived: 5000 })
  assert.equal(received.outcome, "succeeded")
  assert.deepEqual(received.revert, { messageID: "msg_newPrompt" })
  assert.equal(received.directory, undefined)
  assert.equal(received.location, undefined)
})

test("an isolated snapshot includes committed records in a WAL and leaves its database and WAL unchanged", async t => {
  const dir = mkdtempSync(join(tmpdir(), "ow-history-wal-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const live = join(dir, "live.db")
  const snapshot = join(dir, "snapshot.db")
  const db = new DatabaseSync(live)
  try {
    db.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0")
    v1(db)
    for (const suffix of ["", "-wal", "-shm"]) copyFileSync(live + suffix, snapshot + suffix)
  } finally {
    db.close()
  }
  const files = [snapshot, snapshot + "-wal"]
  const before = files.map(file => readFileSync(file))
  const inspected = await transferWebHistory({ ...owner, mode: "inspect", databases: [snapshot] })
  assert.equal(inspected.messages, 2)
  assert.deepEqual(inspected, await transferWebHistory({ ...owner, mode: "inspect", databases: [live] }))
  assert.deepEqual(files.map(file => readFileSync(file)), before)
})

test("legacy tool replies keep completed output, cleared content stays cleared and usage totals survive", async t => {
  configure(t)
  const database = fixture(t, db => {
    v1(db)
    const usage = { input: 11, output: 7, reasoning: 2, cache: { read: 3, write: 4 } }
    db.prepare("UPDATE message SET data=json_set(data,'$.tokens',json(?),'$.cost',0.5) WHERE id='msg_oldResponse'").run(JSON.stringify(usage))
    for (const [index, output] of ["Completed", "Previously cleared output"].entries()) {
      const part = { type: "tool", tool: "read", callID: "call_" + index, state: {
        status: "completed", input: {}, output, time: { start: 1500, end: 1800, compacted: index ? 2000 : undefined },
      } }
      db.prepare("INSERT INTO part VALUES (?,?,?,?)").run("prt_tool" + index, "msg_oldResponse", root, JSON.stringify(part))
    }
  })
  const sent = []
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    const { digest, chat } = JSON.parse(init.body)
    sent.push(chat)
    return Response.json({ digest, imported: true })
  })
  await transferWebHistory({ ...owner, databases: [database], mode: "copy" })
  const [{ cost, tokens, messages }] = sent
  assert.equal(cost, 0.5)
  assert.deepEqual(tokens, { input: 11, output: 7, reasoning: 2, cache: { read: 3, write: 4 } })
  assert.equal(messages[1].content[1].state.content[0].text, "Completed")
  assert.ok(!JSON.stringify(sent).includes("Previously cleared output"))
})

test("reject malformed current user messages, assistant blocks and absent reply bodies before writing", async t => {
  let requests = 0
  t.mock.method(globalThis, "fetch", () => { requests++; throw new Error("unexpected request") })
  for (const query of [
    "UPDATE session_message SET data=json_remove(data,'$.text') WHERE type='user'",
    "UPDATE session_part SET data=json_remove(data,'$.text') WHERE type='text'",
    "UPDATE session_message SET data=json_remove(data,'$.model') WHERE type='assistant'",
  ]) {
    const databases = [fixture(t, v1), fixture(t, db => { v2(db); db.exec(query) })]
    await assert.rejects(transferWebHistory({ ...owner, mode: "copy", databases }), { code: "web_history_invalid_source" })
  }
  assert.equal(requests, 0)
})

test("a confirmed stopped source preserves historical partial replies and marks unfinished tools interrupted", async t => {
  const stoppedAtMs = 1_700_000_000_000
  const written = stoppedAtMs - 3_700_000
  const historical = fixture(t, db => {
    v1(db)
    db.prepare("UPDATE message SET time_updated=?, data=json_remove(data, '$.time.completed', '$.finish') WHERE id='msg_oldResponse'").run(written)
    db.exec("ALTER TABLE part ADD COLUMN time_updated INTEGER")
    db.prepare("INSERT INTO part VALUES (?,?,?,?,?)").run("prt_4", "msg_oldResponse", root, JSON.stringify({
      type: "tool", tool: "read", callID: "call_1", state: { status: "running", input: { path: "example" }, time: { start: written - 20 } },
    }), written + 20)
    db.prepare("INSERT INTO part VALUES (?,?,?,?,?)").run("prt_5", "msg_oldResponse", root, JSON.stringify({
      type: "tool", tool: "write", callID: "call_2", state: { status: "pending", raw: "{", input: {} },
    }), written + 30)
  })
  const current = fixture(t, db => {
    v2(db)
    db.exec("ALTER TABLE session_message ADD COLUMN time_updated INTEGER")
    db.prepare("UPDATE session_message SET time_updated=?, data=json_remove(data, '$.time.completed') WHERE type='assistant'").run(written)
    db.exec("ALTER TABLE session_v2 ADD COLUMN time_busy INTEGER DEFAULT 3200")
  })
  const databases = [historical, current]
  const inspect = { ...owner, databases, mode: "inspect" } as const
  await assert.rejects(transferWebHistory(inspect), { code: "web_history_busy" })
  await assert.rejects(transferWebHistory({ ...inspect, stoppedAtMs: written + 3_600_000 }), { code: "web_history_busy" })
  const receipt = await transferWebHistory({ ...inspect, stoppedAtMs })
  assert.equal(receipt.messages, 4)
  configure(t)
  const sent = []
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    const { digest, chat } = JSON.parse(init.body)
    sent.push(chat)
    return Response.json({ digest, imported: true })
  })
  await transferWebHistory({ ...owner, databases, stoppedAtMs: stoppedAtMs + 10, mode: "copy", expectedDigest: receipt.digest })
  const [legacy, modern] = sent
  const reply = legacy.messages[1]
  assert.equal(reply.time.completed, written + 30)
  assert.equal(reply.content[0].text, "I read this.")
  assert.deepEqual(reply.content[1].state.input, { path: "example" })
  for (const item of reply.content.slice(1)) {
    assert.equal(item.state.status, "error")
    assert.equal(item.state.error.type, "tool.interrupted")
  }
  for (const chat of sent) {
    assert.equal(chat.outcome, "interrupted")
    assert.equal(chat.messages[1].error.type, "aborted")
    assert.equal(chat.messages[1].finish, "error")
  }
  assert.equal(modern.time.idle, written)
  assert.equal(modern.messages[1].content[1].text, "second")
})

test("no last-write evidence or a recent part keeps an unfinished turn busy even on a stopped source", async t => {
  const stoppedAtMs = 1_700_000_000_000
  const missing = fixture(t, db => {
    v1(db)
    db.exec("UPDATE message SET time_updated=NULL, data=json_remove(data,'$.time.completed') WHERE id='msg_oldResponse'")
  })
  const recent = fixture(t, db => {
    v1(db)
    db.exec("UPDATE message SET data=json_remove(data,'$.time.completed') WHERE id='msg_oldResponse'; ALTER TABLE part ADD COLUMN time_updated INTEGER")
    db.prepare("UPDATE part SET time_updated=? WHERE id='prt_3'").run(stoppedAtMs - 500)
  })
  const active = fixture(t, db => {
    v1(db)
    db.prepare("UPDATE message SET time_updated=?, data=json_remove(data,'$.time.completed') WHERE id='msg_oldResponse'").run(stoppedAtMs - 500)
  })
  for (const path of [missing, recent, active]) {
    await assert.rejects(transferWebHistory({ ...owner, mode: "inspect", databases: [path], stoppedAtMs }), { code: "web_history_busy" })
  }
})

test("a previously aborted reply cannot clear an active session claim on an unstopped source", async t => {
  const current = fixture(t, db => {
    v2(db)
    db.exec(`
      UPDATE session_v2 SET parent_id = NULL;
      ALTER TABLE session_v2 ADD COLUMN time_busy INTEGER DEFAULT 3100;
      UPDATE session_message SET data=json_set(data, '$.error', json('{"type":"aborted","message":"Already stopped"}')) WHERE type='assistant';
    `)
  })
  await assert.rejects(transferWebHistory({ ...owner, mode: "inspect", databases: [current] }), { code: "web_history_busy" })
})

function upgraded(db: DatabaseSync) {
  v2(db)
  db.prepare("INSERT INTO session_v2 VALUES (?,NULL,?,1000,2500,NULL)").run(root, sensitive)
  const add = db.prepare("INSERT INTO session_message VALUES (?,?,?,?,?)")
  add.run("msg_oldPrompt", root, "user", 1, JSON.stringify({
    time: { created: 1100 }, text: "Read this",
    files: [{ name: "note.txt", uri: "media:" + hash, mime: "text/plain", source: { type: "inline" } }],
  }))
  add.run("msg_oldResponse", root, "assistant", 2, JSON.stringify({
    time: { created: 1400, completed: 2051 }, agent: "build", model: { ...model, variant: "default" },
    finish: "stop", content: [{ type: "text", text: "I read this." }],
  }))
  add.run("msg_notice", root, "system", 3, JSON.stringify({ time: { created: 2100 }, text: "The available tools have changed." }))
  add.run("msg_follow", root, "user", 4, JSON.stringify({ time: { created: 2400 }, text: "Keep going." }))
}

test("use the native projection only when it covers each legacy message and file in order", async t => {
  const legacy = fixture(t, v1)
  const current = fixture(t, upgraded)
  const inspect = { ...owner, mode: "inspect" } as const
  const only = await transferWebHistory({ ...inspect, databases: [current] })
  const both = await transferWebHistory({ ...inspect, databases: [legacy, current] })
  assert.deepEqual(both, { ...only, reconciled: 1 })
  assert.equal(both.messages, 6)
  for (const statement of [
    "DELETE FROM session_message WHERE id='msg_oldResponse'",
    "UPDATE session_message SET data=json_set(data,'$.content[0].text','different') WHERE id='msg_oldResponse'",
    "UPDATE session_message SET data=json_set(data,'$.files[0].name','other.txt') WHERE id='msg_oldPrompt'",
    "UPDATE session_message SET seq=10 WHERE id='msg_oldPrompt'",
  ]) {
    const changed = fixture(t, db => { upgraded(db); db.exec(statement) })
    await assert.rejects(transferWebHistory({ ...inspect, databases: [legacy, changed] }), { code: "web_history_source_conflict" })
  }
})

test("explicitly preserved divergent legacy branches remain distinct, linked, stable and private", async t => {
  const legacy = fixture(t, db => {
    v1(db)
    db.exec(`
      ALTER TABLE session ADD COLUMN revert TEXT;
      UPDATE session SET revert='{"messageID":"msg_oldPrompt"}';
      INSERT INTO session VALUES ('ses_child','ses_oldChat','Earlier child',3000,4000,NULL,NULL);
      INSERT INTO message VALUES ('msg_newPrompt','ses_child',3100,3100,'{"role":"user"}');
      INSERT INTO part VALUES ('prt_child','msg_newPrompt','ses_child','{"type":"text","text":"Earlier child text"}');
    `)
  })
  const current = fixture(t, upgraded)
  const options = { ...owner, divergentHistory: "preserve" } as const
  const databases = [legacy, current]
  const inspect = await transferWebHistory({ ...options, databases, mode: "inspect" })
  assert.equal(inspect.sessions, 4)
  assert.equal(inspect.messages, 9)
  assert.equal(inspect.legacyBranches, 2)
  assert.deepEqual(await transferWebHistory({ ...options, databases: [current, legacy, current], mode: "inspect" }), inspect)
  configure(t)
  const sent = []
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    const { digest, chat } = JSON.parse(init.body)
    sent.push(chat)
    return Response.json({ digest, imported: true })
  })
  await transferWebHistory({ ...options, databases, mode: "copy", expectedDigest: inspect.digest })
  const earlier = sent.find(chat => chat.title.endsWith(sensitive) && chat.id !== root)
  const earlierChild = sent.find(chat => chat.parentID === earlier.id)
  assert.ok(earlier.title.startsWith("Earlier Web copy"))
  assert.equal(earlier.revert.messageID, earlier.messages[0].id)
  assert.notEqual(earlier.messages[0].id, "msg_oldPrompt")
  assert.equal(earlierChild.messages[0].text, "Earlier child text")
  assert.ok(sent.indexOf(earlier) < sent.indexOf(earlierChild))
  assert.equal(new Set(sent.flatMap(chat => chat.messages.map(message => message.id))).size, 9)
  assert.equal(sent.find(chat => chat.id === root).messages[0].id, "msg_oldPrompt")
  assert.ok(!JSON.stringify(inspect).includes(sensitive))
  const differentLegacy = fixture(t, v1)
  await assert.rejects(transferWebHistory({ ...options, databases: [legacy, differentLegacy], mode: "inspect" }), { code: "web_history_source_conflict" })
})

test("a transitional session table retains current messages even when v1 tables are also present", async t => {
  const path = fixture(t, db => {
    v1(db)
    db.exec(`
      CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, data TEXT);
      INSERT INTO session VALUES ('ses_other',NULL,'Current only',3000,4000,NULL);
      INSERT INTO session_message VALUES ('msg_current','ses_other','user',0,'{"time":{"created":3300},"text":"Keep the current message."}');
    `)
  })
  const receipt = await transferWebHistory({ ...owner, mode: "inspect", databases: [path] })
  assert.equal(receipt.sessions, 2)
  assert.equal(receipt.messages, 3)
})

test("supplemental switches from a shared legacy session table survive native reconciliation exactly once", async t => {
  const legacy = fixture(t, db => {
    v1(db)
    db.exec(`
      CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, data TEXT);
      INSERT INTO session_message VALUES ('msg_agent','ses_oldChat','agent-switched',0,'{"time":{"created":1200},"agent":"plan"}');
      INSERT INTO session_message VALUES ('msg_model','ses_oldChat','model-switched',1,'{"time":{"created":1300},"model":{"id":"example","providerID":"local"}}');
    `)
  })
  const current = fixture(t, upgraded)
  const databases = [legacy, current]
  configure(t)
  const sent = []
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    const { digest, chat } = JSON.parse(init.body)
    sent.push(chat)
    return Response.json({ digest, imported: true })
  })
  const receipt = await transferWebHistory({ ...owner, mode: "copy", databases })
  assert.equal(receipt.messages, 8)
  assert.equal(receipt.reconciled, 1)
  assert.deepEqual(sent[0].messages.map(message => message.id), ["msg_oldPrompt", "msg_agent", "msg_model", "msg_oldResponse", "msg_notice", "msg_follow"])
})

test("unsafe original filenames remain in private metadata and the attachment has a safe download name", async t => {
  configure(t)
  const filename = "/old/computer/quarter:4.txt"
  const source = fixture(t, db => {
    v1(db)
    db.prepare("UPDATE part SET data=json_set(data,'$.filename',?) WHERE id='prt_2'").run(filename)
  })
  const sent = []
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    const { digest, chat } = JSON.parse(init.body)
    sent.push(chat)
    return Response.json({ digest, imported: true })
  })
  const receipt = await transferWebHistory({ ...owner, mode: "copy", databases: [source] })
  const message = sent[0].messages[0]
  assert.equal(message.metadata.openworkHistoryFileNames[0], filename)
  assert.match(message.files[0].name, /^[a-zA-Z0-9_-]+\.txt$/)
  assert.equal(message.files[0].data, bytes.toString("base64"))
  assert.ok(!JSON.stringify(receipt).includes(filename))
})

test("a legacy compaction keeps its summary message and reasoning alongside an existing native summary", async t => {
  const legacy = fixture(t, db => {
    v1(db)
    db.exec(`
      INSERT INTO message VALUES ('msg_compact','ses_oldChat',2090,2090,'{"role":"user"}');
      INSERT INTO message VALUES ('msg_summary','ses_oldChat',2091,2093,'{"role":"assistant","agent":"build","providerID":"local","modelID":"historical","summary":true,"parentID":"msg_compact","time":{"completed":2093}}');
      INSERT INTO part VALUES ('prt_4','msg_compact','ses_oldChat','{"type":"compaction","auto":true}');
      INSERT INTO part VALUES ('prt_5','msg_summary','ses_oldChat','{"type":"reasoning","text":"Earlier context.","time":{"start":2091,"end":2092}}');
      INSERT INTO part VALUES ('prt_6','msg_summary','ses_oldChat','{"type":"text","text":"Summary text."}');
    `)
  })
  const current = fixture(t, db => {
    upgraded(db)
    db.exec(`INSERT INTO session_message VALUES ('msg_compact','ses_oldChat','compaction',5,'{"status":"completed","reason":"auto","summary":"Summary text.","time":{"created":2090},"metadata":{"recent":"Native context"}}')`)
  })
  const sent = []
  configure(t)
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    const { digest, chat } = JSON.parse(init.body)
    sent.push(chat)
    return Response.json({ digest, imported: true })
  })
  const receipt = await transferWebHistory({ ...owner, mode: "copy", databases: [legacy, current] })
  assert.equal(receipt.messages, 7)
  assert.equal(receipt.reconciled, 1)
  const summary = sent[0].messages.find(message => message.type === "compaction")
  assert.equal(summary.metadata.recent, "Native context")
  assert.equal(summary.summary, "Summary text.")
  assert.equal(summary.metadata.openworkHistorySummary.id, "msg_summary")
  assert.equal(summary.metadata.openworkHistorySummary.content[0].text, "Earlier context.")
})

test("native diagnostics stay visible while alternate legacy error types and interrupted tool details stay private", async t => {
  const legacy = fixture(t, db => {
    v1(db)
    db.exec(`
      UPDATE message SET data=json_set(data,'$.error',json('{"name":"ProviderAuthError","data":{"message":"Connection stopped"}}')) WHERE id='msg_oldResponse';
      INSERT INTO part VALUES ('prt_tool','msg_oldResponse','ses_oldChat','{"type":"tool","callID":"call_recovered","tool":"read","state":{"status":"running","input":{},"time":{"start":1600}}}');
    `)
  })
  const current = fixture(t, db => {
    upgraded(db)
    db.exec(`UPDATE session_message SET data=json_set(data,'$.finish','error','$.error',json('{"type":"provider.auth","message":"Connection stopped"}'),
      '$.content[1]',json('{"type":"tool","name":"read","id":"call_recovered","time":{"created":1600},"state":{"status":"error","input":{},"error":{"type":"tool.interrupted","message":"Tool execution was interrupted before V2 migration"}}}'))
      WHERE id='msg_oldResponse'`)
  })
  const sent = []
  configure(t)
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    const { digest, chat } = JSON.parse(init.body)
    sent.push(chat)
    return Response.json({ digest, imported: true })
  })
  const receipt = await transferWebHistory({ ...owner, mode: "copy", databases: [legacy, current], stoppedAtMs: 1_700_000_000_000 })
  assert.equal(receipt.reconciled, 1)
  assert.equal(receipt.sessions, 2)
  const assistant = sent[0].messages[1]
  assert.equal(assistant.error.type, "provider.auth")
  assert.equal(assistant.content[1].state.error.message, "Tool execution was interrupted before V2 migration")
  const diagnostics = assistant.metadata.openworkHistoryDiagnostics
  assert.equal(diagnostics.error.type, "aborted")
  assert.equal(diagnostics.tools[0].time.completed, 2050)
  assert.equal(diagnostics.tools[0].error.message, "This tool was interrupted on the original computer.")
})

test("only generated synthetic context can reconcile under a different native ID when its source, position, time and text match", async t => {
  const legacy = fixture(t, db => {
    v1(db)
    db.exec(`INSERT INTO part VALUES ('prt_context','msg_oldPrompt','ses_oldChat','{"type":"text","synthetic":true,"text":"Attached context"}')`)
  })
  const current = (change = "") => fixture(t, db => {
    upgraded(db)
    db.exec(`UPDATE session_message SET seq=seq+1 WHERE session_id='ses_oldChat' AND seq>1;
      INSERT INTO session_message VALUES ('msg_nativeExtra','ses_oldChat','synthetic',2,'{"text":"Attached context","time":{"created":1100}}');` + change)
  })
  const databases = [legacy, current()]
  const receipt = await transferWebHistory({ ...owner, mode: "inspect", databases })
  assert.equal(receipt.reconciled, 1)
  assert.equal(receipt.sessions, 2)
  assert.equal(receipt.messages, 7)
  for (const change of [
    "UPDATE session_message SET data=json_set(data,'$.text','Different') WHERE type='synthetic'",
    "UPDATE session_message SET data=json_set(data,'$.time.created',1101) WHERE type='synthetic'",
    "UPDATE session_message SET seq=8 WHERE type='synthetic'",
    "UPDATE session_message SET id='msg_different' WHERE id='msg_oldPrompt'",
  ]) {
    await assert.rejects(transferWebHistory({ ...owner, mode: "inspect", databases: [legacy, current(change)] }), { code: "web_history_source_conflict" })
  }
})

test("Cloud copies linked side chats after their parent and keeps only the explicit link", async t => {
  configure(t)
  const database = fixture(t, db => {
    v2(db)
    db.exec(`
      ALTER TABLE session_v2 ADD COLUMN metadata TEXT;
      ALTER TABLE session_v2 ADD COLUMN fork_session_id TEXT;
      UPDATE session_v2 SET parent_id = NULL;
    `)
    db.prepare("INSERT INTO session_v2 (id,title,time_created,time_updated) VALUES (?,?,1,2)").run(root, "Main")
    db.prepare("UPDATE session_v2 SET metadata = ? WHERE id = ?").run(JSON.stringify({
      openworkSessionLink: { kind: "side", parentID: root, owned: true, unexpected: sensitive },
      unrelated: sensitive,
    }), child)
    db.exec(`
      INSERT INTO session_v2 (id,title,time_created,time_updated,metadata,fork_session_id)
        SELECT 'ses_fork','Fork',1,2,metadata,'ses_child' FROM session_v2 WHERE id='ses_child';
      INSERT INTO session_v2 (id,title,time_created,time_updated,metadata,parent_id)
        SELECT 'ses_agent','Agent',1,2,metadata,'ses_child' FROM session_v2 WHERE id='ses_child';
    `)
  })
  const sent = []
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    const body = JSON.parse(init.body)
    sent.push(body.chat)
    return Response.json({ digest: body.digest, imported: true })
  })
  const receipt = await transferWebHistory({ ...owner, mode: "copy", databases: [database] })
  assert.equal(receipt.verified, 4)
  assert.ok(sent.findIndex(item => item.id === root) < sent.findIndex(item => item.id === child))
  const side = sent.find(item => item.id === child)
  assert.equal(side.parentID, undefined)
  assert.deepEqual(side.metadata, { openworkSessionLink: { kind: "side", parentID: root, owned: true } })
  assert.equal(sent.find(item => item.id === "ses_fork").metadata, undefined)
  assert.equal(sent.find(item => item.id === "ses_agent").metadata, undefined)
  assert.equal(JSON.stringify(sent).includes(sensitive), false)
})

test("a missing side chat parent leaves the conversation available on its own", async t => {
  configure(t)
  const database = fixture(t, db => {
    v2(db)
    db.exec("ALTER TABLE session_v2 ADD COLUMN metadata TEXT")
    db.prepare("UPDATE session_v2 SET parent_id = NULL, metadata = ?").run(JSON.stringify({
      openworkSessionLink: { kind: "side", parentID: "ses_deleted", owned: true },
    }))
  })
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    const body = JSON.parse(init.body)
    assert.equal(body.chat.id, child)
    assert.equal(body.chat.metadata, undefined)
    assert.equal(body.chat.parentID, undefined)
    return Response.json({ digest: body.digest, imported: true })
  })
  const receipt = await transferWebHistory({ ...owner, mode: "copy", databases: [database] })
  assert.equal(receipt.imported, 1)
})
