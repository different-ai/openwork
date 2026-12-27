import assert from "node:assert/strict"
import test from "node:test"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { recoverGatewayUsageRequest, settlementCostFact } from "../src/gateway-usage-settlement.ts"
import type { UsageTx } from "../src/gateway-usage-read.ts"
import { GatewayRequestLogTable as Log } from "../src/schema/inference.ts"
import { GatewayUsageChargeTable as Charge, GatewayUsageEventTable as Event, GatewayUsageTrackingTable as Tracking } from "../src/schema/gateway-usage-limits.ts"
import { MemberTable } from "../src/schema/org.ts"


const completed_at = new Date("2026-11-30T12:00:00Z")

test("unattributed usage finalizes without a debit and counts as unpriced", () => {
  assert.deepEqual(settlementCostFact({
    outcome: "ok", cost_micro_usd: null, completed_at,
    metadata: { cost_source: "unknown", cost_complete: false },
  }), { costMicroUsd: null, unpricedRequests: 1, complete: false, finalized: true, source: "unknown" })
})

test("reported zero is complete and not an unpriced request", () => {
  assert.deepEqual(settlementCostFact({
    outcome: "ok", cost_micro_usd: 0, completed_at,
    metadata: { cost_source: "upstream", cost_complete: true },
  }), { costMicroUsd: 0, unpricedRequests: 0, complete: true, finalized: true, source: "upstream" })
})

test("admission denial is not unpriced upstream usage", () => {
  assert.deepEqual(settlementCostFact({
    outcome: "rejected", cost_micro_usd: null, completed_at,
    metadata: { cost_source: "unknown", cost_complete: false },
  }), { costMicroUsd: 0, unpricedRequests: 0, complete: true, finalized: true, source: "not_dispatched" })
})


test("recovery finalizes a historical canonical upper-bound cost with its original source", async () => {
  const scope = { organizationId: createDenTypeId("organization"), memberId: createDenTypeId("member") }
  const requestId = "fixture-legacy-request"
  const now = new Date(completed_at.getTime() + 60_000)
  const canonical = {
    id: createDenTypeId("inferenceRequestLog"), organization_id: scope.organizationId, org_membership_id: scope.memberId,
    route: "org_provider", outcome: "ok", started_at: completed_at, completed_at, cost_micro_usd: 15_400,
    metadata: { cost_source: "route_upper_bound_estimate", cost_complete: true },
  }
  const event = { id: requestId, ...scope, admittedAt: completed_at, pendingCounted: false, finalized: false, source: "pending" }
  const reads = [
    [MemberTable, [{ id: scope.memberId }]], [MemberTable, [{ id: scope.memberId }]], [Tracking, []],
    [Log, [{ id: canonical.id }]], [Log, [canonical]], [Event, [{ id: requestId }]], [Event, [event]], [Charge, []],
  ] as const
  const writes: unknown[] = []
  let next = 0
  const tx = {
    select: () => ({ from: (table: unknown) => ({ where: () => {
      const read = reads[next++]
      assert.equal(table, read?.[0])
      const rows = read?.[1]
      return Object.assign(Promise.resolve(rows), { for: () => Promise.resolve(rows), limit: () => Promise.resolve(rows) })
    } }) }),
    update: (table: unknown) => ({ set: (values: unknown) => ({ where: async () => {
      assert.ok(table === Event || table === Log)
      writes.push({ table: table === Log ? "canonical" : "event", values })
    } }) }),
  } as unknown as UsageTx
  assert.equal(await recoverGatewayUsageRequest(tx, scope, requestId, completed_at, now), true)
  assert.equal(next, reads.length)
  assert.deepEqual(writes, [
    { table: "canonical", values: { metadata: { ...canonical.metadata, gateway_usage_pending: false } } },
    { table: "event", values: {
      ...event, costMicroUsd: 15_400, unpricedRequests: 0, complete: true, finalized: true,
      source: "route_upper_bound_estimate", settledAt: now,
    } },
  ])
})

test("private provider rates retain provenance in the settlement receipt", () => {
  assert.deepEqual(settlementCostFact({
    outcome: "ok", cost_micro_usd: 1480, completed_at,
    metadata: { cost_source: "provider_manifest", cost_complete: true },
  }), { costMicroUsd: 1480, unpricedRequests: 0, complete: true, finalized: true, source: "provider_manifest" })
})

test("an accepted clip has a fee even if delivery was interrupted, but a refusal releases it", () => {
  const row = { completed_at, cost_micro_usd: 20_000, metadata: { cost_source: "transcription_fee", cost_complete: false } }
  assert.deepEqual(settlementCostFact({ ...row, outcome: "client_aborted" }), {
    costMicroUsd: 20_000, unpricedRequests: 0, complete: false, finalized: true, source: "transcription_fee",
  })
  assert.deepEqual(settlementCostFact({ ...row, outcome: "rejected" }), {
    costMicroUsd: 0, unpricedRequests: 0, complete: true, finalized: true, source: "not_dispatched",
  })
})
