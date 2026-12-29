import { mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { THIS_COMPUTER_ID, type SessionComputerSelectResponse, type SessionComputerState } from "@openwork/types/computer-picker";
import { afterEach, expect, test, vi } from "vitest";
import { ApprovalService } from "../src/approvals.js";
import { computersSandboxConflict, computersSandboxRequired } from "../src/computers/tool-names.js";
import { nativePromptScope, takeNativeDecision } from "../src/computers/native-decisions.js";
import { ApiError } from "../src/errors.js";
import { ReloadEventStore } from "../src/events.js";
import { createV2SessionHomes } from "../src/opencode-v2-session-home.js";
import { matchRoute, type Route } from "../src/routes/registry.js";
import { registerSessionComputerRoutes } from "../src/routes/session-computer.js";
import { serve } from "../src/serve-node.js";
import { startServer } from "../src/server.js";
import { TokenService } from "../src/tokens.js";
import type { WorkspaceInfo } from "../src/types.js";
import { UiControlMailbox } from "../src/ui-control.js";
import { computersFixture } from "./fixtures/computers.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const clean of cleanups.splice(0).reverse()) await clean();
});

const childId = "ses_picker_child";
const rootId = "ses_picker_root";
const computerId = "build-box";
const state: SessionComputerState = { status: "enabled", computers: [], selectedId: null, lockedReason: null, lockedCode: null, sandboxMode: null };
const selection: SessionComputerSelectResponse = { ...state, selectedId: computerId, selected: true, message: "This chat now runs on Build box." };
const listPath = "/workspace/project/computers";
const selectPath = `/workspace/project/session/${childId}/computer`;
const body = JSON.stringify({ computerId });

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "session-computer-route-")));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const config = computersFixture(root);
  const workspace: WorkspaceInfo = { id: "project", name: "Project", path: join(root, "project"), preset: "starter", workspaceType: "local" };
  await mkdir(workspace.path);
  config.workspaces.push(workspace);
  return { root, config, workspace };
}

async function routeFixture(engineFetch?: (request: Request) => Response | Promise<Response>, chatRouting = true) {
  const { root, config, workspace } = await fixture();
  const engine = engineFetch && await serve({ hostname: "127.0.0.1", port: 0, fetch: engineFetch });
  if (engine) cleanups.push(async () => { await engine.stop(); });
  const routes: Route[] = [];
  type Picker = NonNullable<Parameters<typeof registerSessionComputerRoutes>[2]>;
  const picker = {
    state: vi.fn<Picker["state"]>().mockResolvedValue(state),
    select: vi.fn<Picker["select"]>().mockResolvedValue(selection),
  };
  const requireClientScope = vi.fn();
  const ensureWritable = vi.fn();
  registerSessionComputerRoutes(routes, config, picker, {
    engineV2Preview: {
      connection: () => engine ? { url: `http://127.0.0.1:${engine.port}`, username: "", password: "" } : undefined,
      status: () => ({ chatRouting }),
    },
    async resolveWorkspaceWithoutBootstrap(_config, id) {
      const found = config.workspaces.find(workspace => workspace.id === id);
      if (!found) throw new ApiError(404, "workspace_not_found", "Workspace not found");
      return found;
    },
    ensureWritable,
    requireClientScope,
  });
  async function invoke(method: string, path: string, body?: string) {
    const url = new URL(path, "http://127.0.0.1");
    const route = matchRoute(routes, method, url.pathname);
    expect(route?.auth).toBe("client");
    if (!route) throw new Error("No route matched");
    return route.handler({
      request: new Request(url, { method, body }), url, params: route.params, config,
      approvals: new ApprovalService(config.approval), reloadEvents: new ReloadEventStore(), uiControl: new UiControlMailbox(), tokens: new TokenService(config),
      actor: { type: "remote", scope: "collaborator" },
    });
  }
  return { root, config, workspace, picker, invoke, requireClientScope, ensureWritable };
}

test("GET without a session reads the workspace list with no binding and disables caching", async () => {
  const { workspace, picker, invoke } = await routeFixture();
  const response = await invoke("GET", listPath);
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(await response.json()).toEqual(state);
  expect(picker.state).toHaveBeenCalledExactlyOnceWith(workspace.path, null);
});

test("GET and PUT use the root's exact engine directory and id, even when the directory is an alias", async () => {
  let executionDirectory = "";
  const requests: URL[] = [];
  const { root, workspace, picker, invoke, config, requireClientScope, ensureWritable } = await routeFixture(request => {
    const url = new URL(request.url);
    requests.push(url);
    if (url.pathname === `/api/session/${childId}`) return Response.json({ data: { id: childId, parentID: rootId, location: { directory: root } } });
    if (url.pathname === `/api/session/${rootId}`) return Response.json({ info: { id: rootId, location: { directory: executionDirectory } } });
    if (url.pathname === `/api/session/${rootId}/message`) return Response.json({ data: [] });
    return new Response(null, { status: 404 });
  });
  const alias = join(root, "alias");
  await symlink(workspace.path, alias);
  executionDirectory = `${alias}/`;

  const get = await invoke("GET", `${listPath}?sessionId=${childId}`);
  expect(await get.json()).toEqual(state);
  expect(picker.state).toHaveBeenCalledExactlyOnceWith(executionDirectory, rootId);
  const put = await invoke("PUT", selectPath, body);
  expect(put.status).toBe(200);
  expect(put.headers.get("Cache-Control")).toBe("no-store");
  expect(await put.json()).toEqual(selection);
  expect(picker.select).toHaveBeenCalledExactlyOnceWith(executionDirectory, rootId, computerId);
  expect(ensureWritable).toHaveBeenCalledExactlyOnceWith(config);
  expect(requireClientScope.mock.calls.map(([, scope]) => scope)).toEqual(["collaborator", "collaborator"]);
  expect(requests.map(url => url.pathname)).toEqual([
    `/api/session/${childId}`, `/api/session/${rootId}`, `/api/session/${rootId}/message`,
    `/api/session/${childId}`, `/api/session/${rootId}`,
  ]);
  expect(requests.every(url => url.searchParams.get("location[directory]") === workspace.path)).toBe(true);
});

test("GET and PUT preserve the sandbox mode, lock code, and access action in the response", async () => {
  const { workspace, picker, invoke, config } = await routeFixture(() => Response.json({ data: { id: childId } }));
  await createV2SessionHomes(config, async () => null).created(childId, workspace.path);
  const locked: SessionComputerState = {
    ...state, selectedId: THIS_COMPUTER_ID, lockedReason: computersSandboxRequired,
    lockedCode: "local_sandbox_required", sandboxMode: "tools",
    computers: [{
      id: computerId, name: "Build box", kind: "cloud_sandbox", provider: "daytona", host: null,
      platform: "linux", online: true, lastActiveAt: null, lastInteractedAt: null, selectable: false,
      unavailableReason: "Build box needs approval for whole-computer access.", unavailableCode: "computer_not_allowed", canAllowAccess: true,
    }],
  };
  const rejected: SessionComputerSelectResponse = { ...locked, selected: false, message: computersSandboxConflict };
  picker.state.mockResolvedValue(locked);
  picker.select.mockResolvedValue(rejected);

  const get = await invoke("GET", `${listPath}?sessionId=${childId}`);
  expect(get.status).toBe(200);
  expect(await get.json()).toEqual(locked);
  const put = await invoke("PUT", selectPath, body);
  expect(put.status).toBe(200);
  expect(await put.json()).toEqual(rejected);
});

test("a root without a location uses the workspace path when its stored home matches", async () => {
  const { workspace, picker, invoke, config } = await routeFixture(() => Response.json({ data: { id: rootId } }));
  await createV2SessionHomes(config, async () => null).created(rootId, workspace.path);
  expect((await invoke("GET", `${listPath}?sessionId=${rootId}`)).status).toBe(200);
  expect(picker.state).toHaveBeenCalledExactlyOnceWith(workspace.path, rootId);
});

test("a session from another workspace misses both routes even when the engine can read it", async () => {
  let otherDirectory = "";
  const { root, picker, invoke } = await routeFixture(request => {
    const path = new URL(request.url).pathname;
    if (path === `/api/session/${childId}`) return Response.json({ data: { id: childId, parentID: rootId } });
    if (path === `/api/session/${rootId}`) return Response.json({ data: { id: rootId, location: { directory: otherDirectory } } });
    if (path === `/api/session/${rootId}/message`) return Response.json({ data: [] });
    return new Response(null, { status: 404 });
  });
  otherDirectory = join(root, "other");
  await mkdir(otherDirectory);
  await expect(invoke("GET", `${listPath}?sessionId=${childId}`)).rejects.toMatchObject({ status: 404, code: "session_not_found" });
  await expect(invoke("PUT", selectPath, body)).rejects.toMatchObject({ status: 404, code: "session_not_found" });
  expect(picker.state).not.toHaveBeenCalled();
  expect(picker.select).not.toHaveBeenCalled();
});

test.each([
  ["{", "invalid_json"],
  ["{}", "invalid_payload"],
  [JSON.stringify({ computerId, extra: true }), "invalid_payload"],
])("PUT rejects %s before resolving the session", async (value, code) => {
  const { picker, invoke } = await routeFixture();
  await expect(invoke("PUT", selectPath, value)).rejects.toMatchObject({ status: 400, code });
  expect(picker.select).not.toHaveBeenCalled();
});

test("non-native session ids return 404 and native ids without a running engine return 503", async () => {
  const { picker, invoke } = await routeFixture();
  await expect(invoke("GET", `${listPath}?sessionId=not-native`)).rejects.toMatchObject({ status: 404, code: "session_not_found" });
  await expect(invoke("GET", `${listPath}?sessionId=`)).rejects.toMatchObject({ status: 404, code: "session_not_found" });
  await expect(invoke("PUT", "/workspace/project/session/not-native/computer", body)).rejects.toMatchObject({ status: 404, code: "session_not_found" });
  await expect(invoke("GET", `${listPath}?sessionId=${childId}`)).rejects.toMatchObject({ status: 503, code: "session_unavailable" });
  await expect(invoke("PUT", selectPath, body)).rejects.toMatchObject({ status: 503, code: "session_unavailable" });
  expect(picker.state).not.toHaveBeenCalled();
  expect(picker.select).not.toHaveBeenCalled();
});

test("only a matching live native request can be answered with an owner decision", async () => {
  const prompt = { id: randomUUID(), scope: nativePromptScope("command", "task"), computerId: `native:rdv_${"2".repeat(26)}`, task: true, version: "current" };
  const decision = { prompt, requestId: "per_native", mode: "auto", duration: "task" };
  const path = `/workspace/project/session/${rootId}/computer/approval`;
  const endpoint = `/api/session/${rootId}/permission`;
  const name = "Build box · Native shell";
  const replies: unknown[] = [];
  const apply = vi.fn(() => true);
  const { picker, invoke, config, workspace, requireClientScope } = await routeFixture(async request => {
    const url = new URL(request.url);
    if (url.pathname === `/api/session/${rootId}`) return Response.json({ data: { id: rootId } });
    if (url.pathname === endpoint) return Response.json({ data: [{
      sessionID: rootId, id: decision.requestId, action: "shell",
      metadata: { computer: name, nativeShell: true, openworkConfirmRemoteCommand: true, nativePrompt: prompt },
    }] });
    if (url.pathname !== `${endpoint}/${decision.requestId}/reply` || request.method !== "POST") return new Response(null, { status: 404 });
    replies.push(await request.json());
    void takeNativeDecision(prompt.id, "command", "task").then(pending => pending?.apply(apply));
    return new Response(null, { status: 204 });
  });
  await createV2SessionHomes(config, async () => null).created(rootId, workspace.path);
  const row = {
    name, id: prompt.computerId, native: true as const, kind: "desktop" as const, provider: "openwork_desktop" as const, host: null,
    online: true, platform: null, lastActiveAt: null, lastInteractedAt: null, selectable: true, unavailableReason: null,
    accessMode: "ask" as const, accessVersion: prompt.version,
  };
  picker.state.mockResolvedValue({ ...state, computers: [row] });
  for (const mismatch of [{ id: randomUUID() }, { scope: "b".repeat(64) }, { version: "old" }, { computerId: "native:another" }]) {
    await expect(invoke("POST", path, JSON.stringify({ ...decision, prompt: { ...prompt, ...mismatch } }))).rejects.toMatchObject({ status: 409 });
  }
  picker.state.mockResolvedValueOnce({ ...state, computers: [{ ...row, requiresReselection: true }] });
  await expect(invoke("POST", path, JSON.stringify(decision))).rejects.toMatchObject({ status: 409 });
  expect(replies).toEqual([]);
  expect(await takeNativeDecision(prompt.id, "command", "task")).toBeUndefined();
  expect((await invoke("POST", path, JSON.stringify(decision))).status).toBe(200);
  expect(replies).toEqual([{ decision: "once" }]);
  expect(apply).toHaveBeenCalledExactlyOnceWith(decision);
  expect(await takeNativeDecision(prompt.id, "command", "task")).toBeUndefined();
  expect(requireClientScope.mock.calls.every(([, scope]) => scope === "owner")).toBe(true);
  expect(picker.select).not.toHaveBeenCalled();
});

test("the real server enforces auth, collaborator scope and writable mode, and uses the standard workspace error", async () => {
  const { config } = await fixture();
  const tokens = new TokenService(config);
  const viewer = await tokens.create("viewer");
  const collaborator = await tokens.create("collaborator");
  const server = await startServer(config, { deferManagedEngineStartup: true });
  cleanups.push(async () => { await server.stop(); });
  const baseUrl = `http://127.0.0.1:${server.port}`;
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const put = (token: string, path = selectPath) => fetch(`${baseUrl}${path}`, { method: "PUT", headers: auth(token), body });
  expect((await fetch(`${baseUrl}${listPath}`)).status).toBe(401);
  const denied = await put(viewer.token);
  expect(denied.status).toBe(403);
  expect(await denied.json()).toMatchObject({ code: "forbidden", details: { required: "collaborator", scope: "viewer" } });
  expect((await put(collaborator.token)).status).toBe(503);
  const elevated = await fetch(`${baseUrl}${selectPath}`, {
    method: "PUT", headers: auth(collaborator.token),
    body: JSON.stringify({ computerId, access: { mode: "full", duration: "chat", version: "stale" } }),
  });
  expect(elevated.status).toBe(403);
  expect(await elevated.json()).toMatchObject({ code: "forbidden", details: { required: "owner", scope: "collaborator" } });
  const inline = await fetch(`${baseUrl}${selectPath}/approval`, { method: "POST", headers: auth(collaborator.token), body });
  expect(inline.status).toBe(403);
  expect(await inline.json()).toMatchObject({ code: "forbidden", details: { required: "owner", scope: "collaborator" } });
  const viewerList = await fetch(`${baseUrl}${listPath}`, { headers: auth(viewer.token) });
  expect(viewerList.status).toBe(403);
  expect(await viewerList.json()).toMatchObject({ code: "forbidden", details: { required: "collaborator", scope: "viewer" } });
  const missing = await fetch(`${baseUrl}/workspace/missing/computers`, { headers: auth(collaborator.token) });
  const missingPut = await put(collaborator.token, `/workspace/missing/session/${childId}/computer`);
  const standard = await fetch(`${baseUrl}/workspace/missing/permissions/mode`, { headers: auth(viewer.token) });
  expect([missing.status, missingPut.status, standard.status]).toEqual([404, 404, 404]);
  const standardError: unknown = await standard.json();
  expect(standardError).toMatchObject({ code: "workspace_not_found" });
  expect(await missing.json()).toEqual(standardError);
  expect(await missingPut.json()).toEqual(standardError);
  config.readOnly = true;
  const readOnly = await put(collaborator.token);
  expect(readOnly.status).toBe(403);
  expect(await readOnly.json()).toMatchObject({ code: "read_only" });
});

test("a workspace whose chats run on the older engine offers no computers for a new chat", async () => {
  const { invoke, picker } = await routeFixture(undefined, false);
  const response = await invoke("GET", "/workspace/project/computers");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ status: "unavailable", computers: [], selectedId: null, lockedReason: null, lockedCode: null, sandboxMode: null });
  expect(picker.state).not.toHaveBeenCalled();
});
