import assert from "node:assert/strict"
import { createServer } from "node:http"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import { bootDen, field, list, summary, text, type Call } from "./harness.js"

const files = new Map<string, Buffer>()
const s3 = createServer(async (req, res) => {
  const url = new URL(req.url!, "http://127.0.0.1")
  if (!req.headers.authorization?.startsWith("AWS4-HMAC-SHA256 ") && !url.searchParams.has("X-Amz-Signature")) {
    return res.writeHead(403).end()
  }
  const key = decodeURIComponent(url.pathname)
  if (req.method === "PUT") {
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
const callback = "test-runner-drive-callback".repeat(2)
const den = await bootDen({ env: { DEN_DEPLOYMENT: "cloud", DEN_ARTIFACT_STORAGE_BACKEND: "local", DEN_ARTIFACT_STORAGE_LOCAL_DIR: directory, DEN_HEADLESS_RUNNER_CALLBACK_TOKEN: callback } })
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
  expect(await admin("GET", "/v1/drive/files/" + first), 404)
  expect(await admin("DELETE", "/v1/drive/files/" + first), 404)
  expect(await me("DELETE", "/v1/drive/files/" + folder), 409)
  assert.equal(field(expect(await admin("GET", "/v1/drive")), "usedBytes"), 0)
  assert.equal(field(expect(await me("GET", "/v1/drive")), "usedBytes"), 5)
  const versions = await Promise.all(["dog", "cat"].map(value => upload("Notes/today.txt", value, first)))
  assert.deepEqual(versions.map(v => v.status).sort(), [200, 409])
  expect(await me("DELETE", "/v1/drive/files/" + first), 404)
  assert.equal(field(expect(await me("GET", "/v1/drive")), "usedBytes"), 3)
  assert.ok([...files.keys()].every(key => key.startsWith("/test-drive/team/" + orgId + "/" + member.memberId + "/files/")))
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

test("creating an artifact persists source and the live storage database in one private package", async () => {
  const token = await den.mintMcpToken(owner, orgId)
  const created = await den.callMcpTool(token, "create_app", {
    title: "Project tracker", textFallback: "Track projects", reactSource: "export default function View() { return <p>Projects</p> }",
    storage: { collections: [{ name: "projects", fields: [{ name: "name", type: "text" }] }] },
  })
  assert.equal(created.isError, false, created.text.slice(0, 300))
  const appId = text(field(created.structured, "app", "appId"), "app")
  const reply = await den.request(token, "POST", "/mcp/agent/connections/" + appId, {
    headers: { accept: "application/json, text/event-stream" },
    body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "storage_write",
      arguments: { collection: "projects", action: "insert", values: { name: "New project" } } } },
  })
  assert.equal(reply.status, 200)
  const { syncArtifacts } = await import("../../src/drives/artifacts.js")
  await syncArtifacts()
  const saved = [...files].filter(([key]) => key.includes("/.artifacts/" + appId + "/"))
  assert.ok(saved.find(([key]) => key.includes("/app.json/"))?.[1].includes("function View"))
  assert.ok(saved.find(([key]) => key.includes("/database.sqlite/"))?.[1].includes("New project"))
  const cards = list(field(expect(await admin("GET", "/v1/drive")), "items"))
  assert.equal(cards.length, 1)
  assert.equal(cards[0].kind, "artifact")
  assert.equal(cards[0].path, null)
  assert.ok(!JSON.stringify(expect(await me("GET", "/v1/drive"))).includes(appId))
  assert.doesNotMatch(await den.auditStorageText(), /fixture-secret|fixture-access|X-Amz-Signature/)
})
