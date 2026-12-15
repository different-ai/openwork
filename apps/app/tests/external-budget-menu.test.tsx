/** @jsxImportSource react */
import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { GatewayUsageStatus } from "@openwork/types/den/gateway-usage-limits";
import { act, type ComponentProps } from "react";
import { MemoryRouter } from "react-router";

const ownedDom = !GlobalRegistrator.isRegistered && typeof document === "undefined";
const real = { ...await import("../src/react-app/domains/cloud/use-gateway-usage") };
const primitives = { ...await import("../src/components/ui/dropdown-menu") };
mock.module("../src/components/ui/dropdown-menu", () => ({
  ...primitives,
  DropdownMenuItem: (props: ComponentProps<typeof primitives.DropdownMenuItem>) => <div data-testid="gateway-usage-menu-item">{props.children}</div>,
}));
let data: GatewayUsageStatus | undefined;
let isPending = false;
let isError = false;
mock.module("../src/react-app/domains/cloud/use-gateway-usage", () => ({
  ...real,
  useGatewayUsage: () => ({ authorized: true, data, query: { isPending, isError } }),
}));
let MenuItem: typeof import("../src/react-app/domains/cloud/gateway-usage-panel")["GatewayUsageMenuItem"];
let createRoot: typeof import("react-dom/client")["createRoot"];
beforeAll(async () => {
  if (ownedDom) GlobalRegistrator.register({ url: "https://desktop.example.test" });
  ({ createRoot } = await import("react-dom/client"));
  ({ GatewayUsageMenuItem: MenuItem } = await import("../src/react-app/domains/cloud/gateway-usage-panel"));
});
afterAll(async () => {
  mock.module("../src/react-app/domains/cloud/use-gateway-usage", () => real);
  mock.module("../src/components/ui/dropdown-menu", () => primitives);
  if (ownedDom) await GlobalRegistrator.unregister();
});

const base: GatewayUsageStatus = { organizationId: "org", memberId: "member", serverTime: "2026-12-14T00:00:00.000Z",
  state: "unlimited", buckets: [], coverage: { complete: true, unpricedRequests: 0 }, externalBudgets: [] };
function menu() {
  return <MemoryRouter><MenuItem /></MemoryRouter>;
}

test("Account menu distinguishes local, delegated, untracked and unverified limits", async () => {
  const previous = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  const node = document.createElement("div");
  document.body.append(node);
  const root = createRoot(node);
  async function text() {
    await act(async () => root.render(menu()));
    const item = document.querySelector('[data-testid="gateway-usage-menu-item"]');
    expect(item).not.toBeNull();
    return item?.textContent;
  }
  try {
    isPending = true;
    expect(await text()).not.toContain("No limit");
    isPending = false;
    isError = true;
    expect(await text()).toContain("Limits not verified");
    expect(await text()).not.toContain("No limit");
    isError = false;
    data = base;
    expect(await text()).toContain("No limit");
    for (const mode of ["delegated", "untracked"] as const) {
      data = { ...base, externalBudgets: [{ providerId: "provider", providerName: "Fixture connection", providerKind: "truefoundry", mode }] };
      expect(await text()).toContain(mode === "delegated" ? "Budgets managed in TrueFoundry" : "Not limited by OpenWork");
      expect(await text()).not.toContain("No limit");
    }
  } finally {
    await act(async () => root.unmount());
    node.remove();
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previous);
  }
});
