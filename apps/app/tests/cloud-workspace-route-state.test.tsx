/** @jsxImportSource react */
import { afterAll, afterEach, beforeEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import type { ResolvedWorkspaceEndpoint } from "../src/app/lib/workspace-endpoint";
import type { RouteSession, RouteSessionListTransport } from "../src/react-app/shell/route-workspaces";

const ownedDom = typeof window === "undefined";
if (ownedDom) GlobalRegistrator.register({ url: "http://localhost/" });
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

function signIn() {
  window.localStorage.setItem("openwork.den.baseUrl", "https://den.example.test");
  window.localStorage.setItem("openwork.den.authToken", "den-token");
  window.localStorage.setItem("openwork.den.activeOrgId", "org_1");
}
type Connection = { normalizedBaseUrl: string; resolvedToken: string; resolvedHostToken: string; hostInfo: null; source: "gateway" | "cloud-engine" };
const gatewayConnection: Connection = { normalizedBaseUrl: "https://web.example.test", resolvedToken: "den-token", resolvedHostToken: "", hostInfo: null, source: "gateway" };
const cloudConnection: Connection = { normalizedBaseUrl: "", resolvedToken: "", resolvedHostToken: "", hostInfo: null, source: "cloud-engine" };
let connection = cloudConnection;
let engineBaseUrl = "";
const serverCalls: string[] = [];
const requestsBeforeCloudWorkspaces = [
  "client https://web.example.test",
  "listWorkspaces",
  "client https://web.example.test",
  "client https://web.example.test",
  "client https://web.example.test",
  "getEngineV2PreviewStatus",
  "client https://web.example.test",
  "listWorkspaces",
];
const listRequests: Array<{ engine: "v1" | "v2"; endpoint: ResolvedWorkspaceEndpoint; resolve: (sessions: RouteSession[]) => void }> = [];

const serverModule = await import("../src/app/lib/openwork-server");
const createServerClient = serverModule.createOpenworkServerClient;
mock.module("@/app/lib/openwork-server", () => ({
  ...serverModule,
  createOpenworkServerClient: (options: Parameters<typeof createServerClient>[0]) => {
    serverCalls.push(`client ${options.baseUrl}`);
    return {
      ...createServerClient(options),
      listWorkspaces: async () => {
        serverCalls.push("listWorkspaces");
        return { items: [{ id: "ws_1", name: "One", path: "/tmp/ws_1", preset: "starter", workspaceType: "local" }], activeId: "ws_1" };
      },
      activateWorkspace: async () => { serverCalls.push("activateWorkspace"); },
      getEngineV2PreviewStatus: async () => {
        serverCalls.push("getEngineV2PreviewStatus");
        return { enabled: true, chatRouting: true };
      },
    };
  },
}));
const routeWorkspaces = await import("../src/react-app/shell/route-workspaces");
const v2Transport = routeWorkspaces.v2RouteSessionList;
mock.module("@/react-app/shell/route-workspaces", () => ({
  ...routeWorkspaces,
  listRouteSessions: (endpoint: ResolvedWorkspaceEndpoint, transport?: RouteSessionListTransport) =>
    new Promise<RouteSession[]>((resolve) => {
      listRequests.push({ engine: transport === v2Transport ? "v2" : "v1", endpoint, resolve });
    }),
}));
mock.module("@/react-app/shell/openwork-connection", () => ({ resolveOpenworkConnection: async () => connection }));
mock.module("@/react-app/kernel/local-provider", () => ({ useLocal: () => ({ prefs: { hasCompletedOnboarding: true } }) }));
const denAuth = { status: "signed_in", isSignedIn: true, verifiedIdentity: { principalId: "member_1", organizationId: "org_1" }, user: null };
mock.module("@/react-app/domains/cloud/den-auth-provider", () => ({ useDenAuth: () => denAuth }));
mock.module("@/react-app/domains/session/status/use-desktop-feature", () => ({ useDesktopFeature: (key: string) => key === "chatAndProjects" }));
mock.module("@/react-app/domains/cloud/desktop-config-provider", () => ({ useCheckDesktopRestriction: () => () => false }));
const markRouteReady = () => undefined;
mock.module("@/react-app/shell/boot-state", () => ({ useBootState: () => ({ markRouteReady, phase: "ready", routeReady: true }) }));
mock.module("@/app/lib/app-inspector", () => ({
  publishInspectorOpencodeClient: () => () => undefined,
  publishInspectorSlice: () => () => undefined,
  recordInspectorEvent: () => undefined,
}));

const { useWorkspaceRouteState } = await import("../src/react-app/shell/use-workspace-route-state");
const handle: { current: ReturnType<typeof useWorkspaceRouteState> | null } = { current: null };
const location: { pathname: string } = { pathname: "" };
const input = { developerMode: false, preservePendingConversationRoute: false, onServerSettingsChanged: () => undefined, onHostInfo: () => undefined };
let root: Root | null = null;
let container: HTMLDivElement | null = null;

function Probe() {
  handle.current = useWorkspaceRouteState(input);
  location.pathname = useLocation().pathname;
  return null;
}

function route() {
  if (!handle.current) throw new Error("Route is not mounted");
  return handle.current;
}

async function mount(path: string) {
  container = document.createElement("div");
  document.body.appendChild(container);
  const mountedRoot = createRoot(container);
  root = mountedRoot;
  await act(async () => {
    mountedRoot.render(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/session" element={<Probe />} />
          <Route path="/workspace/:workspaceId/session" element={<Probe />} />
          <Route path="/workspace/:workspaceId/session/:sessionId" element={<Probe />} />
        </Routes>
      </MemoryRouter>,
    );
  });
  await act(async () => { for (let turn = 0; turn < 20; turn += 1) await Promise.resolve(); });
}

function session(id: string): RouteSession {
  return { id, title: id, slug: id, projectID: "project", directory: "", version: "1", time: { created: 1, updated: 1 } };
}

beforeEach(async () => {
  window.localStorage.clear();
  signIn();
  const { readDenSettings } = await import("../src/app/lib/den");
  const { cloudEngineBaseUrl } = await import("../src/react-app/kernel/cloud-engine");
  engineBaseUrl = cloudEngineBaseUrl(readDenSettings());
  serverCalls.length = 0;
  listRequests.length = 0;
  connection = cloudConnection;
});

afterEach(async () => {
  await act(async () => {
    root?.unmount();
    for (const request of listRequests) request.resolve([]);
  });
  root = null;
  container?.remove();
  container = null;
  handle.current = null;
});

afterAll(async () => { if (ownedDom) await GlobalRegistrator.unregister(); });

test("with Cloud chats on, the normal route state publishes one Cloud workspace on the Cloud engine and never builds a server client", async () => {
  await mount("/session");

  expect(serverCalls).toEqual([]);
  expect(route().cloudEngine).toBe(true);
  expect(route().workspaces[0]?.chatHome).toBe(true);
  expect(route().client).toBeNull();
  expect(route().routeError).toBeNull();
  expect(route().workspaces.map((workspace) => [workspace.id, workspace.displayNameResolved, workspace.path])).toEqual([["cloud:org_1", "Cloud", ""]]);
  expect(route().selectedWorkspaceId).toBe("cloud:org_1");
  expect(location.pathname).toBe("/workspace/cloud%3Aorg_1/session");

  const endpoint = route().selectedWorkspaceEndpoint;
  expect(endpoint?.client).toBeNull();
  expect(endpoint?.workspaceId).toBe("cloud:org_1");
  expect(endpoint?.token).toBe("den-token");
  expect(route().engineRoutingReady).toBe(true);
  expect(route().opencodeBaseUrl).toBe(engineBaseUrl);
  expect(route().opencodeClient).not.toBeNull();
  expect(route().endpointForSessionWorkspace(route().workspaces[0])?.opencodeBaseUrl).toBe(engineBaseUrl);

  expect(listRequests.length).toBeGreaterThan(0);
  expect(new Set(listRequests.map((request) => request.engine))).toEqual(new Set(["v2"]));
  expect(new Set(listRequests.map((request) => `${request.endpoint.mountedBaseUrl}/opencode2`))).toEqual(new Set([engineBaseUrl]));

  await act(async () => { for (const request of listRequests) request.resolve([session("ses_cloud")]); });
  expect(route().sessionsByWorkspaceId["cloud:org_1"]?.map((item) => item.id)).toEqual(["ses_cloud"]);
  expect(route().routeNotFoundMessage).toBeNull();
  expect(serverCalls).toEqual([]);
});

test("a Cloud workspace session URL keeps its workspace and session", async () => {
  await mount("/workspace/cloud%3Aorg_1/session/ses_cloud");
  await act(async () => { for (const request of listRequests) request.resolve([session("ses_cloud")]); });

  expect(location.pathname).toBe("/workspace/cloud%3Aorg_1/session/ses_cloud");
  expect(route().selectedWorkspaceId).toBe("cloud:org_1");
  expect(route().selectedSessionId).toBe("ses_cloud");
  expect(route().selectedWorkspace?.id).toBe("cloud:org_1");
  expect(serverCalls).toEqual([]);
});

test("the normal Cloud route opens a child absent from the root list and returns to its parent", async () => {
  const { setV2ExternalEngine } = await import("../src/app/lib/opencode-v2-adapter");
  const calls: string[] = [];
  setV2ExternalEngine({
    matches: base => base === engineBaseUrl,
    fetchFor: () => async (input, init) => {
      const request = new Request(input, init);
      const path = new URL(request.url).pathname.split("/opencode2").at(-1) ?? "";
      calls.push(`${request.method} ${path}`);
      if (path === "/api/info") return Response.json({ data: { version: "2.4.3" } });
      if (path === "/api/session/ses_child") return Response.json({ data: { ...session("ses_child"), parentID: "ses_cloud" } });
      return new Response(null, { status: 404 });
    },
  });
  try {
    await mount("/workspace/cloud%3Aorg_1/session/ses_cloud");
    await act(async () => { for (const request of listRequests) request.resolve([session("ses_cloud")]); });
    await act(async () => route().navigateToWorkspaceSession("cloud:org_1", "ses_child"));
    expect(location.pathname).toBe("/workspace/cloud%3Aorg_1/session/ses_child");
    expect(calls).toContain("GET /api/session/ses_child");
    const child = route().sessionsByWorkspaceId["cloud:org_1"]?.find(item => item.id === "ses_child");
    expect(child?.parentID).toBe("ses_cloud");
    await act(async () => route().navigateToWorkspaceSession("cloud:org_1", child?.parentID));
    expect(location.pathname).toBe("/workspace/cloud%3Aorg_1/session/ses_cloud");
    expect(serverCalls).toEqual([]);
  } finally {
    setV2ExternalEngine(null);
  }
});

test("with Cloud chats off, hosted Web still lists workspaces and reads engine routing through the gateway", async () => {
  connection = gatewayConnection;
  await mount("/session");

  expect(route().cloudEngine).toBe(false);
  expect(route().client).not.toBeNull();
  expect(route().workspaces.map((workspace) => workspace.id)).toEqual(["ws_1"]);
  expect(route().selectedWorkspaceEndpoint?.client).not.toBeNull();
  expect(route().opencodeBaseUrl).toBe("https://web.example.test/workspace/ws_1/opencode2");
  expect(location.pathname).toBe("/workspace/ws_1/session");
  expect(serverCalls).toEqual(requestsBeforeCloudWorkspaces);
});
