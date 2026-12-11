import assert from "node:assert/strict"
import { test } from "node:test"
import { decideSandboxBackend } from "@openwork/types/den/sandbox-link"
import { sandboxSessionFields } from "../src/sandbox-link/runner-session.js"

const orgId = "org_example"
const userId = "usr_example"

test("a deployment link enables an agent computer even without an organization link", async () => {
  const fields = await sandboxSessionFields(orgId, userId, async (organizationId, use) => {
    assert.equal(organizationId, orgId)
    assert.equal(use, "agent_computer")
    return { ...decideSandboxBackend({ use, organizationLink: false, deploymentLink: true, gateOn: true }), managedBy: null }
  })
  assert.deepEqual(fields, { differentlyOrganizationId: orgId, differentlyUserId: userId })
})

test("agent session placement does not require a user ID", async () => {
  const fields = await sandboxSessionFields(orgId, undefined, async (_organizationId, use) => ({
    ...decideSandboxBackend({ use, organizationLink: true, deploymentLink: false, gateOn: true }), managedBy: "admin",
  }))
  assert.deepEqual(fields, { differentlyOrganizationId: orgId })
})

test("an unsupported decision never puts Differently fields on a session", async () => {
  const decision = decideSandboxBackend({ use: "cloud_computer", organizationLink: true, deploymentLink: true, gateOn: true })
  const fields = await sandboxSessionFields(orgId, userId, async () => ({ ...decision, managedBy: "admin" }))
  assert.equal(decision.reason, "not_supported")
  assert.deepEqual(fields, {})
})
