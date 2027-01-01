/** @jsxImportSource react */
import { afterAll, afterEach, beforeEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router";
import { dispatchDenSettingsChanged } from "../src/app/lib/den-session-events";
import type { ResolvedWorkspaceEndpoint } from "../src/app/lib/workspace-endpoint";
import type { RouteSession, RouteSessionListTransport, RouteWorkspace } from "../src/react-app/shell/route-workspaces";
import type { DenAuthStore } from "../src/react-app/domains/cloud/den-auth-provider";

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  let reject: (reason: Error) => void = () => undefined;
  const promise = new Promise<T>((onResolve, onReject) => { resolve = onResolve; reject = onReject; });
  return { promise, resolve, reject };
}

const ownedDom = typeof window === "undefined";
if (ownedDom) GlobalRegistrator.register({ url: "http://localhost/" });
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

const defaultWorkspaces: RouteWorkspace[] = [
  { id: "ws_1", name: "One", displayNameResolved: "One", workspaceType: "local", path: "/tmp/ws_1" },
  { id: "ws_2", name: "Two", displayNameResolved: "Two", workspaceType: "local", path: "/tmp/ws_2" },
];
let workspaces = defaultWorkspaces;
let projectsActive = false;
let connection = { baseUrl: "http://localhost:4100", token: "token-1" };
let denAuth: Pick<DenAuthStore, "status" | "isSignedIn" | "verifiedIdentity" | "user"> = {
  status: "signed_out", isSignedIn: false, verifiedIdentity: null, user: null,
};
let localStatus = deferred<{ enabled: boolean; chatRouting: boolean }>();
let bootReadyCalls = 0;
const markRouteReady = () => { bootReadyCalls += 1; };
const requests: Array<{
  workspaceId: string;
  engine: "v1" | "v2";
  endpoint: ResolvedWorkspaceEndpoint;
  response: ReturnType<typeof deferred<RouteSession[]>>;
}> = [];

const hydrationRequests: Array<{
  sessionId: string;
  engine: "v1" | "v2";
  baseUrl: string;
  response: ReturnType<typeof deferred<RouteSession>>;
}> = [];
function requestHydration(sessionId: string, engine: "v1" | "v2", baseUrl: string) {
  const response = deferred<RouteSession>();
  hydrationRequests.push({ sessionId, engine, baseUrl, response });
  return response.promise;
}
const nativeSessionModule = await import("../src/app/lib/opencode-session-native");
mock.module("@/app/lib/opencode-session-native", () => ({
  ...nativeSessionModule,
  getNativeSession: (endpoint: Parameters<typeof nativeSessionModule.getNativeSession>[0], sessionId: string) =>
    requestHydration(sessionId, "v1", endpoint.opencodeBaseUrl),
}));
const v2Module = await import("../src/app/lib/opencode-v2-adapter");
const createV2Client = v2Module.createClientV2;
mock.module("@/app/lib/opencode-v2-adapter", () => ({
  ...v2Module,
  createClientV2: (...args: Parameters<typeof createV2Client>) => {
    const client = createV2Client(...args);
    return {
      ...client,
      session: {
        ...client.session,
        get: async ({ sessionID }: { sessionID: string }) => ({
          data: await requestHydration(sessionID, "v2", args[0]),
          response: new Response(),
        }),
      },
    };
  },
}));

const serverModule = await import("../src/app/lib/openwork-server");
const createServerClient = serverModule.createOpenworkServerClient;
mock.module("@/app/lib/openwork-server", () => ({
  ...serverModule,
  createOpenworkServerClient: (options: Parameters<typeof createServerClient>[0]) => ({
    ...createServerClient(options),
    listWorkspaces: async () => ({ items: workspaces, activeId: "ws_1" }),
    activateWorkspace: async () => undefined,
    getEngineV2PreviewStatus: async () => localStatus.promise,
  }),
}));
const routeWorkspaces = await import("../src/react-app/shell/route-workspaces");
const v2Transport = routeWorkspaces.v2RouteSessionList;
mock.module("@/react-app/shell/route-workspaces", () => ({
  ...routeWorkspaces,
  listRouteSessions: (endpoint: ResolvedWorkspaceEndpoint, transport?: RouteSessionListTransport) => {
    const response = deferred<RouteSession[]>();
    requests.push({ workspaceId: endpoint.workspaceId, engine: transport === v2Transport ? "v2" : "v1", endpoint, response });
    return response.promise;
  },
}));
let connectionGate: Promise<void> | undefined;
mock.module("@/react-app/shell/openwork-connection", () => ({
  resolveOpenworkConnection: async () => {
    if (connectionGate) await connectionGate;
    return { source: "desktop-runtime", normalizedBaseUrl: connection.baseUrl, resolvedToken: connection.token, resolvedHostToken: "", hostInfo: null };
  },
}));
mock.module("@/react-app/kernel/local-provider", () => ({ useLocal: () => ({ prefs: { hasCompletedOnboarding: true } }) }));
mock.module("@/react-app/domains/cloud/den-auth-provider", () => ({ useDenAuth: () => denAuth }));
const originalBoot = { ...await import("@/react-app/shell/boot-state") };
mock.module("@/react-app/shell/boot-state", () => ({ ...originalBoot, useBootState: () => ({ markRouteReady, phase: "ready", routeReady: true }) }));
mock.module("@/react-app/shell/use-chat-projects", () => ({ useChatProjects: () => ({ active: projectsActive }) }));
mock.module("@/app/lib/app-inspector", () => ({
  publishInspectorOpencodeClient: () => () => undefined,
  publishInspectorSlice: () => () => undefined,
  recordInspectorEvent: () => undefined,
}));

const { createDesktopChatPreview } = await import("../src/react-app/shell/desktop-chat-preview");
const { useWorkspaceRouteState } = await import("../src/react-app/shell/use-workspace-route-state");
const { chatHistoryStatus } = await import("../src/react-app/domains/session/sidebar/session-feed");
const handle: { current: ReturnType<typeof useWorkspaceRouteState> | null } = { current: null };
const router: { navigate: ReturnType<typeof useNavigate> | null; pathname: string; search: string } = { navigate: null, pathname: "", search: "" };
let probeMounts = 0;
let probeUnmounts = 0;
let root: Root | null = null;
let container: HTMLDivElement | null = null;
const input = { chatHistoryScope: "local", developerMode: false, preservePendingConversationRoute: false, onServerSettingsChanged: () => undefined, onHostInfo: () => undefined };

function Probe() {
  handle.current = useWorkspaceRouteState(input);
  useEffect(() => {
    probeMounts += 1;
    return () => { probeUnmounts += 1; handle.current = null; };
  }, []);
  return null;
}

function NavigationProbe() {
  router.navigate = useNavigate();
  router.pathname = useLocation().pathname;
  router.search = useLocation().search;
  return null;
}

async function navigate(path: string | number) {
  const navigate = router.navigate;
  if (!navigate) throw new Error("Router is not mounted");
  await act(async () => {
    if (typeof path === "number") await navigate(path);
    else await navigate(path);
  });
}

function route() {
  if (!handle.current) throw new Error("Route is not mounted");
  return handle.current;
}

async function mount(workspaceId = "ws_1", sessionId?: string, initialPath?: string | { pathname: string; state: { desktopStartup: boolean } }) {
  container = document.createElement("div");
  document.body.appendChild(container);
  const mountedRoot = createRoot(container);
  root = mountedRoot;
  await act(async () => {
    mountedRoot.render(
      <MemoryRouter initialEntries={[initialPath ?? `/workspace/${workspaceId}/session${sessionId ? `/${sessionId}` : ""}`]}>
        <NavigationProbe />
        <Routes>
          <Route path="/session" element={<Probe />} />
          <Route path="/workspace/:workspaceId/session" element={<Probe />} />
          <Route path="/workspace/:workspaceId/session/:sessionId" element={<Probe />} />
          <Route path="/workspace/:workspaceId/settings/*" element={<div>Settings</div>} />
        </Routes>
      </MemoryRouter>,
    );
  });
}

function session(workspaceId: string, id: string): RouteSession {
  return { id, title: id, slug: id, projectID: "project", directory: `/tmp/${workspaceId}`, version: "1", time: { created: 1, updated: 1 } };
}

async function publishRouting(v2: boolean) {
  await act(async () => { localStatus.resolve({ enabled: v2, chatRouting: v2 }); });
}

beforeEach(() => {
  projectsActive = false;
  input.preservePendingConversationRoute = false;
  window.localStorage.clear();
  workspaces = defaultWorkspaces;
  requests.length = 0;
  hydrationRequests.length = 0;
  probeMounts = 0;
  probeUnmounts = 0;
  bootReadyCalls = 0;
  connection = { baseUrl: "http://localhost:4100", token: "token-1" };
  denAuth = { status: "signed_out", isSignedIn: false, verifiedIdentity: null, user: null };
  localStatus = deferred();
});

afterEach(async () => {
  await act(async () => {
    root?.unmount();
    for (const request of requests) request.response.resolve([]);
    for (const request of hydrationRequests) request.response.resolve(session("ws_1", request.sessionId));
    localStatus.resolve({ enabled: false, chatRouting: false });
  });
  root = null;
  container?.remove();
  container = null;
  handle.current = null;
});

afterAll(async () => {
  mock.module("@/react-app/shell/boot-state", () => originalBoot);
  mock.module("@/app/lib/opencode-v2-adapter", () => ({ ...v2Module, createClientV2: createV2Client }));
  if (ownedDom) await GlobalRegistrator.unregister();
});

async function startup() {
  window.localStorage.setItem("openwork.react.activeWorkspace", "ws_2");
  window.localStorage.setItem("openwork.react.sessionByWorkspace", JSON.stringify({ ws_2: "ses_reopen" }));
  await mount("ws_2", undefined, { pathname: "/session", state: { desktopStartup: true } });
  await publishRouting(false);
  const inventory = requests.find((request) => request.workspaceId === "ws_2");
  if (!inventory) throw new Error("Missing workspace inventory");
  return inventory.response;
}

test("desktop launch restores a remembered conversation from the first scoped list without duplicate loads", async () => {
  const inventory = await startup();
  expect(route().startupSessionPending).toBe(true);
  expect(route().selectedSessionId).toBeNull();
  await act(async () => inventory.resolve([session("ws_2", "ses_reopen")]));
  expect(router.pathname).toBe("/workspace/ws_2/session/ses_reopen");
  expect(route().selectedSessionId).toBe("ses_reopen");
  expect(route().startupSessionPending).toBe(false);
  expect(hydrationRequests).toHaveLength(0);
  expect(requests.filter((request) => request.workspaceId === "ws_2")).toHaveLength(1);
});

test("startup ignores archived and out-of-workspace selections", async () => {
  const inventory = await startup();
  await act(async () => inventory.resolve([
    session("ws_1", "ses_reopen"),
    { ...session("ws_2", "ses_reopen"), time: { created: 1, updated: 1, archived: 2 } },
  ]));
  expect(router.pathname).toBe("/workspace/ws_2/session");
  expect(route().selectedSessionId).toBeNull();
  expect(route().startupSessionPending).toBe(false);
  expect(hydrationRequests).toHaveLength(0);
});

test("navigation during startup wins over the remembered conversation", async () => {
  const inventory = await startup();
  await navigate("/workspace/ws_1/session/ses_explicit");
  await act(async () => inventory.resolve([session("ws_2", "ses_reopen")]));
  expect(route().selectedSessionId).toBe("ses_explicit");
});

test("typing during startup keeps the new draft active after the saved session arrives", async () => {
  const inventory = await startup();
  await act(async () => { document.dispatchEvent(new Event("beforeinput")); });
  expect(route().startupSessionPending).toBe(false);
  await act(async () => inventory.resolve([session("ws_2", "ses_reopen")]));
  expect(router.pathname).toBe("/workspace/ws_2/session");
  expect(route().selectedSessionId).toBeNull();
});

test("an explicit new-task shortcut never inherits desktop launch selection", async () => {
  window.localStorage.setItem("openwork.react.activeWorkspace", "ws_2");
  window.localStorage.setItem("openwork.react.sessionByWorkspace", JSON.stringify({ ws_2: "ses_reopen" }));
  await mount("ws_2", undefined, "/session");
  await publishRouting(false);
  await act(async () => requests.find((request) => request.workspaceId === "ws_2")?.response.resolve([session("ws_2", "ses_reopen")]));
  expect(route().selectedSessionId).toBeNull();
  expect(router.pathname).toBe("/workspace/ws_2/session");
});

test("a stale selection falls back without probing the missing session", async () => {
  const inventory = await startup();
  await act(async () => inventory.resolve([session("ws_2", "ses_other")]));
  expect(route().selectedSessionId).toBeNull();
  expect(router.pathname).toBe("/workspace/ws_2/session");
  expect(hydrationRequests).toHaveLength(0);
});

test("desktop startup exposes the selected local workspace for drafting before the runtime connects", async () => {
  const gate = deferred<void>();
  connectionGate = gate.promise;
  const bridge = window.__OPENWORK_ELECTRON__;
  Reflect.set(window, "__OPENWORK_ELECTRON__", {
    invokeDesktop: async (command: string) => command === "workspaceBootstrap"
      ? { selectedId: "ws_2", workspaces: [...defaultWorkspaces, { id: "remote", workspaceType: "remote" }] }
      : undefined,
  });
  try {
    await mount("ws_2", undefined, { pathname: "/session", state: { desktopStartup: true } });
    expect(route().loading).toBe(true);
    expect(route().selectedWorkspaceRoot).toBe("/tmp/ws_2");
    expect(route().workspaces.map((workspace) => workspace.id)).toEqual(["ws_1", "ws_2"]);
    expect(route().startupSessionPending).toBe(false);
    expect(route().opencodeClient).toBeNull();
    expect(historyStatus()).toBe("loading");
  } finally {
    connectionGate = undefined;
    await act(async () => gate.resolve());
    Reflect.set(window, "__OPENWORK_ELECTRON__", bridge);
  }
});

async function reopenDesktop(run: (connect: () => Promise<void>) => Promise<void>) {
  const bridge = window.__OPENWORK_ELECTRON__;
  const gate = deferred<void>();
  Reflect.set(window, "__OPENWORK_ELECTRON__", {
    invokeDesktop: async (command: string) => command === "workspaceBootstrap"
      ? { selectedId: "ws_1", workspaces } : undefined,
  });
  try {
    await mount();
    await publishRouting(true);
    await act(async () => {
      for (const request of requests) {
        const make = (id: string) => session(request.workspaceId, id);
        request.response.resolve([
          { ...make("saved"), title: "Plan in " + request.workspaceId, status: "running", summary: { additions: 99, deletions: 0, files: 1 } },
          { ...make("archived"), time: { created: 1, updated: 2, archived: 2 } },
          { ...make("child"), parentID: "saved" },
        ]);
      }
    });
    await act(async () => root?.unmount());
    container?.remove();
    requests.length = 0;
    connectionGate = gate.promise;
    localStatus = deferred();
    await mount("ws_1", undefined, { pathname: "/session", state: { desktopStartup: true } });
    await run(async () => {
      await act(async () => gate.resolve());
      await publishRouting(true);
    });
  } finally {
    connectionGate = undefined;
    await act(async () => gate.resolve());
    Reflect.set(window, "__OPENWORK_ELECTRON__", bridge);
  }
}

test("desktop shows recent titles before connection and replaces each workspace only when its live list arrives", async () => {
  await reopenDesktop(async (connect) => {
    const titles = () => route().chatHistoryPreview.map(row => row.title).sort();
    expect(requests).toHaveLength(0);
    expect(titles()).toEqual(["Plan in ws_1", "Plan in ws_2"]);
    expect(route().sessionsByWorkspaceId).toEqual({});
    expect(route().sessionReferenceInventories.every(item => !item.available)).toBe(true);
    expect(route().selectedSessionId).toBeNull();
    expect(hydrationRequests).toHaveLength(0);
    await connect();
    expect(requests).toHaveLength(2);
    expect(titles()).toEqual(["Plan in ws_1", "Plan in ws_2"]);
    await act(async () => requests.find(r => r.workspaceId === "ws_1")?.response.resolve([session("ws_1", "new")]));
    expect(titles()).toEqual(["Plan in ws_2"]);
    expect(route().sessionsByWorkspaceId.ws_1.map(item => item.title)).toEqual(["new"]);
    await act(async () => requests.find(r => r.workspaceId === "ws_2")?.response.reject(new Error("Read failed")));
    expect(historyStatus()).toBe("failed");
    expect(titles()).toEqual(["Plan in ws_2"]);
    await act(async () => { void route().retryWorkspaceHistory(["ws_2"]); });
    expect(requests).toHaveLength(3);
    await act(async () => requests.at(-1)?.response.resolve([session("ws_2", "recovered")]));
    expect(titles()).toEqual([]);
    expect(historyStatus()).toBe("ready");
  });
});

test("access denial removes the saved workspace immediately and on next launch", async () => {
  workspaces = [defaultWorkspaces[0]];
  await reopenDesktop(async (connect) => {
    expect(route().chatHistoryPreview).toHaveLength(1);
    await connect();
    await act(async () => requests[0].response.reject(Object.assign(new Error("Forbidden"), { status: 403 })));
    expect(historyStatus()).toBe("failed");
    expect(route().chatHistoryPreview).toEqual([]);
    expect(createDesktopChatPreview("local").forWorkspace(workspaces[0])).toEqual([]);
  });
});

test("confirmed edits reach the next launch before the window closes", async () => {
  const workspace = defaultWorkspaces[0];
  workspaces = [workspace];
  await reopenDesktop(async (connect) => {
    await connect();
    await act(async () => requests[0].response.resolve([session("ws_1", "saved")]));
    const titles = () => createDesktopChatPreview("local").forWorkspace(workspace).map(row => row.title).sort();
    await act(async () => route().handleRuntimeSessionUpdated({ sessionId: "saved", info: { title: "Renamed" } }));
    expect(titles()).toEqual(["Renamed"]);
    await act(async () => route().handleRuntimeSessionCreated(session("ws_1", "Another")));
    expect(titles()).toEqual(["Another", "Renamed"]);
    await act(async () => route().confirmSessionArchive("ws_1", "saved", true, { time: { created: 1, updated: 2, archived: 2 } }));
    expect(titles()).toEqual(["Another"]);
    await act(async () => route().handleRuntimeSessionDeleted("Another"));
    expect(titles()).toEqual([]);
  });
});

test("the desktop preview is small, scoped, and contains no live state or message data", () => {
  const [workspace] = defaultWorkspaces;
  const remote = { ...defaultWorkspaces[1], workspaceType: "remote" as const };
  const many = Array.from({ length: 500 }, (_, i) => ({
    ...session(workspace.id, "id-" + i), time: { created: 1, updated: i + 1 }, title: "Title " + i + "x".repeat(250),
    status: "busy", messages: ["private body"], directory: workspace.path,
  }));
  const cache = createDesktopChatPreview("account-1");
  cache.update([workspace, remote], { ws_1: many, ws_2: [session("ws_2", "remote")] }, () => true);
  const saved = createDesktopChatPreview("account-1");
  const rows = saved.forWorkspace(workspace);
  expect(rows).toHaveLength(16);
  expect(rows[0].id).toBe("id-499");
  expect(rows[0].title).toHaveLength(160);
  expect(Object.keys(rows[0]).sort()).toEqual(["activity", "id", "path", "savedAt", "title", "workspaceId"]);
  expect(saved.forWorkspace({ ...workspace, path: "/different" })).toEqual([]);
  expect(saved.forWorkspace({ ...remote, workspaceType: "local" })).toEqual([]);
  expect(createDesktopChatPreview("account-2").forWorkspace(workspace)).toEqual([]);
  const key = "openwork.react.recentChats.v1";
  expect(localStorage.getItem(key)).not.toContain("private body");
  expect(localStorage.getItem(key)).not.toContain("busy");
  localStorage.setItem(key, "{");
  expect(createDesktopChatPreview("account-1").forWorkspace(workspace)).toEqual([]);
});

test("a first empty desktop reply keeps saved titles until the scheduled confirmation", async () => {
  workspaces = [defaultWorkspaces[0]];
  await reopenDesktop(async (connect) => {
    await connect();
    const original = window.setTimeout;
    let confirm: (() => void) | undefined;
    window.setTimeout = (run, delay, ...args) => {
      if (delay === 3_000 && typeof run === "function") {
        confirm = () => run(...args);
        return 1;
      }
      return original.call(window, run, delay, ...args);
    };
    try {
      await act(async () => requests[0].response.resolve([]));
      expect(historyStatus()).toBe("loading");
      expect(route().chatHistoryPreview.map(row => row.title)).toEqual(["Plan in ws_1"]);
      await act(async () => confirm?.());
      expect(requests).toHaveLength(2);
      await act(async () => requests[1].response.resolve([]));
      expect(historyStatus()).toBe("ready");
      expect(route().chatHistoryPreview).toEqual([]);
      expect(createDesktopChatPreview("local").forWorkspace(workspaces[0])).toEqual([]);
    } finally {
      window.setTimeout = original;
    }
  });
});

test("a missing Projects draft never opens in the first remaining folder", async () => {
  projectsActive = true;
  await mount("missing", undefined, "/workspace/missing/session?draftGroup=research");
  await publishRouting(false);
  expect(router.pathname).toBe("/workspace/missing/session");
  expect(router.search).toBe("?draftGroup=research");
  expect(route().selectedWorkspaceId).toBe("missing");
  expect(route().routeNotFoundMessage).toContain("Workspace was not found");
  await navigate("/workspace/ws_1/session");
  expect(route().selectedWorkspaceId).toBe("ws_1");
  expect(route().routeNotFoundMessage).toBeNull();
});

test("a member link keeps its record when initialization selects a local workspace", async () => {
  const address = "?openwork-module=organization/1.0.0/approvals/main/requests&openwork-item=org_01j00000000000000000000000/" + crypto.randomUUID() + "/" + crypto.randomUUID();
  await mount("ws_1", undefined, "/session" + address);
  await publishRouting(false);
  expect(route().selectedWorkspaceId).toBe("ws_1");
  expect(router.pathname).toBe("/session");
  expect(router.search).toBe(address);
  expect(hydrationRequests).toHaveLength(0);
});

test("workspace initialization preserves an owned pending route and never hydrates its local identity", async () => {
  input.preservePendingConversationRoute = true;
  await mount("ws_1", undefined, "/session?pendingConversation=local-pending");
  await publishRouting(false);
  expect(route().selectedWorkspaceId).toBe("ws_1");
  expect(router.pathname).toBe("/session");
  expect(router.search).toBe("?pendingConversation=local-pending");
  expect(route().selectedSessionId).toBeNull();
  expect(hydrationRequests).toHaveLength(0);
  await navigate("/workspace/ws_1/session/ses_created");
  expect(new Set(hydrationRequests.map((request) => request.sessionId))).toEqual(new Set(["ses_created"]));
});

test("first-send publication updates the inventory ref before a stale list response lands", async () => {
  await mount("ws_1");
  await publishRouting(false);
  const inventory = requests.find((request) => request.workspaceId === "ws_1");
  if (!inventory) throw new Error("Expected an in-flight session inventory");
  await act(async () => {
    route().rememberPendingCreatedSession("ws_1", "ses_created");
    const next = { ...route().sessionsByWorkspaceIdRef.current, ws_1: [session("ws_1", "ses_created")] };
    route().sessionsByWorkspaceIdRef.current = next;
    route().setSessionsByWorkspaceId(next);
    inventory.response.resolve([]);
  });
  expect(route().sessionsByWorkspaceId.ws_1.map((session) => session.id)).toEqual(["ses_created"]);
});

const unchangedDenSettings = {
  settings: { baseUrl: "https://den.invalid", authToken: "den-token", activeOrgId: "org_1" },
};

async function returnFromSettings(v2: boolean) {
  denAuth = {
    status: "signed_in", isSignedIn: true,
    verifiedIdentity: { principalId: "user_1", organizationId: "org_1" },
    user: { id: "user_1", email: "user@example.invalid", name: "Test User" },
  };
  workspaces = [defaultWorkspaces[0]];
  await mount("ws_1", "selected");
  await publishRouting(v2);
  expect(hydrationRequests).toHaveLength(1);
  expect(hydrationRequests[0].engine).toBe(v2 ? "v2" : "v1");
  await act(async () => { hydrationRequests[0].response.resolve(session("ws_1", "selected")); });
  expect(route().sessionsByWorkspaceId.ws_1.map((item) => item.id)).toEqual(["selected"]);
  expect(requests).toHaveLength(1);

  await navigate("/workspace/ws_1/settings/general");
  expect(handle.current).toBeNull();
  expect(probeUnmounts).toBe(1);
  await act(async () => { dispatchDenSettingsChanged(unchangedDenSettings); });
  expect(requests).toHaveLength(1);
  await navigate(-1);
  expect(probeMounts).toBe(2);
  expect(router.pathname).toBe("/workspace/ws_1/session/selected");
  expect(route().selectedSessionId).toBe("selected");
  expect(route().selectedWorkspaceId).toBe("ws_1");
  expect(route().loading).toBe(false);
  expect(route().opencodeClient).not.toBeNull();
  expect(requests).toHaveLength(2);
  expect(hydrationRequests).toHaveLength(2);
  expect(hydrationRequests[1].sessionId).toBe("selected");
  expect(hydrationRequests[1].engine).toBe(v2 ? "v2" : "v1");
  expect(hydrationRequests[1].baseUrl).toBe(route().opencodeBaseUrl);
  await act(async () => { requests[0].response.resolve([session("ws_1", "obsolete")]); });
  expect(route().sessionsByWorkspaceId.ws_1).toEqual([]);
  expect(route().selectedWorkspaceIsLoading).toBe(true);
  expect(route().routeNotFoundMessage).toBeNull();
  return { inventory: requests[1], hydration: hydrationRequests[1] };
}

for (const v2 of [false, true]) {
  const engine = v2 ? "v2" : "v1";

  test(`${engine} Settings return hydrates the selected session before a delayed empty inventory without losing it`, async () => {
    const { inventory, hydration } = await returnFromSettings(v2);
    await act(async () => { hydration.response.resolve(session("ws_1", "selected")); });
    expect(route().sessionsByWorkspaceId.ws_1.map((item) => item.id)).toEqual(["selected"]);
    expect(route().retryingWorkspaceIds).toContain("ws_1");
    await act(async () => { inventory.response.resolve([]); });
    expect(route().sessionsByWorkspaceId.ws_1.map((item) => item.id)).toEqual(["selected"]);
    expect(route().selectedSessionId).toBe("selected");
    expect(route().selectedWorkspaceIsLoading).toBe(false);
    expect(route().routeNotFoundMessage).toBeNull();
    expect(route().isSessionReferenceCurrent({ workspaceId: "ws_1", sessionId: "selected" })).toBe(false);
    expect(hydrationRequests).toHaveLength(2);
  });

  test(`${engine} Settings return still hydrates the selected session after its inventory fails`, async () => {
    const { inventory, hydration } = await returnFromSettings(v2);
    await act(async () => {
      inventory.response.reject(new serverModule.OpenworkServerError(400, "invalid_response", "Invalid inventory response"));
    });
    expect(route().sessionsByWorkspaceId.ws_1).toEqual([]);
    expect(route().retryingWorkspaceIds).not.toContain("ws_1");
    expect(route().selectedSessionId).toBe("selected");
    expect(route().selectedWorkspaceIsLoading).toBe(true);
    expect(route().routeNotFoundMessage).toBeNull();
    await act(async () => { hydration.response.resolve(session("ws_1", "selected")); });
    expect(route().sessionsByWorkspaceId.ws_1.map((item) => item.id)).toEqual(["selected"]);
    expect(route().selectedWorkspaceIsLoading).toBe(false);
    expect(route().routeNotFoundMessage).toBeNull();
    expect(route().isSessionReferenceCurrent({ workspaceId: "ws_1", sessionId: "selected" })).toBe(false);
    expect(hydrationRequests).toHaveLength(2);
  });

  for (const refresh of ["server", "Den"]) {
    test(`${engine} same-identity ${refresh} settings refresh retains a directly hydrated session through an empty replacement inventory`, async () => {
      const { inventory, hydration } = await returnFromSettings(v2);
      await act(async () => { hydration.response.resolve(session("ws_1", "selected")); });
      const endpointBefore = route().opencodeBaseUrl;
      const tokenBefore = route().selectedWorkspaceServerToken;
      await act(async () => {
        if (refresh === "Den") dispatchDenSettingsChanged(unchangedDenSettings);
        else window.dispatchEvent(new Event("openwork-server-settings-changed"));
      });
      expect(route().opencodeBaseUrl).toBe(endpointBefore);
      expect(route().selectedWorkspaceServerToken).toBe(tokenBefore);
      expect(route().sessionsByWorkspaceId.ws_1.map((item) => item.id)).toEqual(["selected"]);
      const replacement = requests.at(-1);
      if (!replacement) throw new Error("Expected inventory after refresh");
      await act(async () => { inventory.response.resolve([]); });
      if (replacement !== inventory) {
        expect(route().sessionsByWorkspaceId.ws_1.map((item) => item.id)).toEqual(["selected"]);
        await act(async () => { replacement.response.resolve([]); });
      }
      const whileDirectReadIsDelayed = {
        sessionIds: route().sessionsByWorkspaceId.ws_1.map((item) => item.id),
        selectedSessionId: route().selectedSessionId,
        hydrationReads: hydrationRequests.length,
      };
      expect(route().routeNotFoundMessage).toBeNull();
      expect(route().isSessionReferenceCurrent({ workspaceId: "ws_1", sessionId: "selected" })).toBe(false);
      await act(async () => {
        for (const request of hydrationRequests) request.response.resolve(session("ws_1", request.sessionId));
      });
      expect(route().sessionsByWorkspaceId.ws_1.map((item) => item.id)).toEqual(["selected"]);
      expect(route().selectedWorkspaceIsLoading).toBe(false);
      expect(whileDirectReadIsDelayed).toEqual({ sessionIds: ["selected"], selectedSessionId: "selected", hydrationReads: 2 });
      // Display retention must not keep a missing session after leaving it.
      await navigate("/workspace/ws_1/session");
      expect(route().selectedSessionId).toBeNull();
      expect(route().sessionsByWorkspaceId.ws_1).toEqual([]);
      expect(route().isSessionReferenceCurrent({ workspaceId: "ws_1", sessionId: "selected" })).toBe(false);
    });
  }
}

for (const v2 of [false, true]) {
  const engine = v2 ? "v2" : "v1";
  test(`${engine} cold deep link keeps an indexed session listed after selecting another one when its direct read lands first`, async () => {
    workspaces = [defaultWorkspaces[0]];
    await mount("ws_1", "other");
    await publishRouting(v2);
    const inventory = requests.find((request) => request.workspaceId === "ws_1");
    if (!inventory) throw new Error("Expected an in-flight session inventory");
    expect(hydrationRequests.map((request) => request.sessionId)).toEqual(["other"]);
    // The direct session read settles a beat before the inventory that already contains it.
    await act(async () => {
      hydrationRequests[0].response.resolve(session("ws_1", "other"));
      inventory.response.resolve([session("ws_1", "long"), session("ws_1", "other")]);
    });
    expect(route().sessionsByWorkspaceId.ws_1.map((item) => item.id).sort()).toEqual(["long", "other"]);
    expect(route().isSessionReferenceCurrent({ workspaceId: "ws_1", sessionId: "other" })).toBe(true);
    await navigate("/workspace/ws_1/session/long");
    expect(route().selectedSessionId).toBe("long");
    expect(route().sessionsByWorkspaceId.ws_1.map((item) => item.id).sort()).toEqual(["long", "other"]);
    await navigate("/workspace/ws_1/session/other");
    expect(route().selectedSessionId).toBe("other");
    expect(hydrationRequests).toHaveLength(1);
    expect(route().sessionsByWorkspaceId.ws_1.map((item) => item.id).sort()).toEqual(["long", "other"]);
  });
}

test("routing readiness starts the fifth selected local workspace before slow background lists finish", async () => {
  workspaces = Array.from({ length: 5 }, (_, index): RouteWorkspace => ({
    id: `ws_${index + 1}`, name: `Workspace ${index + 1}`, displayNameResolved: `Workspace ${index + 1}`,
    workspaceType: "local", path: `/tmp/ws_${index + 1}`,
  }));
  await mount("ws_5");
  expect(route().selectedWorkspaceId).toBe("ws_5");
  expect(requests).toHaveLength(0);

  await publishRouting(true);
  // No background response has resolved: the selected workspace must be in the first batch.
  expect(requests.map((request) => request.workspaceId)).toEqual(["ws_5", "ws_1", "ws_2", "ws_3"]);
  const selected = requests.find((request) => request.workspaceId === "ws_5");
  if (!selected) throw new Error("Expected selected workspace inventory load");
  await act(async () => { selected.response.resolve([session("ws_5", "selected")]); });
  expect(route().sessionsByWorkspaceId.ws_5.map((item) => item.id)).toEqual(["selected"]);
  expect(route().retryingWorkspaceIds).not.toContain("ws_5");
  expect(requests).toHaveLength(4);

  await act(async () => {
    for (const request of requests) request.response.resolve([session(request.workspaceId, "background")]);
  });
  expect(requests).toHaveLength(5);
  await act(async () => {
    requests.find((request) => request.workspaceId === "ws_4")?.response.resolve([session("ws_4", "background")]);
  });
});

for (const staleCompletesFirst of [true, false]) {
  test(`refreshes every local inventory after switching to v2; stale v1 completes ${staleCompletesFirst ? "first" : "last"}`, async () => {
    await mount();
    // Routing discovery must not gate workspace bootstrap.
    expect(route().loading).toBe(false);
    expect(bootReadyCalls).toBeGreaterThan(0);
    expect(route().opencodeClient).toBeNull();
    expect(requests).toEqual([]);

    await publishRouting(false);
    const initial = [...requests];
    expect(initial.map((request) => request.workspaceId).sort()).toEqual(["ws_1", "ws_2"]);
    expect(initial.every((request) => request.engine === "v1")).toBe(true);
    await act(async () => {
      initial.find((request) => request.workspaceId === "ws_2")?.response.resolve([session("ws_2", "cached-v1")]);
    });
    expect(route().sessionsByWorkspaceId.ws_2.map((item) => item.id)).toEqual(["cached-v1"]);
    expect(route().retryingWorkspaceIds).not.toContain("ws_2");
    const stale = initial.filter((request) => request.workspaceId === "ws_1");

    localStatus = deferred();
    await act(async () => { window.dispatchEvent(new Event("openwork-server-settings-changed")); });
    await publishRouting(true);
    const fresh = requests.filter((request) => request.engine === "v2");
    // The delayed list cannot block v2, and the already-loaded, unselected inventory refreshes too.
    expect(fresh.map((request) => request.workspaceId).sort()).toEqual(["ws_1", "ws_2"]);

    const finishStale = async () => {
      await act(async () => {
        for (const request of stale) request.response.resolve([session(request.workspaceId, "obsolete")]);
      });
    };
    if (staleCompletesFirst) {
      await finishStale();
      expect(route().sessionsByWorkspaceId.ws_1).toEqual([]);
      expect(route().sessionsByWorkspaceId.ws_2.map((item) => item.id)).toEqual(["cached-v1"]);
      expect(route().retryingWorkspaceIds).toContain("ws_1");
      expect(route().retryingWorkspaceIds).toContain("ws_2");
    }
    await act(async () => {
      for (const request of fresh) request.response.resolve([session(request.workspaceId, "fresh")]);
    });
    if (!staleCompletesFirst) await finishStale();
    expect(route().sessionsByWorkspaceId.ws_1.map((item) => item.id)).toEqual(["fresh"]);
    expect(route().sessionsByWorkspaceId.ws_2.map((item) => item.id)).toEqual(["fresh"]);
    expect(route().retryingWorkspaceIds).not.toContain("ws_1");
    expect(route().retryingWorkspaceIds).not.toContain("ws_2");
  });
}

test("a workspace whose OpenCode config is invalid shows that error instead of an empty chat list", async () => {
  await mount();
  await publishRouting(false);
  const message = "OpenCode can't use the config file /tmp/ws_1/opencode.json: provider.x.reasoning: Expected boolean. Fix or remove that setting, then try again.";
  const selected = requests.find((request) => request.workspaceId === "ws_1");
  if (!selected) throw new Error("Expected the selected workspace's inventory request");
  await act(async () => {
    selected.response.reject(Object.assign(new Error(message), { code: "opencode_config_invalid", status: 400 }));
  });
  expect(route().selectedWorkspaceError).toBe(message);
  // After the file is fixed, Retry lists again and the error clears.
  let reload: Promise<void> = Promise.resolve();
  await act(async () => { reload = route().reloadWorkspaceSessions("ws_1"); });
  const retried = requests.filter((request) => request.workspaceId === "ws_1").at(-1);
  expect(retried).not.toBe(selected);
  await act(async () => { retried?.response.resolve([session("ws_1", "kept")]); await reload; });
  expect(route().selectedWorkspaceError).toBeNull();
  expect(route().sessionsByWorkspaceId.ws_1.map((item) => item.id)).toEqual(["kept"]);
});

function historyStatus() {
  const { workspaces: listed, sessionsByWorkspaceId, errorsByWorkspaceId, retryingWorkspaceIds, failedWorkspaceIds, selectedWorkspaceId, loading } = route();
  const groups = routeWorkspaces.toSessionGroups(listed, sessionsByWorkspaceId, errorsByWorkspaceId,
    new Set(retryingWorkspaceIds), new Set(failedWorkspaceIds));
  return chatHistoryStatus(groups, { selectedWorkspaceId, workspacesLoading: loading });
}

test("chat history stays loading until every local list answers, then is confirmed empty", async () => {
  await mount();
  expect(historyStatus()).toBe("loading");
  await publishRouting(false);
  expect(historyStatus()).toBe("loading");
  await act(async () => requests.find((request) => request.workspaceId === "ws_1")?.response.resolve([]));
  expect(historyStatus()).toBe("loading");
  await act(async () => requests.find((request) => request.workspaceId === "ws_2")?.response.resolve([]));
  expect(historyStatus()).toBe("ready");
});

test("a chat history that cannot load is reported as failed and Retry loads it", async () => {
  await mount();
  await publishRouting(false);
  await act(async () => {
    requests.find((request) => request.workspaceId === "ws_2")?.response.resolve([]);
    requests.find((request) => request.workspaceId === "ws_1")?.response.reject(Object.assign(new Error("Forbidden"), { status: 403 }));
  });
  expect(historyStatus()).toBe("failed");
  const before = requests.length;
  let retry: Promise<void> = Promise.resolve();
  await act(async () => { retry = route().retryWorkspaceHistory(["ws_1"]); });
  expect(historyStatus()).toBe("loading");
  expect(requests.slice(before).map((request) => request.workspaceId)).toEqual(["ws_1"]);
  await act(async () => { requests.at(-1)?.response.resolve([session("ws_1", "kept")]); await retry; });
  expect(historyStatus()).toBe("ready");
  expect(route().sessionsByWorkspaceId.ws_1.map((item) => item.id)).toEqual(["kept"]);
});

test("offline recovery reloads cleared inventories even when the unselected scope is unchanged", async () => {
  await mount();
  await publishRouting(false);
  const initial = [...requests];
  expect(initial.map((request) => request.workspaceId).sort()).toEqual(["ws_1", "ws_2"]);
  await act(async () => {
    for (const request of initial) request.response.resolve([session(request.workspaceId, "cached")]);
  });
  for (const workspace of workspaces) {
    expect(route().sessionsByWorkspaceId[workspace.id].map((item) => item.id)).toEqual(["cached"]);
  }
  // Healthy refreshes must not reload already-loaded, unselected inventories.
  await act(async () => { await route().refreshRouteState({ supersede: true }); });
  expect(requests).toHaveLength(2);

  // Web disconnect clears inventory; transient desktop gaps retain it instead.
  const onlineConnection = connection;
  connection = { baseUrl: "", token: "" };
  await act(async () => { await route().refreshRouteState({ supersede: true }); });
  expect(route().sessionsByWorkspaceId).toEqual({});
  expect(requests).toHaveLength(2);
  expect(route().selectedWorkspaceId).toBe("ws_1");

  connection = onlineConnection;
  await act(async () => { await route().refreshRouteState({ supersede: true }); });
  const recovered = requests.slice(initial.length);
  expect(recovered.map((request) => request.workspaceId).sort()).toEqual(["ws_1", "ws_2"]);
  const unselectedBefore = initial.find((request) => request.workspaceId === "ws_2");
  const unselectedAfter = recovered.find((request) => request.workspaceId === "ws_2");
  if (!unselectedBefore || !unselectedAfter) throw new Error("Expected unselected inventory before and after recovery");
  expect(unselectedAfter.engine).toBe(unselectedBefore.engine);
  expect(unselectedAfter.endpoint.baseUrl).toBe(unselectedBefore.endpoint.baseUrl);
  expect(unselectedAfter.endpoint.token).toBe(unselectedBefore.endpoint.token);
  expect(unselectedAfter.endpoint.workspaceId).toBe(unselectedBefore.endpoint.workspaceId);
  await act(async () => {
    for (const request of recovered) request.response.resolve([session(request.workspaceId, "recovered")]);
  });
  for (const workspace of workspaces) {
    expect(route().sessionsByWorkspaceId[workspace.id].map((item) => item.id)).toEqual(["recovered"]);
    expect(route().retryingWorkspaceIds).not.toContain(workspace.id);
  }
  expect(requests).toHaveLength(4);
});

test("a rotated endpoint waits for its own routing and rejects the old endpoint's late inventory", async () => {
  await mount();
  await publishRouting(false);
  const stale = [...requests];
  connection = { baseUrl: "http://localhost:4200", token: "token-2" };
  localStatus = deferred();
  await act(async () => { await route().refreshRouteState({ supersede: true }); });
  expect(route().opencodeClient).toBeNull();
  expect(requests.filter((request) => request.endpoint.baseUrl === connection.baseUrl)).toEqual([]);
  await act(async () => {
    for (const request of stale) request.response.resolve([session(request.workspaceId, "obsolete")]);
  });
  expect(route().sessionsByWorkspaceId.ws_1).toEqual([]);
  await publishRouting(true);
  const fresh = requests.filter((request) => request.endpoint.baseUrl === connection.baseUrl);
  expect(fresh).toHaveLength(2);
  expect(fresh.every((request) => request.engine === "v2" && request.endpoint.token === "token-2")).toBe(true);
});

test("a late routing-status response cannot switch inventories back to the old engine", async () => {
  await mount();
  const staleStatus = localStatus;
  localStatus = deferred();
  await act(async () => { window.dispatchEvent(new Event("openwork-server-settings-changed")); });
  await publishRouting(true);
  await act(async () => { staleStatus.resolve({ enabled: false, chatRouting: false }); });
  expect(route().opencodeBaseUrl.endsWith("/opencode2")).toBe(true);
  expect(requests.every((request) => request.engine === "v2")).toBe(true);
});
