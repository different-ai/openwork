/** @jsxImportSource react */
import { afterAll, afterEach, beforeAll, beforeEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";
import type { Root } from "react-dom/client";
import { MemoryRouter, useLocation } from "react-router";

const ownedDom = !GlobalRegistrator.isRegistered && typeof document === "undefined";
let createRoot: typeof import("react-dom/client")["createRoot"];
let AccountStatusMenu: typeof import("../src/react-app/domains/session/sidebar/account-status-menu")["AccountStatusMenu"];
let ShellConfigProvider: typeof import("../src/react-app/shell/shell-config")["ShellConfigProvider"];
let root: Root | null = null;
let host: HTMLDivElement;
let previousAct: unknown;
let controlSettingsBlocked = false;

// Keep the router, menu primitives, status resolution, and shell config real.
// Only replace context hooks that require the desktop/cloud application shell.
mock.module("../src/react-app/domains/cloud/den-auth-provider", () => ({
  useDenAuth: () => ({
    isSignedIn: true,
    status: "signed-in",
    user: { id: "test-user", name: "Test User", email: "test@example.com" },
    verifiedIdentity: null,
  }),
  isDenSessionRestoring: () => false,
}));
mock.module("../src/react-app/kernel/platform", () => ({
  usePlatform: () => ({ openLink: () => {} }),
}));
mock.module("../src/react-app/shell/control/control-provider", () => ({
  useControlAction: () => {},
}));
mock.module("../src/react-app/domains/cloud/desktop-config-provider", () => ({
  useOrgRestrictions: () => ({}),
  useDesktopRestriction: (key: string) => key === "allowControlSettings" && controlSettingsBlocked,
}));
mock.module("../src/react-app/domains/cloud/use-gateway-usage", () => ({
  useGatewayUsage: () => ({ authorized: false }),
}));

beforeAll(async () => {
  if (ownedDom) GlobalRegistrator.register({ url: "http://localhost/" });
  createRoot = (await import("react-dom/client")).createRoot;
  AccountStatusMenu = (await import("../src/react-app/domains/session/sidebar/account-status-menu")).AccountStatusMenu;
  ShellConfigProvider = (await import("../src/react-app/shell/shell-config")).ShellConfigProvider;
});
afterAll(async () => { if (ownedDom) await GlobalRegistrator.unregister(); });
beforeEach(() => {
  previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  controlSettingsBlocked = false;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = null;
  host.remove();
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
});

function LocationProbe() {
  return <output data-testid="location">{useLocation().pathname}</output>;
}

async function openMenu(developerMode: boolean, onOpenDiagnostics?: () => void) {
  await act(async () => root?.render(
    <MemoryRouter initialEntries={["/workspace/test/session/test"]}>
      <ShellConfigProvider>
        <AccountStatusMenu
          clientConnected
          openworkServerStatus="connected"
          developerMode={developerMode}
          showConnectionStatus
          providerConnectedIds={["openwork"]}
          mcpConnectedCount={0}
          openWorkConnectState={{ status: "failed", issue: null, attempt: 1, maxAttempts: 1 }}
          onOpenDiagnostics={onOpenDiagnostics}
        />
        <LocationProbe />
      </ShellConfigProvider>
    </MemoryRouter>,
  ));
  const trigger = host.querySelector<HTMLButtonElement>('[aria-label="Account menu"]');
  expect(trigger).not.toBeNull();
  await act(async () => { trigger?.click(); });
  const menu = document.querySelector('[role="menu"]');
  expect(menu).not.toBeNull();
  expect(menu?.textContent).toContain("OpenWork Connect: Needs attention");
  return menu;
}

function diagnosticsAction() {
  return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    .find(item => item.textContent?.trim() === "Run diagnostics");
}

test.each([
  [false, "/settings/advanced/agent-access"],
  [true, "/settings/debug"],
] satisfies [boolean, string][])("Run diagnostics with developerMode=%s navigates to %s", async (developerMode, destination) => {
  await openMenu(developerMode);
  const action = diagnosticsAction();
  expect(action).toBeDefined();
  await act(async () => { action?.click(); });
  expect(host.querySelector('[data-testid="location"]')?.textContent).toBe(destination);
});

test.each([false, true])("Run diagnostics delegates to the route that preserves conversation context with developerMode=%s", async (developerMode) => {
  let opened = 0;
  await openMenu(developerMode, () => { opened += 1; });
  const action = diagnosticsAction();
  expect(action).toBeDefined();
  await act(async () => { action?.click(); });
  expect(opened).toBe(1);
  // Do not also navigate without the conversation context after delegating.
  expect(host.querySelector('[data-testid="location"]')?.textContent).toBe("/workspace/test/session/test");
});

test.each([false, true])("allowControlSettings restriction hides Run diagnostics with developerMode=%s", async (developerMode) => {
  controlSettingsBlocked = true;
  const menu = await openMenu(developerMode);
  expect(diagnosticsAction()).toBeUndefined();
  expect(menu?.textContent).toContain("Account");
  expect(host.querySelector('[data-testid="location"]')?.textContent).toBe("/workspace/test/session/test");
});

let organizationAvailable = false;
const organizationOpen = mock(() => {});
mock.module("../src/react-app/infra/organization-navigation", () => ({
  useOpenOrganizationPage: () => () => {},
  useOrganizationNavigation: () => organizationAvailable ? { open: organizationOpen } : null,
}));

test.each([false, true])("Account entry follows Settings only when available (%s)", async enabled => {
  organizationAvailable = enabled;
  organizationOpen.mockClear();
  const menu = await openMenu(false);
  const rows = [...menu!.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  const labels = rows.map(row => row.textContent?.trim());
  const index = labels.indexOf("Settings");
  expect(index).toBeGreaterThanOrEqual(0);
  expect(labels.includes("Organization setting")).toBe(enabled);
  if (enabled) {
    expect(labels[index + 1]).toBe("Organization setting");
    await act(async () => rows[index + 1].click());
    expect(organizationOpen).toHaveBeenCalledTimes(1);
  }
  organizationAvailable = false;
});

test("restricted accounts cannot enter an available organization page", async () => {
  organizationAvailable = true;
  controlSettingsBlocked = true;
  try {
    const menu = await openMenu(false);
    expect(menu!.textContent).not.toContain("Organization setting");
  } finally {
    controlSettingsBlocked = false;
    organizationAvailable = false;
  }
});
