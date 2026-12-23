import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { openAsBlob, writeFileSync } from "node:fs";
import { startServer } from "../src/server.js";
import type { ServerConfig } from "../src/types.js";

async function startWorker(t: TestContext, inference: (payload: string, vertex: boolean) => unknown) {
  const temp = await mkdtemp(join(tmpdir(), "media-http-"));
  const cleanup = () => rm(temp, { recursive: true, force: true, maxRetries: 4 });
  let enabled = false;
  let origin = "";
  const den = createServer(async (req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url?.endsWith("/v1/org")) return res.end(JSON.stringify({ features: { mediaUnderstanding: enabled } }));
    if (req.url?.endsWith("/ipr_fixture/connect")) return res.end(JSON.stringify({ inferenceProvider: {
      id: "ipr_fixture", apiKey: "ow_gw_fixture", providerConfig: { npm: "@ai-sdk/openai", api: `${origin}/api/v1/providers/ipr_fixture` },
      models: [{ id: "gwm_fixture", upstreamModelId: "gpt-6.3-astra" }],
    } }));
    if (req.url?.endsWith("/ipr_vertex/connect")) return res.end(JSON.stringify({ inferenceProvider: {
      id: "ipr_vertex", apiKey: "ow_gw_fixture", providerConfig: { npm: "@ai-sdk/google", api: `${origin}/api/v1/providers/ipr_vertex` },
      models: [{ id: "gwm_fixture", upstreamModelId: "gemini-4-neon", config: { modalities: { input: ["audio", "video"] } } }],
    } }));
    const vertex = req.url === "/api/v1/providers/ipr_vertex/models/gwm_fixture:generateContent";
    if (vertex || req.url === "/api/v1/providers/ipr_fixture/responses") {
      let payload = "";
      for await (const chunk of req) payload += chunk;
      return res.end(JSON.stringify(inference(payload, vertex)));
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
  return { temp, workspace, headers, enable: () => { enabled = true; } };
}

const reply = { status: "completed", output: [{ type: "message", id: "msg_1", role: "assistant", content: [{ type: "output_text", text: "A steady tone" }] }] };

test("worker uploads recordings and only analyzes them for an enabled desktop client", { timeout: 30_000 }, async t => {
  const audio = spawnSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-f", "mp3", "pipe:1"]);
  if (audio.error || spawnSync("ffprobe", ["-version"]).error) return t.skip("needs local media tools");
  assert.equal(audio.status, 0);
  const payloads: string[] = [];
  const { workspace, headers, enable } = await startWorker(t, payload => { payloads.push(payload); return reply; });
  const upload = await fetch(`${workspace}/inbox?path=chat-attachments/session/clip.mp3`, { method: "POST", headers, body: audio.stdout });
  assert.equal(upload.status, 200);
  const { path } = await upload.json();
  const run = () => fetch(`${workspace}/media/analyze`, { method: "POST", headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ path, providerId: "ipr_fixture", model: "gwm_fixture", question: "Describe this sound" }) });
  assert.equal((await run()).status, 403);
  assert.equal(payloads.length, 0);
  enable();
  const result = await run();
  assert.deepEqual(await result.json(), { analysis: "A steady tone" });
  assert.equal(payloads.length, 1);
  assert.ok(payloads[0].includes(audio.stdout.toString("base64")));
});

test("large recordings survive real worker uploads and bounded inference requests", {
  timeout: 300_000, skip: process.env.OPENWORK_TEST_LARGE_MEDIA !== "1",
}, async t => {
  const sizes: number[] = [];
  const durations: number[] = [];
  const frames: number[] = [];
  const { workspace, headers, temp, enable } = await startWorker(t, (payload, vertex) => {
    sizes.push(Buffer.byteLength(payload));
    const body = JSON.parse(payload);
    if (body.tools) {
      const read = body.input.find((item: { type: string }) => item.type === "video_read_call_output");
      if (!read) return { status: "completed", output: [{ type: "video_read_call", execution: "client", video_id: "recording",
        call_id: "call_end", id: "vrc_end", status: "completed", start_seconds: 127, end_seconds: 129,
        modalities: ["frames", "audio"], frames: { fps: 1, size: { width: 320, height: 180 } } }] };
      for (const frame of read.output.frames) frames.push(frame.timestamp_seconds);
      durations.push(Buffer.from(read.output.audio.audio_url.split(",")[1], "base64").readUInt32LE(40) / 48000);
      return reply;
    }
    const part = vertex ? body.contents[0].parts[0].inlineData : { mimeType: "audio/wav", data: body.input[0].content[0].audio_url.split(",")[1] };
    const data = Buffer.from(part.data, "base64");
    if (part.mimeType === "audio/wav") durations.push(data.readUInt32LE(40) / 48000);
    else {
      const segment = join(temp, "verify.mp4");
      writeFileSync(segment, data);
      const probe = spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", segment]);
      durations.push(Number(probe.stdout.toString().trim()));
    }
    return vertex ? { candidates: [{ finishReason: "STOP", content: { role: "model", parts: [{ text: "A steady tone" }] } }] } : reply;
  });
  enable();
  for (const ext of ["wav", "mp4"]) {
    const file = join(temp, `source.${ext}`);
    const args = ext === "wav" ? ["-f", "lavfi", "-i", "sine=frequency=440:duration=1800", "-ac", "2", "-ar", "44100", "-c:a", "pcm_s16le"]
      : ["-f", "lavfi", "-i", "testsrc2=size=640x360:rate=24:duration=130", "-f", "lavfi", "-i", "sine=frequency=440:duration=130",
        "-c:v", "libx264", "-threads", "2", "-preset", "ultrafast", "-b:v", "8M", "-minrate", "8M", "-maxrate", "8M", "-bufsize", "8M", "-x264-params", "nal-hrd=cbr", "-c:a", "aac"];
    const generated = spawnSync("ffmpeg", ["-v", "error", ...args, file]);
    assert.equal(generated.status, 0, generated.stderr?.toString());
    const blob = await openAsBlob(file);
    assert.ok(blob.size > 100 * 1024 * 1024);
    const upload = await fetch(`${workspace}/inbox?path=chat-attachments/session/large.${ext}`, { method: "POST", headers, body: blob });
    assert.equal(upload.status, 200);
    const { path, bytes } = await upload.json();
    assert.equal(bytes, blob.size);
    for (const providerId of ["ipr_fixture", "ipr_vertex"]) {
      sizes.length = 0;
      durations.length = 0;
      const response = await fetch(`${workspace}/media/analyze`, { method: "POST", headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ path, providerId, model: "gwm_fixture", question: "What happens near the end?" }) });
      const result = await response.json();
      t.diagnostic(`${ext} ${bytes} bytes, ${providerId}, requests ${sizes.join(",")}, seconds ${durations.join(",")}`);
      assert.equal(response.status, 200, JSON.stringify(result));
      assert.match(result.analysis, /A steady tone/);
      assert.equal(sizes.length, ext === "wav" ? 5 : 2);
      assert.ok(Math.max(...sizes) < 32 * 1024 * 1024);
      if (ext === "wav") assert.deepEqual(durations, [360, 360, 360, 360, 360]);
      else if (providerId === "ipr_vertex") assert.ok(durations.length === 2 && durations.every(seconds => Math.abs(seconds - 65) < 0.15));
      else { assert.deepEqual(frames, [127, 128]); assert.deepEqual(durations, [2]); }
    }
  }
});
