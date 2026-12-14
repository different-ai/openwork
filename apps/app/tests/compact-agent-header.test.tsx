import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { personalAgentDetailSchema } from "@openwork/types/den/personal-agents";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, useState } from "react";
import { MemoryRouter } from "react-router";

import type { AgentsRuntime } from "../src/react-app/domains/agents/agents-runtime";
import type { SessionPageProps } from "../src/react-app/domains/session/chat/session-page";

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

const workspace = { id: "workspace", name: "Sam’s workspace", path: "/fixture/workspace", preset: "starter", workspaceType: "local" } satisfies SessionPageProps["workspaces"][number];
const agentSession = { id: "agent-chat", title: "Agent conversation" };
const ordinarySession = { id: "ordinary-chat", title: "Weekly notes" };
const noop = () => {};

function sessionPageProps(sessionId: string): SessionPageProps {
  return {
    selectedSessionId: sessionId,
    selectedWorkspaceId: workspace.id,
    selectedWorkspaceDisplay: workspace,
    selectedWorkspaceRoot: workspace.path,
    runtimeWorkspaceId: null,
    workspaces: [workspace],
    clientConnected: true,
    openworkServerStatus: "connected",
    openworkServerClient: null,
    developerMode: false,
    headerStatus: "",
    busyHint: null,
    startupPhase: "ready",
    providerConnectedIds: [],
    mcpConnectedCount: 0,
    todos: [],
    sessionLoadingById: () => false,
    runtimeSessionStatusById: {},
    sessionNumberShortcuts: { modifierHeld: false, os: "macos", targets: [] },
    onSendFeedback: noop,
    onOpenSettings: noop,
    onOpenExtensions: noop,
    sidebar: {
      selectedWorkspaceId: workspace.id,
      selectedSessionId: sessionId,
      workspaceSessionGroups: [{ workspace, sessions: [agentSession, ordinarySession], status: "ready" }],
      developerMode: false,
      sessionStatusById: {},
      connectingWorkspaceId: null,
      workspaceConnectionStateById: {},
      newTaskDisabled: false,
      sidebarHydratedFromCache: true,
      startupPhase: "ready",
      onSelectWorkspace: noop,
      onOpenSession: noop,
      onCreateTaskInWorkspace: noop,
      onCreateSplitTaskInWorkspace: noop,
      onOpenRenameWorkspace: noop,
      onRevealWorkspace: noop,
      onRetryWorkspace: noop,
      onForgetWorkspace: noop,
      onOpenCreateWorkspace: noop,
    },
  };
}

test("Sam can open an agent’s details from the compact chat header without replacing the ordinary chat breadcrumb", async () => {
  const { createRoot } = await import("react-dom/client");
  const { createDenClient } = await import("../src/app/lib/den");
  const { useAgentChatStore } = await import("../src/react-app/domains/agents/agent-chat-store");
  const { usePersonalAgentSessionExtensions } = await import("../src/react-app/domains/agents/agents-extension");
  const { PersonalAgentsProvider } = await import("../src/react-app/domains/agents/agents-runtime");
  const { agentToolsKey } = await import("../src/react-app/domains/agents/use-agent-permissions");
  const { agentListKey } = await import("../src/react-app/domains/agents/use-agents");
  const { DesktopConfigProvider } = await import("../src/react-app/domains/cloud/desktop-config-provider");
  const { SessionPage } = await import("../src/react-app/domains/session/chat/session-page");
  const { DenAuthContext } = await import("../src/react-app/kernel/den-auth-context");
  const { createDefaultPlatform, PlatformProvider } = await import("../src/react-app/kernel/platform");
  const { SessionExtensionsProvider } = await import("../src/react-app/kernel/session-extensions");
  const { BootStateProvider } = await import("../src/react-app/shell/boot-state");
  const { ShellConfigProvider } = await import("../src/react-app/shell/shell-config");

  const timestamp = "2026-11-26T12:00:00.000Z";
  const detail = personalAgentDetailSchema.parse({
    agent: { id: "agent", organizationId: "org", ownerMemberId: "sam", name: "Inbox helper", state: "active", currentRevisionId: "revision", createdAt: timestamp, updatedAt: timestamp, archivedAt: null },
    revision: { id: "revision", agentId: "agent", version: 1, brief: "Triage messages", toolPolicy: { tools: {}, connections: {} }, defaultExecutionTarget: "cloud", monthlyBudgetMicros: null, digest: "0123456789abcdef", createdAt: timestamp },
    routineCount: 1,
    routines: [{ id: "routine", name: "Check messages", state: "active", schedule: { kind: "daily", timezone: "UTC", hour: 9, minute: 0 }, nextDueAt: null, latestRun: null }],
  });
  const baseUrl = "https://den.example.test";
  const runtime: AgentsRuntime = {
    denBaseUrl: baseUrl, organizationId: "org", principal: "sam", workspaceId: workspace.id,
    selectedSessionId: agentSession.id,
    client: {
      ...createDenClient({ baseUrl }),
      listPersonalAgents: async () => ({ items: [detail], nextCursor: null }),
      getPersonalAgentTools: async () => ({ connections: [] }),
      getPersonalAgentMemory: async () => ({ notes: "", version: 0, updatedAt: null, updatedBy: null, canEdit: true, routines: [] }),
    },
    createSession: async () => null, openSession: noop, sessionState: async () => "open", renameSession: noop,
  };
  const cache = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity, retry: false } } });
  cache.setQueryData(agentListKey(runtime), [detail]);
  cache.setQueryData(agentToolsKey(runtime, detail.agent.id), { connections: [] });
  const originalElectron = Object.getOwnPropertyDescriptor(window, "__OPENWORK_ELECTRON__");
  Object.defineProperty(window, "__OPENWORK_ELECTRON__", { value: {}, configurable: true });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const platform = createDefaultPlatform();
  const originalChatState = useAgentChatStore.getState();

  function Chat({ runtime }: { runtime: AgentsRuntime & { selectedSessionId: string } }) {
    const extensions = usePersonalAgentSessionExtensions(runtime, "enabled", () => null);
    return <SessionExtensionsProvider value={extensions}><SessionPage {...sessionPageProps(runtime.selectedSessionId)} /></SessionExtensionsProvider>;
  }

  const render = (sessionId: string) => act(async () => {
    const activeRuntime = { ...runtime, selectedSessionId: sessionId };
    root.render(
      <QueryClientProvider client={cache}>
        <BootStateProvider>
          <ShellConfigProvider>
            <PlatformProvider value={platform}>
              <DenAuthContext.Provider value={{ status: "checking", isSignedIn: false, user: null, verifiedIdentity: null, error: null, refresh: async () => {} }}>
                <DesktopConfigProvider>
                  <MemoryRouter>
                    <PersonalAgentsProvider value={activeRuntime}>
                      <Chat runtime={activeRuntime} />
                    </PersonalAgentsProvider>
                  </MemoryRouter>
                </DesktopConfigProvider>
              </DenAuthContext.Provider>
            </PlatformProvider>
          </ShellConfigProvider>
        </BootStateProvider>
      </QueryClientProvider>,
    );
  });

  const panel = () => container.querySelector('[data-agent-panel="agent"]');
  try {
    useAgentChatStore.getState().open({ ...runtime, sessionId: agentSession.id, agentId: detail.agent.id });
    await render(ordinarySession.id);
    const breadcrumb = container.querySelector('[data-session-header] nav[aria-label="Breadcrumb"]');
    expect(breadcrumb?.textContent).toContain(workspace.name);
    expect(breadcrumb?.querySelector("[data-session-header-title]")?.textContent).toBe(ordinarySession.title);
    expect(container.querySelector("[data-session-header] [data-agent-header]")).toBeNull();
    expect(panel()).toBeNull();

    await render(agentSession.id);
    const trigger = container.querySelector<HTMLButtonElement>('[data-session-header] button[aria-label="Open Inbox helper"]');
    expect(trigger?.dataset.agentHeader).toBe(detail.agent.id);
    expect(trigger?.getAttribute("aria-expanded")).toBe("false");
    const agentBreadcrumb = trigger?.closest("nav");
    expect(agentBreadcrumb?.textContent).toContain("Agents");
    expect(agentBreadcrumb?.querySelector('[role="img"][aria-label="Runs in OpenWork Cloud"] svg.lucide-cloud')).not.toBeNull();
    expect(container.querySelector("[data-session-header] [data-agent-can-use]")).toBeNull();
    expect(panel()).toBeNull();
    await act(async () => trigger?.click());
    expect(trigger?.getAttribute("aria-expanded")).toBe("true");
    expect(panel()?.getAttribute("aria-label")).toBe("Inbox helper");
    expect(panel()?.id).toBe(trigger?.getAttribute("aria-controls"));
    expect(panel()?.textContent).toContain("Check messages");
    await act(async () => trigger?.click());
    expect(trigger?.getAttribute("aria-expanded")).toBe("false");
    expect(panel()).toBeNull();
  } finally {
    await act(async () => root.unmount());
    cache.clear();
    container.remove();
    useAgentChatStore.setState(originalChatState, true);
    if (originalElectron) Object.defineProperty(window, "__OPENWORK_ELECTRON__", originalElectron);
    else Reflect.deleteProperty(window, "__OPENWORK_ELECTRON__");
  }
});

test.each([
  { sideChatActions: false, parentSideChats: false },
  { sideChatActions: true, parentSideChats: false },
  { sideChatActions: false, parentSideChats: true },
  { sideChatActions: true, parentSideChats: true },
  { sideChatActions: true, parentSideChats: true, singleSlot: true },
])("side pane actions and ownership are independent: $sideChatActions / $parentSideChats", async ({ sideChatActions, parentSideChats, singleSlot }) => {
  const { mock, spyOn } = await import("bun:test");
  const { createRoot } = await import("react-dom/client");
  const { createOpenworkServerClient } = await import("../src/app/lib/openwork-server");
  const { createDefaultPlatform, PlatformProvider } = await import("../src/react-app/kernel/platform");
  const { DenAuthContext } = await import("../src/react-app/kernel/den-auth-context");
  const { DesktopConfigProvider } = await import("../src/react-app/domains/cloud/desktop-config-provider");
  const { ShellConfigProvider } = await import("../src/react-app/shell/shell-config");
  const { BootStateProvider } = await import("../src/react-app/shell/boot-state");
  const { SessionPage } = await import("../src/react-app/domains/session/chat/session-page");
  const { useWorkbenchStore, workbenchSessionKey } = await import("../src/react-app/domains/session/chat/workbench-store");
  const { useSessionManagementStore } = await import("../src/react-app/domains/session/sidebar/session-management-store");
  const { requestSessionDialog } = await import("../src/react-app/shell/session-actions-bus");
  const { useShellShortcuts } = await import("../src/react-app/shell/use-shell-shortcuts");
  const { toggleWorkbenchArchive } = await import("../src/react-app/domains/session/chat/workbench-archive-shortcut");
  const { sideChatCreationDisabledReason } = await import("../src/react-app/domains/session/chat/side-chat-creation");
  const { CommandPalette } = await import("../src/react-app/shell/command-palette");
  const main = { workspaceId: workspace.id, sessionId: "primary-fixture", title: "Weekly notes" };
  const side = { workspaceId: workspace.id, sessionId: "side-fixture", title: "Side research" };
  const draft = { workspaceId: workspace.id, sessionId: "draft-fixture", draftDestination: { workspaceId: workspace.id, parent: main } };
  const other = { workspaceId: workspace.id, sessionId: "other-side", title: "Side notes" };
  const inventory = [{ workspace, status: "ready" as const, sessions: [
    { id: main.sessionId, title: main.title },
    ...[side, other].map(tab => ({ id: tab.sessionId, title: tab.title, openworkSessionLink: { kind: "side" as const, parentID: main.sessionId, owned: true as const } })),
  ] }];
  const { buildParentSideChatIndex } = await import("../src/react-app/domains/session/sidebar/parent-side-chats");
  const createSide = mock(() => {});
  const returnToParent = mock(() => {});
  const tabs = [main, side];
  const originalWorkbench = useWorkbenchStore.getState();
  const originalManagement = useSessionManagementStore.getState();
  const cache = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const archive = mock((_sessionId: string, _archived: boolean, _workspaceId: string) => {});
  const remove = mock((_sessionId: string, _workspaceId: string) => {});
  const rename = mock((_sessionId: string, _title: string, _workspaceId: string) => {});
  const promote = mock((workspaceId: string, sessionId: string) => useSessionManagementStore.getState().promoteSideChat(workspaceId, sessionId));
  const client = createOpenworkServerClient({ baseUrl: "http://localhost:7", token: "fixture" });
  const initial = sessionPageProps(main.sessionId);
  const surface = { draftScope: "fixture", workspaceRoot: workspace.path } as NonNullable<SessionPageProps["surface"]>;

  function Chat() {
    const [selected, setSelected] = useState(main.sessionId);
    const promoted = useSessionManagementStore(state => state.promotedSideChatIdsByWorkspace);
    const index = buildParentSideChatIndex(inventory, { promoted });
    const { commandPaletteOpen, setCommandPaletteOpen } = useShellShortcuts({ onToggleArchiveSession: () => toggleWorkbenchArchive({
      sideChatActions, main, toggleMain: () => archive(main.sessionId, true, workspace.id),
      archivedInWorkspace: (_workspaceId, id) => id === side.sessionId ? false : undefined, archiveSide: archive,
    }) });
    const currentSession = { workspaceId: workspace.id, sessionId: selected };
    const newSplitDisabledReason = parentSideChats ? sideChatCreationDisabledReason({
      parentSideChatsEnabled: true, engineRoutingReady: true, supportsOwnedSideChats: true,
      parentIsOwnedSideChat: index.keys.has(workbenchSessionKey(currentSession)),
    }) : undefined;
    return <><SessionPage {...initial} selectedSessionId={selected} sideChatActionsEnabled={sideChatActions} parentSideChatIndex={parentSideChats ? index : undefined} singleSlotSidePaneEnabled={singleSlot} runtimeWorkspaceId={workspace.id} opencodeBaseUrl="http://localhost:7/opencode2"
      openworkServerToken="fixture" openworkServerClient={client} surface={surface}
      currentSessionArchive={{ archived: false, toggle: () => archive(main.sessionId, true, workspace.id) }}
      onStartSideChatWithQuote={noop}
      onArchiveSession={archive} onDeleteSession={remove} onRenameSession={rename} onPromoteSideChat={promote} onReturnSideChatToParent={returnToParent}
      resolvePaneRuntime={pane => ({ status: "unavailable", workspaceId: pane.workspaceId, workspaceTitle: workspace.name, message: "Fixture pane" })}
      sidebar={{ ...initial.sidebar, selectedSessionId: selected, workspaceSessionGroups: inventory, onCreateSplitTaskInWorkspace: createSide, onOpenSession: (_workspace, id) => setSelected(id) }} />
      {singleSlot ? <CommandPalette open={commandPaletteOpen} onClose={() => setCommandPaletteOpen(false)}
        currentSession={currentSession} newSplitDisabledReason={newSplitDisabledReason} onCreateNewSplitSession={createSide}
        developerMode={false} sessions={[]} onOpenSession={noop} onCreateNewSession={noop} onOpenSettings={noop} onOpenExtensions={noop} /> : null}
    </>;
  }
  const platform = { ...createDefaultPlatform(), os: "macos" as const };
  const click = async (selector: string, name?: string, key?: string, altKey = false) => {
    const element = [...document.querySelectorAll<HTMLElement>(selector)].find(node => !name || (node.getAttribute("aria-label") ?? node.textContent ?? "").includes(name));
    if (!element) throw new Error(`Missing ${selector}: ${name}`);
    await act(async () => {
      if (key) { element.focus(); element.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); }
      else if (altKey) element.dispatchEvent(new MouseEvent("click", { bubbles: true, altKey }));
      else element.click();
    });
  };
  const pressArchive = () => act(async () => {
    document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "E", metaKey: true, shiftKey: true, bubbles: true, cancelable: true }));
  });
  try {
    useWorkbenchStore.setState({ primary: main, tabs, sideChats: { [workbenchSessionKey(main)]: [side] }, secondary: side, focusedPane: "primary" });
    useSessionManagementStore.setState({ promotedSideChatIdsByWorkspace: {}, groupsByWorkspace: { [workspace.id]: { groups: [{ id: "review", label: "Review group" }], assignments: {} } } });
    const sessionSurface = await import("../src/react-app/domains/session/surface/session-surface");
    const fixtureFetch = spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({}));
    const surfaceSpy = spyOn(sessionSurface, "SessionSurface").mockImplementation(() => <div data-fixture-conversation />);
    const selectionSideChat = await import("../src/react-app/domains/session/links/selection-side-chat");
    const selectionSpy = spyOn(selectionSideChat, "SelectionSideChat").mockImplementation(() => <div data-fixture-selection-side-chat />);
    try {
      await act(async () => root.render(<QueryClientProvider client={cache}><BootStateProvider><ShellConfigProvider>
        <PlatformProvider value={platform}><DenAuthContext.Provider value={{ status: "checking", isSignedIn: false, user: null, verifiedIdentity: null, error: null, refresh: async () => {} }}>
          <DesktopConfigProvider><MemoryRouter><Chat /></MemoryRouter></DesktopConfigProvider>
        </DenAuthContext.Provider></PlatformProvider>
      </ShellConfigProvider></BootStateProvider></QueryClientProvider>));
      const sideButtons = '[data-workbench-pane-header="secondary"] button';
      const sideMenu = '[aria-label="Side research: Session menu"]';
      expect(Boolean(document.querySelector(sideMenu))).toBe(sideChatActions || parentSideChats);
      expect(Boolean(document.querySelector('[aria-label="Show only the main chat"]'))).toBe(sideChatActions);
      expect(Boolean(document.querySelector('[data-start-side-chat-button]'))).toBe(parentSideChats || sideChatActions);
      if (parentSideChats || sideChatActions) {
        await click('[data-start-side-chat-button]', undefined, undefined, true);
        expect(createSide).toHaveBeenCalledWith(workspace.id, true);
      }
      if (parentSideChats) {
        const toggle = '[data-parent-side-chats-toggle="primary-fixture"]';
        const child = '[data-sidebar-side-chat-id="other-side"] button';
        expect(document.querySelector(toggle)?.getAttribute("aria-expanded")).toBe("true");
        await click(toggle);
        expect(document.querySelector(child)).toBeNull();
        await click(toggle);
        await click(child, other.title);
        const panes = () => useWorkbenchStore.getState().sideChats[workbenchSessionKey(main)]?.map(tab => tab.sessionId);
        expect(panes()).toEqual(singleSlot ? [other.sessionId] : [side.sessionId, other.sessionId]);
        if (singleSlot) {
          await click('[data-sidebar-side-chat-id="side-fixture"] button', side.title, undefined, true);
          expect(panes()).toEqual([other.sessionId, side.sessionId]);
        }
        await act(async () => {
          const store = useWorkbenchStore.getState();
          store.removeSideChat(other);
          store.setSideChat(main, side);
        });
      }
      if (sideChatActions) {
        await click(sideButtons, "Side research: Session menu");
        await click("[role=menuitem]", "Rename");
        expect(document.querySelector('[role=dialog] input')?.getAttribute("value")).toBe(side.title);
        await click('[role=dialog] button', "Cancel");
        await click(sideButtons, "Archive session");
        expect(archive.mock.calls).toEqual([[side.sessionId, true, workspace.id]]);
      } else {
        expect(document.querySelector('[data-workbench-pane-header="secondary"] [aria-label="Archive session"]')).toBeNull();
      }
      await act(async () => document.querySelector<HTMLElement>(sideButtons)?.focus());
      await pressArchive();
      expect(archive.mock.calls.at(-1)).toEqual([sideChatActions ? side.sessionId : main.sessionId, true, workspace.id]);
      if (!parentSideChats) {
        expect(document.querySelector('[data-workbench-pane-header="secondary"] [aria-label="Open as main chat"]')).not.toBeNull();
        return;
      }
      expect(document.querySelector('[data-fixture-selection-side-chat]')).not.toBeNull();
      const parentToggle = '[data-parent-side-chats-toggle="primary-fixture"]';
      await click(parentToggle);
      expect(document.querySelector(parentToggle)?.getAttribute("aria-expanded")).toBe("false");
      await click(sideButtons, "Open full screen");
      expect(promote).not.toHaveBeenCalled();
      expect(document.querySelector('[data-start-side-chat-button]')).toBeNull();
      expect(document.querySelector('[data-fixture-selection-side-chat]')).toBeNull();
      if (singleSlot) {
        const isMac = /Mac/i.test(navigator.platform);
        const togglePalette = () => act(async () => window.dispatchEvent(new KeyboardEvent("keydown", {
          key: "k", metaKey: isMac, ctrlKey: !isMac, bubbles: true, cancelable: true,
        })));
        await togglePalette();
        const action = '[data-command-palette-item="new-split"]';
        expect(document.querySelector(action)?.getAttribute("aria-disabled")).toBe("true");
        expect(document.querySelector(action)?.textContent).toContain("Start a side chat from a top-level chat instead.");
        const before = createSide.mock.calls.length;
        await click(action);
        expect(createSide).toHaveBeenCalledTimes(before);
        await togglePalette();
      }
      expect(document.querySelector('[data-testid="sidebar-session-side-fixture"]')).toBeNull();
      expect(document.querySelector(parentToggle)?.getAttribute("aria-expanded")).toBe("true");
      expect(document.querySelector('[data-sidebar-side-chat-id="side-fixture"] [aria-current="true"]')).not.toBeNull();
      await click('[data-sidebar-side-chat-id="side-fixture"] button', side.title);
      expect(useWorkbenchStore.getState().primary?.sessionId).toBe(main.sessionId);
      expect(useWorkbenchStore.getState().secondary?.sessionId).toBe(side.sessionId);
      if (!sideChatActions) {
        await click(sideButtons, "Side research: Session menu");
        expect(document.querySelector('[role=menuitem]')?.textContent).toContain("Make top-level chat");
        await click('[role=menuitem]', "Make top-level chat", "Escape");
      }

      await act(async () => requestSessionDialog({ action: "delete", target: main }));
      const dialog = () => document.querySelector('[role=alertdialog]');
      expect(dialog()?.textContent).toContain("active side chats");
      expect(dialog()?.textContent).toContain("Archive instead");
      expect(dialog()?.querySelector("button[data-variant=destructive]")).toBeNull();
      await click('[role=alertdialog] button', "Archive instead");
      expect(remove).not.toHaveBeenCalled();
      expect(archive.mock.calls.at(-1)).toEqual([main.sessionId, true, workspace.id]);
      if (!sideChatActions) {
        await click(sideButtons, "Side research: Session menu");
        await click("[role=menuitem]", "Make top-level chat");
        expect(promote).toHaveBeenCalledWith(workspace.id, side.sessionId);
        expect(document.querySelector(sideMenu)).toBeNull();
        return;
      }

      await click('[data-workbench-pane-header="secondary"] button', "Side research: Session menu");
      await click('[role=menuitem]', "Move to group", "ArrowRight");
      await click('[role=menuitem]', "Review group");
      expect(promote).toHaveBeenCalledWith(workspace.id, side.sessionId, { showUndo: false });
      await click(sideButtons, "Side research: Session menu");
      await click("[role=menuitem]", "Return to Weekly notes");
      expect(returnToParent).toHaveBeenCalledWith(workspace.id, side.sessionId);
      expect(useSessionManagementStore.getState().groupsByWorkspace[workspace.id]?.assignments[side.sessionId]).toBe("review");

      await act(async () => {
        const store = useWorkbenchStore.getState();
        store.openTab(draft);
        store.setSideChat(main, draft);
      });
      const beforeDraftChord = archive.mock.calls.length;
      await act(async () => document.querySelectorAll<HTMLElement>('[data-workbench-pane-header="secondary"]')[1]?.querySelector("button")?.focus());
      await pressArchive();
      expect(archive).toHaveBeenCalledTimes(beforeDraftChord);
    } finally { selectionSpy.mockRestore(); surfaceSpy.mockRestore(); fixtureFetch.mockRestore(); }
  } finally {
    await act(async () => root.unmount());
    useWorkbenchStore.setState(originalWorkbench, true);
    useSessionManagementStore.setState(originalManagement, true);
    cache.clear();
    container.remove();
  }
});
