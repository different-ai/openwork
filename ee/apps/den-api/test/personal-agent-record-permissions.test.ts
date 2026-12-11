import assert from "node:assert/strict"
import { after, test } from "node:test"
import { personalAgentOperationAlwaysRefused } from "../src/personal-agents/openwork-operation-policy.js"

process.env.DATABASE_URL ??= "mysql://test:test@127.0.0.1:3306/record_permissions_unit_test"
process.env.BETTER_AUTH_URL ??= "http://unit.test"
process.env.BETTER_AUTH_SECRET ??= "synthetic-record-permissions-unit-test-secret"
process.env.DEN_DB_ENCRYPTION_KEY ??= "synthetic-record-permissions-unit-test-encryption-key"
process.env.OPENWORK_DEV_MODE ??= "1"

const { client, readClient } = await import("../src/db.js")
const { NEW_AGENT, STARTER_RECORD_PERMISSIONS, recordPermissionTarget } = await import("../src/personal-agents/record-permissions.js")

after(async () => {
  if ("end" in client) await client.end()
  if (readClient && readClient !== client && "end" in readClient) await readClient.end()
})

const agentId = "pga_00000000000000000000000001"
const otherAgentId = "pga_00000000000000000000000002"
const routineId = "atm_00000000000000000000000001"
const agentPath = "/v1/personal-agents/{id}"
const updateAgent = { name: "updatePersonalAgent", method: "PATCH", path: agentPath }
const updateRoutine = { name: "updatePersonalAgentRoutine", method: "PATCH", path: `${agentPath}/routines/{routineId}` }
const remember = { name: "rememberForPersonalAgent", method: "POST", path: `${agentPath}/memory/notes` }
const selfPath = { id: agentId }
const selfRoutinePath = { id: agentId, routineId }

test("recordPermissionTarget maps a self rename, brief edit, and combined edit to their records", () => {
  assert.deepEqual(recordPermissionTarget(updateAgent, { path: selfPath, body: { name: "Morning Brief" } }, agentId), { records: ["agent"] })
  assert.deepEqual(recordPermissionTarget(updateAgent, { path: selfPath, body: { brief: "Summarize updates" } }, agentId), { records: ["agent_brief"] })
  assert.deepEqual(recordPermissionTarget(updateAgent, { path: selfPath, body: { brief: "Summarize updates", name: "Morning Brief" } }, agentId), {
    records: ["agent", "agent_brief"],
  })
})

test("recordPermissionTarget treats the method without regard to case", () => {
  for (const [operation, methods, input, expected] of [
    [updateAgent, ["patch", "Patch"], { path: selfPath, body: { name: "Morning Brief" } }, { records: ["agent"] }],
    [updateRoutine, ["patch", "Patch"], { path: selfRoutinePath, body: { active: false } }, { records: ["agent_routines"], routineId }],
    [remember, ["post"], { path: selfPath, body: { text: "Summarize updates" } }, { records: ["agent_memory"] }],
  ] as const) {
    for (const method of [operation.method, ...methods]) {
      assert.deepEqual(recordPermissionTarget({ ...operation, method }, input, agentId), expected, `${method} ${operation.path}`)
    }
  }
})

test("recordPermissionTarget accepts a plain patch body with a null prototype", () => {
  const body = { name: "Morning Brief" }
  Object.setPrototypeOf(body, null)
  assert.deepEqual(recordPermissionTarget(updateAgent, { path: selfPath, body }, agentId), { records: ["agent"] })
})

test("recordPermissionTarget excludes settings changes even when bundled with a self rename", () => {
  for (const [field, body] of [
    ["tool policy", { toolPolicy: {} }],
    ["monthly budget", { monthlyBudgetMicros: 100_000 }],
    ["execution target", { defaultExecutionTarget: "cloud" }],
    ["name and execution target", { name: "Morning Brief", defaultExecutionTarget: "cloud" }],
  ] as const) {
    assert.equal(recordPermissionTarget(updateAgent, { path: selfPath, body }, agentId), null, field)
  }
})

test("recordPermissionTarget requires a non-empty plain agent patch with only allowed own keys", () => {
  class AgentPatch {
    name = "Morning Brief"
  }

  for (const [shape, body] of [
    ["empty object", {}],
    ["primitive", "Morning Brief"],
    ["null", null],
    ["array", ["Morning Brief"]],
    ["symbol key", { name: "Morning Brief", [Symbol("extra")]: true }],
    ["non-enumerable key", Object.defineProperty({ name: "Morning Brief" }, "extra", { value: true })],
    ["class instance", new AgentPatch()],
  ] as const) {
    assert.equal(recordPermissionTarget(updateAgent, { path: selfPath, body }, agentId), null, shape)
  }
})

test("recordPermissionTarget requires a self path for agent edits", () => {
  const body = { name: "Morning Brief" }
  assert.equal(recordPermissionTarget(updateAgent, { path: { id: otherAgentId }, body }, agentId), null)
  assert.equal(recordPermissionTarget(updateAgent, { body }, agentId), null)
})

test("recordPermissionTarget compares the path id as text and never trusts the body for the target", () => {
  const body = { name: "Morning Brief" }
  for (const key of ["id", "agentId", "routineId"]) {
    assert.equal(recordPermissionTarget(updateAgent, { path: selfPath, body: { ...body, [key]: otherAgentId } }, agentId), null,
      `unknown body key ${key} makes the target null`)
  }
  assert.deepEqual(recordPermissionTarget(updateAgent, { path: { id: [agentId] }, body }, agentId), { records: ["agent"] },
    "a one-element array containing the agent id matches the agent record")
  assert.equal(recordPermissionTarget(updateAgent, { path: { id: 42 }, body }, agentId), null,
    "a numeric path id does not match the agent id and returns null")
})

test("recordPermissionTarget maps each editable routine field and a combined patch to the routine record and id", () => {
  const name = "Morning Brief"
  const instructions = "Summarize updates"
  const schedule = { kind: "daily", timezone: "UTC", hour: 9, minute: 0 }
  const active = false
  for (const body of [{ name }, { instructions }, { schedule }, { active }, { name, instructions, schedule, active }]) {
    assert.deepEqual(recordPermissionTarget(updateRoutine, { path: selfRoutinePath, body }, agentId), {
      records: ["agent_routines"], routineId,
    }, JSON.stringify(body))
  }
})

test("recordPermissionTarget excludes empty routine patches and patches with unknown fields", () => {
  for (const body of [{}, { model: "example-model" }, { name: "Morning Brief", model: "example-model" }]) {
    assert.equal(recordPermissionTarget(updateRoutine, { path: selfRoutinePath, body }, agentId), null, JSON.stringify(body))
  }
})

test("recordPermissionTarget requires a self routine path with a non-empty string routine id", () => {
  const body = { active: false }
  for (const path of [selfPath, { ...selfPath, routineId: "" }, { ...selfPath, routineId: 42 }, { id: otherAgentId, routineId }]) {
    assert.equal(recordPermissionTarget(updateRoutine, { path, body }, agentId), null, JSON.stringify(path))
  }
})

test("recordPermissionTarget maps remembering a note to the calling agent's memory only", () => {
  const body = { text: "Dana prefers a morning summary" }
  assert.deepEqual(recordPermissionTarget(remember, { path: selfPath, body }, agentId), { records: ["agent_memory"] })
  assert.equal(recordPermissionTarget(remember, { path: { id: otherAgentId }, body }, agentId), null)
})

test("recordPermissionTarget never covers routine creation, manual runs, sharing, or automation updates", () => {
  const operations = [
    { name: "createPersonalAgentRoutine", method: "POST", path: `${agentPath}/routines` },
    { name: "runPersonalAgentNow", method: "POST", path: `${agentPath}/run` },
    { name: "sharePersonalAgent", method: "PUT", path: `${agentPath}/shares/{memberId}` },
    { name: "updateAutomation", method: "PATCH", path: "/v1/automations/{id}" },
  ]
  for (const operation of operations) {
    assert.equal(recordPermissionTarget(operation, { path: selfRoutinePath, body: { name: "Morning Brief" } }, agentId), null, operation.name)
  }
})

test("recordPermissionTarget requires the matching operation name, method, and path and never covers reads", () => {
  const operations = [
    { ...updateAgent, method: "GET" },
    { ...updateAgent, name: "getPersonalAgent" },
    { ...updateAgent, method: "PUT" },
    { ...updateAgent, path: "/v1/other-agents/{id}" },
  ]
  for (const operation of operations) {
    assert.equal(recordPermissionTarget(operation, { path: selfPath, body: { name: "Morning Brief" } }, agentId), null, JSON.stringify(operation))
  }
})

test("starter permissions are exactly nine self-only rows, with approval only for brief and routine writes", () => {
  assert.equal(typeof NEW_AGENT, "symbol")
  assert.deepEqual(STARTER_RECORD_PERMISSIONS, [
    { who: NEW_AGENT, access: "read", record: { kind: "agent", of: NEW_AGENT }, asksFirst: false },
    { who: NEW_AGENT, access: "write", record: { kind: "agent", of: NEW_AGENT }, asksFirst: false },
    { who: NEW_AGENT, access: "read", record: { kind: "agent_brief", of: NEW_AGENT }, asksFirst: false },
    { who: NEW_AGENT, access: "write", record: { kind: "agent_brief", of: NEW_AGENT }, asksFirst: true },
    { who: NEW_AGENT, access: "read", record: { kind: "agent_routines", of: NEW_AGENT }, asksFirst: false },
    { who: NEW_AGENT, access: "write", record: { kind: "agent_routines", of: NEW_AGENT }, asksFirst: true },
    { who: NEW_AGENT, access: "read", record: { kind: "agent_memory", of: NEW_AGENT }, asksFirst: false },
    { who: NEW_AGENT, access: "write", record: { kind: "agent_memory", of: NEW_AGENT }, asksFirst: false },
    { who: NEW_AGENT, access: "read", record: { kind: "agent_history", of: NEW_AGENT }, asksFirst: false },
  ])
})

const permissionsPath = "/v1/record-permissions"
const permissionsRefusal = "An agent cannot change permissions. It can ask its owner with a change request."

test("personalAgentOperationAlwaysRefused prevents an agent from granting, revoking, or resetting record permissions", () => {
  const operations = [
    { name: "grantRecordPermission", method: "POST", path: permissionsPath },
    { name: "revokeRecordPermission", method: "DELETE", path: `${permissionsPath}/{permissionId}` },
    { name: "resetRecordPermissions", method: "POST", path: `${permissionsPath}/reset` },
  ]
  for (const operation of operations) {
    assert.equal(personalAgentOperationAlwaysRefused({ ...operation, operation: {} }), permissionsRefusal, operation.name)
  }
})

test("personalAgentOperationAlwaysRefused refuses record permission writes whatever the path depth", () => {
  for (const path of [permissionsPath, `${permissionsPath}/{permissionId}`, `${permissionsPath}/{permissionId}/anything`]) {
    for (const method of ["PUT", "PATCH"]) {
      assert.equal(personalAgentOperationAlwaysRefused({ name: "updateRecordPermission", method, path, operation: {} }),
        permissionsRefusal, `${method} ${path}`)
    }
  }
})

test("personalAgentOperationAlwaysRefused does not refuse listing record permissions", () => {
  assert.equal(personalAgentOperationAlwaysRefused({
    name: "listRecordPermissions", method: "GET", path: permissionsPath, operation: {},
  }), null)
})

test("personalAgentOperationAlwaysRefused no longer special-cases the removed nested permissions path", () => {
  assert.equal(personalAgentOperationAlwaysRefused({
    name: "grantPersonalAgentRecordPermission", method: "POST", path: `${agentPath}/record-permissions`, operation: {},
  }), null)
})
