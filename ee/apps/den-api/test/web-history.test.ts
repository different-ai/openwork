import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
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
  const env = { OPENWORK_CHAT_CELL_URL: "http://127.0.0.1:17777", OPENWORK_CHAT_CELL_TOKEN: "example-only", OPENWORK_CHAT_MODEL_ID: "local-test" }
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
    const file = { type: "file", filename: "another.txt", mime: "text/plain", url: "data:text/plain;base64," + large.toString("base64") }
    db.prepare("INSERT INTO part VALUES (?,?,?,?)").run("prt_4", "msg_oldPrompt", root, JSON.stringify(file))
  })
  const input = { ...owner, databases: [database, fixture(t, v2)] }
  const inspect = await transferWebHistory({ ...input, mode: "inspect" })
  const headers = { authorization: "Bearer example-only", "x-openwork-chat-owner": "org_example:usr_one", "content-type": "application/json" }
  const member = { ...headers, "x-openwork-chat-surface": "member" }
  const get = async (path: string, auth = member) => {
    const response = await fetch(host.url + path, { headers: auth })
    assert.equal(response.status, 200, path)
    return response.json()
  }
  const path = `/api/session/${root}`
  assert.equal((await fetch(host.url + "/internal/history", { method: "POST", body: "{}" })).status, 401)
  for (const route of ["/internal/history", "/api/experimental/session/import"]) {
    assert.equal((await fetch(host.url + route, { headers: member, method: "POST", body: "{}" })).status, 404)
  }
  const request = { ...input, expectedDigest: inspect.digest }
  const receipt = await transferWebHistory({ ...request, mode: "copy" })
  assert.deepEqual(receipt, { ...inspect, verified: 2, imported: 2 })
  await host.restart()
  assert.deepEqual(await transferWebHistory({ ...request, mode: "verify" }), { ...inspect, verified: 2 })
  assert.deepEqual(await transferWebHistory({ ...request, mode: "copy" }), { ...inspect, verified: 2 })
  assert.equal((await get("/api/session")).data.length, 1)
  const { data: info } = await get(path)
  assert.equal(info.title, sensitive)
  assert.equal(info.time.updated, 2100)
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
})
