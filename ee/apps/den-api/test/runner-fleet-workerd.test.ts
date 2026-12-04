import assert from "node:assert/strict"
import { test } from "node:test"
import { adminRunnerFleetHistorySchema, adminRunnerFleetSchema } from "@openwork/types/den/admin-runner-fleet"
import { runnerFleetConfig } from "../src/runner-fleet/config.js"
import { BUCKET_MS, emptyHour, foldFleet, HISTORY_METRIC, historyFromHours, hourKey, storedHour, workerdHistoryFromHours } from "../src/runner-fleet/history.js"
import { readRunnerFleet } from "../src/runner-fleet/reader.js"
import { fleetFromNodes, fleetFromReadiness, nodeFromState } from "../src/runner-fleet/state.js"

const now = new Date("2026-11-17T15:03:00Z")
const settings = { DEN_HEADLESS_FLEET_HOST: "workerd", DEN_HEADLESS_FLEET_STATE_HOST: "nodes" }

test("workerd defaults to the sample cluster port and respects per-target and deployment ports", () => {
  assert.deepEqual(runnerFleetConfig({ ...settings, DEN_HEADLESS_FLEET_NODE_MEMORY_MB: "4096" }), { host: "workerd", targets: [{ host: "nodes", port: 7000 }], nodeMemoryBytes: null })
  assert.deepEqual(runnerFleetConfig({ ...settings, DEN_HEADLESS_FLEET_STATE_HOST: "nodes:8000,more", DEN_HEADLESS_FLEET_STATE_PORT: "9000" })?.targets, [{ host: "nodes", port: 8000 }, { host: "more", port: 9000 }])
  assert.equal(runnerFleetConfig({ ...settings, DEN_HEADLESS_FLEET_HOST: "unknown" }), null)
})

test("the reader asks for readiness once per private address and port with the state timeout", async (t) => {
  const timeout = t.mock.method(AbortSignal, "timeout")
  const config = runnerFleetConfig({ ...settings, DEN_HEADLESS_FLEET_STATE_HOST: "nodes,nodes:8000,127.0.0.1" })!
  const resolve = async () => ["127.0.0.1", "127.0.0.2", "127.0.0.3"]
  const asked: string[] = []
  const fleet = await readRunnerFleet(config, { resolve, now: () => now, fetch: async (input, init) => {
    const url = new URL(String(input))
    asked.push(url.host)
    assert.equal(url.pathname, "/ready")
    assert.equal(init?.method ?? "GET", "GET")
    assert.equal(init?.redirect, "error")
    assert.ok(init?.signal)
    if (url.host === "127.0.0.2:8000") throw new DOMException("timed out", "TimeoutError")
    if (url.host === "127.0.0.3:7000") throw new Error("connection refused")
    const status = url.host === "127.0.0.1:8000" ? 503 : url.host === "127.0.0.2:7000" ? 404 : 200
    return new Response("not a state report", { status })
  } })
  assert.deepEqual(timeout.mock.calls.map((call) => call.arguments), Array(6).fill([2_500]))
  assert.equal(asked.length, 6)
  assert.equal(new Set(asked).size, 6)
  assert.equal(fleet.host, "workerd")
  assert.equal(fleet.status, "warning")
  assert.deepEqual(fleet.totals, { nodes: 6, reachable: 3 })
  assert.deepEqual(fleet.nodes, [
    { id: "127.0.0.1:7000", state: "serving", error: null }, { id: "127.0.0.1:8000", state: "not_ready", error: null },
    { id: "127.0.0.2:7000", state: "unreachable", error: "http_404" }, { id: "127.0.0.2:8000", state: "unreachable", error: "timeout" },
    { id: "127.0.0.3:7000", state: "unreachable", error: "unreachable" }, { id: "127.0.0.3:8000", state: "serving", error: null },
  ])
  assert.deepEqual(adminRunnerFleetSchema.parse(fleet), fleet)
  assert.equal(fleet.cellNamesError, null)
})

test("the described workerd fleet does not look up celld residents or contact the runner app", async (t) => {
  process.env.OPENWORK_DEV_MODE = "1"
  process.env.DATABASE_URL = "mysql://test:test@127.0.0.1:1/fleet_unit"
  process.env.BETTER_AUTH_URL = "http://localhost"
  process.env.BETTER_AUTH_SECRET = "unit-test-only-fleet-auth-secret-32-characters"
  process.env.DEN_DB_ENCRYPTION_KEY = "unit-test-only-fleet-db-key-32-characters"
  process.env.DEN_HEADLESS_RUNNER_URL = "http://runner.example.test"
  process.env.DEN_HEADLESS_RUNNER_TOKEN = "unit-test-only-fleet-runner-app-token"
  process.env.DEN_HEADLESS_FLEET_HOST = "workerd"
  process.env.DEN_HEADLESS_FLEET_STATE_HOST = "127.0.0.1:7000"
  const asked: string[] = []
  t.mock.method(globalThis, "fetch", async (url: URL | string) => { asked.push(String(url)); return new Response(null) })
  const { client, readClient } = await import("../src/db.js")
  t.after(async () => {
    for (const pool of new Set([client, readClient])) if (pool && "end" in pool && typeof pool.end === "function") await pool.end()
  })
  const { describedRunnerFleet } = await import("../src/runner-fleet/service.js")
  const fleet = await describedRunnerFleet()
  assert.deepEqual(asked, ["http://127.0.0.1:7000/ready"])
  assert.equal(fleet.host, "workerd")
  assert.equal(fleet.cellNamesError, null)
  assert.deepEqual(fleet.nodes, [{ id: "127.0.0.1", state: "serving", error: null }])
})

test("a discovery failure is unreachable, not a fleet of zero healthy nodes", async () => {
  const fleet = await readRunnerFleet(runnerFleetConfig(settings)!, { resolve: async () => { throw new Error("DNS failure") }, fetch: () => assert.fail("No address to contact"), now: () => now })
  assert.equal(fleet.host, "workerd")
  assert.equal(fleet.status, "unreachable")
  assert.equal(fleet.discoveryError, "dns_failed")
})

const serving = { id: "a", state: "serving", error: null } as const
const starting = { id: "b", state: "not_ready", error: null } as const
const down = { id: "a", state: "unreachable", error: "timeout" } as const

test("only two or more serving nodes with every node ready count as healthy", () => {
  assert.equal(fleetFromReadiness([serving, { ...serving, id: "b" }], now, null).status, "healthy")
  for (const nodes of [[serving], [starting], [serving, starting], [serving, { ...down, id: "b" }]]) {
    assert.equal(fleetFromReadiness(nodes, now, null).status, "warning")
  }
  assert.equal(fleetFromReadiness([down], now, null).status, "unreachable")
})

test("history follows the selected host without mixing samples at the same address and hour", () => {
  const at = now.getTime()
  const celld = fleetFromNodes([nodeFromState("a", { rss_bytes: 301 }, null)], now, null)
  const readings = foldFleet(emptyHour(), celld, at)
  const workerd = foldFleet(emptyHour(), fleetFromReadiness([serving, starting], now, null), at)
  const changed = foldFleet(storedHour(JSON.stringify(workerd), "workerd"), fleetFromReadiness([down], now, null), at + BUCKET_MS)
  assert.deepEqual(changed.nodes, { a: { "0": { d: 0 }, "1": { d: 1 } }, b: { "0": { d: 0 } } })
  assert.equal(HISTORY_METRIC.celld, "runner_fleet_history")
  assert.notEqual(HISTORY_METRIC.workerd, HISTORY_METRIC.celld)
  const rows = [readings, changed].map((payload) => ({ hour: hourKey(at), payload }))
  const end = at + BUCKET_MS
  const hourStart = Date.parse("2026-11-17T15:00:00Z")
  assert.deepEqual(historyFromHours(rows, "24h", end).nodes.map((node) => [node.id, node.buckets.map((b) => b.usedBytes)]), [["a", [301]]])
  const day = workerdHistoryFromHours(rows, "24h", end)
  assert.deepEqual(adminRunnerFleetHistorySchema.parse(day), day)
  assert.deepEqual(day.nodes[0], { id: "a", buckets: [{ at: hourStart, unreachable: false }, { at: hourStart + BUCKET_MS, unreachable: true }] })
  assert.deepEqual(workerdHistoryFromHours(rows, "7d", end).nodes[0], { id: "a", buckets: [{ at: hourStart, unreachable: true }] })
})
