import assert from "node:assert/strict";
import { test } from "node:test";
import { ApprovalService } from "../src/approvals.js";
import { ApiError } from "../src/errors.js";
import { ReloadEventStore } from "../src/events.js";
import { matchRoute, type Route } from "../src/routes/registry.js";
import { registerUiControlRoutes } from "../src/routes/ui-control.js";
import { TokenService } from "../src/tokens.js";
import type { ServerConfig, TokenScope } from "../src/types.js";
import { UiControlMailbox, type UiSurfaceLease, type UiSurfaceTarget } from "../src/ui-control.js";
import { hashToken, shortId } from "../src/utils.js";

const query = { kind: "query", input: { id: "modules.ui.inspect" } };
const preview = { kind: "command", input: { id: "modules.ui.preview", args: { revision: "before", edit: { restore: true } } } };
const effects = { data: "read", ui: "none", external: false };
const reply = { ok: true, id: query.input.id, effects, result: { tree: { id: "app" }, revision: "r1", state: { workspaceId: "office" } } };
const target = ({ surfaceId, epoch }: UiSurfaceLease) => ({ surfaceId, epoch });

function fixture() {
  const routes: Route[] = [];
  const uiControl = new UiControlMailbox();
  const config: ServerConfig = {
    host: "127.0.0.1", port: 0, token: shortId(), hostToken: shortId(), approval: { mode: "auto", timeoutMs: 1000 },
    configPath: "fixture.json", corsOrigins: [], authorizedRoots: [], readOnly: false, startedAt: 0,
    tokenSource: "generated", hostTokenSource: "generated", logFormat: "json", logRequests: false,
    workspaces: ["office", "field"].map(id => ({ id, path: "/example/" + id, preset: "starter", name: id, workspaceType: "local" })),
  };
  const grants = new Map<string, TokenScope>([["a", "collaborator"], ["b", "collaborator"], ["view", "viewer"]]);
  class MemoryTokens extends TokenService {
    override async scopeForToken(token: string) { return grants.get(token) ?? null; }
  }
  const tokens = new MemoryTokens(config);
  const approvals = new ApprovalService(config.approval);
  const reloadEvents = new ReloadEventStore();
  const policy = { generation: 0, enabled: true, member: "", verify: async () => true };
  registerUiControlRoutes({
    routes,
    jsonResponse: data => Response.json(data),
    readJsonBody: req => req.json(),
    requireClientScope(ctx, required) {
      assert.equal(required, "collaborator");
      if (!ctx.actor || ctx.actor.scope === "viewer") throw new ApiError(403, "forbidden", "Access denied");
    },
    cachedPersonalAgentsEnabled: () => true,
    sessionGeneration: () => policy.generation,
    allowsModules: async scope => policy.enabled && (scope === "local" ? !policy.member : scope.userId === policy.member) && await policy.verify(),
  });
  async function call(path: string, body?: unknown, token = "a", signal?: AbortSignal) {
    const url = new URL("/experimental/ui-control/" + path, "http://127.0.0.1");
    const method = body === undefined ? "GET" : "POST";
    const route = matchRoute(routes, method, url.pathname);
    assert.equal(route?.auth, "client");
    assert.ok(route);
    const scope = await tokens.scopeForToken(token);
    if (!scope) throw new ApiError(401, "unauthorized", "Access denied");
    const request = new Request(url, {
      method, signal, body: JSON.stringify(body),
      headers: { Authorization: "Bearer " + token, "X-Openwork-Client-Id": "same-untrusted-label" },
    });
    const response = await route.handler({
      request, url, params: route.params, config, uiControl, tokens, approvals, reloadEvents,
      actor: { type: "remote", scope, tokenHash: hashToken(token), clientId: "same-untrusted-label" },
    });
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    return response.json();
  }
  const register = (workspaceId = "office", token = "a"): Promise<UiSurfaceLease> =>
    call("surfaces", { workspaceId, scope: "local" }, token);
  const inspect = (address?: UiSurfaceTarget, token = "a", signal?: AbortSignal) =>
    call("request", { ...query, target: address }, token, signal);
  const pending = (lease: UiSurfaceLease, token = "a") => call("surfaces/pending", lease, token);
  const take = async (lease: UiSurfaceLease, token = "a") => {
    const result = await call("surfaces/pending?wait=1", lease, token);
    assert.equal(result.items.length, 1);
    return result.items[0];
  };
  return { call, register, inspect, pending, take, policy, grants, config, uiControl };
}

for (const first of ["office", "field"]) {
  test("registered windows stay distinct when " + first + " polls first", async () => {
    const { register, inspect, pending, call } = fixture();
    const office = await register();
    const field = await register("field");
    const listed = await call("surfaces");
    assert.deepEqual(listed.surfaces, [
      { ...target(office), workspaceId: "office" }, { ...target(field), workspaceId: "field" },
    ]);
    assert.equal((await inspect()).code, "ui_surface_ambiguous");
    assert.equal((await call("request", preview)).code, "ui_surface_ambiguous");
    assert.equal((await inspect({ ...target(office), epoch: field.epoch })).code, "ui_surface_unavailable");
    await assert.rejects(call("request", { ...query, target: { surfaceId: office.surfaceId } }), { status: 400 });
    const one = inspect(target(office));
    const two = call("request", { ...preview, target: target(field) });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual((await call("pending")).items, []);
    const results = new Map<string, Awaited<ReturnType<typeof pending>>>();
    for (const name of first === "office" ? ["office", "field"] : ["field", "office"]) {
      results.set(name, await pending(name === "office" ? office : field));
    }
    const [a] = results.get("office").items;
    const [b] = results.get("field").items;
    assert.deepEqual(a.input, query.input);
    assert.deepEqual(b.input, preview.input);
    assert.deepEqual((await pending(office)).items, []);
    await assert.rejects(call(a.id + "/reply", { result: reply, surface: field }), { status: 404 });
    await assert.rejects(call(a.id + "/reply", { result: reply }), { status: 404 });
    await assert.rejects(pending({ ...office, lease: field.lease }), { status: 404 });
    const reviewed = { ok: true, id: preview.input.id, effects, result: { status: "awaiting_review" } };
    await call(b.id + "/reply", { result: reviewed, surface: field });
    await call(a.id + "/reply", { result: reply, surface: office });
    assert.deepEqual(await one, reply);
    assert.deepEqual(await two, reviewed);
    await assert.rejects(call(a.id + "/reply", { result: reply, surface: office }), { status: 404 });
  });
}

test("a second window in the same workspace cancels an unaddressed request even after delivery", async () => {
  const { register, inspect, call, take } = fixture();
  const surface = await register();
  const result = inspect();
  const item = await take(surface);
  const second = await register();
  assert.equal((await result).code, "ui_surface_ambiguous");
  await assert.rejects(call(item.id + "/reply", { surface, result: reply }), { status: 404 });
  await call("surfaces/close", second);
  const restored = inspect();
  const next = await take(surface);
  await call(next.id + "/reply", { surface, result: reply });
  assert.deepEqual(await restored, reply);
});

test("scope comes from authenticated bearer and verified membership, never a client label or claimed actor", async () => {
  const { register, inspect, call, take, pending, policy } = fixture();
  await assert.rejects(register("office", "view"), { status: 403 });
  await assert.rejects(register("missing"), { status: 404 });
  policy.member = "verified";
  await assert.rejects(register(), { status: 404 });
  const identity = { denOrigin: "https://example.invalid", organizationId: "org", userId: "verified" };
  await assert.rejects(call("surfaces", { workspaceId: "office", scope: { ...identity, userId: "other" } }), { status: 404 });
  const surface = await call("surfaces", { workspaceId: "office", scope: identity });
  assert.deepEqual(await call("surfaces", undefined, "b"), { surfaces: [] });
  assert.equal((await inspect(target(surface), "b")).code, "ui_surface_unavailable");
  await assert.rejects(pending(surface, "b"), { status: 404 });
  const result = inspect();
  const item = await take(surface);
  await assert.rejects(call(item.id + "/reply", { result: reply, surface }, "b"), { status: 404 });
  policy.enabled = false;
  await assert.rejects(call(item.id + "/reply", { result: reply, surface }), { status: 404 });
  assert.equal((await result).code, "ui_surface_unavailable");
  assert.deepEqual(await call("surfaces"), { surfaces: [] });
});

test("an account change and return to the same account cannot reuse an epoch", async () => {
  const { register, inspect, call, take, pending, policy } = fixture();
  const surface = await register();
  const result = inspect();
  const item = await take(surface);
  policy.generation += 2;
  await assert.rejects(call(item.id + "/reply", { result: reply, surface }), { status: 404 });
  assert.equal((await result).code, "ui_surface_unavailable");
  await assert.rejects(pending(surface), { status: 404 });
  const next = await register();
  assert.notEqual(next.epoch, surface.epoch);
  assert.equal((await inspect(target(surface))).code, "ui_surface_unavailable");
});

test("an expired lease cannot be refreshed, addressed or used to reply", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 100_000 });
  const { register, inspect, call, take, pending } = fixture();
  const surface = await register();
  const result = inspect();
  const item = await take(surface);
  t.mock.timers.tick(20_000);
  await assert.rejects(pending(surface), { status: 404 });
  await assert.rejects(call(item.id + "/reply", { result: reply, surface }), { status: 404 });
  assert.equal((await result).code, "ui_surface_unavailable");
  assert.equal((await inspect(target(surface))).code, "ui_surface_unavailable");
  assert.deepEqual(await call("surfaces"), { surfaces: [] });
});

test("cancellation, closure and credential changes during authorization discard stale responses", async () => {
  const { register, inspect, call, take, policy, grants } = fixture();
  const surface = await register();
  const abort = new AbortController();
  const canceled = inspect(undefined, "a", abort.signal);
  const item = await take(surface);
  abort.abort();
  assert.equal((await canceled).code, "ui_surface_unavailable");
  await assert.rejects(call(item.id + "/reply", { surface, result: reply }), { status: 404 });
  const closed = inspect();
  await take(surface);
  await call("surfaces/close", surface);
  assert.equal((await closed).code, "ui_surface_unavailable");
  const next = await register();
  const revoked = inspect();
  const pending = await take(next);
  policy.verify = async () => { grants.delete("a"); return true; };
  await assert.rejects(call(pending.id + "/reply", { surface: next, result: reply }), { status: 404 });
  assert.equal((await revoked).code, "ui_surface_unavailable");
});

test("legacy context and ordinary actions keep their separate polling and reply behavior", async () => {
  const { register, call, pending, uiControl } = fixture();
  const surface = await register();
  await call("pending");
  const request = call("request", { kind: "context" });
  const { items } = await call("pending?wait=1");
  assert.equal(items.length, 1);
  assert.deepEqual((await pending(surface)).items, []);
  await call(items[0].id + "/reply", { result: { ok: true } });
  assert.deepEqual(await request, { ok: true, personalAgentsEnabled: true });
  assert.deepEqual((await call("pending")).items, []);
  assert.deepEqual(await uiControl.request("query", query.input), {
    ok: false, code: "ui_surface_unavailable", error: "The OpenWork surface is unavailable. Check the active window and inspect again.",
  });
});

test("the inspector preserves large trees but masks thrown diagnostics and wrong-action replies", async () => {
  const { register, inspect, take, call } = fixture();
  const surface = await register();
  const large = { ...reply, result: { ...reply.result, nodes: Array.from({ length: 18_000 }, (_, index) => ({ id: "part" + index, selected: true })) } };
  const wrongWorkspace = { ...reply, result: { ...reply.result, state: { workspaceId: "field" }, extra: "private-value" } };
  for (const result of [large, wrongWorkspace, { ok: false, id: query.input.id, code: "failed", error: "private-value" },
    { ok: true, id: "wrong", effects, result: "private-value" }]) {
    const request = inspect();
    const item = await take(surface);
    await call(item.id + "/reply", { surface, result });
    const response = await request;
    if (result === large) assert.deepEqual(response, large);
    else {
      assert.equal(response.ok, false);
      assert.ok(!JSON.stringify(response).includes("private-value"));
    }
  }
});

test("a workspace-bound origin cannot inspect another workspace even with a current address", async () => {
  const { register, inspect, call, take, config } = fixture();
  const surface = await register();
  const origin = { sessionId: "chat", workspaceId: "field" };
  const mismatch = await call("request", { ...query, target: target(surface), input: { ...query.input, origin } });
  assert.equal(mismatch.code, "ui_surface_unavailable");
  const current = inspect();
  const item = await take(surface);
  await call(item.id + "/reply", { surface, result: { ...reply, diagnostic: "private-value" } });
  assert.deepEqual(await current, reply);
  config.workspaces = config.workspaces.filter(workspace => workspace.id !== "office");
  assert.equal((await inspect(target(surface))).code, "ui_surface_unavailable");
  assert.deepEqual(await call("surfaces"), { surfaces: [] });
});

test("new registrations and replies cannot cross a generation change while the policy check runs", async () => {
  const { register, inspect, take, call, policy } = fixture();
  policy.verify = async () => { policy.generation++; return true; };
  await assert.rejects(register(), { status: 404 });
  policy.verify = async () => true;
  const surface = await register();
  const request = inspect();
  const item = await take(surface);
  policy.verify = async () => { policy.generation++; return true; };
  await assert.rejects(call(item.id + "/reply", { surface, result: reply }), { status: 404 });
  assert.equal((await request).code, "ui_surface_unavailable");
});

test("a normal poll refreshes the same lease without rotating its epoch", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 100_000 });
  const { register, call, pending } = fixture();
  const surface = await register();
  const before = await call("surfaces");
  for (let i = 0; i < 5; i++) {
    t.mock.timers.tick(15_000);
    assert.deepEqual(await pending(surface), { items: [] });
    assert.deepEqual(await call("surfaces"), before);
  }
});

test("extension commands require a verified surface and cannot outlive revocation in the delivery queue", async () => {
  const { register, call, take, pending, policy } = fixture();
  const action = { kind: "command", input: { id: "module.notes.save.composer._r_1_" } };
  const surface = await register();
  await call("pending");
  const dispatched = call("request", action);
  const item = await take(surface);
  assert.deepEqual(item.input, action.input);
  assert.deepEqual((await call("pending")).items, []);
  const response = { ok: true, id: action.input.id, effects, result: { saved: true } };
  await call(item.id + "/reply", { result: response, surface });
  assert.deepEqual(await dispatched, response);
  const stale = call("request", action);
  await new Promise(resolve => setImmediate(resolve));
  policy.enabled = false;
  await assert.rejects(pending(surface), { status: 404 });
  assert.equal((await stale).code, "ui_surface_unavailable");
  assert.equal((await call("request", action)).code, "ui_surface_unavailable");
  assert.deepEqual((await call("pending")).items, []);
});

test("agent context keeps native commands when extension discovery is revoked or unverifiable", async () => {
  const { register, call, policy } = fixture();
  await register();
  await call("pending");
  const native = { id: "library.open" };
  const actions = [native, query.input, { id: "module.notes.save.composer._r_1_" }];
  async function available() {
    const result = call("request", { kind: "context" });
    const { items } = await call("pending?wait=1");
    await call(items[0].id + "/reply", { result: { ok: true, context: { availableAffordances: actions } } });
    return (await result).context.availableAffordances;
  }
  assert.deepEqual(await available(), actions);
  policy.enabled = false;
  assert.deepEqual(await available(), [native]);
  policy.enabled = true;
  policy.verify = async () => { throw new Error("Unavailable"); };
  assert.deepEqual(await available(), [native]);
});

test("the verified surface can finish a confirmation after the ordinary poll lease but within the command deadline", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 100_000 });
  const { register, call, take } = fixture();
  const id = "module.notes.send.composer._r_1_";
  const surface = await register();
  const result = call("request", { kind: "command", input: { id } });
  const item = await take(surface);
  t.mock.timers.tick(30_000);
  const approved = { ok: true, id, effects, result: { confirmed: true } };
  await call(item.id + "/reply", { surface, result: approved });
  assert.deepEqual(await result, approved);
});
