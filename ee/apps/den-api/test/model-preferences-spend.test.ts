import assert from "node:assert/strict"
import { test } from "node:test"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import type { GatewayUsageBucket, GatewayUsageStatus } from "@openwork/types/den/gateway-usage-limits"
import type { PreferenceMember } from "@openwork/types/den/model-preferences"
import { createPreferenceSpend } from "../src/model-preferences/spend.js"

const providerId = createDenTypeId("inferenceProvider")
const otherProviderId = createDenTypeId("inferenceProvider")
const member: PreferenceMember = {
  organizationId: createDenTypeId("organization"), memberId: createDenTypeId("member"),
  userId: createDenTypeId("user"), email: "member@example.com", teams: [],
}
const scope = { organizationId: member.organizationId, memberId: member.memberId }
const serverTime = "2026-12-17T12:00:00.000Z"
const exhausted: GatewayUsageBucket = {
  id: "month", timeframe: "month", policyId: "default", policyName: "Everyone",
  baseAllowanceMicroUsd: 50_000_000, extensionMicroUsd: 12_500_000, allowanceMicroUsd: 62_500_000,
  usedMicroUsd: 62_500_000, remainingMicroUsd: 0, resetAt: "2027-01-01T05:00:00.000Z",
  hardLimit: true, allowRequestReset: true, canRequestReset: true, resetRequestStatus: null,
}
const soft = { ...exhausted, policyName: "Provider warning", timeframe: "week", hardLimit: false } as const
const status = (overrides: Partial<GatewayUsageStatus> = {}): GatewayUsageStatus => ({
  ...scope, serverTime, coverage: { complete: false, unpricedRequests: 0, captureEnabled: true },
  state: "blocked", buckets: [exhausted], providers: [], ...overrides,
})
const unverified = { state: "unverified", buckets: [] }
const noExternalBudget = async () => false

test("checks the acting membership and its specific provider; soft overage does not block", async () => {
  const spend = createPreferenceSpend({
    async status(input) {
      assert.deepEqual(input, scope)
      return status({ providers: [
        { providerId: otherProviderId, providerName: "Other", state: "blocked", buckets: [exhausted] },
        { providerId, providerName: "Selected", state: "over_limit", buckets: [soft] },
      ] })
    },
    async hasExternalBudget(input, provider) {
      assert.deepEqual(input, scope)
      assert.equal(provider, providerId)
      return false
    },
  })
  assert.deepEqual(await spend(member, providerId), {
    state: "ok", buckets: [{ name: "Provider warning", timeframe: "week", usedMicroUsd: 62_500_000, allowanceMicroUsd: 62_500_000, hardLimit: false }],
  })
})

test("hard provider exhaustion blocks even when the default scope is unlimited", async () => {
  const spend = createPreferenceSpend({
    async status() { return status({ state: "unlimited", buckets: [], providers: [
      { providerId, providerName: "Selected", state: "blocked", buckets: [exhausted] },
    ] }) },
    hasExternalBudget: noExternalBudget,
  })
  assert.equal((await spend(member, providerId)).state, "blocked")
})

test("without a matching provider scope, uses the default hard stop and effective allowance", async () => {
  const spend = createPreferenceSpend({
    async status() { return status({ providers: [
      { providerId: otherProviderId, providerName: "Other", state: "over_limit", buckets: [soft] },
    ] }) },
    hasExternalBudget: noExternalBudget,
  })
  assert.deepEqual(await spend(member, providerId), {
    state: "blocked", buckets: [{ name: "Everyone", timeframe: "month", usedMicroUsd: 62_500_000, allowanceMicroUsd: 62_500_000, hardLimit: true }],
  })
})

test("allows verified absence of limits and refuses disabled capture even without a limit", async () => {
  for (const captureEnabled of [true, false]) {
    const spend = createPreferenceSpend({
      async status() { return status({ state: "unlimited", buckets: [], coverage: { complete: false, unpricedRequests: 0, captureEnabled } }) },
      hasExternalBudget: noExternalBudget,
    })
    assert.deepEqual(await spend(member, providerId), { state: captureEnabled ? "ok" : "unverified", buckets: [] })
  }
})

test("does not project local allowance against a delegated or untracked provider", async () => {
  const spend = createPreferenceSpend({ status: async () => status(), hasExternalBudget: async () => true })
  assert.deepEqual(await spend(member, providerId), unverified)
})

test("fails closed when limits or provider coverage can't be read or the snapshot scope doesn't match", async () => {
  const unreadable = async () => { throw new Error("unavailable") }
  for (const reads of [
    { status: unreadable, hasExternalBudget: noExternalBudget },
    { status: async () => status(), hasExternalBudget: unreadable },
    { status: async () => status({ memberId: createDenTypeId("member") }), hasExternalBudget: noExternalBudget },
    { status: async () => status({ organizationId: createDenTypeId("organization") }), hasExternalBudget: noExternalBudget },
    { status: async () => status({ providers: undefined }), hasExternalBudget: noExternalBudget },
    { status: async () => status({ coverage: { complete: false, unpricedRequests: 0 } }), hasExternalBudget: noExternalBudget },
  ]) {
    assert.deepEqual(await createPreferenceSpend(reads)(member, providerId), unverified)
  }
  const read = createPreferenceSpend({ status: async () => status(), hasExternalBudget: noExternalBudget })
  assert.deepEqual(await read(member, "not-a-provider"), unverified)
})
