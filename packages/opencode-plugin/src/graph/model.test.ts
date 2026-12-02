import assert from "node:assert/strict"
import { test } from "node:test"
import { buildOrgGraph, countByKind, isOrgSnapshot, neighbours, nodeId } from "./model.ts"
import { ACME } from "./test-org.ts"

const graph = buildOrgGraph(ACME)
const links = neighbours(graph)
const linked = (from: string, to: string) => links.get(from)?.has(to) === true
const node = (id: string) => graph.nodes.find((entry) => entry.id === id)

test("every part of the organization becomes one node, with limits folded onto model links", () => {
  assert.deepEqual(countByKind(graph), { org: 1, team: 2, member: 4, invite: 1, agent: 2, connector: 2, model: 1, computer: 2, limit: 0, routine: 2, permission: 2 })
  assert.equal(new Set(graph.nodes.map((entry) => entry.id)).size, graph.nodes.length)
  const noModels = buildOrgGraph({ ...ACME, models: [] })
  assert.equal(countByKind(noModels).limit, 1)
})

test("people hang off their teams, or the organization when they have none", () => {
  assert.ok(linked(nodeId("team", "t_eng"), nodeId("member", "m_sam")))
  assert.ok(!linked(nodeId("org", "org_acme"), nodeId("member", "m_sam")))
  assert.ok(linked(nodeId("org", "org_acme"), nodeId("member", "m_noor")))
  assert.ok(linked(nodeId("org", "org_acme"), nodeId("invite", "i_kim")))
})

test("the viewer is marked and a nameless person falls back to their email", () => {
  assert.equal(node(nodeId("member", "m_dana"))?.label, "Dana Reyes (you)")
  assert.equal(node(nodeId("member", "m_noor"))?.label, "noor@acme.test")
})

test("connectors, models and limits link to exactly who can use them", () => {
  const linear = nodeId("connector", "c_linear")
  assert.ok(linked(linear, nodeId("team", "t_eng")))
  assert.ok(linked(linear, nodeId("member", "m_priya")))
  assert.ok(!linked(linear, nodeId("org", "org_acme")))
  assert.ok(linked(nodeId("connector", "c_slack"), nodeId("org", "org_acme")))
  assert.ok(linked(nodeId("model", "ip_anthropic"), nodeId("org", "org_acme")))
  assert.deepEqual(node(linear)?.facts[0], ["Who can use it", "1 team, 1 person"])
  assert.deepEqual(node(nodeId("model", "ip_anthropic"))?.facts[0], ["Who can use it", "Nobody yet"])
  assert.ok(node(nodeId("model", "ip_anthropic"))?.facts.some(([key]) => key === "Limit"))
})

test("connector guards, model spend meters, and agent limits appear on links and cards", () => {
  const rich = buildOrgGraph({
    ...ACME,
    maxAgentsPerMember: 5,
    models: [{ id: "ip_anthropic", name: "Claude Opus", audience: { everyone: true, teamIds: [], memberIds: [] } }],
    limits: [{ id: "p_all", name: "Weekly", audience: { everyone: true, teamIds: [], memberIds: [] }, amountMicroUsd: 50_000_000, timeframe: "week" }],
    memberSpend: [
      {
        memberId: "m_dana",
        state: "within_limit",
        buckets: [{ policyId: "p_all", timeframe: "week", allowanceMicroUsd: 50_000_000, usedMicroUsd: 18_000_000, resetAt: "2026-12-07T00:00:00.000Z", hardLimit: true }],
      },
      {
        memberId: "m_sam",
        state: "blocked",
        buckets: [{ policyId: "p_all", timeframe: "week", allowanceMicroUsd: 50_000_000, usedMicroUsd: 50_000_000, resetAt: "2026-12-07T00:00:00.000Z", hardLimit: true }],
      },
    ],
    connectors: [
      {
        id: "c_linear",
        name: "Linear",
        audience: { everyone: false, teamIds: ["t_eng"], memberIds: ["m_priya"] },
        credentialMode: "per_member",
        connectedMemberIds: ["m_dana"],
        toolPolicy: { allDisabled: false, disabledToolCount: 9, totalToolCount: 23 },
      },
    ],
    agents: [
      {
        id: "a_bugs",
        name: "Bug triage",
        ownerMemberId: "m_dana",
        paused: false,
        connectorIds: ["c_linear"],
        audience: { everyone: false, teamIds: [], memberIds: [] },
        spend: { monthMicros: 20_000_000, budgetMicros: 80_000_000, overBudget: false },
      },
    ],
  })
  const danaGuard = rich.guards?.find((g) => g.actor === nodeId("member", "m_dana") && g.connector === nodeId("connector", "c_linear"))
  const samGuard = rich.guards?.find((g) => g.actor === nodeId("member", "m_sam") && g.connector === nodeId("connector", "c_linear"))
  const agentGuard = rich.guards?.find((g) => g.actor === nodeId("agent", "a_bugs") && g.connector === nodeId("connector", "c_linear"))
  assert.deepEqual([danaGuard?.state, danaGuard?.label], ["some", "14 of 23 tools"])
  assert.deepEqual([samGuard?.state, samGuard?.label], ["closed", "not signed in"])
  assert.deepEqual([agentGuard?.state, agentGuard?.label], ["some", "14 of 23 tools"])

  const danaMeter = rich.meters?.find((m) => m.spender === nodeId("member", "m_dana"))
  const samMeter = rich.meters?.find((m) => m.spender === nodeId("member", "m_sam"))
  const agentMeter = rich.meters?.find((m) => m.spender === nodeId("agent", "a_bugs"))
  assert.equal(danaMeter?.stopped, false)
  assert.equal(danaMeter?.label, "$18 of $50")
  assert.equal(samMeter?.stopped, true)
  assert.equal(samMeter?.label, "$50 of $50 · stopped")
  assert.equal(agentMeter?.label, "$20 of $80 a month")

  const danaNode = rich.nodes.find((entry) => entry.id === nodeId("member", "m_dana"))
  assert.ok(danaNode?.facts.some(([k, v]) => k === "Agents" && v === "1 of 5"))
  assert.ok(danaNode?.facts.some(([k, v]) => k === "Linear" && v === "⬖ 14 of 23 tools"))
  assert.ok(danaNode?.facts.some(([k, v]) => k === "Claude Opus" && v.includes("$18 of $50")))
})

test("agents link to their owner, audience and connectors, and skip what is not on the map", () => {
  const bugs = nodeId("agent", "a_bugs")
  assert.ok(linked(bugs, nodeId("member", "m_dana")))
  assert.ok(linked(bugs, nodeId("team", "t_eng")))
  assert.ok(linked(bugs, nodeId("connector", "c_linear")))
  assert.equal(graph.edges.some((edge) => edge.from.includes("c_missing") || edge.to.includes("c_missing")), false)
  const notes = nodeId("agent", "a_notes")
  assert.ok(linked(notes, nodeId("org", "org_acme")))
  assert.equal(node(notes)?.muted, true)
  assert.deepEqual(node(notes)?.facts[0], ["State", "Paused"])
})

test("computers link to their owner, shared ones to the organization, and idle ones are muted", () => {
  assert.ok(linked(nodeId("computer", "d_mac"), nodeId("member", "m_dana")))
  assert.ok(linked(nodeId("computer", "d_box"), nodeId("org", "org_acme")))
  assert.equal(node(nodeId("computer", "d_box"))?.muted, true)
  assert.equal(node(nodeId("computer", "d_mac"))?.muted, false)
})

test("every link joins two nodes that exist and is listed once", () => {
  const ids = new Set(graph.nodes.map((entry) => entry.id))
  const seen = new Set<string>()
  for (const edge of graph.edges) {
    assert.ok(ids.has(edge.from) && ids.has(edge.to))
    assert.notEqual(edge.from, edge.to)
    const key = [edge.from, edge.to].sort().join("|")
    assert.equal(seen.has(key), false)
    seen.add(key)
  }
})

test("only a whole snapshot is accepted from the other half of the plugin", () => {
  assert.equal(isOrgSnapshot(ACME), true)
  assert.equal(isOrgSnapshot(JSON.parse(JSON.stringify(ACME))), true)
  assert.equal(isOrgSnapshot(null), false)
  assert.equal(isOrgSnapshot({}), false)
  assert.equal(isOrgSnapshot({ ...ACME, org: { id: "org_acme" } }), false)
  assert.equal(isOrgSnapshot({ ...ACME, teams: undefined }), false)
  assert.equal(isOrgSnapshot({ ...ACME, agents: [{ name: "No id" }] }), false)
})

test("a scheduled task hangs off its agent, or its owner when no agent runs it", () => {
  assert.ok(linked(nodeId("routine", "au_digest"), nodeId("agent", "a_bugs")))
  assert.ok(!linked(nodeId("routine", "au_digest"), nodeId("member", "m_dana")))
  assert.ok(linked(nodeId("routine", "au_inbox"), nodeId("member", "m_sam")))
  assert.equal(node(nodeId("routine", "au_inbox"))?.muted, true)
  assert.deepEqual(node(nodeId("routine", "au_digest"))?.facts, [["State", "Active"], ["Runs", "Weekdays at 9:00"]])
  const stray = buildOrgGraph({ ...ACME, routines: [{ id: "au_x", name: "Stray", ownerMemberId: "m_gone", agentId: "a_gone", paused: false }] })
  assert.ok(neighbours(stray).get(nodeId("routine", "au_x"))?.has(nodeId("org", "org_acme")))
})

test("permission sets link to who they apply to, and what everyone gets is marked", () => {
  assert.ok(linked(nodeId("permission", "ps_sales"), nodeId("team", "t_sales")))
  assert.ok(linked(nodeId("permission", "ps_member"), nodeId("org", "org_acme")))
  assert.equal(node(nodeId("permission", "ps_member"))?.everyone, true)
  assert.equal(node(nodeId("permission", "ps_sales"))?.everyone, false)
  assert.equal(node(nodeId("connector", "c_slack"))?.everyone, true)
  assert.equal(isOrgSnapshot({ ...ACME, routines: undefined }), false)
})
