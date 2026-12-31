/** @jsxImportSource react */
import { afterAll, afterEach, beforeEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, useState } from "react";
import type { Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import type { SidebarSessionItem, WorkspaceSessionGroup } from "../src/app/types";
import type { RecentChatOptions } from "../src/react-app/domains/session/sidebar/chat-projects";
import type { ChatHistoryStatus } from "../src/react-app/domains/session/sidebar/session-feed";
import type { Platform } from "../src/react-app/kernel/platform";

const ownsDom = typeof window === "undefined";
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
  configurable: true, get(this: HTMLElement) { return this.hasAttribute("data-feed-row-key") ? 32 : 800; },
});

const desktopConfig = await import("../src/react-app/domains/cloud/desktop-config-provider");
mock.module("../src/react-app/domains/cloud/desktop-config-provider", () => ({
  ...desktopConfig, useOrgRestrictions: () => ({}), useCheckDesktopRestriction: () => () => false, useDesktopRestriction: () => false,
}));
mock.module("../src/react-app/domains/session/sidebar/my-drive-destination", () => ({ MyDriveDestination: () => null }));
const account = await import("../src/react-app/domains/session/sidebar/account-status-menu");
mock.module("../src/react-app/domains/session/sidebar/account-status-menu", () => ({ ...account, AccountStatusMenu: () => null }));
const activation = await import("../src/react-app/domains/cloud/activation/activation-card");
mock.module("../src/react-app/domains/cloud/activation/activation-card", () => ({ ...activation, ActivationCard: () => null }));

const { createRoot } = await import("react-dom/client");
const { AppSidebar } = await import("../src/react-app/domains/session/sidebar/app-sidebar");
const { SidebarProvider } = await import("../src/components/ui/sidebar");
const { Toaster, toast } = await import("../src/components/ui/sonner");
const { createDefaultPlatform, PlatformProvider } = await import("../src/react-app/kernel/platform");
const { ShellConfigProvider } = await import("../src/react-app/shell/shell-config");
const { buildParentSideChatIndex } = await import("../src/react-app/domains/session/sidebar/parent-side-chats");
const { sessionSelectionKey, useSessionSelectionStore } = await import("../src/react-app/domains/session/sidebar/session-selection-store");
const { useSessionManagementStore } = await import("../src/react-app/domains/session/sidebar/session-management-store");

const folder = (id: string, sessions: SidebarSessionItem[], chatHome?: boolean): WorkspaceSessionGroup => ({
  workspace: { id, name: id, path: "/" + id, workspaceType: "local", preset: "starter", ...(chatHome ? { chatHome } : {}) },
  sessions, status: "ready",
});
const chat = (id: string, minutes: number, more: Partial<SidebarSessionItem> = {}): SidebarSessionItem =>
  ({ id, title: id, time: { created: 1_700_000_000_000 + minutes * 60_000, updated: 1_700_000_000_000 + minutes * 60_000 }, ...more });

const folders = [
  folder("home", [chat("Lunch", 1), chat("Budget", 5)], true),
  folder("North", [
    chat("North quote", 2), chat("North renewal", 3),
    chat("Old quote", 4, { time: { created: 1, archived: 40 } }), chat("Older plan", 4, { time: { created: 1, archived: 20 } }),
    chat("Agent step", 4, { parentID: "Old quote", time: { created: 1, archived: 50 } }),
  ]),
  folder("South", [
    chat("South quote", 4),
    chat("Review", 6, { openworkSessionLink: { kind: "side", owned: true, parentID: "South quote" } }),
  ]),
];
const initial = {
  North: { groups: [{ id: "sales", label: "Sales" }, { id: "legal", label: "Legal" }], assignments: { "North quote": "sales" } },
  South: { groups: [{ id: "deals", label: "sales " }], assignments: {} },
};
const scope = "sections-test";
const storageKey = "openwork.chat-groups.v1:" + scope;
const ref = (workspaceId: string, sessionId: string) => sessionSelectionKey({ workspaceId, sessionId });
const links = () => JSON.parse(localStorage.getItem(storageKey) ?? "[]").flatMap((group: { links: string[] }) => group.links);
const assigned = (workspaceId: string) => useSessionManagementStore.getState().groupsByWorkspace[workspaceId]?.assignments;

let root: Root | undefined;
let container: HTMLElement;
const calls = { draft: mock((..._: unknown[]) => {}), open: mock((..._: string[]) => {}), pane: mock((..._: unknown[]) => {}), archive: mock((..._: unknown[]) => {}), retry: mock(() => {}) };

beforeEach(() => {
  localStorage.clear();
  useSessionSelectionStore.getState().clear();
  useSessionManagementStore.setState({ groupsByWorkspace: structuredClone(initial), collapsedSectionKeys: [], unreadIds: [], pinnedIds: [] });
  for (const call of Object.values(calls)) call.mockClear();
});
afterEach(async () => {
  await act(async () => { toast.dismiss(); root?.unmount(); });
  root = undefined;
  container.remove();
});
afterAll(async () => {
  mock.restore();
  if (ownsDom) await GlobalRegistrator.unregister();
});

async function openSidebar({ statuses = {}, inventory = folders, history, targets = null, showContextMenu, onMoveSessionToProject }: {
  statuses?: Record<string, string>; inventory?: WorkspaceSessionGroup[]; history?: ChatHistoryStatus;
  targets?: { workspaceId: string; sessionId: string }[] | null; showContextMenu?: Platform["showContextMenu"];
  onMoveSessionToProject?: Parameters<typeof AppSidebar>[0]["onMoveSessionToProject"];
} = {}) {
  container = document.createElement("div");
  document.body.append(container);
  function App() {
    const groups = useSessionManagementStore(state => state.groupsByWorkspace);
    const [recent, setRecent] = useState<RecentChatOptions>({ scheduled: "shown", sortBy: "activity" });
    const noop = () => {};
    return <AppSidebar
      projects={{ active: true, available: true, homeId: "home", busy: false, offer: false, switchLayout: async () => {},
        chatGroups: { scope, homeId: "home", targets, select: noop },
        recent: { ...recent, update: patch => setRecent({ ...recent, ...patch }) } }}
      sessionNumberShortcuts={{ modifierHeld: false, os: "macos", targets: [] }}
      parentSideChatIndex={buildParentSideChatIndex(inventory, { groups })}
      openSideChatPanes={new Map()} onOpenSideChat={calls.pane} onOpenSideChatAsMain={noop}
      chatHistoryStatus={history} onRetryChatHistory={calls.retry}
      workspaceSessionGroups={inventory} selectedWorkspaceId="home" selectedSessionId={null} developerMode={false}
      sessionStatusById={statuses} connectingWorkspaceId={null} workspaceConnectionStateById={{}} newTaskDisabled={false}
      onSelectWorkspace={noop} onOpenSession={calls.open} draftScope={scope} onCreateTaskInWorkspace={calls.draft} onCreateSplitTaskInWorkspace={noop}
      onArchiveSession={calls.archive} onOpenRenameWorkspace={noop} onRevealWorkspace={noop} onForgetWorkspace={noop}
      onMoveSessionToProject={onMoveSessionToProject}
      onOpenCreateWorkspace={noop} onOpenExtensions={noop}
      status={{} as Parameters<typeof AppSidebar>[0]["status"]}
    />;
  }
  root = createRoot(container);
  await act(async () => root?.render(<MemoryRouter><PlatformProvider value={{ ...createDefaultPlatform(), showContextMenu }}>
    <ShellConfigProvider><SidebarProvider><App /></SidebarProvider></ShellConfigProvider><Toaster />
  </PlatformProvider></MemoryRouter>));
}

const section = (key: string) => {
  const found = container.querySelector<HTMLElement>(`[data-chat-section="${key}"]`);
  if (!found) throw new Error("No section " + key);
  return found;
};
const recents = () => {
  const found = container.querySelector<HTMLElement>("[data-recent-chats]");
  if (!found) throw new Error("No recent chats");
  return found;
};
const chats = (within: Element) => Array.from(within.querySelectorAll<HTMLElement>("[data-sidebar-session-id], [data-sidebar-side-chat-id]"))
  .map(row => row.dataset.sidebarSessionId ?? row.dataset.sidebarSideChatId ?? "");
const row = (within: Element, id: string) => {
  const found = within.querySelector<HTMLElement>(`[data-sidebar-session-id="${id}"], [data-sidebar-side-chat-id="${id}"]`);
  if (!found) throw new Error("No row " + id);
  return found;
};
const button = (name: string, within: ParentNode = document) => {
  const found = Array.from(within.querySelectorAll<HTMLElement>('button, [role="menuitem"]'))
    .find(item => item.textContent === name || item.getAttribute("aria-label") === name);
  if (!found) throw new Error("No button " + name);
  return found;
};
const click = (element: Element) => act(async () => { element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })); });

async function drag(from: Element, to: Element) {
  const data = new Map<string, string>();
  const dataTransfer = {
    effectAllowed: "", dropEffect: "", get types() { return [...data.keys()]; },
    setData: (type: string, value: string) => { data.set(type, value); }, getData: (type: string) => data.get(type) ?? "",
  };
  const fire = async (target: Element, type: string) => {
    const event = Object.assign(new Event(type, { bubbles: true, cancelable: true }), { dataTransfer, clientY: 0 });
    await act(async () => { target.dispatchEvent(event); });
    return event.defaultPrevented;
  };
  await fire(from, "dragstart");
  const accepted = await fire(to, "dragenter") && await fire(to, "dragover");
  const highlighted = to.getAttribute("data-session-drop-target") === "true";
  if (accepted) await fire(to, "drop");
  await fire(from, "dragend");
  return accepted && highlighted;
}

test("sections show the same chat rows as Recent chats, and a filed chat is listed only in its section", async () => {
  localStorage.setItem(storageKey, JSON.stringify([{ id: "mine", label: "Sales", links: [ref("South", "South quote"), ref("South", "Review")] }]));
  await openSidebar({ statuses: { "South quote": "thinking" } });
  expect(container.querySelectorAll("[data-chat-section]")).toHaveLength(2);
  expect(chats(section("sales"))).toEqual(["South quote", "North quote", "Review"]);
  expect(section("sales").querySelector("[data-session-loading-indicator]")).not.toBeNull();
  expect(section("sales").querySelectorAll("[data-session-row-archive]")).toHaveLength(3);
  expect(section("legal").textContent).toBe("Legal");
  expect(section("legal").querySelectorAll("button:first-child svg")).toHaveLength(0);
  expect(container.textContent).not.toContain("Add chats");
  expect(chats(recents())).toEqual(["Budget", "North renewal", "Lunch"]);

  await click(row(section("sales"), "North quote").querySelector("[data-session-tab-id]")!);
  expect(calls.open.mock.calls).toEqual([["North", "North quote"]]);
  await click(row(section("sales"), "Review").querySelector("button")!);
  expect(calls.pane.mock.calls[0]?.slice(0, 2)).toEqual(["South", "South quote"]);
});

const fill = (field: HTMLInputElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
});

async function nameNewSection(name: string) {
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  const fields = Array.from(dialog.querySelectorAll("input"));
  expect(fields.map(field => field.placeholder)).toEqual(["Section name"]);
  expect(dialog.querySelectorAll('[role="checkbox"]')).toHaveLength(0);
  await fill(fields[0], name);
  await click(button("Create section", dialog));
}

test("each section is its own group with the same heading as Pinned, and nothing shows without one", async () => {
  useSessionManagementStore.setState({ pinnedIds: ["Budget"] });
  await openSidebar();
  const pinned = Array.from(container.querySelectorAll("[data-global-pinned-sessions] span")).find(item => item.textContent === "Pinned")!;
  const groups = Array.from(container.querySelectorAll("[data-chat-groups] [data-sidebar=group]:not(:empty)"));
  expect(groups.map(group => group.querySelector("button")?.textContent)).toEqual(["Sales", "Legal"]);
  for (const group of groups) {
    for (const name of pinned.classList) expect(group.querySelector("button")!.classList.contains(name)).toBe(true);
    expect(group.closest("[data-projects]")).toBeNull();
  }
  await act(async () => useSessionManagementStore.setState({ groupsByWorkspace: {} }));
  expect(container.querySelector("[data-chat-groups]")!.textContent).toBe("");
  await act(async () => { recents().querySelector("h2")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); });
  await click(button("New section"));
  await nameNewSection("Travel");
  expect(section("travel").textContent).toBe("Travel");
});

test("on desktop, right-clicking a section opens the system menu", async () => {
  localStorage.setItem(storageKey, JSON.stringify([{ id: "mine", label: "Travel", links: [] }]));
  const system = mock(async (_: Parameters<NonNullable<Platform["showContextMenu"]>>[0]) => "rename");
  await openSidebar({ showContextMenu: system });
  const target = section("travel").querySelector("button")!;
  await act(async () => { target.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 12, clientY: 34 })); });
  expect(system.mock.calls[0]?.[0]).toMatchObject({ point: { x: 12, y: 34 }, items: [
    { id: "new-section", label: "New section" }, { type: "separator" },
    { id: "rename", label: "Rename section" }, { id: "add-chats", label: "Add chats" }, { type: "separator" }, { id: "remove", label: "Remove section" },
  ] });
  expect(document.querySelectorAll('[role="menu"]')).toHaveLength(0);
  expect(document.querySelector<HTMLInputElement>('[role="dialog"] input')?.value).toBe("Travel");
});

test("New section asks only for a name and starts empty, ready for a drop", async () => {
  await openSidebar();
  await act(async () => { section("sales").querySelector("button")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); });
  await click(button("New section"));
  await nameNewSection("Travel");
  expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(0);
  expect(section("travel").textContent).toBe("Travel");
  await click(section("travel").querySelector("button")!);
  await drag(row(recents(), "Lunch"), section("travel"));
  expect(chats(section("travel"))).toEqual(["Lunch"]);
});

test("right-clicking a section renames, fills or removes it, with Undo", async () => {
  localStorage.setItem(storageKey, JSON.stringify([{ id: "mine", label: "Travel", links: [ref("home", "Lunch")] }]));
  await openSidebar();
  const open = async (key: string) => {
    const target = section(key).querySelector("button")!;
    await act(async () => { target.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); });
    return Array.from(document.querySelectorAll('[role="menuitem"]')).map(item => item.textContent);
  };
  expect(await open("travel")).toEqual(["New section", "Rename section", "Add chats", "Remove section"]);
  await click(button("Rename section"));
  const field = document.querySelector<HTMLInputElement>('[role="dialog"] input')!;
  expect(field.value).toBe("Travel");
  await fill(field, "Trips");
  await click(button("Save"));
  expect(chats(section("trips"))).toEqual(["Lunch"]);
  expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(0);

  await open("trips");
  await click(button("Add chats"));
  expect(document.querySelectorAll('[role="dialog"] [role="checkbox"]').length).toBeGreaterThan(0);
  await click(button("Cancel"));

  await open("trips");
  await click(button("Remove section"));
  expect(container.querySelectorAll('[data-chat-section="trips"]')).toHaveLength(0);
  expect(chats(recents())).toContain("Lunch");
  await click(button("Undo"));
  expect(chats(section("trips"))).toEqual(["Lunch"]);
  expect(await open("sales")).toEqual(["New section", "Edit section"]);
});

test("Add to section only lists existing sections", async () => {
  await openSidebar({ targets: [{ workspaceId: "home", sessionId: "Lunch" }] });
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).not.toContain("New section");
  await click(button("Legal", dialog));
  expect(links()).toEqual([ref("home", "Lunch")]);
});

test("a personal section prefers its first chat-only project over an unassigned chat", async () => {
  useSessionManagementStore.setState({ groupsByWorkspace: { ...initial,
    home: { groups: [{ id: "finance", label: "Finance" }], assignments: { Budget: "finance" } } } });
  localStorage.setItem(storageKey, JSON.stringify([{ id: "mine", label: "Travel", links: [ref("home", "Lunch"), ref("home", "Budget")] }]));
  await openSidebar();
  await click(button("New chat: Travel"));
  expect(calls.draft.mock.calls).toEqual([["home", "finance", "mine"]]);
});

test("section plus starts a chat in the first project or the default for an empty list", async () => {
  localStorage.setItem(storageKey, JSON.stringify([{ id: "mine", label: "Travel", links: [] },
    { id: "team", label: "Team", links: [ref("South", "South quote")] }]));
  await openSidebar();
  for (const label of ["Sales", "Legal", "Travel", "Team"]) await click(button(`New chat: ${label}`));
  expect(calls.draft.mock.calls).toEqual([["North", "sales", undefined], ["North", "legal", undefined],
    ["home", undefined, "mine"], ["South", undefined, "team"]]);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  const { linkCreatedChat } = await import("../src/react-app/domains/session/sidebar/chat-groups-section");
  await act(async () => linkCreatedChat(scope, "mine", "home", "Lunch"));
  expect(chats(section("travel"))).toEqual(["Lunch"]);
  expect(chats(recents())).not.toContain("Lunch");
});

test("dragging files a chat, moves it between sections and takes it out, with Undo", async () => {
  await openSidebar();
  expect(await drag(row(recents(), "Lunch"), section("sales"))).toBe(true);
  expect(chats(section("sales"))).toEqual(["North quote", "Lunch"]);
  expect(chats(recents())).not.toContain("Lunch");
  expect(links()).toEqual([ref("home", "Lunch")]);
  expect(document.body.textContent).not.toContain("Undo");
  expect(await drag(row(section("sales"), "Lunch"), section("sales"))).toBe(false);

  await drag(row(section("sales"), "Lunch"), section("legal"));
  expect([chats(section("sales")), chats(section("legal"))]).toEqual([["North quote"], ["Lunch"]]);
  await click(button("Undo"));
  expect([chats(section("sales")), chats(section("legal"))]).toEqual([["North quote", "Lunch"], []]);

  await drag(row(section("sales"), "Lunch"), recents());
  expect(chats(recents())).toContain("Lunch");
  expect(links()).toEqual([]);
  expect(await drag(row(recents(), "Lunch"), recents())).toBe(false);
});

test("a chat dropped on its own project's section joins that group, and leaving clears it until Undo", async () => {
  await openSidebar();
  await drag(row(recents(), "North renewal"), section("sales"));
  expect(assigned("North")).toEqual({ "North quote": "sales", "North renewal": "sales" });
  expect(links()).toEqual([]);

  await drag(row(section("sales"), "North quote"), section("legal"));
  expect(assigned("North")).toEqual({ "North quote": "legal", "North renewal": "sales" });
  await drag(row(section("legal"), "North quote"), recents());
  expect(assigned("North")).toEqual({ "North renewal": "sales" });
  expect(chats(recents())).toContain("North quote");
  await click(button("Undo"));
  expect(assigned("North")?.["North quote"]).toBe("legal");
});

test("selected chats move together", async () => {
  await openSidebar();
  await act(async () => useSessionSelectionStore.setState({
    selected: [{ workspaceId: "home", sessionId: "Lunch" }, { workspaceId: "South", sessionId: "South quote" }], anchor: null,
  }));
  await drag(row(recents(), "Lunch"), section("sales"));
  expect(chats(section("sales"))).toEqual(["South quote", "North quote", "Lunch"]);
  expect(assigned("South")).toEqual({ "South quote": "deals" });
  expect(useSessionSelectionStore.getState().selected).toEqual([]);
});

test("a collapsed section stays collapsed, says when a chat inside needs you, and opens on a drop", async () => {
  await openSidebar({ statuses: { "North quote": "waiting" } });
  expect(section("sales").querySelector("[data-section-attention]")).toBeNull();
  await click(section("sales").querySelector("button")!);
  expect(chats(section("sales"))).toEqual([]);
  expect(section("sales").querySelector("[data-section-attention]")?.getAttribute("aria-label")).toBe("Needs your action");
  expect(useSessionManagementStore.getState().collapsedSectionKeys).toEqual(["sales"]);
  await drag(row(recents(), "Lunch"), section("sales"));
  expect(chats(section("sales"))).toEqual(["North quote", "Lunch"]);
});

test("archived chats open from the Recent chats menu with search and restore", async () => {
  await openSidebar();
  expect(container.querySelector("[data-global-archived-sessions]")).toBeNull();
  await click(button("Recent chat options"));
  expect(document.querySelector('[role="menu"]')!.textContent).not.toContain("New section");
  await click(button("Archived chats"));
  const archive = container.querySelector("[data-archived-chats]")!;
  expect(chats(archive)).toEqual(["Old quote", "Older plan"]);
  expect(container.querySelector("[data-recent-chats]")).toBeNull();
  const search = archive.querySelector<HTMLInputElement>('input[type="search"]')!;
  const find = (value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(search, value);
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await find("older");
  expect(chats(archive)).toEqual(["Older plan"]);
  await find("north");
  expect(chats(archive)).toEqual(["Old quote", "Older plan"]);
  await find("nothing like this");
  expect(archive.querySelector('[role="status"]')).not.toBeNull();
  await find("");
  await click(row(archive, "Older plan").querySelector("[data-session-row-archive]")!);
  expect(calls.archive.mock.calls).toEqual([["Older plan", false, "North"]]);
  await click(button("Back to recent chats"));
  expect(chats(recents())).toContain("Budget");
});

test("Recent chats and Archived chats say when chats are loading or failed instead of empty", async () => {
  const inventory = [folder("home", [], true), folder("North", [])];
  await openSidebar({ inventory, history: "loading" });
  expect(recents().querySelector("[data-chat-history-loading]")).not.toBeNull();
  await click(button("Recent chat options"));
  await click(button("Archived chats"));
  const archive = () => container.querySelector("[data-archived-chats]")!;
  expect(archive().querySelector("[data-chat-history-loading]")).not.toBeNull();
  expect(archive().textContent).not.toContain("No archived chats");
  await act(async () => root?.unmount());
  container.remove();

  await openSidebar({ inventory, history: "failed" });
  expect(recents().querySelector("[data-chat-history-failed]")).not.toBeNull();
  await click(button("Recent chat options"));
  await click(button("Archived chats"));
  await click(button("Retry", archive()));
  expect(calls.retry).toHaveBeenCalledTimes(1);
});

test("Recent chats does not promise a first chat when every chat is in a section", async () => {
  await openSidebar({ inventory: [folder("home", [], true), folder("North", [chat("North quote", 2)])], history: "ready" });
  expect(chats(section("sales"))).toEqual(["North quote"]);
  expect(chats(recents())).toEqual([]);
  expect(recents().textContent).not.toContain("Your first chat will appear here");
});

test("a section keeps chats with the same id in different projects apart, and opens a side chat beside its parent", async () => {
  const inventory = ["North", "South"].map(name => folder(name, [
    chat("same", name === "North" ? 2 : 1, { title: name + " quote" }),
    chat("side", 0, { title: "Review", openworkSessionLink: { kind: "side", owned: true, parentID: "same" } }),
  ]));
  const saved = JSON.stringify([{ id: "mine", label: "Sales", links: [ref("South", "same"), ref("South", "side")] }]);
  localStorage.setItem(storageKey, saved);
  useSessionManagementStore.setState({ groupsByWorkspace: {
    North: { groups: [{ id: "sales", label: "Sales" }], assignments: { same: "sales" } },
    South: { groups: [{ id: "sales", label: "Sales" }], assignments: { same: "sales" } },
  } });
  await openSidebar({ inventory });
  expect(container.querySelectorAll("[data-chat-section]")).toHaveLength(1);
  const rows = Array.from(section("sales").querySelectorAll("[data-sidebar-session-id], [data-sidebar-side-chat-id]"));
  expect(rows).toHaveLength(3);
  for (const item of rows) await click(item.querySelector("[data-session-tab-id]") ?? item.querySelector("button")!);
  expect(calls.open.mock.calls).toEqual([["North", "same"], ["South", "same"]]);
  expect(calls.pane.mock.calls).toMatchObject([["South", "same", { id: "side", title: "Review" }]]);
  expect(localStorage.getItem(storageKey)).toBe(saved);
});

test("Remove from section takes a chat out of that section only", async () => {
  localStorage.setItem(storageKey, JSON.stringify([{ id: "mine", label: "Sales", links: [ref("home", "Lunch")] }, { id: "more", label: "Travel", links: [ref("home", "Lunch")] }]));
  await openSidebar();
  const target = row(section("sales"), "Lunch").querySelector("[data-session-tab-id]")!;
  await act(async () => { target.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); });
  await click(button("Remove from section"));
  expect([chats(section("sales")), chats(section("travel"))]).toEqual([["North quote"], ["Lunch"]]);
  expect(chats(recents())).not.toContain("Lunch");
});

async function openSectionRemoval() {
  const trigger = section("sales").querySelector("button")!;
  await act(async () => { trigger.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); });
  await click(button("Edit section"));
  await click(document.querySelector('[data-session-group-actions="sales"] button')!);
  await click(button("Delete project section"));
  const alerts = document.querySelectorAll<HTMLElement>('[role="dialog"]');
  return alerts[alerts.length - 1]!;
}

test("deleting a section with an unsent draft takes the user back to that draft", async () => {
  const { saveSessionDraft, clearSessionDraft } = await import("../src/react-app/domains/session/sync/draft-store");
  const { newSessionDraftSlot } = await import("../src/react-app/domains/session/chat/new-session-destination");
  const slot = newSessionDraftSlot({ workspaceId: "North", groupId: "sales" });
  saveSessionDraft(scope, "North", slot, { text: "Unfinished draft", mode: "prompt" });
  await openSidebar();
  try {
    const dialog = await openSectionRemoval();
    expect(dialog.textContent).toContain("Unfinished draft");
    expect(dialog.querySelector('[data-destination-group-id]')).toBeNull();
    await click(button("Unfinished draft, Draft", dialog));
    expect(calls.draft).toHaveBeenCalledWith("North", "sales");
    expect(assigned("North")?.["North quote"]).toBe("sales");
  } finally {
    await act(async () => { clearSessionDraft(scope, "North", slot); });
  }
});

test("section removal responds to drafts in the same workspace while the dialog is open", async () => {
  const { saveSessionDraft, clearSessionDraft } = await import("../src/react-app/domains/session/sync/draft-store");
  const { newSessionDraftSlot } = await import("../src/react-app/domains/session/chat/new-session-destination");
  const slot = newSessionDraftSlot({ workspaceId: "North", groupId: "sales" });
  saveSessionDraft(scope, "South", slot, { text: "Other workspace", mode: "prompt" });
  await openSidebar();
  try {
    const dialog = await openSectionRemoval();
    expect(dialog.querySelector("[data-destination-group-id]")).not.toBeNull();
    await act(async () => { saveSessionDraft(scope, "North", slot, { text: "Keep me", mode: "prompt" }); });
    expect(dialog.textContent).toContain("Keep me");
    expect(dialog.querySelector("[data-destination-group-id]")).toBeNull();
    await act(async () => { clearSessionDraft(scope, "North", slot); });
    await click(button("Confirm", dialog));
    expect(assigned("North")?.["North quote"]).toBeUndefined();
  } finally {
    await act(async () => {
      clearSessionDraft(scope, "South", slot);
      clearSessionDraft(scope, "North", slot);
    });
  }
});

const manageItems = () => Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'));
const openRowMenu = async (workspaceRelative: Element, id: string) => {
  const target = row(workspaceRelative, id).querySelector("button")!;
  await act(async () => { target.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); });
};
const chooseMenuItem = async (name: string) => {
  const item = manageItems().find((candidate) => candidate.textContent === name);
  if (!item) throw new Error("No menu item " + name);
  await act(async () => { item.focus(); item.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
};

test("a Recent chat from another project can move into a chat-only project", async () => {
  useSessionManagementStore.setState({ groupsByWorkspace: {
    ...initial, home: { groups: [{ id: "finance", label: "Finance" }], assignments: {} },
  } });
  const moved = mock(async (_session: unknown, _target: unknown) => {});
  await openSidebar({ onMoveSessionToProject: moved });
  await openRowMenu(recents(), "North renewal");
  expect(manageItems().map((item) => item.textContent)).toContain("Move to project");
  expect(manageItems().map((item) => item.textContent)).toContain("Move to project section");
  const trigger = manageItems().find((item) => item.textContent === "Move to project")!;
  await act(async () => { trigger.focus(); trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true })); });
  expect(manageItems().map((item) => item.textContent)).toEqual(expect.arrayContaining(["Finance", "South"]));
  await chooseMenuItem("Finance");
  expect(moved.mock.calls).toEqual([[{ workspaceId: "North", sessionId: "North renewal" },
    { workspaceId: "home", groupId: "finance", label: "Finance" }]]);
});

test("home chats list every project and folder in Move to project, and same-workspace moves still assign", async () => {
  useSessionManagementStore.setState({ groupsByWorkspace: {
    ...initial, home: { groups: [{ id: "finance", label: "Finance" }], assignments: {} },
  } });
  const moved = mock(async (_session: unknown, _target: unknown) => {});
  await openSidebar({ onMoveSessionToProject: moved });
  await openRowMenu(recents(), "Lunch");
  const trigger = manageItems().find((item) => item.textContent === "Move to project")!;
  await act(async () => { trigger.focus(); trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true })); });
  expect(manageItems().map((item) => item.textContent)).toEqual(expect.arrayContaining(["No project", "Finance", "North", "South"]));
  await chooseMenuItem("Finance");
  expect(moved.mock.calls).toHaveLength(0);
  expect(assigned("home")).toEqual({ Lunch: "finance" });
});

test("a Recent chat from a folder can move to another folder project", async () => {
  useSessionManagementStore.setState({ groupsByWorkspace: {
    ...initial, home: { groups: [], assignments: {} },
  } });
  const moved = mock(async (_session: unknown, _target: unknown) => {});
  await openSidebar({ onMoveSessionToProject: moved });
  await openRowMenu(recents(), "North renewal");
  const trigger = manageItems().find((item) => item.textContent === "Move to project")!;
  await act(async () => { trigger.focus(); trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true })); });
  expect(manageItems().map((item) => item.textContent)).not.toContain("North");
  await chooseMenuItem("South");
  expect(moved.mock.calls).toEqual([[{ workspaceId: "North", sessionId: "North renewal" },
    { workspaceId: "South", groupId: null, label: "South" }]]);
});

test("moving a chat to another project keeps its personal section link", async () => {
  localStorage.setItem(storageKey, JSON.stringify([{ id: "mine", label: "Travel", links: [ref("North", "North renewal")] }]));
  const { relinkMovedSession } = await import("../src/react-app/domains/session/sidebar/chat-groups-section");
  await act(async () => {
    relinkMovedSession(scope, { workspaceId: "North", sessionId: "North renewal" }, { workspaceId: "home", sessionId: "North renewal" });
  });
  expect(links()).toEqual([ref("home", "North renewal")]);
});
