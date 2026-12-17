import assert from "node:assert/strict"
import { test } from "node:test"
import { activationStateSchema } from "@openwork/types/den/activation"
import { computeActivationState, type ActivationFacts } from "../src/activation-steps.js"

const facts: ActivationFacts = {
  firstResponse: { done: true, durationMs: null },
  invite: { canInvite: false, invitedByMe: 0, teammates: 1, joined: 2, pending: 0 },
  skillUsed: false,
  ownProvider: { reportedOnDevice: false, addedProviderName: null, orgProvided: false, canConfigure: false },
  gateway: { canManage: false, hasProvider: false, providerName: null },
  readyConnectionName: null,
  connectionOnDevice: false,
  localSetup: true,
  ownerName: null,
  dismissed: false,
}

function step(input: ActivationFacts, id: "invite_teammate" | "own_provider") {
  return activationStateSchema.parse(computeActivationState(input)).steps.find((item) => item.id === id)
}

test("invite applicability reflects permission even when existing teammates complete the legacy step", () => {
  assert.equal(step(facts, "invite_teammate")?.done, true)
  assert.equal(step(facts, "invite_teammate")?.applicable, false)
  const inviter = { ...facts, invite: { ...facts.invite, canInvite: true } }
  assert.equal(step(inviter, "invite_teammate")?.done, false)
  assert.equal(step(inviter, "invite_teammate")?.applicable, true)
})

test("provider applicability recognizes a usable setup or permission to configure", () => {
  assert.equal(step(facts, "own_provider")?.done, true)
  assert.equal(step(facts, "own_provider")?.applicable, false)
  for (const overrides of [{ canConfigure: true }, { orgProvided: true }, { reportedOnDevice: true }, { addedProviderName: "Provider" }]) {
    const input = { ...facts, ownProvider: { ...facts.ownProvider, ...overrides } }
    assert.equal(step(input, "own_provider")?.applicable, true)
  }
})
