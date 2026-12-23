import assert from "node:assert/strict"
import { after, test } from "node:test"
import { AGENT_PRIVATE_VALUES_CAPABILITY_HEADER, agentPermissionRuleSchema, matchingAgentPermissionRule } from "@openwork/types/den/agent-permissions"
import { PRIVATE_VALUE_LAYERS_CAPABILITY_HEADER } from "@openwork/types/den/private-value-layers"
import { bootDen, field, list, summary, text } from "./harness.js"

const den = await bootDen({ env: { DEN_AUDIT_SELF_HOSTED_ENABLED: "true" } })
after(() => den.close())

const oldDesktop = { [AGENT_PRIVATE_VALUES_CAPABILITY_HEADER]: "1" }
const layersOnly = { [PRIVATE_VALUE_LAYERS_CAPABILITY_HEADER]: "1" }
const capable = { ...oldDesktop, ...layersOnly }
const policies = "/v1/agent-permissions"
const everyone = `${policies}/everyone`
const desktop = "/v1/me/desktop-config"
const rule = { id: "deploy", secret: "DEPLOY_TOKEN", place: "site:api.example.com", dial: "blocked", locked: true, note: "Deployment policy" }
const teamRule = { id: "programs", secret: "*", place: "programs", dial: "ask_every_time" }
const teamPath = (id: string) => `${policies}/teams/${id}`
const policy = (...rules: unknown[]) => ({ settings: {}, privateValueRules: rules })

async function fixture(name: string) {
  const org = await den.createOrg(await den.signUp(`${name} Owner`), `Acme ${name}`)
  assert.equal((await den.setFeature(org.orgId, "privateValues", true)).status, 200)
  const member = await den.newMember(org.owner, org.orgId, `${name} Member`)
  return { ...org, member, admin: den.as(org.owner, org.orgId), desktop: den.as(member, org.orgId) }
}

test("only an authorized admin can save rules, scoped to the selected organization and team", async () => {
  const org = await fixture("Isolation")
  const team = await den.createTeam(org.owner, org.orgId, "Engineering", [org.member.memberId])
  for (const [path, saved] of [[everyone, rule], [teamPath(team), teamRule]] as const) {
    const result = await org.admin("PUT", path, policy(saved), capable)
    assert.equal(result.status, 200, summary(result))
    assert.deepEqual(field(result.body, "policy", "privateValueRules"), [saved])
    assert.equal((await org.desktop("PUT", path, policy(), capable)).status, 403)
  }
  const other = await fixture("Separate")
  const listOther = await other.admin("GET", policies, undefined, capable)
  assert.equal(listOther.status, 200, summary(listOther))
  assert.deepEqual(field(listOther.body, "everyone", "privateValueRules"), [])
  assert.deepEqual(field(listOther.body, "teams"), [])
  const cross = den.as(other.owner, org.orgId)
  for (const result of [await cross("GET", policies, undefined, capable), await cross("PUT", everyone, policy(), capable)]) {
    assert.ok([403, 404].includes(result.status), summary(result))
    assert.doesNotMatch(result.text, /DEPLOY_TOKEN/)
  }
  assert.equal((await other.admin("PUT", teamPath(team), policy(), capable)).status, 404)
  assert.equal((await other.admin("DELETE", teamPath(team), undefined, capable)).status, 404)
  const result = await org.admin("GET", policies, undefined, capable)
  assert.deepEqual(field(result.body, "everyone", "privateValueRules"), [rule])
  assert.deepEqual(list(field(result.body, "teams")).find((entry) => entry.teamId === team)?.privateValueRules, [teamRule])
})

test("old editors and feature-off editors preserve hidden rules on replacement and deletion", async () => {
  const org = await fixture("Preservation")
  const id = await den.createTeam(org.owner, org.orgId, "Finance", [])
  const legacySave = await org.admin("PUT", everyone, { settings: { commands: { decision: "ask" } } }, oldDesktop)
  assert.equal(legacySave.status, 200, summary(legacySave))
  const legacyPolicy = field(legacySave.body, "policy")
  const oldRead = await org.admin("GET", policies, undefined, oldDesktop)
  assert.deepEqual(field(oldRead.body, "everyone"), legacyPolicy)
  assert.equal(field(legacyPolicy, "privateValueRules"), undefined)
  const upgraded = await org.admin("GET", policies, undefined, capable)
  assert.deepEqual(field(upgraded.body, "everyone", "privateValueRules"), [])
  assert.deepEqual(field(upgraded.body, "everyone", "settings"), field(legacyPolicy, "settings"))
  const team = teamPath(id)
  const save = async (path: string, body: unknown, headers: Record<string, string>) => {
    const saved = await org.admin("PUT", path, body, headers)
    assert.equal(saved.status, 200, summary(saved))
    return field(saved.body, "policy", "privateValueRules")
  }
  const readRules = async () => {
    const got = await org.admin("GET", policies, undefined, capable)
    assert.deepEqual(field(got.body, "everyone", "privateValueRules"), [rule])
    assert.deepEqual(list(field(got.body, "teams")).find((entry) => entry.teamId === id)?.privateValueRules, [teamRule])
  }
  await save(everyone, policy(rule), capable)
  await save(team, policy(teamRule), capable)
  for (const headers of [oldDesktop, layersOnly, {}]) {
    const settings = { commands: { decision: "ask" } }
    assert.equal(await save(everyone, { settings, privateValueRules: [] }, headers), undefined)
    const hidden = await org.admin("GET", policies, undefined, headers)
    assert.deepEqual(field(hidden.body, "everyone", "settings"), settings)
    assert.doesNotMatch(hidden.text, /privateValueRules|DEPLOY_TOKEN/)
    assert.equal((await org.admin("DELETE", team, undefined, headers)).status, 204)
    await readRules()
  }
  assert.equal((await den.setFeature(org.orgId, "privateValues", false)).status, 200)
  assert.equal(await save(everyone, policy(), capable), undefined)
  assert.equal((await org.admin("DELETE", team, undefined, capable)).status, 204)
  const hidden = await org.admin("GET", policies, undefined, capable)
  assert.doesNotMatch(hidden.text, /privateValueRules|DEPLOY_TOKEN/)
  for (const headers of [capable, oldDesktop]) {
    const off = await org.desktop("GET", desktop, undefined, headers)
    assert.equal(off.status, 200, summary(off))
    assert.equal(field(off.body, "privateValueLayers"), undefined)
    assert.ok(list(field(off.body, "agentPermissions", "rules")).every((entry) => !String(entry.action).startsWith("private_value_")))
  }
  assert.equal((await den.setFeature(org.orgId, "privateValues", true)).status, 200)
  await readRules()
  assert.equal((await org.admin("DELETE", team, undefined, capable)).status, 204)
  const cleared = await org.admin("GET", policies, undefined, capable)
  const clearedTeam = list(field(cleared.body, "teams")).find((entry) => entry.teamId === id)
  assert.deepEqual(clearedTeam?.privateValueRules, [])
  assert.equal(clearedTeam?.updatedAt, null)
  assert.deepEqual(await save(everyone, { settings: {} }, capable), [])
})

test("an invalid rule list is rejected in full before anything changes", async () => {
  const org = await fixture("Validation")
  const initial = await org.admin("PUT", everyone, policy(rule), capable)
  assert.equal(initial.status, 200, summary(initial))
  for (const rules of [[{ ...rule, place: "elsewhere" }], [{ ...rule, dial: "sometimes" }], [rule, rule],
    Array.from({ length: 51 }, (_, id) => ({ ...rule, id: `rule-${id}` })), [{ ...rule, surprise: "unknown" }]]) {
    const saved = await org.admin("PUT", everyone, policy(...rules), capable)
    assert.equal(saved.status, 400, summary(saved))
  }
  const read = await org.admin("GET", policies, undefined, capable)
  assert.deepEqual(field(read.body, "everyone"), field(initial.body, "policy"))
})

test("desktop delivery uses only member teams and projects conservative legacy restrictions only for private-value desktops", async () => {
  const org = await fixture("Delivery")
  const config = async (headers: Record<string, string>) => {
    const result = await org.desktop("GET", desktop, undefined, headers)
    assert.equal(result.status, 200, summary(result))
    return result.body
  }
  assert.deepEqual(field(await config(capable), "privateValueLayers"), { version: 1, organization: "Acme Delivery", everyone: [], teams: [] })
  const finance = await den.createTeam(org.owner, org.orgId, "Finance", [org.member.memberId])
  const engineering = await den.createTeam(org.owner, org.orgId, "Engineering", [org.member.memberId])
  const support = await den.createTeam(org.owner, org.orgId, "Support", [])
  const chat = { id: "chat", secret: "*", place: "page:*.example.com", dial: "member_chat" }
  for (const [path, rules] of [[everyone, [rule]], [teamPath(finance), [chat]], [teamPath(engineering), [teamRule]], [teamPath(support), [{ ...rule, id: "unrelated" }]]] as const) {
    const saved = await org.admin("PUT", path, policy(...rules), capable)
    assert.equal(saved.status, 200, summary(saved))
  }
  const current = await config(capable)
  assert.deepEqual(field(current, "privateValueLayers"), {
    version: 1, organization: "Acme Delivery", everyone: [rule], teams: [{ name: "Engineering", rules: [teamRule] }, { name: "Finance", rules: [chat] }],
  })
  const base = list(field(current, "agentPermissions", "rules"))
  const legacy = await config(oldDesktop)
  assert.equal(field(legacy, "privateValueLayers"), undefined)
  assert.deepEqual(list(field(legacy, "agentPermissions", "rules")), [...base,
    { action: "private_value_run", resource: "*", effect: "ask", source: "Engineering" },
    { action: "private_value_fill", resource: "*.example.com", effect: "ask", source: "Finance" },
    { action: "private_value_fill", resource: "api.example.com", effect: "deny", source: "Everyone" },
  ])
  for (const headers of [{}, layersOnly]) {
    const old = await config(headers)
    assert.equal(field(old, "privateValueLayers"), undefined)
    assert.ok(list(field(old, "agentPermissions", "rules")).every((entry) => !String(entry.action).startsWith("private_value_")))
  }
})

test("a corrupt stored policy never becomes an empty permissive policy on a desktop", async () => {
  const org = await fixture("Corrupt")
  const saved = await org.admin("PUT", everyone, policy(rule), capable)
  assert.equal(saved.status, 200, summary(saved))
  const { client } = await import("../../src/db.js")
  if (!("getConnection" in client)) throw new Error("Expected the isolated MySQL test database")
  await client.execute("UPDATE agent_permission_policy SET private_value_rules = ? WHERE organization_id = ? AND scope_key = 'everyone'", [JSON.stringify([{ ...rule, dial: "unknown" }]), org.orgId])
  const oldEdit = await org.admin("PUT", everyone, { settings: {} }, oldDesktop)
  assert.equal(oldEdit.status, 200, summary(oldEdit))
  for (const headers of [capable, oldDesktop]) {
    const config = await org.desktop("GET", desktop, undefined, headers)
    assert.equal(config.status, 500)
    assert.equal(field(config.body, "agentPermissions"), undefined)
  }
  assert.equal((await org.desktop("GET", desktop)).status, 200)
})

test("a projected ask cannot undo an existing deny on a legacy desktop", async () => {
  const org = await fixture("Overlap")
  const result = await org.admin("PUT", everyone, {
    settings: { privateValueFills: { decision: "deny", allow: ["*.example.com"] } },
    privateValueRules: [{ ...teamRule, place: "sites" }, rule],
  }, capable)
  assert.equal(result.status, 200, summary(result))
  const config = await org.desktop("GET", desktop, undefined, oldDesktop)
  assert.equal(config.status, 200, summary(config))
  const rules = agentPermissionRuleSchema.array().parse(field(config.body, "agentPermissions", "rules"))
  const effect = (site: string) => matchingAgentPermissionRule(rules, "private_value_fill", `https://${site}`)?.effect
  assert.equal(effect("outside.example.org"), "deny")
  assert.equal(effect("allowed.example.com"), "ask")
  assert.equal(effect("api.example.com"), "deny")
})

test("policy audit captures ordered rules before and after without storing a command pattern or note", async () => {
  const org = await fixture("Evidence")
  const first = { ...rule, secret: "op read fixture-argument", place: "program:deploy fixture-destination-argument", note: "fixture-note" }
  for (const next of [first, { ...first, dial: "member_chat" }]) {
    const result = await org.admin("PUT", everyone, policy(next), capable)
    assert.equal(result.status, 200, summary(result))
  }
  const operations = await org.admin("GET", "/v1/audit/operations?limit=50&action=agent_permission_policy.updated")
  const events = (await Promise.all(list(field(operations.body, "operations")).map(async ({ id }) => {
    const response = await org.admin("GET", `/v1/audit/operations/${text(id, "operation id")}/events?limit=50`)
    assert.equal(response.status, 200, summary(response))
    return list(field(response.body, "events"))
  }))).flat()
  const changes = events.find((event) => list(field(event, "changes", "after", "privateValueRules"))[0]?.dial === "member_chat")
  const before = { id: rule.id, dial: "blocked", locked: true, secretPattern: "[withheld]", place: "program:[withheld]", note: "[withheld]" }
  assert.deepEqual(field(changes, "changes", "before", "privateValueRules"), [before])
  assert.deepEqual(field(changes, "changes", "after", "privateValueRules"), [{ ...before, dial: "member_chat" }])
  assert.doesNotMatch(await den.auditStorageText(), /fixture-argument|fixture-destination-argument|fixture-note/)
})
