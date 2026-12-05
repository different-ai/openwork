import assert from "node:assert/strict"
import { rm } from "node:fs/promises"
import { setTimeout as sleep } from "node:timers/promises"
import { note, path, withConversations, type Chat, type RunnerApi } from "./runner-conversation-fixture.js"
import { pass, until, withFleet } from "./runner-fleet-fixture.js"

const owner = "fixture/member-a"
const main = { owner, id: "hs_cluster_main" }
const side = { owner, id: `hs_c_${"1".repeat(32)}` }
const durable = { id: "hs_cluster_resume" }, steps = { id: "hs_cluster_steps" }, long = { id: "hs_cluster_reports" }

async function retryable(r: Response) {
  assert.equal(r.status, 503, `${r.url} unexpected status ${r.status}`)
  assert.equal((await r.json()).error, "cell_unavailable")
  const seconds = Number(r.headers.get("retry-after"))
  assert.ok(Number.isFinite(seconds) && seconds > 0, "retryable response has Retry-After")
  return seconds * 1000
}
async function socket(api: RunnerApi, base: string) {
  const Socket = globalThis.WebSocket
  const connect = (Constructor: new (url: string, options: {headers: Record<string, string>}) => WebSocket) =>
    new Constructor(base.replace(/^http:/, "ws:") + path(main) + "/events", { headers: api.headers(owner) })
  function supportsHeaders(value: unknown): value is Parameters<typeof connect>[0] { return typeof value === "function" && Boolean(process.versions.undici) }
  assert.ok(supportsHeaders(Socket), "Node's built-in WebSocket is required")
  const ws = connect(Socket)
  const events: Array<{ type: string; messageId?: string; status?: string }> = []
  let code: number | undefined
  ws.addEventListener("close", e => { code = e.code })
  ws.addEventListener("message", e => events.push(JSON.parse(String(e.data))))
  try { await until("event socket ready", () => events[0]?.type === "ready", 15_000) } catch (e) { ws.close(); throw e }
  return { ws, events, code: () => code }
}

async function withTraffic(api: RunnerApi, base: string, ids: string[], change: () => Promise<void>) {
  let stop = false, error: unknown, last = Date.now(), gap = 0, retries = 0
  const before = ids.length
  const traffic = (async () => {
    do {
      const id = `live_${ids.length}`
      const r = await api.submit(base, main, id, id)
      if (r.status === 202) {
        await r.body?.cancel()
        ids.push(id)
        const now = Date.now()
        gap = Math.max(gap, now - last)
        last = now
      } else { await sleep(await retryable(r)); retries++ }
      await sleep(100)
    } while (!stop)
  })().catch(e => { error = e })
  try {
    await until("first acknowledged turn", () => { if (error) throw error; return ids.length > before })
    await change()
    const changed = ids.length
    await until("acknowledgement after node change", () => { if (error) throw error; return ids.length > changed })
  } finally { stop = true; await traffic }
  if (error) throw error
  return { gap, retries, count: ids.length - before }
}

await withFleet(18800, false, f => withConversations(async api => {
  await f.build(api.vars)
  const original = await f.deploy()
  let a = await f.node(18801)
  for (const c of [main, side, durable, steps]) await api.create(a.url, c, c === side ? { memoryScope: "owner" } : {})
  await api.turn(a.url, main, "note", "[memory]")
  await api.turn(a.url, side, "side_first")
  let b = await f.node(18802)
  const cells = [`owner:${owner}`, ...[side, durable, steps].map(c => `session:${c.id}`)]
  const ids = await f.ids(cells)
  for (const base of [a.url, b.url]) {
    const r = await api.checked(await api.request(base, "/v1/cells/ids", undefined, "POST", { names: cells }), 200)
    assert.deepEqual((await r.json()).ids, ids)
  }
  const leases = await f.nodes(), holder = leases.find(n => n.address === a.peer)
  assert.ok(holder)
  assert.deepEqual(leases.filter(n => n.fresh).map(n => n.address).sort(), [a.peer, b.peer])
  assert.deepEqual(await f.cells(), Object.values(ids).sort())
  assert.deepEqual((await api.history(b.url, main)).map(t => t.messageId), ["note"])
  await api.turn(b.url, main, "via_peer")
  for (const id of Object.values(ids)) assert.equal(await f.leader(id), holder.id)
  pass(`routing: both API inventories match ${cells.length} offline and bucket IDs; peer continued the holder's conversation`)

  await api.send(a.url, durable, "resume_turn", "[durable]")
  await api.send(a.url, steps, "step_turn", "[steps]")
  await until("two in-flight model calls", () => api.durable() === 1 && api.steps.includes(1))
  const start = Date.now()
  await a.stop("SIGKILL")
  const responses: string[] = []
  await until("crash takeover", async () => {
    const r = await api.request(b.url, path(main), owner)
    responses.push(`${r.status}@${Date.now() - start}ms`)
    if (r.status !== 200) { await retryable(r); return false }
    assert.equal((await r.json()).session.id, main.id)
    return true
  })
  assert.ok(responses.some(s => s.startsWith("503@")), "client observed a retryable lease-window response")
  const recovered = async (base: string) => {
    assert.equal(await api.memory(base, main), note)
    assert.equal(await api.memory(base, side), note)
    assert.deepEqual((await api.history(base, side)).map(t => [t.messageId, t.status]), [["side_first", "completed"]])
    assert.deepEqual((await api.list(base, owner)).map(s => s.id).sort(), [main.id, side.id].sort())
  }
  await recovered(b.url)
  assert.deepEqual((await api.history(b.url, main)).map(t => [t.messageId, t.status]), [["note", "completed"], ["via_peer", "completed"]])
  pass(`crash takeover: ${responses.join(", ")}; 3 completed turns, 2 listed sessions and ${note.length}-byte shared memory`)
  await until("expired node lease", async () => (await f.nodes()).find(n => n.id === holder.id)?.fresh === false)
  assert.deepEqual((await f.nodes()).filter(n => n.fresh).map(n => n.address), [b.peer])
  pass("node leases: 2 fresh before SIGKILL; 1 fresh and the killed node expired after takeover")

  await until("alarm-driven model retries without a request to either cell", () => api.exchanges.includes("resume_turn") && api.durable() >= 2 && api.steps.includes(3), 120_000)
  await api.complete(b.url, durable, "resume_turn")
  await api.complete(b.url, steps, "step_turn")
  assert.deepEqual(api.exchanges, ["resume_turn"])
  assert.equal(api.durable(), 2)
  assert.deepEqual(api.steps, [0, 1, 1, 2, 3])
  pass(`in-flight crash: 1 authenticated grant exchange, ${api.durable()} durable calls; model steps ${api.steps.join(",")}, no resends`)

  a = await f.node(18801)
  const survivor = (await f.nodes()).find(n => n.address === b.peer && n.fresh)
  assert.ok(survivor)
  assert.equal(await f.leader(ids[cells[0]]), survivor.id)
  const traffic: string[] = []
  const allTurns = async (base: string) => {
    const last = traffic.at(-1)
    assert.ok(last)
    await api.complete(base, main, last)
    const expected = ["note", "via_peer", ...traffic].map(id => [id, "completed"])
    assert.deepEqual((await api.history(base, main)).map(t => [t.messageId, t.status]), expected)
  }
  const old = await socket(api, b.url)
  try {
    const handoff = await withTraffic(api, a.url, traffic, async () => {
      await until("first completed turn on old socket", () => old.events.some(e => e.messageId === "live_0" && e.status === "completed"))
      await b.stop()
    })
    await until("socket on drained node to close", () => old.code() !== undefined)
    const replacement = await socket(api, a.url)
    try {
      await api.turn(a.url, main, "on_reconnect")
      traffic.push("on_reconnect")
      await until("completed event on replacement socket", () => replacement.events.some(e => e.type === "changed" && e.messageId === "on_reconnect" && e.status === "completed"))
    } finally { replacement.ws.close() }
    await allTurns(a.url)
    pass(`hand-off: socket closed ${old.code()}, replacement received completed; ${handoff.count} traffic acknowledgements, max acknowledgement gap ${handoff.gap}ms`)
  } finally { old.ws.close() }
  b = await f.node(18802)
  const sealed = await api.sealed(f, a.url, long)
  for (const direction of ["forward", "back"]) {
    let version = original
    const stats = []
    stats.push(await withTraffic(api, b.url, traffic, async () => {
      await f.build(direction === "forward" ? { ...api.vars, HEADLESS_MODEL: "local-test-v2" } : api.vars)
      version = await f.deploy()
      if (direction === "forward") assert.notEqual(version.version, original.version)
      else assert.equal(version.version, original.version)
      await a.stop(); a = await f.node(a.port)
    }))
    stats.push(await withTraffic(api, a.url, traffic, async () => { await b.stop(); b = await f.node(b.port) }))
    for (const node of [a, b]) { assert.equal(node.version(), version.version); await allTurns(node.url); await sealed.verify(node.url) }
    pass(`roll ${direction}: both nodes at ${version.version}; ${traffic.length} acknowledged client turns exactly once, ${sealed.ids.length} sealed-history turns, max gap ${Math.max(...stats.map(s => s.gap))}ms, ${stats.reduce((n, s) => n + s.retries, 0)} retryable responses`)
  }
  const histories = new Map<Chat, unknown>()
  const snapshot = async (base: string, c: Chat) => ({ pages: await api.history(base, c), conversation: await api.json(base, path(c) + "/export", c.owner) })
  for (const c of [main, side, long, steps, durable]) histories.set(c, await snapshot(b.url, c))
  await b.stop(); await a.stop()
  for (const dir of [a.dir, b.dir]) await rm(dir, { recursive: true })
  a = await f.node(18801)
  await until("empty disk takeover", async () => {
    const r = await api.request(a.url, path(main), owner)
    if (r.status === 200) { await r.body?.cancel(); return true }
    await retryable(r); return false
  })
  for (const [c, history] of histories) assert.deepEqual(await snapshot(a.url, c), history)
  await recovered(a.url); await sealed.verify(a.url)
  pass(`empty disk: 2 directories deleted; ${histories.size} full histories, memory, owner list and ${sealed.ids.length} paged turns recovered`)
}))
