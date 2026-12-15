import assert from "node:assert/strict";
import { after, test } from "node:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { GatewayTrueFoundryStatus } from "@openwork/types/den/gateway";
import type { GatewayExternalBudget, GatewayUsageStatus } from "@openwork/types/den/gateway-usage-limits";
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
    modelCount: 3, availableModels: [{ id: "private", name: "Model one" }, { id: "expired", name: "Model two" }, { id: "route", name: "Model three" }],
    selectedModelIds: null, activeMemberCount: 0, createdUserCount: 0, attentionCount: 0, attention: [],
    pricingCoverage: [
      { modelId: "private", status: "priced", source: "private_manifest", freshness: "cached", reason: null },
      { modelId: "expired", status: "unpriced", source: "public_catalog", freshness: "expired", reason: "cache_expired" },
      { modelId: "route", status: "target_dependent", source: "mixed", freshness: "current", reason: "different_rates" },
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
    assert.match(details.querySelector("summary")?.textContent ?? "", /1 priced, 1 unpriced, 1 target-dependent/);
    details.open = true;
    const picker = host.querySelector<HTMLInputElement>('[data-testid="gateway-models-pick"]');
    assert.ok(picker);
    await act(async () => picker.click());
    assert.equal(picker.checked, true);
    assert.equal(details.open, true);
    assert.match(details.textContent ?? "", /Private manifest, Cached/);
    assert.match(details.textContent ?? "", /Public catalog, Cached price expired/);
    assert.match(details.textContent ?? "", /Mixed sources, Routing prices differ/);
    assert.deepEqual(saves, []);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

const now = "2026-12-14T00:00:00.000Z";
const bucket = {
  id: "bucket", timeframe: "day", policyId: "policy", policyName: "Daily limit", baseAllowanceMicroUsd: 1_000_000,
  extensionMicroUsd: 0, allowanceMicroUsd: 1_000_000, usedMicroUsd: 0, remainingMicroUsd: 1_000_000,
  resetAt: now, hardLimit: true, allowRequestReset: false, canRequestReset: false, resetRequestStatus: null,
} satisfies GatewayUsageStatus["buckets"][number];

for (const mode of ["delegated", "untracked", "local", "error"] as const) {
  test(`Home, My Usage and Person show ${mode} spend-limit state without reading activity`, async () => {
    const [{ createRoot }, { Spend }, { SpendLimits }, { PersonLimit }] = await Promise.all([
      import("react-dom/client"), import("../_features/member-home/member-home-screen"),
      import("../_features/my-usage/my-usage-screen"), import("./gateway-person-screen"),
    ]);
    const budgets: GatewayExternalBudget[] = mode === "delegated" || mode === "untracked"
      ? [{ providerId: "external", providerName: "Fixture connection", providerKind: "truefoundry", mode, portalUrl: "https://provider.example.test" }] : [];
    const status: GatewayUsageStatus = { organizationId: "org", memberId: "member", serverTime: now, state: budgets.length ? "within_limit" : "unlimited",
      coverage: { complete: true, unpricedRequests: 0 }, externalBudgets: budgets, buckets: budgets.length ? [bucket] : [],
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
        assert.equal(host.textContent?.match(/Other providers/g)?.length, 3);
        assert.match(host.textContent ?? "", mode === "delegated" ? /Budgets managed in TrueFoundry/ : /Cost tracking off/);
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
