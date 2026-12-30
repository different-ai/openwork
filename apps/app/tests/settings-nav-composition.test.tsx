import { interceptRequests } from "./composition-fetch";
import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { UI } from "@openwork/ui/modules";
import type { SettingsShellProps } from "../src/react-app/domains/settings/shell/settings-shell";

const ownsDom = !GlobalRegistrator.isRegistered && typeof window === "undefined";
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/", width: 1440, height: 900 });
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, useLocation, useNavigate } = await import("react-router");
const { compose, createPartHost, PublicParts } = await import("@openwork/ui/modules");
const config = await import("../src/react-app/domains/cloud/desktop-config-provider");
const { DenAuthContext } = await import("../src/react-app/kernel/den-auth-context");
const { createDefaultPlatform, PlatformProvider } = await import("../src/react-app/kernel/platform");
const { SettingsShell } = await import("../src/react-app/domains/settings/shell/settings-shell");
const { ShellConfigProvider } = await import("../src/react-app/shell/shell-config");
const { parseSettingsPath } = await import("../src/react-app/shell/settings-route");
const { workspaceSettingsRoute } = await import("../src/react-app/shell/workspace-routes");
const { useViewHistory, ViewHistoryProvider } = await import("../src/react-app/shell/view-history");
const { HistoryArrows } = await import("../src/react-app/shell/sidebar-chrome");

const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
let root: ReturnType<typeof createRoot>;
let container: HTMLDivElement;
let environment: { host: ReturnType<typeof createPartHost> };
let blocked = false;
const restore: (() => void)[] = [];
const selected = mock((_tab: string) => {});
const close = mock(() => {});
const workspace = mock((_id: string) => {});
const update = mock(() => {});

beforeEach(() => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  const fetch = interceptRequests(async () => Response.json({}));
  const restrictions = spyOn(config, "useCheckDesktopRestriction")
    .mockReturnValue(({ restriction }) => blocked && restriction === "allowControlSettings");
  restore.push(() => fetch.mockRestore(), () => restrictions.mockRestore());
  blocked = false;
  for (const command of [selected, close, workspace, update]) command.mockClear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  environment = { host: createPartHost() };
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  for (const reset of restore.splice(0)) reset();
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
});

afterAll(async () => { if (ownsDom) await GlobalRegistrator.unregister(); });

type Options = Partial<Pick<SettingsShellProps, "developerMode" | "compact" | "activeTab" | "showUpdateToolbar">>;

function RoutedShell({ compact, developerMode = false, activeTab, showUpdateToolbar }: Options) {
  const location = useLocation();
  const navigate = useNavigate();
  const history = useViewHistory();
  return (
    <SettingsShell compact={compact} paneHistory={history} developerMode={developerMode}
      activeTab={activeTab ?? parseSettingsPath(location.pathname).tab}
      onSelectTab={tab => { selected(tab); void navigate(workspaceSettingsRoute("private-id", tab)); }}
      onClose={close} onSelectWorkspace={workspace} selectedWorkspaceName="Private workspace"
      selectedWorkspaceColor="" selectedWorkspaceId="private-id" headerStatus="Private service" busyHint="Private status"
      workspaces={[{ id: "private-id", name: "Private workspace", color: "" }, { id: "other", name: "Other", color: "" }]}
      showUpdateToolbar={showUpdateToolbar} updateToolbarDisabled updateToolbarSpinning updateToolbarLabel="Checking"
      updateToolbarActionLabel="Install" updateRestartBlockedMessage="Private reason" onUpdateToolbarAction={update}>
      <main data-route={location.pathname}><input data-draft defaultValue="unsaved" /></main>
    </SettingsShell>
  );
}

async function mount(options: Options = {}) {
  await act(async () => root.render(
    <PublicParts environment={environment}>
      <PlatformProvider value={createDefaultPlatform()}>
        <DenAuthContext.Provider value={{ status: "signed_out", isSignedIn: false, user: null, verifiedIdentity: null, error: null, refresh: async () => {} }}>
          <config.DesktopConfigProvider><ShellConfigProvider>
            <MemoryRouter initialEntries={[workspaceSettingsRoute("private-id")]}>
              <ViewHistoryProvider><RoutedShell {...options} /></ViewHistoryProvider>
            </MemoryRouter>
          </ShellConfigProvider></config.DesktopConfigProvider>
        </DenAuthContext.Provider>
      </PlatformProvider>
    </PublicParts>,
  ));
}

type Settings = NonNullable<UI["settings"]>;
function resolve(settings: Settings) {
  const app = { id: "office", version: "1", name: "Office" };
  return compose({
    ...app, sources: [{ ...app, entry: "client.tsx", digest: "fixture", files: [], permissions: [], features: {}, exports: { settings } }],
  }, { app, workspaceId: "test", recording: false });
}

async function edit(settings: Settings) {
  const { parts, report } = resolve(settings);
  expect(report.features.every(feature => !feature.error)).toBe(true);
  await act(async () => environment.host.commit(parts));
  return report;
}

function element<T extends HTMLElement = HTMLElement>(selector: string) {
  const node = document.querySelector<T>(selector);
  if (!node) throw new Error("Missing " + selector);
  return node;
}

async function key(node: HTMLElement, key: string) {
  await act(async () => { node.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); });
}

test("sidebar group order, a single tab and its heading can change independently while the draft keeps focus", async () => {
  await mount();
  const draft = element<HTMLInputElement>("[data-draft]");
  draft.focus();
  draft.setSelectionRange(1, 5);
  const changes: Settings = {
    navigation: {
      groups: { render: ({ slots }) => <nav>{slots.cloud}{slots.global}{slots.workspace}{slots.hub}</nav> },
      category: { render: ({ category, native }) => category === "cloud" ? <h3>Online</h3> : native },
      entry: {
        render: ({ tab, category, selected, invoke, native }) => tab === "permissions" && category === "workspace"
          ? <li><button type="button" data-access aria-current={selected ? "page" : undefined} onClick={invoke}>Access</button></li>
          : native,
        action: ({ invoke }) => { invoke(); invoke(); },
      },
      back: { label: "Return to chat", icon: () => <i data-back /> },
    },
    page: { heading: { title: "My choices" }, description: { label: "Overview" } },
  };
  await edit(changes);
  expect(element("nav").textContent?.startsWith("Online")).toBe(true);
  expect(container.querySelectorAll("[data-access]")).toHaveLength(1);
  expect(element('[aria-label="Preferences"]')).toBeTruthy();
  expect(element("h1").textContent).toBe("My choices");
  expect(document.activeElement).toBe(draft);
  await act(async () => element("[data-access]").click());
  expect(selected).toHaveBeenCalledTimes(1);
  expect(selected).toHaveBeenCalledWith("permissions");
  expect(element("[data-route]").dataset.route).toBe(workspaceSettingsRoute("private-id", "permissions"));
  expect(element("[data-access]").getAttribute("aria-current")).toBe("page");
  await edit({ navigation: { back: changes.navigation?.back } });
  expect(element('[aria-current="page"]').textContent).toBe("Permissions");
  expect(element("h1").textContent).toBe("Permissions");
  expect(document.activeElement).toBe(draft);
  expect([draft.selectionStart, draft.selectionEnd]).toEqual([1, 5]);
  await act(async () => element("[data-back]").closest("button")?.click());
  expect(close).toHaveBeenCalledTimes(1);
  await edit({});
  expect(container.querySelector("[data-back]")).toBeNull();
});

test("an injected restriction and native developer gates remove tabs before composition and revoke stale actions", async () => {
  await mount({ developerMode: true });
  let invoke: (() => void) | undefined;
  await edit({ navigation: { entry: { after: [{ id: "audit", render: props => {
    if (props.tab === "permissions") invoke = props.invoke;
    return <li data-tab={props.tab} />;
  } }] } } });
  const tabs = () => Array.from(container.querySelectorAll<HTMLElement>("[data-tab]"), n => n.dataset.tab);
  expect(tabs()).toContain("permissions");
  expect(tabs()).toContain("debug");
  expect(tabs()).not.toContain("computer");
  await mount();
  expect(tabs()).not.toContain("debug");
  const stale = invoke;
  expect(typeof stale).toBe("function");
  blocked = true;
  await mount({ activeTab: "cloud-account" });
  expect(tabs()).toEqual(["cloud-account", "usage", "devices"]);
  expect(environment.host.count("settings.navigation.category")).toBe(1);
  await act(async () => stale?.());
  expect(selected).not.toHaveBeenCalled();
  await mount({ activeTab: "recovery" });
  expect(tabs()).toEqual([]);
  expect(environment.host.inactive("settings.navigation.entry")).toBe(3);
});

test("the compact menu keeps its native portal, route, disabled history and workspace selection", async () => {
  await mount({ compact: true });
  const observed: object[] = [];
  const changes: Settings = {
    navigation: {
      sectionMenu: { label: "Choose section" },
      entry: { icon: () => <i data-custom />, action: ({ invoke }) => invoke() },
      workspaceMenu: { option: { after: [{ id: "scope", render: props => { observed.push(props); return null; } }] } },
    },
    frame: { history: {
      back: { label: "Earlier section", action: ({ invoke }) => { invoke(); invoke(); } },
      forward: { label: "Later section" },
    } },
  };
  await edit(changes);
  const back = element<HTMLButtonElement>('[aria-label="Earlier section"]');
  expect(back.disabled).toBe(true);
  const trigger = element('[data-slot="dropdown-menu-trigger"]');
  expect(trigger.textContent).toBe("Choose section");
  trigger.focus();
  await key(trigger, "ArrowDown");
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  const choice = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(n => n.textContent === "Permissions");
  if (!choice) throw new Error("Missing permissions entry");
  expect(choice.querySelector("[data-custom]")).toBeTruthy();
  await edit({ ...changes, navigation: { ...changes.navigation, entry: { ...changes.navigation?.entry, label: "Destination" } } });
  expect(choice.textContent).toBe("Destination");
  expect(choice.isConnected).toBe(true);
  await act(async () => choice.click());
  expect(selected).toHaveBeenCalledWith("permissions");
  expect(back.disabled).toBe(false);
  await act(async () => back.click());
  expect(element("[data-route]").dataset.route).toBe(workspaceSettingsRoute("private-id"));
  expect(back.disabled).toBe(true);
  await act(async () => element('[aria-label="Later section"]').click());
  expect(element("[data-route]").dataset.route).toBe(workspaceSettingsRoute("private-id", "permissions"));
  const menu = element('[data-slot="dropdown-menu-trigger"]:last-of-type');
  menu.focus();
  await key(menu, "ArrowDown");
  expect(observed).toContainEqual({ embedded: true, disabled: true });
  expect(observed).toContainEqual({ embedded: true, disabled: false });
  const options = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'));
  const current = options.find(node => node.textContent === "Private workspace");
  expect(current?.getAttribute("aria-disabled")).toBe("true");
  await act(async () => options.find(node => node.textContent === "Other")?.click());
  expect(workspace).toHaveBeenCalledTimes(1);
  expect(workspace).toHaveBeenCalledWith("other");
  await act(async () => { await new Promise(resolve => window.requestAnimationFrame(resolve)); });
  expect(document.activeElement).toBe(menu);
  await edit({});
  expect(element("[data-conversation-history-control=back]")).toBe(back);
  expect(trigger.textContent).toBe("Permissions");
});

test("phone navigation uses the main titlebar history and preserves the native sidebar toggle", async () => {
  const media = window.matchMedia("(max-width: 1023px)");
  Object.defineProperty(media, "matches", { value: true });
  const match = spyOn(window, "matchMedia").mockReturnValue(media);
  restore.push(() => match.mockRestore());
  await mount();
  await edit({ frame: {
    sidebarToggle: { after: [{ id: "phone", render: ({ mobile }) => mobile ? <i data-phone /> : null }] },
    history: { back: { label: "Previous page", icon: () => <i data-arrow /> } },
  }, navigation: { back: { after: [{ id: "inside", render: ({ mobile }) => mobile ? <i data-inside /> : null }] } } });
  expect(element("[data-phone]")).toBeTruthy();
  const back = element<HTMLButtonElement>('[aria-label="Previous page"]');
  expect(back.disabled).toBe(true);
  expect(back.querySelector("[data-arrow]")).toBeTruthy();
  const toggle = element('[data-testid="main-sidebar-toggle"]');
  await act(async () => toggle.click());
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(element("[data-inside]")).toBeTruthy();
  await edit({});
  expect(element('[data-testid="main-sidebar-toggle"]')).toBe(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(element("[data-conversation-history-control=back]")).toBe(back);
  expect(document.querySelector("[data-inside]")).toBeNull();
});

test("changing the native find field preserves focus and query while keeping private header and update values out of props", async () => {
  await mount({ showUpdateToolbar: true, developerMode: true });
  const observed: object[] = [];
  const capture = { after: [{ id: "observe", render: (props: object) => { observed.push(props); return null; } }] };
  const report = await edit({
    frame: {
      find: { button: { label: "Search settings", icon: () => <i data-lens /> }, field: { ...capture, label: "Search this section" } },
      workspace: capture, status: capture, busy: capture,
    },
    page: { update: { button: { ...capture, label: "Restart" }, status: capture, notice: capture } },
  });
  const restart = Array.from(container.querySelectorAll("button")).find(b => b.textContent === "Restart");
  expect(restart?.disabled).toBe(true);
  await act(async () => restart?.click());
  expect(update).not.toHaveBeenCalled();
  expect(element('[aria-label="Search settings"] [data-lens]')).toBeTruthy();
  await act(async () => element("[data-testid=settings-find-button]").click());
  await act(async () => { await new Promise(resolve => window.requestAnimationFrame(resolve)); });
  const field = element<HTMLInputElement>("[data-testid=settings-find] input");
  expect(field.placeholder).toBe("Search this section");
  expect(document.activeElement).toBe(field);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, "Private query");
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.setSelectionRange(2, 6);
  });
  await edit({});
  expect(element("[data-testid=settings-find] input")).toBe(field);
  expect(field.placeholder).toBe("Find on this page");
  expect(field.value).toBe("Private query");
  expect(document.activeElement).toBe(field);
  expect([field.selectionStart, field.selectionEnd]).toEqual([2, 6]);
  expect(observed).toContainEqual({ disabled: true, label: "Restart" });
  expect(JSON.stringify([observed, report])).not.toContain("Private");
  await key(field, "Escape");
  expect(container.querySelector("[data-testid=settings-find]")).toBeNull();
});

test("preserved controls reject ownership and unrelated history never receives Settings actions", async () => {
  const replacement = { order: 1, render: () => null };
  for (const changes of [
    { frame: { find: { field: replacement } } },
    { navigation: { workspaceMenu: { option: replacement } } },
    { page: { update: { button: replacement } } },
  ]) {
    const view = resolve(changes);
    expect(view.report.features.some(feature => feature.error)).toBe(true);
    expect(view.parts.size).toBe(0);
  }
  const onNavigate = mock((_direction: string) => {});
  await act(async () => root.render(
    <PublicParts environment={environment}>
      <HistoryArrows history={{ canGoBack: true, canGoForward: false, onNavigate }} />
    </PublicParts>,
  ));
  await edit({ frame: { history: { back: { label: "Settings only", action: () => {} } } } });
  expect(environment.host.count("settings.frame.history.back")).toBe(0);
  await act(async () => element("[data-conversation-history-control=back]").click());
  expect(onNavigate).toHaveBeenCalledWith("back");
});
