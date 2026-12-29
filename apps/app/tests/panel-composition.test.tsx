import { interceptRequests } from "./composition-fetch";
import { afterAll, afterEach, beforeEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, type ReactNode } from "react";
import type { Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { compose, createPartHost, PublicPart, PublicParts, type ClientApp, type UI } from "@openwork/ui/modules";
import type { BrowserPanelTab } from "@openwork/browser-tabs";

const ownDom = !GlobalRegistrator.isRegistered;
if (ownDom) GlobalRegistrator.register({ url: "http://localhost/" });
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const { createRoot } = await import("react-dom/client");
const { readDenSettings } = await import("../src/app/lib/den");
const { TooltipProvider } = await import("../src/components/ui/tooltip");
const { DenAuthContext } = await import("../src/react-app/kernel/den-auth-context");
const { PlatformProvider, createDefaultPlatform } = await import("../src/react-app/kernel/platform");
const { PanelEmpty } = await import("../src/react-app/domains/session/panel/panel-empty");
const { BrowserPanelContent, SidePanel } = await import("../src/react-app/domains/session/panel/side-panel");
const { BrowserWindow } = await import("../src/react-app/domains/session/panel/browser-window");
const { usePanelTabStore } = await import("../src/react-app/domains/session/panel/panel-tab-store");
const { openTargetFromWorkspaceFile } = await import("../src/react-app/domains/session/artifacts/open-target");
const originalBridge = Object.getOwnPropertyDescriptor(window, "__OPENWORK_ELECTRON__");
const sessionId = "private-session";
const app = { id: "demo", version: "1", name: "Demo" };
const auth = { status: "signed_out", isSignedIn: false, user: null, verifiedIdentity: null, error: null, refresh: async () => {} } as const;

let container: HTMLElement;
let root: Root;
let queries: QueryClient;
let host: ReturnType<typeof createPartHost>;
let bridge: ReturnType<typeof fakeBrowser>;
let fetchSpy: ReturnType<typeof blockFetch>;

function blockFetch() {
  return interceptRequests(async () => { throw new Error("Unexpected network request"); });
}

function fakeBrowser() {
  return {
    hide: mock(async () => {}),
    back: mock(async () => {}),
    forward: mock(async () => {}),
    reload: mock(async () => {}),
    navigate: mock(async (url: string) => url),
    selectTab: mock(async (id: string) => id),
    closeTab: mock(async (id: string) => id),
    showTabContextMenu: mock(async (id: string) => id),
    setTabPageSize: mock(async (id: string, viewport: string) => [id, viewport]),
  };
}

beforeEach(() => {
  fetchSpy = blockFetch();
  bridge = fakeBrowser();
  Object.defineProperty(window, "__OPENWORK_ELECTRON__", { value: { browser: bridge }, configurable: true });
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  host = createPartHost();
  queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  cacheDeploymentFeatures();
});

function cacheDeploymentFeatures() {
  const { baseUrl, apiBaseUrl } = readDenSettings();
  queries.setQueryData(["den", "deployment-features", baseUrl, apiBaseUrl], { browserAddressSearch: true });
}

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  queries.clear();
  usePanelTabStore.getState().clearSession(sessionId);
  if (originalBridge) Object.defineProperty(window, "__OPENWORK_ELECTRON__", originalBridge);
  else Reflect.deleteProperty(window, "__OPENWORK_ELECTRON__");
  const requested = fetchSpy.mock.calls.length;
  fetchSpy.mockRestore();
  expect(requested).toBe(0);
});

afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  if (ownDom) await GlobalRegistrator.unregister();
});

function plan(session: UI["session"]) {
  const deployment: ClientApp = {
    ...app,
    sources: [{
      id: "reviewed", version: "1", name: "Reviewed", digest: "fixture", files: [], entry: "client.tsx",
      permissions: [], features: { workspace: { ui: { session } } },
    }],
  };
  return compose(deployment, { app, workspaceId: "workspace", recording: false });
}

async function apply(panel: NonNullable<UI["session"]>["panel"], layout?: NonNullable<UI["session"]>["layout"]) {
  const { parts, report } = plan({ panel, layout });
  expect(report.features[0]?.error).toBeUndefined();
  await act(async () => host.commit(parts));
}

const restore = () => act(async () => host.commit(new Map()));

function mount(view: ReactNode) {
  return act(async () => root.render(
    <QueryClientProvider client={queries}>
      <DenAuthContext.Provider value={auth}>
        <PlatformProvider value={createDefaultPlatform()}>
          <TooltipProvider><PublicParts environment={{ host }}>{view}</PublicParts></TooltipProvider>
        </PlatformProvider>
      </DenAuthContext.Provider>
    </QueryClientProvider>,
  ));
}

function get<T extends HTMLElement = HTMLElement>(selector: string, scope: ParentNode = container): T {
  const found = scope.querySelector<T>(selector);
  if (!found) throw new Error("Missing " + selector);
  return found;
}

function type(input: HTMLInputElement, value: string) {
  input.focus();
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function press(target: EventTarget, key: string, modifiers: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key, ...modifiers });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

function observe(values: unknown[]) {
  return { after: [{ id: "observe", render: (props: object) => { values.push(props); return null; } }] };
}

function page(overrides: Partial<BrowserPanelTab> = {}): BrowserPanelTab {
  return {
    type: "browser", ownerSessionId: sessionId, id: "private-tab", label: "Private tab", favicon: null,
    url: "https://private.invalid/start", status: "ready", canGoBack: true, canGoForward: false,
    siteToolCount: 0, siteTools: [], siteToolActivity: [], ...overrides,
  };
}

test("compact destinations, file entries and folder state survive independent edits and restore", async () => {
  const session = openTargetFromWorkspaceFile("private-session/memo.txt");
  const workspace = openTargetFromWorkspaceFile("private-folder/memo.txt");
  if (!session || !workspace) throw new Error("Missing file fixture");
  workspace.fileScope = "workspace";
  const open = mock((_file: unknown) => {});
  const library = mock(() => {});
  const browser = mock(() => {});
  const back = mock(() => {});
  await mount(<PanelEmpty view="chooser" compact onShowChooser={back} onOpenBrowser={browser}
    onOpenExtensions={library} onOpenFiles={() => {}} onOpenFile={open} files={[session, workspace]}
    workspaceTree={<input aria-label="Folder filter" defaultValue="private-search" />} />);
  const choices = () => [...container.querySelectorAll("button")].map(button => button.textContent);
  expect(choices()).toEqual(["Files", "Browser", "Library"]);
  const visits = mock(() => {});
  const values: unknown[] = [];
  const probe = observe(values);
  await apply({
    destinations: {
      files: { label: "Documents", icon: () => <i data-file />, action: ({ invoke }) => { visits(); invoke(); invoke(); } },
      browser: { label: "Web", ...probe }, library: { render: ({ invoke }) => <button onClick={invoke}>Skills</button> },
    },
    files: {
      back: { label: "Return" }, heading: { title: "Related documents" },
      section: { heading: { render: ({ scope, native }) => scope === "session" ? <h3>Here</h3> : native } },
      entry: { ...probe, open: { label: "View" }, symbol: { icon: () => <i data-page /> } },
      workingFolder: { title: "Folder", ...probe },
    },
  });
  expect(choices()).toEqual(["Documents", "Web", "Skills"]);
  await act(async () => get("button:has([data-file])").click());
  expect(visits).toHaveBeenCalledTimes(1);
  expect(library).not.toHaveBeenCalled();
  expect(browser).not.toHaveBeenCalled();
  expect(get("h2").textContent).toBe("Related documents");
  expect([...container.querySelectorAll("h3")].map(el => el.textContent)).toEqual(["Here", "In your workspace", "Folder"]);
  expect(container.querySelectorAll("[data-page]")).toHaveLength(2);
  const rows = [...container.querySelectorAll<HTMLButtonElement>("section button")];
  expect(rows[1].textContent).toContain("private-folder");
  expect(rows[1].textContent).toContain("View");
  await act(async () => { rows[1].click(); rows[0].click(); });
  expect(open.mock.calls).toEqual([[workspace], [session]]);
  expect(values).toContainEqual({ preview: "text", scope: "workspace" });
  expect(JSON.stringify(values)).not.toContain("private");
  const filter = get<HTMLInputElement>("input");
  filter.focus();
  await restore();
  expect(get("input")).toBe(filter);
  expect(document.activeElement).toBe(filter);
  expect(filter.value).toBe("private-search");
  expect(get("h2").textContent).toBe("Files");
  expect(get("section button")).toBe(rows[0]);
  expect(rows[0].textContent).toContain("Open");
  await act(async () => get("button").click());
  expect(back).toHaveBeenCalledTimes(1);
  expect(choices()).toEqual(["Files", "Browser", "Library"]);
});

test("browser edits retain focus, address draft and host navigation checks until restoration", async () => {
  const tab = page();
  const present = mock((_layout: string) => {});
  const content = <BrowserPanelContent sessionId={sessionId} tab={tab} onClose={() => {}}
    presentation={{ mode: "side", onPresent: present }} />;
  await mount(<PublicPart path="session.layout" required={["transcript", "composer"]}
    value={{ pane: "primary", streaming: false, readOnly: false, slots: { transcript: content, composer: <footer /> } }}>
    {({ slots }) => <>{slots.transcript}{slots.composer}</>}
  </PublicPart>);
  const input = get<HTMLInputElement>("input");
  expect(input.placeholder).toBe("Search Google or enter an address");
  const original = get("[data-browser-page]");
  const values: unknown[] = [];
  const probe = observe(values);
  await act(async () => type(input, "private.invalid/draft?secret=yes"));
  await apply({ browser: {
    ...probe, address: { placeholder: "Find a page", icon: () => <i data-address />, ...probe },
    toolbar: { before: [{ id: "note", render: () => <small>Tools</small> }] },
    back: { label: "Previous page", icon: () => <i data-back /> },
    forward: { label: "Next page", ...probe },
    presentation: { floating: { label: "Detach" } },
  } }, { render: ({ slots }) => <aside>{slots.transcript}{slots.composer}</aside> });
  expect(host.deferred("session.layout")).toBe(true);
  expect(get("input")).toBe(input);
  expect(get("[data-browser-page]")).toBe(original);
  expect(document.activeElement).toBe(input);
  expect(input.placeholder).toBe("Find a page");
  expect(input.value).toBe("private.invalid/draft?secret=yes");
  expect(get("[data-address]")).toBeDefined();
  expect(get('[aria-label="Previous page"] [data-back]')).toBeDefined();
  expect(get<HTMLButtonElement>('[aria-label="Next page"]').disabled).toBe(true);
  expect(get("small").textContent).toBe("Tools");
  expect(JSON.stringify(values)).not.toContain("private");
  expect(JSON.stringify(values)).not.toContain("secret");
  expect(bridge.navigate).not.toHaveBeenCalled();
  await restore();
  expect(document.activeElement).toBe(input);
  expect(input.placeholder).toBe("Search Google or enter an address");
  expect(input.value).toBe("private.invalid/draft?secret=yes");
  expect(container.querySelector("[data-address], [data-back], small, aside")).toBeNull();
  expect(bridge.hide).toHaveBeenCalledTimes(1);
  await act(async () => { expect(press(input, "Escape")).toBe(true); });
  expect(input.value).toBe(tab.url);
  expect(bridge.navigate).not.toHaveBeenCalled();
  await apply({ browser: { address: { placeholder: "Find a page" }, failure: { ...probe, dismiss: { label: "Got it" } } } });
  await act(async () => type(input, "file:///private-folder/memo.txt"));
  await act(async () => { expect(press(input, "Enter")).toBe(true); });
  expect(bridge.navigate).not.toHaveBeenCalled();
  expect(container.textContent).toContain("Could not open this page");
  expect(container.textContent).toContain("Got it");
  expect(values).toContainEqual({ kind: "command" });
  expect(JSON.stringify(values)).not.toContain("private");
  await act(async () => type(input, "private.invalid/allowed"));
  await act(async () => { expect(press(input, "Enter")).toBe(true); });
  expect(bridge.navigate.mock.calls).toEqual([["https://private.invalid/allowed"]]);
  expect(document.activeElement === input).toBe(false);
  await act(async () => {
    get('[aria-label="Go back"]').click();
    get('[aria-label="Go forward"]').click();
    get('[aria-label="Pop out browser"]').click();
  });
  expect(bridge.back).toHaveBeenCalledTimes(1);
  expect(bridge.forward).not.toHaveBeenCalled();
  expect(present.mock.calls).toEqual([["floating"]]);
});

test("a protected policy alert and suspended-tab recovery keep their real navigation guards", async () => {
  const blocked = page({ loadError: {
    code: "blocked_by_organization", message: "Restricted by your organization", url: "https://private.invalid/blocked",
    errorDescription: "private-policy", errorCode: 451,
  } });
  const draw = (tab: BrowserPanelTab) => mount(<BrowserPanelContent sessionId={sessionId} tab={tab} onClose={() => {}} />);
  const values: unknown[] = [];
  const probe = observe(values);
  await draw(blocked);
  await apply({ browser: { blocked: probe, surface: probe } });
  expect(get('[role="alert"]').textContent).toContain("private.invalid is blocked");
  expect(get('[role="alert"]').textContent).toContain("Restricted by your organization");
  expect(values).toContainEqual({ suspended: false, blocked: true, failed: false });
  expect(JSON.stringify(values)).not.toContain("private");
  expect(bridge.navigate).not.toHaveBeenCalled();
  await draw(page({ status: "restoring", canGoForward: true }));
  await apply({ browser: { reload: { label: "Refresh" }, address: { placeholder: "Search" } } });
  for (const label of ["Go back", "Go forward", "Refresh"]) {
    const button = get<HTMLButtonElement>('[aria-label="' + label + '"]');
    expect(button.disabled).toBe(true);
    button.click();
  }
  expect(get<HTMLInputElement>("input").disabled).toBe(true);
  expect(bridge.back).not.toHaveBeenCalled();
  expect(bridge.forward).not.toHaveBeenCalled();
  expect(bridge.reload).not.toHaveBeenCalled();
  await draw(page({ status: "suspended" }));
  await apply({ browser: { retry: { label: "Reopen" }, suspended: probe } });
  expect(container.textContent).toContain("Reload opens the saved URL");
  const retry = get("[data-browser-page] button");
  expect(retry.textContent).toBe("Reopen");
  await act(async () => retry.click());
  expect(bridge.selectTab.mock.calls).toEqual([["private-tab"]]);
  expect(bridge.reload).not.toHaveBeenCalled();
  await restore();
  expect(retry.textContent).toBe("Reload");
  expect(get("[data-browser-page] button")).toBe(retry);
});

test("page size and site inspection preserve the native menu choices, warning and privacy", async () => {
  const tab = page({ siteToolCount: 1, siteTools: [
    { origin: "https://private.invalid", title: "Private title", name: "private-action", readOnly: false },
  ], siteToolActivity: [{ at: "private-time", name: "private-action", origin: "private-site", readOnly: false, status: "completed" }] });
  const values: unknown[] = [];
  const probe = observe(values);
  await mount(<BrowserPanelContent sessionId={sessionId} tab={tab} onClose={() => {}} />);
  const trigger = get("[data-testid=browser-page-size]");
  await act(async () => { trigger.focus(); trigger.click(); });
  const phone = get("[data-testid=browser-page-size-phone]", document);
  await apply({ browser: {
    pageSize: { hint: { label: "Check another screen" }, option: { ...probe } },
    siteTools: { ...probe, entry: probe, activity: probe },
  } });
  expect(document.body.textContent).toContain("Check another screen");
  expect(get("[data-testid=browser-page-size-phone]", document)).toBe(phone);
  expect(values).toContainEqual({ label: "Phone", viewport: "phone", selected: false });
  await act(async () => phone.click());
  expect(bridge.setTabPageSize.mock.calls).toEqual([["private-tab", "phone"]]);
  await act(async () => { press(phone, "Escape"); });
  const inspect = get('[aria-label^="1 site tool"]');
  await act(async () => { inspect.focus(); inspect.click(); });
  expect(document.body.textContent).toContain("May change data");
  expect(document.body.textContent).toContain("Review the website and the requested action before allowing it.");
  expect(document.body.textContent).toContain("private-action");
  expect(values).toContainEqual({ readOnly: false });
  expect(JSON.stringify(values).toLowerCase()).not.toContain("private");
  await restore();
  expect(document.body.textContent).toContain("May change data");
  expect(bridge.navigate).not.toHaveBeenCalled();
});

test("side panel keyboard tab selection, context menu and close remain native after edits", async () => {
  const tabs = [page(), page({ id: "private-other", label: "Private other", url: "https://other.invalid/" })];
  usePanelTabStore.getState().syncBrowserTabs(sessionId, tabs, tabs[0].id);
  const close = mock(() => {});
  const values: unknown[] = [];
  const probe = observe(values);
  await mount(<SidePanel sessionId={sessionId} workspaceId={null} workspaceRoot="private-root" client={null}
    onClose={close} emptyView="chooser" onOpenFiles={() => {}} onShowEmptyChooser={() => {}} />);
  const first = get('[aria-label="Select tab: Private tab"]');
  first.focus();
  await apply({
    ...probe,
    tabs: { ...probe, item: { ...probe, close: probe, browserSymbol: { icon: () => <i data-tab />, ...probe } },
      newTab: { label: "Start page" } },
    close: { label: "Close view" },
  });
  expect(get('[aria-label="Start page"]')).toBeDefined();
  expect(get('[aria-label="Close view"]')).toBeDefined();
  expect(first.querySelector("[data-tab]")).not.toBeNull();
  expect(document.activeElement).toBe(first);
  expect(JSON.stringify(values).toLowerCase()).not.toContain("private");
  await act(async () => { expect(press(first, "F10", { shiftKey: true })).toBe(true); });
  expect(bridge.showTabContextMenu.mock.calls[0][0]).toBe("private-tab");
  await act(async () => { expect(press(window, "Tab", { ctrlKey: true })).toBe(true); });
  expect(bridge.selectTab.mock.calls).toEqual([["private-other"]]);
  expect(get('[data-panel-tab-active="true"]').textContent).toBe("Private other");
  await restore();
  expect(get('[aria-label="Select tab: Private tab"]')).toBe(first);
  expect(get('[data-panel-tab-active="true"]').textContent).toBe("Private other");
  expect(container.querySelector("[data-tab]")).toBeNull();
  await act(async () => { expect(press(window, "Tab", { ctrlKey: true, shiftKey: true })).toBe(true); });
  expect(bridge.selectTab.mock.calls.at(-1)).toEqual(["private-tab"]);
  await act(async () => get('[aria-label="Close tab: Private other"]').click());
  expect(bridge.closeTab.mock.calls).toEqual([["private-other"]]);
  await act(async () => { expect(press(first, "Escape")).toBe(true); });
  expect(close).toHaveBeenCalledTimes(1);
});

test("the detached portal keeps the active tab and native return action across edits", async () => {
  const slot = document.body.appendChild(document.createElement("section"));
  const present = mock((_layout: string) => {});
  const tab = page();
  try {
    await mount(<BrowserWindow sessionId={sessionId} tab={tab} tabs={[tab]} slot={slot} onPresent={present} />);
    const selected = get('[role="tab"][aria-selected="true"]', slot);
    const input = get<HTMLInputElement>("input", slot);
    await act(async () => type(input, "private-draft"));
    await apply({
      tabs: { newTab: { label: "New page" } },
      browser: { presentation: { side: { label: "Dock" } }, address: { placeholder: "Enter site" } },
    });
    expect(get('[aria-label="New page"]', slot)).toBeDefined();
    expect(get("input", slot)).toBe(input);
    expect(document.activeElement).toBe(input);
    expect(input.placeholder).toBe("Enter site");
    expect(input.value).toBe("private-draft");
    expect(container.querySelector("input")).toBeNull();
    await act(async () => get('[aria-label="Dock"]', slot).click());
    expect(present.mock.calls).toEqual([["side"]]);
    await restore();
    expect(get('[role="tab"][aria-selected="true"]', slot)).toBe(selected);
    expect(get('[aria-label="Open beside chat"]', slot)).toBeDefined();
    expect(input.value).toBe("private-draft");
    expect(bridge.navigate).not.toHaveBeenCalled();
  } finally {
    slot.remove();
  }
});

test("untyped input cannot hide or take over protected navigation, file actions or policy UI", () => {
  for (const change of [
    { render: () => null }, { tabs: { item: { close: { action: () => {} } } } },
    { destinations: { browser: { action: () => {} } } },
    { files: { entry: { render: () => null } } }, { files: { entry: { menu: { visible: false } } } },
    { files: { workingFolder: { wrap: () => null } } },
    { browser: { address: { render: () => null } } }, { browser: { address: { value: "other" } } },
    { browser: { back: { disabled: false } } }, { browser: { reload: { action: () => {} } } },
    { browser: { blocked: { visible: false } } }, { browser: { siteTools: { render: () => null } } },
    { browser: { presentation: { exit: { visible: false } } } },
    { browser: { surface: { wrap: () => null } } },
  ]) {
    const panel: NonNullable<UI["session"]>["panel"] = {};
    Object.assign(panel, change);
    const { parts, report } = plan({ panel });
    expect(report.features[0]?.error).toBeTruthy();
    expect(parts.size).toBe(0);
  }
});

test("fullscreen keeps its exit control, focus and status while rail and dialog edits change", async () => {
  const { BrowserPresentationSurfaces, BrowserRailButton } = await import("../src/react-app/domains/session/panel/browser-presentation");
  const tab = page({ browserTask: { status: "needs_attention", operation: "needs_attention" } });
  const present = mock((_layout: string) => {});
  const exit = mock(() => {});
  const controller: import("../src/react-app/domains/session/panel/use-browser-presentation").BrowserPresentationController = {
    enabled: true, mode: "fullscreen", tab, browserTabs: [tab], presentation: { mode: "fullscreen", returnMode: "side" },
    needsYou: true, status: "Needs you", present, toggle: () => {}, exitFullscreen: exit,
    isPoppedOut: () => false, placeOpenedBrowser: () => false, handlePanelClosed: () => {},
    fullscreenReturnFocus: { current: null }, focusWindowOnOpen: { current: false },
  };
  await mount(<><BrowserRailButton controller={controller} /><BrowserPresentationSurfaces sessionId={sessionId} controller={controller} /></>);
  const dialog = get("[data-browser-fullscreen-dialog]", document);
  const button = get("[data-testid=browser-fullscreen-exit]", dialog);
  await act(async () => button.focus());
  const { parts, report } = plan({
    frame: { rail: { browser: { label: "Web" } } },
    panel: { browser: { presentation: {
      heading: { label: "Web page" }, side: { label: "Alongside" },
      floating: { label: "Detach" }, exit: { icon: () => <i data-exit />, label: "Return to chat" },
    } } },
  });
  expect(report.features[0]?.error).toBeUndefined();
  await act(async () => host.commit(parts));
  expect(get("[data-testid=session-browser-toggle]").getAttribute("aria-label")).toBe("Web · Needs you");
  expect(get("[data-testid=session-browser-needs-you]")).toBeDefined();
  expect(get('[role="status"]', dialog).textContent).toBe("Needs you");
  expect(dialog.textContent).toContain("Web page");
  expect(get('[aria-label="Detach"]', dialog)).toBeDefined();
  expect(get('[aria-label="Alongside"]', dialog)).toBeDefined();
  expect(get("[data-exit]", button)).toBeDefined();
  expect(get("kbd", button).textContent).toBe("esc");
  expect(button.textContent).toContain("Return to chat");
  expect(document.activeElement).toBe(button);
  await restore();
  expect(get("[data-browser-fullscreen-dialog]", document)).toBe(dialog);
  expect(get("[data-testid=browser-fullscreen-exit]", dialog)).toBe(button);
  expect(document.activeElement).toBe(button);
  expect(button.textContent).toContain("Exit full screen");
  expect(get("[data-testid=session-browser-toggle]").getAttribute("aria-label")).toBe("Browser · Needs you");
  await act(async () => button.click());
  expect(exit).toHaveBeenCalledTimes(1);
  expect(present).not.toHaveBeenCalled();
});

test("a browser contribution cannot create a desktop destination or bridge on the web", async () => {
  Reflect.deleteProperty(window, "__OPENWORK_ELECTRON__");
  cacheDeploymentFeatures();
  const open = mock(() => {});
  await mount(<>
    <PanelEmpty view="chooser" onOpenFiles={open} onShowChooser={() => {}} />
    <BrowserPanelContent sessionId={sessionId} tab={page()} onClose={() => {}} />
  </>);
  await apply({
    destinations: { heading: { title: "Tools" }, browser: { label: "Launch browser" }, files: { label: "View files" } },
    browser: { unavailable: { render: () => <strong>Desktop required</strong> }, address: { placeholder: "Address" } },
  });
  expect(container.textContent).toContain("Tools");
  expect(container.textContent).toContain("View files");
  expect(container.textContent).not.toContain("Launch browser");
  expect(get("strong").textContent).toBe("Desktop required");
  expect(container.querySelector("input")).toBeNull();
  expect(host.count("session.panel.destinations.browser")).toBe(0);
  await act(async () => get('[aria-label="Panel destinations"] button').click());
  expect(open).toHaveBeenCalledTimes(1);
  await restore();
  expect(container.textContent).toContain("Browser panel is only available in the desktop app.");
  expect(container.textContent).toContain("Files & artifacts");
  expect(container.querySelector("input")).toBeNull();
});
