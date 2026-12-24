/** @jsxImportSource react */
import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { MemoryRouter } from "react-router";

import type { SessionPageProps } from "../src/react-app/domains/session/chat/session-page";
import type { SessionSurfaceProps } from "../src/react-app/domains/session/surface/session-surface";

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

const engineBaseUrl = "https://api.example.test/v1/cloud/chats/engine/opencode2";
const workspace = { id: "cloud:org_1", name: "Cloud", displayName: "Cloud", path: "", preset: "starter", workspaceType: "local" } satisfies SessionPageProps["workspaces"][number];
const session = { id: "ses_cloud", title: "Quarterly plan" };
const noop = () => {};

function cloudWorkspaceProps(serverlessWorkspace: boolean): SessionPageProps {
  return {
    selectedSessionId: session.id,
    selectedWorkspaceId: workspace.id,
    selectedWorkspaceDisplay: workspace,
    selectedWorkspaceRoot: "",
    runtimeWorkspaceId: workspace.id,
    opencodeBaseUrl: engineBaseUrl,
    openworkServerToken: "den-token",
    openworkServerClient: null,
    serverlessWorkspace,
    surface: { draftScope: "cloud:member_1:org_1", workspaceRoot: "" } as NonNullable<SessionPageProps["surface"]>,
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

test.each([
  { serverlessWorkspace: true },
  { serverlessWorkspace: false },
])("the normal session page opens a Cloud workspace session with no server client: $serverlessWorkspace", async ({ serverlessWorkspace }) => {
  const { createRoot } = await import("react-dom/client");
  const { DesktopConfigProvider } = await import("../src/react-app/domains/cloud/desktop-config-provider");
  const { SessionPage } = await import("../src/react-app/domains/session/chat/session-page");
  const sessionSurface = await import("../src/react-app/domains/session/surface/session-surface");
  const { DenAuthContext } = await import("../src/react-app/kernel/den-auth-context");
  const { createDefaultPlatform, PlatformProvider } = await import("../src/react-app/kernel/platform");
  const { BootStateProvider } = await import("../src/react-app/shell/boot-state");
  const { ShellConfigProvider } = await import("../src/react-app/shell/shell-config");

  const cache = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const surfaces: SessionSurfaceProps[] = [];
  const fixtureFetch = spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({}));
  const surfaceSpy = spyOn(sessionSurface, "SessionSurface").mockImplementation((props) => {
    surfaces.push(props);
    return <div data-fixture-conversation={props.sessionId} />;
  });
  try {
    await act(async () => root.render(
      <QueryClientProvider client={cache}><BootStateProvider><ShellConfigProvider>
        <PlatformProvider value={createDefaultPlatform()}>
          <DenAuthContext.Provider value={{ status: "checking", isSignedIn: false, user: null, verifiedIdentity: null, error: null, refresh: async () => {} }}>
            <DesktopConfigProvider><MemoryRouter><SessionPage {...cloudWorkspaceProps(serverlessWorkspace)} /></MemoryRouter></DesktopConfigProvider>
          </DenAuthContext.Provider>
        </PlatformProvider>
      </ShellConfigProvider></BootStateProvider></QueryClientProvider>,
    ));

    expect(container.querySelector("[data-session-header-title]")?.textContent).toBe(session.title);
    expect(container.querySelector(`[data-testid="sidebar-session-${session.id}"]`)).not.toBeNull();
    if (!serverlessWorkspace) {
      expect(container.querySelector("[data-fixture-conversation]")).toBeNull();
      expect(surfaces).toEqual([]);
      return;
    }
    expect(container.querySelector(`[data-fixture-conversation="${session.id}"]`)).not.toBeNull();
    const surface = surfaces.at(-1);
    expect(surface?.client).toBeNull();
    expect(surface?.workspaceId).toBe("cloud:org_1");
    expect(surface?.sessionId).toBe(session.id);
    expect(surface?.opencodeBaseUrl).toBe(engineBaseUrl);
    expect(surface?.openworkToken).toBe("den-token");
    expect(surface?.workspaceRoot).toBe("");
  } finally {
    surfaceSpy.mockRestore();
    fixtureFetch.mockRestore();
    await act(async () => root.unmount());
    cache.clear();
    container.remove();
  }
});
