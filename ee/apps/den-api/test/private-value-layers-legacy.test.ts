import assert from "node:assert/strict"
import { after, test } from "node:test"
import { matchingAgentPermissionRule, type AgentPermissionRule } from "@openwork/types/den/agent-permissions"
import type { PrivateValueLayers, PrivateValueRule } from "@openwork/types/den/private-value-layers"

process.env.DATABASE_URL = "mysql://unit@unit.invalid/private_value_layers"
process.env.BETTER_AUTH_URL = "http://unit.invalid"
process.env.BETTER_AUTH_SECRET = "synthetic-private-value-layers-unit-test-secret"
process.env.DEN_DB_ENCRYPTION_KEY = "synthetic-private-value-layers-unit-test-encryption-key"
process.env.OPENWORK_DEV_MODE = "1"

const { withLegacyPrivateValueRules } = await import("../src/agent-permissions.js")
after(async () => {
  const { client, readClient } = await import("../src/db.js")
  if (readClient && "getConnection" in readClient) await readClient.end()
  if ("getConnection" in client) await client.end()
})
const layers = (...everyone: PrivateValueRule[]): PrivateValueLayers => ({ version: 1, organization: "Acme", everyone, teams: [] })
const ask: PrivateValueRule = { id: "ask", secret: "*", place: "sites", dial: "ask_every_time" }
const block: PrivateValueRule = { id: "block", secret: "*", place: "site:api.example.com", dial: "blocked" }
const old = (action: AgentPermissionRule["action"], resource: string, effect: AgentPermissionRule["effect"]): AgentPermissionRule => ({ action, resource, effect, source: "Engineering" })
const fill = (rules: AgentPermissionRule[], host: string) => matchingAgentPermissionRule(rules, "private_value_fill", `https://${host}`)?.effect

test("a specific existing deny survives a broader projected ask", () => {
  const denied = old("private_value_fill", "api.example.com", "deny")
  const rules = withLegacyPrivateValueRules([denied], layers(ask))
  assert.equal(fill(rules, "api.example.com"), "deny")
  assert.equal(fill(rules, "other.example.com"), "ask")
})

test("allow exceptions become asks only for projected fill or run actions", () => {
  const base = [old("private_value_fill", "*", "deny"), old("private_value_fill", "api.example.com", "allow"), old("private_value_run", "deploy", "allow")]
  const fills = withLegacyPrivateValueRules(base, layers(ask))
  assert.equal(fill(fills, "api.example.com"), "ask")
  assert.equal(fill(fills, "other.example.com"), "deny")
  assert.equal(matchingAgentPermissionRule(fills, "private_value_run", "deploy")?.effect, "allow")
  const runs = withLegacyPrivateValueRules(base, layers({ ...ask, place: "programs" }))
  assert.equal(fill(runs, "api.example.com"), "allow")
  assert.equal(matchingAgentPermissionRule(runs, "private_value_run", "deploy")?.effect, "ask")
})

test("other actions retain their order, command allows are unchanged, and projected denies win last", () => {
  const shell = old("shell", "*", "ask")
  const paste = old("private_value_paste", "*", "deny")
  const terminal = old("private_value_terminal", "*", "allow")
  const command = old("private_value_command", "*", "allow")
  const rules = withLegacyPrivateValueRules([shell, old("private_value_fill", "*", "allow"), paste, command, terminal], layers(ask, block))
  assert.deepEqual(rules.slice(0, 3), [shell, paste, terminal])
  assert.deepEqual(rules.at(-1), { action: "private_value_fill", resource: "api.example.com", effect: "deny", source: "Everyone" })
  assert.equal(fill(rules, "api.example.com"), "deny")
  assert.equal(matchingAgentPermissionRule(rules, "private_value_command", "op read")?.effect, "allow")
})

test("an empty projection leaves the original rules untouched", () => {
  const base = [old("private_value_fill", "site.example.com", "allow"), old("private_value_paste", "*", "deny"), old("shell", "*", "ask")]
  assert.equal(withLegacyPrivateValueRules(base, layers()), base)
  assert.equal(withLegacyPrivateValueRules(base, layers({ ...ask, dial: "pre_approved" })), base)
})

test("a projection that cannot fit denies fills and runs without losing earlier restrictions", () => {
  const base = [old("private_value_fill", "*", "allow"), old("shell", "*", "deny")]
  const many = Array.from({ length: 50 }, (_, i) => ({ ...block, id: `rule-${i}`, place: "*" }))
  const oversized = { ...layers(...many), teams: Array.from({ length: 20 }, (_, i) => ({ name: `Team ${i}`, rules: many })) }
  const sizeBlock = { resource: "*", effect: "deny", source: "Private value rules require an updated OpenWork app" }
  const rules = withLegacyPrivateValueRules(base, oversized)
  assert.deepEqual(rules, [...base, { ...sizeBlock, action: "private_value_fill" }, { ...sizeBlock, action: "private_value_run" }])
  assert.equal(fill(rules, "api.example.com"), "deny")
  assert.equal(matchingAgentPermissionRule(rules, "private_value_run", "deploy")?.effect, "deny")
  const atCapacity = Array.from({ length: 2_000 }, () => old("private_value_fill", "*", "allow"))
  assert.equal(withLegacyPrivateValueRules(atCapacity, oversized).length, 2)
  assert.throws(() => withLegacyPrivateValueRules(Array.from({ length: 2_000 }, () => old("shell", "*", "deny")), oversized), /Too many agent permission rules/)
})
