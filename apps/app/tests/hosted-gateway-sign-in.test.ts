import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { initializeDenBootstrapConfig, setDenBootstrapConfig, writeDenSettings } from "../src/app/lib/den";
import { resyncAfterGatewaySignIn } from "../src/react-app/domains/connections/provider-auth/live-provider-sync";
import { createProviderAuthStore } from "../src/react-app/domains/connections/provider-auth/store";
import { connectGatewayProvider, isPendingGatewaySignInConnected } from "../src/react-app/domains/connections/provider-auth/cloud-provider-config";

const baseUrl = "https://den.example.test";
const settings = { baseUrl, authToken: "fixture-session", activeOrgId: "org-fixture" };
const provider = { cloudProviderId: "ipr_vertex", credentialSetId: "gcs_01bbbbbbbbbbbbbbbbbbbbbbbb" };
const authUrl = `${baseUrl}/gateway/connect?attempt=entry.${"a".repeat(43)}`;

function cloudStore() {
  return createProviderAuthStore({
    client: () => null, providers: () => [], providerDefaults: () => ({}), providerConnectedIds: () => [], disabledProviders: () => [],
    checkDesktopAppRestriction: () => false,
    selectedWorkspaceDisplay: () => ({ id: "cloud", name: "Cloud", path: "", preset: "default", workspaceType: "remote" }),
    providerBaseUrl: () => "", selectedWorkspaceRoot: () => "", runtimeWorkspaceId: () => "cloud",
    openworkServer: { getSnapshot: () => ({ openworkServerStatus: "disconnected", openworkServerClient: null, openworkServerCapabilities: null }) },
    setProviders: () => {}, setProviderDefaults: () => {}, setProviderConnectedIds: () => {}, setDisabledProviders: () => {}, markOpencodeConfigReloadRequired: () => {},
  });
}

beforeEach(async () => {
  GlobalRegistrator.register({ url: "https://cloud.example.test/" });
  window.__OPENWORK_GATEWAY__ = { version: 1, denBaseUrl: baseUrl };
  await initializeDenBootstrapConfig();
  await setDenBootstrapConfig({ baseUrl });
  writeDenSettings(settings, { persistBootstrap: false });
});
afterEach(async () => {
  delete window.__OPENWORK_GATEWAY__;
  await GlobalRegistrator.unregister();
});

test("Cloud Connect opens the scoped Vertex bridge and confirms the credential without a workspace server", async () => {
  const store = cloudStore();
  const opened: string[] = [];
  const requests: Request[] = [];
  const fetch = spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    requests.push(request);
    if (request.url.includes("/oauth/start")) return Response.json({ authUrl });
    if (request.url.endsWith("/inference-providers?scope=usable")) return Response.json({ inferenceProviders: [{
      id: provider.cloudProviderId, providerId: "google-vertex", name: "Vertex", source: "openwork_gateway", credentialStatus: "ready",
      models: [{ id: "gwm_01aaaaaaaaaaaaaaaaaaaaaaaa_01bbbbbbbbbbbbbbbbbbbbbbbb_01cccccccccccccccccccccccc", name: "Gemini", config: { id: "gwm_01aaaaaaaaaaaaaaaaaaaaaaaa_01bbbbbbbbbbbbbbbbbbbbbbbb_01cccccccccccccccccccccccc" }, upstreamModelId: "gemini", modelGroupId: "gmg_01aaaaaaaaaaaaaaaaaaaaaaaa", modelGroupName: "Models", credentialSetId: provider.credentialSetId, credentialSetName: "Vertex" }],
    }] });
    return Response.json({});
  });
  try {
    const connected = await connectGatewayProvider({
      provider, signal: new AbortController().signal, startOAuth: store.startGatewayProviderOAuth,
      openUrl: (url) => { opened.push(url); }, attempts: 1, wait: async () => {},
      resync: async () => {
        const synced = await resyncAfterGatewaySignIn({
          runSync: () => store.runCloudProviderSync("manual", { refreshGatewayCatalog: true }),
          refreshProviders: () => store.refreshProviders({ force: true }),
          gatewayUsageProviderScope: () => store.getSnapshot().gatewayUsageProviderScope,
        });
        if (!synced) throw new Error("Unconfirmed catalog");
      },
      isConnected: () => isPendingGatewaySignInConnected(provider, store.getSnapshot()),
    });
    expect(opened).toEqual([authUrl]);
    expect(requests[0].url).toBe(`https://cloud.example.test/api/den/v1/inference-providers/ipr_vertex/oauth/start?credentialSetId=${provider.credentialSetId}`);
    expect(requests[0].headers.get("x-openwork-org-id")).toBe(settings.activeOrgId);
    expect(requests[0].headers.get("authorization")).toBe(`Bearer ${settings.authToken}`);
    expect(connected).toBe(true);
  } finally { store.dispose(); fetch.mockRestore(); }
});

for (const mode of ["foreign origin", "changed organization", "cancelled"]) test(`Cloud rejects a sign-in with ${mode}`, async () => {
  const store = cloudStore();
  const controller = new AbortController();
  const fetch = spyOn(globalThis, "fetch").mockImplementation(async () => {
    if (mode === "changed organization") writeDenSettings({ ...settings, activeOrgId: "org-other" }, { persistBootstrap: false });
    if (mode === "cancelled") controller.abort();
    return Response.json({ authUrl: mode === "foreign origin" ? authUrl.replace(baseUrl, "https://other.example.test") : authUrl });
  });
  try {
    await expect(store.startGatewayProviderOAuth(provider.cloudProviderId, provider.credentialSetId, controller.signal)).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally { store.dispose(); fetch.mockRestore(); }
});
