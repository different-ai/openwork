import assert from "node:assert/strict";
import { test } from "node:test";
import type { GatewayTrueFoundryModelPricing, GatewayTrueFoundryStatus } from "@openwork/types/den/gateway";
import { renderToStaticMarkup } from "react-dom/server";
import { TrueFoundrySyncFeedback } from "./truefoundry-provider-screen";

const modelIds = Array.from({ length: 9 }, (_, index) => `virtual/model-${index + 1}`);
const warning = "TrueFoundry denied model integration reads (403). Ask your tenant admin to restore read access for this virtual account, then click Sync.";

function feedback(coverage: GatewayTrueFoundryModelPricing[], overrides: Partial<GatewayTrueFoundryStatus> = {}) {
  const status: GatewayTrueFoundryStatus = {
    availableModels: modelIds.map((id) => ({ id, name: id })), selectedModelIds: modelIds.slice(0, 8), modelCount: 8,
    pricingCoverage: coverage, discoveryWarning: warning, trackUsageCosts: true, budgetAuthority: "openwork",
    activeOpenWorkLimits: { provider: false, organization: false }, controlPlaneUrl: null, gatewayBaseUrl: null,
    hasAdminKey: true, lastSyncError: null, lastSyncedAt: null, createMissingUsers: false,
    activeMemberCount: 0, createdUserCount: 0, attentionCount: 0, attention: [], ...overrides,
  };
  return renderToStaticMarkup(<TrueFoundrySyncFeedback status={status} notice="Synced 8 models." />);
}

function prices(priced: number): GatewayTrueFoundryModelPricing[] {
  return modelIds.map((modelId, index) => {
    if (index < priced || index === 8) return { modelId, status: "priced", source: "public_catalog", freshness: "cached", reason: null };
    if (index === 7) return { modelId, status: "target_dependent", source: "mixed", freshness: "current", reason: "different_rates" };
    return { modelId, status: "unpriced", source: "none", freshness: "unknown", reason: "rate_missing" };
  });
}

test("403 feedback shows selected coverage next to sync, with a link to budget controls", () => {
  const html = feedback(prices(0));
  assert.match(html, /<strong[^>]*>0 of 8 selected models have an upfront price\.<\/strong> Models without an upfront price cannot run under hard OpenWork limits\. Synced 8 models\.<\/p>/);
  assert.ok(html.includes(`<p>${warning} <a href="#truefoundry-budget-enforcement"`));
  assert.match(html, /focus-visible:ring-2[^>]*>Review provider budgets<\/a><\/p>/);
  assert.equal((html.match(/<p>/g) ?? []).length, 2);
  assert.doesNotMatch(html, /<details|key failed|[—·]/i);
});

test("cached prices count despite the warning, while route-dependent prices do not", () => {
  assert.match(feedback(prices(6)), /6 of 8 selected models have an upfront price/);
  assert.match(feedback(prices(6), { selectedModelIds: null }), /7 of 9 selected models have an upfront price/);
  assert.doesNotMatch(feedback(prices(6), { budgetAuthority: "provider" }), /cannot run/);
  assert.doesNotMatch(feedback(prices(6), { trackUsageCosts: false }), /cannot run/);
});

test("403 feedback shows full cached coverage without hard-limit copy or a budget link", () => {
  const html = feedback(prices(8));
  assert.match(html, /8 of 8 selected models have an upfront price\./);
  assert.ok(html.includes(warning));
  assert.doesNotMatch(html, /cannot run|Review provider budgets/);
});

test("unavailable coverage stays distinct from a known shortfall", () => {
  const html = feedback([], { pricingCoverage: undefined });
  assert.ok(html.includes(warning));
  assert.doesNotMatch(html, /selected models have an upfront price|cannot run|Review provider budgets/);
});

test("without a warning, only the shortfall is shown and there is no budget link", () => {
  assert.doesNotMatch(feedback(prices(8), { discoveryWarning: null }), /selected models have an upfront price/);
  const html = feedback(prices(6), { discoveryWarning: null });
  assert.match(html, /6 of 8 selected models have an upfront price/);
  assert.doesNotMatch(html, /Review provider budgets/);
});
