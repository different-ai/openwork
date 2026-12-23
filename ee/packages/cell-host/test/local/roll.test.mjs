import assert from "node:assert/strict"
import { once } from "node:events"
import { readFile, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import test from "node:test"
import { address, eventually, fleet, needs, response, rows, text, write } from "./fixture/harness.mjs"

const opts = { skip: await needs("WORKERD_BIN", "RUSTFS_BIN"), timeout: 75_000 }
const a = 18911, b = 18912

// One distinct value per attempt: a dropped response does not tell the client whether it committed.
function writer(target) {
  const acknowledged = [], failures = {}, times = []
  let running = true
  const done = (async () => {
    for (let i = 0; running; i++) {
      const value = `writer-${i}`
      let r, failure
      try { r = await response(target(i), `/write?value=${value}`, { method: "POST" }) }
      catch (e) { failure = e.cause?.code ?? e.name }
      if (r?.status === 200) {
        const row = await r.json()
        assert.equal(row.value, value)
        acknowledged.push(row)
        times.push(Date.now())
      } else {
        failure ??= `HTTP ${r.status}`
        failures[failure] = (failures[failure] ?? 0) + 1
        await r?.body?.cancel()
      }
      await sleep(15)
    }
  })()
  done.catch(() => {}) // stop() joins the writer and propagates assertion failures.
  return {
    acknowledged, failures,
    async progress() {
      const n = acknowledged.length
      await eventually(() => assert.ok(acknowledged.length >= n + 3))
    },
    async stop() { running = false; await done },
    gap() { return Math.max(0, ...times.slice(1).map((time, i) => time - times[i])) },
    async verify(port) {
      const stored = await rows(port)
      assert.equal(new Set(stored.map(row => row.value)).size, stored.length, "no duplicate requests")
      assert.deepEqual(stored.map(row => row.seq), stored.map((_, i) => i + 1))
      const ids = new Set(acknowledged.map(row => row.value))
      assert.deepEqual(stored.filter(row => ids.has(row.value)), acknowledged)
    },
  }
}
async function socket(port) {
  const ws = new WebSocket(`ws://${address(port)}/ws`)
  const event = name => once(ws, name, { signal: AbortSignal.timeout(10_000) })
  await event("open")
  const echo = event("message")
  ws.send("ping")
  assert.equal((await echo)[0].data, "ping")
  return ws
}

test("SIGTERM hands off writes and closes the hibernatable WebSocket; the client reconnects", opts, async t => {
  const f = await fleet(t)
  await f.deploy()
  const leader = await f.node(a)
  const seed = await write(a, "before")
  await f.node(b)
  const ws = await socket(b)
  const w = writer(() => b)
  try {
    await w.progress()
    const closed = once(ws, "close", { signal: AbortSignal.timeout(12_000) })
    const [exit, [event]] = await Promise.all([leader.stop(), closed])
    assert.equal(exit.code, 0, "leader drained rather than hitting the kill deadline")
    await w.progress()
    const replacement = await socket(b)
    const finish = once(replacement, "close", { signal: AbortSignal.timeout(3000) })
    replacement.close(1000)
    await finish
    t.diagnostic(`socket closed with ${event.code}; echo works through survivor`)
  } finally { await w.stop(); ws.close() }
  await w.verify(b)
  assert.deepEqual((await rows(b))[0], seed)
  t.diagnostic(`handoff: ${w.acknowledged.length} acknowledged, errors ${JSON.stringify(w.failures)}, longest interval between acknowledgements ${w.gap()} ms`)
  assert.ok(w.gap() < 10_000, "graceful handoff should not wait for a 20 s lease")
})

test("publish and roll both nodes, then republish v1 and roll back under write traffic", opts, async t => {
  const f = await fleet(t)
  const path = join(f.bundle, "wrangler.json")
  const original = await readFile(path, "utf8")
  const offline = await f.deploy("--dry-run", "--endpoint", "http://127.0.0.1:18949")
  const v1 = await f.deploy()
  assert.match(v1.version, /^[0-9a-f]{64}$/)
  assert.deepEqual(offline, { name: v1.name, version: null, revision: null })
  assert.equal(v1.revision, 1)
  let first = await f.node(a), second = await f.node(b)
  assert.equal(await text(a, "/version"), "v1")
  const seed = await write(a, "before")
  const w = writer(i => i % 2 ? a : b)
  async function roll(from, to) {
    await w.progress()
    assert.equal(await text(a, "/version"), from)
    assert.equal(await text(b, "/version"), from)
    assert.equal((await first.stop()).code, 0)
    first = await f.node(a)
    assert.equal(await text(a, "/version"), to)
    assert.equal(await text(b, "/version"), from)
    assert.equal((await second.stop()).code, 0)
    second = await f.node(b)
    assert.equal(await text(a, "/version"), to)
    assert.equal(await text(b, "/version"), to)
    await w.progress()
  }
  try {
    await w.progress()
    const cfg = JSON.parse(original)
    cfg.vars.VERSION = "v2"
    await writeFile(path, JSON.stringify(cfg))
    const v2 = await f.deploy()
    assert.notEqual(v2.version, v1.version)
    assert.equal(v2.revision, 2)
    await roll("v1", "v2")
    await writeFile(path, original)
    const rollback = await f.deploy()
    assert.equal(rollback.version, v1.version)
    assert.equal(rollback.revision, 3)
    await roll("v2", "v1")
  } finally { await w.stop() }
  await w.verify(a)
  await w.verify(b)
  assert.deepEqual((await rows(b))[0], seed)
  t.diagnostic(`roll and rollback: ${w.acknowledged.length} acknowledged, unsuccessful attempts ${JSON.stringify(w.failures)}, longest interval between acknowledgements ${w.gap()} ms`)
})

test("a deployed worker's fetch follows the node's outbound policy", opts, async t => {
  const f = await fleet(t)
  let requests = 0
  const server = createServer((req, res) => { requests++; res.end("local target") })
  server.listen(18914, "127.0.0.1")
  await once(server, "listening")
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections() }))
  await f.deploy()
  const node = await f.node(a)
  await assert.rejects(f.command("ready", "--cluster-addr", address(a + 10), "--url", "http://127.0.0.1:18949", "--timeout-ms", "300"), /not ready/)
  assert.equal((await response(a, "/outbound")).status, 502)
  assert.equal(requests, 0)
  assert.equal((await node.stop()).code, 0)
  await f.node(a, "--outbound", "public,private,local")
  assert.equal(await text(a, "/outbound"), "local target")
  assert.equal(requests, 1)
})
