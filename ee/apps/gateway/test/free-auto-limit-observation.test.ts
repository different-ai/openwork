import assert from "node:assert/strict"
import { test } from "node:test"
import { freeInferenceWindow } from "@openwork/types/den/inference"

process.env.DATABASE_URL ??= "mysql://fixture:fixture@127.0.0.1:1/fixture"
process.env.DEN_DB_ENCRYPTION_KEY ??= "fixture-encryption-key-0000000000000000"
const { freeLimitObservationWindow } = await import("../src/free/shared/allowance.js")

const now = new Date("2026-12-03T18:00:00Z")
const week = freeInferenceWindow(now).start
const member = { kind: "member" as const, id: "user", memberId: "member", inferenceKeyId: "key", organizationId: "org" }
const guest = { kind: "installation" as const, id: "installation" }

test("a member refused by any shared budget that limits them is recorded against this week", () => {
  for (const code of ["anonymous_limit_exceeded", "free_org_budget_exhausted", "free_founder_budget_exhausted", "free_desktop_budget_exhausted"]) {
    assert.deepEqual(freeLimitObservationWindow(member, { personalLimit: null, code, now }), { start: week }, code)
  }
})

test("platform capacity, other refusals and open access are not a person's free limit", () => {
  for (const code of ["free_platform_budget_exhausted", "free_principal_rejected", "free_request_outside_budget", null]) {
    assert.equal(freeLimitObservationWindow(member, { personalLimit: null, code, now }), null, String(code))
  }
  assert.equal(freeLimitObservationWindow(guest, { personalLimit: null, code: "anonymous_capacity_exceeded", now }), null)
})

test("a reached personal window keeps its own start", () => {
  const start = new Date("2026-12-01T00:00:00Z")
  assert.deepEqual(freeLimitObservationWindow(guest, { personalLimit: { start }, code: "anonymous_limit_exceeded", now }), { start })
})
