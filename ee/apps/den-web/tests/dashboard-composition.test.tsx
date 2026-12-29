import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { PublicPart, type ClientApp } from "@openwork/ui/modules";
import { DashboardParts, dashboardScope, loadDashboard } from "../app/(den)/dashboard/_providers/dashboard-parts";

const pin = { organization: "a", digest: "approved", app: "desk" };
const current = {
  member: { id: "member", userId: "person" }, user: "person", activeOrg: "a", organization: "a", enabled: true, changing: false,
};
const app: ClientApp = {
  id: "desk", version: "1.0.0", name: "Dashboard", sources: [{
    id: "links", name: "Help", version: "1.1.0", digest: "example", permissions: [], files: [], entry: "help.ts",
    features: { support: { ui: { dashboard: { docs: { label: "Help center" } } } } },
  }],
};
const catalog = { organizationId: "a", apps: [{ ...app, sources: [] }] };
const source = Object.assign(async (id: string) => {
  expect(id).toBe("desk");
  return { organizationId: "a", apps: [app] };
}, { catalog });
const ownsDom = !GlobalRegistrator.isRegistered;
const actMode = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
beforeAll(() => {
  if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/dashboard" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", actMode);
  if (ownsDom) await GlobalRegistrator.unregister();
});

test("the approved dashboard is unavailable while switching, signed out, mismatched or disabled", () => {
  for (const patch of [
    { enabled: false }, { changing: true }, { activeOrg: "b" }, { user: "other" }, { organization: "b" },
    { member: undefined }, { user: undefined }, { activeOrg: undefined },
  ]) expect(dashboardScope(pin, { ...current, ...patch })).toBeNull();
  expect(dashboardScope({ ...pin, digest: "" }, current)).toBeNull();
  expect(dashboardScope(pin, current)).toEqual(["approved", "desk", "a", "member", "person"]);
});

test("catalog, activated organization and app version must all match, even when an import ends late", async () => {
  const lifetime = new AbortController();
  const run = (entry: typeof source) => loadDashboard(pin, lifetime.signal, async () => entry);
  expect(await run(source)).toEqual(app);
  expect(await run(Object.assign(async () => ({ organizationId: "b", apps: [app] }), { catalog }))).toBeNull();
  expect(await run(Object.assign(async () => ({ organizationId: "a", apps: [{ ...app, version: "2" }] }), { catalog }))).toBeNull();
  let activated = false;
  const wrong = Object.assign(async () => { activated = true; return source("desk"); }, {
    catalog: { ...catalog, organizationId: "b" },
  });
  expect(await run(wrong)).toBeNull();
  expect(activated).toBe(false);
  const late = Object.assign(async () => {
    lifetime.abort();
    return source("desk");
  }, { catalog });
  await expect(run(late)).rejects.toThrow();
});

test("only the live organization mounts the chosen view, revocation and recovery restore native content", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  const cache = new QueryClient();
  let count = 0;
  const read = async () => { count++; return source; };
  const draw = async (session: typeof current, digest = pin.digest) => {
    await act(async () => root.render(<QueryClientProvider client={cache}>
      <DashboardParts session={session} pin={{ ...pin, digest }} read={read}>
        <PublicPart path="dashboard.docs" value={{ label: "Docs", Icon: () => null }}>
          {({ label }) => <a href="/docs">{label}</a>}
        </PublicPart>
      </DashboardParts>
    </QueryClientProvider>));
    await act(async () => { await Bun.sleep(12); });
    expect(container.querySelector("a")?.getAttribute("href")).toBe("/docs");
    return container.textContent;
  };
  try {
    expect(await draw({ ...current, activeOrg: "b" })).toBe("Docs");
    expect(count).toBe(0);
    expect(await draw(current)).toBe("Help center");
    expect(count).toBe(1);
    window.history.replaceState(null, "", "/dashboard?openwork-ui=native");
    expect(await draw(current)).toBe("Docs");
    expect(count).toBe(1);
    window.history.replaceState(null, "", "/dashboard");
    expect(await draw(current)).toBe("Help center");
    const activated = count;
    expect(await draw({ ...current, enabled: false })).toBe("Docs");
    expect(await draw({ ...current, changing: true })).toBe("Docs");
    expect(await draw({ ...current, user: "different" })).toBe("Docs");
    window.history.replaceState(null, "", "/dashboard?openwork-ui=native");
    expect(await draw(current, "second-release")).toBe("Docs");
    expect(count).toBe(activated);
  } finally {
    window.history.replaceState(null, "", "/dashboard");
    await act(async () => root.unmount());
    cache.clear();
  }
});
