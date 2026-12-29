import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { compose, createPartHost, PublicParts, type ClientApp, type UI } from "@openwork/ui/modules";
import type { GatewayUsageBucket, GatewayUsageStatus } from "@openwork/types/den/gateway-usage-limits";
import { writeDenSettings } from "../src/app/lib/den";
import { readGatewayUsageScope } from "../src/app/lib/gateway-usage-scope";
import { DenAuthContext, type DenAuthStore } from "../src/react-app/kernel/den-auth-context";
import { getReactQueryClient } from "../src/react-app/infra/query-client";
import { refreshGatewayUsageAfterCloudSync } from "../src/react-app/domains/cloud/gateway-usage-refresh";
import { gatewayUsageQueryPrefix } from "../src/react-app/domains/cloud/gateway-usage-state";
import { CloudSessionProvider, useCloudSession } from "../src/react-app/domains/settings/cloud/cloud-session-provider";
import { GatewayProviderQuota } from "../src/react-app/shell/gateway-provider-quota";
import { CloudProvidersView, type CloudProvidersViewProps } from "../src/react-app/domains/settings/pages/cloud-providers-view";
import {
  resolveLiveGatewayConnectProviders,
  resolveLiveGatewayImportedProviders,
  type LiveGatewayProvider,
} from "../src/react-app/domains/connections/provider-auth/cloud-provider-config";

const org = "org_fixture";
const settings = { baseUrl: "https://den.example.invalid", activeOrgId: org, activeOrgName: "Example team", authToken: "fixture-a" };
const auth: DenAuthStore = {
  status: "signed_in", isSignedIn: true, error: null, refresh: async () => {},
  verifiedIdentity: { principalId: "user_a", organizationId: org },
  user: { id: "user_a", email: "fixture@example.invalid", name: null },
};
const connection = (id: string): LiveGatewayProvider => ({
  id, providerId: "openai", name: "Same provider", credentialStatus: "ready", updatedAt: "2026-11-02T08:00:00Z",
  models: [{ id: "gwm_common", name: "Same model", config: { id: "gwm_common" }, upstreamModelId: "common",
    modelGroupId: "group", modelGroupName: "Default", credentialSetId: "gcs_shared", credentialSetName: "Shared" }],
  authorizationRequests: [],
});
const first = connection("ipr_first");
const second = connection("ipr_second");
const defaults: CloudProvidersViewProps = {
  embedded: true, checkDesktopAppRestriction: () => false, cloudOrgProviders: [],
  connectCloudProvider: async () => {}, runCloudProviderSync: async () => {}, refreshCloudOrgProviders: async () => [],
  importedCloudProviders: {}, importsUnavailable: false, lastSyncError: {}, openworkServerAvailable: true,
  onOpenAccount: () => {}, onOpenDen: () => {}, serverSync: null,
};
function bucket(providerId: string, used: number, allowance = 100): GatewayUsageBucket {
  return {
    id: "private-bucket", timeframe: "day", providerId, policyName: "Private policy", policyId: "private-policy",
    baseAllowanceMicroUsd: allowance, extensionMicroUsd: 0, allowanceMicroUsd: allowance,
    usedMicroUsd: used, remainingMicroUsd: allowance - used, resetAt: "2026-11-03T05:00:00Z",
    hardLimit: true, allowRequestReset: false, canRequestReset: false, resetRequestStatus: null,
  };
}
function usage(...buckets: GatewayUsageBucket[]): GatewayUsageStatus {
  return {
    organizationId: org, memberId: "membership_a", state: "within_limit", serverTime: "2026-11-02T08:00:00Z",
    coverage: { complete: true, unpricedRequests: 0 }, externalBudgets: [],
    buckets: [{ ...bucket("default", 13), providerId: null }],
    providers: buckets.map(item => ({
      providerId: item.providerId ?? "", providerName: "Same provider", state: "within_limit", buckets: [item],
    })),
  };
}

const source = {
  providers: { row: { usage: { after: [{ id: "my-quota", render: ({ quota }) => quota ?? null }] } } },
} satisfies UI["settings"];

function review(change: UI["settings"] = source, disabled: string[] = []) {
  const app: ClientApp = {
    id: "settings", version: "1", name: "Settings",
    sources: [{ id: "source", name: "Source", version: "1", digest: "test", files: [], permissions: [],
      entry: "client.tsx", features: {}, exports: { settings: change } }],
  };
  return compose(app, { app, workspaceId: "fixture", recording: false }, { disabled });
}

let ownedDom: boolean;
let priorAct: unknown;
let root: Root;
let container: HTMLDivElement;
let host: ReturnType<typeof createPartHost>;
let environment: { host: typeof host };
let respond: () => Response | Promise<Response>;
let restoreEnvironment: () => void;
const calls: { path: string; org: string | null; token: string | null }[] = [];
const client = getReactQueryClient();
const quotas = () => [...container.querySelectorAll('[data-testid="gateway-provider-quota"]')];
const labels = () => quotas().map(node => node.textContent);

beforeEach(() => {
  ownedDom = !GlobalRegistrator.isRegistered;
  if (ownedDom) GlobalRegistrator.register({ url: "http://localhost/", width: 390 });
  priorAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  calls.length = 0;
  respond = () => Response.json(usage(bucket(first.id, 24), bucket(second.id, 68)));
  const transport = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (...[input, init]: Parameters<typeof fetch>) => {
    const headers = new Headers(init?.headers);
    calls.push({ path: String(input), org: headers.get("x-openwork-org-id"), token: headers.get("authorization") });
    return respond();
  }, { preconnect: () => {} }));
  const prior = Object.entries(localStorage);
  restoreEnvironment = () => {
    transport.mockRestore();
    if (!ownedDom) {
      localStorage.clear();
      for (const [key, value] of prior) localStorage.setItem(key, value);
    }
  };
  writeDenSettings(settings, { persistBootstrap: false });
  container = document.createElement("div");
  container.style.width = "390px";
  document.body.append(container);
  root = createRoot(container);
  host = createPartHost();
  environment = { host };
});
afterEach(async () => {
  await act(async () => root.unmount());
  client.removeQueries({ queryKey: gatewayUsageQueryPrefix });
  restoreEnvironment();
  container.remove();
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", priorAct);
  if (ownedDom) await GlobalRegistrator.unregister();
});

function SignedIn() {
  const { setIsSignedIn } = useCloudSession();
  useEffect(() => { setIsSignedIn(true); }, [setIsSignedIn]);
  return null;
}

function renderQuota(providerScope: number | null) {
  return (connectionId: string) => <GatewayProviderQuota connectionId={connectionId} providerScope={providerScope} />;
}

async function mount(options: Partial<CloudProvidersViewProps> = {}, viewer: DenAuthStore = auth, providers = [first]) {
  await act(async () => root.render(
    <QueryClientProvider client={client}>
      <DenAuthContext.Provider value={viewer}>
        <CloudSessionProvider>
          <SignedIn />
          <PublicParts environment={environment}>
            <CloudProvidersView {...defaults}
              liveGatewayProviders={providers}
              renderProviderQuota={renderQuota(readGatewayUsageScope().generation)}
              importedCloudProviders={resolveLiveGatewayImportedProviders(providers)}
              gatewayConnectProviders={resolveLiveGatewayConnectProviders(providers)}
              {...options} />
          </PublicParts>
        </CloudSessionProvider>
      </DenAuthContext.Provider>
    </QueryClientProvider>,
  ));
}
async function waitForQuota() {
  for (let attempt = 0; attempt < 30 && quotas().some(node => !node.textContent); attempt++) {
    await act(async () => { await Bun.sleep(5); });
  }
}
async function retry() {
  await act(async () => {
    await refreshGatewayUsageAfterCloudSync(readGatewayUsageScope());
    await Bun.sleep(5);
  });
}

test.each([false, true])("only an active addition fetches one own quota for matching organization connections, audience %p", async audience => {
  await mount({ audience }, auth, [first, second]);
  const native = container.innerHTML;
  const button = container.querySelector("button");
  await act(async () => host.commit(review({ providers: { row: { usage: { after: [{ id: "other", render: () => null }] } } } }).parts));
  expect(calls).toHaveLength(0);
  const plan = review();
  await act(async () => host.commit(plan.parts));
  await waitForQuota();
  expect(calls).toEqual([{ org, token: "Bearer fixture-a", path: expect.stringMatching(/\/v1\/gateway\/usage-limits\/me$/) }]);
  expect(labels()).toEqual(["76% of your quota left today", "32% of your quota left today"]);
  expect(quotas()[0].closest(".hidden")).toBeNull();
  expect(quotas()[0].classList.contains("block")).toBe(true);
  expect(quotas()[0].classList.contains("break-words")).toBe(true);
  expect(host.count("settings.providers.row.usage.quota")).toBe(2);
  expect(container.innerHTML).not.toMatch(/private-policy|membership_a|fixture-a|private-bucket/);
  if (audience) expect(container.querySelector('[aria-label="Manage Same provider"]')).toBeTruthy();
  else expect(container.querySelector(".hidden")?.textContent).toContain("1 model");
  const owner = plan.report.items.find(item => item.target === "settings.providers.row.usage");
  if (!owner) throw new Error("Missing quota decision");
  await act(async () => host.commit(review(source, [owner.id]).parts));
  expect(host.count("settings.providers.row.usage.quota")).toBe(0);
  expect(container.innerHTML).toBe(native);
  expect(container.querySelector("button")).toBe(button);
  await retry();
  expect(calls).toHaveLength(1);
});

test("a signed-out, unverified, mismatched or stale catalog never requests quota", async () => {
  await mount({}, { ...auth, isSignedIn: false, status: "signed_out" });
  await act(async () => host.commit(review().parts));
  await mount({}, { ...auth, verifiedIdentity: null });
  await mount({}, { ...auth, verifiedIdentity: { principalId: "user_b", organizationId: org } });
  await mount({}, { ...auth, verifiedIdentity: { principalId: "user_a", organizationId: "other" } });
  await mount({ renderProviderQuota: renderQuota(null) });
  await mount({ renderProviderQuota: renderQuota(readGatewayUsageScope().generation - 1) });
  expect(labels()).toEqual(["Quota unavailable"]);
  expect(calls).toHaveLength(0);
});

test("pending sign-in and non-Gateway credentials cannot borrow the quota for a matching name or ID", async () => {
  const imported = resolveLiveGatewayImportedProviders([first]);
  const pending: LiveGatewayProvider = { ...second, credentialStatus: "member_auth_required", models: [] };
  await mount({ importedCloudProviders: { [first.id]: { ...imported[first.id], source: "organization" } } }, auth, [pending]);
  await act(async () => host.commit(review().parts));
  expect(container.textContent).toContain("Needs your sign-in");
  expect(labels()).toEqual([]);
  expect(calls).toHaveLength(0);
});

test("missing, expired and ambiguous attribution never use the default, zero allowance and partial data stay explicit", async () => {
  respond = () => Response.json(usage());
  await mount();
  await act(async () => host.commit(review().parts));
  await waitForQuota();
  expect(labels()).toEqual(["Quota unknown"]);
  for (const response of [
    usage(bucket(second.id, 40)),
    usage(bucket(first.id, 10), bucket(first.id, 20)),
    usage({ ...bucket(first.id, 10), resetAt: "2026-11-01T04:00:00Z" }),
  ]) {
    respond = () => Response.json(response);
    await retry();
    expect(labels()).toEqual(["Quota unknown"]);
  }
  respond = () => Response.json(usage(bucket(first.id, 0, 0)));
  await retry();
  expect(labels()).toEqual(["0% of your quota left today"]);
  const partial = usage(bucket(first.id, 0));
  partial.providers?.[0].buckets.push({ ...bucket(first.id, 56), timeframe: "week", resetAt: "2026-11-09T05:00:00Z" });
  partial.coverage.unpricedRequests = 1;
  respond = () => Response.json(partial);
  await retry();
  expect(labels()).toEqual(["44% of your quota left this week (partial report)"]);
  partial.coverage.unpricedRequests = 0;
  partial.externalBudgets = [{ mode: "untracked", partial: true, providerId: first.id, providerKind: "litellm", providerName: first.name }];
  await retry();
  expect(labels()).toEqual(["44% of your quota left this week (partial coverage)"]);
  partial.externalBudgets = [{ mode: "delegated", providerId: first.id, providerKind: "truefoundry", providerName: first.name }];
  await retry();
  expect(labels()).toEqual(["Provider-managed quota"]);
});

test("denial and wrong-organization responses clear a prior reading until a successful sync", async () => {
  await mount();
  await act(async () => host.commit(review().parts));
  await waitForQuota();
  expect(labels()[0]).toContain("76%");
  respond = () => Response.json({ message: "sensitive denial detail" }, { status: 403 });
  await retry();
  expect(labels()).toEqual(["Quota unavailable"]);
  expect(container.innerHTML).not.toContain("sensitive denial");
  respond = () => Response.json({ ...usage(bucket(first.id, 90)), organizationId: "other" });
  await retry();
  expect(labels()).toEqual(["Quota unavailable"]);
  respond = () => Response.json(usage(bucket(first.id, 0)));
  await retry();
  expect(labels()).toEqual(["100% of your quota left today"]);
  expect(calls).toHaveLength(4);
});

test("a late previous member response cannot follow an account switch in the same organization", async () => {
  const previous = Promise.withResolvers<Response>();
  respond = () => previous.promise;
  await mount();
  await act(async () => host.commit(review().parts));
  expect(container.querySelector('[aria-label="Checking your quota"]')).toBeTruthy();
  const viewer = { ...auth, verifiedIdentity: { principalId: "user_b", organizationId: org },
    user: { id: "user_b", email: "fixture-b@example.invalid", name: null } };
  await act(async () => writeDenSettings({ ...settings, authToken: "fixture-b" }, { persistBootstrap: false }));
  expect(labels()).toEqual(["Quota unavailable"]);
  expect(calls).toHaveLength(1);
  respond = () => Response.json({ ...usage(bucket(first.id, 42)), memberId: "membership_b" });
  await mount({}, viewer);
  await waitForQuota();
  expect(calls.map(entry => entry.token)).toEqual(["Bearer fixture-a", "Bearer fixture-b"]);
  expect(labels()).toEqual(["58% of your quota left today"]);
  await act(async () => {
    previous.resolve(Response.json(usage(bucket(first.id, 8))));
    await Bun.sleep(5);
  });
  expect(labels()).toEqual(["58% of your quota left today"]);
  await mount({}, { ...viewer, verifiedIdentity: null });
  expect(labels()).toEqual(["Quota unavailable"]);
  await retry();
  expect(calls).toHaveLength(2);
});
