import assert from "node:assert/strict";
import { test } from "node:test";
import type { GatewayTrueFoundryStatus } from "@openwork/types/den/gateway";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { DenFlowProvider } from "../../_providers/den-flow-provider";
import { OrgDashboardProvider } from "../_providers/org-dashboard-provider";
import type { DenInferenceProviderDetails } from "./inference-provider-request";
import { TrueFoundryProviderScreen } from "./truefoundry-provider-screen";

const availableModels = Array.from({ length: 8 }, (_, index) => ({ id: `virtual/model-${index + 1}`, name: `Model ${index + 1}` }));
const warning = "TrueFoundry denied model integration reads (403). Ask your tenant admin to restore read access for this virtual account, then click Sync.";

function screen(overrides: Partial<GatewayTrueFoundryStatus> = {}) {
  const status: GatewayTrueFoundryStatus = {
    availableModels, selectedModelIds: null, modelCount: 8,
    pricingCoverage: availableModels.map(({ id }) => ({ modelId: id, status: "unpriced", source: "none", freshness: "unknown", reason: "rate_missing" })),
    discoveryWarning: warning, trackUsageCosts: true, budgetAuthority: "openwork",
    activeOpenWorkLimits: { provider: false, organization: false }, controlPlaneUrl: null, gatewayBaseUrl: null,
    hasAdminKey: true, lastSyncError: null, lastSyncedAt: null, createMissingUsers: false,
    activeMemberCount: 0, createdUserCount: 0, attentionCount: 0, attention: [], ...overrides,
  };
  const provider: DenInferenceProviderDetails = {
    id: "test-provider", providerId: "truefoundry", name: "TrueFoundry", credentialMode: "member", status: "active",
    updatedAt: null, providerConfig: {}, modelIds: null, catalogWarning: null, settings: {}, models: [], credentialStatus: "ready",
    access: null, credentials: null, oauthClientId: null, hasOauthClientSecret: false, oauthCallbackUrl: null,
    modelGroups: [], credentialSets: [], accessGrants: [], authorizationRequests: [], litellm: null, truefoundry: status,
    custom: null, catalogModels: [],
  };
  const noop = () => {};
  return renderToStaticMarkup(<AppRouterContext.Provider value={{ bfcacheId: "test", back: noop, forward: noop, refresh: noop, push: noop, replace: noop, prefetch: noop }}>
    <QueryClientProvider client={new QueryClient()}>
      <DenFlowProvider><OrgDashboardProvider>
        <TrueFoundryProviderScreen provider={provider} reload={async () => {}} />
      </OrgDashboardProvider></DenFlowProvider>
    </QueryClientProvider>
  </AppRouterContext.Provider>);
}

for (const { name, overrides, coverage, blocking } of [
  { name: "OpenWork limits", overrides: {}, coverage: "0 of 8 selected models have an upfront price.", blocking: true },
  { name: "provider budgets", overrides: { budgetAuthority: "provider" }, coverage: "0 of 8 selected models have an upfront price.", blocking: false },
  { name: "full cached coverage", overrides: { selectedModelIds: [availableModels[0].id], pricingCoverage: [{ modelId: availableModels[0].id, status: "priced", source: "public_catalog", freshness: "cached", reason: null }] }, coverage: "1 of 1 selected model has an upfront price.", blocking: false },
] satisfies { name: string; overrides: Partial<GatewayTrueFoundryStatus>; coverage: string; blocking: boolean }[]) {
  test(`403 feedback appears once inside cost tracking & budget enforcement for ${name}`, () => {
    const html = screen(overrides);
    const budget = html.match(/<fieldset[^>]*><legend[^>]*>Cost tracking &amp; budget enforcement<\/legend>.*?<\/fieldset>.*?<\/fieldset>/)?.[0];
    assert.ok(budget);
    assert.ok(budget.includes(`<strong class="font-medium text-gray-900">${coverage}</strong>`));
    assert.ok(budget.includes(`${warning}${blocking ? " Or select Provider budgets (TrueFoundry) above." : ""}</p>`));
    assert.equal(html.split(warning).length, 2);
    assert.equal(html.split(coverage).length, 2);
    assert.equal(budget.includes("Models without an upfront price cannot run under hard OpenWork limits."), blocking);
    assert.doesNotMatch(html, /Review provider budgets|truefoundry-budget-enforcement/);
  });
}
