import { interceptRequests } from "./composition-fetch";
import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { MemoryRouter } from "react-router";
import type { ClientExports, UI } from "@openwork/ui/modules";
import type { AppSidebarProps } from "../src/react-app/domains/session/sidebar/app-sidebar";

const ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined";
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
let height: PropertyDescriptor | undefined;
beforeAll(() => {
  if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/", width: 1440, height: 900 });
  height = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
    configurable: true, get(this: HTMLElement) { return this.hasAttribute("data-feed-row-key") ? 32 : 800; },
  });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});
afterAll(async () => {
  if (height) Object.defineProperty(HTMLElement.prototype, "offsetHeight", height);
  else Reflect.deleteProperty(HTMLElement.prototype, "offsetHeight");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  if (ownsDom) await GlobalRegistrator.unregister();
});

const noop = () => {};
const workspace = { id: "ws_private", name: "Private workspace", path: "/private/fixture", workspaceType: "local", preset: "starter" } as const;
const group = { id: "grp_private", label: "Private folder" };
const earlier = { id: "ses_private_early", title: "Private notes", time: { created: 100, updated: 200 } };
const later = { id: "ses_private_late", title: "Private forecast", time: { created: 300, updated: 400 } };
const archived = { id: "ses_private_archived", title: "Private backup", time: { archived: 500 } };
const failure = "Private connection failure";
type SidebarEdits = NonNullable<UI["sidebar"]>;

function expectPublic(value: unknown) {
  const text = JSON.stringify(value);
  const secrets = [workspace.id, workspace.name, workspace.path, group.id, group.label, earlier.id, earlier.title,
    later.id, later.title, archived.id, archived.title, failure];
  expect(secrets.filter(secret => text.includes(secret))).toEqual([]);
}

async function mount() {
  const { createRoot } = await import("react-dom/client");
  const { compose, createPartHost, PublicParts } = await import("@openwork/ui/modules");
  const { SidebarProvider } = await import("../src/components/ui/sidebar");
  const { AppSidebar } = await import("../src/react-app/domains/session/sidebar/app-sidebar");
  const { DesktopConfigProvider } = await import("../src/react-app/domains/cloud/desktop-config-provider");
  const { useSessionManagementStore: sessions } = await import("../src/react-app/domains/session/sidebar/session-management-store");
  const { useSessionSelectionStore: selection } = await import("../src/react-app/domains/session/sidebar/session-selection-store");
  const { useUiStateStore } = await import("../src/react-app/shell/ui-state-store");
  const { DenAuthContext } = await import("../src/react-app/kernel/den-auth-context");
  const { createDefaultPlatform, PlatformProvider } = await import("../src/react-app/kernel/platform");
  const { BootStateProvider } = await import("../src/react-app/shell/boot-state");
  const { ShellConfigProvider } = await import("../src/react-app/shell/shell-config");
  const previous = sessions.getState();
  const previousUi = useUiStateStore.getState();
  const previousSelection = selection.getState();
  const fetch = interceptRequests(async () => Response.json({}));
  const cache = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const open = mock((_workspace: string, _session: string) => {});
  const select = mock(noop);
  const platform = createDefaultPlatform();
  const host = createPartHost();
  const environment = { host };
  const props: AppSidebarProps = {
    selectedWorkspaceId: workspace.id, selectedSessionId: null, developerMode: false,
    sessionNumberShortcuts: { modifierHeld: false, os: "macos", targets: [] },
    workspaceSessionGroups: [{ workspace, sessions: [earlier, archived, later], status: "ready" }],
    connectingWorkspaceId: null, workspaceConnectionStateById: {}, newTaskDisabled: false,
    onSelectWorkspace: select, onOpenSession: open, onCreateTaskInWorkspace: noop, onCreateSplitTaskInWorkspace: noop,
    onOpenRenameWorkspace: noop, onRevealWorkspace: noop, onForgetWorkspace: noop, onOpenCreateWorkspace: noop,
    onOpenExtensions: noop, status: {
      clientConnected: true, openworkServerStatus: "connected", developerMode: false,
      providerConnectedIds: [], mcpConnectedCount: 0, showConnectionStatus: false,
    },
  };
  sessions.setState({
    sidebarView: "feed", feedSortBy: "activity", feedGroupBy: "day",
    feedFolders: [{ workspaceId: workspace.id, groupId: group.id }],
    groupsByWorkspace: { [workspace.id]: { groups: [group], assignments: { [earlier.id]: group.id, [later.id]: group.id } } },
    pinnedIds: [], unreadIds: [earlier.id], workedAtById: {}, feedPlacementById: {},
  });
  selection.getState().clear();
  const render = async (overrides: Partial<AppSidebarProps> = {}) => {
    await act(async () => root.render(
      <QueryClientProvider client={cache}><BootStateProvider><ShellConfigProvider>
        <PlatformProvider value={platform}>
          <DenAuthContext.Provider value={{ status: "signed_out", isSignedIn: false, user: null, verifiedIdentity: null, error: null, refresh: async () => {} }}>
            <DesktopConfigProvider><MemoryRouter>
              <PublicParts environment={environment}>
                <SidebarProvider><AppSidebar {...props} {...overrides} /></SidebarProvider>
              </PublicParts>
            </MemoryRouter></DesktopConfigProvider>
          </DenAuthContext.Provider>
        </PlatformProvider>
      </ShellConfigProvider></BootStateProvider></QueryClientProvider>,
    ));
  };
  const apply = async (changes: ClientExports) => {
    const app = { id: "office", version: "1", name: "Office" };
    const { parts, report } = compose({
      ...app, sources: [{ ...app, entry: "sidebar.tsx", digest: "fixture", permissions: [], files: [], features: {}, exports: changes }],
    }, { app, workspaceId: workspace.id, recording: false });
    expect(report.features.some(feature => feature.error)).toBe(false);
    expectPublic(report.tree);
    await act(async () => host.commit(parts));
  };
  return { render, apply, host, sessions, open, select,
    async [Symbol.asyncDispose]() {
      await act(async () => root.unmount());
      cache.clear();
      container.remove();
      fetch.mockRestore();
      sessions.setState(previous, true);
      selection.setState(previousSelection, true);
      useUiStateStore.setState(previousUi, true);
    },
  };
}

function get(selector: string) {
  const node = document.querySelector<HTMLElement>(selector);
  if (!node) throw new Error("Missing " + selector);
  return node;
}

async function key(node: HTMLElement, key: string) {
  await act(async () => {
    node.focus();
    node.dispatchEvent(new KeyboardEvent("keydown", { key, code: key, bubbles: true, cancelable: true }));
  });
}
const frame = () => act(async () => { await new Promise(resolve => window.requestAnimationFrame(resolve)); });

test("feed sorting and grouping preserve native submenus, selection, disabled reset and keyboard focus across edits", async () => {
  await using ui = await mount();
  await ui.render();
  const trigger = get("[data-sidebar-feed-order]");
  await key(trigger, "ArrowDown");
  const [groupBy, sortBy] = document.querySelectorAll<HTMLElement>('[data-slot="dropdown-menu-sub-trigger"]');
  const reset = get('[data-slot="dropdown-menu-content"] [data-slot="dropdown-menu-item"]');
  expect(groupBy.textContent).toBe("Group byDay");
  expect(sortBy.textContent).toBe("Sort byLast active");
  expect(reset.getAttribute("aria-disabled")).toBe("true");
  const observed: object[] = [];
  const sorting = { label: "Order", activity: { label: "Latest" }, created: { label: "Start date" } };
  await ui.apply({ sidebar: { feed: { options: {
    groupBy: {
      label: "Arrange", day: { label: "Date" }, none: { label: "Flat" },
      after: [{ id: "observe", render: props => { observed.push(props); return null; } }],
    },
    sortBy: sorting, reset: { label: "Default ordering" },
  } } } });
  expect(groupBy.textContent).toBe("ArrangeDate");
  expect(sortBy.textContent).toBe("OrderLatest");
  expect(reset.textContent).toBe("Default ordering");
  expect(observed.at(-1)).toEqual({ label: "Arrange", selected: "day", isDefault: true });
  await act(async () => reset.click());
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  await key(groupBy, "ArrowRight");
  const groupSelector = '[data-slot="dropdown-menu-radio-group"][aria-label="Arrange"]';
  expect(Array.from(get(groupSelector).querySelectorAll('[role="menuitemradio"]'), item => item.textContent))
    .toEqual(["Date", "Activity", "Flat"]);
  expect(get('[data-feed-group-by="day"]').getAttribute("aria-checked")).toBe("true");
  const none = get('[data-feed-group-by="none"]');
  await key(none, "Enter");
  expect(ui.sessions.getState().feedGroupBy).toBe("none");
  expect(ui.sessions.getState().feedSortBy).toBe("activity");
  if (trigger.getAttribute("aria-expanded") !== "true") await key(trigger, "ArrowDown");
  const groups = get('[data-slot="dropdown-menu-sub-trigger"]');
  expect(groups.textContent).toBe("ArrangeFlat");
  expect(observed.at(-1)).toEqual({ label: "Arrange", selected: "none", isDefault: false });
  await act(async () => groups.focus());
  await ui.apply({ sidebar: { feed: { options: { sortBy: sorting } } } });
  expect(document.activeElement).toBe(groups);
  expect(groups.textContent).toBe("Group byNone");
  const order = document.querySelectorAll<HTMLElement>('[data-slot="dropdown-menu-sub-trigger"]')[1];
  expect(order.textContent).toBe("OrderLatest");
  await key(order, "ArrowRight");
  const created = get('[data-feed-sort-by="created"]');
  expect(created.textContent).toBe("Start date");
  await act(async () => created.click());
  expect(ui.sessions.getState().feedSortBy).toBe("created");
  if (trigger.getAttribute("aria-expanded") !== "true") await key(trigger, "ArrowDown");
  const restore = get('[data-slot="dropdown-menu-content"] [data-slot="dropdown-menu-item"]');
  expect(restore.getAttribute("aria-disabled")).not.toBe("true");
  await act(async () => restore.click());
  expect(ui.sessions.getState().feedGroupBy).toBe("day");
  expect(ui.sessions.getState().feedSortBy).toBe("activity");
  await ui.apply({});
  await key(trigger, "ArrowDown");
  expect(document.querySelectorAll('[data-slot="dropdown-menu-sub-trigger"]')[1].textContent).toBe("Sort byLast active");
  await key(get('[data-slot="dropdown-menu-sub-trigger"]'), "Escape");
  await frame();
  expect(document.activeElement).toBe(trigger);
});

test("a shelf keeps its scroll, row order, focus and one-open rule while an independent unpin stays outside the trigger", async () => {
  await using ui = await mount();
  await ui.render();
  const folder = '[data-feed-shelf^="folder:"]';
  const toggle = get(folder + ' [data-slot="collapsible-trigger"]');
  const history = get('[data-feed-shelf="archived"] [data-slot="collapsible-trigger"]');
  expect(toggle.textContent).toContain(workspace.name);
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  const observed: object[] = [];
  const changes = { sidebar: { feed: { shelf: {
    disclosure: {
      icon: () => <span data-disclosure />, showWorkspace: false,
      after: [{ id: "observe", render: ({ Icon, ...props }) => { observed.push(props); return null; } }],
    },
    attention: { after: [{ id: "alert", render: ({ status }) => <span data-attention={status} /> }] },
    unpin: { label: "Remove from feed" },
    list: { before: [{ id: "summary", render: props => {
      observed.push(props);
      return <span data-count={props.archived ? "archived" : "folder"}>{props.count}</span>;
    } }] },
  } } } } satisfies ClientExports;
  await ui.apply(changes);
  expect(toggle.textContent).toContain(group.label);
  expect(toggle.textContent).not.toContain(workspace.name);
  expect(toggle.querySelector("[data-disclosure]")).not.toBeNull();
  expect(toggle.querySelector('[data-attention="unread"]')).not.toBeNull();
  expect(toggle.querySelector("button")).toBeNull();
  expect(ui.host.samples("sidebar.feed.shelf.disclosure", 2).map(sample => sample.nativeProps)).toEqual([
    { showWorkspace: true }, { showWorkspace: true },
  ]);
  await act(async () => { toggle.focus(); toggle.click(); });
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(observed).toContainEqual({ archived: false, expanded: true, count: 2, showWorkspace: false });
  const rows = get(folder + " [data-feed-shelf-rows]");
  expect(rows.querySelector('[data-count="folder"]')?.textContent).toBe("2");
  expect(Array.from(rows.querySelectorAll<HTMLElement>("[data-session-tab-id]"), row => row.dataset.sessionTabId))
    .toEqual([later.id, earlier.id]);
  const first = get(folder + " [data-session-tab-id]");
  await act(async () => { first.focus(); rows.scrollTop = 25; });
  await ui.apply({ sidebar: { feed: { shelf: { list: changes.sidebar.feed.shelf.list } } } });
  expect(document.activeElement).toBe(first);
  expect(get(folder + " [data-feed-shelf-rows]")).toBe(rows);
  expect(rows.scrollTop).toBe(25);
  expect(toggle.textContent).toContain(workspace.name);
  expect(toggle.querySelector("[data-disclosure], [data-attention]")).toBeNull();
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  await act(async () => first.click());
  expect(ui.open).toHaveBeenCalledWith(workspace.id, later.id);
  await act(async () => history.click());
  expect(history.getAttribute("aria-expanded")).toBe("true");
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(get('[data-count="archived"]').textContent).toBe("1");
  expect(observed).toContainEqual({ archived: true, count: 1 });
  expectPublic(observed);
  await ui.apply(changes);
  const unpin = get(folder + ' button[aria-label="Remove from feed"]');
  await act(async () => { unpin.focus(); unpin.click(); });
  expect(ui.sessions.getState().feedFolders).toEqual([]);
  expect(document.querySelector(folder)).toBeNull();
  expect(history.getAttribute("aria-expanded")).toBe("true");
  await ui.apply({});
  expect(document.querySelector("[data-count], [data-disclosure]")).toBeNull();
  expect(history.getAttribute("aria-expanded")).toBe("true");
  expect(get('[data-feed-shelf="archived"] [data-session-tab-id]').textContent).toContain(archived.title);
});

test("workspace additions keep private status text and drag handles native, and archive edits restore without closing", async () => {
  await using ui = await mount();
  ui.sessions.setState({ sidebarView: "workspaces" });
  await ui.render({ connectingWorkspaceId: workspace.id });
  const title = get("[data-sidebar-workspace-title]");
  const loader = get("[data-session-loading-indicator]");
  const archive = get('[data-global-archived-sessions] [data-slot="collapsible-trigger"]');
  const nativeLabel = loader.getAttribute("aria-label");
  const observed: object[] = [];
  const workspaces = {
    list: { before: [{ id: "total", render: ({ count }) => <span data-total>{count}</span> }] },
    item: {
      loading: { label: "Opening chats" },
      status: { after: [{ id: "detail", render: props => { observed.push(props); return <span data-error={props.error} />; } }] },
    },
  } satisfies SidebarEdits["workspaces"];
  const history = {
    disclosure: { icon: () => <span data-archive-arrow /> }, heading: { label: "Archive" },
    list: { before: [{ id: "summary", render: ({ count }) => <span data-archived-total>{count}</span> }] },
  } satisfies SidebarEdits["archived"];
  await ui.apply({ sidebar: { workspaces, archived: history } });
  expect(get("[data-total]").textContent).toBe("1");
  expect(title.hasAttribute("data-sidebar-workspace-drag-handle")).toBe(true);
  expect(loader.getAttribute("aria-label")).toBe("Opening chats");
  expect(loader.title).toBe("Opening chats");
  expect(observed).toContainEqual({ selected: true, loading: true, error: false });
  await ui.apply({ sidebar: { workspaces: { ...workspaces, item: { status: workspaces.item.status } }, archived: history } });
  expect(loader.getAttribute("aria-label")).toBe(nativeLabel);
  await ui.render({
    workspaceConnectionStateById: { [workspace.id]: { status: "error", message: failure } },
    workspaceSessionGroups: [{ workspace, sessions: [archived], status: "error" }],
  });
  expect(title.textContent).toContain(failure);
  expect(title.getAttribute("aria-label")).toContain(failure);
  expect(observed.at(-1)).toEqual({ selected: true, loading: false, error: true });
  expectPublic(observed);
  expect(document.querySelector("[data-session-loading-indicator]")).toBeNull();
  await act(async () => title.click());
  expect(ui.select).toHaveBeenCalledWith(workspace.id);
  expect(archive.querySelector("[data-archive-arrow]")).not.toBeNull();
  expect(archive.textContent).toBe("Archive1");
  await act(async () => { archive.focus(); archive.click(); });
  const row = get("[data-global-archived-sessions] [data-session-tab-id]");
  expect(get("[data-archived-total]").textContent).toBe("1");
  await ui.apply({});
  expect(document.activeElement).toBe(archive);
  expect(archive.getAttribute("aria-expanded")).toBe("true");
  expect(archive.textContent).toBe("Archived1");
  expect(archive.querySelector("[data-archive-arrow]")).toBeNull();
  expect(get("[data-global-archived-sessions] [data-session-tab-id]")).toBe(row);
  await act(async () => row.click());
  expect(ui.open).toHaveBeenCalledWith(workspace.id, archived.id);
});

test("Recent chat choices keep the original values, group order and scheduled disclosure while restoring labels in place", async () => {
  await using ui = await mount();
  const update = mock((_patch: object) => {});
  ui.sessions.setState({
    groupsByWorkspace: { [workspace.id]: { groups: [group], assignments: { [later.id]: group.id } } },
  });
  await ui.render({
    groupedRuns: new Map([[workspace.id, new Set([earlier.id])]]),
    projects: {
      active: true, available: true, offer: false, busy: false, switchLayout: async () => {},
      chatGroups: { scope: "sidebar-lists", targets: null, select: noop },
      recent: { sortBy: "created", scheduled: "grouped", update },
    },
  });
  const trigger = get("[data-recent-chat-options]");
  expect(get("[data-chat-section] [data-sidebar-session-id]").dataset.sidebarSessionId).toBe(later.id);
  expect(get("[data-recent-chats] [data-sidebar-session-id]").dataset.sidebarSessionId).toBe(earlier.id);
  const disclosure = get('[data-sidebar-feed-section="scheduled"] [data-slot="collapsible-trigger"]');
  expect(disclosure.getAttribute("aria-expanded")).toBe("true");
  await act(async () => disclosure.click());
  expect(disclosure.getAttribute("aria-expanded")).toBe("false");
  const sortBy = { label: "List order", activity: { label: "Active" }, created: { label: "Started" }, name: { label: "Title" } };
  await ui.apply({ sidebar: {
    feed: { section: { scheduled: { disclosure: { icon: () => <span data-scheduled-arrow /> } } } },
    projects: {
      missingHome: { label: "Reconnect the home workspace" },
      recent: { options: { sortBy,
        scheduled: { label: "Runs", shown: { label: "All" }, grouped: { label: "Grouped runs" }, hidden: { label: "None" } },
      } },
    },
  } });
  expect(get("[data-projects] [role=status]").textContent).toBe("Reconnect the home workspace");
  expect(disclosure.querySelector("[data-scheduled-arrow]")).not.toBeNull();
  expect(disclosure.getAttribute("aria-expanded")).toBe("false");
  await key(trigger, "ArrowDown");
  const groups = document.querySelectorAll<HTMLElement>('[data-slot="dropdown-menu-radio-group"]');
  expect(Array.from(groups, item => item.getAttribute("aria-label"))).toEqual(["List order", "Runs"]);
  const choices = (index: number) => Array.from(groups[index].querySelectorAll<HTMLElement>('[role="menuitemradio"]'));
  expect(choices(0).map(item => item.textContent)).toEqual(["Active", "Started", "Title"]);
  expect(choices(1).map(item => item.textContent)).toEqual(["All", "Grouped runs", "None"]);
  expect(choices(0)[1].getAttribute("aria-checked")).toBe("true");
  expect(choices(1)[1].getAttribute("aria-checked")).toBe("true");
  const hidden = choices(1)[2];
  await act(async () => hidden.focus());
  await ui.apply({ sidebar: { projects: { recent: { options: { sortBy } } } } });
  expect(document.activeElement).toBe(hidden);
  expect(groups[1].getAttribute("aria-label")).toBe("Scheduled");
  expect(hidden.textContent).toBe("Hidden");
  expect(choices(0)[2].textContent).toBe("Title");
  expect(disclosure.querySelector("[data-scheduled-arrow]")).toBeNull();
  expect(disclosure.getAttribute("aria-expanded")).toBe("false");
  expect(update).not.toHaveBeenCalled();
  await key(hidden, "Enter");
  expect(update.mock.calls).toEqual([[{ scheduled: "hidden" }]]);
  await frame();
  await key(trigger, "ArrowDown");
  const name = get('[data-slot="dropdown-menu-radio-group"][aria-label="List order"] [role="menuitemradio"]:last-child');
  await act(async () => name.click());
  expect(update.mock.calls).toEqual([[{ scheduled: "hidden" }], [{ sortBy: "name" }]]);
  await ui.apply({});
  expect(disclosure.getAttribute("aria-expanded")).toBe("false");
  await act(async () => disclosure.click());
  expect(disclosure.getAttribute("aria-expanded")).toBe("true");
  expect(get('[data-sidebar-feed-section="scheduled"] [data-feed-virtual-rows]')).toBeTruthy();
});

test("archived project chat presentation restores without losing the private search or native return action", async () => {
  await using ui = await mount();
  await ui.render({
    projects: {
      active: true, available: true, offer: false, busy: false, switchLayout: async () => {},
      chatGroups: { scope: "archive-sidebar", targets: null, select: noop },
      recent: { sortBy: "activity", scheduled: "shown", update: noop },
    },
  });
  await ui.apply({ sidebar: { projects: {
    recent: { openArchived: { label: "Past chats" } },
    archived: {
      heading: { label: "Past chats" },
      search: { placeholder: "Find chat" },
      empty: { label: "No results" },
      close: { label: "Back to chats" },
    },
  } } });
  await key(get("[data-recent-chat-options]"), "ArrowDown");
  const option = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(node => node.textContent === "Past chats");
  if (!option) throw new Error("Missing archive option");
  await act(async () => option.click());
  await frame();
  expect(get("[data-archived-chats] h2").textContent).toBe("Past chats");
  expect(get("[data-archived-chats] [data-sidebar-session-id]").dataset.sidebarSessionId).toBe(archived.id);
  const search = get('[data-archived-chats] input[placeholder="Find chat"]') as HTMLInputElement;
  const close = get('[data-archived-chats] button[aria-label="Back to chats"]');
  await act(async () => {
    search.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(search, "private unmatched words");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(get("[data-archived-chats] [role=status]").textContent).toBe("No results");
  expect(JSON.stringify(ui.host.samples("sidebar.projects.archived.search", 2))).not.toContain("private unmatched words");
  await ui.apply({});
  expect(get('[data-archived-chats] input[type="search"]')).toBe(search);
  expect(search.value).toBe("private unmatched words");
  expect(document.activeElement).toBe(search);
  expect(get('[data-archived-chats] button[aria-label="Back to recent chats"]')).toBe(close);
  await act(async () => close.click());
  expect(get("[data-recent-chat-options]")).toBeTruthy();
});

test("the host accepts only the active drag over a composed shelf and keeps its target during restore", async () => {
  await using ui = await mount();
  const { SESSION_DRAG_TYPE } = await import("../src/react-app/domains/session/sidebar/session-reorder");
  ui.sessions.setState({
    pinnedIds: [later.id],
    groupsByWorkspace: { [workspace.id]: { groups: [group], assignments: { [earlier.id]: group.id } } },
  });
  await ui.render();
  await ui.apply({ sidebar: { feed: { shelf: { disclosure: { icon: () => <span data-custom-arrow />, showWorkspace: false } } } } });
  const pinned = get('[data-global-pinned-sessions] [data-sidebar-session-id]');
  const toggle = get('[data-feed-shelf^="folder:"] [data-slot="collapsible-trigger"]');
  const transfer = new DataTransfer();
  const drag = async (node: HTMLElement, type: string, data = transfer) => {
    const event = new DragEvent(type, { cancelable: true, bubbles: true });
    Object.defineProperty(event, "dataTransfer", { value: data });
    await act(async () => { node.dispatchEvent(event); });
    return event.defaultPrevented;
  };
  const assignments = () => ui.sessions.getState().groupsByWorkspace[workspace.id].assignments;
  await drag(pinned, "dragstart");
  expect(transfer.getData(SESSION_DRAG_TYPE)).toBe(later.id);
  expect(pinned.getAttribute("data-session-dragging")).toBe("true");
  expect(await drag(get("[data-custom-arrow]"), "dragover")).toBe(true);
  const other = new DataTransfer();
  other.setData(SESSION_DRAG_TYPE, archived.id);
  expect(await drag(toggle, "drop", other)).toBe(false);
  expect(assignments()).toEqual({ [earlier.id]: group.id });
  await ui.apply({});
  expect(toggle.isConnected).toBe(true);
  expect(toggle.textContent).toContain(workspace.name);
  expect(await drag(toggle, "drop")).toBe(true);
  expect(assignments()).toEqual({ [earlier.id]: group.id, [later.id]: group.id });
  expect(pinned.hasAttribute("data-session-dragging")).toBe(false);
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(ui.open).not.toHaveBeenCalled();
});

test("unsupported source edits cannot replace disclosures or lists, set a preference, or supply a menu action", async () => {
  const { compose } = await import("@openwork/ui/modules");
  const app = { id: "office", version: "1", name: "Office" };
  const unexpected = mock(() => null);
  const invalid = [
    { feed: { shelf: { disclosure: { render: unexpected } } } },
    { feed: { shelf: { disclosure: { showWorkspace: "yes" } } } },
    { feed: { shelf: { list: { visible: false } } } },
    { feed: { options: { groupBy: { selected: "none" } } } },
    { feed: { options: { sortBy: { created: { action: unexpected } } } } },
    { projects: { recent: { options: { scheduled: { wrap: unexpected } } } } },
    { archived: { disclosure: { action: unexpected } } },
    { workspaces: { item: { status: { render: unexpected } } } },
  ];
  for (const sidebar of invalid) {
    const { parts, report } = compose({
      ...app, sources: [{
        ...app, entry: "sidebar.tsx", digest: "fixture", permissions: [], files: [], features: {},
        exports: { sidebar } as unknown as ClientExports,
      }],
    }, { app, workspaceId: workspace.id, recording: false });
    expect(report.features[0].error).toBeTruthy();
    expect(parts.size).toBe(0);
  }
  expect(unexpected).not.toHaveBeenCalled();
});
