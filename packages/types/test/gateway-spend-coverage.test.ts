import assert from "node:assert/strict"
import { test } from "node:test"
import { gatewaySpendCoverage } from "../src/den/gateway-usage.ts"

const usage = { totalCostMicroUsd: 4_250_000, unpricedRequests: 0, requestCount: 4, totalTokens: 1_000 }

test("a total is complete when every request has a price", () => {
  assert.equal(gatewaySpendCoverage(usage), "complete")
})

test("a total that leaves out unpriced requests is partial, not complete", () => {
  assert.equal(gatewaySpendCoverage({ ...usage, unpricedRequests: 3 }), "partial")
  assert.equal(gatewaySpendCoverage({ ...usage, unpricedRequests: null }), "partial")
})

test("spend is unknown, never $0, when no request had a price", () => {
  assert.equal(gatewaySpendCoverage({ ...usage, totalCostMicroUsd: 0, unpricedRequests: 4 }), "unknown")
  assert.equal(gatewaySpendCoverage({ ...usage, totalCostMicroUsd: 0, unpricedRequests: null, requestCount: undefined }), "unknown")
})

test("a period with no activity has nothing missing", () => {
  assert.equal(gatewaySpendCoverage({ totalCostMicroUsd: 0, unpricedRequests: null, requestCount: 0, totalTokens: 0 }), "complete")
})
