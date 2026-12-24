import assert from "node:assert/strict"
import { test } from "node:test"
import { FLEETS, assessFleet, highestPerInstance, servingPeers, publicSummary, renderSummary, slackText, slackWarningsText } from "./workerd-fleet-health.mjs"

const MB = 1024 * 1024
const LIMIT = 4096 * MB
const node = (id, megabytes) => ({ id, memoryBytes: megabytes * MB })
const codes = (result) => result.findings.map((finding) => finding.code)
const healthySettings = {
  shutdownGraceSeconds: 90,
}

test("one full node alerts while the fleet average looks fine", () => {
  // The fleet on 17 November 2026: 33% on average, under the autoscaler's 40%, with one node closed.
  const instances = [node("xkcfv", 3540), node("dhsx5", 841), node("lv84z", 825), node("58vdj", 201)]
  const result = assessFleet({ instances, memoryLimitBytes: LIMIT, logs: { capacityRefusals: 100, capacityRefusalsCapped: true, fences: 2, windowMinutes: 20 }, settings: healthySettings })
  assert.equal(result.level, "alert")
  assert.deepEqual(codes(result), ["node_critical", "capacity_refusals", "node_fenced"])
  assert.match(result.findings[0].text, /Node xkcfv is at 86% of its memory \(3,540 of 4,096 MB\)/)
  assert.match(slackText(result, "https://example.test/run"), /xkcfv[\s\S]*100\+ requests were refused/)
  assert.doesNotMatch(slackText(result, null), /lost lease/)
  assert.match(renderSummary(result, { instances, memoryLimitBytes: LIMIT }), /\| xkcfv \| 3,540 \| 86% \|/)
  // The public run log says how many findings there are and nothing a finding names.
  const shown = publicSummary(result)
  assert.match(shown, /^Runner fleet check: \d+ alerts?(, \d+ warnings?)?\./)
  assert.doesNotMatch(shown, /xkcfv|3,540|86%|refused|lease|WORKERD_/)
  assert.match(slackWarningsText(result), /lost lease/)
  assert.equal(publicSummary({ level: "ok", findings: [] }), "Runner fleet check: healthy.")
})

test("a node is flagged before it closes", () => {
  assert.deepEqual(codes(assessFleet({ instances: [node("a", 3100), node("b", 200)], memoryLimitBytes: LIMIT })), ["node_memory_high"])
  const rising = assessFleet({ instances: [node("a", 2700), node("b", 200)], memoryLimitBytes: LIMIT })
  assert.equal(rising.level, "warn")
  assert.deepEqual(codes(rising), ["node_memory_rising"])
})

test("a healthy fleet with the recommended settings has nothing to report", () => {
  const result = assessFleet({ instances: [node("a", 900), node("b", 700)], memoryLimitBytes: LIMIT, logs: { capacityRefusals: 0, fences: 0, windowMinutes: 20 }, settings: healthySettings })
  assert.deepEqual(result, { level: "ok", findings: [] })
})

test("only distinct fresh serving peers count toward redundancy", () => {
  const one = { address: "a", fresh: true }
  const leases = [one, one, { address: "b", fresh: false }, { address: "c", fresh: true, draining: true }]
  assert.equal(servingPeers(leases), 1)
  const instances = [node("a", 200), node("b", 220)]
  assert.deepEqual(codes(assessFleet({ instances, leases })), ["peer_shortfall"])
  assert.equal(assessFleet({ instances, leases: [...leases, { address: "b", fresh: true }] }).level, "ok")
  assert.throws(() => servingPeers({}))
  assert.deepEqual(codes(assessFleet({ instances, settings: { shutdownGraceSeconds: 20 } })), ["setting_shutdown_grace"])
})

test("a single node is an alert: nothing can take over", () => {
  assert.deepEqual(codes(assessFleet({ instances: [node("a", 500)], memoryLimitBytes: LIMIT })), ["single_node"])
})

test("each instance's highest sample is read from Render's memory series", () => {
  const series = [
    { labels: [{ field: "instance", value: "srv-db3-xkcfv" }, { field: "service", value: "srv-db3" }], values: [{ timestamp: "t1", value: 10 }, { timestamp: "t2", value: 30 }, { timestamp: "t3", value: 20 }] },
    { labels: [{ field: "instance", value: "srv-db3-58vdj" }], values: [{ timestamp: "t1", value: 5 }] },
    { labels: [{ field: "service", value: "srv-db3" }], values: [{ timestamp: "t1", value: 999 }] },
  ]
  assert.deepEqual(highestPerInstance(series), [{ id: "xkcfv", memoryBytes: 30 }, { id: "58vdj", memoryBytes: 5 }])
  assert.deepEqual(highestPerInstance(null), [])
})

test("the artifact storage fleet is reported under its own name", () => {
  const fleet = FLEETS["artifact-storage"]
  const instances = [node("r9vw8", 3540), node("tbmtq", 310)]
  const result = assessFleet({ instances, memoryLimitBytes: LIMIT, logs: { capacityRefusals: 0, fences: 1, windowMinutes: 20 }, settings: healthySettings, fleet })
  assert.deepEqual(codes(result), ["node_critical", "node_fenced"])
  assert.match(result.findings[0].text, /the artifact databases it serves/)
  assert.match(slackText(result, null, fleet), /^:rotating_light: \*Artifact storage fleet needs attention\*/)
  assert.match(slackWarningsText(result, fleet), /^:warning: \*Artifact storage fleet: warnings\*/)
  assert.match(renderSummary(result, { instances, memoryLimitBytes: LIMIT }, fleet), /^### Artifact storage fleet needs attention/)
  assert.match(publicSummary(result, fleet), /^Artifact storage fleet check: 1 alert, 1 warning\./)
  assert.equal(publicSummary({ level: "ok", findings: [] }, fleet), "Artifact storage fleet check: healthy.")
  // The runner's wording is unchanged when no fleet is named.
  assert.match(assessFleet({ instances, memoryLimitBytes: LIMIT, settings: healthySettings }).findings[0].text, /the conversations it serves/)
})

test("a failing worker alerts even with two live peer leases", () => {
  const result = assessFleet({ instances: [node("a", 200), node("b", 200)], logs: { workerFailures: 1 } })
  assert.deepEqual(codes(result), ["worker_unhealthy"])
  assert.equal(result.level, "alert")
})
