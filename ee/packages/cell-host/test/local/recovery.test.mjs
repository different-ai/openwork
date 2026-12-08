import assert from "node:assert/strict"
import { rm } from "node:fs/promises"
import test from "node:test"
import { cellId, celldNamespaceKey, namespaceHash } from "../../src/identity.mjs"
import { address, eventually, fleet, needs, response, rows, script, write } from "./fixture/harness.mjs"

const opts = { skip: await needs("WORKERD_BIN", "RUSTFS_BIN"), timeout: 90_000 }
const ns = celldNamespaceKey(script, "Ledger")
const a = 18911, b = 18912

test("SIGKILL and loss of the only node's disk leave its acknowledged row in the bucket", opts, async t => {
  const f = await fleet(t)
  await f.deploy()
  const first = await f.node(a)
  const saved = await write(a, "persisted")
  assert.equal((await first.stop("SIGKILL")).signal, "SIGKILL")
  await rm(first.dir, { recursive: true })
  const start = Date.now()
  await f.node(b)
  await eventually(async () => assert.deepEqual(await rows(b), [saved]), 28_000)
  t.diagnostic(`empty disk recovered after ${Date.now() - start} ms`)
})

test("two routes serialize writes; a survivor adopts the crashed leader and its alarm", opts, async t => {
  const f = await fleet(t)
  await f.deploy()
  const first = await f.node(a)
  const saved = [await write(a, "initial")]
  const alarmId = cellId(ns, "alarm-cell")
  const alarmKey = `v1/do/${namespaceHash(ns)}/${alarmId}/leader.json`
  const id = cellId(ns, "first")
  const leaderKey = `v1/do/${namespaceHash(ns)}/${id}/leader.json`
  await f.node(b)
  const nodes = await f.nodes()
  const leader = nodes.find(n => n.address === address(a + 10))
  const survivor = nodes.find(n => n.address === address(b + 10))
  assert.ok(leader.fresh && survivor.fresh)
  assert.equal((await f.client.getJson(leaderKey)).node, leader.id)
  assert.deepEqual(await rows(b), saved)
  saved.push(...await Promise.all(Array.from({ length: 24 }, (_, i) => write(i % 2 ? a : b, `write-${i}`))))
  saved.sort((x, y) => x.seq - y.seq)
  assert.deepEqual(saved.map(r => r.seq), Array.from({ length: 25 }, (_, i) => i + 1))
  assert.deepEqual(await rows(b), saved)
  assert.equal((await f.client.getJson(leaderKey)).node, leader.id)
  assert.equal((await response(a, "/alarm?name=alarm-cell&delay=3000", { method: "POST" })).status, 200)
  assert.equal((await f.client.getJson(alarmKey)).node, leader.id)
  assert.deepEqual(await f.cells(), [id, alarmId].sort())
  const start = Date.now()
  assert.equal((await first.stop("SIGKILL")).signal, "SIGKILL")
  await eventually(async () => assert.deepEqual(await rows(b), saved), 26_000)
  const elapsed = Date.now() - start
  assert.ok(elapsed < 25_000, `takeover: ${elapsed} ms`)
  t.diagnostic(`crash takeover returned all ${saved.length} acknowledgements after ${elapsed} ms`)
  assert.equal((await f.client.getJson(leaderKey)).node, survivor.id)
  const leases = await f.nodes()
  assert.deepEqual(leases.filter(n => n.fresh).map(n => n.id), [survivor.id])
  assert.equal(leases.find(n => n.id === leader.id)?.fresh, false)
  // No request to the alarm's cell since SIGKILL: the scheduler itself must claim it.
  await eventually(async () => assert.equal((await f.client.getJson(alarmKey)).node, survivor.id), 40_000)
  await eventually(async () => assert.deepEqual(await rows(b, "alarm-cell"), [{ seq: 1, value: "alarm" }]))
})
