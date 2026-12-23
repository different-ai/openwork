import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { createOpenworkServerClient } from "../src/app/lib/openwork-server";
import { createClientV2 } from "../src/app/lib/opencode-v2-adapter";
import { createProviderAuthStore } from "../src/react-app/domains/connections/provider-auth/store";
import { readSavedProviderList } from "../src/react-app/infra/provider-list-query";
import { getReactQueryClient } from "../src/react-app/infra/query-client";

// #6283: when the engine cannot list provider sign-in methods (for example a
// custom provider in opencode.json without npm or baseURL), Connect must show
// that error instead of doing nothing.

beforeEach(() => {
  GlobalRegistrator.register({ url: "http://localhost:5173/" });
});
afterEach(async () => {
  getReactQueryClient().clear();
  await GlobalRegistrator.unregister();
});

const engineError = "Failed to load auth provider metadata from broken-provider: fetch() URL is invalid";

function mockEngine(authFails: boolean) {
  const requests: string[] = [];
  const fetch = spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const path = new URL(request.url).pathname;
    requests.push(`${request.method} ${path}`);
    if (path.endsWith("/api/integration")) {
      if (authFails) return Response.json({ name: "UnknownError", data: { message: engineError } }, { status: 500 });
      return Response.json({ data: [{ id: "anthropic", methods: [{ type: "key", label: "API key" }], connections: [] }] });
    }
    return Response.json({});
  });
  return { requests, restore: () => fetch.mockRestore() };
}

function createStore(withClient = true) {
  const server = createOpenworkServerClient({ baseUrl: "http://localhost:8787", hostToken: "fixture-host" });
  const client = createClientV2("http://localhost:8787/opencode2", "/workspace", {});
  return createProviderAuthStore({
    client: () => (withClient ? client : null),
    providers: () => [], providerDefaults: () => ({}), providerConnectedIds: () => [], disabledProviders: () => [],
    checkDesktopAppRestriction: () => false,
    selectedWorkspaceDisplay: () => ({ id: "workspace", name: "Workspace", path: "/workspace", preset: "default", workspaceType: "local" }),
    providerBaseUrl: () => "http://localhost:8787/opencode2", selectedWorkspaceRoot: () => "/workspace",
    runtimeWorkspaceId: () => "workspace",
    openworkServer: { getSnapshot: () => ({
      openworkServerStatus: "connected", openworkServerClient: server,
      openworkServerCapabilities: {}, openworkServerAuth: { hostToken: "fixture-host" },
    }) },
    setProviders: () => {}, setProviderDefaults: () => {}, setProviderConnectedIds: () => {}, setDisabledProviders: () => {},
    markOpencodeConfigReloadRequired: () => {},
  });
}

test("Connect opens the dialog with the engine error when sign-in methods fail to load", async () => {
  const engine = mockEngine(true);
  const store = createStore();
  try {
    await store.openProviderAuthModal({ returnFocusTarget: "composer" });
    const snapshot = store.getSnapshot();
    expect(engine.requests.some((request) => request.endsWith("/api/integration"))).toBe(true);
    expect(snapshot.providerAuthModalOpen).toBe(true);
    expect(snapshot.providerAuthBusy).toBe(false);
    expect(snapshot.providerAuthMethods).toEqual({});
    expect(snapshot.providerAuthError).toContain("Failed to load providers");
    expect(snapshot.providerAuthError).toContain("fetch() URL is invalid");
  } finally {
    store.dispose();
    engine.restore();
  }
});

test("closing the dialog clears the load error", async () => {
  const engine = mockEngine(true);
  const store = createStore();
  try {
    await store.openProviderAuthModal();
    store.closeProviderAuthModal({ restorePromptFocus: false });
    expect(store.getSnapshot().providerAuthModalOpen).toBe(false);
    expect(store.getSnapshot().providerAuthError).toBeNull();
  } finally {
    store.dispose();
    engine.restore();
  }
});

test("Connect still opens the dialog with sign-in methods when they load", async () => {
  const engine = mockEngine(false);
  const store = createStore();
  try {
    await store.openProviderAuthModal();
    const snapshot = store.getSnapshot();
    expect(snapshot.providerAuthModalOpen).toBe(true);
    expect(snapshot.providerAuthError).toBeNull();
    expect(Object.keys(snapshot.providerAuthMethods)).toContain("anthropic");
  } finally {
    store.dispose();
    engine.restore();
  }
});

test("without a workspace engine Connect still rejects so callers can open AI Providers", async () => {
  const engine = mockEngine(true);
  const store = createStore(false);
  try {
    await expect(store.openProviderAuthModal()).rejects.toThrow();
    expect(store.getSnapshot().providerAuthModalOpen).toBe(false);
    expect(store.getSnapshot().providerAuthError).toBeTruthy();
  } finally {
    store.dispose();
    engine.restore();
  }
});

test("native sign-in sends form answers, waits for its own attempt, and accepts a 204 key or callback response", async () => {
  const calls: { path: string; body: unknown }[] = [];
  let status = "pending";
  const fetch = spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const path = new URL(request.url).pathname;
    const body = request.body ? await request.json() : undefined;
    calls.push({ path, body });
    if (path.endsWith("/api/integration")) return Response.json({ data: [{
      id: "fixture", methods: [
        { type: "key", form: [{ key: "resource", type: "string", required: true }] },
        { type: "oauth", id: "browser", label: "Sign in" },
      ], connections: [],
    }] });
    if (path.endsWith("/connect/key") || path.endsWith("/complete")) return new Response(null, { status: 204 });
    if (path.endsWith("/connect/oauth")) return Response.json({ data: {
      attemptID: "con_test", url: "https://example.test/authorize", instructions: "Approve", mode: "auto", paste: true,
    } });
    if (path.endsWith("/con_test")) return Response.json({ data: { status } });
    if (path.endsWith("/engine-v2-preview/status")) return Response.json({ enabled: true, chatRouting: true });
    return Response.json({ data: [] });
  });
  const store = createStore();
  try {
    await store.openProviderAuthModal();
    const key = await store.submitProviderApiKey("fixture", " example-key ", { resource: "example" });
    expect(key).toContain("fixture");
    expect(calls.find(call => call.path.endsWith("/connect/key"))?.body).toEqual({ key: "example-key", answer: { resource: "example" } });
    const started = await store.startProviderAuth("fixture", 1, { deployment: "example" });
    expect(calls.find(call => call.path.endsWith("/connect/oauth"))?.body).toEqual({ methodID: "browser", answer: { deployment: "example" } });
    expect(started.attemptID).toBe("con_test");
    expect(started.paste).toBe(true);
    expect(await store.completeProviderAuthOAuth("fixture", 1, undefined, started.attemptID)).toEqual({ connected: false, pending: true });
    status = "complete";
    const redirect = "http://127.0.0.1:123/callback?code=fake&state=fixture";
    expect((await store.completeProviderAuthOAuth("fixture", 1, redirect, started.attemptID)).connected).toBe(true);
    expect(calls.find(call => call.path.endsWith("/complete"))?.body).toEqual({ code: redirect });
    expect(calls.some(call => call.path.endsWith("/provider/auth"))).toBe(false);
    status = "expired";
    await expect(store.completeProviderAuthOAuth("fixture", 1, undefined, started.attemptID)).rejects.toThrow("expired");
  } finally {
    store.dispose();
    fetch.mockRestore();
  }
});

test("disconnecting a saved key preserves an OpenAI model still available through the environment", async () => {
  const requests: string[] = [];
  const fetch = spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const path = new URL(request.url).pathname;
    requests.push(`${request.method} ${path}`);
    if (path.startsWith("/opencode2/")) return Response.json({ code: "not_found" }, { status: 404 });
    if (path.endsWith("/api/info")) return Response.json({ data: { version: "2.4.6", pid: 1 } });
    if (path.endsWith("/api/integration/openai/connections")) return new Response(null, { status: 204 });
    if (path.endsWith("/api/model")) return Response.json({ data: [{ providerID: "openai", id: "example" }] });
    return Response.json({});
  });
  const store = createStore();
  try {
    expect(await store.disconnectProvider("openai")).toContain("still reports it as connected");
    expect(requests).toContain("DELETE /workspace/workspace/opencode2/api/integration/openai/connections");
    expect(requests).toContain("GET /workspace/workspace/opencode2/api/model");
    expect(requests.some(route => route.includes(" /opencode2/"))).toBe(false);
    expect(requests).not.toContain("POST /workspace/workspace/runtime-config/disabled-providers");
  } finally {
    store.dispose();
    fetch.mockRestore();
  }
});

test("disconnect invalidates the device list even if the unavailable provider had no models", async () => {
  const cache = getReactQueryClient();
  const queryKey = ["local-provider-engine-states", "http://localhost:8787", "", "ready"];
  cache.setQueryData(queryKey, { skippedProviders: [{ id: "missing", reason: "metadata" }] });
  const fetch = spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const path = new URL(request.url).pathname;
    if (path.endsWith("/api/info")) return Response.json({ data: { version: "2.4.6", pid: 1 } });
    if (path.endsWith("/api/integration/missing/connections")) return new Response(null, { status: 204 });
    if (path.endsWith("/api/model")) return Response.json({ data: [{ providerID: "openai", id: "example" }] });
    return Response.json({});
  });
  const store = createStore();
  try {
    await store.disconnectProvider("missing");
    expect(cache.getQueryState(queryKey)?.isInvalidated).toBe(true);
  } finally {
    store.dispose();
    fetch.mockRestore();
  }
});

test("replacement and disconnect target a saved credential on the mounted workspace", async () => {
  const calls: string[] = [];
  const fetch = spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const path = new URL(request.url).pathname;
    if (request.method !== "GET") {
      calls.push(request.method + " " + path);
      return new Response(null, { status: 204 });
    }
    if (path.endsWith("/api/info")) return Response.json({ data: { version: "2.4.6", pid: 1 } });
    return Response.json({ data: [{ providerID: "openai", id: "example" }] });
  });
  const store = createStore();
  try {
    await store.submitProviderApiKey("openai", "fixture", undefined, "cred_old");
    expect(await store.disconnectProvider("openai", "cred_one")).toContain("Another connection");
    const base = "/workspace/workspace/opencode2/api/integration/openai/connections/";
    expect(calls.filter(path => path.includes("/api/integration/"))).toEqual(["POST " + base + "cred_old/replace", "DELETE " + base + "cred_one"]);
  } finally {
    store.dispose();
    fetch.mockRestore();
  }
});

for (const scenario of ["in flight before sign-in", "from the previous account", "still empty after sign-in"] as const) {
  test(`OpenAI sign-in refreshes the open chat when the first model list is ${scenario}`, async () => {
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const overlap = scenario !== "still empty after sign-in";
    let modelReads = 0;
    let statusReads = 0;
    const fetch = spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const path = new URL(request.url).pathname;
      if (path.endsWith("/con_login")) {
        statusReads++;
        if (overlap) setTimeout(() => release.resolve(), 0);
        return Response.json({ data: { status: "complete" } });
      }
      if (path.endsWith("/api/model")) {
        if (++modelReads === 1) {
          started.resolve();
          if (overlap) await release.promise;
          const data = scenario === "from the previous account" ? [{ providerID: "openai", id: "previous-chat" }] : [];
          return Response.json({ data });
        }
        return Response.json({ data: [{ providerID: "openai", id: "fixture-chat" }] });
      }
      return Response.json({ data: [] });
    });
    const store = createStore();
    try {
      const previous = overlap ? store.refreshProviders() : null;
      if (previous) await started.promise;
      const result = await store.completeProviderAuthOAuth("openai", 1, undefined, "con_login");
      await previous;
      expect(result.connected).toBe(true);
      expect(statusReads).toBe(1);
      const chat = await store.refreshProviders();
      expect(chat?.connected).toContain("openai");
      expect(chat?.all[0]?.models["fixture-chat"]).toBeDefined();
      expect(readSavedProviderList("/workspace")?.all[0]?.models["fixture-chat"]).toBeDefined();
      expect(modelReads).toBe(2);
    } finally {
      release.resolve();
      store.dispose();
      fetch.mockRestore();
    }
  });
}
