import assert from "node:assert/strict"
import test from "node:test"
import { PRIVATE_VALUE_EVENT_KINDS, privateValueEventReportSchema, privateValueFillReportSchema } from "@openwork/types/den/private-value-fills"
import { domainChangeEventTypes, domainEventCategories } from "../src/audit/domain/catalog.js"
import { privateValueChangeEvent, privateValueFillEvent } from "../src/audit/domain/private-values.js"
import { AUDIT_TEXT_WITHHELD } from "../src/audit/domain/snapshot.js"

const ORGANIZATION = "org_fixture"
const at = "2026-01-05T17:04:00.000Z"

test("every kind of choice a member can keep or end has its own audit event, and each is in the catalog", () => {
  const actions = PRIVATE_VALUE_EVENT_KINDS.map((kind) => privateValueChangeEvent(ORGANIZATION, { id: `fixture-${kind}`, at, kind })?.action)
  assert.deepEqual(actions, ["private_value.always_granted", "private_value.always_revoked", "private_value.command_remembered", "private_value.command_forgotten", "private_value.terminal_source_removed"])
  for (const action of actions) {
    assert.ok(action && domainChangeEventTypes.includes(action), action)
    assert.equal(domainEventCategories[action ?? ""], action === "private_value.terminal_source_removed" ? "security" : "access")
  }
})

test("a choice records its target, field and program for one report, and withholds anything that looks like a credential", () => {
  const event = privateValueChangeEvent(ORGANIZATION, { id: "fixture-report-1", at, kind: "always_granted", target: "run deploy-tool", field: "$DEPLOY_TOKEN", program: "example-cli" })
  assert.ok(event)
  assert.equal(event.outcome, "succeeded")
  assert.equal(event.idempotencyKey, "private_value_choice:fixture-report-1")
  assert.deepEqual(event.resources, [{ type: "private_value_choice", id: "fixture-report-1", relationship: "target", label: "run deploy-tool" }, { type: "organization", id: ORGANIZATION, relationship: "parent" }])
  assert.equal(JSON.stringify(event).includes("deploy-tool"), true)

  const leaked = privateValueChangeEvent(ORGANIZATION, { id: "fixture-report-2", at, kind: "always_granted", target: "POST https://user:fixture-pass@api.example.test", field: "header Authorization", program: "Bearer fixture-only-token-value" })
  assert.ok(leaked)
  assert.doesNotMatch(JSON.stringify(leaked), /fixture-pass|fixture-only-token-value/)
  assert.match(JSON.stringify(leaked), new RegExp(AUDIT_TEXT_WITHHELD.replace(/[[\]]/g, "\\$&")))
})

test("the report schema takes the named metadata alone: no value, command, argument, URL or body can ride along", () => {
  const report = { id: "fixture-report-3", at, kind: "command_remembered", program: "example-cli" }
  assert.deepEqual(privateValueEventReportSchema.parse(report), report)
  for (const extra of [{ value: "fixture-only-value" }, { command: ["example-cli", "read"] }, { args: ["--reveal"] }, { url: "https://api.example.test/x" }, { body: "{}" }, { site: "https://app.example.test" }]) {
    assert.equal(privateValueEventReportSchema.safeParse({ ...report, ...extra }).success, false, JSON.stringify(extra))
  }
  for (const bad of [{ ...report, kind: "always" }, { ...report, at: "yesterday" }, { ...report, id: "short" }, { ...report, target: "x".repeat(301) }, { ...report, program: "" }]) {
    assert.equal(privateValueEventReportSchema.safeParse(bad).success, false, JSON.stringify(bad))
  }
})

test("a fill may say how long the approval held, and an older desktop that does not say is still accepted", () => {
  const fill = { id: "fixture-report-4", at, site: "https://login.example.test", field: "Password", source: "command", program: "example-cli", result: "filled" } as const
  assert.equal(privateValueFillReportSchema.safeParse(fill).success, true)
  for (const approval of ["once", "chat", "always"] as const) {
    const event = privateValueFillEvent(ORGANIZATION, privateValueFillReportSchema.parse({ ...fill, approval }))
    assert.deepEqual(event?.changes.after, { site: fill.site, fields: [{ field: "Password", source: "command", program: "example-cli" }], approval })
  }
  assert.deepEqual(privateValueFillEvent(ORGANIZATION, fill)?.changes.after, { site: fill.site, fields: [{ field: "Password", source: "command", program: "example-cli" }] })
  assert.equal(privateValueFillReportSchema.safeParse({ ...fill, approval: "forever" }).success, false)
})
