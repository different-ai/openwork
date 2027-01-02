import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { managedDesktopPolicy } from "../src/managed-desktop-policy.js";
import { startServer } from "../src/server.js";
import { serve } from "../src/serve-node.js";
import type { ServerConfig } from "../src/types.js";

function environment(t: TestContext, key: string, value: string) {
  const prior = process.env[key];
  process.env[key] = value;
  t.after(() => { if (prior === undefined) delete process.env[key]; else process.env[key] = prior; });
}

function localPreview(t: TestContext) {
  environment(t, "VITE_OPENWORK_MODULES_DEV", "1");
  environment(t, "OPENWORK_DEV_MODE", "1");
  environment(t, "OPENWORK_HOST", "127.0.0.1");
  environment(t, "OPENWORK_REMOTE_ACCESS", "0");
}

async function worker(t: TestContext, options?: { organization?: (request: Request) => Response; binding?: (origin: string) => unknown }) {
  const root = await mkdtemp(join(tmpdir(), "module-service-"));
  environment(t, "OPENCODE_DB", join(root, "test-history.db"));
  let active = "org_closed";
  const den = await serve({ hostname: "127.0.0.1", port: 0, fetch: request => {
    if (new URL(request.url).pathname.endsWith("/v1/org")) return options?.organization?.(request) ?? Response.json({
      organization: { id: active }, features: { openworkModules: false },
    });
    return Response.json({ allowLocalModels: true, allowCustomProviders: true });
  } });
  const origin = "http://127.0.0.1:" + den.port;
  if (options?.binding) environment(t, "OPENWORK_UI_SERVICES", JSON.stringify(options.binding(origin)));
  const config: ServerConfig = {
    host: "127.0.0.1", port: 0, token: "test", hostToken: "test-host", configPath: join(root, "server.json"),
    approval: { mode: "auto", timeoutMs: 1000 }, corsOrigins: [], authorizedRoots: [root], trustedDenOrigin: origin,
    workspaces: [{ id: "ws_fixture", path: root, name: "Notes", workspaceType: "local", preset: "starter" }],
    readOnly: false, startedAt: Date.now(), tokenSource: "generated", hostTokenSource: "generated", logFormat: "json", logRequests: false,
  };
  const server = await startServer(config, { deferManagedEngineStartup: true });
  t.after(async () => { await server.stop(); await den.stop(); await rm(root, { recursive: true, force: true, maxRetries: 4 }); });
  const url = "http://127.0.0.1:" + server.port;
  const headers = { authorization: "Bearer " + config.token };
  const host = { "X-OpenWork-Host-Token": config.hostToken };
  return {
    url, headers, host, origin, policy: managedDesktopPolicy(config),
    verify(org: string) { active = org; },
    async signIn(orgId: string) {
      const response = await fetch(url + "/den-session", { method: "PUT", headers: { ...host, "Content-Type": "application/json" },
        body: JSON.stringify({ baseUrl: origin + "/api/den", orgId, token: "fixture-session" }) });
      assert.equal(response.status, 204);
    },
  };
}

test("39 — an optional client cannot bypass an organization attachment rule", async t => {
  const app = await worker(t);
  const rules = [
    { denOrigin: app.origin, organizationId: "org_closed", decision: "deny" },
    { denOrigin: app.origin, organizationId: "org_open", decision: "allow" },
  ];
  environment(t, "OPENWORK_REQUIRED_ATTACHMENT_RULES", JSON.stringify(rules));
  const upload = () => fetch(app.url + "/workspace/ws_fixture/inbox?path=chat-attachments/notes.txt",
    { method: "POST", headers: app.headers, body: "Notes" });
  assert.equal((await upload()).status, 403);
  await app.signIn("org_closed");
  const response = await upload();
  assert.equal(response.status, 403);
  assert.match(await response.text(), /attachments_denied/);
  for (const route of ["/session/one/prompt_async", "/api/session/one/prompt", "/session/one/queue", "/session/one/steer",
    "/%73ession/one/command", "/session/one/message", "/experimental/ui-control/request"]) {
    const engine = !route.startsWith("/experimental");
    const body = JSON.stringify({ parts: [{ type: "file", mime: "text/plain", url: "file:///example" }] });
    const request = new Request(app.url + route, { method: "POST", body });
    await assert.rejects(app.policy.assertRequest(request, route, engine), { code: "attachments_denied" });
  }
  await app.signIn("org_open");
  assert.equal((await upload()).status, 403);
  app.verify("org_open");
  assert.equal((await upload()).status, 200);
  for (const invalid of ["invalid", "[]", JSON.stringify([rules[1], rules[1]])]) {
    process.env.OPENWORK_REQUIRED_ATTACHMENT_RULES = invalid;
    assert.equal((await upload()).status, 403);
  }
});

test("17 — only the host can use an operator-bound speech destination, with no redirect or public fallback", async t => {
  localPreview(t);
  const token = crypto.randomUUID();
  let attempts = 0;
  const service = await serve({ hostname: "127.0.0.1", port: 0, fetch: async request => {
    assert.equal(request.headers.get("authorization"), "Bearer " + token);
    assert.equal(request.headers.get("content-type"), "audio/webm");
    assert.equal(await request.text(), "clip");
    attempts++;
    return attempts === 1 ? Response.json({ text: "Project notes" }) : Response.redirect("http://127.0.0.1:1/");
  } });
  t.after(() => service.stop());
  environment(t, "OPENWORK_LOCAL_TRANSCRIBERS", JSON.stringify([{ name: "desk", port: service.port, token }]));
  const app = await worker(t);
  const send = (headers: Record<string, string>, name = "desk") => fetch(app.url + "/modules/speech/" + name, {
    method: "POST", headers: { ...headers, "content-type": "audio/webm" }, body: "clip",
  });
  assert.ok([401, 403].includes((await send(app.headers)).status));
  assert.equal((await send(app.host, "other")).status, 403);
  assert.deepEqual(await (await send(app.host)).json(), { text: "Project notes" });
  assert.equal((await send(app.host)).status, 502);
  await app.signIn("org_closed");
  assert.equal((await send(app.host)).status, 403);
  assert.equal(attempts, 2);
});

test("17 — correction is optional, scoped and can receive only a successful local transcript", async t => {
  localPreview(t);
  const token = crypto.randomUUID();
  const secret = "c".repeat(43);
  const seen: unknown[] = [];
  const service = await serve({ hostname: "127.0.0.1", port: 0, fetch: async request => {
    if (new URL(request.url).pathname === "/v1/transcribe") return Response.json({ text: "Open notes" });
    assert.equal(request.headers.get("authorization"), "Bearer " + secret);
    assert.equal(request.headers.get("content-type"), "application/json");
    seen.push(await request.json());
    if (seen.length === 2) return new Response(null, { status: 503 });
    return Response.json({ result: seen.length === 1 ? "Open notes." : secret });
  } });
  t.after(() => service.stop());
  const origin = "http://127.0.0.1:" + service.port;
  environment(t, "OPENWORK_LOCAL_TRANSCRIBERS", JSON.stringify([{ name: "desk", port: service.port, token }]));
  environment(t, "OPENWORK_TRANSCRIPT_CORRECTORS", JSON.stringify([
    { name: "proofreader", origin, token: secret, scope: "local" },
    { name: "managed", origin, token: secret, scope: { denOrigin: origin, organizationId: "another", userId: "someone" } },
  ]));
  const app = await worker(t);
  const send = async (suffix: string, headers = app.host as Record<string, string>) =>
    fetch(app.url + "/modules/speech/desk" + (suffix ? "/correction/" + suffix : ""), {
      method: "POST", headers: { ...headers, "content-type": "audio/webm" }, body: "private audio",
    });
  const fallback = { text: "Open notes", fallback: true };
  assert.ok([401, 403].includes((await send("proofreader", app.headers)).status));
  assert.deepEqual(await (await send("")).json(), { text: "Open notes" });
  for (const name of ["managed", "unbound"]) assert.deepEqual(await (await send(name)).json(), fallback);
  assert.equal(seen.length, 0);
  assert.deepEqual(await (await send("proofreader")).json(), { text: "Open notes." });
  assert.deepEqual(await (await send("proofreader")).json(), fallback);
  assert.deepEqual(await (await send("proofreader")).json(), fallback);
  assert.equal(seen.length, 3);
  for (const entry of seen) {
    const data = entry as { request: string };
    assert.match(data.request, /^[0-9a-f-]{36}$/);
    assert.deepEqual(entry, { action: "gateway.correct@1", input: { text: "Open notes" }, request: data.request });
  }
});

test("only host callers can resolve explicit named views and never credentials, query strings or ambiguous entries", async t => {
  localPreview(t);
  const app = await worker(t);
  const url = "http://127.0.0.1:46700/inbox";
  const binding = "inbox";
  const resolve = (headers: Record<string, string> = app.host) => fetch(app.url + "/modules/views/inbox", { headers });
  environment(t, "OPENWORK_MODULE_VIEWS", JSON.stringify([{ binding, url }]));
  assert.ok([401, 403].includes((await resolve(app.headers)).status));
  const approved = await resolve();
  assert.equal(approved.headers.get("cache-control"), "no-store");
  assert.deepEqual(await approved.json(), { binding, url });
  for (const invalid of [url + "?x=1", url + "#draft", "https://user:password@app.invalid/", "file:///etc/", "http://app.invalid/"]) {
    process.env.OPENWORK_MODULE_VIEWS = JSON.stringify([{ binding, url: invalid }]);
    assert.equal((await resolve()).status, 503);
  }
  process.env.OPENWORK_MODULE_VIEWS = JSON.stringify([{ binding, url }, { binding, url }]);
  assert.equal((await resolve()).status, 404);
});

test("reviewed services require the host token, expected release, person, service allowlist and live scope", async t => {
  localPreview(t);
  const token = "t".repeat(43);
  const digest = "a".repeat(64);
  let member = "seller", calls = 0, revoked = false;
  const service = await serve({ hostname: "127.0.0.1", port: 0, fetch: async request => {
    assert.equal(request.headers.get("authorization"), "Bearer " + token);
    if (request.method === "GET") return Response.json({
      identity: { org: "local", kind: "person", member, actor: member },
      operations: [{ action: "sales.board@1" }, { action: "sales.approve@1" }],
    });
    calls++;
    const body = await request.json() as { action: string };
    assert.equal(body.action, "sales.board@1");
    if (revoked) return Response.json({ message: "unavailable" }, { status: 403 });
    return Response.json({ member });
  } });
  t.after(() => service.stop());
  environment(t, "OPENWORK_UI_SERVICES", JSON.stringify({
    scope: "local", digest, token, member, origin: "http://127.0.0.1:" + service.port,
    services: { sales: ["sales.board@1"], notes: ["daybook.list@1"] }, provider: null,
  }));
  const app = await worker(t);
  const url = app.url + "/modules/services/";
  const send = (source = "sales", operation = "sales.board@1", extra = {}) =>
    fetch(url + digest, { method: "POST", headers: { ...app.host, "Content-Type": "application/json" },
      body: JSON.stringify({ source, operation, input: {}, ...extra }) });
  assert.ok([401, 403].includes((await fetch(url + digest, { headers: app.headers })).status));
  assert.equal((await fetch(url + "b".repeat(64), { headers: app.host })).status, 403);
  const catalog = await fetch(url + digest, { headers: app.host });
  assert.equal(catalog.headers.get("cache-control"), "no-store");
  assert.deepEqual(await catalog.json(), { services: { sales: ["sales.board@1"], notes: [] }, provider: null });
  assert.equal((await send("sales", "sales.approve@1")).status, 403);
  assert.equal((await send("notes", "sales.board@1")).status, 403);
  assert.equal((await send("notes", "daybook.list@1")).status, 403);
  assert.equal((await send("sales", "sales.board@1", { app: "office" })).status, 400);
  assert.equal((await send("sales", "sales.board@1", { member: "other" })).status, 400);
  assert.equal((await fetch(url + digest, { method: "POST", headers: { ...app.host, "Content-Type": "application/json" }, body: "{" })).status, 400);
  member = "other";
  assert.equal((await send()).status, 403);
  assert.equal(calls, 0);
  member = "seller";
  assert.deepEqual(await (await send()).json(), { member });
  revoked = true;
  assert.equal((await send()).status, 403);
  assert.equal(calls, 2);
  await app.signIn("org_closed");
  assert.equal((await send()).status, 403);
  assert.equal(calls, 2);
});

test("a host token and configured bindings do not activate modules on a signed-out server", async t => {
  environment(t, "OPENWORK_DEV_MODE", "0");
  environment(t, "OPENWORK_MODULE_VIEWS", JSON.stringify([{ binding: "desk", url: "https://example.invalid/" }]));
  environment(t, "OPENWORK_LOCAL_TRANSCRIBERS", JSON.stringify([{ name: "desk", port: 4009, token: "s".repeat(43) }]));
  const digest = "b".repeat(64);
  const app = await worker(t, { binding: origin => ({
    scope: "local", digest, token: "s".repeat(43), member: "user", origin, services: {}, provider: null,
  }) });
  for (const path of ["views/desk", "speech/desk", "services/" + digest]) {
    assert.equal((await fetch(app.url + "/modules/" + path, { headers: app.host })).status, 403);
  }
  assert.equal(await app.policy.allowsModuleServices("local"), false);
  environment(t, "OPENWORK_DEV_MODE", "1");
  environment(t, "OPENWORK_REMOTE_ACCESS", "0");
  environment(t, "OPENWORK_HOST", "127.0.0.1");
  environment(t, "VITE_OPENWORK_MODULES_DEV", "0");
  assert.equal(await app.policy.allowsModuleServices("local"), false);
  environment(t, "VITE_OPENWORK_MODULES_DEV", "1");
  environment(t, "OPENWORK_REMOTE_ACCESS", "1");
  assert.equal(await app.policy.allowsModuleServices("local"), false);
});

test("managed view, local speech and service access require a fresh effective member grant", async t => {
  const digest = "b".repeat(64), userId = "user", organizationId = "org", operation = "desk.read@1";
  let features: unknown = { openworkModules: true };
  let user: string | undefined = userId, member = "member", organization = organizationId, available = true, revokeOnRead = false;
  let inventory = 0, calls = 0;
  const service = await serve({ hostname: "127.0.0.1", port: 0, fetch: request => {
    if (request.method === "GET") {
      inventory++;
      return Response.json({
        identity: { org: organizationId, member: userId, actor: userId, kind: "person" }, operations: [{ action: operation }],
      });
    }
    calls++;
    if (revokeOnRead) features = { openworkModules: false };
    return Response.json({ result: "private" });
  } });
  t.after(() => service.stop());
  environment(t, "OPENWORK_MODULE_VIEWS", JSON.stringify([{ binding: "desk", url: "https://example.invalid/" }]));
  environment(t, "OPENWORK_LOCAL_TRANSCRIBERS", JSON.stringify([{ name: "desk", port: service.port, token: "s".repeat(43) }]));
  const app = await worker(t, {
    organization(request) {
      if (!available || request.headers.get("authorization") !== "Bearer fixture-session" ||
          request.headers.get("x-openwork-org-id") !== organizationId) return new Response(null, { status: 403 });
      return Response.json({ organization: { id: organization }, currentMember: { id: member, userId: user }, features });
    },
    binding: denOrigin => ({
      scope: { denOrigin, organizationId, userId }, digest, token: "s".repeat(43), member: userId,
      origin: "http://127.0.0.1:" + service.port, services: { desk: [operation] }, provider: null,
    }),
  });
  await app.signIn(organizationId);
  const get = async (path: string) => (await fetch(app.url + "/modules/" + path, { headers: app.host })).status;
  const run = () => fetch(app.url + "/modules/services/" + digest, {
    method: "POST", headers: { ...app.host, "Content-Type": "application/json" },
    body: JSON.stringify({ source: "desk", operation, input: {} }),
  });
  const access = () => Promise.all(["views/desk", "speech/desk", "services/" + digest].map(get));
  assert.deepEqual(await access(), [200, 200, 200]);
  assert.equal((await run()).status, 200);
  assert.equal(inventory, 2);
  for (features of [{ openworkModules: false }, {}, { openworkModules: "true" }, null]) {
    assert.deepEqual(await access(), [403, 403, 403]);
    assert.equal((await run()).status, 403);
  }
  features = { openworkModules: true };
  member = "";
  assert.deepEqual(await access(), [403, 403, 403]);
  member = "member";
  user = undefined;
  assert.deepEqual(await access(), [403, 403, 403]);
  user = "another";
  assert.equal(await get("services/" + digest), 403);
  user = userId;
  organization = "another";
  assert.deepEqual(await access(), [403, 403, 403]);
  organization = organizationId;
  available = false;
  assert.deepEqual(await access(), [403, 403, 403]);
  assert.equal(inventory, 2);
  assert.equal(calls, 1);
  available = true;
  revokeOnRead = true;
  const revoked = await run();
  assert.equal(revoked.status, 403);
  assert.doesNotMatch(await revoked.text(), /private/);
  assert.equal(calls, 2);
});

test("an account preview rechecks its loopback member before listing or executing client-only modules", async t => {
  localPreview(t);
  const digest = "c".repeat(64);
  environment(t, "VITE_OPENWORK_MODULES_ACCOUNT", "current");
  environment(t, "OPENWORK_UI_DIGEST", digest);
  let status = 200;
  const relay = await serve({ hostname: "127.0.0.1", port: 0, fetch: request => {
    assert.equal(new URL(request.url).pathname, "/v1/actions");
    assert.equal(request.headers.get("authorization"), "Bearer " + "c".repeat(43));
    if (status !== 200) return new Response(null, { status });
    return Response.json({
      identity: { org: "org", actor: "user", member: "user", app: "dev-session", kind: "person" }, operations: [],
    });
  } });
  t.after(() => relay.stop());
  const app = await worker(t, { binding: () => ({
    scope: "local", digest, token: "c".repeat(43), member: "user", origin: "http://127.0.0.1:" + relay.port,
    localAccount: { organizationId: "org", installation: "dev-session" }, services: {}, provider: null,
  }) });
  const endpoint = app.url + "/experimental/ui-control/surfaces";
  const register = () => fetch(endpoint, {
    method: "POST", headers: { ...app.headers, "Content-Type": "application/json" },
    body: JSON.stringify({ scope: "local", workspaceId: "ws_fixture" }),
  });
  assert.equal((await register()).status, 200);
  const list = async () => (await fetch(endpoint, { headers: app.headers })).json() as Promise<{ surfaces: unknown[] }>;
  assert.equal((await list()).surfaces.length, 1);
  for (status of [403, 503]) {
    assert.deepEqual(await list(), { surfaces: [] });
    assert.equal((await register()).status, 404);
  }
});
