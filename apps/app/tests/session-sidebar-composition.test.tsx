import { interceptRequests } from "./composition-fetch";
import { afterAll, beforeAll, expect, mock, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { MemoryRouter } from "react-router";
import type { ClientExports } from "@openwork/ui/modules";
import type { AppSidebarProps } from "../src/react-app/domains/session/sidebar/app-sidebar";
import type { RemoteThreadEntry } from "../src/react-app/domains/session/remote-threads/remote-thread-store";

const ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined";
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
beforeAll(() => {
  if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/", width: 1440, height: 900 });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  if (ownsDom) await GlobalRegistrator.unregister();
});

const noop = () => {};
const workspace = { id: "sidebar-local", name: "Workspace", path: "/private/fixture", workspaceType: "local", preset: "starter" } as const;
const one = { id: "ses_private_a", title: "Private forecast" };
const two = { id: "ses_private_b", title: "Private notes" };

async function mount() {
  const { createRoot } = await import("react-dom/client");
  const { compose, createPartHost, PublicParts } = await import("@openwork/ui/modules");
  const { SidebarProvider } = await import("../src/components/ui/sidebar");
  const { PlatformProvider, createDefaultPlatform } = await import("../src/react-app/kernel/platform");
  const { DenAuthContext } = await import("../src/react-app/kernel/den-auth-context");
  const { useSessionManagementStore } = await import("../src/react-app/domains/session/sidebar/session-management-store");
  const { useSessionSelectionStore } = await import("../src/react-app/domains/session/sidebar/session-selection-store");
  const { useUiStateStore } = await import("../src/react-app/shell/ui-state-store");
  const before = useSessionManagementStore.getState();
  const beforeUi = useUiStateStore.getState();
  const beforeSelection = useSessionSelectionStore.getState();
  const fetch = interceptRequests(async () => Response.json({}));
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  const host = createPartHost();
  const openLink = mock((_url: string) => {});
  const platform = { ...createDefaultPlatform(), openLink };
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const environment = { host };
  const plan = (changes: ClientExports) => {
    const app = { id: "office", version: "1", name: "Office" };
    const result = compose({ ...app, sources: [{
      ...app, entry: "sidebar.tsx", digest: "local", permissions: [], files: [], features: {}, exports: changes,
    }] }, { app, workspaceId: workspace.id, recording: false });
    expect(result.report.features.some(feature => feature.error)).toBe(false);
    const report = JSON.stringify(result.report);
    for (const value of [workspace.path, one.id, two.id, one.title, two.title]) expect(report).not.toContain(value);
    return result.parts;
  };
  const apply = async (changes: ClientExports) => {
    const parts = plan(changes);
    await act(async () => host.commit(parts));
  };
  const render = async (children: ReactNode, changes: ClientExports) => {
    const parts = plan(changes);
    await act(async () => root.render(
      <QueryClientProvider client={cache}><PlatformProvider value={platform}>
        <DenAuthContext.Provider value={{ status: "signed_out", isSignedIn: false, user: null, verifiedIdentity: null, error: null, refresh: async () => {} }}>
          <MemoryRouter>
            <PublicParts environment={environment} plan={parts}>
              <SidebarProvider>{children}</SidebarProvider>
            </PublicParts>
          </MemoryRouter>
        </DenAuthContext.Provider>
      </PlatformProvider></QueryClientProvider>,
    ));
  };
  const button = (selector: string) => {
    const node = el.querySelector<HTMLButtonElement>(selector);
    if (!node) throw new Error("Missing button " + selector);
    return node;
  };
  return {
    el, button, host, apply, render, openLink, sessions: useSessionManagementStore, selection: useSessionSelectionStore,
    async [Symbol.asyncDispose]() {
      await act(async () => root.unmount());
      cache.clear();
      el.remove();
      fetch.mockRestore();
      useSessionManagementStore.setState(before, true);
      useUiStateStore.setState(beforeUi, true);
      useSessionSelectionStore.setState(beforeSelection, true);
    },
  };
}

test("native destinations and pinned chats keep focus, stable row keys, modifier selection and shortcut ownership", async () => {
  await using ui = await mount();
  const { AppSidebar } = await import("../src/react-app/domains/session/sidebar/app-sidebar");
  const { DesktopConfigProvider } = await import("../src/react-app/domains/cloud/desktop-config-provider");
  const { BootStateProvider } = await import("../src/react-app/shell/boot-state");
  const { ShellConfigProvider } = await import("../src/react-app/shell/shell-config");
  const dashboard = mock(noop);
  const open = mock((_workspaceId: string, _sessionId: string) => {});
  const custom = mock(noop);
  const props: AppSidebarProps = {
    selectedWorkspaceId: workspace.id, selectedSessionId: one.id, developerMode: false, newTaskDisabled: false,
    workspaceSessionGroups: [{ workspace, sessions: [one, two], status: "ready" }],
    sessionNumberShortcuts: { modifierHeld: true, os: "macos", targets: [{ workspaceId: workspace.id, sessionId: one.id, digit: 1 }] },
    sessionStatusById: { [two.id]: "waiting" }, connectingWorkspaceId: null, workspaceConnectionStateById: {},
    onOpenSession: open, onCreateTaskInWorkspace: noop, onCreateSplitTaskInWorkspace: noop, onSelectWorkspace: noop,
    onOpenRenameWorkspace: noop, onRevealWorkspace: noop, onForgetWorkspace: noop, onOpenCreateWorkspace: noop,
    onOpenExtensions: noop, dashboardActive: true, dashboardLabel: "Artifacts", onOpenDashboard: dashboard,
    status: { clientConnected: true, openworkServerStatus: "connected", developerMode: false,
      providerConnectedIds: [], mcpConnectedCount: 0, showConnectionStatus: false },
  };
  ui.sessions.setState({ pinnedIds: [one.id, two.id], sidebarView: "workspaces" });
  ui.selection.getState().clear();
  const changes = { sidebar: {
    navigation: {
      dashboard: { label: "Reports", icon: () => <span data-report-icon />, action: ({ invoke }) => { invoke(); invoke(); } },
      automations: { label: "Scheduled work" }, library: { label: "Tools" },
    },
    pinned: { list: { before: [{ id: "summary", render: ({ count }) => <span data-total>{count}</span> }] } },
    chats: {
      row: {
        action: ({ invoke }) => { custom(); invoke(); },
        menu: { label: "More chat actions", icon: () => <span data-menu-icon /> },
        name: { wrap: ({ surface, selected, children }) => <span data-list={surface} data-current={selected}>{children}</span> },
        status: { wrap: ({ status, children }) => <span data-state={status}>{children}</span> },
      },
      selection: { clear: { label: "Deselect" } },
    },
  } } satisfies ClientExports;
  await ui.render(<BootStateProvider><ShellConfigProvider><DesktopConfigProvider>
    <AppSidebar {...props} />
  </DesktopConfigProvider></ShellConfigProvider></BootStateProvider>, changes);
  const reports = ui.button('button[aria-label="Reports"]');
  expect(reports.getAttribute("aria-current")).toBe("page");
  expect(reports.querySelector("[data-report-icon]")).not.toBeNull();
  expect(ui.el.querySelector('button[aria-label="Scheduled work"]')).toBeNull();
  expect(ui.button('button[aria-label="Tools"]').textContent).toContain("Tools");
  await act(async () => { reports.focus(); reports.click(); });
  expect(dashboard).toHaveBeenCalledTimes(1);
  await ui.apply({ sidebar: { chats: changes.sidebar?.chats, pinned: changes.sidebar?.pinned } });
  expect(ui.button('button[aria-label="Artifacts"]')).toBe(reports);
  expect(document.activeElement).toBe(reports);
  expect(ui.el.querySelector("[data-total]")?.textContent).toBe("2");
  const pinned = (id: string) => ui.button('[data-global-pinned-sessions] [data-session-tab-id="' + id + '"]');
  const first = pinned(one.id);
  const second = pinned(two.id);
  expect(first.querySelector('[data-list="pinned"][data-current="true"]')?.textContent).toBe(one.title);
  expect(first.getAttribute("aria-keyshortcuts")).toBe("Meta+1");
  expect(first.querySelector("[data-session-shortcut-badge]")?.textContent).toBe("⌘1");
  expect(second.querySelector('[data-state="waiting"] [data-session-attention-indicator]')).not.toBeNull();
  expect(ui.button('[data-global-pinned-sessions] [data-session-row-menu]').querySelector("[data-menu-icon]")).not.toBeNull();
  await act(async () => {
    second.dispatchEvent(new MouseEvent("click", { ctrlKey: true, bubbles: true, cancelable: true }));
  });
  expect(ui.selection.getState().selected.map(item => item.sessionId)).toEqual([one.id, two.id]);
  expect(custom).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
  await act(async () => ui.button('[data-session-selection-bar-clear][title="Deselect"]').click());
  expect(ui.selection.getState().selected).toHaveLength(0);
  await act(async () => ui.sessions.getState().reorderPins([two.id, one.id]));
  expect(ui.button("[data-global-pinned-sessions] [data-session-tab-id]")).toBe(second);
  expect(pinned(one.id)).toBe(first);
  await act(async () => { second.focus(); second.click(); });
  expect(custom).toHaveBeenCalledTimes(1);
  expect(open).toHaveBeenCalledWith(workspace.id, two.id);
  await ui.apply({});
  expect(ui.el.querySelector("[data-total], [data-list], [data-menu-icon]")).toBeNull();
  expect(pinned(two.id)).toBe(second);
  expect(document.activeElement).toBe(second);
  expect(second.querySelector("[data-session-title-slot]")?.textContent).toBe(two.title);
  await act(async () => second.click());
  expect(custom).toHaveBeenCalledTimes(1);
  expect(open).toHaveBeenCalledTimes(2);
});

async function inputText(input: HTMLInputElement, value: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  if (!set) throw new Error("Input has no value setter");
  await act(async () => {
    input.focus();
    set.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

test("composed Cloud search and creation restore in place, and denied rows lose access to host actions", async () => {
  await using ui = await mount();
  const { CloudChatSection } = await import("../src/react-app/domains/session/sidebar/cloud-chats");
  const { DenApiError } = await import("../src/app/lib/den");
  const { clearRemoteHelperOrigins } = await import("../src/react-app/domains/session/remote-threads/remote-helper-navigation");
  let denied = false;
  const open = mock((_key: string) => {});
  const client = {
    async listCloudChats() {
      if (denied) throw new DenApiError(403, "openwork_web_access_required", "Unavailable");
      return { chats: [one, two].map(({ id, title }) => ({ sessionId: id, title })), nextCursor: null };
    },
    async createCloudChat() { throw new Error("Unexpected create"); },
  };
  let previousOpen = noop;
  const observed: object[] = [];
  const changes: ClientExports = { sidebar: {
    cloud: {
      heading: { label: "Hosted chats" },
      search: { label: "Find", placeholder: "Filter hosted chats", clear: { label: "Reset filter" } },
      create: { label: "Start", name: { placeholder: "Name this chat" }, submit: { label: "Begin" } },
      refresh: { label: "Reload" },
    },
    chats: { row: {
      after: [{ id: "flag", render: ({ invoke, ...state }) => {
        observed.push(state);
        if (state.selected) previousOpen = invoke;
        return <span data-cloud-state={state.surface} />;
      } }],
      menu: { label: "Manage chat" },
    } },
  } };
  const settle = async () => act(async () => { await Bun.sleep(20); });
  try {
    await ui.render(<CloudChatSection standalone org="fixture-org" scope="fixture-scope" client={client}
      activeId={"remote:cloud:" + one.id} onOpen={open} />, changes);
    await settle();
    expect(ui.button('[aria-label="Hosted chats"]').getAttribute("aria-expanded")).toBe("true");
    expect(ui.el.querySelectorAll('[data-cloud-state="cloud"]')).toHaveLength(2);
    expect(observed[0]).toEqual({ surface: "cloud", selected: true, pinned: false, archived: false, unread: false });
    const first = ui.button('button[aria-current="page"]');
    const search = ui.el.querySelector<HTMLInputElement>('input[aria-label="Find"]');
    if (!search) throw new Error("Missing search field");
    await inputText(search, "forecast");
    expect(ui.el.querySelectorAll("[data-cloud-state]")).toHaveLength(1);
    expect(ui.button('button[aria-current="page"]')).toBe(first);
    await ui.apply({});
    expect(document.activeElement).toBe(search);
    expect(search.value).toBe("forecast");
    expect(search.placeholder).toBe("Search chats");
    expect(ui.el.querySelector("[data-cloud-state]")).toBeNull();
    await ui.apply(changes);
    await act(async () => ui.button('[aria-label="Reset filter"]').click());
    expect(search.value).toBe("");
    expect(document.activeElement).toBe(search);
    expect(ui.el.querySelectorAll('[aria-label="Manage chat"]')).toHaveLength(2);
    await act(async () => ui.button('[aria-label="Start"]').click());
    const name = ui.el.querySelector<HTMLInputElement>('form input[placeholder="Name this chat"]');
    if (!name) throw new Error("Missing name field");
    const submit = ui.button('form button[type="submit"]');
    expect(submit.textContent).toBe("Begin");
    expect(submit.disabled).toBe(true);
    await inputText(name, "Unsubmitted draft");
    expect(submit.disabled).toBe(false);
    await ui.apply({});
    expect(ui.el.querySelector("form input")).toBe(name);
    expect(document.activeElement).toBe(name);
    expect(name.value).toBe("Unsubmitted draft");
    expect(name.placeholder).toBe("Chat name");
    expect(submit.textContent).toBe("Create");
    await ui.apply(changes);
    expect(previousOpen).not.toBe(noop);
    await act(async () => previousOpen());
    expect(open).toHaveBeenCalledWith("cloud:" + one.id);
    denied = true;
    await act(async () => ui.button('[aria-label="Reload"]').click());
    await settle();
    expect(ui.el.querySelector('[role="alert"]')?.textContent).toContain("Ask an admin");
    expect(ui.el.querySelector("form, input, [data-session-row-layout], [data-cloud-state]")).toBeNull();
    expect(ui.host.count("sidebar.chats.row")).toBe(0);
    await act(async () => previousOpen());
    expect(open).toHaveBeenCalledTimes(1);
  } finally { clearRemoteHelperOrigins(); }
});

test("remote task rows stay filtered by organization and parent while composed status and navigation restore", async () => {
  await using ui = await mount();
  const den = await import("../src/app/lib/den");
  const { RemoteTaskSidebarRows } = await import("../src/react-app/domains/session/sidebar/remote-task-sidebar-rows");
  const { useRemoteThreadStore } = await import("../src/react-app/domains/session/remote-threads/remote-thread-store");
  const previous = useRemoteThreadStore.getState().threads;
  const settings = spyOn(den, "readDenSettings").mockReturnValue({ ...den.readDenSettings(), activeOrgId: "current" });
  function task(key: string, organizationId: string, owner: string): RemoteThreadEntry {
    return {
      organizationId, start: { key, ref: { sessionId: key }, target: "cloud", sessionId: key, title: "Private helper",
        computerId: null, prompt: "Private request", workspaceId: null, toolCallId: key },
      owners: { owner: { workspaceId: workspace.id, sessionId: owner } },
      version: null, status: null, viewers: 1, stale: false, lastViewedAt: 1, firstSeenAt: 1, checkedAt: null,
      activeSince: null, followedUpAt: null, followUpVersion: null, revivedAt: null,
    };
  }
  const open = mock((_route: string) => {});
  const custom = mock(noop);
  try {
    useRemoteThreadStore.setState({ threads: {
      "cloud:active": task("cloud:active", "current", one.id),
      "cloud:hidden": task("cloud:hidden", "another", one.id),
      "cloud:other": task("cloud:other", "current", two.id),
    } });
    await ui.render(<ul><RemoteTaskSidebarRows sessionId={one.id} sessionTitle={one.title} onOpen={open} /></ul>, {
      sidebar: { chats: { remote: {
        action: ({ invoke }) => { custom(); invoke(); },
        status: { wrap: ({ children, waiting }) => <span data-waiting={waiting}>{children}</span> },
        name: { after: [{ id: "marker", render: () => <span data-remote-marker /> }] },
      } } },
    });
    expect(ui.el.querySelectorAll("[data-sidebar-remote-task]")).toHaveLength(1);
    const row = ui.button('[data-sidebar-remote-task="cloud:active"] button');
    expect(row.querySelector('[data-waiting="false"]')?.textContent).toBeTruthy();
    expect(row.querySelector("[data-remote-marker]")).not.toBeNull();
    await act(async () => { row.focus(); row.click(); });
    expect(open).toHaveBeenCalledWith("remote:cloud:active");
    expect(custom).toHaveBeenCalledTimes(1);
    await ui.apply({});
    expect(document.activeElement).toBe(row);
    expect(row.querySelector("[data-remote-marker], [data-waiting]")).toBeNull();
    await act(async () => row.click());
    expect(open).toHaveBeenCalledTimes(2);
    expect(custom).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => useRemoteThreadStore.setState({ threads: previous }));
    settings.mockRestore();
  }
});

test("the standalone Cloud sidebar keeps the host destination and removes unavailable navigation", async () => {
  await using ui = await mount();
  const { CloudChatSidebar } = await import("../src/react-app/domains/session/sidebar/cloud-chat-sidebar");
  const { DesktopConfigProvider } = await import("../src/react-app/domains/cloud/desktop-config-provider");
  const { BootStateProvider } = await import("../src/react-app/shell/boot-state");
  const { ShellConfigProvider } = await import("../src/react-app/shell/shell-config");
  const changes: ClientExports = { sidebar: {
    navigation: {
      library: { label: "Resources", action: ({ invoke }) => invoke() },
      automations: { label: "Scheduled work", after: [{ id: "source", render: ({ standalone }) => <li data-standalone={standalone} /> }] },
    },
    cloud: { history: { label: "History" } },
  } };
  const draw = (automations: boolean) => ui.render(<BootStateProvider><ShellConfigProvider><DesktopConfigProvider>
    <CloudChatSidebar threadKey={null} onOpen={noop} onNew={noop} signOut={noop} searchOpen={false}
      setSearchOpen={noop} automations={automations} />
  </DesktopConfigProvider></ShellConfigProvider></BootStateProvider>, changes);
  await draw(true);
  expect(ui.el.querySelector('nav[aria-label="History"]')).not.toBeNull();
  expect(ui.el.querySelector('[data-standalone="true"]')).not.toBeNull();
  await act(async () => ui.button('button[aria-label="Scheduled work"]').click());
  const library = ui.button('button[aria-label="Resources"]');
  await act(async () => { library.focus(); library.click(); });
  expect(ui.openLink.mock.calls.map(([url]) => new URL(url).pathname)).toEqual(["/dashboard/automations", "/dashboard/library"]);
  await draw(false);
  expect(ui.el.querySelector('[aria-label="Scheduled work"], [data-standalone]')).toBeNull();
  await ui.apply({});
  expect(ui.el.querySelector('nav[aria-label="Chat history"]')).not.toBeNull();
  expect(document.activeElement).toBe(library);
  expect(library.getAttribute("aria-label")).not.toBe("Resources");
});
