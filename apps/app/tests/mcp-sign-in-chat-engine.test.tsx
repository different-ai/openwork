/** @jsxImportSource react */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, beforeEach, expect, jest, mock, spyOn, test } from "bun:test";
import { act } from "react";
import type { Root } from "react-dom/client";
import type { McpDirectoryInfo } from "../src/app/constants";
import type { ConnectionsStore } from "../src/react-app/domains/connections/store";
import type { OpenworkServerStore } from "../src/react-app/domains/connections/openwork-server-store";

const ownedDom = typeof window === "undefined";
if (ownedDom) GlobalRegistrator.register({ url: "http://localhost/" });
const { createRoot } = await import("react-dom/client");
const { createClient } = await import("../src/app/lib/opencode");
const { createClientV2 } = await import("../src/app/lib/opencode-v2-adapter");
const { createOpenworkServerClient } = await import("../src/app/lib/openwork-server");
const { McpAuthModal } = await import("../src/react-app/domains/connections/mcp-auth-modal");
const { default: ConnectionsModals } = await import("../src/react-app/domains/connections/modals");
const { createConnectionsStore, useConnectionsStoreSnapshot } = await import("../src/react-app/domains/connections/store");

const BASE = "http://localhost:8787";
const WORKSPACE = "ws_test";
const DIRECTORY = "/workspace/test";
const SERVER = "tracker";
const INTEGRATION = "mcp_5f0c2a9d41e7b836";
const ATTEMPT = "att_fixture";
const AUTHORIZE_URL = "https://auth.tracker.example/authorize?state=fixture";
const OLD_ENGINE = `/workspace/${WORKSPACE}/opencode`;
const CHAT_ENGINE = `/workspace/${WORKSPACE}/opencode2`;

type Status = "needs_auth" | "connected";
type World = {
  oldEngine: Status;
  chatEngine: Status;
  afterSignIn: Status;
  attempt: "pending" | "complete";
  requests: Array<{ method: string; path: string; body?: unknown }>;
};

let world: World;
let root: Root | null = null;
let host: HTMLDivElement;
let previousAct: unknown;

async function serve(request: Request): Promise<Response> {
  const path = new URL(request.url).pathname;
  const text = request.method === "GET" || request.method === "HEAD" ? "" : await request.text();
  world.requests.push({ method: request.method, path, ...(text ? { body: JSON.parse(text) } : {}) });
  const get = request.method === "GET";
  const post = request.method === "POST";

  if (path.startsWith(`${CHAT_ENGINE}/`)) {
    const rest = path.slice(CHAT_ENGINE.length);
    const attempts = `/api/integration/${INTEGRATION}/connect/oauth`;
    if (/^\/api\/(?:experimental\/)?credential(?:\/|$)/.test(rest)) {
      return Response.json({ code: "engine_credentials_private", message: "Provider credentials are private" }, { status: 403 });
    }
    if (get && rest === "/api/mcp") {
      return Response.json({ data: [{ name: SERVER, status: { status: world.chatEngine }, integrationID: INTEGRATION }] });
    }
    if (get && rest === "/api/integration") {
      return Response.json({ data: [{
        id: INTEGRATION, name: SERVER, metadata: { source: "mcp" },
        methods: [{ id: INTEGRATION, type: "oauth", label: SERVER }], connections: [],
      }] });
    }
    if (post && rest === attempts) {
      return Response.json({ data: { attemptID: ATTEMPT, url: AUTHORIZE_URL, mode: "auto", paste: true, instructions: "Authorize tracker in your browser." } });
    }
    if (get && rest === `${attempts}/${ATTEMPT}`) return Response.json({ data: { status: world.attempt } });
    if (request.method === "DELETE" && rest === `${attempts}/${ATTEMPT}`) return new Response(null, { status: 204 });
    return Response.json({ code: "not_found" }, { status: 404 });
  }

  if (path.startsWith(`${OLD_ENGINE}/`)) {
    const rest = path.slice(OLD_ENGINE.length);
    if (get && rest === "/path") return Response.json({ directory: DIRECTORY, worktree: DIRECTORY, home: "/home/test", state: "/state", config: "/config" });
    if (get && rest === "/mcp") return Response.json({ [SERVER]: { status: world.oldEngine } });
    if (post && rest === `/mcp/${SERVER}/auth/authenticate`) {
      world.oldEngine = "connected";
      return Response.json({ status: "connected" });
    }
    if (post && rest === `/mcp/${SERVER}/connect`) return Response.json(true);
    return Response.json({ code: "not_found" }, { status: 404 });
  }

  if (get && path === "/experimental/engine-v2-preview/status") {
    return Response.json({ enabled: true, running: true, chatRouting: true, mirroredProviderIds: [], skippedProviderIds: [], catalogModelIds: [] });
  }
  if (get && path === `/workspace/${WORKSPACE}/mcp`) {
    return Response.json({ items: [{ name: SERVER, config: { type: "remote", url: "https://mcp.tracker.example/mcp" }, source: "config.project" }] });
  }
  return Response.json({ code: "not_found" }, { status: 404 });
}

function clients() {
  return {
    oldEngine: createClient(`${BASE}${OLD_ENGINE}`, DIRECTORY, { token: "fixture-token", mode: "openwork" }),
    chatEngine: createClientV2(`${BASE}${CHAT_ENGINE}`, DIRECTORY, { token: "fixture-token" }),
  };
}

async function until(done: () => boolean, steps = 160) {
  for (let step = 0; step < steps && !done(); step += 1) {
    await act(async () => { jest.advanceTimersByTime(500); });
  }
}

const page = () => document.body.textContent ?? "";
const entry: McpDirectoryInfo = { name: SERVER, description: "", type: "remote", url: "https://mcp.tracker.example/mcp", oauth: true };

beforeEach(() => {
  jest.useFakeTimers();
  previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  world = { oldEngine: "needs_auth", chatEngine: "needs_auth", afterSignIn: "connected", attempt: "pending", requests: [] };
  spyOn(globalThis, "fetch").mockImplementation(async (input, init) => serve(input instanceof Request ? input : new Request(input, init)));
  spyOn(window, "open").mockImplementation((url?: string | URL) => {
    if (String(url) === AUTHORIZE_URL) {
      world.attempt = "complete";
      world.chatEngine = world.afterSignIn;
    }
    return null;
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => { root?.unmount(); });
  root = null;
  host.remove();
  mock.restore();
  jest.useRealTimers();
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
});

afterAll(async () => {
  if (ownedDom) await GlobalRegistrator.unregister();
});

async function openDialog() {
  const { oldEngine, chatEngine } = clients();
  const onAuthenticated = mock((_name: string) => {});
  const onComplete = mock(async () => {});
  await act(async () => {
    root?.render(
      <McpAuthModal
        open
        client={oldEngine}
        chatEngineClient={chatEngine}
        entry={entry}
        projectDir={DIRECTORY}
        onClose={() => {}}
        onAuthenticated={onAuthenticated}
        onComplete={onComplete}
      />,
    );
  });
  return { onAuthenticated, onComplete };
}

test("signing in while chats run on OpenCode v2 saves the credential in that engine, not in the older engine's store", async () => {
  const { onAuthenticated } = await openDialog();
  await until(() => onAuthenticated.mock.calls.length > 0 || page().includes("Already Connected"));

  const posts = world.requests.filter((request) => request.method === "POST").map((request) => request.path);
  expect(posts).toContain(`${CHAT_ENGINE}/api/integration/${INTEGRATION}/connect/oauth`);
  expect(world.requests.find((request) => request.path.endsWith("/connect/oauth"))?.body).toEqual({ methodID: INTEGRATION });
  expect(posts).not.toContain(`${OLD_ENGINE}/mcp/${SERVER}/auth/authenticate`);
  expect(world.requests.filter((request) => request.path.includes("/credential"))).toEqual([]);
  expect(window.open).toHaveBeenCalledWith(AUTHORIZE_URL, "_blank", "noopener,noreferrer");
  expect(world.oldEngine).toBe("needs_auth");
  expect(onAuthenticated).toHaveBeenCalledWith(SERVER);
  expect(page()).toContain("Already Connected");
});

test("the dialog does not report sign-in as done while the chat engine still reports needs_auth", async () => {
  world.afterSignIn = "needs_auth";
  const { onAuthenticated, onComplete } = await openDialog();
  await until(() => onAuthenticated.mock.calls.length > 0 || page().includes("Retry"));

  expect(world.chatEngine).toBe("needs_auth");
  expect(onAuthenticated).not.toHaveBeenCalled();
  expect(onComplete).not.toHaveBeenCalled();
  expect(page()).not.toContain("Already Connected");
  expect(page()).toContain(`Signed in, but ${SERVER} is still not connected in chats.`);
});

function SettingsDialogs(props: { store: ConnectionsStore; engines: ReturnType<typeof clients> }) {
  const snapshot = useConnectionsStoreSnapshot(props.store);
  return (
    <ConnectionsModals
      client={props.engines.oldEngine}
      chatEngineClient={props.engines.chatEngine}
      projectDir={DIRECTORY}
      reloadBlocked={false}
      activeSessions={[]}
      onForceStopSession={() => {}}
      onReloadEngine={() => {}}
      modalState={{
        mcpAuthModalOpen: snapshot.mcpAuthModalOpen,
        mcpAuthEntry: snapshot.mcpAuthEntry,
        mcpAuthNeedsReload: snapshot.mcpAuthNeedsReload,
      }}
      onCloseMcpAuthModal={() => props.store.closeMcpAuthModal()}
      onMcpAuthenticated={(name) => props.store.recordMcpAuthenticated(name)}
      onCompleteMcpAuthModal={() => props.store.completeMcpAuthModal()}
    />
  );
}

async function signInFromSettings(afterSignIn: Status) {
  world.afterSignIn = afterSignIn;
  const engines = clients();
  const server = createOpenworkServerClient({ baseUrl: BASE, token: "fixture-token" });
  const openworkServer = {
    getSnapshot: () => ({
      openworkServerStatus: "connected",
      openworkServerClient: server,
      openworkServerCapabilities: null,
      openworkServerBaseUrl: BASE,
      openworkServerAuth: { token: "fixture-token" },
    }),
    ensureLocalOpenworkServerClient: async () => server,
  } as unknown as OpenworkServerStore;
  const store = createConnectionsStore({
    checkDesktopAppRestriction: () => false,
    client: () => engines.oldEngine,
    setClient: () => {},
    projectDir: () => DIRECTORY,
    selectedWorkspaceId: () => WORKSPACE,
    selectedWorkspaceRoot: () => DIRECTORY,
    workspaceType: () => "local",
    openworkServer,
    runtimeWorkspaceId: () => WORKSPACE,
    developerMode: () => false,
  });
  const shown: Array<{ settings: string; chat: Status }> = [];
  store.subscribe(() => {
    const settings = store.getSnapshot().mcpStatuses[SERVER]?.status;
    if (settings) shown.push({ settings, chat: world.chatEngine });
  });

  await act(async () => { await store.refreshMcpServers(); });
  expect(store.getSnapshot().mcpStatuses[SERVER]?.status).toBe("needs_auth");
  await act(async () => {
    root?.render(<SettingsDialogs store={store} engines={engines} />);
    await store.authorizeMcp(store.getSnapshot().mcpServers[0]!);
  });
  await until(() => !store.getSnapshot().mcpAuthModalOpen || page().includes("Retry"));
  await until(() => false, 30);
  store.dispose();
  return { shown, settings: store.getSnapshot().mcpStatuses[SERVER]?.status };
}

test("Settings shows the chat engine's status at every step of a sign-in that connects", async () => {
  const { shown, settings } = await signInFromSettings("connected");
  expect(shown.filter((step) => step.settings !== step.chat)).toEqual([]);
  expect(settings).toBe(world.chatEngine);
  expect(settings).toBe("connected");
});

test("Settings shows the chat engine's status at every step of a sign-in that does not connect", async () => {
  const { shown, settings } = await signInFromSettings("needs_auth");
  expect(shown.filter((step) => step.settings !== step.chat)).toEqual([]);
  expect(settings).toBe(world.chatEngine);
  expect(settings).toBe("needs_auth");
});
