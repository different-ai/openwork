import assert from "node:assert/strict"
import { randomBytes, randomUUID } from "node:crypto"
import { createServer } from "node:http"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { DatabaseSync } from "node:sqlite"
import { eq } from "@openwork-ee/den-db/drizzle"
import { ConfigObjectVersionTable, McpAppStorageTable } from "@openwork-ee/den-db/schema"
import { mcpAppResourceUri } from "@openwork/types/mcp-app"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import { bootDen, field, list, summary, text, type Call } from "./harness.js"

const files = new Map<string, Buffer>()
let rejectDatabase = false
let rejectManifest = false
let onDatabasePut: (() => Promise<void>) | undefined
const s3 = createServer(async (req, res) => {
  const url = new URL(req.url!, "http://127.0.0.1")
  if (!req.headers.authorization?.startsWith("AWS4-HMAC-SHA256 ") && !url.searchParams.has("X-Amz-Signature")) {
    return res.writeHead(403).end()
  }
  const key = decodeURIComponent(url.pathname)
  if (req.method === "PUT") {
    if (rejectDatabase && key.includes("/database.sqlite/")) return res.writeHead(503).end()
    if (rejectManifest && key.includes("/app.json/")) return res.writeHead(503).end()
    if (key.includes("/database.sqlite/")) await onDatabasePut?.()
    const source = req.headers["x-amz-copy-source"]
    if (typeof source === "string") {
      const bytes = files.get(decodeURIComponent(source))
      if (!bytes || req.headers["x-amz-copy-source-if-match"] !== '"test"') return res.writeHead(412).end()
      files.set(key, bytes)
      return res.end("<CopyObjectResult/>")
    }
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk)
    files.set(key, Buffer.concat(chunks))
    return res.end()
  }
  if (req.method === "DELETE") {
    files.delete(key)
    return res.writeHead(204).end()
  }
  const bytes = files.get(key)
  if (!bytes) return res.writeHead(404).end()
  res.writeHead(200, { "Content-Length": bytes.length, ETag: '"test"' })
  res.end(bytes)
})
await new Promise<void>(resolve => s3.listen(0, "127.0.0.1", resolve))
const address = s3.address()
if (!address || typeof address === "string") throw new Error("No fixture address")
const directory = await mkdtemp(join(tmpdir(), "personal-drive-"))
const chatToken = randomBytes(32).toString("hex")
const callback = "test-runner-drive-callback".repeat(2)
const workerd = process.env.OPENWORK_ARTIFACT_STORAGE_CELLD_URL
const storageToken = process.env.OPENWORK_ARTIFACT_STORAGE_CELLD_TOKEN
const den = await bootDen({ env: {
  DEN_DEPLOYMENT: "cloud", OPENWORK_CHAT_DEN_TOKEN: chatToken, DEN_HEADLESS_RUNNER_CALLBACK_TOKEN: callback,
  ...(workerd && storageToken ? {
    DEN_ARTIFACT_STORAGE_BACKEND: "workerd", DEN_ARTIFACT_STORAGE_WORKERD_URL: workerd, DEN_ARTIFACT_STORAGE_WORKERD_TOKEN: storageToken,
  } : { DEN_ARTIFACT_STORAGE_BACKEND: "local", DEN_ARTIFACT_STORAGE_LOCAL_DIR: directory }),
} })
after(async () => {
  s3.close()
  await den.close()
  await rm(directory, { recursive: true, force: true })
})
const { orgId, owner } = await den.createOrg(await den.signUp("Drive owner"), "Drive example")
const member = await den.newMember(owner, orgId, "Drive member")
const admin = den.as(owner, orgId)
const me = den.as(member, orgId)
const config = {
  endpoint: "http://127.0.0.1:" + address.port, revision: null, region: "us-east-1", pathStyle: true,
  prefix: "team", bucket: "test-drive", enabled: true, quotaBytes: 1024 ** 2, directUploads: true,
  accessKeyId: "fixture-access", secretAccessKey: "fixture-secret",
}
const expect = (res: Call, status = 200) => {
  assert.equal(res.status, status, summary(res))
  return res.body
}
const upload = (path: string, value: string, expectedVersion?: string) =>
  den.request(member.token, "PUT", "/v1/drive/files?" + new URLSearchParams({ path, ...(expectedVersion && { expectedVersion }) }), {
    orgId, rawBody: value, headers: { "content-type": "application/octet-stream" },
  })

test("Drive is opt-in, verifies the connection, keeps credentials private and enforces a member boundary", async () => {
  expect(await admin("GET", "/v1/org/drive"), 404)
  expect(await den.setFeature(orgId, "personalDrives", true))
  expect(await me("GET", "/v1/drive"), 404)
  expect(await me("PUT", "/v1/org/drive", config), 403)
  const saved = expect(await admin("PUT", "/v1/org/drive", config))
  assert.doesNotMatch(JSON.stringify(saved), /fixture-access|fixture-secret/)
  assert.equal(files.size, 0)
  expect(await admin("PUT", "/v1/org/drive", config), 409)
  expect(await me("POST", "/v1/drive/folders", { path: ".artifacts" }), 400)
  const folder = text(field(expect(await me("POST", "/v1/drive/folders", { path: "Notes" })), "id"), "folder")
  const first = text(field(expect(await upload("Notes/today.txt", "hello")), "id"), "id")
  assert.equal((await me("GET", "/v1/drive/files/" + first)).text, "hello")
  const outside = den.as(await den.signUp("Outside account"), orgId)
  expect(await outside("GET", "/v1/drive"), 404)
  expect(await outside("GET", "/v1/drive/files/" + first), 404)
  expect(await admin("GET", "/v1/drive/files/" + first), 404)
  expect(await admin("DELETE", "/v1/drive/files/" + first), 404)
  expect(await me("DELETE", "/v1/drive/files/" + folder), 409)
  assert.equal(field(expect(await admin("GET", "/v1/drive")), "usedBytes"), 0)
  assert.equal(field(expect(await me("GET", "/v1/drive")), "usedBytes"), 5)
  assert.equal(list(field(expect(await me("GET", "/v1/drive?path=Notes&q=TODAY")), "items")).length, 1)
  assert.equal(list(field(expect(await me("GET", "/v1/drive?q=TODAY")), "items")).length, 0)
  const versions = await Promise.all(["dog", "cat"].map(value => upload("Notes/today.txt", value, first)))
  assert.deepEqual(versions.map(v => v.status).sort(), [200, 409])
  expect(await me("DELETE", "/v1/drive/files/" + first), 404)
  assert.equal(field(expect(await me("GET", "/v1/drive")), "usedBytes"), 3)
  assert.ok([...files.keys()].every(key => key.startsWith("/test-drive/team/" + orgId + "/" + member.memberId + "/files/")))
})

test("canceling a direct upload releases the name and quota without removing the current version", async () => {
  const id = text(field(expect(await upload("draft.txt", "old")), "id"), "current file")
  const start = { path: "draft.txt", expectedVersion: id, sizeBytes: 90 }
  const pending = text(field(expect(await me("POST", "/v1/drive/uploads", start)), "id"), "upload")
  const url = "/v1/drive/uploads/" + pending
  expect(await admin("DELETE", url), 404)
  expect(await me("DELETE", "/v1/drive/uploads/" + id), 404)
  expect(await me("DELETE", url))
  assert.equal(field(expect(await me("GET", "/v1/drive")), "reservedBytes"), 0)
  expect(await me("POST", url + "/complete"), 404)
  assert.equal((await me("GET", "/v1/drive/files/" + id)).text, "old")
  expect(await upload("draft.txt", "retry", id))
})

test("two concurrent reservations cannot exceed quota and a signed URL cannot mutate a published file", async () => {
  const attempts = await Promise.all(["a", "b"].map(path => me("POST", "/v1/drive/uploads", { path, sizeBytes: 600000 })))
  assert.deepEqual(attempts.map(r => r.status).sort(), [200, 409])
  const pending = attempts.find(r => r.status === 200)!
  const url = new URL(text(field(pending.body, "url"), "URL"))
  assert.match(url.searchParams.get("X-Amz-SignedHeaders")!, /content-length/)
  assert.equal(field(expect(await me("GET", "/v1/drive")), "reservedBytes"), 600000)
  const id = text(field(pending.body, "id"), "id")
  const finish = "/v1/drive/uploads/" + id + "/complete"
  await fetch(url, { method: "PUT", body: "short" })
  expect(await me("POST", finish), 409)
  await fetch(url, { method: "PUT", body: "a".repeat(600000) })
  expect(await admin("POST", finish), 404)
  expect(await me("POST", finish))
  await fetch(url, { method: "PUT", body: "b".repeat(600000) })
  expect(await me("POST", finish))
  const read = await me("GET", "/v1/drive/files/" + id)
  assert.equal(read.text.slice(0, 3), "aaa")
  expect(await me("DELETE", "/v1/drive/files/" + id))
  const current = field(expect(await admin("GET", "/v1/org/drive")), "connection")
  const revision = text(field(current, "revision"), "revision")
  expect(await admin("PUT", "/v1/org/drive", { ...config, revision, prefix: "other" }), 409)
  expect(await admin("PUT", "/v1/org/drive", { ...config, revision, directUploads: false }))
  expect(await me("POST", "/v1/drive/uploads", { path: "file", sizeBytes: 1 }), 403)
  expect(await upload("proxy.txt", "proxied"))
})

test("MCP asks before listing or writing, cannot approve itself, reuse approval, or substitute bytes", async () => {
  const token = await den.mintMcpToken(member, orgId)
  const call = (body: Record<string, unknown>) => den.callMcpTool(token, "execute_capability", { name: "usePersonalDrive", body })
  const input = { action: "upload", path: "hello.txt", contentBase64: "YWJj" }
  const asked = await call(input)
  assert.equal(asked.isError, false, asked.text.slice(0, 512))
  const requestId = text(field(asked.body, "requestId"), "request id")
  const approvalUrl = new URL(text(field(asked.body, "approvalUrl"), "approval link"))
  assert.equal(approvalUrl.pathname, "/dashboard/drive")
  assert.equal(approvalUrl.searchParams.get("org"), orgId)
  assert.equal(approvalUrl.searchParams.get("request"), requestId)
  assert.equal(field(asked.body, "status"), "approval_required")
  assert.equal(field((await call({ ...input, requestId })).body, "status"), "approval_required")
  const approve = "/v1/drive/approvals/" + requestId
  expect(await admin("POST", approve, { allow: true }), 403)
  const { createInternalMcpPrincipalHeader } = await import("../../src/session.js")
  const internal = createInternalMcpPrincipalHeader({ userId: member.userId, organizationId: orgId })
  const auto = await den.request(null, "POST", approve, { headers: { "x-den-internal-mcp-principal": internal }, body: { allow: true } })
  assert.ok(auto.status === 401 || auto.status === 403)
  expect(await me("POST", approve, { allow: true }))
  assert.equal((await call({ ...input, requestId, contentBase64: "YXNk" })).isError, true)
  const used = await Promise.all([call({ ...input, requestId }), call({ ...input, requestId })])
  assert.deepEqual(used.map(r => r.isError).sort(), [false, true])
  const listRequest = await call({ action: "list", path: "" })
  assert.equal(field(listRequest.body, "items"), undefined)
  const listId = text(field(listRequest.body, "requestId"), "id")
  expect(await me("POST", "/v1/drive/approvals/" + listId, { allow: false }))
  assert.equal((await call({ action: "list", path: "", requestId: listId })).isError, true)
})

test("Drive grants follow a Workbot conversation across turns and stop at a different conversation or file version", async () => {
  const { bindEventTurn } = await import("../../src/mcp-events/context.js")
  const { mintHeadlessRunMcpToken } = await import("../../src/mcp/headless-run-token-mint.js")
  async function invoke(sessionId: string, requestId?: string) {
    const identity = { organizationId: orgId, userId: member.userId, memberId: member.memberId }
    const run = await mintHeadlessRunMcpToken(identity)
    await bindEventTurn({ ...identity, ...run, sessionId, model: "test" })
    return den.callMcpTool(run.token, "execute_capability", {
      name: "usePersonalDrive", body: { action: "download", path: "chat.txt", requestId },
    })
  }
  const fileId = text(field(expect(await upload("chat.txt", "abc")), "id"), "version")
  const request = async () => {
    const result = await invoke("chat-a")
    assert.equal(result.isError, false, result.text.slice(0, 300))
    const id = text(field(result.body, "requestId"), "id")
    expect(await me("POST", "/v1/drive/approvals/" + id, { allow: true }))
    return id
  }
  const accepted = await request()
  assert.equal((await invoke("chat-b", accepted)).isError, true)
  assert.equal(field((await invoke("chat-a", accepted)).body, "contentBase64"), "YWJj")
  const stale = await request()
  expect(await upload("chat.txt", "changed", fileId))
  assert.equal((await invoke("chat-a", stale)).isError, true)
})

test("a personal agent with OpenWork permissions still needs consent and can continue on the next turn", async () => {
  const { db } = await import("../../src/db.js")
  const { PersonalAgentConversationTable, PersonalAgentChatTurnTable } = await import("@openwork-ee/den-db/schema")
  const { mintHeadlessRunMcpToken } = await import("../../src/mcp/headless-run-token-mint.js")
  const { personalAgentChatTurnScope } = await import("../../src/mcp/workbot-turn-limits.js")
  expect(await den.setFeature(orgId, "personalAgents", true))
  const agent = expect(await me("POST", "/v1/personal-agents", {
    name: "Drive reader", brief: "Read files I choose.",
  }), 201)
  const id = text(field(agent, "agent", "id"), "agent")
  const chatId = createDenTypeId("personalAgentChat")
  const now = new Date()
  await db.insert(PersonalAgentConversationTable).values({
    id: chatId, organization_id: normalizeDenTypeId("organization", orgId), agent_id: normalizeDenTypeId("personalAgent", id),
    member_id: normalizeDenTypeId("member", member.memberId), created_at: now, updated_at: now,
  })
  async function invoke(requestId?: string) {
    const turnId = createDenTypeId("personalAgentChatTurn")
    await db.insert(PersonalAgentChatTurnTable).values({
      id: turnId, conversation_id: chatId, client_message_id: turnId, message: "List files", status: "running", created_at: now, updated_at: now,
    })
    const run = await mintHeadlessRunMcpToken({
      userId: member.userId, organizationId: orgId, scopes: [personalAgentChatTurnScope(turnId)],
    })
    const reply = await den.callMcpTool(run.token, "execute_capability", {
      name: "usePersonalDrive", body: { action: "list", path: "", requestId },
    }, {}, "/mcp/agent-chat")
    const { eq } = await import("@openwork-ee/den-db/drizzle")
    await db.update(PersonalAgentChatTurnTable).set({ status: "succeeded", finished_at: new Date() }).where(eq(PersonalAgentChatTurnTable.id, turnId))
    return reply
  }
  const blocked = await invoke()
  assert.equal(blocked.isError, true)
  assert.match(blocked.text, /OpenWork is off/)
  expect(await me("PATCH", "/v1/personal-agents/" + id, { toolPolicy: { connections: { openwork: "allow" }, tools: {} } }))
  const restricted = await invoke()
  assert.equal(field(restricted.body, "error"), "needs_approval")
  expect(await me("PATCH", "/v1/personal-agents/" + id, {
    toolPolicy: { connections: { openwork: "allow" }, tools: { openwork: { usePersonalDrive: "allow" } } },
  }))
  const ask = await invoke()
  assert.equal(ask.status, 200)
  assert.equal(ask.isError, false, ask.text.slice(0, 400))
  assert.equal(field(ask.body, "status"), "approval_required")
  const granted = text(field(ask.body, "requestId"), "id")
  expect(await me("POST", "/v1/drive/approvals/" + granted, { allow: true }))
  const result = await invoke(granted)
  assert.equal(result.isError, false, result.text.slice(0, 400))
  const items = list(field(result.body, "items"))
  assert.ok(items.length)
  assert.ok(items.every(item => item.kind === "file" || item.kind === "folder"))
})

test("Drive commits app and data together before success, and restores a lost runtime from the package", async () => {
  const token = await den.mintMcpToken(owner, orgId)
  const created = await den.callMcpTool(token, "create_app", {
    title: "Project tracker", textFallback: "Track projects", reactSource: "export default function View() { return <p>Projects</p> }",
    storage: { collections: [{ name: "projects", fields: [{ name: "name", type: "text" }] }] },
  })
  assert.equal(created.isError, false, created.text.slice(0, 300))
  const appId = text(field(created.structured, "app", "appId"), "app")
  const revisionId = text(field(created.structured, "app", "revisionId"), "revision")
  const rpc = async (method: string, params: Record<string, unknown>) => {
    const response = await den.request(token, "POST", "/mcp/agent/connections/" + appId, {
      headers: { accept: "application/json, text/event-stream" },
      body: { jsonrpc: "2.0", id: 1, method, params },
    })
    expect(response)
    const line = response.text.split("\n").find(entry => entry.startsWith("data:"))
    const body = line ? JSON.parse(line.slice(5)) : response.body
    assert.equal(field(body, "error"), undefined, response.text.slice(0, 160))
    return field(body, "result")
  }
  const saveProject = (name: string) => rpc("tools/call", { name: "storage_write",
    arguments: { collection: "projects", action: "insert", values: { name } } })
  const projects = () => rpc("tools/call", { name: "storage_read", arguments: { collection: "projects" } })
  const readProjects = async () => field(await projects(), "structuredContent", "total")
  const open = async (id: string) => list(field(await rpc("resources/read", { uri: mcpAppResourceUri(appId, id) }), "contents"))[0]?.text
  assert.equal(await readProjects(), 0)
  assert.equal(field(await saveProject("New project"), "structuredContent", "action"), "insert")
  const saved = [...files].filter(([key]) => key.includes("/.artifacts/" + appId + "/"))
  assert.ok(saved.find(([key]) => key.includes("/app.json/"))?.[1].includes("function View"))
  const bytes = saved.find(([key]) => key.includes("/database.sqlite/"))?.[1]
  assert.ok(bytes)
  const exported = join(directory, "snapshot.sqlite")
  await writeFile(exported, bytes)
  const snapshot = new DatabaseSync(exported, { readOnly: true })
  try {
    assert.equal(snapshot.prepare("PRAGMA integrity_check").get()?.integrity_check, "ok")
    assert.equal(snapshot.prepare("SELECT json_extract(data, '$.name') AS name FROM artifact_rows").get()?.name, "New project")
  } finally {
    snapshot.close()
  }
  const cards = list(field(expect(await admin("GET", "/v1/drive")), "items"))
  assert.equal(cards.length, 1)
  assert.equal(cards[0].kind, "artifact")
  assert.equal(cards[0].path, null)
  const preview = "/v1/drive/packages/" + cards[0].id + "/artifact"
  const artifact = expect(await admin("GET", preview))
  assert.equal(field(artifact, "text"), "Track projects")
  assert.deepEqual(field(artifact, "collections"), ["projects"])
  assert.equal(field(artifact, "databaseBytes"), bytes.length)
  assert.doesNotMatch(JSON.stringify(artifact), /function View|New project|<html|\.sqlite/)
  expect(await me("GET", preview), 404)
  const { rowAt } = await import("../../src/drives/files.js")
  const drive = { organizationId: normalizeDenTypeId("organization", orgId), memberId: normalizeDenTypeId("member", owner.memberId) }
  const ids = async () => Promise.all(["app.json", "database.sqlite"].map(async name =>
    (await rowAt(drive, ".artifacts/" + appId + "/" + name))?.id))
  const before = await ids()
  assert.ok(before.every(Boolean))
  rejectDatabase = true
  try {
    assert.equal(field(await saveProject("Second project"), "isError"), true)
  } finally { rejectDatabase = false }
  assert.deepEqual(await ids(), before)
  assert.equal(await readProjects(), 1)
  assert.equal(field(await saveProject("Second project"), "structuredContent", "action"), "insert")
  const after = await ids()
  assert.notEqual(after[0], before[0])
  assert.notEqual(after[1], before[1])
  assert.equal(field(expect(await admin("GET", preview)), "sync"), null)
  const { getMcpAppStorageBackend, setMcpAppStorageBackendForTests } = await import("../../src/mcp-app-storage/index.js")
  const backend = getMcpAppStorageBackend()
  assert.ok(backend)
  const catalog = async () => list(field(expect(await admin("GET", "/v1/mcp-apps")), "apps"))
    .find(item => item.connectionId === appId)?.resourceUri
  const ref = { organizationId: drive.organizationId, appId }
  const { db } = await import("../../src/db.js")
  const versionKey = eq(ConfigObjectVersionTable.id, normalizeDenTypeId("configObjectVersion", revisionId))
  const storageKey = eq(McpAppStorageTable.configObjectId, normalizeDenTypeId("configObject", appId))
  const queryCount = async () => backend.query(ref, { sql: "SELECT count(*) AS n FROM artifact_rows" })
  await backend.delete(ref)
  await db.delete(ConfigObjectVersionTable).where(versionKey)
  await db.delete(McpAppStorageTable).where(storageKey)
  assert.deepEqual(await queryCount(), { rows: [] })
  assert.match(text(await open(revisionId), "restored HTML"), /Projects/)
  if (workerd) {
    assert.deepEqual(await queryCount(), { rows: [{ n: 2 }] })
    const app = await rowAt(drive, ".artifacts/" + appId + "/app.json")
    assert.ok(app?.sha256 && backend.driveApp)
    const cached = await backend.driveApp(ref, app.sha256)
    assert.ok(cached)
    assert.deepEqual(Buffer.from(cached), files.get("/test-drive/" + app.objectKey))
  }
  const [restored] = await db.$primary.select().from(ConfigObjectVersionTable).where(versionKey)
  assert.match(restored.rawSourceText ?? "", /function View/)
  assert.equal(restored.normalizedPayloadJson?.title, "Project tracker")
  assert.equal((await db.$primary.select().from(McpAppStorageTable).where(storageKey))[0].rowCount, 2)
  assert.equal(await readProjects(), 2)
  assert.deepEqual(await ids(), after)
  const savedKey = (id: string | undefined) => text([...files.keys()].find(key => key.endsWith("/" + id)), "S3 key")
  const databaseKey = savedKey(after[1])
  const committed = files.get(databaseKey)!
  await backend.delete(ref)
  files.set(databaseKey, Buffer.alloc(committed.length))
  try {
    assert.equal(field(await projects(), "isError"), true)
    assert.equal(field(await saveProject("Lost project"), "isError"), true)
    assert.deepEqual(await ids(), after)
    assert.deepEqual(await queryCount(), { rows: [] })
  } finally { files.set(databaseKey, committed) }
  assert.equal(await readProjects(), 2)
  await db.update(ConfigObjectVersionTable).set({ normalizedPayloadJson: null, rawSourceText: null }).where(versionKey)
  const read = await den.callMcpTool(token, "read_app", { appId })
  assert.match(text(field(read.structured, "reactSource"), "recovered source"), /function View/)
  const updated = await den.callMcpTool(token, "update_app", {
    appId, expectedRevisionId: revisionId, title: "Project tracker", textFallback: "Track progress",
    reactSource: "export default function View() { return <p>Progress report</p> }",
  })
  assert.equal(updated.isError, false, updated.text.slice(0, 250))
  const later = text(field(updated.structured, "app", "revisionId"), "updated revision")
  const changed = await ids()
  assert.notEqual(changed[0], after[0])
  assert.equal(changed[1], after[1])
  await db.delete(ConfigObjectVersionTable).where(eq(ConfigObjectVersionTable.id, normalizeDenTypeId("configObjectVersion", later)))
  await backend.delete(ref)
  assert.equal(await catalog(), mcpAppResourceUri(appId, later))
  assert.match(text(await open(later), "updated HTML"), /Progress report/)
  assert.equal(await readProjects(), 2)

  const ready = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  onDatabasePut = async () => {
    onDatabasePut = undefined
    ready.resolve()
    await release.promise
  }
  const operate = backend.drive
  if (operate) setMcpAppStorageBackendForTests({
    ...backend,
    async drive(database, input) {
      if (input.action === "advance") throw new Error("Worker disconnected after Drive commit")
      return operate(database, input)
    },
  })
  const firstWrite = saveProject("Winning write")
  try {
    await Promise.race([ready.promise, firstWrite.then(() => assert.fail("The first writer never staged a database"))])
    const secondWrite = await saveProject("Overlapping write")
    assert.equal(field(secondWrite, "isError"), true)
    assert.equal(await readProjects(), 2)
    assert.deepEqual(await ids(), changed)
  } finally {
    onDatabasePut = undefined
    release.resolve()
    setMcpAppStorageBackendForTests(backend)
  }
  assert.equal(field(await firstWrite, "structuredContent", "action"), "insert")
  if (workerd) assert.deepEqual(await queryCount(), { rows: [{ n: 2 }] })
  assert.equal(await readProjects(), 3)
  if (workerd) assert.deepEqual(await queryCount(), { rows: [{ n: 3 }] })
  const complete = await ids()
  const stored = files.get(savedKey(complete[0]))!
  const manifest = JSON.parse(stored.toString())
  assert.equal(manifest.revisionId, later)
  assert.equal(manifest.database.rowCount, 3)
  assert.equal(field(expect(await admin("GET", "/v1/drive")), "reservedBytes"), 0)
  await backend.delete(ref)
  const appKey = savedKey(complete[0])
  files.set(appKey, Buffer.alloc(stored.length))
  try {
    const broken = await den.callMcpTool(token, "read_app", { appId })
    assert.equal(broken.isError, true)
    assert.doesNotMatch(broken.raw, /Progress report|function View|fixture-secret/)
    assert.deepEqual(await ids(), complete)
  } finally { files.set(appKey, stored) }
  assert.match(text(await open(later), "recovered app"), /Progress report/)
  assert.equal(await readProjects(), 3)
  const viewerToken = await den.mintMcpToken(member, orgId)
  const readShared = () => den.callMcpTool(viewerToken, "read_app_data", { appId, collection: "projects" })
  assert.equal((await readShared()).isError, true)
  const pluginId = text(field(created.structured, "app", "pluginId"), "plugin")
  expect(await admin("POST", "/v1/plugins/" + pluginId + "/access", { orgMembershipId: member.memberId, role: "viewer" }), 201)
  await backend.delete(ref)
  assert.equal(field((await readShared()).structured, "total"), 3)
  expect(await me("GET", preview), 404)

  expect(await den.setFeature(orgId, "personalDrives", false))
  try {
    const disabled = await den.callMcpTool(token, "read_app", { appId })
    assert.equal(disabled.isError, true)
    assert.doesNotMatch(disabled.raw, /Progress report|function View/)
  } finally { expect(await den.setFeature(orgId, "personalDrives", true)) }
  assert.equal(await readProjects(), 3)
  expect(await admin("POST", "/v1/config-objects/" + appId + "/delete"))
  assert.deepEqual(await ids(), [undefined, undefined])
  assert.equal(await catalog(), undefined)
  assert.equal((await readShared()).isError, true)
  assert.deepEqual(await queryCount(), { rows: [] })
  assert.ok(!JSON.stringify(expect(await me("GET", "/v1/drive"))).includes(appId))
  assert.doesNotMatch(await den.auditStorageText(), /fixture-secret|fixture-access|X-Amz-Signature/)
})

test("Drive-backed public links follow the saved app, including rejection and revocation", async () => {
  const token = await den.mintMcpToken(owner, orgId)
  const create = () => den.callMcpTool(token, "create_app", {
    title: "Simple report", textFallback: "Report", reactSource: "export default function View() { return <p>Simple report</p> }",
  })
  rejectManifest = true
  try {
    assert.equal((await create()).isError, true)
    const root = expect(await admin("GET", "/v1/drive"))
    assert.equal(field(root, "reservedBytes"), 0)
    assert.ok(!list(field(root, "items")).some(item => item.title === "Simple report"))
  } finally { rejectManifest = false }
  const created = await create()
  assert.equal(created.isError, false, created.text.slice(0, 200))
  const appId = text(field(created.structured, "app", "appId"), "new report")
  const revisionId = text(field(created.structured, "app", "revisionId"), "private revision")
  const path = "/v1/mcp-apps/" + appId + "/public-sharing"
  const { loadPublicMcpApp } = await import("../../src/mcp-apps.js")
  const publishedApp = () => loadPublicMcpApp({ appIdOrName: appId })
  assert.equal(await publishedApp(), null)
  rejectManifest = true
  try {
    expect(await admin("PUT", path, { public: true, expectedRevisionId: revisionId }), 503)
    assert.equal(await publishedApp(), null)
    assert.equal(field(expect(await admin("GET", path)), "revisionId"), revisionId)
  } finally { rejectManifest = false }
  const published = expect(await admin("PUT", path, { public: true, expectedRevisionId: revisionId }))
  const shared = text(field(published, "revisionId"), "public revision")
  assert.match(text((await publishedApp())?.html, "published HTML"), /Simple report/)
  const { db } = await import("../../src/db.js")
  await db.delete(ConfigObjectVersionTable).where(eq(ConfigObjectVersionTable.id, normalizeDenTypeId("configObjectVersion", shared)))
  assert.equal((await publishedApp())?.app.revisionId, shared)
  expect(await admin("PUT", path, { public: false, expectedRevisionId: shared }))
  assert.equal(await publishedApp(), null)
  assert.ok(![...files.keys()].some(key => key.includes("/.artifacts/" + appId + "/database.sqlite/")))
})

test("each page stays inside the selected folder and a same-size replacement fits a full Drive", async () => {
  const page = expect(await me("GET", "/v1/drive?limit=1"))
  const cursor = text(field(page, "nextCursor"), "next page")
  const next = expect(await me("GET", "/v1/drive?limit=1&cursor=" + cursor))
  assert.notEqual(list(field(page, "items"))[0].id, list(field(next, "items"))[0].id)
  assert.deepEqual(list(field(expect(await me("GET", "/v1/drive?path=Notes")), "items")).map(entry => entry.title), ["today.txt"])
  const current = Number(field(page, "usedBytes"))
  const size = 1024 ** 2 - current
  const first = text(field(expect(await upload("large", "a".repeat(size))), "id"), "file")
  const last = text(field(expect(await upload("large", "b".repeat(size), first)), "id"), "replacement")
  expect(await upload("overflow", "z"), 409)
  expect(await me("DELETE", "/v1/drive/files/" + last))
})

test("Workbot and each new agent get private, distinct file stores with authenticated transfers", async () => {
  const { runnerDrive } = await import("../../src/drives/runner.js")
  const caller = { organizationId: orgId, userId: member.userId, memberId: member.memberId }
  const folder = await runnerDrive(caller)
  assert.ok(folder)
  assert.equal(await runnerDrive(caller), folder)
  const key = "sessions/session-1/fl_" + "b".repeat(32)
  const send = (operation: string, token = callback, fileKey = key, body = "") => den.request(token, "POST",
    "/v1/headless/drive/" + folder + "?" + new URLSearchParams({ operation, key: fileKey }), {
      headers: { "content-type": "application/octet-stream", "x-drive-name": encodeURIComponent("Plan.pdf") }, rawBody: body,
    })
  expect(await send("read", member.token), 401)
  expect(await send("write", callback, "../file", "ab"), 400)
  expect(await send("write", callback, key, "report"), 204)
  assert.equal((await send("read")).text, "report")
  expect(await admin("GET", "/v1/drive/packages/" + folder), 404)
  const assets = list(field(expect(await me("GET", "/v1/drive/packages/" + folder)), "items"))
  assert.equal(assets[0].title, "Plan.pdf")
  const asset = text(assets[0].id, "asset")
  const url = "/v1/drive/packages/" + folder + "/files/" + asset
  expect(await admin("GET", url), 404)
  assert.equal((await me("GET", url)).text, "report")
  expect(await me("GET", "/v1/drive/files/" + asset), 404)
  expect(await me("DELETE", "/v1/drive/files/" + asset), 404)
  expect(await send("delete"), 204)
  expect(await send("read"), 204)
  expect(await den.setFeature(orgId, "personalAgents", true))
  const created = expect(await me("POST", "/v1/personal-agents", { name: "Project planner", brief: "Keep a project plan." }), 201)
  const agent = text(field(created, "agent", "id"), "agent")
  const item = list(field(expect(await me("GET", "/v1/drive")), "items")).find(row => row.resourceId === agent)
  assert.ok(item)
  assert.equal(item.kind, "agent")
  assert.notEqual(item.id, folder)
  assert.equal(item.id, await runnerDrive(caller, agent))
  assert.equal(JSON.stringify(expect(await admin("GET", "/v1/drive"))).includes(agent), false)
})

test("web workspace and cloud chat attachments keep the original across retries and block other members", async () => {
  const { webWorkspace, queueCloudFiles, syncCloudFiles } = await import("../../src/drives/workspaces.js")
  const caller = {
    organizationId: normalizeDenTypeId("organization", orgId), memberId: normalizeDenTypeId("member", member.memberId),
    userId: normalizeDenTypeId("user", member.userId),
  }
  const web = await webWorkspace(caller, "wkr_sample", "Notebook")
  assert.ok(web)
  assert.equal((await webWorkspace(caller, "wkr_sample", "Notebook"))?.id, web.id)
  const input = {
    sessionId: "ses_example", messageId: "msg_test",
    files: [{ name: "notes.txt", mime: "text/plain", data: "YWJj" }],
  }
  await Promise.all([queueCloudFiles(caller, input), queueCloudFiles(caller, input)])
  let reads = 0
  const read = async (scope: { userId: string }, path: string) => {
    assert.equal(scope.userId, member.userId)
    assert.equal(path, "/files/ses_example/msg_test/0")
    reads++
    return new Response("abc")
  }
  await syncCloudFiles(read)
  await queueCloudFiles(caller, input)
  await syncCloudFiles(read)
  assert.equal(reads, 1)
  const listing = list(field(expect(await me("GET", "/v1/drive")), "items"))
  const cloud = listing.find(entry => entry.resourceId === "cloud-chats")
  assert.ok(cloud)
  assert.equal(cloud.sizeBytes, 3)
  const assets = "/v1/drive/packages/" + cloud.id
  const [file] = list(field(expect(await me("GET", assets)), "items"))
  assert.equal(file.title, "notes.txt")
  assert.equal(file.path, null)
  assert.equal((await me("GET", assets + "/files/" + file.id)).text, "abc")
  expect(await admin("GET", assets + "/files/" + file.id), 404)
  expect(await me("GET", "/v1/drive/packages/" + web.id + "/files/" + file.id), 404)
})

test("web workspace imports remain scoped, skip dot files and reject a changed source or destination", async () => {
  const { webWorkspace } = await import("../../src/drives/workspaces.js")
  const { workspaceFiles, saveWorkspaceFile } = await import("../../src/drives/web-files.js")
  const caller = {
    organizationId: normalizeDenTypeId("organization", orgId), memberId: normalizeDenTypeId("member", member.memberId),
    userId: normalizeDenTypeId("user", member.userId),
  }
  const web = await webWorkspace(caller, "wkr_web", "My computer")
  assert.ok(web)
  const url = "/v1/drive/packages/" + web.id
  expect(await admin("GET", url + "/workspace"), 404)
  const path = "Reports/notes.txt"
  let version = 42
  let alter = false
  let closed = 0
  let activeId = "ws_chat"
  const connect = async () => ({
    async request(route: string, method?: string) {
      if (route === "/workspaces") return Response.json({ activeId, items: [
        { id: "ws_chat", chatHome: true }, { id: "ws_notes" }, { id: "ws_other" },
      ] })
      if (route === "/workspace/ws_notes/files/sessions" && method === "POST") return Response.json({ session: { id: "fs_1" } })
      if (route.startsWith("/files/sessions/fs_1/catalog/snapshot")) {
        return Response.json({ items: [path, ".env", "Reports/.private/key", "../outside", "z.csv"].map(path =>
          ({ path, kind: "file", size: 3, mtimeMs: version })), truncated: false })
      }
      if (route === "/files/sessions/fs_1" && method === "DELETE") { closed++; return Response.json({ ok: true }) }
      assert.equal(new URL(route, "https://example.test").searchParams.get("path"), path)
      if (route.includes("/files/stat?")) return Response.json({ kind: "file", size: 3, updatedAt: version })
      assert.ok(route.startsWith("/workspace/ws_notes/files/raw?"))
      if (alter) version++
      return new Response("abc")
    },
  })
  const listing = await workspaceFiles(caller, web.id, { limit: 1 }, connect)
  assert.equal(closed, 1)
  assert.equal(listing.workspaceId, "ws_notes")
  assert.deepEqual(listing.items.map(item => item.path), [path])
  assert.ok(listing.nextCursor)
  const more = await workspaceFiles(caller, web.id, { cursor: listing.nextCursor, limit: 1 }, connect)
  assert.deepEqual(more.items.map(item => item.path), ["z.csv"])
  assert.equal(more.nextCursor, null)
  const filtered = await workspaceFiles(caller, web.id, { q: "CSV" }, connect)
  assert.deepEqual(filtered.items.map(item => item.path), ["z.csv"])
  await assert.rejects(workspaceFiles(caller, web.id, { cursor: listing.nextCursor, q: "CSV" }, connect), /changed/)
  assert.equal(closed, 4)
  const source = { ...listing.items[0], workspaceId: listing.workspaceId }
  await assert.rejects(saveWorkspaceFile(caller, web.id, { ...source, path: "../foo" }, connect), /shorter name/)
  await assert.rejects(saveWorkspaceFile(caller, web.id, { ...source, workspaceId: "ws_other" }, connect), /changed/)
  activeId = "ws_other"
  await assert.rejects(saveWorkspaceFile(caller, web.id, source, connect), /changed/)
  activeId = "ws_notes"
  alter = true
  await assert.rejects(saveWorkspaceFile(caller, web.id, source, connect), /changed/)
  alter = false
  const latest = { ...source, mtimeMs: version }
  await saveWorkspaceFile(caller, web.id, latest, connect)
  await assert.rejects(saveWorkspaceFile(caller, web.id, latest, connect), /changed|progress/)
  const [saved] = list(field(expect(await me("GET", url)), "items"))
  assert.equal(saved.title, path)
  assert.equal((await me("GET", url + "/files/" + saved.id)).text, "abc")
  const current = await workspaceFiles(caller, web.id, {}, connect)
  assert.equal(current.items[0].expectedVersion, saved.id)
  await saveWorkspaceFile(caller, web.id, { ...current.items[0], workspaceId: current.workspaceId }, connect)
  expect(await me("GET", url + "/files/" + saved.id), 404)
  const [latestFile] = list(field(expect(await me("GET", url)), "items"))
  expect(await admin("DELETE", url + "/workspace/" + latestFile.id), 404)
  expect(await me("DELETE", url + "/workspace/" + latestFile.id))
  assert.equal(list(field(expect(await me("GET", url)), "items")).length, 0)
})

test("Cloud chat requires a current, single-use approval for the member and saved file version", async () => {
  expect(await den.setFeature(orgId, "cloudChats", true))
  expect(await den.asPlatformAdmin("PUT", "/v1/admin/organizations/" + orgId + "/openwork-web-access",
    { enabled: true, reason: "Cloud Drive access fixture" }))
  expect(await admin("POST", "/v1/members/" + member.memberId + "/openwork-web", { enabled: true }))
  const chat = async (body?: unknown, supportsDrive = true) => {
    const response = await den.app.request("/v1/internal/cloud-chats/agent/" + (body ? "call" : "manifest"), {
      method: body ? "POST" : "GET",
      headers: {
        authorization: "Bearer " + chatToken, "x-openwork-chat-owner": orgId + ":" + member.userId,
        ...(supportsDrive && { "x-openwork-chat-drive": "1" }), ...(body && { "content-type": "application/json" }),
      },
      body: JSON.stringify(body),
    })
    return { status: response.status, body: await response.json() }
  }
  const name = "use_personal_drive"
  const hasTool = async (supported = true) => {
    const response = await chat(undefined, supported)
    assert.equal(response.status, 200)
    return list(field(response.body, "tools")).some(t => t.name === name)
  }
  assert.equal(await hasTool(false), false)
  assert.equal(await hasTool(), true)
  const scope = () => ({
    name, agent: "build", idempotencyKey: randomBytes(32).toString("hex"),
    approval: { requestId: "per_" + randomUUID(), approvedAt: new Date().toISOString() },
  })
  async function run(args: Record<string, unknown>) {
    const result = await chat({ ...scope(), arguments: args })
    assert.equal(result.status, 200)
    assert.equal(field(result.body, "isError"), undefined, JSON.stringify(result.body).slice(0, 120))
    return JSON.parse(text(field(result.body, "text"), "Drive tool response")) as unknown
  }
  const path = "Notes/cloud.txt"
  const args = { action: "upload", path, content: "one record" }
  const request = { ...scope(), arguments: args }
  assert.equal((await chat(request, false)).status, 403)
  assert.equal((await chat({ ...request, approval: undefined })).status, 403)
  assert.equal((await chat({ ...request, agent: "plan" })).status, 403)
  assert.equal((await chat({ ...request, approval: { ...request.approval, approvedAt: new Date(Date.now() - 700_000).toISOString() } })).status, 403)
  const raced = await Promise.all([chat(request), chat(request)])
  assert.deepEqual(raced.map(r => r.status).sort(), [200, 403])
  assert.equal((await chat({ ...request, idempotencyKey: scope().idempotencyKey, arguments: { ...args, path: "other" } })).status, 403)
  assert.equal((await chat({ ...request, approval: scope().approval })).status, 403)
  const listing = await run({ action: "list", path: "Notes" })
  const saved = list(field(listing, "items")).find(item => item.path === path)
  assert.ok(saved)
  const read = { action: "download", path, expectedVersion: saved.id }
  assert.equal(field(await run(read), "content"), args.content)
  expect(await admin("GET", "/v1/drive/files/" + saved.id), 404)
  const changed = await run({ ...args, content: "second record", expectedVersion: saved.id })
  const stale = await chat({ ...scope(), arguments: read })
  assert.equal(stale.status, 403)
  assert.doesNotMatch(JSON.stringify(stale.body), /second record/)
  const hidden = await chat({ ...scope(), arguments: { action: "list", path: ".artifacts" } })
  assert.equal(hidden.status, 400)
  const binary = Buffer.from([255, 0, 1]).toString("base64")
  const binaryFile = await run({ action: "upload", path: "Notes/binary", contentBase64: binary })
  const version = text(field(binaryFile, "item", "id"), "binary version")
  assert.equal(field(await run({ action: "download", path: "Notes/binary", expectedVersion: version }), "contentBase64"), binary)
  assert.equal((await chat({ ...scope(), arguments: { ...args, content: "x".repeat(32_769) } })).status, 400)
  expect(await me("DELETE", "/v1/drive/files/" + version))
  expect(await me("DELETE", "/v1/drive/files/" + text(field(changed, "item", "id"), "updated version")))
  expect(await den.setFeature(orgId, "personalDrives", false))
  try {
    assert.equal(await hasTool(), false)
    assert.equal((await chat({ ...scope(), arguments: { action: "list", path: "" } })).status, 403)
  } finally {
    expect(await den.setFeature(orgId, "personalDrives", true))
  }
})

test("turning drives off prevents reads and writes without deleting existing data", async () => {
  const item = list(field(expect(await me("GET", "/v1/drive")), "items")).find(entry => entry.title === "hello.txt")
  assert.ok(item)
  const get = () => me("GET", "/v1/drive/files/" + item.id)
  const change = async (enabled: boolean) => {
    const current = field(expect(await admin("GET", "/v1/org/drive")), "connection")
    const revision = text(field(current, "revision"), "revision")
    expect(await admin("PUT", "/v1/org/drive", { ...config, revision, enabled, accessKeyId: undefined, secretAccessKey: undefined }))
  }
  await change(false)
  expect(await get(), 404)
  expect(await upload("other.txt", "d"), 404)
  await change(true)
  assert.equal((await get()).text, "abc")
  expect(await den.setFeature(orgId, "personalDrives", false))
  expect(await get(), 404)
  expect(await admin("GET", "/v1/org/drive"), 404)
})
