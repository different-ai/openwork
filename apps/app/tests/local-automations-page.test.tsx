/** @jsxImportSource react */
import { afterAll, afterEach, expect, mock, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router";

const ownsDom = !GlobalRegistrator.isRegistered;
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const den = await import("../src/app/lib/den");
const { createOpenworkServerClient } = await import("../src/app/lib/openwork-server");
const { TooltipProvider } = await import("../src/components/ui/tooltip");
const { DesktopConfigProvider } = await import("../src/react-app/domains/cloud/desktop-config-provider");
const { DenAuthContext } = await import("../src/react-app/kernel/den-auth-context");
const { createDefaultPlatform, PlatformProvider } = await import("../src/react-app/kernel/platform");
const { AutomationsPage } = await import("../src/react-app/domains/automations/automations-page");
const { useDesktopFeature } = await import("../src/react-app/domains/session/status/use-desktop-feature");

function Page(props: { server: ReturnType<typeof createOpenworkServerClient> }) {
  const withoutAccount = useDesktopFeature("localAutomations");
  return <AutomationsPage serverClient={props.server} workspaceId="ws_1" withoutAccount={withoutAccount} onSignIn={() => undefined} />;
}

afterEach(() => mock.restore());
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  if (ownsDom) await GlobalRegistrator.unregister();
});

const saved = {
  automation: {
    id: "automation_1", organizationId: "local", ownerMemberId: "local", name: "Morning report", state: "active",
    currentRevisionId: "rev_1", nextDueAt: 2, latestRunAt: null, needsAttentionReason: null, createdAt: 1, updatedAt: 1, archivedAt: null,
  },
  revision: {
    id: "rev_1", automationId: "automation_1", version: 1, instructions: "Summarize.",
    schedule: { kind: "daily", timezone: "UTC", hour: 9, minute: 0 }, model: { providerId: "local", modelId: "fast" },
    executionTarget: "desktop", workspaceId: "ws_1", maximumRuntimeMs: 900_000, digest: "0123456789abcdef", createdAt: 1,
  },
  latestRun: null,
};

async function openSignedOut(input: { features: Record<string, boolean>; items: unknown[] }) {
  const denClient = den.createDenClient({ baseUrl: "http://localhost" });
  spyOn(den, "createDenClient").mockReturnValue(denClient);
  spyOn(denClient, "getDeploymentFeatures").mockResolvedValue(input.features);
  const server = createOpenworkServerClient({ baseUrl: "http://localhost:1" });
  spyOn(server, "requestLocalAutomations").mockResolvedValue({ items: input.items, nextCursor: null });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const signedOut = { status: "signed_out" as const, user: null, verifiedIdentity: null, error: null, isSignedIn: false, refresh: async () => undefined };
  await act(async () => root.render(
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider><PlatformProvider value={createDefaultPlatform()}>
        <DenAuthContext.Provider value={signedOut}>
          <DesktopConfigProvider><MemoryRouter initialEntries={["/automations"]}>
            <Page server={server} />
          </MemoryRouter></DesktopConfigProvider>
        </DenAuthContext.Provider>
      </PlatformProvider></TooltipProvider>
    </QueryClientProvider>,
  ));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  const button = (label: string) => [...host.querySelectorAll("button")].find((entry) => entry.textContent?.includes(label));
  return { host, button, close: async () => { await act(async () => root.unmount()); host.remove(); } };
}

test("the signed-out page only offers sign-in while the feature is off", async () => {
  const page = await openSignedOut({ features: {}, items: [] });
  expect(page.button("Sign in")).toBeDefined();
  expect(page.button("Use without an account")).toBeUndefined();
  await page.close();
});

test("with the feature on, people can start an automation without signing in", async () => {
  const page = await openSignedOut({ features: { localAutomations: true }, items: [] });
  expect(page.button("Sign in")).toBeDefined();
  await act(async () => page.button("Use without an account")?.click());
  expect(page.host.textContent).toContain("Create Automation");
  await page.close();
});

test("turning the feature off keeps saved automations in reach but stops new ones", async () => {
  const page = await openSignedOut({ features: {}, items: [saved] });
  expect(page.host.textContent).toContain("Morning report");
  expect(page.button("New Automation")).toBeUndefined();
  await page.close();
});
