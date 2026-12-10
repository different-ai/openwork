import assert from "node:assert/strict"
import { test } from "node:test"
import { ALL_SELF_GRANTS, SAFE_SELF_GRANTS, selfGrantCandidate, selfGrantExperiment, verifiedSelfGrant } from "../src/personal-agents/self-grants.js"

const agentId = "pga_00000000000000000000000001"
const otherAgentId = "pga_00000000000000000000000002"
const routineId = "atm_00000000000000000000000001"
const rename = { name: "updatePersonalAgent", method: "PATCH", path: "/v1/personal-agents/{id}" }
const routineUpdate = { name: "updatePersonalAgentRoutine", method: "PATCH", path: "/v1/personal-agents/{id}/routines/{routineId}" }
const renameInput = { path: { id: agentId }, body: { name: "New name" } }
const routineInput = { path: { id: agentId, routineId }, body: { name: "New routine name" } }
const renameGrant = { actions: ["agent.rename"], resource: `agent/${agentId}` }
const routineTarget = { resource: `agent/${agentId}/routines/${routineId}`, routineId }
const verificationInput = { operation: rename, toolInput: renameInput, organizationId: "org_00000000000000000000000001", agentId }

test("selfGrantCandidate matches a rename-only patch to the calling agent", () => {
  assert.deepEqual(selfGrantCandidate(rename, renameInput, agentId, SAFE_SELF_GRANTS), renameGrant)
  assert.deepEqual(selfGrantCandidate({ ...rename, method: "patch" }, renameInput, agentId), renameGrant)
})

test("selfGrantCandidate excludes other edits and other agents from the rename grant", () => {
  for (const body of [{ name: "New name", brief: "Updated" }, { toolPolicy: {} }, {}, Object.assign(new Date(0), { name: "New name" })]) {
    assert.equal(selfGrantCandidate(rename, { ...renameInput, body }, agentId), null)
  }
  assert.equal(selfGrantCandidate(rename, { ...renameInput, path: { id: otherAgentId } }, agentId), null)
})

test("selfGrantCandidate matches routine updates only on the calling agent path with a routine id", () => {
  assert.deepEqual(selfGrantCandidate(routineUpdate, routineInput, agentId), { actions: ["routine.rename"], ...routineTarget })
  assert.equal(selfGrantCandidate(routineUpdate, { ...routineInput, path: { id: otherAgentId, routineId } }, agentId), null)
  for (const invalidId of [undefined, "", 42]) {
    assert.equal(selfGrantCandidate(routineUpdate, { ...routineInput, path: { id: agentId, routineId: invalidId } }, agentId), null)
  }
})

test("safe routine grants allow rename and pause but not resume, reschedule, or rewrite", () => {
  const pauseInput = { ...routineInput, body: { active: false } }
  assert.deepEqual(selfGrantCandidate(routineUpdate, routineInput, agentId, SAFE_SELF_GRANTS), { actions: ["routine.rename"], ...routineTarget })
  assert.deepEqual(selfGrantCandidate(routineUpdate, pauseInput, agentId, SAFE_SELF_GRANTS), { actions: ["routine.pause"], ...routineTarget })
  const optInActions = [
    [{ active: true }, "routine.resume"],
    [{ schedule: { kind: "daily", hour: 9, minute: 0 } }, "routine.reschedule"],
    [{ instructions: "Check for updates" }, "routine.rewrite"],
  ] as const
  for (const [body, action] of optInActions) {
    assert.equal(selfGrantCandidate(routineUpdate, { ...routineInput, body }, agentId, SAFE_SELF_GRANTS), null)
    assert.deepEqual(selfGrantCandidate(routineUpdate, { ...routineInput, body }, agentId, ALL_SELF_GRANTS), { actions: [action], ...routineTarget })
  }
})

test("every routine field must be granted, and the candidate preserves body-key order", () => {
  const input = { ...routineInput, body: { name: "New name", instructions: "New instructions" } }
  assert.equal(selfGrantCandidate(routineUpdate, input, agentId, SAFE_SELF_GRANTS), null)
  assert.deepEqual(selfGrantCandidate(routineUpdate, input, agentId, ALL_SELF_GRANTS), {
    actions: ["routine.rename", "routine.rewrite"], ...routineTarget,
  })
  const reversed = { ...routineInput, body: { instructions: "New instructions", name: "New name" } }
  assert.deepEqual(selfGrantCandidate(routineUpdate, reversed, agentId, ALL_SELF_GRANTS), {
    actions: ["routine.rewrite", "routine.rename"], ...routineTarget,
  })
})

test("routine patches with unknown fields, empty bodies, or non-boolean active values do not qualify", () => {
  for (const body of [{ name: "New name", unknown: true }, {}, { active: "false" }, Object.assign(new Date(0), { name: "New name" })]) {
    assert.equal(selfGrantCandidate(routineUpdate, { ...routineInput, body }, agentId, ALL_SELF_GRANTS), null)
  }
})

test("selfGrantCandidate requires the exact operation name and path and a PATCH method", () => {
  const notGranted = [
    { ...routineUpdate, method: "POST" },
    { ...routineUpdate, name: "createPersonalAgentRoutine" },
    { ...routineUpdate, path: "/v1/other-agents/{id}/routines/{routineId}" },
    { name: "createPersonalAgentRoutine", method: "POST", path: "/v1/personal-agents/{id}/routines" },
    { name: "updateAutomation", method: "PATCH", path: "/v1/automations/{id}" },
  ]
  for (const operation of notGranted) {
    assert.equal(selfGrantCandidate(operation, routineInput, agentId), null)
  }
})

test("selfGrantCandidate requires a grant for the action", () => {
  assert.equal(selfGrantCandidate(rename, renameInput, agentId, []), null)
  assert.equal(selfGrantCandidate(routineUpdate, routineInput, agentId, [{ action: "agent.rename", on: "self" }]), null)
})

test("selfGrantExperiment reads standard modes and named grants from the environment", (t) => {
  const previous = process.env.OPENWORK_AGENT_SELF_GRANTS
  t.after(() => {
    if (previous === undefined) delete process.env.OPENWORK_AGENT_SELF_GRANTS
    else process.env.OPENWORK_AGENT_SELF_GRANTS = previous
  })
  delete process.env.OPENWORK_AGENT_SELF_GRANTS
  assert.deepEqual(selfGrantExperiment.grants(), [])
  for (const [setting, expected] of [
    ["", []],
    ["0", []],
    ["1", SAFE_SELF_GRANTS],
    ["all", ALL_SELF_GRANTS],
    ["agent.rename, routine.pause,bogus", [{ action: "agent.rename", on: "self" }, { action: "routine.pause", on: "self" }]],
  ] as const) {
    process.env.OPENWORK_AGENT_SELF_GRANTS = setting
    assert.deepEqual(selfGrantExperiment.grants(), expected)
  }
})

test("verifiedSelfGrant skips verification when no grants are enabled", async (t) => {
  t.mock.method(selfGrantExperiment, "grants", () => [])
  assert.equal(await verifiedSelfGrant(verificationInput), null)
})

test("verifiedSelfGrant grants a rename-only edit with safe grants enabled", async (t) => {
  t.mock.method(selfGrantExperiment, "grants", () => SAFE_SELF_GRANTS)
  assert.deepEqual(await verifiedSelfGrant(verificationInput), { granted: renameGrant })
})

test("verifiedSelfGrant refuses a malformed routine id without querying the database", async (t) => {
  t.mock.method(selfGrantExperiment, "grants", () => SAFE_SELF_GRANTS)
  assert.deepEqual(await verifiedSelfGrant({
    ...verificationInput,
    operation: routineUpdate,
    toolInput: { ...routineInput, path: { id: agentId, routineId: "invalid" } },
  }), { refusal: "That routine does not belong to this agent." })
})
