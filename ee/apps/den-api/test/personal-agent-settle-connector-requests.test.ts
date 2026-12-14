import assert from "node:assert/strict"
import { test } from "node:test"

process.env.DATABASE_URL ??= "mysql://test:test@127.0.0.1:3306/settle_connector_requests_unit_test"
process.env.BETTER_AUTH_URL ??= "http://unit.test"
process.env.BETTER_AUTH_SECRET ??= "synthetic-settle-connector-requests-unit-test-secret"
process.env.DEN_DB_ENCRYPTION_KEY ??= "synthetic-settle-connector-requests-unit-test-encryption-key"
process.env.OPENWORK_DEV_MODE ??= "1"

const { connectorRequestsTurnedOn } = await import("../src/personal-agents/settle-connector-requests.js")

const agent = { id: "pga_test", legacy_connector_access: false, never_connection_ids: [] }
const chat = "pgct_turn"

test("a waiting request closes once Settings turns its connector on", () => {
  const pending = [
    { id: "computer", connection_id: "computer", chat_turn_id: chat },
    { id: "linear", connection_id: "emc_linear", chat_turn_id: chat },
  ]
  assert.deepEqual(connectorRequestsTurnedOn(agent, { connections: { computer: "allow" } }, pending), ["computer"])
})

test("a connector limited to chosen tools, off, or never allowed keeps its request waiting", () => {
  const pending = [{ id: "linear", connection_id: "emc_linear", chat_turn_id: chat }]
  assert.deepEqual(connectorRequestsTurnedOn(agent, { connections: { emc_linear: "ask" } }, pending), [])
  assert.deepEqual(connectorRequestsTurnedOn(agent, { connections: {} }, pending), [])
  assert.deepEqual(connectorRequestsTurnedOn({ ...agent, never_connection_ids: ["emc_linear"] }, { connections: { emc_linear: "allow" } }, pending), [])
})

test("skills are granted one by one, so a waiting skills request is left to its own card", () => {
  const pending = [{ id: "skills", connection_id: "skills", chat_turn_id: chat }]
  assert.deepEqual(connectorRequestsTurnedOn(agent, { connections: { skills: "allow" } }, pending), [])
})
