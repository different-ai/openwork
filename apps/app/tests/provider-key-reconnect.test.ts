import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { createClient } from "../src/app/lib/opencode";
import { createClientV2 } from "../src/app/lib/opencode-v2-adapter";
import { createOpenworkServerClient } from "../src/app/lib/openwork-server";
import type { Client } from "../src/app/types";
import { createProviderAuthStore } from "../src/react-app/domains/connections/provider-auth/store";
import { getReactQueryClient } from "../src/react-app/infra/query-client";

beforeEach(() => { GlobalRegistrator.register({ url: "http://localhost:5173/" }); });
afterEach(async () => {
  getReactQueryClient().clear();
  await GlobalRegistrator.unregister();
});

const origin = "http://localhost:8787";

function createStore(client: Client, mount: string) {
  const server = createOpenworkServerClient({ baseUrl: origin, hostToken: "fixture-host" });
  return createProviderAuthStore({
    client: () => client,
    providers: () => [], providerDefaults: () => ({}), providerConnectedIds: () => [], disabledProviders: () => [],
    checkDesktopAppRestriction: () => false,
    selectedWorkspaceDisplay: () => ({ id: "workspace", name: "Workspace", path: "/workspace", preset: "default", workspaceType: "local" }),
    providerBaseUrl: () => `${origin}${mount}`, selectedWorkspaceRoot: () => "/workspace",
    runtimeWorkspaceId: () => "workspace",
    openworkServer: { getSnapshot: () => ({
      openworkServerStatus: "connected", openworkServerClient: server,
      openworkServerCapabilities: {}, openworkServerAuth: { hostToken: "fixture-host" },
    }) },
    setProviders: () => {}, setProviderDefaults: () => {}, setProviderConnectedIds: () => {}, setDisabledProviders: () => {},
    markOpencodeConfigReloadRequired: () => {},
  });
}

function mockServer(handle: (method: string, path: string) => Response | undefined) {
  const calls: string[] = [];
  const fetch = spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const path = new URL(request.url).pathname;
    calls.push(`${request.method} ${path}`);
    return handle(request.method, path) ?? Response.json({});
  });
  return { calls, restore: () => fetch.mockRestore() };
}

test("every replaced key reaches the running engine, even seconds after the last one", async () => {
  const server = mockServer((_method, path) => {
    if (path.endsWith("/global/health")) return Response.json({ healthy: true, version: "1.18.33" });
    if (path.endsWith("/provider")) return Response.json({ all: [], default: {}, connected: ["groq"] });
    return undefined;
  });
  const store = createStore(createClient(`${origin}/opencode`, "/workspace", {}), "/opencode");
  try {
    await store.submitProviderApiKey("groq", "first");
    await store.submitProviderApiKey("groq", "second");
    const steps = server.calls.flatMap((call) => /PUT .*\/auth\/groq$/.test(call) ? ["save"]
      : /POST .*\/engine\/reload$|\/instance\/dispose$/.test(call) ? ["reload"] : []);
    expect(steps).toEqual(["save", "reload", "save", "reload"]);
  } finally {
    store.dispose();
    server.restore();
  }
});

test("signing in again seconds after another change reaches the running engine", async () => {
  const server = mockServer((_method, path) => {
    if (path.endsWith("/global/health")) return Response.json({ healthy: true, version: "1.18.33" });
    if (path.endsWith("/config/providers")) return Response.json({
      providers: [{ id: "openai", name: "OpenAI", source: "api", env: [], options: {}, models: { fixture: { id: "fixture", name: "Fixture" } } }],
      default: {},
    });
    return undefined;
  });
  const store = createStore(createClient(`${origin}/opencode`, "/workspace", {}), "/opencode");
  try {
    await store.submitProviderApiKey("openai", "first");
    expect((await store.completeProviderAuthOAuth("openai", 0)).connected).toBe(true);
    const steps = server.calls.flatMap((call) => /PUT .*\/auth\/openai$/.test(call) ? ["save"] : /\/oauth\/callback$/.test(call) ? ["sign in"]
      : /POST .*\/engine\/reload$|\/instance\/dispose$/.test(call) ? ["reload"] : []);
    expect(steps).toEqual(["save", "reload", "sign in", "reload"]);
  } finally {
    store.dispose();
    server.restore();
  }
});

for (const replacing of [undefined, "cred_old"]) {
  test(`a rejected key shows why and is not reported as connected (${replacing ? "replace" : "connect"})`, async () => {
    const message = "Groq didn’t accept this key. Copy the whole key and try again. It wasn’t saved.";
    const server = mockServer((method, path) => method === "POST" && /\/connect\/key$|\/replace$/.test(path)
      ? Response.json({ code: "provider_key_rejected", message }, { status: 422 }) : undefined);
    const store = createStore(createClientV2(`${origin}/opencode2`, "/workspace", {}), "/opencode2");
    try {
      await expect(store.submitProviderApiKey("groq", "secret-value", undefined, replacing)).rejects.toThrow(message);
      const shown = store.getSnapshot().providerAuthError;
      expect(shown).toBe(message);
      expect(shown).not.toContain("secret-value");
      expect(store.getSnapshot().providerAuthBusy).toBe(false);
    } finally {
      store.dispose();
      server.restore();
    }
  });
}
