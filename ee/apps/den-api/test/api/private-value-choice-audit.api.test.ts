import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { after, before, test } from "node:test"
import { PRIVATE_VALUE_EVENTS_ROUTE, PRIVATE_VALUE_FILLS_ROUTE } from "@openwork/types/den/private-value-fills"
import { bootDen, field, list, summary, text, type Member } from "./harness.js"

const den = await bootDen({ env: { DEN_AUDIT_SELF_HOSTED_ENABLED: "true" } })
after(() => den.close())

let orgId: string
let owner: Member
let member: Member

before(async () => {
  const org = await den.createOrg(await den.signUp("Choice Audit Owner"), "Choice audit workspace")
  orgId = org.orgId
  owner = org.owner
  member = await den.newMember(owner, orgId, "Choice Audit Member")
})

function choice(kind: string, extra: Record<string, unknown> = {}) {
  return { id: randomUUID(), at: new Date().toISOString(), kind, target: "run deploy-tool", field: "$DEPLOY_TOKEN", program: "example-cli", ...extra }
}

async function enableFeature(enabled: boolean) {
  const result = await den.setFeature(orgId, "privateValues", enabled)
  assert.equal(result.status, 200, summary(result))
}

async function eventsWith(action: string, as: Member = owner) {
  const call = den.as(as, orgId)
  const listed = await call("GET", `/v1/audit/operations?limit=50&action=${encodeURIComponent(action)}`)
  assert.equal(listed.status, 200, summary(listed))
  const operations = list(field(listed.body, "operations"))
  const events = await Promise.all(operations.map(async ({ id }) => {
    const result = await call("GET", `/v1/audit/operations/${text(id, "operation id")}/events?limit=50`)
    assert.equal(result.status, 200, summary(result))
    return list(field(result.body, "events"))
  }))
  return events.flat().filter((event) => event.action === action)
}

test("a choice is refused with the feature off", async () => {
  await enableFeature(false)
  const result = await den.as(member, orgId)("POST", PRIVATE_VALUE_EVENTS_ROUTE, choice("always_granted"))
  assert.equal(result.status, 404, summary(result))
  assert.equal(field(result.body, "error"), "feature_disabled")
  assert.deepEqual(await eventsWith("private_value.always_granted"), [])
})

test("a report with an unknown kind, or with anything beyond the named metadata, is refused", async () => {
  await enableFeature(true)
  const call = den.as(member, orgId)
  for (const body of [choice("always_everything"), choice("always_granted", { command: ["example-cli", "read", "fixture"] }), choice("always_granted", { value: "fixture-only-value" }), choice("always_granted", { url: "https://api.example.test/v1/keys?x=1" })]) {
    const result = await call("POST", PRIVATE_VALUE_EVENTS_ROUTE, body)
    assert.equal(result.status, 400, summary(result))
  }
  assert.deepEqual(await eventsWith("private_value.always_granted"), [])
})

test("each choice is recorded for the member who made it, with its kind, a target and a program name and nothing else", async () => {
  await enableFeature(true)
  for (const [kind, action, category] of [
    ["always_granted", "private_value.always_granted", "access"],
    ["always_revoked", "private_value.always_revoked", "access"],
    ["command_remembered", "private_value.command_remembered", "access"],
    ["command_forgotten", "private_value.command_forgotten", "access"],
    ["terminal_source_removed", "private_value.terminal_source_removed", "security"],
  ]) {
    const report = choice(kind)
    const result = await den.as(member, orgId)("POST", PRIVATE_VALUE_EVENTS_ROUTE, report)
    assert.equal(result.status, 200, summary(result))
    assert.deepEqual(result.body, { recorded: true })
    const events = await eventsWith(action)
    assert.equal(events.length, 1, action)
    const [event] = events
    assert.equal(event?.category, category)
    assert.equal(event?.outcome, "succeeded")
    assert.deepEqual(event?.actor, { type: "user", id: member.userId, memberId: member.memberId })
    assert.ok(list(event?.resources).some((resource) => resource.type === "private_value_choice" && resource.id === report.id && resource.relationship === "target"))
    assert.ok(list(event?.resources).some((resource) => resource.type === "organization" && resource.id === orgId && resource.relationship === "parent"))
    assert.deepEqual(field(event, "changes", "after"), { target: report.target, field: report.field, program: report.program })
  }
})

test("each layered choice records its label, setting and audit category", async () => {
  await enableFeature(true)
  for (const kind of ["hands_off_enabled", "hands_off_disabled", "ask_setting_changed", "ask_anyway_set", "ask_anyway_cleared", "access_requested", "access_request_withdrawn"]) {
    const report = choice(kind, { secret: "DEPLOY_TOKEN", setting: "per_chat" })
    const result = await den.as(member, orgId)("POST", PRIVATE_VALUE_EVENTS_ROUTE, report)
    assert.equal(result.status, 200, summary(result))
    assert.deepEqual(result.body, { recorded: true })
    const [event] = await eventsWith(`private_value.${kind}`)
    assert.equal(event?.category, kind === "access_requested" ? "security" : "access")
    assert.deepEqual(field(event, "changes", "after"), {
      target: report.target, field: report.field, program: report.program, secretName: "DEPLOY_TOKEN", setting: "per_chat",
    })
  }
})

test("a fill reports how long the member's approval held", async () => {
  await enableFeature(true)
  const report = { id: randomUUID(), at: new Date().toISOString(), site: "https://login.example.test", field: "Password", source: "command", program: "example-cli", result: "filled", approval: "always" }
  const result = await den.as(member, orgId)("POST", PRIVATE_VALUE_FILLS_ROUTE, report)
  assert.equal(result.status, 200, summary(result))
  const events = await eventsWith("private_value.filled")
  assert.equal(field(events.at(-1), "changes", "after", "approval"), "always")
  const unknown = await den.as(member, orgId)("POST", PRIVATE_VALUE_FILLS_ROUTE, { ...report, id: randomUUID(), approval: "forever" })
  assert.equal(unknown.status, 400, summary(unknown))
})

test("a member without audit access cannot read what was recorded", async () => {
  await enableFeature(true)
  const listed = await den.as(member, orgId)("GET", "/v1/audit/operations?limit=5&action=private_value.always_granted")
  assert.equal(listed.status, 403, summary(listed))
})
