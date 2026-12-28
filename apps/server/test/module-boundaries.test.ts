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

async function worker(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "module-service-"));
  let active = "org_closed";
  const den = await serve({ hostname: "127.0.0.1", port: 0, fetch: request => {
    if (new URL(request.url).pathname.endsWith("/v1/org")) return Response.json({
      organization: { id: active }, features: { openworkModules: false },
    });
    return Response.json({ allowLocalModels: true, allowCustomProviders: true });
  } });
  const origin = "http://127.0.0.1:" + den.port;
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
