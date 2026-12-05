import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import { createServer, request as forward } from "node:http"
import { join } from "node:path"
import { readdir, writeFile } from "node:fs/promises"
import { bigFile, note, path, withConversations, type Chat, type RunnerApi } from "./runner-conversation-fixture.js"
import { pass, until, withFleet } from "./runner-fleet-fixture.js"

const owners = ["fixture/member-a", "fixture/member-b"]
const primary = { owner: owners[0], id: "hs_move_main" }
const sessionCell = { owner: owners[0], id: `hs_c_${"2".repeat(32)}` }
const reports = { owner: owners[1], id: "hs_move_reports" }
const other = { owner: owners[1], id: "hs_move_notes" }
const ownerless = { id: "hs_move_thread" }, pending = { id: "hs_move_pending" }
const chats = [primary, sessionCell, reports, other, ownerless]

async function reference(api: RunnerApi, base: string, subset: Chat[], people: string[]) {
  const sessions = await Promise.all(subset.map(async c => ({
    view: await api.json(base, path(c), c.owner),
    turns: await api.history(base, c),
    files: await api.json(base, path(c) + "/files", c.owner),
    conversation: await api.json(base, path(c) + "/export", c.owner),
  })))
  return { sessions, lists: await Promise.all(people.map(owner => api.list(base, owner))) }
}
async function slack(api: RunnerApi, url: string) {
  const { createSlackRunner } = await import("../../den-api/src/slack-assistant/headless.ts")
  const adapter = createSlackRunner({ userId: "fixture-user", organizationId: "fixture-org" }, { config: { url, token: api.token }, fetch, mintToken: async () => ({ token: "test-mcp-token" }), maxTokenTtlMs: 60_000 })
  const opened = await adapter.create({ title: "Moved fleet thread" })
  assert.ok(opened.ok)
  const sessionId = opened.sessionId, messageId = "adapter_turn"
  const sent = await adapter.send({ sessionId, messageId, prompt: "answer this thread" })
  assert.ok(sent.ok && sent.accepted)
  await until("Slack adapter answer", async () => {
    const read = await adapter.read({ sessionId, messageId })
    assert.ok(read.ok && !read.snapshot.terminalError)
    if (read.snapshot.status !== "idle") return false
    assert.equal(read.snapshot.finalAssistantText, "Done.")
    return true
  })
  await adapter.stop({ sessionId, messageId })
  const missing = await adapter.read({ sessionId: `hs_${"0".repeat(32)}`, messageId })
  assert.ok(!missing.ok && missing.error === "unknown_session")
}

async function interruptCopy<T>(dest: string, id: string, kill: () => Promise<void>, run: (url: string) => Promise<T>) {
  let sent = 0, killed: Promise<void> | undefined
  const proxy = createServer((req, res) => {
    const upstream = forward(new URL(req.url ?? "/", dest), { method: req.method, headers: { ...req.headers, host: new URL(dest).host } }, r => {
      res.writeHead(r.statusCode ?? 502, r.headers); r.pipe(res)
    })
    upstream.on("error", () => res.destroy())
    if (req.method === "PUT" && req.url === `/cell-transfer/v1/cells/${id}/import`) {
      req.once("data", (chunk: Buffer) => {
        sent = Math.min(128, chunk.length)
        req.pause()
        upstream.write(chunk.subarray(0, sent), () => { killed = kill(); void killed.then(() => upstream.destroy()) })
      })
    } else req.pipe(upstream)
  })
  await new Promise<void>((resolve, reject) => { proxy.once("error", reject); proxy.listen(0, "127.0.0.1", resolve) })
  const addr = proxy.address()
  assert.ok(addr && typeof addr === "object")
  try {
    const result = await run(`http://127.0.0.1:${addr.port}`)
    assert.ok(killed && sent > 0, "killed destination during PUT")
    await killed
    return { result, sent }
  } finally { proxy.closeAllConnections(); await new Promise<void>(resolve => proxy.close(() => resolve())) }
}

await withFleet(18820, true, f => withConversations(async api => {
  const oldToken = randomBytes(32).toString("hex"), newToken = randomBytes(32).toString("hex")
  f.env.CELLD_TRANSFER = oldToken
  f.env.WORKERD_TRANSFER = newToken
  const vars = { ...api.vars, CELL_TRANSFER_TOKEN: newToken }
  const celldVars = { ...api.vars, CELL_TRANSFER_TOKEN: oldToken }
  await f.build(celldVars)
  const source = await f.local("celld", 18821)
  const devModelKey = "local-model-dev", clusterModelKey = "local-model-cluster"
  await f.build({ ...vars, HEADLESS_MODEL_API_KEY: devModelKey })
  const dev = await f.local("workerd", 18822)
  await f.build({ ...vars, HEADLESS_MODEL_API_KEY: clusterModelKey })
  await f.deploy()
  const node = await f.node(18823), peer = await f.node(18824)
  const targets = [{ kind: "dev", url: dev.url, read: dev.url }, { kind: "cluster", url: node.url, read: peer.url }]
  const idsFor = async (name: string, ids: string[]) => {
    const file = join(f.root, `${name}.txt`)
    await writeFile(file, ids.join("\n") + "\n")
    return file
  }
  const celldOrigins = new Set([source.url])
  const tokenName = (url: string) => celldOrigins.has(url) ? "CELLD_TRANSFER" : "WORKERD_TRANSFER"
  const transfer = (cmd: "copy" | "verify", from: string, to: string, file: string, ...flags: string[]) => f.transfer(cmd, "--from", from, "--from-token-env", tokenName(from), "--to", to, "--to-token-env", tokenName(to), "--ids-file", file, ...flags)
  const manifest = async (url: string, id: string) => {
    const r = await fetch(`${url}/cell-transfer/v1/cells/${id}/manifest`, { headers: { authorization: `Bearer ${f.env[tokenName(url)]}` }, signal: AbortSignal.timeout(15_000) })
    return (await api.checked(r, 200)).json()
  }
  for (const c of [primary, sessionCell, other, ownerless, pending]) await api.create(source.url, c, c === sessionCell ? { memoryScope: "owner" } : {})
  for (const c of [primary, sessionCell, other, ownerless]) await api.turn(source.url, c, "first", c === sessionCell ? "first" : "[memory]")
  assert.equal(await api.memory(source.url, sessionCell), note)
  const sealed = await api.sealed(f, source.url, reports)
  const status = await api.json(source.url, "/v1/files/status")
  assert.equal(status.enabled, true)
  const referenceData = await reference(api, source.url, chats, owners)
  const names = [...owners.map(o => `owner:${o}`), ...[sessionCell, ownerless, pending].map(c => `session:${c.id}`), "service"]
  const ids = await f.ids(names), selected = Object.values(ids).sort()
  const disk = (await readdir(join(f.bundle, ".celld/dev/runtime"), { withFileTypes: true })).filter(e => e.isDirectory() && e.name.startsWith("HeadlessCell:")).map(e => e.name.slice("HeadlessCell:".length)).sort()
  assert.deepEqual(disk, selected)
  const celldLookup = await api.checked(await api.request(source.url, "/v1/cells/ids", undefined, "POST", { names }), 200)
  assert.deepEqual((await celldLookup.json()).ids, ids)
  const all = await idsFor("all", selected)
  pass(`inventory: ${selected.length} cell-host IDs exactly match celld dev cell directories (cell list takes a fleet bucket)`)
  const stepId = ids[`session:${pending.id}`]
  await api.send(source.url, pending, "pending_step", "[pending]")
  let deadline = 0
  await until("committed step with a future retry alarm", async () => {
    if (api.pending.at(-1) !== 3) return false
    const m = await manifest(source.url, stepId)
    deadline = m.alarm ?? 0
    return deadline > Date.now() + 12_000 && m.tables.some((t: {name: string; rows: number}) => t.name === "step_schedule" && t.rows === 1)
  })
  const pendingBefore = await api.json(source.url, path(pending))
  assert.equal(pendingBefore.status, "busy")
  const manifests = await Promise.all(selected.map(id => manifest(source.url, id)))
  const firstAlarm = Math.min(...manifests.flatMap(m => m.alarm === null ? [] : [m.alarm]))
  assert.ok(firstAlarm > Date.now(), "all source alarms are either absent or in the future")
  pass(`source: 2 owners, ${chats.length + 1} conversations, ${sealed.ids.length} paged report turns including ${bigFile.length}-byte tool output, shared note and busy step with ${deadline - Date.now()}ms to deadline`)

  const copies = await Promise.allSettled(targets.map(async target => {
    const dry = await transfer("copy", source.url, target.url, all, "--dry-run")
    assert.equal(dry.failures, 0, JSON.stringify(dry))
    assert.equal(dry.cells, selected.length)
    if (target.kind === "cluster") assert.deepEqual(await f.cells(), [])
    else assert.deepEqual((await readdir(dev.data, { recursive: true })).filter(s => /[a-f\d]{64}\.sqlite/.test(s)), [])
    pass(`${target.kind} dry-run: no destination cells; ${JSON.stringify(dry)}`)
    const start = Date.now()
    const copy = await transfer("copy", source.url, target.url, all)
    const ms = Date.now() - start
    assert.deepEqual(copy, dry)
    const verify = await transfer("verify", source.url, target.url, all)
    assert.deepEqual(verify, copy)
    pass(`${target.kind} copy and verify: ${JSON.stringify(verify)}; ${ms}ms, ${(ms / 1000 / copy.cells).toFixed(3)}s/cell`)
  }))
  await source.stop()
  for (const result of copies) if (result.status === "rejected") throw result.reason
  assert.ok(Date.now() < firstAlarm, "source stopped before the earliest deadline across all cells")
  pass(`source fenced: no app writes during transfer, celld stopped ${firstAlarm - Date.now()}ms before the earliest alarm across ${selected.length} cells`)
  await until("both imported alarms to call the model", () => [devModelKey, clusterModelKey].every(key => api.pendingCompletions.has(`Bearer ${key}`)), 75_000)
  assert.deepEqual(api.pending, [0, 1, 2, 3, 4, 4])
  for (const target of targets) {
    const base = target.read
    await api.complete(base, pending, "pending_step")
    const completed = await api.json(base, path(pending))
    assert.deepEqual(completed.messages.slice(0, pendingBefore.messages.length), pendingBefore.messages)
    assert.equal(completed.finalAssistantText, "Done.")
    const lookup = await api.checked(await api.request(base, "/v1/cells/ids", undefined, "POST", { names }), 200)
    assert.deepEqual((await lookup.json()).ids, ids)
    assert.deepEqual(await reference(api, base, chats, owners), referenceData)
    assert.deepEqual(await api.json(base, "/v1/files/status"), status)
    assert.equal(await api.memory(base, sessionCell), note)
    await sealed.verify(base)
    await api.turn(base, primary, "after_move")
    await slack(api, base)
    pass(`${target.kind} API: ${chats.length} unchanged snapshots/exports/file lists/histories, 2 owner lists, ${selected.length} IDs; pending turn finished without a request, new turn and Slack round trip completed`)
  }

  const personIds = [ids[`owner:${owners[0]}`], ids[`session:${sessionCell.id}`]]
  const person = await idsFor("person", personIds)
  const freshBundle = join(f.root, "return")
  await f.build(celldVars, freshBundle)
  const fresh = await f.local("celld", 18825, freshBundle)
  celldOrigins.add(fresh.url)
  const conflict = { owner: owners[0], id: "hs_local_only" }
  await api.create(fresh.url, conflict)
  const one = await idsFor("owner", personIds.slice(0, 1))
  const collision = await transfer("copy", peer.url, fresh.url, one)
  assert.equal(collision.failures, 1)
  assert.equal(collision.errors[0].id, personIds[0])
  assert.match(collision.errors[0].message, /cell_not_empty/)
  assert.equal((await api.json(fresh.url, path(conflict), conflict.owner)).session.id, conflict.id)
  pass(`collision: 1 different destination conversation preserved; ${collision.errors[0].message}`)
  const expected = await reference(api, peer.url, [primary, sessionCell], [owners[0]])
  const drainAlarms = async (origins: string[], ids: string[]) => until("all selected cells to have no alarm", async () => {
    const manifests = await Promise.all(origins.flatMap(url => ids.map(id => manifest(url, id))))
    return manifests.every(m => m.alarm === null)
  })
  await drainAlarms([peer.url, fresh.url], personIds)
  const reverseStart = Date.now()
  const back = await transfer("copy", peer.url, fresh.url, person, "--replace")
  const reverseMs = Date.now() - reverseStart
  assert.equal(back.failures, 0, JSON.stringify(back))
  assert.deepEqual(await transfer("verify", peer.url, fresh.url, person), back)
  assert.deepEqual(await reference(api, fresh.url, [primary, sessionCell], [owners[0]]), expected)
  await api.complete(fresh.url, primary, "after_move")
  pass(`reverse: ${JSON.stringify(back)}; ${(reverseMs / 1000 / back.cells).toFixed(3)}s/cell, new write present on fresh celld after --replace`)
  await api.turn(peer.url, primary, "diverged")
  const diverged = await transfer("verify", peer.url, fresh.url, person)
  assert.deepEqual(diverged.errors.map(e => e.id), personIds.slice(0, 1))
  assert.match(diverged.errors[0].message, /digest differs/)
  pass(`changed source rejected: ${JSON.stringify(diverged.errors)}`)

  let interrupted = await f.local("workerd", 18826)
  const ordered = [personIds[1], personIds[0]]
  const batch = await idsFor("ordered", ordered)
  await drainAlarms([fresh.url], ordered)
  const first = await manifest(fresh.url, ordered[0])
  const failure = await interruptCopy(interrupted.url, ordered[1], () => interrupted.stop("SIGKILL"), proxy => transfer("copy", fresh.url, proxy, batch, "--concurrency", "1"))
  assert.equal(failure.result.failures, 1)
  assert.deepEqual(failure.result.errors.map(e => e.id), [ordered[1]])
  interrupted = await f.local("workerd", 18826)
  assert.deepEqual(await manifest(interrupted.url, ordered[0]), first)
  assert.equal((await transfer("verify", fresh.url, interrupted.url, one)).failures, 1)
  const retry = await transfer("copy", fresh.url, interrupted.url, one)
  assert.equal(retry.failures, 0, JSON.stringify(retry))
  assert.deepEqual(await manifest(interrupted.url, ordered[0]), first)
  assert.equal((await transfer("verify", fresh.url, interrupted.url, batch)).failures, 0)
  pass(`interrupted PUT: destination killed after ${failure.sent} bytes of second import; verified first digest unchanged, copied only 1 failed ID, both verify`)
}))
