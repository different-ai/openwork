import { interceptRequests } from "./composition-fetch";
import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { MemoryRouter } from "react-router";
import type { ClientExports } from "@openwork/ui/modules";
import type { AppSidebarProps } from "../src/react-app/domains/session/sidebar/app-sidebar";

const ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined";
const actEnvironment = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
beforeAll(() => {
  if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/", width: 1440, height: 900 });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", actEnvironment);
  if (ownsDom) await GlobalRegistrator.unregister();
});

const noop = () => {};
const folder = { id: "folder", name: "Sales", path: "/private/folder", workspaceType: "local", preset: "starter" } as const;
const home = { ...folder, id: "home", name: "Home", chatHome: true, path: "/private/home" };
const projects = {
  active: true, available: true, busy: false, offer: false, homeId: home.id, switchLayout: async () => {},
  chatGroups: { scope: "sidebar-composition-test", targets: null, select: noop },
  recent: { sortBy: "activity", scheduled: "shown", update: noop },
} satisfies AppSidebarProps["projects"];

async function sidebar() {
  const { createRoot } = await import("react-dom/client");
  const { compose, createPartHost, PublicParts } = await import("@openwork/ui/modules");
  const { SidebarProvider } = await import("../src/components/ui/sidebar");
  const { AppSidebar } = await import("../src/react-app/domains/session/sidebar/app-sidebar");
  const { DesktopConfigProvider } = await import("../src/react-app/domains/cloud/desktop-config-provider");
  const { useSessionManagementStore } = await import("../src/react-app/domains/session/sidebar/session-management-store");
  const { DenAuthContext } = await import("../src/react-app/kernel/den-auth-context");
  const { createDefaultPlatform, PlatformProvider } = await import("../src/react-app/kernel/platform");
  const { BootStateProvider } = await import("../src/react-app/shell/boot-state");
  const { ShellConfigProvider } = await import("../src/react-app/shell/shell-config");
  const { useUiStateStore } = await import("../src/react-app/shell/ui-state-store");
  const previous = useSessionManagementStore.getState();
  const previousUi = useUiStateStore.getState();
  const fetch = interceptRequests(async () => Response.json({}));
  const cache = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const select = mock(noop);
  const create = mock(noop);
  const open = mock((_workspace: string, _group?: string) => {});
  const platform = createDefaultPlatform();
  const environment = { host: createPartHost() };
  const props: AppSidebarProps = {
    selectedWorkspaceId: home.id, selectedSessionId: null, developerMode: false,
    sessionNumberShortcuts: { modifierHeld: false, os: "macos", targets: [] },
    workspaceSessionGroups: [{ workspace: home, sessions: [], status: "ready" }, { workspace: folder, sessions: [], status: "ready" }],
    connectingWorkspaceId: null, workspaceConnectionStateById: {}, newTaskDisabled: false,
    onSelectWorkspace: select, onOpenSession: noop, onCreateTaskInWorkspace: open, onCreateSplitTaskInWorkspace: noop,
    onOpenRenameWorkspace: noop, onRevealWorkspace: noop, onForgetWorkspace: noop, onOpenCreateWorkspace: create,
    onOpenExtensions: noop, status: {
      clientConnected: true, openworkServerStatus: "connected", developerMode: false,
      providerConnectedIds: [], mcpConnectedCount: 0, showConnectionStatus: false,
    },
  };
  useSessionManagementStore.setState({
    sidebarView: "workspaces", groupsByWorkspace: {
      home: { groups: [{ id: "east", label: "Sales" }], assignments: {} },
      folder: { groups: [{ id: "west", label: "West" }], assignments: {} },
    },
  });
  const render = async (changes: ClientExports, overrides: Partial<AppSidebarProps> = {}) => {
    const app = { id: "office", version: "1", name: "Office" };
    const { parts, report } = compose({
      ...app, sources: [{ ...app, entry: "ui.tsx", digest: "fixture", permissions: [], files: [], features: {}, exports: changes }],
    }, { app, workspaceId: home.id, recording: false });
    expect(report.features.some(feature => feature.error)).toBe(false);
    await act(async () => root.render(
      <QueryClientProvider client={cache}><BootStateProvider><ShellConfigProvider>
        <PlatformProvider value={platform}>
          <DenAuthContext.Provider value={{ status: "signed_out", isSignedIn: false, user: null, verifiedIdentity: null, error: null, refresh: async () => {} }}>
            <DesktopConfigProvider><MemoryRouter initialEntries={["/workspace/home/session?draftGroup=east"]}>
              <PublicParts environment={environment} plan={parts}>
                <SidebarProvider><AppSidebar {...props} {...overrides} /></SidebarProvider>
              </PublicParts>
            </MemoryRouter></DesktopConfigProvider>
          </DenAuthContext.Provider>
        </PlatformProvider>
      </ShellConfigProvider></BootStateProvider></QueryClientProvider>,
    ));
    return report;
  };
  function button(selector: string) {
    const target = container.querySelector<HTMLButtonElement>(selector);
    if (!target) throw new Error("Missing button " + selector);
    return target;
  }
  const dispose = async () => {
    await act(async () => root.unmount());
    cache.clear();
    container.remove();
    fetch.mockRestore();
    useSessionManagementStore.setState(previous, true);
    useUiStateStore.setState(previousUi, true);
  };
  return { container, button, select, open, create, render, dispose };
}

test("custom sidebar tabs retain native focus, selection, workspace actions and disabled new-task guards", async () => {
  const { container, button, render, select, open, dispose } = await sidebar();
  const activate = mock(noop);
  const ui: ClientExports = { sidebar: {
    viewSwitch: {
      label: "Views",
      feed: { label: "Activity", action: ({ invoke }) => { activate(); invoke(); } },
      workspaces: { label: "Folders" },
    },
    workspaces: { item: {
      name: { wrap: ({ children, selected }) => <span data-current={selected}>{children}</span> },
      disclosure: { label: "Toggle folder" },
    } },
    feed: { options: { label: "Change sort" }, newTask: { label: "Begin" } },
  } };
  try {
    await render(ui, { newTaskDisabled: true });
    expect(container.querySelector('[role="tablist"]')?.getAttribute("aria-label")).toBe("Views");
    const feed = button('[data-sidebar-view="feed"]');
    const workspaces = button('[data-sidebar-view="workspaces"]');
    expect(workspaces.textContent).toBe("Folders");
    expect(feed.textContent).toBe("Activity");
    const row = button('[data-sidebar-workspace-id="folder"] [data-sidebar-workspace-title]');
    expect(row.hasAttribute("data-sidebar-workspace-drag-handle")).toBe(true);
    expect(row.querySelector('[data-current="false"]')?.textContent).toContain("Sales");
    await act(async () => row.click());
    expect(select).toHaveBeenCalledWith(folder.id);
    const disclosure = button('[data-sidebar-workspace-id="folder"] button[aria-label="Toggle folder"]');
    const expanded = disclosure.getAttribute("aria-expanded");
    await act(async () => disclosure.click());
    expect(disclosure.getAttribute("aria-expanded")).not.toBe(expanded);
    await act(async () => { feed.focus(); feed.click(); });
    expect(activate).toHaveBeenCalledTimes(1);
    expect(feed.getAttribute("aria-selected")).toBe("true");
    expect(workspaces.getAttribute("aria-selected")).toBe("false");
    expect(button("[data-sidebar-feed-order]").title).toBe("Change sort");
    const plus = button("[data-sidebar-feed-new-task]");
    expect(plus.disabled).toBe(true);
    await act(async () => plus.click());
    expect(open).not.toHaveBeenCalled();
    await render({});
    expect(button('[data-sidebar-view="feed"]')).toBe(feed);
    expect(document.activeElement).toBe(feed);
    expect(feed.textContent).not.toBe("Activity");
    expect(feed.getAttribute("aria-selected")).toBe("true");
    await act(async () => button("[data-sidebar-feed-new-task]").click());
    expect(open).toHaveBeenCalledWith(home.id);
  } finally { await dispose(); }
});

test("a replaced view switch reuses the tabs and a drag cannot fire the composed group action", async () => {
  const { container, button, render, dispose } = await sidebar();
  const toggle = mock(noop);
  try {
    await render({ sidebar: {
      viewSwitch: {
        render: ({ label, slots }) => <div role="tablist" aria-label={label}>{slots.feed}{slots.workspaces}</div>,
        feed: { label: "Timeline" },
      },
      workspaces: { group: { action: ({ invoke }) => { toggle(); invoke(); } } },
    } });
    expect(container.querySelector('[role="tablist"] button')?.textContent).toBe("Timeline");
    const group = button('[data-session-group="east"] button[aria-expanded]');
    expect(group.getAttribute("aria-expanded")).toBe("true");
    await act(async () => {
      group.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX: 5, clientY: 6 }));
      group.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 5, clientY: 17, detail: 1 }));
    });
    expect(toggle).not.toHaveBeenCalled();
    expect(group.getAttribute("aria-expanded")).toBe("true");
    await act(async () => {
      group.focus();
      group.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
    });
    expect(toggle).toHaveBeenCalledTimes(1);
    expect(group.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(group);
    await act(async () => button('[data-sidebar-view="feed"]').click());
    expect(button('[data-sidebar-view="feed"]').getAttribute("aria-selected")).toBe("true");
  } finally { await dispose(); }
});

test("Projects retains scoped rows, menu actions and search when selectively composing the list", async () => {
  const { container, button, render, open, create, dispose } = await sidebar();
  const ui: ClientExports = { sidebar: { projects: {
    heading: { label: "Collections" }, create: { label: "Create collection" }, search: { placeholder: "Filter" },
    item: {
      icon: () => <span data-collection-icon />,
      name: { wrap: ({ children, kind, selected }) => <span data-kind={kind} data-selected={selected}>{children}</span> },
      chatsOnly: { label: "Chats" },
      action: ({ invoke }) => invoke(),
    },
    groups: { heading: { label: "Sections" }, create: { label: "Add section" } },
    recent: { options: { label: "Sort chats" } },
  } } };
  try {
    const report = await render(ui, { projects });
    expect(JSON.stringify(report)).not.toContain(folder.path);
    expect(container.querySelectorAll("[data-collection-icon]")).toHaveLength(2);
    const connected = button('button[title="/private/folder"]');
    const group = button('button[title="Sales"]');
    expect(connected.querySelector('[data-kind="folder"]')?.textContent).toBe("Sales");
    expect(group.querySelector('[data-kind="group"]')?.getAttribute("data-selected")).toBe("true");
    expect(group.textContent).toContain("Chats");
    expect(group.parentElement?.querySelectorAll("button")).toHaveLength(2);
    await act(async () => { connected.click(); group.click(); });
    expect(open.mock.calls).toEqual([[folder.id, undefined], [home.id, "east"]]);
    const sections = button("[data-chat-groups] button[aria-expanded]");
    expect(sections.textContent).toBe("Sections");
    expect(button('[data-chat-groups] button[aria-label="Add section"]').title).toBe("Add section");
    await act(async () => sections.click());
    expect(sections.getAttribute("aria-expanded")).toBe("false");
    expect(button("[data-recent-chat-options]").title).toBe("Sort chats");
    const heading = button("[data-projects] button[aria-expanded]");
    expect(heading.textContent).toBe("Collections");
    await act(async () => heading.click());
    const search = container.querySelector<HTMLInputElement>('[data-projects] input[placeholder="Filter"]');
    if (!search) throw new Error("Missing project filter");
    expect(document.activeElement).toBe(search);
    await render({}, { projects });
    expect(container.querySelector("[data-projects] input")).toBe(search);
    expect(document.activeElement).toBe(search);
    expect(sections.getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelector("[data-collection-icon]")).toBeNull();
    await act(async () => { search.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(heading.getAttribute("aria-expanded")).toBe("false");
    await render(ui, { projects: { ...projects, homeId: undefined }, workspaceSessionGroups: [] });
    expect(button("[data-chat-groups] button").textContent).toBe("Add section");
    const disabled = button('button[aria-label="Create collection"]');
    expect(disabled.disabled).toBe(true);
    await act(async () => disabled.click());
    expect(create).not.toHaveBeenCalled();
  } finally { await dispose(); }
});

test("an empty workspace respects disabled creation, restores its button and invalidates old actions", async () => {
  const { button, render, open, dispose } = await sidebar();
  const workspace = { ...folder, id: "fresh" };
  const options: Partial<AppSidebarProps> = {
    workspaceSessionGroups: [{ workspace, sessions: [], status: "ready" }], selectedWorkspaceId: workspace.id,
  };
  let captured: (() => void) | undefined;
  const action = mock(() => {});
  const ui: ClientExports = { sidebar: {
    folderMenu: { label: "Folder actions", icon: () => <span data-menu-icon="" /> },
    workspaces: {
      item: { disclosure: { label: "Show tasks" } },
      empty: {
        label: "Start one", action: ({ invoke }) => { action(); invoke(); invoke(); },
        after: [{ id: "note", render: ({ invoke }) => { captured = invoke; return null; } }],
      },
    },
  } };
  try {
    const report = await render(ui, { ...options, newTaskDisabled: true });
    expect(JSON.stringify(report)).not.toContain(workspace.path);
    const row = '[data-sidebar-workspace-id="fresh"]';
    expect(button(row + ' button[aria-label="Folder actions"]').querySelector("[data-menu-icon]")).not.toBeNull();
    const trigger = button(row + ' button[aria-label="Show tasks"]');
    if (trigger.getAttribute("aria-expanded") !== "true") await act(async () => trigger.click());
    const empty = button(row + ' button[data-sidebar="menu-sub-button"]');
    expect(empty.textContent).toBe("Start one");
    expect(empty.disabled).toBe(true);
    expect(captured).toBeFunction();
    const disabled = captured;
    await act(async () => { empty.click(); disabled?.(); });
    expect(action).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    await render(ui, options);
    const invoke = captured;
    expect(empty.disabled).toBe(false);
    await act(async () => { disabled?.(); empty.focus(); empty.click(); });
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith(workspace.id);
    await render({}, options);
    expect(document.activeElement).toBe(empty);
    expect(empty.textContent).not.toBe("Start one");
    await act(async () => invoke?.());
    expect(action).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledTimes(1);
  } finally { await dispose(); }
});

test("renaming the preview does not commit a project layout and a busy switch stays locked", async () => {
  const { container, render, dispose } = await sidebar();
  const switchLayout = mock(async (_projects: boolean) => {});
  const offered = { ...projects, active: false, offer: true, busy: true, switchLayout };
  const ui: ClientExports = { sidebar: { projects: { offer: {
    label: "Organize folders", preview: { label: "Review changes" }, later: { label: "Remind me" },
  } } } };
  try {
    await render(ui, { projects: offered });
    expect(container.textContent).toContain("Organize folders");
    const find = (label: string) => Array.from(container.querySelectorAll("button")).find(item => item.textContent === label);
    expect(find("Remind me")?.disabled).toBe(true);
    await act(async () => find("Remind me")?.click());
    expect(switchLayout).not.toHaveBeenCalled();
    await render(ui, { projects: { ...offered, busy: false } });
    await act(async () => find("Review changes")?.click());
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    expect(switchLayout).not.toHaveBeenCalled();
    await render({}, { projects: { ...offered, busy: false } });
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    expect(find("Review changes")).toBeUndefined();
    expect(switchLayout).not.toHaveBeenCalled();
  } finally { await dispose(); }
});
