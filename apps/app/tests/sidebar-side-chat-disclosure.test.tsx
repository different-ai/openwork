import { afterAll, beforeAll, expect, jest, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, useState } from "react";

import type { SidebarContextValue } from "../src/react-app/domains/session/sidebar/app-sidebar-provider";
import { sidebarRowPaddingInlineStart } from "../src/react-app/domains/session/sidebar/sidebar-lane-metrics";
import { sessionNumberShortcutTargetKey } from "../src/react-app/shell/session-number-shortcuts";

const ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined";
const actEnvironment = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
beforeAll(() => {
  if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", actEnvironment);
  if (ownsDom) await GlobalRegistrator.unregister();
});

const session = { id: "disclosure-parent", title: "Parent conversation" };
const children = [{ id: "child-a", title: "First child" }, { id: "child-b", title: "Second child" }];
const workspaceId = "fixture-workspace";
const noop = () => {};

const layouts = [
  { layout: "list", os: "macos", width: "2rem", shortcutWidth: "w-8" },
  { layout: "list", os: "windows", width: "2.75rem", shortcutWidth: "w-11" },
  { layout: "feed", os: "macos", width: "2rem", shortcutWidth: "w-8" },
  { layout: "feed", os: "windows", width: "2.75rem", shortcutWidth: "w-11" },
] as const;

function createSidebarContext(os: SidebarContextValue["sessionNumberShortcutOs"], open = noop) {
  return {
    selectedWorkspaceId: workspaceId,
    selectedSessionId: null,
    developerMode: false,
    newTaskDisabled: false,
    connectingWorkspaceId: null,
    workspaceConnectionStateById: {},
    onSelectWorkspace: noop,
    onOpenSession: open,
    onCreateTaskInWorkspace: noop,
    onCreateSplitTaskInWorkspace: noop,
    onOpenRenameWorkspace: noop,
    onRevealWorkspace: noop,
    onForgetWorkspace: noop,
    isSessionArchived: () => false,
    expandWorkspace: noop,
    toggleWorkspaceExpanded: noop,
    expandedWorkspaceIds: new Set<string>(),
    sessionNumberShortcutOs: os,
    sessionNumberShortcutByTarget: new Map<string, number>(),
  } satisfies SidebarContextValue;
}

test.each(["list", "feed"])("%s shows a failed chat until the next run", async (layout) => {
  const { createRoot } = await import("react-dom/client");
  const { SessionMenuItem } = await import("../src/react-app/domains/session/sidebar/app-sidebar");
  const { SidebarContext } = await import("../src/react-app/domains/session/sidebar/app-sidebar-provider");
  const { useSessionActivityStore, getSessionActivityStatusLabel } = await import("../src/react-app/domains/session/status/session-activity-store");
  const { createDefaultPlatform, PlatformProvider } = await import("../src/react-app/kernel/platform");
  const activity = useSessionActivityStore.getState();
  const context = createSidebarContext("macos");
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const platform = createDefaultPlatform();
  const render = () => act(async () => root.render(
    <PlatformProvider value={platform}>
      <SidebarContext.Provider value={{ ...context, sessionStatusById: useSessionActivityStore.getState().statusesByWorkspaceId[workspaceId] }}>
        <ul><SessionMenuItem session={session} workspaceId={workspaceId} workspaceName="Fixture"
          feedRow={layout === "feed" ? { subtitle: "Latest activity" } : undefined} /></ul>
      </SidebarContext.Provider>
    </PlatformProvider>,
  ));
  try {
    activity.setError(workspaceId, session.id);
    activity.setRunStatus(workspaceId, session.id, "idle");
    await render();
    const row = container.querySelector(`button[data-session-row-layout="${layout}"]`);
    expect(row?.querySelector("[data-session-error-indicator]")?.classList.contains("bg-destructive")).toBe(true);
    expect(row?.getAttribute("aria-label")).toContain(getSessionActivityStatusLabel("error"));
    for (const status of ["busy", "idle"]) {
      await act(async () => activity.setRunStatus(workspaceId, session.id, status));
      await render();
      expect(container.querySelector("[data-session-error-indicator]")).toBeNull();
      expect(row?.getAttribute("aria-label")).not.toContain(getSessionActivityStatusLabel("error"));
    }
  } finally {
    await act(async () => root.unmount());
    container.remove();
    useSessionActivityStore.setState(activity, true);
  }
});

test.each(layouts)("$layout ($os) keeps the side-chat count accessible and expansion independent of navigation", async ({ layout, os, width }) => {
  const { createRoot } = await import("react-dom/client");
  const { SessionMenuItem } = await import("../src/react-app/domains/session/sidebar/app-sidebar");
  const { SidebarContext } = await import("../src/react-app/domains/session/sidebar/app-sidebar-provider");
  const open = mock(noop);
  const bubbled = mock(noop);
  const toggle = mock((_workspaceId: string, _parentId: string) => {});
  const context = createSidebarContext(os, open);

  function Fixture() {
    const [expanded, setExpanded] = useState(false);
    return <SidebarContext.Provider value={{ ...context, sideChatDisclosure: {
      childrenOf: () => children,
      isExpanded: () => expanded,
      toggle: (workspace, parent) => { toggle(workspace, parent); setExpanded(!expanded); },
      openPanes: new Map(),
      onOpen: noop,
      onOpenAsMain: noop,
    } }}>
      <ul onClick={bubbled}>
        <SessionMenuItem session={session} workspaceId={workspaceId} workspaceName="Fixture"
          feedRow={layout === "feed" ? { subtitle: "Latest conversation activity" } : undefined} />
      </ul>
    </SidebarContext.Provider>;
  }

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    const { createDefaultPlatform, PlatformProvider } = await import("../src/react-app/kernel/platform");
    await act(async () => root.render(<PlatformProvider value={createDefaultPlatform()}><Fixture /></PlatformProvider>));
    const row = container.querySelector<HTMLButtonElement>(`button[data-session-row-layout="${layout}"]`);
    const button = container.querySelector<HTMLButtonElement>(`button[data-parent-side-chats-toggle="${session.id}"]`);
    if (!button || !row) throw new Error("Missing session row or disclosure button");
    expect(button.parentElement).toBe(row.parentElement);
    expect(button.parentElement?.classList.contains("relative")).toBe(true);
    expect(button.parentElement?.style.getPropertyValue("--session-metadata-width")).toBe(width);
    expect(button.textContent).toBe("");
    expect(row.querySelector("[data-session-title-slot]")?.textContent).toBe(session.title);
    expect(Boolean(row.querySelector("[data-session-feed-subtitle]"))).toBe(layout === "feed");
    expect(button.lastElementChild?.matches("svg.lucide-chevron-right[aria-hidden=true]")).toBe(true);
    expect(button.lastElementChild?.classList.contains("rtl:rotate-180")).toBe(true);
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(button.getAttribute("aria-label")).toBe("Show 2 side chats");
    expect(button.title).toBe("Show 2 side chats");

    await act(async () => button.click());
    expect(toggle).toHaveBeenCalledWith(workspaceId, session.id);
    expect(open).not.toHaveBeenCalled();
    expect(bubbled).not.toHaveBeenCalled();
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(button.getAttribute("aria-label")).toBe("Hide 2 side chats");
    expect(button.title).toBe("Hide 2 side chats");
    expect(button.lastElementChild?.classList.contains("rotate-90")).toBe(true);
    expect(button.lastElementChild?.classList.contains("rtl:rotate-180")).toBe(false);
    expect(container.querySelectorAll("[data-sidebar-side-chat-parent]")).toHaveLength(2);

    await act(async () => button.click());
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelectorAll("[data-sidebar-side-chat-parent]")).toHaveLength(0);
    expect(open).not.toHaveBeenCalled();
    await act(async () => row.click());
    expect(open).toHaveBeenCalledWith(workspaceId, session.id);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

test.each(["list", "feed"])("%s highlights only the selected chat or side chat", async layout => {
  const { createRoot } = await import("react-dom/client");
  const { SessionMenuItem } = await import("../src/react-app/domains/session/sidebar/app-sidebar");
  const { SidebarContext } = await import("../src/react-app/domains/session/sidebar/app-sidebar-provider");
  const { workbenchSessionKey } = await import("../src/react-app/domains/session/chat/workbench-store");
  const { createDefaultPlatform, PlatformProvider } = await import("../src/react-app/kernel/platform");
  const pane = { workspaceId, sessionId: children[0].id };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const platform = createDefaultPlatform();
  const highlighted = async (selectedSessionId: string, focused: boolean, expanded = true) => {
    await act(async () => root.render(<PlatformProvider value={platform}>
      <SidebarContext.Provider value={{ ...createSidebarContext("macos"), selectedSessionId, sideChatDisclosure: {
        childrenOf: () => children, isExpanded: () => expanded, toggle: noop,
        openPanes: new Map([[workbenchSessionKey(pane), pane]]), focusedPane: focused ? pane : undefined,
        onOpen: noop, onOpenAsMain: noop,
      } }}>
        <ul><SessionMenuItem session={session} workspaceId={workspaceId} workspaceName="Fixture"
          feedRow={layout === "feed" ? { subtitle: "Latest activity" } : undefined} /></ul>
      </SidebarContext.Provider>
    </PlatformProvider>));
    return [
      ...(container.querySelector("[data-session-row-layout]")?.hasAttribute("data-active") ? [session.id] : []),
      ...Array.from(container.querySelectorAll('[data-sidebar-side-chat-id]:has([aria-current="true"])'), row => row.getAttribute("data-sidebar-side-chat-id")),
    ];
  };
  try {
    expect(await highlighted(session.id, true)).toEqual([children[0].id]);
    expect(await highlighted(session.id, false)).toEqual([session.id]);
    expect(await highlighted(session.id, true, false)).toEqual([session.id]);
    expect(await highlighted(children[1].id, false)).toEqual([children[1].id]);
    expect(await highlighted("another-chat", false)).toEqual([]);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

test.each(layouts)("$layout ($os) preserves the baseline row with parentSideChats off", async ({ layout, os, shortcutWidth }) => {
  const { createRoot } = await import("react-dom/client");
  const { SessionMenuItem } = await import("../src/react-app/domains/session/sidebar/app-sidebar");
  const { SidebarContext } = await import("../src/react-app/domains/session/sidebar/app-sidebar-provider");
  const { createDefaultPlatform, PlatformProvider } = await import("../src/react-app/kernel/platform");
  const context = {
    ...createSidebarContext(os),
    sideChatDisclosure: undefined,
    onArchiveSession: noop,
    sessionNumberShortcutByTarget: new Map([[sessionNumberShortcutTargetKey(workspaceId, session.id), 1]]),
  } satisfies SidebarContextValue;
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(
      <PlatformProvider value={createDefaultPlatform()}>
        <SidebarContext.Provider value={context}>
          <ul>
            <SessionMenuItem session={session} workspaceId={workspaceId} workspaceName="Fixture"
              feedRow={layout === "feed" ? { subtitle: "Latest conversation activity" } : undefined} />
          </ul>
        </SidebarContext.Provider>
      </PlatformProvider>,
    ));
    const row = container.querySelector<HTMLButtonElement>(`button[data-session-row-layout="${layout}"]`);
    if (!row?.parentElement) throw new Error("Missing session row wrapper");
    expect(container.querySelector("[data-parent-side-chats-toggle]")).toBeNull();
    expect(row.parentElement.hasAttribute("style")).toBe(false);
    expect(row.parentElement.style.getPropertyValue("--session-metadata-width")).toBe("");
    expect(row.querySelector(".w-9")).toBeNull();
    const slot = row.querySelector('[data-session-action-slot="number-shortcut"]');
    expect(slot?.className).toBe(`grid h-[18px] shrink-0 items-center justify-items-end ${shortcutWidth}`);
    expect(slot?.querySelector("[data-session-shortcut-badge='1']")).not.toBeNull();
    if (layout === "feed") {
      const titleLine = row.querySelector("[data-session-title-slot]")?.parentElement;
      expect(titleLine?.className).toBe("flex h-[18px] min-w-0 items-center leading-[18px]");
      expect(slot?.parentElement?.hasAttribute("data-session-feed-subtitle")).toBe(true);
    }
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

test.each(["macos", "windows"] as const)("Recent chats (%s) keeps activity and disclosure while shortcuts cover the actions", async os => {
  const { createRoot } = await import("react-dom/client");
  const { SessionMenuItem } = await import("../src/react-app/domains/session/sidebar/app-sidebar");
  const { SidebarContext } = await import("../src/react-app/domains/session/sidebar/app-sidebar-provider");
  const { createDefaultPlatform, PlatformProvider } = await import("../src/react-app/kernel/platform");
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const platform = createDefaultPlatform();
  const render = (held: boolean) => act(async () => root.render(
    <PlatformProvider value={platform}>
      <SidebarContext.Provider value={{
        ...createSidebarContext(os), projects: true, parentSideChats: true, showSessionActions: true,
        onArchiveSession: noop, sessionStatusById: { [session.id]: "thinking" },
        sessionNumberShortcutByTarget: held ? new Map([[sessionNumberShortcutTargetKey(workspaceId, session.id), 2]]) : new Map(),
        sideChatDisclosure: { childrenOf: () => children, isExpanded: () => false, toggle: noop, openPanes: new Map(), onOpen: noop, onOpenAsMain: noop },
      }}>
        <ul><SessionMenuItem session={session} workspaceId={workspaceId} workspaceName="Fixture" feedRow={{ subtitle: "" }} /></ul>
      </SidebarContext.Provider>
    </PlatformProvider>,
  ));
  try {
    await render(false);
    const controls = () => ["session-loading-indicator", "parent-side-chats-toggle", "session-row-archive", "session-row-menu"]
      .map(name => container.querySelector(`[data-${name}]`));
    const original = controls();
    expect(original.every(Boolean)).toBe(true);
    await render(true);
    const badge = container.querySelector("[data-session-shortcut-badge]");
    expect(badge?.textContent).toBe(os === "macos" ? "⌘2" : "Ctrl+2");
    expect(badge?.closest("[data-session-tab-id]")).toBeNull();
    expect(controls().every((el, i) => el === original[i])).toBe(true);
    await render(false);
    expect(container.querySelector("[data-session-shortcut-badge]")).toBeNull();
    expect(controls().every((el, i) => el === original[i])).toBe(true);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

test.each([
  { os: "macos", shortcut: "⌘2" },
  { os: "windows", shortcut: "Ctrl+2" },
] as const)("Pinned ($os) preserves the busy glyph, shortcut badge, and top-level sibling rail", async ({ os, shortcut }) => {
  const { createRoot } = await import("react-dom/client");
  const { SessionMenuItem } = await import("../src/react-app/domains/session/sidebar/app-sidebar");
  const { SidebarContext } = await import("../src/react-app/domains/session/sidebar/app-sidebar-provider");
  const { SessionReorderList } = await import("../src/react-app/domains/session/sidebar/session-reorder");
  const { createDefaultPlatform, PlatformProvider } = await import("../src/react-app/kernel/platform");
  const sibling = { id: "pinned-leaf", title: "Next pinned conversation" };
  const orderIds = [session.id, sibling.id];
  const context = {
    ...createSidebarContext(os),
    sessionStatusById: { [session.id]: "responding" },
    sessionNumberShortcutByTarget: new Map([[sessionNumberShortcutTargetKey(workspaceId, session.id), 2]]),
  } satisfies SidebarContextValue;

  function Fixture({ enabled }: { enabled: boolean }) {
    const [expanded, setExpanded] = useState(false);
    return <SidebarContext.Provider value={{
      ...context,
      parentSideChats: enabled,
      sideChatDisclosure: enabled ? {
        childrenOf: (_, id) => id === session.id ? children.slice(0, 1) : [],
        isExpanded: (_, id) => id === session.id && expanded,
        toggle: () => setExpanded(value => !value),
        openPanes: new Map(),
        onOpen: noop,
        onOpenAsMain: noop,
      } : undefined,
    }}>
      <SessionReorderList sessionIds={orderIds} orderIds={orderIds} onReorder={noop}>
        <SessionMenuItem session={session} workspaceId={workspaceId} workspaceName="Fixture" isPinned draggable />
        <SessionMenuItem session={sibling} workspaceId={workspaceId} workspaceName="Fixture" isPinned draggable />
      </SessionReorderList>
    </SidebarContext.Provider>;
  }

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const platform = createDefaultPlatform();
  const render = (enabled: boolean) => act(async () => root.render(
    <PlatformProvider value={platform}><Fixture enabled={enabled} /></PlatformProvider>,
  ));
  try {
    await render(false);
    const parentItem = container.querySelector(`[data-sidebar-session-id="${session.id}"]`);
    const leafItem = container.querySelector(`[data-sidebar-session-id="${sibling.id}"]`);
    const row = parentItem?.querySelector<HTMLButtonElement>('button[data-session-row-layout="list"]');
    const leaf = leafItem?.querySelector<HTMLButtonElement>('button[data-session-row-layout="list"]');
    if (!row?.parentElement || !leaf || !parentItem || !leafItem) throw new Error("Missing pinned rows");
    const baseline = parentItem.outerHTML;
    const leafBaseline = leafItem.outerHTML;
    const rail = `${sidebarRowPaddingInlineStart(0)}px`;
    expect(row.style.paddingInlineStart).toBe(rail);
    expect(leaf.style.paddingInlineStart).toBe(rail);
    expect(parentItem.getAttribute("draggable")).toBe("true");
    expect(row.parentElement.hasAttribute("style")).toBe(false);
    expect(parentItem.querySelector("[data-parent-side-chats-toggle], .w-9")).toBeNull();

    await render(true);
    const busySlot = row.querySelector("[data-session-loading-indicator]")?.parentElement;
    const badge = row.querySelector("[data-session-shortcut-badge='2']");
    const button = parentItem.querySelector<HTMLButtonElement>("[data-parent-side-chats-toggle]");
    if (!button || !busySlot || !badge) throw new Error("Missing pinned disclosure, busy glyph, or shortcut badge");
    expect(row.firstElementChild).toBe(busySlot);
    expect(busySlot.className.split(" ")).toEqual(expect.arrayContaining(["size-4", "shrink-0"]));
    expect(badge.textContent).toBe(shortcut);
    expect(button.textContent).toBe("");
    expect(button.getAttribute("aria-label")).toBe("Show 1 side chat");
    expect(button.parentElement).toBe(row.parentElement);
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(leafItem.outerHTML).toBe(leafBaseline);

    await act(async () => button.click());
    const child = parentItem.nextElementSibling;
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(child?.getAttribute("data-sidebar-side-chat-parent")).toBe(session.id);
    expect(child?.nextElementSibling).toBe(leafItem);
    expect(row.style.paddingInlineStart).toBe(rail);
    expect(leaf.style.paddingInlineStart).toBe(rail);
    expect(leafItem.outerHTML).toBe(leafBaseline);

    await render(false);
    expect(parentItem.outerHTML).toBe(baseline);
    expect(leafItem.outerHTML).toBe(leafBaseline);
    expect(parentItem.nextElementSibling).toBe(leafItem);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

test("sidebar intent waits for dwell, skips scrolling and selection, and hands a single pressed read to the click", async () => {
  const { createRoot } = await import("react-dom/client");
  const { SessionMenuItem } = await import("../src/react-app/domains/session/sidebar/app-sidebar");
  const { SidebarContext } = await import("../src/react-app/domains/session/sidebar/app-sidebar-provider");
  const { createSessionPrefetchIntent } = await import("../src/react-app/domains/session/surface/session-history");
  const { createDefaultPlatform, PlatformProvider } = await import("../src/react-app/kernel/platform");
  const cancel = mock(noop);
  const request = mock(() => cancel);
  const open = mock(noop);
  const scope = createSessionPrefetchIntent();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const context = { ...createSidebarContext("macos", open), prefetchIntent: scope, onPrefetchSession: request };
  jest.useFakeTimers();
  try {
    await act(async () => root.render(
      <PlatformProvider value={createDefaultPlatform()}>
        <SidebarContext.Provider value={context}>
          <ul onScrollCapture={scope.scroll}>
            <SessionMenuItem session={session} workspaceId={workspaceId} workspaceName="Fixture" />
          </ul>
        </SidebarContext.Provider>
      </PlatformProvider>
    ));
    const row = container.querySelector<HTMLButtonElement>("button[data-session-tab-id]");
    if (!row) throw new Error("Missing sidebar row");
    const fire = (type: string, init: PointerEventInit = {}) => {
      row.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: "mouse", isPrimary: true, button: 0, ...init }));
    };
    const pointer = (type: string, init?: PointerEventInit) => act(async () => { fire(type, init); });
    const advance = (ms: number) => act(async () => { jest.advanceTimersByTime(ms); });
    await pointer("pointerover");
    await advance(64);
    expect(request).not.toHaveBeenCalled();
    await advance(1);
    expect(request).toHaveBeenCalledTimes(1);
    await pointer("pointerdown");
    expect(request).toHaveBeenCalledTimes(1);
    await pointer("pointercancel");
    expect(cancel).toHaveBeenCalledTimes(1);
    await pointer("pointerout");
    for (const init of [{ shiftKey: true }, { metaKey: true }, { ctrlKey: true }, { altKey: true }, { button: 2 }, { isPrimary: false }, { pointerType: "touch" }]) {
      await pointer("pointerdown", init);
    }
    await pointer("pointerover", { buttons: 1 });
    await advance(100);
    await pointer("pointerout");
    expect(request).toHaveBeenCalledTimes(1);

    const scroll = () => act(async () => { container.querySelector("ul")?.dispatchEvent(new Event("scroll")); });
    for (let i = 0; i < 4; i++) {
      await pointer("pointerover");
      await scroll();
      await advance(50);
      await pointer("pointerout");
    }
    await advance(200);
    expect(request).toHaveBeenCalledTimes(1);

    await scroll();
    await act(async () => { fire("pointerover"); fire("pointerdown"); });
    expect(request).toHaveBeenCalledTimes(2);
    expect(cancel).toHaveBeenCalledTimes(1);
    await act(async () => row.click());
    await pointer("pointerout");
    await advance(250);
    expect(request).toHaveBeenCalledTimes(2);
    expect(open).toHaveBeenCalledWith(workspaceId, session.id);
    expect(cancel).toHaveBeenCalledTimes(1);

    const matches = row.matches.bind(row);
    row.matches = (selector) => selector === ":focus-visible" || matches(selector);
    await act(async () => row.focus());
    await advance(64);
    expect(request).toHaveBeenCalledTimes(2);
    await advance(1);
    expect(request).toHaveBeenCalledTimes(3);
    await act(async () => row.blur());
    expect(cancel).toHaveBeenCalledTimes(2);

    await scroll();
    await pointer("pointerover");
    for (let i = 0; i < 4; i++) {
      await advance(80);
      await scroll();
    }
    await advance(99);
    expect(request).toHaveBeenCalledTimes(3);
    await advance(1);
    expect(request).toHaveBeenCalledTimes(4);
    await scroll();
    expect(cancel).toHaveBeenCalledTimes(3);
    await advance(450);
    expect(request).toHaveBeenCalledTimes(4);
    await pointer("pointerout");

    await scroll();
    await act(async () => row.focus());
    await advance(100);
    expect(request).toHaveBeenCalledTimes(5);
    await act(async () => row.blur());
    expect(cancel).toHaveBeenCalledTimes(4);
  } finally {
    await act(async () => root.unmount());
    jest.useRealTimers();
    container.remove();
  }
});

test("a matched section opens each chat in its own project and a linked side chat in its original pane", async () => {
  const { createRoot } = await import("react-dom/client");
  const { SidebarContext } = await import("../src/react-app/domains/session/sidebar/app-sidebar-provider");
  const { SidebarProvider } = await import("../src/components/ui/sidebar");
  const { ChatGroupsSection, useChatSections } = await import("../src/react-app/domains/session/sidebar/chat-groups-section");
  const { buildParentSideChatIndex } = await import("../src/react-app/domains/session/sidebar/parent-side-chats");
  const { sessionSelectionKey } = await import("../src/react-app/domains/session/sidebar/session-selection-store");
  const inventory = ["North", "South"].map(name => ({
    workspace: { id: name, name, path: "/" + name, workspaceType: "local" as const, preset: "starter" },
    sessions: [
      { id: "same", title: name + " quote" },
      { id: "side", title: "Review", openworkSessionLink: { kind: "side" as const, owned: true, parentID: "same" } },
    ],
    status: "ready" as const,
  }));
  const groups = Object.fromEntries(inventory.map(({ workspace }) => [workspace.id, {
    groups: [{ id: "sales", label: "Sales" }], assignments: { same: "sales" },
  }]));
  const controls = { scope: "sidebar-test", targets: null, select: noop };
  const key = "openwork.chat-groups.v1:" + controls.scope;
  const links = ["same", "side"].map(sessionId => sessionSelectionKey({ workspaceId: "South", sessionId }));
  const saved = JSON.stringify([{ id: "mine", label: "Sales", links }]);
  localStorage.setItem(key, saved);
  const open = mock(noop);
  const pane = mock(noop);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  function Sections() {
    const index = useChatSections(controls.scope, inventory, groups, undefined, buildParentSideChatIndex(inventory, { groups }));
    return <ChatGroupsSection controls={controls} index={index} editor={null} setEditor={noop} renderActions={() => null} />;
  }
  try {
    await act(async () => root.render(<SidebarContext.Provider value={{
      ...createSidebarContext("macos", open), projects: true, sideChatDisclosure: {
        childrenOf: () => [], isExpanded: () => false, toggle: noop, openPanes: new Map(), onOpen: pane, onOpenAsMain: noop,
      },
    }}><SidebarProvider><Sections /></SidebarProvider></SidebarContext.Provider>));
    const labels = [...container.querySelectorAll("button")].filter(button => button.textContent === "Sales");
    expect(labels).toHaveLength(1);
    await act(async () => labels[0]?.click());
    const chats = [...container.querySelectorAll("button[title]")].filter(button => button.title.includes(" · "));
    expect(chats.map(button => button.textContent)).toEqual(["North quoteNorth", "South quoteSouth", "ReviewSouth"]);
    for (const button of chats) await act(async () => button.click());
    expect(open.mock.calls).toEqual([["North", "same"], ["South", "same"]]);
    expect(pane.mock.calls).toEqual([["South", "same", { id: "side", title: "Review" }]]);
    expect(localStorage.getItem(key)).toBe(saved);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    localStorage.removeItem(key);
  }
});
