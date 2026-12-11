import assert from "node:assert/strict"
import test from "node:test"
import { settlementCostFact } from "../src/gateway-usage-settlement.ts"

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
