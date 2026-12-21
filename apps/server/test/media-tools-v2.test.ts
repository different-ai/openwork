import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test, type TestContext } from "node:test";
import { z } from "zod";
import { managedDesktopPolicy } from "../src/managed-desktop-policy.js";
import { createManagedOpencodeV2Server, renderOpencodeV2Config } from "../src/managed-opencode-v2.js";
import { createV2ContextBridge, type EngineConnection } from "../src/opencode-v2-context-bridge.js";
import contextPlugin from "../src/opencode-plugins/openwork-context-v2.js";
import { serve } from "../src/serve-node.js";
import type { ServerConfig } from "../src/types.js";
import { fakeEngine, type Answer } from "./fixtures/drive-approval-engine.js";

type Context = Parameters<typeof contextPlugin.setup>[0];
type Catalog = Record<string, Parameters<Parameters<Context["tool"]["transform"]>[0]>[0] extends { add(tool: infer Tool): void } ? Tool : never>;
const question = "What can you hear?";

async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "media-tools-v2-")));
  const directory = join(root, "workspace");
  await mkdir(directory);
  let enabled = false;
  let orgReads = 0;
  let mediaDisclosures = 0;
  let origin = "";
  const provider = () => ({ id: "ipr_fixture", name: "Fixture", providerConfig: {
    npm: "@ai-sdk/openai", api: `${origin}/api/v1/providers/ipr_fixture`,
  }, models: [{ id: "gwm_fixture", upstreamModelId: "gpt-6.3-astra" }] });
  const den = await serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const { pathname } = new URL(request.url);
    if (pathname === "/v1/org") {
      orgReads++;
      return Response.json({ features: { mediaUnderstanding: enabled } });
    }
    if (pathname === "/v1/me/desktop-config") return Response.json({});
    if (pathname === "/v1/inference-providers") return Response.json({ inferenceProviders: [provider()] });
    if (pathname === "/v1/inference-providers/ipr_fixture/connect") return Response.json({ inferenceProvider: { ...provider(), apiKey: "ow_gw_fixture" } });
    if (pathname === "/api/v1/providers/ipr_fixture/responses") mediaDisclosures++;
    return new Response(null, { status: 404 });
  } });
  origin = `http://127.0.0.1:${den.port}`;
  const config: ServerConfig = {
    host: "127.0.0.1", port: 0, token: "client", hostToken: "host", configPath: join(root, "server.json"),
    approval: { mode: "auto", timeoutMs: 1000 }, corsOrigins: [], authorizedRoots: [root], trustedDenOrigin: origin,
    workspaces: [{ id: "ws_fixture", path: directory, name: "Fixture", workspaceType: "local", preset: "starter" }],
    readOnly: false, startedAt: 0, tokenSource: "generated", hostTokenSource: "generated", logFormat: "json", logRequests: false,
  };
  let session = { baseUrl: origin, orgId: "org_fixture", token: "off" };
  let connection: EngineConnection | undefined;
  const policy = managedDesktopPolicy(config);
  t.after(async () => { await den.stop(); await rm(root, { recursive: true, force: true }); });
  await policy.setSession(session);
  await policy.mediaUnderstandingEnabled(session);
  const bridge = await createV2ContextBridge(async () => { throw new Error("Unexpected host dispatch"); }, () => connection, undefined, undefined, config, () => session);
  t.after(() => bridge.close());
  return {
    bridge, directory, root, config, counts: () => ({ orgReads, mediaDisclosures }),
    connect(next: EngineConnection | undefined) { connection = next; },
    async enable() { enabled = true; session = { ...session, token: "on" }; await policy.setSession(session); await policy.mediaUnderstandingEnabled(session); },
    request(name: "read_audio" | "read_video", sessionId: string, override = {}) {
      return fetch(bridge.url, { method: "POST", signal: AbortSignal.timeout(10_000),
        headers: { authorization: `Bearer ${bridge.token}`, "content-type": "application/json" },
        body: JSON.stringify({ name, sessionId, caller: { directory, messageId: "msg_media", callId: "call_media", agent: "build" },
          input: { path: `.opencode/openwork/inbox/chat-attachments/${sessionId}/clip.${name === "read_audio" ? "wav" : "mp4"}`, question }, ...override }),
      });
    },
  };
}

async function register(options: Context["options"], directory: string) {
  const catalog: Catalog = {};
  let scope: ((event: { sessionID: string; messages: unknown; tools: Catalog }) => Promise<void>) | undefined;
  const stop = await contextPlugin.setup({ options, location: { directory },
    tool: { async hook() { return { async dispose() {} }; },
      async transform(callback) { callback({ add(tool) { catalog[tool.name] = tool; } }); return { async dispose() {} }; } },
    session: { async hook(name, callback) {
      if (name === "context") scope = callback as typeof scope;
      return { async dispose() {} };
    } },
    skill: { async transform() { return { async dispose() {} }; }, async reload() {} },
  });
  return { catalog, stop, async visible() {
    const tools = { ...catalog };
    assert.ok(scope);
    await scope({ sessionID: "ses_fixture", messages: [], tools });
    return tools;
  } };
}

test("recording tools are gated on each request using the org cache, with fresh chat approval required for execution", { timeout: 25_000 }, async t => {
  const f = await fixture(t);
  const native = await register({ url: f.bridge.url, token: f.bridge.token }, f.directory);
  t.after(native.stop);
  const answer: Answer = { effect: "allow" };
  const engine = await fakeEngine(answer);
  t.after(engine.close);
  f.connect(engine.connection);
  for (const name of ["read_audio", "read_video"]) {
    assert.equal(native.catalog[name].options.codemode, false);
    assert.equal((await native.visible())[name], undefined);
  }
  assert.equal((await f.request("read_audio", "ses_fixture")).status, 400);
  assert.deepEqual(f.counts(), { orgReads: 1, mediaDisclosures: 0 });
  assert.equal(engine.asked.length, 0);
  await f.enable();
  assert.ok((await native.visible()).read_audio);
  assert.ok((await native.visible()).read_video);
  assert.deepEqual(f.counts(), { orgReads: 2, mediaDisclosures: 0 });
  assert.equal((await f.request("read_audio", "ses_fixture", { caller: { directory: f.root, messageId: "msg_media", callId: "call_media" } })).status, 400);
  assert.equal((await f.request("read_video", "ses_fixture", { caller: undefined })).status, 400);
  assert.equal(engine.asked.length, 0);
  const call = { sessionID: "ses_fixture", signal: AbortSignal.timeout(10_000), messageID: "msg_media", id: "call_media" };
  await assert.rejects(native.catalog.read_audio.execute({ path: "clip.wav", question }, call), /not approved/);
  answer.effect = "ask";
  answer.reply = "reject";
  await assert.rejects(native.catalog.read_audio.execute({ path: "clip.wav", question }, call), /not approved/);
  answer.reply = "always";
  await assert.rejects(native.catalog.read_audio.execute({ path: "clip.wav", question }, call), /not approved/);
  assert.equal(engine.asked.length, 3);
  const scopes = engine.asked.map(({ body }) => {
    assert.equal(body.action, "read_audio");
    assert.deepEqual(body.source, { type: "tool", messageID: "msg_media", id: "call_media" });
    assert.deepEqual(body.save, []);
    const resources = z.tuple([z.string(), z.string()]).parse(body.resources);
    assert.match(resources[0], /clip\.wav.*OpenAI.*gpt-6\.3-astra.*What can you hear\?/);
    return resources[1];
  });
  assert.equal(new Set(scopes).size, 3);
  answer.reply = "once";
  await assert.rejects(native.catalog.read_audio.execute({ path: "clip.wav", question }, call), /Could not analyze this recording/);
  assert.equal(engine.prompts.length, 3);
  assert.equal(f.counts().mediaDisclosures, 0);
});

test("native V2 prompts for a bridge-originated media request with an ask rule", { timeout: 35_000 }, async t => {
  const bin = process.env.OPENWORK_TEST_OPENCODE2 ?? "/Applications/OpenWork.app/Contents/Resources/sidecars/opencode2";
  try { await access(bin); } catch { return t.skip("Requires the desktop OpenCode V2 binary"); }
  const f = await fixture(t);
  await f.enable();
  const home = join(f.root, "home");
  await mkdir(home);
  const engine = await createManagedOpencodeV2Server({ bin, rootDir: join(f.root, "engine"), contextTools: f.bridge,
    env: { HOME: home, XDG_CONFIG_HOME: join(home, "config"), XDG_DATA_HOME: join(home, "data"), XDG_CACHE_HOME: join(home, "cache"), XDG_STATE_HOME: join(home, "state"), OPENCODE_DISABLE_MODELS_FETCH: "true" },
  });
  t.after(() => engine.close());
  f.connect(engine);
  const config = renderOpencodeV2Config({ providers: [], skills: [], contextTools: f.bridge, contextPluginDirectory: f.directory });
  const permissions = z.array(z.object({ action: z.string(), resource: z.string(), effect: z.string() })).parse(config.permissions)
    .filter(rule => ["read_audio", "read_video"].includes(rule.action));
  assert.deepEqual(permissions, ["read_audio", "read_video"].map(action => ({ action, resource: "*", effect: "ask" })));
  const { json } = await engine.fetchJson("/api/session", { method: "POST", body: {
    title: "Media approval witness", location: { directory: f.directory }, permissions,
  } });
  const id = z.object({ data: z.object({ id: z.string() }) }).parse(json).data.id;
  let early: Response | undefined;
  const result = f.request("read_video", id).then(response => (early = response));
  void result.catch(() => undefined);
  const pending = z.object({ data: z.array(z.object({ id: z.string(), resources: z.array(z.string()), save: z.array(z.string()) })) });
  for (let attempt = 0; attempt < 80; attempt++) {
    if (early) assert.fail(`Tool settled before native approval: ${early.status} ${await early.text()}`);
    const response = await engine.fetchJson(`/api/session/${id}/permission`, { directory: f.directory });
    const prompt = pending.parse(response.json).data[0];
    if (!prompt) { await delay(40); continue; }
    assert.deepEqual(prompt.save, []);
    assert.match(prompt.resources[0], /clip\.mp4.*frames and audio|frames and audio.*clip\.mp4/);
    await engine.fetchJson(`/api/session/${id}/permission/${prompt.id}/reply`, { directory: f.directory, method: "POST", body: { decision: "reject" } });
    assert.equal((await result).status, 400);
    assert.equal(f.counts().mediaDisclosures, 0);
    return;
  }
  assert.fail("Native media approval did not appear");
});
