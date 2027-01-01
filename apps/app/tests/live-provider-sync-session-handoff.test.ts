import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { initializeDenBootstrapConfig, setDenBootstrapConfig, writeDenSettings } from "../src/app/lib/den";
import { createOpenworkServerClient } from "../src/app/lib/openwork-server";
import { createClientV2 } from "../src/app/lib/opencode-v2-adapter";
import { dispatchGatewayInventoryChanged } from "../src/app/lib/provider-events";
import { createProviderAuthStore, forgetDeliveredDenSession } from "../src/react-app/domains/connections/provider-auth/store";
import { getReactQueryClient } from "../src/react-app/infra/query-client";

const ownsDom = !GlobalRegistrator.isRegistered;
let previousStorage: Record<string, string>;
beforeEach(async () => {
  forgetDeliveredDenSession();
  if (ownsDom) GlobalRegistrator.register({ url: "http://localhost:5173/" });
  previousStorage = Object.fromEntries(Object.keys(localStorage).map(key => [key, localStorage.getItem(key) ?? ""]));
  localStorage.clear();
  await initializeDenBootstrapConfig();
  await setDenBootstrapConfig({ baseUrl: "https://den.example.test", apiBaseUrl: "https://den.example.test" });
  writeDenSettings({
    baseUrl: "https://den.example.test", apiBaseUrl: "https://den.example.test",
    authToken: "fixture-session", activeOrgId: "org-fixture",
  }, { persistBootstrap: false });
});
afterEach(async () => {
  getReactQueryClient().clear();
  if (ownsDom) await GlobalRegistrator.unregister();
  else {
    localStorage.clear();
    for (const [key, value] of Object.entries(previousStorage)) localStorage.setItem(key, value);
  }
});

test("live V2 delivers Den session before skipping legacy sync and provider reads", async () => {
  const requests: string[] = [];
  const fetch = spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const path = new URL(request.url).pathname;
    requests.push(`${request.method} ${path}`);
    if (path === "/den-session") return Response.json({ ok: true });
    if (path === "/experimental/engine-v2-preview/status") return Response.json({
      enabled: true, running: true, chatRouting: true, liveProviderSync: true,
      mirroredProviderIds: [], skippedProviderIds: [], catalogModelIds: [],
    });
    return Response.json({});
  });
  const store = createLiveProviderStore();
  try {
    expect(await store.runCloudProviderSync("sign_in")).toEqual({ outcome: "handled_live" });
    expect(requests.filter((request) => request.includes("/den-session") || request.includes("/experimental/"))).toEqual([
      "PUT /den-session", "GET /experimental/engine-v2-preview/status",
    ]);
    expect(requests.some((request) => request.includes("/cloud-provider-sync/run"))).toBe(false);
    expect(requests.some((request) => request.includes("/api/model") || request.includes("/api/provider"))).toBe(false);
  } finally {
    store.dispose();
    fetch.mockRestore();
  }
});

test("ENG-994: another route's store does not re-deliver an unchanged Den session to the same server", async () => {
  const requests: string[] = [];
  const fetch = spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const path = new URL(request.url).pathname;
    requests.push(`${request.method} ${path}`);
    if (path === "/experimental/engine-v2-preview/status") return Response.json({
      enabled: true, running: true, chatRouting: true, liveProviderSync: true,
      mirroredProviderIds: [], skippedProviderIds: [], catalogModelIds: [],
    });
    return Response.json({ ok: true });
  });
  const delivered = () => requests.filter((request) => request.includes("/den-session"));
  // Settings reaches the server at its root; the chat route through the
  // workspace mount with its own client token. Same server process.
  const settings = createLiveProviderStore({ generation: 7 });
  const chat = createLiveProviderStore({ generation: 7, baseUrl: "http://localhost:8787/workspace/workspace", token: "fixture-workspace-client" });
  const restarted = createLiveProviderStore({ generation: 8 });
  try {
    await settings.runCloudProviderSync("sign_in");
    // Delivering the same sign-in again on every route mount paused provider
    // sync on the server and cut live Gateway replies.
    await chat.runCloudProviderSync("app_launch");
    expect(delivered()).toEqual(["PUT /den-session"]);

    // A restarted server (new generation) must receive the session again.
    await restarted.runCloudProviderSync("app_launch");
    expect(delivered()).toEqual(["PUT /den-session", "PUT /den-session"]);

    // So must the same server after sign-out cleared it.
    forgetDeliveredDenSession();
    await chat.runCloudProviderSync("sign_in");
    expect(delivered()).toEqual(["PUT /den-session", "PUT /den-session", "PUT /workspace/workspace/den-session"]);
  } finally {
    settings.dispose();
    chat.dispose();
    restarted.dispose();
    fetch.mockRestore();
  }
});

test("ENG-994: disabling OpenCode Zen on mount keeps a provider another route disconnected", async () => {
  // The chat route disables Zen on every mount from its own (stale) copy of
  // the list. Writing that copy back re-enabled a provider Settings had just
  // disconnected, and the write repeated on every mount.
  let runtime = ["remote"];
  const writes: string[][] = [];
  const fetch = spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const path = new URL(request.url).pathname;
    if (path === "/workspace/workspace/runtime-config/disabled-providers") {
      if (request.method === "POST") {
        const body: unknown = await request.json();
        runtime = typeof body === "object" && body !== null && "providers" in body && Array.isArray(body.providers)
          ? body.providers.filter((entry): entry is string => typeof entry === "string") : [];
        writes.push(runtime);
      }
      return Response.json({ ok: true, disabledProviders: runtime });
    }
    return Response.json({});
  });
  const chat = createLiveProviderStore();
  try {
    expect(await chat.ensureProjectProviderDisabledState("opencode", true)).toBe(true);
    expect(writes).toEqual([["remote", "opencode"]]);
    // A later mount finds Zen already disabled and writes nothing.
    expect(await chat.ensureProjectProviderDisabledState("opencode", true)).toBe(false);
    expect(writes).toEqual([["remote", "opencode"]]);
    // Nor when the list holds Zen in another position.
    runtime = ["opencode", "remote"];
    expect(await chat.ensureProjectProviderDisabledState("opencode", true)).toBe(false);
    expect(writes).toEqual([["remote", "opencode"]]);
  } finally {
    chat.dispose();
    fetch.mockRestore();
  }
});

test("Den inventory changes refresh all open engines for the active organization and leave disposed stores alone", async () => {
  let reads = 0;
  const fetch = spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const { pathname, searchParams } = new URL(request.url);
    if (pathname === "/experimental/engine-v2-preview/status") return Response.json({
      enabled: true, running: true, chatRouting: true, liveProviderSync: true,
      mirroredProviderIds: [], skippedProviderIds: [], catalogModelIds: [],
    });
    if (pathname.endsWith("/inference-providers")) {
      if (searchParams.get("scope") === "usable") reads++;
      return Response.json({ inferenceProviders: [] });
    }
    if (pathname === "/cloud-provider-sync/status") return Response.json({ hasSession: true, providers: [], reloadPending: false, skippedProviders: [] });
    return Response.json({ ok: true, providers: [] });
  });
  const stores = [createLiveProviderStore(), createLiveProviderStore({
    baseUrl: "http://localhost:8999", providerBaseUrl: () => "http://localhost:8999/opencode2",
  })];
  try {
    for (const store of stores) {
      store.start();
      expect(await store.runCloudProviderSync("sign_in")).toEqual({ outcome: "handled_live" });
      expect(store.getSnapshot().liveGatewayProviders).toEqual([]);
    }
    const initial = reads;
    const notify = async (organization: string) => {
      dispatchGatewayInventoryChanged(organization);
      await new Promise(resolve => setTimeout(resolve, 0));
      return reads - initial;
    };
    expect(await notify("another-org")).toBe(0);
    expect(await notify("org-fixture")).toBe(2);
    stores[0]!.dispose();
    expect(await notify("org-fixture")).toBe(3);
    stores[1]!.dispose();
    expect(await notify("org-fixture")).toBe(3);
  } finally {
    for (const store of stores) store.dispose();
    fetch.mockRestore();
  }
});

test("a late inventory response cannot restore an older credential warning", async () => {
  const started = Promise.withResolvers<void>();
  const delayed = Promise.withResolvers<Response>();
  let sequence = 0;
  const suffix = "0".repeat(26);
  const id = `gwm_${suffix}_${suffix}_${suffix}`;
  const inventory = (rejected: boolean) => Response.json({ inferenceProviders: [{
    id: "ipr_example", providerId: "anthropic", name: "Team", source: "openwork_gateway", credentialStatus: "ready",
    models: [{
      id, config: { id }, name: "Model", upstreamModelId: "external", modelGroupId: `gmg_${suffix}`, modelGroupName: "Default",
      credentialSetId: `gcs_${suffix}`, credentialSetName: "Shared", ...(rejected ? { problem: "key_rejected" } : {}),
    }], authorizationRequests: [],
  }] });
  const fetch = spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const { pathname, searchParams } = new URL(request.url);
    if (pathname === "/experimental/engine-v2-preview/status") return Response.json({
      enabled: true, running: true, chatRouting: true, liveProviderSync: true,
      mirroredProviderIds: [], skippedProviderIds: [], catalogModelIds: [],
    });
    if (pathname.endsWith("/inference-providers") && searchParams.get("scope") === "usable") {
      if (++sequence === 2) {
        started.resolve();
        return delayed.promise;
      }
      return inventory(sequence === 1);
    }
    return Response.json({ ok: true });
  });
  const store = createLiveProviderStore();
  try {
    await store.runCloudProviderSync("sign_in");
    const model = () => store.getSnapshot().liveGatewayProviders?.[0]?.models[0];
    expect(model()?.problem).toBe("key_rejected");
    const stale = store.refreshLiveGatewaySignIns();
    await started.promise;
    await store.refreshLiveGatewaySignIns();
    expect(model()?.problem).toBeUndefined();
    delayed.resolve(inventory(true));
    await stale;
    expect(model()?.id).toBe(id);
    expect(model()?.problem).toBeUndefined();
  } finally {
    delayed.resolve(inventory(true));
    store.dispose();
    fetch.mockRestore();
  }
});

test("resolving V2 routing starts a live sync instead of reusing an in-flight V1 sync", async () => {
  const legacyStarted = Promise.withResolvers<void>();
  const legacyResult = Promise.withResolvers<void>();
  let enginePath = "opencode";
  const fetch = spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const { pathname, searchParams } = new URL(request.url);
    if (pathname.endsWith("/inference-providers") && searchParams.get("scope") === "usable") {
      return Response.json({ inferenceProviders: [] });
    }
    switch (pathname) {
      case "/den-session":
        return Response.json({ ok: true });
      case "/experimental/engine-v2-preview/status":
        return Response.json({
          enabled: true, running: true, chatRouting: true, liveProviderSync: true,
          mirroredProviderIds: [], skippedProviderIds: [], catalogModelIds: [],
        });
      case "/cloud-provider-sync/run":
        legacyStarted.resolve();
        await legacyResult.promise;
        return Response.json({ status: "noop" });
      case "/cloud-provider-sync/status":
        return Response.json({ hasSession: true, providers: [], reloadPending: false, skippedProviders: [] });
      default:
        return Response.json({});
    }
  });
  const store = createLiveProviderStore({ providerBaseUrl: () => `http://localhost:8787/${enginePath}` });
  try {
    const legacy = store.runCloudProviderSync("settings_cloud_opened");
    await legacyStarted.promise;
    enginePath = "opencode2";
    const live = store.runCloudProviderSync("settings_cloud_opened");
    legacyResult.resolve();
    expect(await legacy).toBeUndefined();
    expect(await live).toEqual({ outcome: "handled_live" });
    expect(store.getSnapshot().liveGatewayProviders).toEqual([]);
    expect(store.getSnapshot().liveGatewaySyncedAt).toBeGreaterThan(0);
  } finally {
    legacyResult.resolve();
    store.dispose();
    fetch.mockRestore();
  }
});

function createLiveProviderStore(view: { generation?: number; baseUrl?: string; token?: string; providerBaseUrl?: () => string } = {}) {
  const server = createOpenworkServerClient({ baseUrl: view.baseUrl ?? "http://localhost:8787", token: view.token, hostToken: "fixture-host" });
  const client = createClientV2("http://localhost:8787/opencode2", "/workspace", {});
  return createProviderAuthStore({
    client: () => client,
    providers: () => [], providerDefaults: () => ({}), providerConnectedIds: () => [], disabledProviders: () => [],
    checkDesktopAppRestriction: () => false,
    selectedWorkspaceDisplay: () => ({ id: "workspace", name: "Workspace", path: "/workspace", preset: "default", workspaceType: "local" }),
    providerBaseUrl: view.providerBaseUrl ?? (() => "http://localhost:8787/opencode2"),
    selectedWorkspaceRoot: () => "/workspace",
    runtimeWorkspaceId: () => "workspace",
    openworkServer: { getSnapshot: () => ({
      openworkServerStatus: "connected", openworkServerClient: server,
      openworkServerCapabilities: { providerSync: true }, openworkServerAuth: { token: view.token, hostToken: "fixture-host" },
      ...(view.generation === undefined ? {} : { openworkServerHostInfo: { generation: view.generation } }),
    }) },
    setProviders: () => {}, setProviderDefaults: () => {}, setProviderConnectedIds: () => {}, setDisabledProviders: () => {},
    markOpencodeConfigReloadRequired: () => {},
  });
}

for (const statusAfterRetry of ["noop", "failed", "unavailable"]) {
  test(`manual live sync rereads server status (${statusAfterRetry}) without legacy reconciliation`, async () => {
    const requests: string[] = [];
    let preloading = true;
    const fetch = spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const path = new URL(request.url).pathname;
      requests.push(`${request.method} ${path}`);
      if (path === "/den-session") return Response.json({ ok: true });
      if (path === "/experimental/engine-v2-preview/status") return Response.json({
        enabled: true, running: true, chatRouting: true, liveProviderSync: true,
        mirroredProviderIds: [], skippedProviderIds: [], catalogModelIds: [],
      });
      if (path === "/cloud-provider-sync/status") {
        if (!preloading && statusAfterRetry === "unavailable") return new Response("Unavailable", { status: 503 });
        return Response.json({
          hasSession: true, providers: [], reloadPending: false, skippedProviders: [],
          lastRun: { at: preloading ? 1 : 2, status: preloading ? "failed" : statusAfterRetry },
        });
      }
      return Response.json({});
    });
    const store = createLiveProviderStore();
    try {
      await store.refreshImportedCloudProviders({ strict: true });
      expect(store.getSnapshot().cloudProviderServerSync?.lastRun?.status).toBe("failed");
      preloading = false;
      requests.length = 0;

      expect(await store.runCloudProviderSync("manual")).toEqual({ outcome: "handled_live" });
      expect(store.getSnapshot().cloudProviderServerSync?.lastRun).toMatchObject({
        at: statusAfterRetry === "unavailable" ? 1 : 2,
        status: statusAfterRetry === "noop" ? "noop" : "failed",
      });
      expect(requests.filter((request) => request.includes("/cloud-provider-sync/status"))).toEqual([
        "GET /cloud-provider-sync/status",
      ]);
      expect(requests.some((request) => request.includes("/cloud-provider-sync/run"))).toBe(false);
      expect(requests.some((request) => request.includes("/api/model") || request.includes("/api/provider"))).toBe(false);
    } finally {
      store.dispose();
      fetch.mockRestore();
    }
  });
}
