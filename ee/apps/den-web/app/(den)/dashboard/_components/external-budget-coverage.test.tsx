import assert from "node:assert/strict";
import { after, test } from "node:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { GatewayTrueFoundryStatus } from "@openwork/types/den/gateway";
import type { GatewayExternalBudget, GatewayUsageLimitPolicy, GatewayUsageStatus } from "@openwork/types/den/gateway-usage-limits";
import { act } from "react";

GlobalRegistrator.register({ url: "https://web.example.test" });
const previous = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
after(() => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previous);
  return GlobalRegistrator.unregister();
});

test("upfront pricing remains available in both model selection modes without editing access", async () => {
  const [{ createRoot }, { TrueFoundryModelsCard }] = await Promise.all([
    import("react-dom/client"), import("./truefoundry-provider-screen"),
  ]);
  const status: GatewayTrueFoundryStatus = {
    controlPlaneUrl: null, gatewayBaseUrl: null, createMissingUsers: false, trackUsageCosts: false, budgetAuthority: "openwork", hasAdminKey: true,
    lastSyncedAt: null, lastSyncError: null, activeOpenWorkLimits: { provider: false, organization: false },
    modelCount: 4, availableModels: [{ id: "private", name: "Model one" }, { id: "expired", name: "Model two" }, { id: "route", name: "Model three" }, { id: "unknown", name: "Model four" }],
    selectedModelIds: null, activeMemberCount: 0, createdUserCount: 0, attentionCount: 0, attention: [],
    pricingCoverage: [
      { modelId: "private", status: "priced", source: "private_manifest", freshness: "cached", reason: null },
      { modelId: "expired", status: "unpriced", source: "public_catalog", freshness: "expired", reason: "cache_expired" },
      { modelId: "route", status: "target_dependent", source: "mixed", freshness: "current", reason: "different_rates" },
      { modelId: "unknown", status: "unpriced", source: "none", freshness: "unknown", reason: "rate_missing" },
    ],
  };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const saves: unknown[] = [];
  try {
    await act(async () => root.render(<TrueFoundryModelsCard status={status} busy={false} saving={false} onSave={(ids) => saves.push(ids)} />));
    const details = host.querySelector<HTMLDetailsElement>('[data-testid="truefoundry-pricing-coverage"]');
    assert.ok(details);
    assert.equal(details.open, false);
    assert.match(details.querySelector("summary")?.textContent ?? "", /1 priced, 2 without a price, 1 varies by route/);
    details.open = true;
    const picker = host.querySelector<HTMLInputElement>('[data-testid="gateway-models-pick"]');
    assert.ok(picker);
    await act(async () => picker.click());
    assert.equal(picker.checked, true);
    assert.equal(details.open, true);
    assert.match(details.textContent ?? "", /TrueFoundry contract rate, Last verified price/);
    assert.match(details.textContent ?? "", /Public list price, Price expired/);
    assert.match(details.textContent ?? "", /Public and contract rates, Current/);
    assert.match(details.textContent ?? "", /Model fourNo priceNot verified/);
    assert.deepEqual(saves, []);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

test("directory keeps local sources, inactive provider limits and mixed exclusions", async () => {
  const [{ renderToStaticMarkup }, { DirectoryLimits }, { asInferenceProvider }, { directoryExternalCoverage }, { providerLimitDecision }] = await Promise.all([
    import("react-dom/server"), import("./gateway-users-teams-section"), import("./inference-provider-request"),
    import("./gateway-directory-data"), import("./gateway-limit-editor-screen"),
  ]);
  const matrix = {
    status: "active", credentialMode: "member", modelGroups: [{ id: "group", name: "Models", description: null, status: "active", modelIds: [] }],
    credentialSets: ["org", "member"].map((mode) => ({ id: mode, name: mode, credentialMode: mode, status: "active", configured: true, credentialStatus: "ready" })),
    accessGrants: ["org", "member"].map((mode) => ({ id: mode, modelGroupId: "group", credentialSetId: mode, audience: { type: "organization" } })),
  };
  const clean = { lastSyncedAt: null, lastSyncError: null, modelCount: 0, teamCount: 0, connectedMemberCount: 0 };
  const providers = [
    { ...matrix, id: "delegated", name: "Remote provider", providerId: "truefoundry", truefoundry: { ...clean, budgetAuthority: "provider", controlPlaneUrl: null, gatewayBaseUrl: null, hasAdminKey: true } },
    { ...matrix, id: "mixed", name: "Mixed provider", providerId: "litellm", litellm: { ...clean, mode: "member", baseUrl: null, spendTracking: false, hasSyncKey: true } },
    { ...matrix, id: "untracked", name: "Tracking-off provider", providerId: "truefoundry", truefoundry: { ...clean, budgetAuthority: "openwork", controlPlaneUrl: null, gatewayBaseUrl: null, hasAdminKey: true } },
  ].map((raw) => {
    const provider = asInferenceProvider(raw);
    assert.ok(provider?.modelGroups && provider.credentialSets && provider.accessGrants);
    return { ...provider, modelGroups: provider.modelGroups, credentialSets: provider.credentialSets, accessGrants: provider.accessGrants };
  });
  const limit = { id: "all", name: "Everyone", hardLimit: true, allowRequestReset: false, revision: 1,
    limits: [{ timeframe: "day", costLimitMicroUsd: 5_000_000 }], assignments: [{ id: "assigned", organization: true, memberId: null, teamId: null }],
  } satisfies GatewayUsageLimitPolicy;
  const subject = { type: "team", teamId: "team" } as const;
  const markup = renderToStaticMarkup(<DirectoryLimits policies={[limit, { ...limit, id: "remote", providerId: "delegated" }, { ...limit, id: "mixed-only", providerId: "mixed" }]}
    subject={subject} providers={providers} teams={[]} each />);
  assert.match(markup, /From Everyone/);
  assert.match(markup, /Remote provider: Inactive limit/);
  assert.match(markup, /Excludes Remote provider \(provider budgets\)/);
  assert.match(markup, /Excludes Tracking-off provider \(cost tracking off\)/);
  assert.match(markup, /Excludes requests without cost tracking from Mixed provider/);
  assert.doesNotMatch(markup, /Mixed provider: Inactive limit/);
  const mixed = providers[1];
  assert.ok(mixed);
  assert.deepEqual(directoryExternalCoverage(mixed, subject), { mode: "untracked", partial: true });
  const delegated = providers[0];
  assert.ok(delegated?.truefoundry);
  const local = { ...delegated, truefoundry: { ...delegated.truefoundry, budgetAuthority: "openwork" as const, trackUsageCosts: true } };
  const current = { data: [local, mixed], isPending: false, isFetching: false, isError: false };
  assert.equal(providerLimitDecision(current, local.id).saveBlocked, false);
  const refreshed = await new Promise<typeof delegated>((resolve) => {
    const refreshing = providerLimitDecision({ ...current, isFetching: true }, local.id);
    assert.equal(refreshing.saveBlocked, true);
    assert.equal(refreshing.bypassed, null);
    resolve(delegated);
  });
  const after = { ...current, data: [refreshed, mixed] };
  assert.equal(providerLimitDecision(after, local.id).bypassed?.mode, "delegated");
  assert.equal(providerLimitDecision(after, local.id).saveBlocked, true);
  assert.equal(providerLimitDecision(after, mixed.id).saveBlocked, false);
  assert.equal(providerLimitDecision(after, mixed.id).selectedExclusion?.partial, true);
});

const now = "2026-12-14T00:00:00.000Z";
const bucket = {
  id: "bucket", timeframe: "day", policyId: "policy", policyName: "Daily limit", baseAllowanceMicroUsd: 1_000_000,
  extensionMicroUsd: 0, allowanceMicroUsd: 1_000_000, usedMicroUsd: 0, remainingMicroUsd: 1_000_000,
  resetAt: now, hardLimit: true, allowRequestReset: false, canRequestReset: false, resetRequestStatus: null,
} satisfies GatewayUsageStatus["buckets"][number];

for (const mode of ["delegated", "untracked", "local", "error", "external-only"] as const) {
  test(`Home, My Usage and Person show ${mode} spend-limit state without reading activity`, async () => {
    const [{ createRoot }, { Spend }, { SpendLimits }, { PersonLimit }] = await Promise.all([
      import("react-dom/client"), import("../_features/member-home/member-home-screen"),
      import("../_features/my-usage/my-usage-screen"), import("./gateway-person-screen"),
    ]);
    const budgets: GatewayExternalBudget[] = mode === "delegated" || mode === "untracked" || mode === "external-only"
      ? [{ providerId: "external", providerName: "Fixture connection", providerKind: "truefoundry", mode: mode === "untracked" ? "untracked" : "delegated", portalUrl: "https://provider.example.test" }] : [];
    const hasDefault = budgets.length > 0 && mode !== "external-only";
    const status: GatewayUsageStatus = { organizationId: "org", memberId: "member", serverTime: now, state: hasDefault ? "within_limit" : "unlimited",
      coverage: { complete: true, unpricedRequests: 0 }, externalBudgets: budgets, buckets: hasDefault ? [bucket] : [],
      providers: budgets.length ? [{ providerId: "external", providerName: "Fixture connection", state: "within_limit", buckets: [{ ...bucket, id: "external-bucket" }] }] : [],
    };
    const calls: string[] = [];
    let release = () => {};
    const barrier = new Promise<void>((resolve) => { release = resolve; });
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (input) => {
      const url = input instanceof Request ? input.url : String(input);
      calls.push(url);
      if (url.includes("usage-limit-policies")) return Response.json({ policies: [] });
      await barrier;
      return mode === "error" ? Response.json({ message: "Refresh to try again." }, { status: 503 }) : Response.json(status);
    };
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    try {
      await act(async () => root.render(<QueryClientProvider client={client}>
        <Spend orgId="org" orgSlug={null} /><SpendLimits orgId="org" /><PersonLimit orgId="org" orgSlug={null} memberId="member" teams={[]} />
      </QueryClientProvider>));
      assert.doesNotMatch(host.textContent ?? "", /No limit/);
      await act(async () => release());
      for (let i = 0; i < 20 && !/No limit|Fixture connection|Refresh to try again/.test(host.textContent ?? ""); i++) {
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
      }
      if (mode === "local") assert.match(host.textContent ?? "", /No limit/);
      else assert.doesNotMatch(host.textContent ?? "", /No limit/);
      if (budgets.length) {
        assert.equal(host.querySelectorAll('[data-testid="external-budget-rows"]').length, 3);
        assert.equal(host.querySelectorAll('a[href="https://provider.example.test"]').length, 3);
        assert.equal(host.textContent?.match(/Default OpenWork limit/g)?.length ?? 0, hasDefault ? 3 : 0);
        assert.match(host.textContent ?? "", mode === "untracked" ? /Not limited by OpenWork/ : /Budgets managed in TrueFoundry/);
        assert.match(host.textContent ?? "", /OpenWork limit inactive/);
      }
      if (mode === "error") assert.match(host.textContent ?? "", /Refresh to try again/);
      assert.equal(calls.some((url) => url.includes("/gateway/usage/me")), false);
    } finally {
      release();
      await act(async () => root.unmount());
      client.clear();
      host.remove();
      globalThis.fetch = realFetch;
    }
  });
}
