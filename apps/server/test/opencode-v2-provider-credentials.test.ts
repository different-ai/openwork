import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { assertOpencodeProxyAllowed, proxyOpencodeV2Request } from "../src/server.js";
import { serve } from "../src/serve-node.js";
import type { Actor, ServerConfig, WorkspaceInfo } from "../src/types.js";

async function fixture(run: (proxy: (method: string, path: string, body?: unknown, actor?: Actor) => Promise<Response>, reads: string[]) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "openwork-native-credentials-"));
  const previous = process.env.OPENWORK_RUNTIME_DB;
  process.env.OPENWORK_RUNTIME_DB = join(root, "runtime.sqlite");
  const directory = join(root, "workspace");
  await mkdir(directory);
  const workspace: WorkspaceInfo = { id: "ws_test", name: "Workspace", path: directory, preset: "starter", workspaceType: "local" };
  const config: ServerConfig = {
    host: "127.0.0.1", port: 0, token: "test", hostToken: "host-test", configPath: join(root, "server.json"),
    approval: { mode: "auto", timeoutMs: 1000 }, corsOrigins: [], workspaces: [workspace], authorizedRoots: [], readOnly: false,
    startedAt: Date.now(), tokenSource: "generated", hostTokenSource: "generated", logFormat: "json", logRequests: false,
  };
  const previousData = process.env.XDG_DATA_HOME;
  const authFile = join(root, "opencode", "auth.json");
  await mkdir(join(root, "opencode"));
  const saved = { type: "api", key: "fixture" };
  const retained = { unknown: saved, unhealthy: saved, stuck: saved, ipr_team: saved, login: { type: "oauth" } };
  await writeFile(authFile, JSON.stringify({ ...retained, missing: saved }));
  process.env.XDG_DATA_HOME = root;
  const reads: string[] = [];
  let accounts = [
    { type: "credential", id: "cred_old", label: "Original", method: "key" },
    { type: "credential", id: "cred_login", label: "Personal", method: "oauth" },
  ];
  const engine = await serve({ hostname: "127.0.0.1", port: 0, fetch: async (request) => {
    const url = new URL(request.url);
    reads.push(`${request.method} ${url.pathname}`);
    if (url.pathname === "/api/model") {
      const variant = { id: "persistent", settings: { reasoningEffort: "disabled", apiKey: "private" } };
      const astra = { id: "gpt-6.3-astra", providerID: "openai", variants: [variant] };
      return Response.json({ data: [astra, { ...astra, providerID: "ipr_team" },
        { ...astra, variants: [{ ...variant, disabled: true }] }] });
    }
    if (url.pathname.startsWith("/auth/")) {
      assert.equal(request.method, "DELETE");
      assert.equal(request.headers.get("authorization"), `Basic ${Buffer.from("opencode:legacy").toString("base64")}`);
      if (url.pathname === "/auth/missing") await writeFile(authFile, JSON.stringify(retained));
      return Response.json(true);
    }
    assert.equal(url.searchParams.get("location[directory]"), directory);
    assert.equal(request.headers.get("authorization"), `Basic ${Buffer.from("opencode:engine-secret").toString("base64")}`);
    if (url.pathname === "/api/integration/sample") return Response.json({ data: { id: "sample", connections: accounts } });
    if (url.pathname === "/api/integration/sample/connect/key") {
      const { key } = await request.json();
      if (key === "rejected") return new Response(null, { status: 400 });
      if (key === "accepted") accounts.unshift({ type: "credential", id: "cred_new", label: "New", method: "key" });
      return new Response(null, { status: 204 });
    }
    if (url.pathname === "/api/credential/cred_login/activate" && request.method === "POST") {
      accounts.sort((a, b) => Number(b.id === "cred_login") - Number(a.id === "cred_login"));
      return new Response(null, { status: 204 });
    }
    if (url.pathname === "/api/credential/cred_login" && request.method === "PATCH") {
      const body = await request.json();
      assert.deepEqual(body, { label: "My account" });
      accounts = accounts.map(item => item.id === "cred_login" ? { ...item, label: body.label } : item);
      return new Response(null, { status: 204 });
    }
    if (url.pathname.startsWith("/api/credential/") && request.method === "DELETE") {
      accounts = accounts.filter(item => item.id !== url.pathname.split("/").at(-1));
      return new Response(null, { status: 204 });
    }
    if (url.pathname === "/api/integration/claude-agent") return Response.json({ data: {
      id: "claude-agent", methods: [{ id: "claude-login", type: "external" }], connections: [
        { type: "credential", id: "cred_claude", method: "external", label: "Claude Code login" },
        { type: "credential", id: "cred_other_method", method: "key", label: "Other method" },
      ],
    } });
    if (url.pathname === "/api/integration/openai") return Response.json({ data: {
      id: "openai", connections: [
        { type: "credential", id: "cred_key", method: "key" },
        { type: "credential", id: "cred_account", method: "oauth" },
        { type: "credential", id: "cred_external", method: "external" },
        { type: "env", id: "OPENAI_API_KEY", method: "key" },
      ],
    } });
    if (/^\/api\/integration\/(missing|unknown|stuck|ipr_team|login)$/.test(url.pathname)) {
      return new Response(null, { status: 404 });
    }
    if (url.pathname === "/api/integration/unhealthy") return new Response(null, { status: 503 });
    if (url.pathname === "/api/integration/other") return Response.json({ data: { id: "openai", connections: [] } });
    if (url.pathname === "/api/credential") return Response.json({ secret: "must-not-reach-the-renderer" });
    if (url.pathname === "/api/integration/claude-agent/connect/external") {
      assert.deepEqual(await request.json(), { methodID: "claude-login" });
      return new Response(null, { status: 204 });
    }
    return new Response(null, { status: 204 });
  } });
  const skipped = ["missing", "unhealthy", "stuck", "ipr_team", "login"];
  const proxy = (method: string, path: string, body?: unknown, actor: Actor = { type: "host" }) => {
    const url = new URL(`http://openwork.test/workspace/ws_test/opencode2${path}?location[directory]=/untrusted`);
    return proxyOpencodeV2Request({
      providerMirror: {
        status: () => ({
          engineOrigin: "manual", engineForced: false, forceUpgradePending: false, v2Only: false,
          enabled: true, chatRouting: true, liveProviderSync: false, running: true, catalogModelIds: [],
          mirroredProviderIds: [], skippedProviderIds: skipped,
          skippedProviders: skipped.map(id => ({ id, reason: "metadata" })),
        }),
        refreshProviders: async () => { reads.push("refresh"); },
      },
      actor, config, workspace, url, proxyPath: `/opencode2${path}`,
      request: new Request(url, { method, headers: { authorization: "Bearer renderer-token", "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) }),
      connection: { url: `http://127.0.0.1:${engine.port}`, username: "opencode", password: "engine-secret" },
    });
  };
  config.externalOpencode = false;
  config.opencodeBaseUrl = `http://127.0.0.1:${engine.port}`;
  config.opencodeUsername = "opencode";
  config.opencodePassword = "legacy";
  try { await run(proxy, reads); }
  finally {
    if (previousData === undefined) delete process.env.XDG_DATA_HOME; else process.env.XDG_DATA_HOME = previousData;
    await engine.stop();
    if (previous === undefined) delete process.env.OPENWORK_RUNTIME_DB; else process.env.OPENWORK_RUNTIME_DB = previous;
    await rm(root, { recursive: true, force: true });
  }
}

test("viewer tokens cannot connect or remove a Claude Code connection", () => {
  for (const [method, path] of [
    ["POST", "/opencode2/api/integration/claude-agent/connect/external"],
    ["DELETE", "/opencode2/api/credential/cred_claude"],
  ]) {
    assert.throws(() => assertOpencodeProxyAllowed({ type: "remote", scope: "viewer" }, method, path), { code: "forbidden" });
    assertOpencodeProxyAllowed({ type: "remote", scope: "collaborator" }, method, path);
  }
});

test("native credential secrets are never exposed to the renderer", async () => {
  await fixture(async (proxy, reads) => {
    for (const [method, path] of [
      ["GET", "/api/credential"], ["GET", "/api/credential/cred_other"],
      ["POST", "/api/credential"], ["PATCH", "/api/credential/cred_other"],
      ["POST", "/api/credential/cred_other/activate"], ["GET", "/api/experimental/credential"],
    ]) await assert.rejects(proxy(method, path), { code: "engine_credentials_private" });
    assert.deepEqual(reads, []);
  });
});

test("only Claude external connection references can be removed", async () => {
  await fixture(async (proxy, reads) => {
    await assert.rejects(proxy("DELETE", "/api/credential/cred_other"), { code: "engine_credentials_private" });
    await assert.rejects(proxy("DELETE", "/api/credential/cred_other_method"), { code: "engine_credentials_private" });
    const result = await proxy("DELETE", "/api/credential/cred_claude");
    assert.equal(result.status, 204);
    assert.deepEqual(reads, [
      "GET /api/integration/claude-agent", "GET /api/integration/claude-agent", "GET /api/integration/claude-agent", "DELETE /api/credential/cred_claude",
    ]);
  });
});

test("Claude sign-in accepts only the official external method and never receives credentials", async () => {
  await fixture(async (proxy, reads) => {
    for (const body of [{ methodID: "other" }, { methodID: "claude-login", token: "not-accepted" }, {}]) {
      await assert.rejects(proxy("POST", "/api/integration/claude-agent/connect/external", body), { code: "invalid_provider_connection" });
    }
    await assert.rejects(proxy("POST", "/api/integration/claude-agent/connect/key", { methodID: "claude-login" }), { code: "invalid_provider_connection" });
    assert.deepEqual(reads, []);
    const result = await proxy("POST", "/api/integration/claude-agent/connect/external", { methodID: "claude-login" });
    assert.equal(result.status, 204);
    assert.deepEqual(reads, ["POST /api/integration/claude-agent/connect/external"]);
  });
});

test("a workspace owner can disconnect only the selected integration's saved keys and OAuth accounts", async () => {
  await fixture(async (proxy, reads) => {
    const path = "/api/integration/openai/connections";
    for (const scope of ["viewer", "collaborator"] as const) {
      await assert.rejects(proxy("DELETE", path, undefined, { type: "remote", scope }), { code: "forbidden" });
    }
    assert.deepEqual(reads, []);
    const result = await proxy("DELETE", path, undefined, { type: "remote", scope: "owner" });
    assert.equal(result.status, 204);
    assert.deepEqual(reads, ["GET /api/integration/openai", "DELETE /api/credential/cred_key", "DELETE /api/credential/cred_account"]);
    await assert.rejects(proxy("DELETE", "/api/integration/other/connections"), { code: "invalid_engine_response" });
    assert.equal(reads.at(-1), "GET /api/integration/other");
  });
});

test("disconnect removes a skipped local key missing from the native catalog and refreshes the list", async () => {
  await fixture(async (proxy, reads) => {
    const path = "/api/integration/missing/connections";
    await assert.rejects(proxy("DELETE", path, undefined, { type: "remote", scope: "collaborator" }), { code: "forbidden" });
    const result = await proxy("DELETE", path);
    assert.equal(result.status, 204);
    assert.deepEqual(reads, ["GET /api/integration/missing", "DELETE /auth/missing", "refresh"]);
    await assert.rejects(proxy("DELETE", path), { code: "provider_unavailable", status: 404 });
    assert.equal(reads.filter(read => read.startsWith("DELETE")).length, 1);
  });
});

test("missing metadata cannot remove organization credentials, OAuth logins or unrelated saved keys", async () => {
  await fixture(async (proxy, reads) => {
    for (const id of ["unknown", "ipr_team", "login"]) {
      await assert.rejects(proxy("DELETE", `/api/integration/${id}/connections`), { status: 404 });
    }
    await assert.rejects(proxy("DELETE", "/api/integration/unhealthy/connections"), { status: 503 });
    assert.equal(reads.some(read => read.startsWith("DELETE") || read === "refresh"), false);
  });
});

test("a successful response cannot hide a local key that was not removed", async () => {
  await fixture(async (proxy, reads) => {
    await assert.rejects(proxy("DELETE", "/api/integration/stuck/connections"), { code: "provider_disconnect_failed" });
    assert.deepEqual(reads, ["GET /api/integration/stuck", "DELETE /auth/stuck"]);
  });
});

test("removing one account preserves other connections and requires a workspace owner", async () => {
  await fixture(async (proxy, reads) => {
    const path = "/api/integration/sample/connections/cred_login";
    await assert.rejects(proxy("DELETE", path, undefined, { type: "remote", scope: "collaborator" }), { code: "forbidden" });
    await assert.rejects(proxy("DELETE", "/api/integration/ipr_team/connections/cred_login"), { code: "provider_account_private" });
    await assert.rejects(proxy("DELETE", "/api/integration/sample/connections/cred_unrelated"), { code: "provider_account_changed" });
    assert.equal((await proxy("DELETE", path)).status, 204);
    assert.deepEqual(reads.filter(item => item.startsWith("DELETE")), ["DELETE /api/credential/cred_login"]);
    await assert.rejects(proxy("DELETE", path), { code: "provider_account_changed" });
  });
});

test("replacement keeps the original until a distinct new active key is confirmed", async () => {
  await fixture(async (proxy, reads) => {
    const path = "/api/integration/sample/connections/cred_old/replace";
    await assert.rejects(proxy("POST", path, { key: "rejected" }), { code: "provider_key_not_saved" });
    await assert.rejects(proxy("POST", path, { key: "unchanged" }), { code: "provider_account_changed" });
    assert.ok(!reads.some(item => item.startsWith("DELETE")));
    assert.equal((await proxy("POST", path, { key: "accepted" })).status, 204);
    assert.deepEqual(reads.filter(item => item.startsWith("DELETE")), ["DELETE /api/credential/cred_old"]);
    await assert.rejects(proxy("POST", path, { key: "stale" }), { code: "provider_account_changed" });
  });
});

test("switch and rename a personal account after checking its provider and ownership", async () => {
  await fixture(async (proxy, reads) => {
    const path = "/api/integration/sample/connections/cred_login";
    await assert.rejects(proxy("POST", path + "/activate", undefined, { type: "remote", scope: "collaborator" }), { code: "forbidden" });
    await assert.rejects(proxy("PATCH", path, { label: "  " }), { code: "invalid_provider_action" });
    await assert.rejects(proxy("PATCH", path, { label: "changed", key: "ignored" }), { code: "invalid_provider_action" });
    await assert.rejects(proxy("POST", "/api/integration/openai/connections/cred_login/activate"), { code: "provider_account_changed" });
    await assert.rejects(proxy("POST", "/api/integration/openai/connections/cred_external/activate"), { code: "provider_account_changed" });
    assert.equal((await proxy("POST", path + "/activate")).status, 204);
    assert.equal((await proxy("PATCH", path, { label: " My account " })).status, 204);
    assert.deepEqual(reads.filter(item => !item.startsWith("GET")), ["POST /api/credential/cred_login/activate", "PATCH /api/credential/cred_login"]);
  });
});

test("the model proxy exposes only the native Astra effort marker and no provider settings", () => fixture(async proxy => {
  const response = await proxy("GET", "/api/model");
  assert.equal(response.status, 200);
  const { data } = await response.json();
  assert.deepEqual(data.map((model: { variants: unknown }) => model.variants), [
    [{ id: "persistent", settings: { reasoningEffort: "disabled" } }], [], [],
  ]);
}));
