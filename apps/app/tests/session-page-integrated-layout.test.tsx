/** @jsxImportSource react */
import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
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
  { name: "an ordinary Web session", serverless: false, desktop: false, mobile: false, expected: { ...stacked, rail: true, breadcrumb: false, nativeOnly: [], headerSignIn: true, sidebarSignIn: false } },
  { name: "a serverless Web session at a phone width", serverless: true, desktop: false, mobile: true, expected: { ...stacked, rail: true, breadcrumb: false, nativeOnly: [], headerSignIn: false, sidebarSignIn: false } },
  { name: "a Desktop session", serverless: false, desktop: true, mobile: false, expected: { ...integrated, toolbarTitle: "index.html", headerSignIn: false, sidebarSignIn: true } },
])("the side panel chrome for $name", async ({ serverless, desktop, mobile, expected }) => {
  const { createRoot } = await import("react-dom/client");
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
  const count = (selector: string) => container.querySelectorAll(selector).length;
  const has = (selector: string) => container.querySelector(selector) !== null;
  try {
    usePanelTabStore.getState().openTab(session.id, { id: target.id, type: "artifact", label: target.name, preview: target.preview, target });
    useUiStateStore.getState().setSidePanelState(session.id, "panel");
    await act(async () => root.render(
      <QueryClientProvider client={cache}><BootStateProvider><ShellConfigProvider>
        <PlatformProvider value={createDefaultPlatform()}>
          <DenAuthContext.Provider value={{ status: "signed_out", isSignedIn: false, user: null, verifiedIdentity: null, error: null, refresh: async () => {} }}>
            <DesktopConfigProvider><MemoryRouter>
              <SessionPage {...pageProps(serverless, serverless ? null : createOpenworkServerClient({ baseUrl: "http://localhost:7", token: "fixture" }))} />
            </MemoryRouter></DesktopConfigProvider>
          </DenAuthContext.Provider>
        </PlatformProvider>
      </ShellConfigProvider></BootStateProvider></QueryClientProvider>,
    ));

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
