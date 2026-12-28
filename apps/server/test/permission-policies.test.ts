import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as preview from "../src/engine-v2-preview.js";
import type { ConfirmServerRequest, ServerManagementFacts, ServerPermissionPolicies, ServerRequestFacts } from "../src/permission-policies.js";
import { serve } from "../src/serve-node.js";
import { startServer } from "../src/server.js";
import { TokenService } from "../src/tokens.js";
import type { ServerConfig } from "../src/types.js";

const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

const workspace = "/workspace/ws_fixture";
const session = "/session/ses_private";
const v1 = `${workspace}/opencode${session}/message`;
const v2 = `${workspace}/opencode2/api${session}/prompt`;
const legacy = `/opencode${session}/prompt_async`;
const inbox = `${workspace}/inbox?path=private.txt`;
const file = { type: "file", filename: "private.txt", mime: "text/plain", url: "data:text/plain;base64,YWJj" };
const image = { type: "image", data: "private-image", mimeType: "image/png" };
const caller = { workspaceId: "ws_fixture", actor: "remote", scope: "collaborator" };

async function fixture(permissionPolicies?: ServerPermissionPolicies, confirmServerRequest?: ConfirmServerRequest) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "permission-policies-")));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, "project");
  await mkdir(directory);
  const env = {
    OPENWORK_DATA_DIR: root, OPENWORK_RUNTIME_DB: join(root, "runtime.sqlite"), OPENCODE_DB: join(root, "history.db"),
    OPENWORK_TOKEN_STORE: join(root, "tokens.json"), OPENWORK_ENGINE_V2_PREVIEW: "0", OPENWORK_INBOX_ENABLED: "1",
  };
  for (const [key, value] of Object.entries(env)) {
    const original = process.env[key];
    process.env[key] = value;
    cleanup.push(() => {
      if (original === undefined) delete process.env[key];
      else process.env[key] = original;
    });
  }

  const calls: { path: string; body: string }[] = [];
  const engine = await serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const path = new URL(request.url).pathname;
    calls.push({ path, body: await request.text() });
    if (path === `/api${session}`) return Response.json({ data: { id: "ses_private", location: { directory } } });
    if (path === `/api${session}/message` || path === "/api/mcp") return Response.json({ data: [] });
    return Response.json({ ok: true });
  } });
  cleanup.push(engine.stop);
  const url = `http://127.0.0.1:${engine.port}`;
  const config: ServerConfig = {
    host: "127.0.0.1", port: 0, token: "fixture-client", hostToken: "fixture-host", configPath: join(root, "server.json"),
    approval: { mode: "auto", timeoutMs: 50 }, corsOrigins: [], authorizedRoots: [directory],
    workspaces: [{ id: "ws_fixture", name: "Fixture", preset: "starter", path: directory, workspaceType: "local", baseUrl: url }],
    readOnly: false, startedAt: Date.now(), tokenSource: "generated", hostTokenSource: "generated", logFormat: "json", logRequests: false,
  };
  // Keep the real v2 admission, session ownership, instruction sync and proxy.
  // Only its sidecar connection points to the local HTTP fixture.
  const create = preview.createEngineV2Preview;
  const connection = spyOn(preview, "createEngineV2Preview").mockImplementation(options => ({
    ...create(options), connection: () => ({ url, username: "opencode", password: "fixture-engine" }),
  }));
  const app = await startServer(config, { deferManagedEngineStartup: true, permissionPolicies, confirmServerRequest }).finally(() => connection.mockRestore());
  cleanup.push(app.stop);
  function send(path: string, body?: BodyInit, method = "POST", token = config.token) {
    const headers = new Headers({ authorization: `Bearer ${token}`, "x-openwork-client-id": "private-client" });
    if (typeof body === "string") headers.set("content-type", "application/json");
    return fetch(`http://127.0.0.1:${app.port}${path}`, { method, headers, body });
  }
  const host = (path: string, method = "GET", body?: string) => fetch(`http://127.0.0.1:${app.port}${path}`, {
    headers: { "x-openwork-host-token": config.hostToken, "content-type": "application/json" }, method, body,
  });
  return { send, host, calls, config, directory, inboxPath: join(directory, ".opencode/openwork/inbox/private.txt") };
}

async function blocked(response: Response, code = "permission_denied", status = 403) {
  expect(response.status).toBe(status);
  expect(await response.json()).toMatchObject({ code });
}

test("management rules protect configuration through host, workspace, legacy and both engine APIs without names or bodies", async () => {
  const seen: ServerManagementFacts[] = [];
  const { host, send, calls } = await fixture({
    "server.management": [{ id: "locked", version: 1, evaluate(facts) {
      expect(Object.isFrozen(facts)).toBe(true);
      seen.push(facts);
      return facts.access === "change" ? "deny" : "pass";
    } }],
  });
  const body = JSON.stringify({ name: "private-name", value: "private-content", approved: true });
  const cases: [string, string, string, boolean?][] = [
    ["providers", "PATCH", "/runtime-config/providers", true],
    ["providers", "POST", "/cloud-provider-sync/providers/private-id/oauth/start", true],
    ["providers", "POST", `${workspace}/runtime-config/disabled-providers`],
    ["providers", "PUT", `${workspace}/default-model`],
    ["plugins", "POST", `${workspace}/plugins`],
    ["plugins", "DELETE", `${workspace}/cloud-plugins/private-id`],
    ["skills", "DELETE", `/w/ws_fixture${workspace}/skills/private-id`],
    ["commands", "POST", `${workspace}/commands`],
    ["mcp", "POST", `${workspace}/mcp/private-id/enabled`],
    ["mcp", "DELETE", `${workspace}/mcp/private-id/auth`],
    ["mcp", "POST", `${workspace}/mcp/openwork-cloud/reconcile`],
    ["mcp", "GET", "/mcp/oauth/callback?code=private-code"],
    ["configuration", "PATCH", `${workspace}/config`],
    ["configuration", "POST", `${workspace}/opencode-config`],
    ["configuration", "POST", `${workspace}/desktop-cloud-sync`],
    ["imports", "POST", `${workspace}/opencode-import/connections`],
    ["environment", "PUT", "/env", true],
    ["permissions", "PUT", `${workspace}/permissions/mode`],
    ["permissions", "PUT", `${workspace}/authorized-folders`],
    ["permissions", "PUT", `${workspace}/sandbox-settings`],
    ["tokens", "POST", "/tokens", true],
    ["providers", "PUT", "/opencode/auth/private-id"],
    ["providers", "POST", `${workspace}/opencode/provider/private-id/oauth/callback`],
    ["connections", "POST", `${workspace}/opencode2/api/integration/private-id/connect/key`],
    ["configuration", "PATCH", "/w/ws_fixture/opencode/global/config"],
    ["configuration", "PATCH", `${workspace}/opencode2/api/config`],
    ["mcp", "POST", "/opencode/mcp/private-id/connect"],
    ["mcp", "DELETE", `${workspace}/opencode2/api/mcp/private-id`],
    ["engine-other", "POST", `${workspace}/opencode2/api/private-endpoint`],
    ["connections", "DELETE", `${workspace}/opencode2/api/integration/private-id/connections/private-account`],
    ["mcp", "GET", "/opencode/mcp/private-id/auth/callback?code=private-code"],
    ["skills", "POST", "/experimental/connect/skills/folder"],
    ["configuration", "PUT", "/experimental/connect/state", true],
    ["configuration", "POST", `${workspace}/engine/reload`],
  ];
  for (const [resource, method, path, local] of cases) {
    const payload = method === "GET" ? undefined : body;
    const response = local ? await host(path, method, payload) : await send(path, payload, method);
    expect([path, response.status, seen.at(-1)?.resource]).toEqual([path, 403, resource]);
    await blocked(response);
  }
  expect(seen).toHaveLength(cases.length);
  expect(JSON.stringify(seen)).not.toContain("private");
  expect(seen[0]).toMatchObject({ surface: "server", actor: "host", workspaceId: null, access: "change" });
  expect(seen[6]).toMatchObject({ surface: "workspace", ...caller, access: "change" });
  expect(seen[11]).toMatchObject({ actor: "unresolved", scope: null, access: "change" });
  expect(calls).toEqual([]);
  expect((await host("/env/status")).status).toBe(200);
  expect(seen.at(-1)).toMatchObject({ resource: "environment", access: "read" });
  expect((await send("/workspaces", undefined, "GET")).status).toBe(200);
  expect((await send(v1, "{}")).status).toBe(200);
  expect((await send(v2, "{}")).status).toBe(200);
  expect(seen).toHaveLength(cases.length + 1);
});

test("a provider restriction preserves a saved default and cannot confer write access", async () => {
  let access = true;
  const { send, config } = await fixture({
    "server.management": [{ id: "defaults", version: 1, evaluate: f =>
      !access && f.resource === "providers" && f.access === "change" ? "deny" : "pass" }],
  });
  const target = `${workspace}/default-model`;
  const model = { providerID: "fixture", modelID: "default" };
  const set = (token?: string) => send(target, '{"model":null}', "PUT", token);
  const read = async () => (await (await send(target, undefined, "GET")).json()).model;
  expect((await send(target, JSON.stringify({ model }), "PUT")).status).toBe(200);
  access = false;
  await blocked(await set());
  expect(await read()).toEqual(model);
  access = true;
  const viewer = await new TokenService(config).create("viewer");
  await blocked(await set(viewer.token), "forbidden");
  config.readOnly = true;
  await blocked(await set(), "read_only");
  expect(await read()).toEqual(model);
  config.readOnly = false;
  expect((await set()).status).toBe(200);
  expect(await read()).toBeNull();
});

test("management and request rules share one trusted confirmation, recheck restrictions and never accept a caller answer", async () => {
  let closed = false;
  let stop = false;
  let asks = 0;
  const { send, calls } = await fixture({
    "server.management": [{ id: "review", version: 1, evaluate: f => {
      if (f.resource === "configuration") throw new Error("private failure");
      return closed ? "deny" : "ask";
    } }],
    "server.request": [{ id: "review", version: 1, evaluate: () => stop ? "deny" : "ask" }],
  }, async facts => {
    asks++;
    expect(facts).toMatchObject({ resource: "mcp", access: "change", route: "/*" });
    if (asks === 2) closed = true;
    return true;
  });
  const attempt = () => send("/opencode/mcp/private-name/connect", '{"approved":true}');
  expect((await attempt()).status).toBe(200);
  await blocked(await attempt());
  closed = false;
  await blocked(await send("/opencode/config", "{}", "PATCH"));
  await blocked(await send("/mcp/oauth/callback?code=private", undefined, "GET"), "permission_required");
  stop = true;
  await blocked(await attempt());
  expect(asks).toBe(2);
  expect(calls.filter(c => c.path.endsWith("/connect"))).toHaveLength(1);
});

test("a restricted Environment panel can deny all seven host routes and leave workspace discovery available", async () => {
  const { host, send } = await fixture({
    "server.request": [{ id: "sealed-environment", version: 1, evaluate: ({ route }) =>
      route === "/env" || route.startsWith("/env/") ? "deny" : "pass" }],
  });
  for (const path of ["/env?includeValues=false", "/env/keys", "/env/status", "/env/EXAMPLE"]) {
    await blocked(await host(path));
  }
  for (const path of ["/env", "/env/status"]) await blocked(await host(path, "PUT", "{}"));
  await blocked(await host("/env/EXAMPLE", "DELETE"));
  expect((await host("/w/ws_fixture/env/keys")).status).toBe(404);
  expect((await send("/workspaces", undefined, "GET")).status).toBe(200);
});

test("one server rule covers API, workspace, host, anonymous and engine routes without exposing inputs", async () => {
  const seen: ServerRequestFacts[] = [];
  const { send, host, calls } = await fixture({
    "server.request": [{ id: "closed", version: 1, evaluate(facts) { seen.push(facts); return "deny"; } }],
  });
  await blocked(await send("/capabilities", undefined, "GET", "invalid"), "unauthorized", 401);
  // The fixture defers startup. Both probes must report that state, even when all routes are denied.
  expect((await send("/health", undefined, "GET")).status).toBe(503);
  expect((await send("/w/ws_fixture/health", undefined, "GET")).status).toBe(503);
  expect(seen).toHaveLength(0);
  await blocked(await send("/experimental/extensions/call?private=1", JSON.stringify({ approved: true })));
  await blocked(await send("/w/ws_fixture/workspace/ws_fixture/inbox?path=private", "private"));
  await blocked(await host("/env/private"));
  await blocked(await send("/anonymous-inference/v1/chat/completions", "{}"));
  for (const path of [v1, legacy, v2]) await blocked(await send(path, JSON.stringify({ text: "private" })));
  expect(seen.map(item => [item.surface, item.route, item.actor, item.scope])).toEqual([
    ["server", "/experimental/extensions/call", "remote", "collaborator"],
    ["workspace", "/workspace/:id/inbox", "remote", "collaborator"],
    ["server", "/env/:key", "host", "owner"],
    ["server", "/anonymous-inference/v1/chat/completions", "unresolved", null],
    ["opencode", "/session/:id/message", "remote", "collaborator"],
    ["opencode", "/session/:id/prompt_async", "remote", "collaborator"],
    ["opencode2", "/session/:id/prompt", "remote", "collaborator"],
  ]);
  expect(seen.every(Object.isFrozen)).toBe(true);
  expect(JSON.stringify(seen)).not.toContain("private");
  expect(calls).toEqual([]);
});

test("a trusted answer is per request, cannot override another rule and rechecks both policy and token", async () => {
  let allow = false;
  let open = true;
  let files = true;
  let confirmations = 0;
  let onAnswer = async () => {};
  const { send, host, calls } = await fixture({
    "attachments.add": [{ version: 1, id: "files", evaluate: () => files ? "pass" : "deny" }],
    "server.request": [{ version: 1, id: "guard", evaluate: facts =>
      facts.actor === "host" ? "pass" : open ? "ask" : "deny" }],
    "workspace.request": [{ version: 1, id: "narrow", evaluate: facts => facts.surface === "opencode2" ? "deny" : "pass" }],
  }, async () => { confirmations++; await onAnswer(); return allow; });
  await blocked(await send(v1, JSON.stringify({ approved: true })));
  allow = true;
  expect((await send(v1, "{}")).status).toBe(200);
  await blocked(await send(v2, "{}"));
  await blocked(await send("/anonymous-inference/v1/chat/completions", "{}"), "permission_required");
  expect(confirmations).toBe(2);
  onAnswer = async () => { files = false; };
  await blocked(await send(v1, JSON.stringify({ parts: [image] })));
  onAnswer = async () => { open = false; };
  await blocked(await send(v1, "{}"));
  open = true;
  const issued = await (await host("/tokens", "POST", JSON.stringify({ scope: "collaborator" }))).json();
  onAnswer = async () => { expect((await host(`/tokens/${issued.id}`, "DELETE")).status).toBe(200); };
  await blocked(await send(legacy, "{}", "POST", issued.token));
  expect(confirmations).toBe(5);
  expect(calls.filter(call => call.path.endsWith("/message"))).toHaveLength(1);
});

test("one attachment decision covers direct uploads and structured v1, v2 and legacy proxy bodies", async () => {
  const decisions: unknown[] = [];
  const { send, calls, inboxPath } = await fixture({
    "attachments.add": [{ version: 1, id: "no-files", evaluate(facts) { decisions.push(facts); return "deny"; } }],
  });
  const form = new FormData();
  form.set("file", new File(["private bytes"], "private.txt"));
  const mixed = JSON.stringify({ parts: [{ type: "text", text: "private prompt" }, file, image] });
  const requests: [string, BodyInit][] = [
    [inbox, "private bytes"],
    [`/w/ws_fixture${workspace}/inbox`, form],
    [v1, mixed],
    [v1, JSON.stringify({ parts: [{ type: "file", url: "file:///private/report.txt" }] })],
    [`/w/ws_fixture/opencode${session}/command`, mixed],
    [legacy, JSON.stringify({ parts: [image] })],
    [`${v2}?user=private`, JSON.stringify({ text: "private", files: [{ uri: "private-url", mime: "text/plain" }] })],
    [v2, JSON.stringify({ content: [{ image: "data:image/png;base64,AA==" }] })],
    [`${workspace}/opencode2/api${session}/command`, JSON.stringify({ images: ["private-image"] })],
    [`${workspace}/opencode2/api/experimental/session/import`, JSON.stringify({ messages: [{ content: [file] }] })],
  ];
  for (const [path, body] of requests) await blocked(await send(path, body));
  expect(decisions).toEqual(requests.map(() => caller));
  expect(calls).toEqual([]);
  await expect(readFile(inboxPath)).rejects.toMatchObject({ code: "ENOENT" });

  const prompts: [string, unknown][] = [
    [v1, { parts: [{ type: "text", text: "Explain file:///report and data:image/png" }] }],
    [legacy, { parts: [{ type: "text", text: JSON.stringify(file) }] }],
    [v2, { text: "Workspace attachments: discuss images", files: [], images: [] }],
  ];
  for (const [path, payload] of prompts) {
    const body = JSON.stringify(payload, null, 2);
    expect((await send(path, body)).status).toBe(200);
    expect(calls.at(-1)?.body).toBe(body);
  }
  expect(decisions).toHaveLength(requests.length);
});

test("without policies the host saves uploads and forwards attachment bytes unchanged", async () => {
  const { send, calls, inboxPath } = await fixture();
  expect((await send(inbox, "original bytes")).status).toBe(200);
  expect(await readFile(inboxPath, "utf8")).toBe("original bytes");
  for (const path of [v1, v2, legacy]) {
    const body = JSON.stringify(path === v2 ? { text: "read", files: [file] } : { parts: [file, image] }, null, 2);
    expect((await send(path, body)).status).toBe(200);
    expect(calls.at(-1)?.body).toBe(body);
  }
});

test("ask, policy errors and timeouts fail closed even under automatic host approvals", async () => {
  const { send, calls, inboxPath } = await fixture({
    "attachments.add": [{ version: 1, id: "confirm", evaluate: () => "ask" }],
    "workspace.request": [{ version: 1, id: "offline", evaluate(facts) {
      if (facts.surface === "opencode") throw new Error("private fault");
      if (facts.surface === "opencode2") return new Promise<never>(() => {});
      return "pass";
    } }],
  });
  await blocked(await send(inbox, "bytes"), "permission_required");
  await blocked(await send(v1, "{}"));
  await blocked(await send(v2, "{}"));
  expect(calls).toEqual([]);
  await expect(readFile(inboxPath)).rejects.toMatchObject({ code: "ENOENT" });
});

test("workspace and engine rules see only safe route metadata, including aliases and unknown endpoints", async () => {
  const decisions: unknown[] = [];
  const { send, calls } = await fixture({
    "workspace.request": [{ version: 1, id: "restrict", evaluate(facts) { decisions.push(facts); return "deny"; } }],
  });
  await blocked(await send(`/w/ws_fixture${workspace}/skills/private-name?path=private`, undefined, "DELETE"));
  await blocked(await send(`${v1}?secret=private`, JSON.stringify({ parts: [file] })));
  await blocked(await send(v2, JSON.stringify({ text: "private text" })));
  await blocked(await send("/opencode/unknown/private-id", undefined, "GET"));
  expect(decisions).toEqual([
    { ...caller, method: "DELETE", surface: "workspace", route: "/workspace/:id/skills/:name" },
    { ...caller, method: "POST", surface: "opencode", route: "/session/:id/message" },
    { ...caller, method: "POST", surface: "opencode2", route: "/session/:id/prompt" },
    { ...caller, method: "GET", surface: "opencode", route: "/*" },
  ]);
  expect(calls).toEqual([]);
});

test("passing policies cannot override authentication, scope, read-only mode, validation or manual approval", async () => {
  const { send, config, calls, directory, inboxPath } = await fixture({
    "attachments.add": [{ version: 1, id: "pass", evaluate: () => "pass" }],
    "workspace.request": [{ version: 1, id: "pass", evaluate: () => "pass" }],
  });
  const viewer = await new TokenService(config).create("viewer");
  await blocked(await send(inbox, "bytes", "POST", "wrong"), "unauthorized", 401);
  for (const path of [inbox, v1, legacy, v2]) {
    await blocked(await send(path, JSON.stringify({ parts: [file] }), "POST", viewer.token), "forbidden");
  }
  await blocked(await send(v1, "bad json"), "invalid_request", 400);
  config.readOnly = true;
  for (const path of [inbox, v1, legacy, v2]) {
    await blocked(await send(path, JSON.stringify({ parts: [file] })), "read_only");
  }
  config.readOnly = false;
  config.approval.mode = "manual";
  await blocked(await send(`${workspace}/files/content`, JSON.stringify({ path: "notes.txt", content: "changed" })), "write_denied");
  await expect(readFile(join(directory, "notes.txt"))).rejects.toMatchObject({ code: "ENOENT" });
  expect(calls).toEqual([]);
  config.approval.mode = "auto";
  expect((await send(inbox, "allowed")).status).toBe(200);
  expect(await readFile(inboxPath, "utf8")).toBe("allowed");
  const body = JSON.stringify({ text: "read", files: [file] });
  expect((await send(v2, body)).status).toBe(200);
  expect(calls.at(-1)).toEqual({ path: `/api${session}/prompt`, body });
});
