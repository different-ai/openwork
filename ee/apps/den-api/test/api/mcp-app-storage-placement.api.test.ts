import assert from "node:assert/strict"
import { execFileSync, spawn, type ChildProcess } from "node:child_process"
import { randomBytes } from "node:crypto"
import { once } from "node:events"
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { test } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { MCP_APP_STORAGE_SCHEMA } from "../../src/mcp-app-storage/backend.js"
import { createLocalStorageBackend } from "../../src/mcp-app-storage/local-backend.js"
import { bootDen, field, list, text } from "./harness.js"

const api = resolve(import.meta.dirname, "../..")
const project = resolve(api, "../artifact-storage-cell")
const real = Boolean(process.env.CELLD_BIN && process.env.WORKERD_BIN)

async function stop(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return
  const closed = once(child, "close")
  child.kill("SIGTERM")
  await closed
}

async function host(resources: AsyncDisposableStack, directory: string, kind: "celld" | "workerd") {
  const port = kind === "celld" ? 18730 : 18731
  const origin = `http://127.0.0.1:${port}`
  const token = randomBytes(32).toString("hex")
  const transferToken = randomBytes(32).toString("hex")
  const dir = join(directory, kind)
  await mkdir(dir)
  const local = createLocalStorageBackend({ directory: dir, schema: MCP_APP_STORAGE_SCHEMA })
  if (real) {
    const env = { ...process.env, ARTIFACT_STORAGE_TOKEN: token, ARTIFACT_STORAGE_TOKEN_FILE: "", CELL_TRANSFER_TOKEN: transferToken, CELLD_ESBUILD: join(project, "node_modules/.bin/esbuild") }
    const args = ["dev", dir, "--host", "127.0.0.1", "--port", String(port), "--logs"]
    let binary = join(project, "node_modules/.bin/cell-host")
    if (kind === "celld") {
      binary = text(process.env.CELLD_BIN, "celld binary")
      await cp(join(project, "src"), join(dir, "src"), { recursive: true })
      await cp(join(project, "wrangler.jsonc"), join(dir, "wrangler.jsonc"))
      await symlink(join(project, "node_modules"), join(dir, "node_modules"))
      await writeFile(join(dir, ".dev.vars"), `ARTIFACT_STORAGE_TOKEN=${token}\nCELL_TRANSFER_TOKEN=${transferToken}\n`, { mode: 0o600 })
      args.push("--no-watch")
    } else {
      execFileSync(process.execPath, [join(project, "scripts/workerd-bundle.mjs"), dir], { cwd: project, env, stdio: "ignore" })
    }
    const child = spawn(binary, args, { cwd: dir, env, stdio: "ignore" })
    resources.defer(() => stop(child))
    await once(child, "spawn")
    let healthy = false
    for (let n = 0; n < 200 && child.exitCode === null; n++) {
      if ((await fetch(`${origin}/health`).catch(() => null))?.ok) { healthy = true; break }
      await delay(100)
    }
    assert.ok(healthy, `local ${kind} did not start`)
  }
  const calls: string[] = []
  let fault: "timeout" | "5xx" | null = null
  let nextDelete: ((path: string) => Promise<void>) | undefined
  const server = createServer(async (req, res) => {
    try {
      const path = req.url ?? ""
      calls.push(`${req.method} ${path}`)
      if (req.method === "DELETE" && nextDelete) {
        const gate = nextDelete
        nextDelete = undefined
        await gate(path)
      }
      if (fault === "timeout") return
      if (fault === "5xx") { res.writeHead(503).end(); return }
      if (req.headers.authorization !== `Bearer ${token}`) { res.writeHead(401).end(); return }
      const body: Buffer[] = []
      for await (const chunk of req) body.push(chunk)
      const json = Buffer.concat(body).toString()
      if (real) {
        const answer = await fetch(new URL(path, origin), { method: req.method, body: json || undefined, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" } })
        res.writeHead(answer.status, { "content-type": answer.headers.get("content-type") ?? "application/json" }).end(Buffer.from(await answer.arrayBuffer()))
        return
      }
      const match = /^\/v1\/databases\/(org_[a-z0-9]{26})\/(cob_[a-z0-9]{26})(?:\/(query|write))?$/u.exec(path)
      if (!match) { res.writeHead(404).end(); return }
      const [, organizationId, appId, action] = match
      const ref = { organizationId, appId }
      if (req.method === "DELETE" && !action) { await local.delete(ref); res.writeHead(204).end(); return }
      if (req.method !== "POST" || !action) { res.writeHead(405).end(); return }
      const input = JSON.parse(json)
      assert.deepEqual(input.schema, MCP_APP_STORAGE_SCHEMA)
      const result = action === "query" ? await local.query(ref, input.statement) : await local.write(ref, input.statements)
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(result))
    } catch { res.writeHead(500).end() }
  })
  async function listen() {
    server.listen(port + 2, "127.0.0.1")
    await once(server, "listening")
  }
  async function disconnect() {
    if (!server.listening) return
    const closed = once(server, "close")
    server.close(); server.closeAllConnections(); await closed
  }
  await listen()
  resources.defer(disconnect)
  return {
    origin, transferToken, token, url: `http://127.0.0.1:${port + 2}`, calls, listen, disconnect,
    fail(mode: typeof fault) { fault = mode },
    pauseNextDelete() {
      const arrived = Promise.withResolvers<string>(), resume = Promise.withResolvers<void>()
      nextDelete = (path) => { arrived.resolve(path); return resume.promise }
      return { path: arrived.promise, resume: resume.resolve }
    },
  }
}

// bootDen owns the disposable database. A separate process serves product requests so a restart
// reloads all Den modules and environment without dropping that database or either host.
async function serveDen(env: NodeJS.ProcessEnv) {
  const child = spawn(process.execPath, ["--conditions=development", "--import", "tsx", "--input-type=module", "-e", `
    import { serve } from '@hono/node-server'; import app from './src/app.ts';
    serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 18734 }, () => process.send('ready'));
  `], { cwd: api, env, stdio: ["ignore", "ignore", "ignore", "ipc"] })
  try {
    await Promise.race([once(child, "message"), once(child, "exit").then(() => { throw new Error("Den exited before serving") })])
    return child
  } catch (error) { await stop(child); throw error }
}

test(`artifact host binding across rollout, restore, outages and restart (${real ? "real hosts" : "SQLite stand-ins"})`, { timeout: 240_000 }, async (t) => {
  const resources = new AsyncDisposableStack()
  t.after(() => resources.disposeAsync())
  const dir = await mkdtemp(join(tmpdir(), "artifact-placement-"))
  resources.defer(() => rm(dir, { recursive: true, force: true }))
  const hosts = { celld: await host(resources, dir, "celld"), workerd: await host(resources, dir, "workerd") }
  type Kind = keyof typeof hosts
  const initialSince = "2026-01-15T04:00:00.100-08:00"
  let since = initialSince
  const settings = { TZ: "America/Los_Angeles", DEN_ARTIFACT_STORAGE_WORKERD_SINCE: initialSince, DEN_DEPLOYMENT: "cloud", DEN_ARTIFACT_STORAGE_BACKEND: "celld", DEN_ARTIFACT_STORAGE_CELL_URL: hosts.celld.url, DEN_ARTIFACT_STORAGE_CELL_TOKEN: hosts.celld.token,
    DEN_ARTIFACT_STORAGE_WORKERD_URL: hosts.workerd.url, DEN_ARTIFACT_STORAGE_WORKERD_TOKEN: hosts.workerd.token }
  const den = await bootDen({ env: settings })
  resources.defer(() => den.close())
  const { readMcpAppStorageRecord } = await import("../../src/mcp-app-storage/registry.js")
  const { retryMcpAppStorageDeletes } = await import("../../src/mcp-app-storage/lifecycle.js")
  let server = await serveDen(process.env)
  resources.defer(() => stop(server))
  async function restart(secondary = true) {
    await stop(server)
    const env: NodeJS.ProcessEnv = { ...process.env, DEN_ARTIFACT_STORAGE_WORKERD_SINCE: since }
    if (!secondary) { delete env.DEN_ARTIFACT_STORAGE_WORKERD_URL; delete env.DEN_ARTIFACT_STORAGE_WORKERD_TOKEN; delete env.DEN_ARTIFACT_STORAGE_WORKERD_SINCE }
    server = await serveDen(env)
  }
  const main = await den.createOrg(await den.signUp("Placement owner"), "Placement workspace")
  const other = await den.createOrg(await den.signUp("Other owner"), "Other workspace")
  const peer = await den.newMember(main.owner, main.orgId, "Placement peer")
  for (const org of [main, other]) assert.equal((await den.setFeature(org.orgId, "artifactStorage", true)).status, 200)
  const enable = async (on: boolean) => assert.equal((await den.setFeature(main.orgId, "workerdCellHost", on)).status, 200)
  const kill = async (killed: boolean) => assert.equal((await den.asPlatformAdmin("PUT", "/v1/admin/features/workerdCellHost", { killed })).status, 200)
  const primaryToken = await den.mintMcpToken(main.owner, main.orgId)
  const otherToken = await den.mintMcpToken(other.owner, other.orgId)
  const peerToken = await den.mintMcpToken(peer, main.orgId)
  let next = 0
  async function create(org = main) {
    const token = org === main ? primaryToken : otherToken
    const answer = await den.callMcpTool(token, "create_app", { title: `Placement ${++next}`, textFallback: "Items", reactSource: "export default function View(){return <p>Items</p>}", storage: { collections: [{ name: "items", fields: [{ name: "title", type: "text" }] }] } })
    assert.equal(answer.isError, false, answer.text)
    return { appId: text(field(answer.structured, "app", "appId"), "appId"), plugin: text(field(answer.structured, "app", "pluginId"), "plugin"), organizationId: org.orgId, token, owner: org.owner }
  }
  type Artifact = Awaited<ReturnType<typeof create>>
  const route = (a: Artifact, suffix = "") => fetch(`http://127.0.0.1:18734/v1/mcp-apps/${a.appId}/storage${suffix}`, { headers: { authorization: `Bearer ${a.owner.token}`, "x-openwork-org-id": a.organizationId } })
  async function tool(a: Artifact, name: string, args: Record<string, unknown>, token = a.token) {
    const response = await fetch("http://127.0.0.1:18734/mcp/agent", { method: "POST", headers: { authorization: `Bearer ${token}`, accept: "application/json, text/event-stream", "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { collection: "items", appId: a.appId, ...args } } }) })
    assert.equal(response.status, 200)
    const raw = await response.text(), line = raw.split("\n").find((s) => s.startsWith("data:"))
    const result = JSON.parse(line ? line.slice(5) : raw).result
    return result.isError ? JSON.parse(result.content[0].text) : result.structuredContent
  }
  const write = (a: Artifact, title: string, token = a.token) => tool(a, "write_app_data", { action: "insert", values: { title } }, token)
  const read = (a: Artifact, token = a.token) => tool(a, "read_app_data", {}, token)
  const calls = (kind: Kind, a: Artifact) => hosts[kind].calls.filter((call) => call.includes(`/${a.organizationId}/${a.appId}`))
  const opposite = (kind: Kind) => kind === "celld" ? "workerd" : "celld"
  async function bound(a: Artifact, kind: Kind) {
    assert.equal((await readMcpAppStorageRecord(a))?.backend, kind)
    assert.ok(calls(kind, a).some((call) => call.endsWith("/write")))
    assert.deepEqual(calls(opposite(kind), a), [])
  }
  async function insert(a: Artifact, kind: Kind, title = "saved", token = a.token) {
    assert.equal((await write(a, title, token)).row?.values?.title, title)
    await bound(a, kind)
  }
  async function saved(a: Artifact, kind: Kind, expected: string[], token = a.token) {
    const result = await read(a, token)
    assert.deepEqual(list(result.rows).map((r) => field(r, "values", "title")).sort(), [...expected].sort())
    const summary = await route(a)
    assert.equal(summary.status, 200)
    assert.deepEqual((await summary.json()).collections, [{ name: "items", rows: expected.length }])
    const csv = await route(a, "/export?format=csv&collection=items")
    assert.equal(csv.status, 200)
    const csvText = await csv.text()
    for (const title of expected) assert.ok(csvText.includes(`,${title},`))
    const file = await route(a, "/export?format=sqlite")
    assert.equal(file.status, 200)
    const bytes = Buffer.from(await file.arrayBuffer())
    assert.equal(bytes.toString("ascii", 0, 15), "SQLite format 3")
    for (const title of expected) assert.ok(bytes.includes(Buffer.from(JSON.stringify({ title }))))
    await bound(a, kind)
  }
  const lifecycle = async (a: Artifact, action: "delete" | "restore") => assert.equal((await den.as(a.owner, a.organizationId)("POST", `/v1/config-objects/${a.appId}/${action}`)).status, 200)
  const error = (answer: { error: string }) => assert.equal(answer.error, "storage_failed")

  await enable(true)
  const before = await create(), sameSecond = await create(), nextSecond = await create(), legacy = await create()
  const boundary = Math.floor(Date.now() / 1000) + 1
  since = new Date((boundary - 8 * 3600) * 1000 + 100).toISOString().replace("Z", "-08:00")
  const { client } = await import("../../src/db.js")
  if (!("getConnection" in client)) throw new Error("local MySQL required")
  for (const [a, epoch] of [[sameSecond, boundary + 0.999], [nextSecond, boundary + 1]] as const) {
    await client.execute("UPDATE config_object SET created_at=FROM_UNIXTIME(?) WHERE id=?", [epoch, a.appId])
  }
  await restart()
  await insert(before, "celld")
  await insert(sameSecond, "celld")
  await insert(nextSecond, "workerd")
  await kill(true); await kill(false)
  await insert(legacy, "celld")
  await delay(Math.max(0, (boundary + 1) * 1000 - Date.now()))
  const secondary = await create(), primary = await create(other)
  assert.equal((await read(secondary)).total, 0)
  for (const args of [{ action: "update", id: "missing", values: { title: "no" } }, { action: "delete", id: "missing" }]) assert.equal((await tool(secondary, "write_app_data", args)).error, "row_not_found")
  assert.equal((await (await route(secondary)).json()).updatedAt, null)
  for (const format of ["sqlite", "csv&collection=items"]) assert.equal((await route(secondary, `/export?format=${format}`)).status, 404)
  assert.equal(await readMcpAppStorageRecord(secondary), null)
  for (const kind of ["celld", "workerd"] as const) assert.deepEqual(calls(kind, secondary), [])
  assert.equal((await den.as(main.owner, main.orgId)("POST", `/v1/plugins/${secondary.plugin}/access`, { orgMembershipId: peer.memberId, role: "viewer" })).status, 201)
  assert.equal((await den.asPlatformAdmin("PUT", `/v1/admin/organizations/${main.orgId}/members/${peer.memberId}/capabilities`, { capabilities: { workerdCellHost: false } })).status, 200)
  await insert(secondary, "workerd", "peer", peerToken)
  await insert(primary, "celld")
  const betweenCutoffs = await create()
  assert.equal(await readMcpAppStorageRecord(betweenCutoffs), null)
  since = new Date().toISOString()
  await restart()
  await insert(betweenCutoffs, "celld")
  await saved(secondary, "workerd", ["peer"], peerToken)
  await saved(primary, "celld", ["saved"])
  await enable(false)
  await saved(secondary, "workerd", ["peer"], peerToken)
  await insert(secondary, "workerd", "owner")
  await enable(true); await kill(true)
  const killed = await create()
  await insert(killed, "celld")
  await saved(secondary, "workerd", ["peer", "owner"])
  await restart()
  await saved(primary, "celld", ["saved"])
  await saved(secondary, "workerd", ["peer", "owner"], peerToken)
  await kill(false)
  await hosts.workerd.disconnect()
  try { error(await read(secondary)) } finally { await hosts.workerd.listen() }
  for (const mode of ["5xx", "timeout"] as const) {
    hosts.workerd.fail(mode)
    try { error(await read(secondary)) } finally { hosts.workerd.fail(null) }
    await bound(secondary, "workerd")
  }
  const retried = await create()
  hosts.workerd.fail("5xx")
  try { error(await write(retried, "failed")) } finally { hosts.workerd.fail(null) }
  await bound(retried, "workerd")
  await enable(false)
  await insert(retried, "workerd", "retry")
  await restart(false); await enable(true)
  error(await read(secondary)); error(await write(secondary, "must not land"))
  for (const suffix of ["", "/export?format=sqlite", "/export?format=csv&collection=items"]) assert.equal((await route(secondary, suffix)).status, 503)
  await bound(secondary, "workerd")
  const noHost = await create(); await insert(noHost, "celld")
  await restart(); await saved(secondary, "workerd", ["peer", "owner"])

  for (const [a, kind] of [[killed, "celld"], [secondary, "workerd"]] as const) {
    hosts[kind].fail("5xx")
    try { await lifecycle(a, "delete") } finally { hosts[kind].fail(null) }
    assert.ok((await readMcpAppStorageRecord(a))?.deletedAt)
    assert.deepEqual(await retryMcpAppStorageDeletes(), { deleted: 1, failed: 0 })
    assert.equal(calls(kind, a).filter((c) => c.startsWith("DELETE ")).length, 2)
    const row = await readMcpAppStorageRecord(a)
    assert.deepEqual([row?.backend, row?.deletedAt, row?.rowCount, row?.sizeBytes], [kind, null, 0, 0])
    await enable(kind === "celld"); await restart(); await lifecycle(a, "restore")
    assert.equal((await read(a)).total, 0)
    assert.equal((await (await route(a)).json()).updatedAt, null)
    for (const format of ["sqlite", "csv&collection=items"]) assert.equal((await route(a, `/export?format=${format}`)).status, 404)
    await insert(a, kind, "restored")
    // The old address remains the same host. A no-op write exercises its HTTP contract without replaying anyone's data.
    const late = await fetch(`${hosts[kind].url}/v1/databases/${a.organizationId}/${a.appId}/write`, { method: "POST", headers: { authorization: `Bearer ${hosts[kind].token}` }, body: JSON.stringify({ schema: MCP_APP_STORAGE_SCHEMA, statements: [] }) })
    assert.equal(late.status, 200)
    assert.deepEqual((await late.json()).changes, [])
    await saved(a, kind, ["restored"])
  }
  for (let n = 0; n < 6; n++) {
    await enable(n % 2 === 0)
    const a = await create()
    const [one, , two] = await Promise.all([write(a, "first"), enable(n % 2 !== 0), write(a, "second")])
    assert.equal(one.action, "insert"); assert.equal(two.action, "insert")
    const row = await readMcpAppStorageRecord(a)
    assert.ok(row?.backend === "celld" || row?.backend === "workerd")
    await saved(a, row.backend, ["first", "second"])
  }
  await enable(true)
  const orgDelete = await create(), deletingClaim = await create(); await insert(orgDelete, "workerd")
  hosts.workerd.fail("5xx")
  const gate = hosts.celld.pauseNextDelete()
  const deleting = den.as(main.owner, main.orgId)("DELETE", "/v1/org")
  try {
    const pending = text((await gate.path).split("/").at(-1), "pending artifact")
    assert.deepEqual(await write(deletingClaim, "too late"), { error: "storage_failed", message: "This organization is being removed and cannot save new artifact data." })
    assert.equal(await readMcpAppStorageRecord(deletingClaim), null)
    assert.deepEqual([calls("celld", deletingClaim), calls("workerd", deletingClaim)], [[], []])
    const concurrent = await retryMcpAppStorageDeletes()
    assert.ok(concurrent.deleted > 0 && concurrent.failed > 0)
    assert.equal(await readMcpAppStorageRecord({ organizationId: main.orgId, appId: pending }), null, "a retry during org deletion forgets, even before the org row is gone")
  } finally { gate.resume() }
  try { assert.equal((await deleting).status, 200) } finally { hosts.workerd.fail(null) }
  assert.equal(await readMcpAppStorageRecord(killed), null)
  assert.ok((await readMcpAppStorageRecord(orgDelete))?.deletedAt)
  const result = await retryMcpAppStorageDeletes()
  assert.equal(result.failed, 0); assert.ok(result.deleted >= 1)
  assert.equal(await readMcpAppStorageRecord(orgDelete), null)
  assert.ok(calls("workerd", orgDelete).some((call) => call.startsWith("DELETE ")))
  assert.deepEqual(calls("celld", orgDelete), [])
  await saved(primary, "celld", ["saved"])
  if (real) {
    const { advanceArtifactMigration } = await import("../../src/mcp-app-storage/migration.js")
    const { migrationHosts } = await import("../../src/mcp-app-storage/migration-hosts.js")
    const drivers = migrationHosts({ url: hosts.celld.origin, token: hosts.celld.transferToken },
      { url: hosts.workerd.origin, token: hosts.workerd.transferToken })
    const queued = await create(other)
    await insert(queued, "celld", "waiting")
    await den.setFeature(other.orgId, "workerdCellHost", true)
    const worker = spawn(process.execPath, ["--conditions=development", "--import", "tsx", "--input-type=module", "-e", `
      import { once } from 'node:events'
      import { advanceArtifactMigration } from './src/mcp-app-storage/migration.ts'
      import { migrationHosts } from './src/mcp-app-storage/migration-hosts.ts'
      const drivers = migrationHosts(
        { url: process.env.FIXTURE_SOURCE, token: process.env.FIXTURE_SOURCE_TRANSFER },
        { url: process.env.FIXTURE_TARGET, token: process.env.FIXTURE_TARGET_TRANSFER },
      )
      await advanceArtifactMigration({ ...drivers, async copy(move) {
        const digest = await drivers.copy(move)
        process.send(move.appId)
        await once(process, 'disconnect')
        return digest
      } })
    `], { cwd: api, env: { ...process.env, FIXTURE_SOURCE: hosts.celld.origin, FIXTURE_SOURCE_TRANSFER: hosts.celld.transferToken,
      FIXTURE_TARGET: hosts.workerd.origin, FIXTURE_TARGET_TRANSFER: hosts.workerd.transferToken }, stdio: ["ignore", "ignore", "inherit", "ipc"] })
    const exited = once(worker, "exit")
    try {
      const [staged] = await Promise.race([once(worker, "message"), exited.then(() => { throw new Error("Worker exited before staging") })])
      assert.equal(staged, primary.appId)
      assert.equal(await advanceArtifactMigration(drivers), false)
      assert.equal((await write(primary, "late")).error, "artifact_migrating")
      assert.equal((await read(primary)).total, 1)
      await den.setFeature(other.orgId, "workerdCellHost", false)
    } finally {
      worker.kill("SIGKILL")
      await exited
    }
    assert.equal((await readMcpAppStorageRecord(primary))?.migrationState, "copying")
    // Expire the abandoned lease in this disposable database so recovery can run immediately.
    await client.execute("UPDATE mcp_app_storage SET migration_next_at=CURRENT_TIMESTAMP(3) WHERE config_object_id=? AND migration_state='copying'", [primary.appId])
    assert.equal(await advanceArtifactMigration(drivers), true)
    assert.equal(await advanceArtifactMigration(drivers), true)
    assert.equal(await advanceArtifactMigration(drivers), false)
    assert.equal((await readMcpAppStorageRecord(primary))?.migrationState, "migrated")
    assert.equal((await write(primary, "new on workerd")).row.values.title, "new on workerd")
    assert.equal((await read(primary)).total, 2)
    assert.equal((await readMcpAppStorageRecord(queued))?.backend, "celld")
    await den.setFeature(other.orgId, "workerdCellHost", true)
    assert.equal(await advanceArtifactMigration(drivers), true)
    assert.equal(await advanceArtifactMigration(drivers), true)
    assert.equal((await readMcpAppStorageRecord(queued))?.migrationState, "migrated")
    assert.equal((await readMcpAppStorageRecord(primary))?.migrationAttempts, 1)
  }

})
