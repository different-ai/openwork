import assert from "node:assert/strict"
import { test } from "node:test"
import { isSingleOrgOwnerEmailEligible, resolveSingleOrgMembershipRole } from "../src/single-org-policy.js"

const ownerEmail = "owner@example.test"
const setupEmail = " Agent+setup@AGENTS.OPENWORK.INVALID "

test("singleton enrollment rejects absent and setup identities regardless of owner count", () => {
  for (const email of [undefined, null, " ", setupEmail]) {
    for (const ownerEmails of [[], [setupEmail.trim().toLowerCase()]]) {
      assert.equal(isSingleOrgOwnerEmailEligible({ email, ownerEmails }), false)
      for (const activeOwnerCount of [0, 1]) {
        assert.equal(resolveSingleOrgMembershipRole({ email, ownerEmails, activeOwnerCount }), null)
      }
    }
  }
})

test("singleton enrollment preserves first-owner and established-member policy for people", () => {
  const role = (email: string, ownerEmails: string[], activeOwnerCount: number) =>
    resolveSingleOrgMembershipRole({ email, ownerEmails, activeOwnerCount })
  assert.equal(role(ownerEmail, [], 0), "owner")
  assert.equal(role(" OWNER@EXAMPLE.TEST ", [ownerEmail], 0), "owner")
  assert.equal(role("member@example.test", [ownerEmail], 0), null)
  assert.equal(role("member@example.test", [ownerEmail], 1), "member")
})
