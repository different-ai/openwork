import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import type { DenDesktopConfig } from "../src/app/lib/den";

const ownsDom = !GlobalRegistrator.isRegistered;
if (ownsDom) GlobalRegistrator.register({ url: "https://app.example.test/" });
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, Routes, Route } = await import("react-router");
const { DenAuthContext, publishVerifiedDenIdentity } = await import("../src/react-app/kernel/den-auth-context");
const { initializeDenBootstrapConfig, setDenBootstrapConfig, writeDenSettings } = await import("../src/app/lib/den");
const { readStoredDefaultModel } = await import("../src/react-app/kernel/model-config");
const { PlatformProvider, createDefaultPlatform } = await import("../src/react-app/kernel/platform");
const { TooltipProvider } = await import("../src/components/ui/tooltip");
const configModule = { ...await import("../src/react-app/domains/cloud/desktop-config-provider") };
const bootModule = { ...await import("../src/react-app/shell/boot-state") };
const featureModule = { ...await import("../src/react-app/domains/session/status/use-desktop-feature") };
let config: DenDesktopConfig;
const refreshFresh = mock(async () => config);
mock.module("../src/react-app/domains/cloud/desktop-config-provider", () => ({
  ...configModule, useDesktopConfig: () => ({ config, freshConfigStatus: "ready", refreshFresh }),
}));
mock.module("../src/react-app/shell/boot-state", () => ({ ...bootModule, useBootState: () => ({ markRouteReady() {} }) }));
mock.module("../src/react-app/domains/session/status/use-desktop-feature", () => ({ ...featureModule, useDesktopFeature: () => true }));
const { ResourceSelectionPage } = await import("../src/react-app/domains/cloud/org-onboarding-page");

const organizationId = "org_01j00000000000000000000000";
const identity = { principalId: "member", organizationId };
const choice = { providerId: "lpr_01j00000000000000000000000", modelId: "example" };
const auth = {
  status: "signed_in", verifiedIdentity: identity, user: { id: "member", email: "member@example.test", name: "Member" },
  error: null, isSignedIn: true, refresh: async () => {},
} satisfies React.ContextType<typeof DenAuthContext>;
const baseUrl = "https://den.example.test";
const platform = createDefaultPlatform();
const rootElement = document.createElement("div");
let root: ReturnType<typeof createRoot>;
let client: QueryClient;
beforeEach(async () => {
  window.localStorage.clear();
  await initializeDenBootstrapConfig();
  await setDenBootstrapConfig({ baseUrl, apiBaseUrl: baseUrl });
  writeDenSettings({ baseUrl, apiBaseUrl: baseUrl, activeOrgId: organizationId, authToken: "fixture-session" }, { persistBootstrap: false });
  publishVerifiedDenIdentity(identity);
  config = { chatModelDefaults: { locked: false, personal: null } };
  refreshFresh.mockClear();
  client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  const prefix = ["den-org-onboarding", baseUrl, organizationId];
  client.setQueryData([...prefix, "providers"], [{
    id: choice.providerId, name: "Example", providerId: "custom", source: "custom",
    models: [{ id: choice.modelId, name: "Example model" }],
  }]);
  for (const key of ["gateway-providers", "marketplaces"]) client.setQueryData([...prefix, key], []);
  document.body.append(rootElement);
  root = createRoot(rootElement);
});
afterEach(async () => {
  await act(async () => root.unmount());
  rootElement.remove();
  client.clear();
  publishVerifiedDenIdentity(null);
  mock.restore();
});
afterAll(async () => {
  mock.module("../src/react-app/domains/cloud/desktop-config-provider", () => configModule);
  mock.module("../src/react-app/shell/boot-state", () => bootModule);
  mock.module("../src/react-app/domains/session/status/use-desktop-feature", () => featureModule);
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  if (ownsDom) await GlobalRegistrator.unregister();
});

function button(label: string) {
  return Array.from(rootElement.querySelectorAll("button")).find(item => item.textContent?.includes(label));
}
async function click(label: string) {
  const item = button(label);
  if (!item || item.disabled) throw new Error(`Missing enabled ${label}: ${rootElement.textContent}`);
  await act(async () => item.click());
}
async function openResources() {
  await act(async () => root.render(
    <MemoryRouter initialEntries={["/resources"]}>
      <QueryClientProvider client={client}><PlatformProvider value={platform}><DenAuthContext value={auth}>
        <TooltipProvider><Routes>
          <Route path="/resources" element={<ResourceSelectionPage />} />
          <Route path="/session" element="Workspace opened" />
        </Routes></TooltipProvider>
      </DenAuthContext></PlatformProvider></QueryClientProvider>
    </MemoryRouter>,
  ));
  await click("AI Providers");
}

for (const result of ["failed", "unconfirmed", "verified"]) {
  test(`onboarding advances with a chosen model only after verifying the personal save (${result})`, async () => {
    const sent: unknown[] = [];
    spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      if (!new URL(request.url).pathname.endsWith("/v1/me/chat-model") || request.method !== "PUT") return Response.json({}, { status: 404 });
      sent.push(await request.json());
      if (result === "failed") return Response.json({ error: "unknown_model" }, { status: 400 });
      if (result === "verified") config = { chatModelDefaults: { locked: false, personal: choice } };
      return Response.json({ model: choice });
    });
    const original = readStoredDefaultModel();
    await openResources();
    await click("Make my default");
    expect(rootElement.textContent).toContain("will be set as your default model");
    await click("Continue to workspace");
    expect(sent).toEqual([{ model: choice }]);
    expect(readStoredDefaultModel()).toEqual(original);
    expect(rootElement.textContent).not.toContain("will be set as your default model");
    if (result !== "verified") {
      expect(button("Make my default")).toBeDefined();
      expect(rootElement.textContent).not.toContain("Workspace opened");
      await click("Continue to workspace");
      expect(sent).toHaveLength(1);
    }
    expect(rootElement.textContent).toContain("Workspace opened");
  });
}

test("a locked starting model keeps onboarding usable without offering a personal save", async () => {
  config = { chatModelDefaults: { locked: true, personal: choice } };
  await openResources();
  expect(rootElement.textContent).toContain("Your organization sets the starting model");
  expect(button("Make my default")).toBeUndefined();
  await click("Continue to workspace");
  expect(rootElement.textContent).toContain("Workspace opened");
});
