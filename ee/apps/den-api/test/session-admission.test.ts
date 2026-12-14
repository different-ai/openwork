import assert from "node:assert/strict"
import { test } from "node:test"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { checkFreshPrivilegedSession, hasFreshPrivilegedSession } from "../src/privileged-session.js"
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

test("fresh human sessions and API keys keep their step-up behavior", () => {
  const now = new Date()
  const session = { id: createDenTypeId("session"), createdAt: now }
  assert.equal(hasFreshPrivilegedSession({ session }, now), true)
  assert.equal(checkFreshPrivilegedSession({ session, apiKey: null }).ok, true)
  assert.equal(checkFreshPrivilegedSession({ session: null, apiKey: {
    id: createDenTypeId("apiKey"),
    configId: "fixture",
    referenceId: createDenTypeId("organization"),
    metadata: null,
    type: "standard",
    configScopes: [],
    configAreas: null,
  } }).ok, true)
})
