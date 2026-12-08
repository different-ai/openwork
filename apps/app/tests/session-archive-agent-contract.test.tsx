/** @jsxImportSource react */
import { afterAll, afterEach, describe, expect, jest, mock, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, useLocation, useNavigate } from "react-router";
import { workspaceSessionRoute } from "../src/react-app/shell/workspace-routes";

import type { ResolvedWorkspaceEndpoint } from "../src/app/lib/workspace-endpoint";
import type { ArchiveSessionOptions, ArchiveSessionOutcome } from "../src/react-app/domains/session/sidebar/use-session-archive";
import type { RouteSession, RouteWorkspace } from "../src/react-app/shell/route-workspaces";
import type { OpenworkControlAPI, OpenworkControlAction } from "../src/react-app/shell/control/control-provider";

mock.module("../src/react-app/domains/cloud/desktop-config-provider", () => ({
  useCheckDesktopRestriction: () => () => false,
  useDesktopRestriction: () => false,
}));
mock.module("../src/react-app/domains/cloud/den-auth-provider", () => ({ useDenAuth: () => ({ isSignedIn: false }) }));

// The archive hook talks to a real (fake) engine over HTTP; happy-dom's fetch
// polyfill cannot parse Bun.serve responses, so keep the runtime's fetch.
const nativeFetch = globalThis.fetch;
const NativeResponse = globalThis.Response;
const NativeRequest = globalThis.Request;
const NativeAbortController = globalThis.AbortController;
const NativeAbortSignal = globalThis.AbortSignal;
const ownedDom = typeof window === "undefined";
if (ownedDom) GlobalRegistrator.register({ url: "http://localhost/" });
Object.defineProperty(globalThis, "fetch", { configurable: true, value: nativeFetch });
Object.defineProperty(window, "fetch", { configurable: true, value: nativeFetch });
Object.defineProperty(globalThis, "Request", { configurable: true, value: NativeRequest });
Object.defineProperty(globalThis, "AbortController", { configurable: true, value: NativeAbortController });
Object.defineProperty(globalThis, "AbortSignal", { configurable: true, value: NativeAbortSignal });
// Base UI picks its layout-effect shim at module load, so the app must be
// imported after the DOM exists or the dialog portal never mounts.
const [
  { createOpenworkServerClient },
  { toast },
  { isWorkingStatus, listControlSessions },
  { useSessionArchive },
  { OpenworkControlProvider, useControlAction },
] = await Promise.all([
  import("../src/app/lib/openwork-server"),
  import("../src/components/ui/sonner"),
  import("../src/react-app/domains/session/control/list-control-sessions"),
  import("../src/react-app/domains/session/sidebar/use-session-archive"),
  import("../src/react-app/shell/control/control-provider"),
]);
const { createClient } = await import("../src/app/lib/opencode");
const { sessionWorkHeld } = await import("../src/app/lib/opencode-interruption");
const { useSessionControlActions } = await import("../src/react-app/domains/session/control/session-control-actions");
const { useSessionManagementStore } = await import("../src/react-app/domains/session/sidebar/session-management-store");
const { useSessionActivityStore } = await import("../src/react-app/domains/session/status/session-activity-store");
const { useBackgroundJobStore } = await import("../src/react-app/domains/session/status/background-job-store");
const { addBackgroundShell, useBackgroundShellStore } = await import("../src/react-app/domains/session/status/background-shell-store");
const { buildParentSideChats } = await import("../src/react-app/domains/session/sidebar/parent-side-chats");
const { useWorkbenchStore, workbenchSessionKey } = await import("../src/react-app/domains/session/chat/workbench-store");
const actEnvironment = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  jest.useRealTimers();
});
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", actEnvironment);
  if (ownedDom) await GlobalRegistrator.unregister();
});

async function settle(ms = 20) {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
}

async function until(predicate: () => boolean, label: string) {
  const deadline = Date.now() + 3_000;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await settle(10);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

describe("session.list_sessions exposes live activity", () => {
  test("entries carry status and working from the same source as the sidebar", () => {
    const listed = listControlSessions({}, {
      workspaces: [{ id: "ws", name: "Main" }],
      sessionsByWorkspaceId: { ws: [
        { id: "busy", title: "Busy", time: { updated: 3 } },
        { id: "asks", title: "Asks", time: { updated: 2 } },
        { id: "done", title: "Done", time: { updated: 1 } },
        { id: "failed", title: "Failed", time: { updated: 0 } },
      ] },
      pinnedIds: [],
      statusFor: (_workspaceId, sessionId) => (
        sessionId === "busy" ? "responding" : sessionId === "asks" ? "waiting" : sessionId === "failed" ? "error" : "idle"
      ),
    });
    expect(listed.map(({ sessionId, status, working }) => ({ sessionId, status, working }))).toEqual([
      { sessionId: "busy", status: "responding", working: true },
      { sessionId: "asks", status: "waiting", working: true },
      { sessionId: "done", status: "idle", working: false },
      { sessionId: "failed", status: "error", working: false },
    ]);
  });

  test("entries carry the session's bound model and reasoning effort from the engine record", () => {
    const listed = listControlSessions({}, {
      workspaces: [{ id: "ws", name: "Main" }],
      sessionsByWorkspaceId: { ws: [
        // The engine writes {id, providerID, variant}; agents read {providerId, modelId, variant}.
        { id: "high", title: "High", time: { updated: 4 }, model: { id: "claude-fable-5-1", providerID: "lpr_test", variant: "high" } },
        { id: "default", title: "Default", time: { updated: 3 }, model: { id: "gpt-6-astra", providerID: "openai", variant: "default" } },
        { id: "unbound", title: "Unbound", time: { updated: 2 } },
        { id: "partial", title: "Partial", time: { updated: 1 }, model: { providerID: "openai" } },
      ] },
      pinnedIds: [],
      statusFor: () => "idle",
    });
    expect(listed.map(({ sessionId, model }) => ({ sessionId, model }))).toEqual([
      { sessionId: "high", model: { providerId: "lpr_test", modelId: "claude-fable-5-1", variant: "high" } },
      { sessionId: "default", model: { providerId: "openai", modelId: "gpt-6-astra", variant: null } },
      { sessionId: "unbound", model: null },
      { sessionId: "partial", model: null },
    ]);
  });

  test("only finished or failed turns are safe to archive without Stop", () => {
    expect(["thinking", "responding", "waiting", "compacting"].map(isWorkingStatus)).toEqual([true, true, true, true]);
    expect(["idle", "error"].map(isWorkingStatus)).toEqual([false, false]);
  });
});

describe("control bridge contract: channel and structured codes", () => {
  async function mountAction(action: OpenworkControlAction): Promise<OpenworkControlAPI> {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    function Register() {
      useControlAction(action);
      return null;
    }
    await act(async () => root.render(
      <MemoryRouter><OpenworkControlProvider><Register /></OpenworkControlProvider></MemoryRouter>,
    ));
    cleanups.push(async () => { await act(async () => root.unmount()); host.remove(); });
    const api = window.__openworkControl;
    if (!api) throw new Error("control API was not published");
    return api;
  }

  test("actions learn whether an agent bridge or the window issued the command", async () => {
    const seen: boolean[] = [];
    const api = await mountAction({
      id: "test.channel",
      label: "Channel",
      sideEffect: "mutation",
      execute: (_args, helpers) => { seen.push(helpers.bridged); return { ok: true }; },
    });
    await act(async () => {
      expect(await api.command({ id: "test.channel", origin: { sessionId: "ses_requester" } })).toMatchObject({ ok: true });
      expect(await api.execute("test.channel")).toMatchObject({ ok: true });
    });
    expect(seen).toEqual([true, false]);
  });

  test("an action's structured code and hint reach the bridge unchanged", async () => {
    const api = await mountAction({
      id: "test.coded",
      label: "Coded",
      sideEffect: "mutation",
      execute: () => ({ ok: false, code: "target_working", error: "Busy elsewhere.", hint: "Stop it first." }),
    });
    await act(async () => {
      expect(await api.command({ id: "test.coded", origin: { sessionId: "ses_requester" } })).toMatchObject({
        ok: false,
        code: "target_working",
        error: "Busy elsewhere.",
        hint: "Stop it first.",
      });
      expect(await api.execute("test.coded")).toMatchObject({ ok: false, code: "target_working", hint: "Stop it first." });
    });
  });

  test("unknown codes fall back to failed so the schema stays closed", async () => {
    const api = await mountAction({
      id: "test.odd",
      label: "Odd",
      sideEffect: "mutation",
      execute: () => ({ ok: false, code: "made_up", error: "Nope." }),
    });
    await act(async () => {
      expect(await api.command({ id: "test.odd" })).toMatchObject({ ok: false, code: "failed", error: "Nope." });
    });
  });
});

describe("session.archive", () => {
  const directory = "/tmp/archive-contract";
  type Engine = { baseUrl: string; busy: Set<string>; children: Record<string, string[]>; requests: string[]; respond: (request: Request) => Response };

  function startEngine(): Engine {
    const engine: Engine = {
      baseUrl: "", busy: new Set(), children: {}, requests: [],
      respond(request) {
        const url = new URL(request.url);
        engine.requests.push(url.pathname);
        if (url.pathname === "/path") return NativeResponse.json({ directory });
        if (url.pathname === "/session/status") {
          return NativeResponse.json(Object.fromEntries([...engine.busy].map((id) => [id, { type: "busy" }])));
        }
        if (url.pathname === "/permission" || url.pathname === "/question") return NativeResponse.json([]);
        const session = /^\/session\/([^/]+)(\/(children|message|abort))?$/.exec(url.pathname);
        if (session) {
          const [, id, , sub] = session;
          if (sub === "abort") {
            engine.busy.delete(id);
            return NativeResponse.json(true);
          }
          if (sub === "children") {
            return NativeResponse.json((engine.children[id] ?? []).map((child) => ({ id: child, parentID: id, directory, title: child, time: { created: 1, updated: 1 } })));
          }
          if (sub === "message") return NativeResponse.json([]);
          return NativeResponse.json({ id, directory, title: id, time: { created: 1, updated: 1 } });
        }
        return NativeResponse.json({ message: "not found" }, { status: 404 });
      },
    };
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: engine.respond });
    engine.baseUrl = `http://127.0.0.1:${server.port}`;
    cleanups.push(() => server.stop(true));
    return engine;
  }

  function session(id: string, title: string, updated: number): RouteSession {
    return { id, slug: id, projectID: "prj", directory, title, version: "1", time: { created: 1, updated } };
  }

  async function mountArchive(engine: Pick<Engine, "baseUrl">, sessions: RouteSession[], hooks: {
    reloadWorkspaceSessions?: () => Promise<unknown>;
    onArchivedChange?: (workspaceId: string, sessionId: string, archived: boolean) => void;
    otherOwner?: { engine: Engine; sessions: RouteSession[] };
    selectedSessionId?: string;
    parentSideChats?: boolean;
    sidebarExclusions?: Parameters<typeof buildParentSideChats>[1];
    runtimeWorkspaceId?: string;
  } = {}) {
    const workspace: RouteWorkspace = {
      id: "ws", name: "Client A / Production", displayNameResolved: "Client A / Production", path: directory, preset: "starter", workspaceType: "local",
    };
    const endpoint: ResolvedWorkspaceEndpoint = {
      baseUrl: engine.baseUrl,
      token: "",
      workspaceId: "ws",
      client: createOpenworkServerClient({ baseUrl: engine.baseUrl }),
      mountedBaseUrl: engine.baseUrl,
      opencodeBaseUrl: engine.baseUrl,
    };
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    let archiveSession: ((sessionId: string, archived: boolean, options?: ArchiveSessionOptions) => Promise<ArchiveSessionOutcome>) | null = null;
    let archiveInWorkspace: ReturnType<typeof useSessionArchive>["archiveSessionInWorkspace"] = async () => ({ kind: "cancelled" });
    let rendered = { pathname: "", archived: false };
    let navigateTo = (_sessionId: string) => {};
    function Harness() {
      const { pathname } = useLocation();
      const navigate = useNavigate();
      const selectedSessionId = pathname.split("/")[4] ?? null;
      const [preview, setPreview] = useState<boolean | null>(null);
      const [confirmed, setConfirmed] = useState(false);
      rendered = { pathname, archived: preview ?? confirmed };
      navigateTo = id => navigate(workspaceSessionRoute("ws", id));
      const archive = useSessionArchive({
        workspaces: hooks.otherOwner ? [workspace, { ...workspace, id: "other", name: "Other workspace" }] : [workspace],
        sessionsByWorkspaceId: { ws: sessions, ...(hooks.otherOwner ? { other: hooks.otherOwner.sessions } : {}) },
        endpointForSessionWorkspace: (owner) => owner.id === "other" && hooks.otherOwner
          ? { ...endpoint, workspaceId: "other", opencodeBaseUrl: hooks.otherOwner.engine.baseUrl } : endpoint,
        selectedWorkspaceId: "ws",
        selectedSessionId,
        draftScope: null,
        ownedSideChatsForArchive: hooks.parentSideChats ? (_workspaceId, id) => buildParentSideChats(sessions, hooks.sidebarExclusions).archiveOrder(id) : undefined,
        navigateToWorkspaceSession: (workspaceId, id, options) => navigate(workspaceSessionRoute(workspaceId, id), options),
        reloadWorkspaceSessions: hooks.reloadWorkspaceSessions ?? (async () => undefined),
        previewArchivedChange: (_workspaceId, _sessionId, archived) => {
          if (hooks.selectedSessionId) setPreview(archived);
          return () => { if (hooks.selectedSessionId) setPreview(null); };
        },
        onArchivedChange: (workspaceId, sessionId, archived) => {
          if (hooks.selectedSessionId) setConfirmed(archived);
          hooks.onArchivedChange?.(workspaceId, sessionId, archived);
        },
      });
      useSessionControlActions({
        workspaces: [workspace], sessionsByWorkspaceId: { ws: sessions }, selectedWorkspaceId: "ws",
        selectedWorkspaceRoot: directory, selectedSessionId: null, canCreateTask: false,
        openworkClient: endpoint.client, opencodeClient: createClient(engine.baseUrl),
        endpointForWorkspace: () => hooks.runtimeWorkspaceId ? { ...endpoint, workspaceId: hooks.runtimeWorkspaceId } : endpoint,
        navigateToSession: () => {}, navigateToSessionRoot: () => {},
        createTaskInWorkspace: () => null, openModelPicker: () => {}, refreshRouteState: () => {}, reloadWorkspaceSessions: async () => {},
        archiveSession: archive.archiveSession,
      });
      useEffect(() => { archiveSession = archive.archiveSession; archiveInWorkspace = archive.archiveSessionInWorkspace; });
      return archive.archiveDialog;
    }
    await act(async () => root.render(<MemoryRouter initialEntries={[workspaceSessionRoute("ws", hooks.selectedSessionId)]}>
      <OpenworkControlProvider><Harness /></OpenworkControlProvider>
    </MemoryRouter>));
    const unmount = async () => { await act(async () => root.unmount()); host.remove(); };
    cleanups.push(unmount);
    if (!archiveSession) throw new Error("archive hook did not mount");
    return Object.assign(archiveSession, { unmount, inWorkspace: archiveInWorkspace, rendered: () => rendered, navigateTo: (id: string) => navigateTo(id) });
  }

  function stubFetch(engine: Engine, intercept: (request: Request, requests: Request[]) => Response | Promise<Response> | undefined = () => undefined) {
    const requests: Request[] = [];
    const fetch = spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const request = new Request(input, init);
      requests.push(request);
      return Promise.resolve(intercept(request, requests) ?? engine.respond(request));
    });
    const undo = spyOn(toast, "undo").mockImplementation(() => "");
    cleanups.push(() => { fetch.mockRestore(); undo.mockRestore(); });
    return requests;
  }

  async function flush() {
    await act(async () => { for (let index = 0; index < 200; index += 1) await Promise.resolve(); });
  }

  async function advance(ms: number) {
    await act(async () => { jest.advanceTimersByTime(ms); });
    await flush();
  }

  const errors = spyOn(toast, "error").mockImplementation(() => "");
  cleanups.push(() => { errors.mockClear(); });
  const dialog = () => document.querySelector('[role="alertdialog"]');
  const dialogText = () => dialog()?.textContent ?? "";

  test("list_sessions counts runtime-scoped shell and job activity under the desktop workspace", async () => {
    const engine = startEngine();
    const runtimeWorkspaceId = "runtime_workspace";
    const shells = useBackgroundShellStore.getState();
    const jobs = useBackgroundJobStore.getState();
    const originalShells = shells.booksByWorkspaceId;
    const originalJobs = jobs.jobsByWorkspaceId;
    cleanups.push(() => {
      useBackgroundShellStore.setState({ booksByWorkspaceId: originalShells });
      useBackgroundJobStore.setState({ jobsByWorkspaceId: originalJobs });
    });
    shells.update(runtimeWorkspaceId, (book) => addBackgroundShell(book, {
      id: "sh_test", sessionId: "ses_shell", command: "review", startedAt: 1, observedAt: 1,
    }));
    jobs.update(runtimeWorkspaceId, () => [{ sessionId: "ses_job", job: { id: "cm_test", kind: "codemode", label: "Review notes", startedAt: 1 } }]);
    await mountArchive(engine, [session("ses_shell", "Shell", 3), session("ses_job", "Job", 2), session("ses_idle", "Idle", 1)], { runtimeWorkspaceId });
    const api = window.__openworkControl;
    if (!api) throw new Error("control API was not published");
    await act(async () => {
      expect(await api.execute("session.list_sessions")).toMatchObject({ ok: true, result: [
        { sessionId: "ses_shell", working: true }, { sessionId: "ses_job", working: true }, { sessionId: "ses_idle", working: false },
      ] });
    });
  });

  test("an agent archiving another working session is refused through its own channel: no dialog, nothing stopped", async () => {
    const engine = startEngine();
    engine.busy.add("ses_target");
    const archive = await mountArchive(engine, [session("ses_target", "Payroll import", 2), session("ses_requester", "Ops audit", 3)]);
    let outcome: ArchiveSessionOutcome | null = null;
    void archive("ses_target", true, { requester: { sessionId: "ses_requester" }, refuseWorking: true }).then((value) => { outcome = value; });
    await until(() => outcome !== null, "agent archive to resolve");
    expect(outcome).toEqual({ kind: "target_working", sessionId: "ses_target", title: "Payroll import" });
    expect(dialog()).toBeNull();
    expect(engine.requests.some((path) => path.endsWith("/abort"))).toBe(false);
    expect(errors).not.toHaveBeenCalled();
  });

  test("a session archiving itself, or its parent, mid-turn is refused without probing activity", async () => {
    const engine = startEngine();
    engine.busy.add("ses_parent").add("ses_child");
    engine.children.ses_parent = ["ses_child"];
    const archive = await mountArchive(engine, [session("ses_parent", "Parent work", 1)]);
    for (const requester of ["ses_parent", "ses_child"]) {
      let outcome: ArchiveSessionOutcome | null = null;
      void archive("ses_parent", true, { requester: { sessionId: requester }, refuseWorking: true }).then((value) => { outcome = value; });
      await until(() => outcome !== null, `self-archive from ${requester} to resolve`);
      expect(outcome).toEqual({ kind: "self_archive_while_working", sessionId: "ses_parent", title: "Parent work" });
      expect(dialog()).toBeNull();
    }
    expect(engine.requests.filter((path) => path === "/session/status")).toEqual([]);
    expect(engine.requests.some((path) => path.endsWith("/abort"))).toBe(false);
  });

  test.each(["tree", "messages", "recheck", "status", "tree_recheck", "patch"])("bounds a non-cooperating %s, releases holds, and never archives from late preflight", async (stage) => {
    const engine = startEngine();
    const late = Promise.withResolvers<Response>();
    const changes: boolean[] = [];
    const archive = await mountArchive(engine, [session("ses_target", "Archive target", 2)], {
      onArchivedChange: (_workspaceId, _sessionId, archived) => { changes.push(archived); },
    });
    let blocked: Request | undefined;
    const requests = stubFetch(engine, (request, seen) => {
      if (blocked) return undefined;
      const path = new URL(request.url).pathname;
      const messageReads = seen.filter(item => new URL(item.url).pathname.endsWith("/message")).length;
      const matchingReads = seen.filter(item => new URL(item.url).pathname === path && item.method === "GET").length;
      if ((stage === "tree" && path === "/session/ses_target" && request.method === "GET")
        || (stage === "messages" && path.endsWith("/message"))
        || (stage === "recheck" && path.endsWith("/message") && messageReads === 2)
        || (stage === "status" && path === "/session/status" && matchingReads === 2)
        || (stage === "tree_recheck" && path === "/session/ses_target" && matchingReads === 2)
        || (stage === "patch" && request.method === "PATCH")) {
        blocked = request;
        return late.promise;
      }
    });
    jest.useFakeTimers();
    let outcome: ArchiveSessionOutcome | undefined;
    void archive("ses_target", true, { refuseWorking: true }).then(value => { outcome = value; });
    await flush();
    expect(blocked).toBeDefined();
    expect(sessionWorkHeld(engine.baseUrl, "ses_target")).toBe(stage !== "tree" && stage !== "messages");
    await advance(3_499);
    expect(outcome).toBeUndefined();
    await advance(1);
    expect(outcome).toMatchObject({ kind: stage === "patch" ? "archive_outcome_unknown" : "verification_failed", message: expect.stringContaining("timed out") });
    expect(blocked?.signal.aborted).toBe(true);
    expect(sessionWorkHeld(engine.baseUrl, "ses_target")).toBe(false);
    if (!blocked) throw new Error("Missing stalled request");
    late.resolve(engine.respond(blocked));
    await flush();
    expect(requests.filter(request => request.method === "PATCH")).toHaveLength(stage === "patch" ? 1 : 0);
    expect(changes).toEqual([]);
    engine.busy.add("ses_target");
    let retry: ArchiveSessionOutcome | undefined;
    void archive("ses_target", true, { refuseWorking: true }).then(value => { retry = value; });
    await flush();
    expect(retry?.kind).toBe("target_working");
  });

  test("bounds a stalled preflight response body without a late PATCH", async () => {
    const engine = startEngine();
    const archive = await mountArchive(engine, [session("ses_target", "Archive target", 2)]);
    let body: ReadableStreamDefaultController<Uint8Array> | undefined;
    const requests = stubFetch(engine, request => {
      if (new URL(request.url).pathname.endsWith("/message")) return new NativeResponse(new ReadableStream<Uint8Array>({
        start(controller) { body = controller; },
      }), { headers: { "Content-Type": "application/json" } });
    });
    jest.useFakeTimers();
    let outcome: ArchiveSessionOutcome | undefined;
    void archive("ses_target", true, { refuseWorking: true }).then(value => { outcome = value; });
    await flush();
    expect(body).toBeDefined();
    await advance(3_500);
    expect(outcome?.kind).toBe("verification_failed");
    body?.enqueue(new TextEncoder().encode("[]"));
    body?.close();
    await flush();
    expect(requests.some(request => request.method === "PATCH")).toBe(false);
    expect(sessionWorkHeld(engine.baseUrl, "ses_target")).toBe(false);
  });

  test("the human path remains bounded at its existing 15-second budget", async () => {
    const engine = startEngine();
    const archive = await mountArchive(engine, [session("ses_target", "Archive target", 2)]);
    let body: ReadableStreamDefaultController<Uint8Array> | undefined;
    const requests = stubFetch(engine, request => new URL(request.url).pathname.endsWith("/message")
      ? new NativeResponse(new ReadableStream<Uint8Array>({ start(controller) { body = controller; } }), {
        headers: { "Content-Type": "application/json" },
      }) : undefined);
    jest.useFakeTimers();
    let outcome: ArchiveSessionOutcome | undefined;
    void archive("ses_target", true).then(value => { outcome = value; });
    await flush();
    await advance(14_999);
    expect(outcome).toBeUndefined();
    await advance(1);
    expect(outcome?.kind).toBe("verification_failed");
    expect(requests.some(request => request.method === "PATCH")).toBe(false);
    body?.enqueue(new TextEncoder().encode("[]"));
    body?.close();
    await flush();
  });

  test.each(["cancel", "unmount"])("%s settles a stalled archive and prevents a late PATCH", async (action) => {
    const engine = startEngine();
    const archive = await mountArchive(engine, [session("ses_target", "Archive target", 2)]);
    const late = Promise.withResolvers<Response>();
    const requests = stubFetch(engine, request => new URL(request.url).pathname.endsWith("/message") ? late.promise : undefined);
    const controller = new AbortController();
    let outcome: ArchiveSessionOutcome | undefined;
    void archive("ses_target", true, { refuseWorking: true, signal: controller.signal }).then(value => { outcome = value; });
    await flush();
    if (action === "cancel") controller.abort(new Error("Caller cancelled verification"));
    else await archive.unmount();
    await flush();
    expect(outcome?.kind).toBe("verification_failed");
    expect(requests.find(request => new URL(request.url).pathname.endsWith("/message"))?.signal.aborted).toBe(true);
    late.resolve(NativeResponse.json([]));
    await flush();
    expect(requests.some(request => request.method === "PATCH")).toBe(false);
  });

  test("unmount after PATCH dispatch reports unknown rather than cancellation", async () => {
    const engine = startEngine();
    const changes: boolean[] = [];
    const archive = await mountArchive(engine, [session("ses_target", "Archive target", 2)], {
      onArchivedChange: (_workspaceId, _sessionId, archived) => { changes.push(archived); },
    });
    const late = Promise.withResolvers<Response>();
    const requests = stubFetch(engine, request => request.method === "PATCH" ? late.promise : undefined);
    let outcome: ArchiveSessionOutcome | undefined;
    void archive("ses_target", true, { refuseWorking: true }).then(value => { outcome = value; });
    await flush();
    const patch = requests.find(request => request.method === "PATCH");
    expect(patch).toBeDefined();
    await archive.unmount();
    await flush();
    expect(outcome?.kind).toBe("archive_outcome_unknown");
    expect(patch?.signal.aborted).toBe(true);
    expect(sessionWorkHeld(engine.baseUrl, "ses_target")).toBe(false);
    late.resolve(NativeResponse.json(session("ses_target", "Archive target", 2)));
    await flush();
    expect(changes).toEqual([]);
    expect(requests.filter(request => request.method === "PATCH")).toHaveLength(1);
  });

  test("confirmed human archive releases Stop and reports an unknown PATCH without claiming not archived", async () => {
    const engine = startEngine();
    engine.busy.add("ses_target");
    const archive = await mountArchive(engine, [session("ses_target", "Archive target", 2)]);
    let body: ReadableStreamDefaultController<Uint8Array> | undefined;
    const requests = stubFetch(engine, request => request.method === "PATCH"
      ? new NativeResponse(new ReadableStream<Uint8Array>({ start(controller) { body = controller; } }), {
        headers: { "Content-Type": "application/json" },
      }) : undefined);
    let outcome: ArchiveSessionOutcome | undefined;
    void archive("ses_target", true).then(value => { outcome = value; });
    await until(() => dialog() !== null, "human confirmation");
    const confirm = [...document.querySelectorAll("button")].find(button => button.textContent?.trim() === "Stop and archive");
    if (!confirm) throw new Error("Missing Stop and archive");
    jest.useFakeTimers();
    await act(async () => { confirm.click(); });
    await flush();
    expect(body).toBeDefined();
    expect(outcome).toBeUndefined();
    expect(sessionWorkHeld(engine.baseUrl, "ses_target")).toBe(true);
    await advance(15_000);
    expect(outcome?.kind).toBe("archive_outcome_unknown");
    expect(dialogText()).toContain("Archive outcome is unknown");
    expect(dialogText()).not.toContain("has not been archived");
    expect(document.querySelector('button[disabled]')).toBeNull();
    expect(sessionWorkHeld(engine.baseUrl, "ses_target")).toBe(false);
    body?.enqueue(new TextEncoder().encode(JSON.stringify(session("ses_target", "Archive target", 2))));
    body?.close();
    await flush();
    expect(requests.filter(request => request.method === "PATCH")).toHaveLength(1);
  });

  test("an idle selection leaves the active list and route before verification, PATCH, or refresh", async () => {
    const engine = startEngine();
    const id = "ses_target";
    const preflight = Promise.withResolvers<Response>();
    const patch = Promise.withResolvers<Response>();
    const refresh = Promise.withResolvers<void>();
    const archive = await mountArchive(engine, [session(id, "Archive target", 1)], {
      selectedSessionId: id,
      reloadWorkspaceSessions: () => refresh.promise,
    });
    const requests = stubFetch(engine, request => request.method === "PATCH" ? patch.promise
      : new URL(request.url).pathname.endsWith("/message") ? preflight.promise.then(() => NativeResponse.json([])) : undefined);
    let outcome: ArchiveSessionOutcome | undefined;
    await act(async () => { void archive.inWorkspace("ws", id, true).then(value => { outcome = value; }); });
    expect(archive.rendered()).toEqual({ archived: true, pathname: workspaceSessionRoute("ws") });
    expect(requests.some(request => request.method === "PATCH")).toBe(false);
    preflight.resolve(NativeResponse.json([]));
    await until(() => requests.some(request => request.method === "PATCH"), "PATCH dispatch");
    expect(outcome).toBeUndefined();
    expect(archive.rendered().archived).toBe(true);
    patch.resolve(NativeResponse.json(session(id, "Archive target", 2)));
    await until(() => outcome?.kind === "done", "success before refresh");
    expect(archive.rendered()).toEqual({ archived: true, pathname: workspaceSessionRoute("ws") });
    refresh.resolve();
  });

  test("a locally known working selection stays open while the stop requirement is verified", async () => {
    const engine = startEngine();
    const id = "ses_target";
    engine.busy.add(id);
    const activity = useSessionActivityStore.getState();
    activity.setRunStatus("ws", id, { type: "busy" });
    cleanups.push(() => activity.removeSession("ws", id));
    const preflight = Promise.withResolvers<Response>();
    const archive = await mountArchive(engine, [session(id, "Archive target", 1)], { selectedSessionId: id });
    const requests = stubFetch(engine, request => new URL(request.url).pathname.endsWith("/message") ? preflight.promise : undefined);
    await act(async () => { void archive.inWorkspace("ws", id, true); });
    expect(archive.rendered()).toEqual({ archived: false, pathname: workspaceSessionRoute("ws", id) });
    preflight.resolve(NativeResponse.json([]));
    await until(() => dialog() !== null, "Stop and archive confirmation");
    expect(archive.rendered()).toEqual({ archived: false, pathname: workspaceSessionRoute("ws", id) });
    expect(requests.some(request => request.method === "PATCH")).toBe(false);
  });

  test.each([false, true])("PATCH failure restores the row without hijacking later navigation (%s)", async (leave) => {
    const engine = startEngine();
    const id = "ses_target";
    const patch = Promise.withResolvers<Response>();
    const archive = await mountArchive(engine, [session(id, "Archive target", 1)], { selectedSessionId: id });
    const requests = stubFetch(engine, request => request.method === "PATCH" ? patch.promise : undefined);
    let outcome: ArchiveSessionOutcome | undefined;
    await act(async () => { void archive.inWorkspace("ws", id, true).then(value => { outcome = value; }); });
    await until(() => requests.some(request => request.method === "PATCH"), "PATCH dispatch");
    expect(archive.rendered()).toEqual({ archived: true, pathname: workspaceSessionRoute("ws") });
    if (leave) await act(async () => archive.navigateTo("ses_elsewhere"));
    patch.resolve(NativeResponse.json({ message: "Engine unavailable for archive" }, { status: 503 }));
    await until(() => outcome?.kind === "archive_outcome_unknown", "archive failure");
    expect(archive.rendered()).toEqual({ archived: false, pathname: workspaceSessionRoute("ws", leave ? "ses_elsewhere" : id) });
  });

  test.each(["cache", "reload"])("a known successful PATCH reconciles locally even when %s never settles", async (stage) => {
    const engine = startEngine();
    const reload = Promise.withResolvers<void>();
    if (stage === "cache") {
      const sync = await import("../src/react-app/domains/session/sync/session-sync");
      const apply = spyOn(sync, "applySessionArchived").mockImplementation(() => reload.promise);
      cleanups.push(() => { apply.mockRestore(); });
    }
    const changes: boolean[] = [];
    const archive = await mountArchive(engine, [session("ses_target", "Archive target", 2)], {
      reloadWorkspaceSessions: () => reload.promise,
      onArchivedChange: (_workspaceId, _sessionId, archived) => { changes.push(archived); },
    });
    const requests = stubFetch(engine);
    await act(async () => { useSessionManagementStore.getState().togglePin("ses_target"); });
    cleanups.push(async () => { await act(async () => {
      if (useSessionManagementStore.getState().pinnedIds.includes("ses_target")) useSessionManagementStore.getState().togglePin("ses_target");
    }); });
    jest.useFakeTimers();
    let outcome: ArchiveSessionOutcome | undefined;
    void archive("ses_target", true, { refuseWorking: true }).then(value => { outcome = value; });
    await flush();
    expect(outcome?.kind).toBe(stage === "cache" ? undefined : "done");
    expect(changes).toEqual([true]);
    expect(requests.filter(request => request.method === "PATCH")).toHaveLength(1);
    expect(useSessionManagementStore.getState().pinnedIds).toContain("ses_target");
    await advance(3_500);
    expect(outcome?.kind).toBe("done");
    expect(sessionWorkHeld(engine.baseUrl, "ses_target")).toBe(false);
    engine.busy.add("ses_target");
    let retry: ArchiveSessionOutcome | undefined;
    void archive("ses_target", true, { refuseWorking: true }).then(value => { retry = value; });
    await flush();
    expect(retry?.kind).toBe("target_working");
    reload.resolve();
    await flush();
    expect(changes).toEqual([true]);
  });

  test("a stalled bridged archive returns its real deadline error before five seconds including choreography", async () => {
    const engine = startEngine();
    await mountArchive(engine, [session("ses_target", "Archive target", 2)]);
    const late = Promise.withResolvers<Response>();
    const requests = stubFetch(engine, request => new URL(request.url).pathname.endsWith("/message") ? late.promise : undefined);
    const api = window.__openworkControl;
    if (!api) throw new Error("control API was not published");
    const started = performance.now();
    let result: unknown;
    await act(async () => { result = await api.command({ id: "session.archive", args: { sessionId: "ses_target", archived: true } }); });
    expect(performance.now() - started).toBeLessThan(5_000);
    expect(result).toMatchObject({ ok: false, code: "verification_failed", error: "Archive operation timed out before it could be confirmed." });
    late.resolve(NativeResponse.json([]));
    await flush();
    expect(requests.some(request => request.method === "PATCH")).toBe(false);
  }, 7_000);

  test.each(["preflight", "patch"])("the real archive control action preserves the %s error through bridge choreography", async (stage) => {
    const engine = startEngine();
    await mountArchive(engine, [session("ses_target", "Archive target", 2)]);
    stubFetch(engine, request => {
      if ((stage === "preflight" && new URL(request.url).pathname.endsWith("/message"))
        || (stage === "patch" && request.method === "PATCH")) {
        return NativeResponse.json({ message: "Engine unavailable for archive" }, { status: 503 });
      }
    });
    const api = window.__openworkControl;
    if (!api) throw new Error("control API was not published");
    const start = Date.now();
    let result: unknown;
    await act(async () => { result = await api.command({ id: "session.archive", args: { sessionId: "ses_target", archived: true } }); });
    expect(Date.now() - start).toBeLessThan(5_000);
    if (!result || typeof result !== "object" || !("error" in result) || typeof result.error !== "string") throw new Error("Missing archive failure");
    expect(result.error).toContain("Engine unavailable for archive");
    if (stage === "patch") expect(result.error).toContain("outcome is unknown");
    expect(result).toMatchObject({ ok: false, code: stage === "patch" ? "archive_outcome_unknown" : "verification_failed" });
  });

  test.each([true, false])("explicit human owner and Undo never pick the first workspace with the same session id (archive=%s)", async (archived) => {
    const first = startEngine();
    const owner = startEngine();
    const changes: { workspaceId: string; sessionId: string; archived: boolean }[] = [];
    const originalPins = useSessionManagementStore.getState().pinnedIds;
    useSessionManagementStore.setState({ pinnedIds: ["same"] });
    cleanups.push(() => useSessionManagementStore.setState({ pinnedIds: originalPins }));
    const undo = spyOn(toast, "undo").mockImplementation(() => "");
    cleanups.push(() => undo.mockRestore());
    const archive = await mountArchive(first, [session("same", "Wrong owner", 1)], {
      otherOwner: { engine: owner, sessions: [session("same", "Captured owner", 2)] },
      onArchivedChange: (workspaceId, sessionId, archived) => { changes.push({ workspaceId, sessionId, archived }); },
    });
    let result: ArchiveSessionOutcome | undefined;
    void archive.inWorkspace("other", "same", archived).then(value => { result = value; });
    await until(() => result !== undefined, "explicit-owner archive/restore");
    expect(result).toEqual({ kind: "done" });
    expect(first.requests).toEqual([]);
    expect(changes).toEqual([{ workspaceId: "other", sessionId: "same", archived }]);
    expect(useSessionManagementStore.getState().pinnedIds).toEqual(["same"]);
    if (archived) expect(undo.mock.calls[0]?.[0]).toMatchObject({ props: { title: expect.stringContaining("Captured owner") } });
    const undoAction = undo.mock.calls[0]?.[1].undo.onClick;
    if (!undoAction) throw new Error("Archive did not offer Undo");
    await act(async () => { undoAction(); });
    await until(() => changes.length === 2, "Undo restores the captured owner");
    expect(changes[1]).toEqual({ workspaceId: "other", sessionId: "same", archived: !archived });
    expect(first.requests).toEqual([]);
    expect(await archive.inWorkspace("missing", "same", true)).toMatchObject({ kind: "verification_failed" });
    expect(await archive.inWorkspace("", "same", true)).toMatchObject({ kind: "verification_failed" });
    expect(first.requests).toEqual([]);
  });

  test.each([false, true])("archive includes only owned chats when enabled (parentSideChats=%s)", async parentSideChats => {
    const engine = startEngine();
    const sessions = [session("main", "Main", 1), {
      ...session("owned", "Owned", 2), openworkSessionLink: { kind: "side" as const, parentID: "main", owned: true as const },
    }, session("existing", "Existing", 3),
      { ...session("old", "Pre-flag split", 4), openworkSessionLink: { kind: "side" as const, parentID: "main" } },
      { ...session("pinned", "Pinned", 5), openworkSessionLink: { kind: "side" as const, parentID: "main", owned: true as const } },
      { ...session("grouped", "Grouped", 6), openworkSessionLink: { kind: "side" as const, parentID: "main", owned: true as const } }];
    const changes: [string, boolean][] = [];
    const tabs = sessions.map(({ id, title }) => ({ workspaceId: "ws", sessionId: id, title }));
    const main = tabs[0];
    if (!main) throw new Error("No primary tab");
    useWorkbenchStore.setState({ tabs, primary: main, sideChats: { [workbenchSessionKey(main)]: tabs.slice(1) } });
    cleanups.push(() => useWorkbenchStore.setState({ tabs: [], primary: null, secondary: null, sideChats: {}, focusedPane: "primary" }));
    const undo = spyOn(toast, "undo").mockImplementation(() => "");
    cleanups.push(() => undo.mockRestore());
    const archive = await mountArchive(engine, sessions, {
      parentSideChats, sidebarExclusions: { pinned: ["pinned"], assignments: { grouped: "folder" } },
      onArchivedChange: (_workspaceId, id, archived) => { changes.push([id, archived]); },
    });
    let result: ArchiveSessionOutcome | undefined;
    void archive("main", true).then(outcome => { result = outcome; });
    await until(() => result !== undefined, "archive completion");
    expect(result?.kind).toBe("done");
    expect(changes).toEqual(parentSideChats ? [["owned", true], ["main", true]] : [["main", true]]);
    expect(useWorkbenchStore.getState().sideChats).toEqual({});
    expect(useWorkbenchStore.getState().tabs.map(tab => tab.sessionId)).toEqual(parentSideChats ? ["existing", "old", "pinned", "grouped"] : ["owned", "existing", "old", "pinned", "grouped"]);
    if (parentSideChats) {
      expect(undo).toHaveBeenCalledTimes(1);
      const undoAction = undo.mock.calls[0]?.[1].undo.onClick;
      if (!undoAction) throw new Error("No Undo available");
      await act(async () => { undoAction(); });
      await until(() => changes.length === 4, "Undo of the archive set");
      expect(changes.slice(2)).toEqual([["main", false], ["owned", false]]);
    }
  });

  test("partial combined archive names its parent and restores each confirmed write at most once", async () => {
    const engine = startEngine();
    const sessions = [session("main", "Main title", 1), {
      ...session("side", "Side", 2), openworkSessionLink: { kind: "side" as const, parentID: "main", owned: true as const },
    }];
    const changes: [string, boolean][] = [];
    const archive = await mountArchive(engine, sessions, {
      parentSideChats: true, onArchivedChange: (_workspaceId, id, archived) => { changes.push([id, archived]); },
    });
    const requests = stubFetch(engine, request => new URL(request.url).pathname.endsWith("/main") && request.method === "PATCH"
      ? NativeResponse.json({ message: "Lost connection" }, { status: 503 }) : undefined);
    const undo = spyOn(toast, "undo").mockImplementation(() => "");
    cleanups.push(() => undo.mockRestore());
    await act(async () => { expect(await archive("main", true)).toMatchObject({ kind: "archive_outcome_unknown" }); });
    expect(changes).toEqual([["side", true]]);
    expect(undo.mock.calls[0]?.[0]).toMatchObject({ props: { title: "Archived some side chats from Main title" } });
    const click = undo.mock.calls[0]?.[1].undo.onClick;
    if (!click) throw new Error("No Undo available");
    await act(async () => { click(); click(); });
    await until(() => changes.length === 2, "partial Undo");
    await act(async () => { click(); });
    expect(changes).toEqual([["side", true], ["side", false]]);
    expect(requests.filter(request => request.method === "PATCH").map(request => new URL(request.url).pathname)).toEqual(["/session/side", "/session/main", "/session/side"]);
  });

  test.each(["working", "waiting"])("a tucked %s side chat triggers the safety guard before any archive", async (state) => {
    const engine = startEngine();
    engine.busy.add("existing");
    if (state === "working") engine.busy.add("owned");
    const sessions = [session("main", "Main", 1), {
      ...session("owned", "Owned", 2), openworkSessionLink: { kind: "side" as const, parentID: "main", owned: true as const },
    }, session("existing", "Existing", 3)];
    const archive = await mountArchive(engine, sessions, { parentSideChats: true });
    const requests = stubFetch(engine, request => state === "waiting" && new URL(request.url).pathname === "/question"
      ? NativeResponse.json([{ id: "side-question", sessionID: "owned" }]) : undefined);
    const result = archive("main", true);
    await until(() => dialog() !== null, "side chat work guard");
    expect(dialogText()).toContain("one of its side chats is still working or waiting");
    expect(engine.requests.some(path => path.endsWith("/abort"))).toBe(false);
    const keep = [...document.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === "Keep session open");
    if (!keep) throw new Error("Missing cancel action");
    await act(async () => { keep.click(); });
    expect(await result).toEqual({ kind: "cancelled" });
    expect(engine.busy).toEqual(new Set(state === "working" ? ["owned", "existing"] : ["existing"]));
    expect(requests.some(request => request.method === "PATCH")).toBe(false);
  });

  test("the person's own archive of a working session keeps a simple confirmation: title, one question, two buttons", async () => {
    const engine = startEngine();
    engine.busy.add("ses_target");
    const archive = await mountArchive(engine, [session("ses_target", "Payroll import", 2)]);
    let outcome: ArchiveSessionOutcome | null = null;
    void archive("ses_target", true).then((value) => { outcome = value; });
    await until(() => dialog() !== null, "the still-working dialog");
    expect(outcome).toBeNull();
    const text = dialogText();
    expect(text).toContain("This session is still working: Payroll import");
    expect(text).toContain("Stop the current task and archive?");
    expect(text).not.toContain("Requested by");
    expect(text).not.toContain("Session ID");
    expect(text).not.toContain("ses_target");
    expect(dialog()?.querySelectorAll("dl").length).toBe(0);
    expect([...document.querySelectorAll('[role="alertdialog"] button')].map((button) => button.textContent?.trim())).toEqual(["Keep session open", "Stop and archive"]);

    const keep = [...document.querySelectorAll("button")].find((button) => button.textContent?.trim() === "Keep session open");
    if (!keep) throw new Error("Keep session open is missing");
    await act(async () => { keep.click(); });
    await until(() => outcome !== null, "cancel to resolve");
    expect(outcome).toEqual({ kind: "cancelled" });
    expect(engine.requests.some((path) => path.endsWith("/abort"))).toBe(false);
  });

  describe("session.archive on OpenCode v2", () => {
    const sessionID = "ses_v2_target";
    const childID = "ses_v2_child";
    const messageID = "msg_v2_user";
    const path = `/api/session/${sessionID}`;

    async function setup(input: { permission?: boolean; question?: boolean; orphaned?: boolean; terminalReply?: boolean } = {}) {
      const requests: { method: string; url: URL }[] = [];
      const root = { id: sessionID, title: "V2 archive target", location: { directory }, time: { created: 1, updated: 2 } };
      const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
        const url = new URL(request.url);
        url.pathname = url.pathname.replace(/^\/opencode2/, "");
        requests.push({ method: request.method, url });
        const pathname = url.pathname;
        if (pathname === "/api/info") return NativeResponse.json({ version: "2.4.3" });
        if (pathname === path && request.method === "PATCH") {
          const body = await request.json() as { archived: boolean };
          return NativeResponse.json({ ...root, time: { ...root.time, archived: body.archived ? 3 : undefined } });
        }
        if (pathname === path) return NativeResponse.json(root);
        if (pathname === "/api/session" && url.searchParams.has("parentID")) {
          return NativeResponse.json(url.searchParams.get("parentID") === sessionID
            ? [{ ...root, id: childID, parentID: sessionID }] : []);
        }
        if (pathname === "/api/session/active") return NativeResponse.json({});
        if (pathname === `/api/session/${childID}/permission`) return new NativeResponse(null, { status: 404 });
        if (pathname === path + "/permission") return NativeResponse.json(input.permission
          ? [{ id: "perm_waiting", sessionID, action: "read", resources: ["file.txt"] }] : []);
        if (pathname === `/api/session/${childID}/form`) return NativeResponse.json([]);
        if (pathname === path + "/form") return NativeResponse.json(input.question ? [{
          id: "form_waiting", sessionID,
          fields: [{ type: "string", key: "answer", title: "Proceed?" }],
          metadata: { kind: "question", tool: { id: "call_question", messageID: "msg_v2_assistant" } },
        }] : []);
        if (pathname.endsWith("/message")) {
          const data = pathname === path + "/message" && (input.orphaned || input.terminalReply) ? [
            { id: "msg_v2_assistant", type: "assistant", time: { created: 2, completed: 3 }, finish: "stop",
              content: input.orphaned ? [{ type: "tool", name: "question", id: "call_question",
                state: { status: "completed", input: {}, result: "answered" } }] : [] },
            { id: messageID, type: "user", time: { created: 1 }, content: [] },
          ] : [];
          return NativeResponse.json({ data, cursor: data.length ? { next: "older-page" } : {} });
        }
        return NativeResponse.json({ message: `Unexpected ${request.method} ${pathname}` }, { status: 404 });
      } });
      cleanups.push(() => server.stop(true));
      const archive = await mountArchive({ baseUrl: `http://127.0.0.1:${server.port}/opencode2` }, [session(sessionID, root.title, 2)]);
      return {
        requests,
        async archive() {
          let outcome: ArchiveSessionOutcome | undefined;
          await act(async () => { outcome = await archive(sessionID, true, { refuseWorking: true }); });
          expect(requests.filter(({ method, url }) => method === "GET" && (url.pathname === "/api/form"
            || (url.pathname === "/api/session" && !url.searchParams.has("parentID"))))).toEqual([]);
          return outcome;
        },
        messageQueries: () => requests.filter(({ url }) => url.pathname.endsWith("/message"))
          .map(({ url }) => [url.pathname, url.searchParams.get("limit"), url.searchParams.get("cursor")]),
      };
    }

    test("archives an idle session tree with no global reads or transcript reads", async () => {
      const engine = await setup();
      expect(await engine.archive()).toEqual({ kind: "done" });
      expect(engine.requests.filter(({ url }) => url.pathname === `/api/session/${childID}/permission`)).toHaveLength(2);
      expect(engine.requests.filter(({ url }) => url.pathname === `/api/session/${childID}/form`)).toHaveLength(2);
      expect(engine.requests.filter(({ method, url }) => method === "PATCH" && url.pathname === path)).toHaveLength(1);
      expect(engine.messageQueries()).toEqual([]);
    });

    test("a per-session permission blocks archive without reading messages", async () => {
      const engine = await setup({ permission: true });
      expect(await engine.archive()).toMatchObject({ kind: "target_working", sessionId: sessionID });
      expect(engine.messageQueries()).toEqual([]);
      expect(engine.requests.some(({ method }) => method === "PATCH")).toBe(false);
    });

    test.each([false, true])("checks questions against one bounded page per preflight (orphaned: %s)", async orphaned => {
      const engine = await setup({ question: true, orphaned });
      expect(await engine.archive()).toMatchObject({ kind: orphaned ? "done" : "target_working" });
      const query = [path + "/message", "200", null];
      expect(engine.messageQueries()).toEqual(orphaned ? [query, query] : [query]);
    });

    test("a bounded terminal reply reconciles a queued admission awaiting observation", async () => {
      const { dispatchQueuedDrain, getQueuedDrainState } = await import("../src/react-app/domains/session/surface/queued-drain-machine");
      const engine = await setup({ terminalReply: true });
      dispatchQueuedDrain(sessionID, { type: "send_started", itemId: "queued-item" });
      dispatchQueuedDrain(sessionID, { type: "send_result", itemId: "queued-item", outcome: "accepted", at: Date.now(), deferredMessageID: messageID });
      cleanups.push(() => { dispatchQueuedDrain(sessionID, { type: "stop_confirmed" }); });
      expect(getQueuedDrainState(sessionID).phase).toMatchObject({ kind: "awaiting_observation", messageID });
      expect(await engine.archive()).toEqual({ kind: "done" });
      expect(getQueuedDrainState(sessionID).phase).toEqual({ kind: "ready" });
      expect(engine.messageQueries()).toEqual([[path + "/message", "200", null]]);
    });
  });
});
