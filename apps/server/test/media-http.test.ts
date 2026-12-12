import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { startServer } from "../src/server.js";
import type { ServerConfig } from "../src/types.js";

test("worker uploads recordings and only analyzes them for an enabled desktop client", { timeout: 30_000 }, async t => {
  const audio = spawnSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-f", "mp3", "pipe:1"]);
  if (audio.error || spawnSync("ffprobe", ["-version"]).error) return t.skip("needs local media tools");
  assert.equal(audio.status, 0);
  const temp = await mkdtemp(join(tmpdir(), "media-http-"));
  const cleanup = () => rm(temp, { recursive: true, force: true, maxRetries: 4 });
  let enabled = false;
  let origin = "";
  const payloads: string[] = [];
  const den = createServer(async (req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url?.endsWith("/v1/org")) return res.end(JSON.stringify({ features: { mediaUnderstanding: enabled } }));
    if (req.url?.endsWith("/ipr_fixture/connect")) return res.end(JSON.stringify({ inferenceProvider: {
      id: "ipr_fixture", apiKey: "ow_gw_fixture", providerConfig: { npm: "@ai-sdk/openai", api: `${origin}/api/v1/providers/ipr_fixture` },
      models: [{ id: "gwm_fixture", upstreamModelId: "gpt-6.3-astra" }],
    } }));
    if (req.url === "/api/v1/providers/ipr_fixture/responses") {
      let payload = "";
      for await (const chunk of req) payload += chunk;
      payloads.push(payload);
      return res.end(JSON.stringify({ status: "completed", output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "A steady tone" }] }] }));
    }
    res.end(JSON.stringify({ inferenceProviders: [] }));
  });
  await new Promise<void>(resolve => den.listen(0, "127.0.0.1", resolve));
  t.after(() => { den.closeAllConnections(); den.close(); });
  const address = den.address();
  assert(address && typeof address !== "string");
  origin = `http://127.0.0.1:${address.port}`;
  const config: ServerConfig = {
    host: "127.0.0.1", port: 0, token: "test", hostToken: "test-host", configPath: join(temp, "server.json"),
    approval: { mode: "auto", timeoutMs: 1000 }, corsOrigins: [], authorizedRoots: [temp], trustedDenOrigin: origin,
    workspaces: [{ id: "ws_fixture", path: temp, name: "Media", workspaceType: "local", preset: "starter" }],
    readOnly: false, startedAt: Date.now(), tokenSource: "generated", hostTokenSource: "generated", logFormat: "json", logRequests: false,
  };
  const app = await startServer(config, { deferManagedEngineStartup: true });
  t.after(async () => { await app.stop(); await cleanup(); });
  const local = `http://127.0.0.1:${app.port}`;
  const workspace = `${local}/workspace/ws_fixture`;
  const headers = { authorization: `Bearer ${config.token}` };
  const session = await fetch(`${local}/den-session`, { method: "PUT", headers: { "X-OpenWork-Host-Token": config.hostToken, "Content-Type": "application/json" },
    body: JSON.stringify({ baseUrl: `${origin}/api/den`, orgId: "org_fixture", token: "fixture-session" }) });
  assert.equal(session.status, 204);
  const upload = await fetch(`${workspace}/inbox?path=chat-attachments/session/clip.mp3`, { method: "POST", headers, body: audio.stdout });
  assert.equal(upload.status, 200);
  const { path } = await upload.json();
  const run = () => fetch(`${workspace}/media/analyze`, { method: "POST", headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ path, providerId: "ipr_fixture", model: "gwm_fixture", question: "Describe this sound" }) });
  assert.equal((await run()).status, 403);
  assert.equal(payloads.length, 0);
  enabled = true;
  const result = await run();
  assert.deepEqual(await result.json(), { analysis: "A steady tone" });
  assert.equal(payloads.length, 1);
  assert.ok(payloads[0].includes(audio.stdout.toString("base64")));
});
