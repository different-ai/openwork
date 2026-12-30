import { interceptRequests } from "./composition-fetch";
import { afterAll, afterEach, beforeAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, type ReactNode } from "react";
import type { Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { compose, createPartHost, PublicParts, type ClientExports, type UI } from "@openwork/ui/modules";
import { SidebarProvider, useSidebar } from "../src/components/ui/sidebar";
import { AppFrame } from "../src/react-app/kernel/modules/app-frame";

const ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined";
const previous = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
beforeAll(() => {
  if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/", width: 1440, height: 900 });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previous);
  if (ownsDom) await GlobalRegistrator.unregister();
});

let root: Root;
let container: HTMLElement;
let host: ReturnType<typeof createPartHost>;
beforeEach(async () => {
  const { createRoot } = await import("react-dom/client");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  host = createPartHost();
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

function plan(changes: ClientExports) {
  const app = { id: "office", version: "1", name: "Office" };
  const view = compose({
    ...app, sources: [{ ...app, entry: "client.tsx", digest: "fixture", files: [], permissions: [], features: {}, exports: changes }],
  }, { app, workspaceId: "test", recording: false });
  expect(view.report.features.every(feature => !feature.error)).toBe(true);
  return view.parts;
}

function Navigation() {
  const { toggleSidebar } = useSidebar();
  return <button onClick={toggleSidebar}>Navigation</button>;
}

const workspace = (
  <SidebarProvider>
    <AppFrame section="workspace" navigation={<Navigation />}><main><input />Chat</main></AppFrame>
  </SidebarProvider>
);

async function render(changes: ClientExports, children: ReactNode = workspace) {
  const parts = plan(changes);
  await act(async () => root.render(<PublicParts environment={{ host }} plan={parts}>{children}</PublicParts>));
}

test("a reviewed frame reorders native slots and observes the live navigation state", async () => {
  await render({ app: { layout: {
    render: ({ section, navigationOpen, slots }) => (
      <section data-area={section} data-open={navigationOpen}>{slots.main}{slots.navigation}</section>
    ),
  } } });
  const frame = container.querySelector("section");
  expect(frame?.dataset.area).toBe("workspace");
  expect(frame?.firstElementChild?.tagName).toBe("MAIN");
  expect(frame?.dataset.open).toBe("true");
  await act(async () => container.querySelector("button")?.click());
  expect(frame?.dataset.open).toBe("false");
  expect(host.count("app.layout.navigation")).toBe(1);
  await render({});
  expect(container.querySelector("section")).toBeNull();
  expect(container.querySelector('[data-slot="sidebar-wrapper"]')?.firstElementChild?.tagName).toBe("BUTTON");
});

test("the phone frame reports the mobile sheet independently of desktop sidebar state", async () => {
  const media = window.matchMedia("(max-width: 1023px)");
  Object.defineProperty(media, "matches", { value: true });
  const match = spyOn(window, "matchMedia").mockReturnValue(media);
  try {
    await render({ app: { layout: {
      before: [{ id: "state", render: ({ mobile, navigationOpen }) => <output>{String(mobile)} / {String(navigationOpen)}</output> }],
    } } });
    expect(container.querySelector("output")?.textContent).toBe("true / false");
    await act(async () => container.querySelector("button")?.click());
    expect(container.querySelector("output")?.textContent).toBe("true / true");
  } finally {
    match.mockRestore();
  }
});

test("changing only navigation and adding a sibling keeps the main editor and its selection", async () => {
  await render({});
  const input = container.querySelector("input");
  if (!input) throw new Error("Missing draft");
  input.focus();
  input.value = "unsaved";
  input.setSelectionRange(1, 4);
  await render({ app: { layout: {
    after: [{ id: "extra", render: props => <aside>{Object.keys(props).sort().join(",")}</aside> }],
    navigation: { wrap: ({ children }) => <nav>{children}</nav> },
  } } });
  expect(container.querySelector("nav button")).toBeTruthy();
  expect(container.querySelector("aside")?.textContent).toBe("mobile,navigationOpen,section");
  expect(document.activeElement).toBe(input);
  expect(input.selectionStart).toBe(1);
  expect(input.selectionEnd).toBe(4);
  await render({});
  expect(container.querySelector("input")).toBe(input);
  expect(input.value).toBe("unsaved");
});

type Layout = NonNullable<NonNullable<UI["app"]>["layout"]>;
const invalid: [string, Layout][] = [
  ["blank frame", { render: () => null }],
  ["missing navigation", { render: ({ slots }) => slots.main }],
  ["duplicate content", { render: ({ slots }) => <>{slots.navigation}{slots.main}<section>{slots.main}</section></> }],
  ["broken wrapper", { wrap: () => <aside /> }],
];
test.each(invalid)("restores native navigation and content after a %s", async (_, layout) => {
  await render({ app: { layout } });
  expect(host.errors("app.layout")).toBe(1);
  expect(container.querySelectorAll("button")).toHaveLength(1);
  expect(container.querySelectorAll("main")).toHaveLength(1);
  expect(container.querySelector("aside")).toBeNull();
  await render({});
  expect(host.errors("app.layout")).toBe(0);
});

test("an invalid child wrapper restores only navigation, keeping the reviewed outer frame", async () => {
  await render({ app: { layout: {
    wrap: ({ children }) => <article>{children}</article>,
    navigation: { render: () => null },
  } } });
  expect(host.errors("app.layout.navigation")).toBe(1);
  expect(host.errors("app.layout")).toBe(0);
  expect(container.querySelector("article > button")?.textContent).toBe("Navigation");
  expect(container.querySelector("article > main")?.textContent).toBe("Chat");
});

test("the Settings shell keeps its own modal, native actions and recovery outside the custom frame", async () => {
  const { DesktopConfigProvider } = await import("../src/react-app/domains/cloud/desktop-config-provider");
  const { SettingsShell } = await import("../src/react-app/domains/settings/shell/settings-shell");
  const { DenAuthContext } = await import("../src/react-app/kernel/den-auth-context");
  const { createDefaultPlatform, PlatformProvider } = await import("../src/react-app/kernel/platform");
  const { ShellConfigProvider } = await import("../src/react-app/shell/shell-config");
  const fetch = interceptRequests(async () => Response.json({}));
  const close = mock(() => {});
  const changes: ClientExports = {
    app: { layout: { wrap: ({ section, children }) => <article data-area={section}>{children}</article> } },
    settings: { frame: {
      heading: { title: "Preferences" },
      find: { render: ({ invoke }) => <button data-search onClick={invoke}>Search</button> },
      close: { label: "Return to chat" },
    } },
  };
  const platform = createDefaultPlatform();
  const settings = (activeTab: "general" | "recovery", compact = false) => (
    <PlatformProvider value={platform}>
      <DenAuthContext.Provider value={{ status: "signed_out", isSignedIn: false, user: null, verifiedIdentity: null, error: null, refresh: async () => {} }}>
        <DesktopConfigProvider><ShellConfigProvider><MemoryRouter>
          <SettingsShell activeTab={activeTab} compact={compact} onSelectTab={() => {}} developerMode={false}
            selectedWorkspaceId="test" selectedWorkspaceName="Test" selectedWorkspaceColor="" workspaces={[]}
            onSelectWorkspace={() => {}} onClose={close} modalSlot={<div role="dialog">Host</div>}>
            <div data-current-page>{activeTab}</div>
          </SettingsShell>
        </MemoryRouter></ShellConfigProvider></DesktopConfigProvider>
      </DenAuthContext.Provider>
    </PlatformProvider>
  );
  try {
    await render(changes, settings("general"));
    expect(container.querySelector('[data-area="settings"] [data-current-page]')?.textContent).toBe("general");
    expect(container.querySelector("[data-settings-titlebar]")?.textContent).toContain("Preferences");
    const modal = container.querySelector('[role="dialog"]');
    expect(modal?.textContent).toBe("Host");
    expect(modal?.closest("article")).toBeNull();
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Return to chat"]')?.click());
    expect(close).toHaveBeenCalledTimes(1);
    await act(async () => container.querySelector<HTMLButtonElement>("button[data-search]")?.click());
    expect(container.querySelector('[data-testid="settings-find"]')).toBeTruthy();
    await render(changes, settings("recovery"));
    expect(host.inactive("app.layout")).toBe(1);
    expect(container.querySelector("[data-area]")).toBeNull();
    expect(container.querySelector("[data-current-page]")?.textContent).toBe("recovery");
    expect(container.querySelector('[role="dialog"]')).toBe(modal);
    expect(container.querySelector('button[aria-label="Return to chat"]')).toBeNull();
    expect(container.querySelector('[data-testid="settings-find-button"]')).toBeTruthy();
    await render(changes, settings("general", true));
    expect(host.count("app.layout")).toBe(0);
    expect(container.querySelector('button[aria-label="Return to chat"]')).toBeTruthy();
  } finally {
    fetch.mockRestore();
  }
});
