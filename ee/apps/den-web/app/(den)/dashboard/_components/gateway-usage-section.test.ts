import assert from "node:assert/strict";
import { test } from "node:test";
import { initialUsageMetric } from "./gateway-usage-section";

test("an organization with recorded spend opens Usage on cost", () => {
  assert.equal(initialUsageMetric({ totalCostMicroUsd: 12_500_000 }), "cost");
});

test("an organization without recorded spend opens Usage on tokens", () => {
  assert.equal(initialUsageMetric({ totalCostMicroUsd: 0 }), "tokens");
});
