/** @jsxImportSource react */
import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createRef } from "react";
import { MemoryRouter } from "react-router";

import type { SessionPageProps } from "../src/react-app/domains/session/chat/session-page";
import type { ArtifactFileService } from "../src/react-app/domains/session/artifacts/artifact-file-service";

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

const workspace = { id: "cloud:org_1", name: "Cloud", displayName: "Cloud", path: "", preset: "starter", workspaceType: "local" } satisfies SessionPageProps["workspaces"][number];
const session = { id: "ses_layout", title: "Launch plan" };
const page = "<!doctype html><html><body><h1>Launch plan</h1></body></html>";
const noop = () => {};

const files: ArtifactFileService = {
  readWorkspaceFile: async (_workspaceId, path) => ({ path, content: page, bytes: page.length, updatedAt: 1 }),
  downloadWorkspaceFile: async () => { throw new Error("The layout fixture only reads text."); },
  writeWorkspaceFile: async () => { throw new Error("The layout fixture is read-only."); },
  writeWorkspaceBinaryFile: async () => { throw new Error("The layout fixture is read-only."); },
};

function pageProps(serverlessWorkspace: boolean, client: SessionPageProps["openworkServerClient"]): SessionPageProps {
  return {
    selectedSessionId: session.id,
    selectedWorkspaceId: workspace.id,
    selectedWorkspaceDisplay: workspace,
    selectedWorkspaceRoot: "",
    runtimeWorkspaceId: workspace.id,
    opencodeBaseUrl: "https://api.example.test/v1/cloud/chats/engine/opencode2",
    openworkServerToken: "fixture",
    openworkServerClient: client,
    serverlessWorkspace,
    fileService: serverlessWorkspace ? files : null,
    workspaces: [workspace],
    clientConnected: true,
    openworkServerStatus: "connected",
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
      selectedSessionId: session.id,
      workspaceSessionGroups: [{ workspace, sessions: [session], status: "ready" }],
      desktopRuns: new Map(),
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

const stacked = { tabsInTitlebar: 0, tabs: 1, joinedCard: false, closeInTitlebar: false, toolbarTitle: "index.html" };
const integrated = { tabsInTitlebar: 1, tabs: 1, joinedCard: true, closeInTitlebar: true, rail: false, breadcrumb: true, nativeOnly: [] };

test.each([
  { name: "a serverless Web session", serverless: true, desktop: false, mobile: false, expected: { ...integrated, toolbarTitle: null, headerSignIn: true, sidebarSignIn: false } },
  { name: "an ordinary Web session", serverless: false, desktop: false, mobile: false, expected: { ...stacked, rail: false, breadcrumb: false, nativeOnly: [], headerSignIn: true, sidebarSignIn: false } },
  { name: "a reviewed app and session frame", reviewed: true, serverless: false, desktop: false, mobile: false, expected: { ...stacked, rail: true, breadcrumb: false, nativeOnly: [], headerSignIn: true, sidebarSignIn: false } },
  { name: "a serverless Web session at a phone width", serverless: true, desktop: false, mobile: true, expected: { ...stacked, rail: false, breadcrumb: false, nativeOnly: [], headerSignIn: false, sidebarSignIn: false } },
  { name: "a Desktop session", serverless: false, desktop: true, mobile: false, expected: { ...integrated, toolbarTitle: "index.html", headerSignIn: false, sidebarSignIn: true } },
])("the side panel chrome for $name", async ({ serverless, desktop, mobile, expected, reviewed = false }) => {
  const { createRoot } = await import("react-dom/client");
  const { createPartHost, PublicParts } = await import("@openwork/ui/modules");
  const { sessionLayoutPlan } = await import("./session-layout-plan");
  const { createOpenworkServerClient } = await import("../src/app/lib/openwork-server");
  const { t } = await import("../src/i18n");
  const { DesktopConfigProvider } = await import("../src/react-app/domains/cloud/desktop-config-provider");
  const { openTargetFromLocalPath } = await import("../src/react-app/domains/session/artifacts/resolve-open-target");
  const { SessionPage } = await import("../src/react-app/domains/session/chat/session-page");
  const { usePanelTabStore } = await import("../src/react-app/domains/session/panel/panel-tab-store");
  const sessionSurface = await import("../src/react-app/domains/session/surface/session-surface");
  const { DenAuthContext } = await import("../src/react-app/kernel/den-auth-context");
  const { createDefaultPlatform, PlatformProvider } = await import("../src/react-app/kernel/platform");
  const { BootStateProvider } = await import("../src/react-app/shell/boot-state");
  const { ShellConfigProvider } = await import("../src/react-app/shell/shell-config");
  const { useUiStateStore } = await import("../src/react-app/shell/ui-state-store");

  const target = openTargetFromLocalPath("/shared/index.html");
  if (!target) throw new Error("The fixture file did not resolve to a target.");
  const originalTabs = usePanelTabStore.getState();
  const originalUi = useUiStateStore.getState();
  const originalElectron = Object.getOwnPropertyDescriptor(window, "__OPENWORK_ELECTRON__");
  if (desktop) Object.defineProperty(window, "__OPENWORK_ELECTRON__", { value: {}, configurable: true });
  const media = window.matchMedia("(max-width: 1023px)");
  Object.defineProperty(media, "matches", { value: mobile });
  const mediaSpy = spyOn(window, "matchMedia").mockReturnValue(media);
  const fixtureFetch = spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({}));
  const surfaceSpy = spyOn(sessionSurface, "SessionSurface").mockImplementation((props) => <div data-fixture-conversation={props.sessionId} />);
  const cache = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const environment = { host: createPartHost() };
  const props = pageProps(serverless, serverless ? null : createOpenworkServerClient({ baseUrl: "http://localhost:7", token: "fixture" }));
  const platform = createDefaultPlatform();
  const count = (selector: string) => container.querySelectorAll(selector).length;
  const has = (selector: string) => container.querySelector(selector) !== null;
  try {
    usePanelTabStore.getState().openTab(session.id, { id: target.id, type: "artifact", label: target.name, preview: target.preview, target });
    if (reviewed) usePanelTabStore.getState().syncTranscriptArtifacts(session.id, [{ ...target, exists: true }]);
    useUiStateStore.getState().setSidePanelState(session.id, "panel");
    const render = (overrides: Partial<SessionPageProps> = {}) => act(async () => root.render(
      <QueryClientProvider client={cache}><BootStateProvider><ShellConfigProvider>
        <PlatformProvider value={platform}>
          <DenAuthContext.Provider value={{ status: "signed_out", isSignedIn: false, user: null, verifiedIdentity: null, error: null, refresh: async () => {} }}>
            <DesktopConfigProvider><MemoryRouter>
              <PublicParts environment={reviewed ? environment : null}>
                <SessionPage {...props} {...overrides} />
              </PublicParts>
            </MemoryRouter></DesktopConfigProvider>
          </DenAuthContext.Provider>
        </PlatformProvider>
      </ShellConfigProvider></BootStateProvider></QueryClientProvider>,
    ));
    await render();

    const title = [...container.querySelectorAll("h3")].find((heading) => heading.textContent === "index.html");
    expect(title).toBeDefined();
    expect(has('button[aria-label="Reload file"]')).toBe(serverless);
    expect(has('button[aria-label="Close artifact"]')).toBe(true);
    expect({
      tabsInTitlebar: count('[data-panel-titlebar] button[aria-label="Select tab: index.html"]'),
      tabs: count('button[aria-label="Select tab: index.html"]'),
      joinedCard: has("[data-panel-card]"),
      closeInTitlebar: has('[data-panel-titlebar] button[aria-label="Close side panel"]'),
      toolbarTitle: title?.className === "sr-only" ? null : title?.textContent,
      rail: has('aside button[aria-label^="Files ("]'),
      breadcrumb: has('[data-session-header] nav[aria-label="Breadcrumb"]'),
      nativeOnly: ['button[aria-label="Browser"]', '[data-testid^="browser-mode-"]', '[data-testid^="session-computer-"]'].filter(has),
      headerSignIn: has(`[data-session-header] button[aria-label="${t("den.signin_title")}"]`),
      sidebarSignIn: has('button[data-testid="account-status-menu"]:not([aria-haspopup])'),
    }).toEqual(expected);

    expect([...container.querySelectorAll("[data-panel-titlebar] button")]
      .filter((button) => !button.closest(".titlebar-no-drag"))
      .map((button) => button.getAttribute("aria-label"))).toEqual([]);

    if (reviewed) {
      const nativeFind = container.querySelector<HTMLButtonElement>(`[data-session-header] button[aria-label="${t("session_management.find_in_conversation")}"]`);
      if (!nativeFind) throw new Error("Missing session Find control");
      await act(async () => nativeFind.focus());
      let archived = 0;
      const archive = { archived: false, toggle: () => { archived += 1; } };
      const navigation = sessionLayoutPlan({ session: {
        header: {
          heading: { after: [{ id: "sample", render: props => <output data-heading>{JSON.stringify(props)}</output> }] },
          find: { label: "Search this chat", icon: () => <span data-find /> },
          archive: { label: "File chat" },
          panel: {
            label: "Panel",
            render: ({ label, pressed, invoke }) => <button type="button" data-panel-state aria-label={label} aria-pressed={pressed} onClick={invoke}>{String(pressed)}</button>,
          },
        },
        fallback: {
          loading: { label: "Opening chat" },
          notFound: { label: "Chat unavailable" },
          workspaceError: { after: [{ id: "sample", render: props => <output data-error>{JSON.stringify(props)}</output> }] },
        },
      } });
      await act(async () => environment.host.commit(navigation));
      expect(document.activeElement).toBe(nativeFind);
      expect(nativeFind.getAttribute("aria-label")).toBe("Search this chat");
      expect(nativeFind.querySelector("[data-find]")).toBeTruthy();
      expect(container.querySelector("[data-heading]")?.textContent).toBe('{"project":false}');
      expect(container.querySelector("[data-panel-state]")?.textContent).toBe("true");
      expect(container.textContent).toContain("Opening chat");
      const togglePanel = () => act(async () => container.querySelector<HTMLButtonElement>("[data-panel-state]")?.click());
      await togglePanel();
      expect(has('[data-panel-state][aria-pressed="false"]')).toBe(true);
      expect(has('button[aria-label="Close artifact"]')).toBe(false);
      await togglePanel();
      expect(has('[data-panel-state][aria-pressed="true"]')).toBe(true);
      expect(has('button[aria-label="Close artifact"]')).toBe(true);
      await render({ currentSessionArchive: archive });
      const archiveButton = container.querySelector<HTMLButtonElement>('[data-session-header-archive="active"]');
      expect(archiveButton?.getAttribute("aria-label")).toBe("File chat");
      expect(archiveButton?.getAttribute("aria-keyshortcuts")).toMatch(/Shift\+E/);
      await act(async () => archiveButton?.click());
      expect(archived).toBe(1);
      await render({ notFoundMessage: "Private missing chat details" });
      expect(container.textContent).toContain("Chat unavailable");
      expect(container.textContent).toContain("Private missing chat details");
      expect(environment.host.inactive("session.header")).toBe(1);
      expect(has("[data-heading], [data-find], [data-panel-state]")).toBe(false);
      await render({ selectedWorkspaceError: "Private diagnostic" });
      expect(container.querySelector("[data-error]")?.textContent).toBe("{}");
      expect(environment.host.inactive("session.header.find")).toBe(1);
      await render({ mainContentTakeover: <div data-host-recovery /> });
      expect(has("[data-host-recovery]")).toBe(true);
      expect(has("[data-heading], [data-find], [data-panel-state], [data-error]")).toBe(false);
      await render();
      const resumedFind = container.querySelector<HTMLButtonElement>('button[aria-label="Search this chat"]');
      if (!resumedFind?.querySelector("[data-find]")) throw new Error("Missing restored session Find control");
      await act(async () => resumedFind.focus());
      await act(async () => environment.host.commit(sessionLayoutPlan({ session: { header: { find: { label: "Search this chat" } } } })));
      expect(has("[data-find], [data-panel-state]")).toBe(false);
      expect(has('[data-session-header] button[aria-label="Close side panel"][aria-pressed="true"]')).toBe(true);
      expect(document.activeElement).toBe(resumedFind);
      expect(resumedFind.getAttribute("aria-label")).toBe("Search this chat");
      await act(async () => environment.host.commit(new Map()));
      expect(has("[data-heading], [data-find], [data-panel-state]")).toBe(false);
      expect(document.activeElement).toBe(resumedFind);
      expect(resumedFind.getAttribute("aria-label")).toBe(t("session_management.find_in_conversation"));
      expect(container.textContent).toContain(t("session.loading_detail"));

      const plan = sessionLayoutPlan({
        app: { layout: {
          render: ({ slots, section }) => <section data-app-section={section}>{slots.main}{slots.navigation}</section>,
        } },
        session: { frame: {
          render: ({ slots, panelOpen }) => <div data-panel-open={panelOpen}>{slots.rail}{slots.panels}{slots.extensions}</div>,
          rail: { files: { label: "Documents", icon: () => <span data-documents /> } },
        } },
      });
      const viewport = container.querySelector("[data-chat-viewport]");
      await act(async () => environment.host.commit(plan));
      expect(has('[data-app-section="workspace"] [data-panel-open="true"] > aside button[aria-label="Documents (1)"] [data-documents]')).toBe(true);
      expect(count('[data-panel-open="true"] button[aria-label="Close artifact"]')).toBe(1);
      expect(environment.host.errors("session.frame")).toBe(0);
      expect(environment.host.count("app.layout.navigation")).toBe(1);
      await render({ mainContentTakeover: <div data-host-recovery /> });
      expect(has("[data-host-recovery]")).toBe(true);
      expect(has("[data-app-section], [data-panel-open], [data-documents]")).toBe(false);
      expect(environment.host.inactive("app.layout")).toBe(1);
      expect(environment.host.inactive("session.frame")).toBe(1);
      await render();
      expect(has('[data-app-section="workspace"] [data-panel-open="true"]')).toBe(true);
      const close = container.querySelector('button[aria-label="Close artifact"]');
      const releaseEdit = environment.host.protect();
      await act(async () => environment.host.commit(new Map()));
      expect(environment.host.deferred("session.frame")).toBe(true);
      expect(environment.host.deferred("app.layout")).toBe(true);
      expect(container.querySelector('button[aria-label="Close artifact"]')).toBe(close);
      await act(async () => releaseEdit());
      expect(container.querySelector("[data-chat-viewport]")).toBe(viewport);
      expect(has("[data-app-section], [data-panel-open], [data-documents]")).toBe(false);
      expect(count('aside button[aria-label="Files (1)"]')).toBe(1);
      expect(count('button[aria-label="Close artifact"]')).toBe(1);
    }
    if (!serverless || mobile) return;
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Choose panel destination"]')?.click());
    const destinations = [...container.querySelectorAll("[data-panel-card] button")].map((button) => button.textContent);
    expect(destinations).toContain("Files");
    expect(destinations).not.toContain("Browser");
  } finally {
    await act(async () => root.unmount());
    cache.clear();
    container.remove();
    surfaceSpy.mockRestore();
    fixtureFetch.mockRestore();
    mediaSpy.mockRestore();
    usePanelTabStore.setState(originalTabs, true);
    useUiStateStore.setState(originalUi, true);
    if (originalElectron) Object.defineProperty(window, "__OPENWORK_ELECTRON__", originalElectron);
    else Reflect.deleteProperty(window, "__OPENWORK_ELECTRON__");
  }
});

test("custom narrow pane labels retain the native focus target and directional keyboard actions", async () => {
  const { createRoot } = await import("react-dom/client");
  const { createPartHost, PublicParts } = await import("@openwork/ui/modules");
  const { sessionLayoutPlan } = await import("./session-layout-plan");
  const { NarrowPaneSwitcher } = await import("../src/react-app/domains/session/chat/responsive-session-layout");
  const navigation = createRef<HTMLElement>();
  const selected: string[] = [];
  const host = createPartHost();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(
      <PublicParts environment={{ host }}>
        <NarrowPaneSwitcher activePane="chat" navigationRef={navigation} onSelect={pane => selected.push(pane)}
          options={[{ id: "chat", label: "Chat" }, { id: "split", label: "Split" }, { id: "panel", label: "Tools" }]} />
      </PublicParts>,
    ));
    const chat = navigation.current?.querySelector<HTMLButtonElement>('[data-narrow-pane="chat"]');
    if (!chat) throw new Error("Missing chat tab");
    chat.focus();
    const plan = sessionLayoutPlan({ session: { navigation: {
      label: "Work areas", chat: { label: "Main" }, split: { label: "Second" }, panel: { label: "Files" },
    } } });
    await act(async () => host.commit(plan));
    expect(navigation.current?.getAttribute("aria-label")).toBe("Work areas");
    expect([...container.querySelectorAll('[role="tab"]')].map(tab => tab.textContent)).toEqual(["Main", "Second", "Files"]);
    expect(chat.getAttribute("aria-controls")).toBe("narrow-session-pane-chat");
    expect(chat.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(chat);
    for (const key of ["ArrowLeft", "ArrowRight", "Home", "End"]) {
      chat.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key }));
    }
    expect(selected).toEqual(["panel", "split", "chat", "panel"]);
    await act(async () => host.commit(new Map()));
    expect(document.activeElement).toBe(chat);
    expect(chat.textContent).toBe("Chat");
    expect(navigation.current?.getAttribute("aria-label")).toBe("Visible session pane");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

test.each([
  { name: "under the integrated tab strip", titlebar: true, cloud: true, title: null },
  { name: "under the stacked tab strip", titlebar: false, cloud: true, title: "index.html" },
  { name: "for a Desktop workspace file", titlebar: true, cloud: false, title: "index.html" },
])("the read-only file toolbar keeps every control $name", async ({ titlebar, cloud, title }) => {
  const { createRoot } = await import("react-dom/client");
  const { createOpenworkServerClient } = await import("../src/app/lib/openwork-server");
  const { openTargetFromLocalPath } = await import("../src/react-app/domains/session/artifacts/resolve-open-target");
  const { usePanelTabStore } = await import("../src/react-app/domains/session/panel/panel-tab-store");
  const { SidePanel } = await import("../src/react-app/domains/session/panel/side-panel");
  const { createDefaultPlatform, PlatformProvider } = await import("../src/react-app/kernel/platform");

  const target = openTargetFromLocalPath("/shared/index.html");
  if (!target) throw new Error("The fixture file did not resolve to a target.");
  const originalTabs = usePanelTabStore.getState();
  const client = createOpenworkServerClient({ baseUrl: "http://localhost:7", token: "fixture" });
  const read = spyOn(client, "readWorkspaceFile").mockImplementation(async (_workspaceId, path) => ({ path, content: page, bytes: page.length, updatedAt: 1 }));
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  let closed = 0;
  try {
    usePanelTabStore.getState().openTab(session.id, { id: target.id, type: "artifact", label: target.name, preview: target.preview, target });
    await act(async () => root.render(
      <QueryClientProvider client={cache}><PlatformProvider value={createDefaultPlatform()}>
        <SidePanel sessionId={session.id} client={cloud ? null : client} fileService={cloud ? files : null} runPages={cloud} workspaceId={workspace.id} workspaceRoot=""
          compactChrome={titlebar} titlebar={titlebar} emptyView="chooser" onShowEmptyChooser={noop} onOpenFiles={noop} onClose={() => { closed += 1; }} />
      </PlatformProvider></QueryClientProvider>,
    ));
    const controls = () => [...container.querySelector("h3")?.parentElement?.parentElement?.querySelectorAll("button") ?? []]
      .map((button) => button.getAttribute("aria-label") ?? button.textContent);
    for (let attempt = 0; attempt < 100 && !controls().includes(cloud ? "Preview" : "Edit"); attempt += 1) {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    }

    const heading = container.querySelector("h3");
    expect(heading?.textContent).toBe("index.html");
    expect(heading?.className === "sr-only" ? null : heading?.textContent).toBe(title);
    expect(controls()).toEqual(cloud
      ? ["Preview", "Code", "Reload file", "Artifact actions", "Close artifact"]
      : ["Show workspace files", "Edit", "Artifact actions", "Close artifact"]);
    if (cloud) {
      for (let attempt = 0; attempt < 100 && !container.querySelector("iframe"); attempt += 1) {
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
      }
      expect(container.querySelector("iframe")?.getAttribute("sandbox")).toBe("allow-scripts");
      expect(container.querySelector("iframe")?.getAttribute("srcdoc")).toContain("Launch plan");
    }
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Close artifact"]')?.click());
    expect(closed).toBe(1);
  } finally {
    await act(async () => root.unmount());
    cache.clear();
    container.remove();
    read.mockRestore();
    usePanelTabStore.setState(originalTabs, true);
  }
});
