import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test, type TestContext } from "node:test";
import { analyzeAttachment } from "../src/media-analysis.js";
import { runMediaTool } from "../src/media-tools.js";

async function fixture(t: TestContext) {
  const workspace = await mkdtemp(join(tmpdir(), "recording-test-"));
  t.after(() => rm(workspace, { force: true, recursive: true }));
  const path = "chat-attachments/current/clip.mp4";
  const inbox = join(workspace, ".opencode/openwork/inbox");
  await mkdir(join(inbox, "chat-attachments/current"), { recursive: true });
  await writeFile(join(inbox, path), "recording");
  await writeFile(join(workspace, "clip.mp4"), "recording");
  const session = { token: "fixture", orgId: "test", baseUrl: "https://den.invalid" };
  const provider = { id: "ipr_vertex", name: "Vertex", credentialStatus: "ready", providerConfig: {
    npm: "@ai-sdk/google", api: "https://gateway.invalid/api/v1/providers/ipr_vertex",
  }, models: [{ id: "gwm_neon", upstreamModelId: "gemini-4-neon", config: { modalities: { input: ["video", "audio"] } } }] };
  const requests: {url: string; body: string}[] = [];
  const approvals: string[] = [];
  const settings = { enabled: true };
  const fetcher = async (url: string, init?: RequestInit) => {
    if (url.endsWith("/v1/org")) return Response.json({ features: { mediaUnderstanding: settings.enabled } });
    if (url.endsWith("?scope=usable")) return Response.json({ inferenceProviders: [
      { ...provider, id: "ipr_claude", providerConfig: { npm: "@ai-sdk/anthropic" } }, provider,
    ] });
    if (url.endsWith("/ipr_vertex/connect")) return Response.json({ inferenceProvider: { ...provider, apiKey: "ow_gw_fixture" } });
    requests.push({ url, body: String(init?.body) });
    return Response.json({ candidates: [{ finishReason: "STOP", content: { role: "model", parts: [{ text: "Orange" }] } }] });
  };
  const input = { workspace, sessionId: "current", kind: "video" as const, args: { path: "clip.mp4", question: "What color?" },
    fetcher, currentSession: () => session, signal: new AbortController().signal, approve: async (message: string) => { approvals.push(message); } };
  return { input, path, provider, requests, approvals, settings };
}

test("explicit Neon selection posts to the Vertex model endpoint with no Responses fields", async t => {
  const { input, path, requests, approvals } = await fixture(t);
  const result = await analyzeAttachment({ workspace: input.workspace, currentSession: input.currentSession, fetcher: input.fetcher, signal: input.signal,
    body: { path, providerId: "ipr_vertex", model: "gwm_neon", question: "What color?" } });
  assert.equal(result.analysis, "Orange");
  assert.equal(approvals.length, 0);
  assert.equal(requests[0].url, "https://gateway.invalid/api/v1/providers/ipr_vertex/models/gwm_neon:generateContent");
  const data = JSON.parse(requests[0].body);
  assert.equal(data.model, undefined);
  assert.equal(data.contents[0].parts[0].inlineData.mimeType, "video/mp4");
});

test("delegation requires a fresh named approval for each question, returning only evidence", async t => {
  const { input, requests, approvals } = await fixture(t);
  for (const count of [1, 2]) {
    const answer = await runMediaTool(input);
    assert.equal(approvals.length, count);
    assert.match(approvals[count - 1], /clip.mp4.*Google gemini-4-neon.*What color/);
    assert.equal(requests.length, count);
    assert.match(answer, /Orange/);
    assert.doesNotMatch(answer, /ow_gw_|inlineData/);
  }
});

test("an approved audio range sends only the extracted interval to Vertex", async t => {
  const { input, requests, approvals } = await fixture(t);
  if (spawnSync("ffmpeg", ["-version"]).error || spawnSync("ffprobe", ["-version"]).error) return t.skip("requires local media tools");
  const path = join(input.workspace, "tone.wav");
  const clip = spawnSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=6", path]);
  assert.equal(clip.status, 0);
  await runMediaTool({ ...input, kind: "audio", args: { path, question: "Describe the tone", start: 2, end: 4 } });
  assert.match(approvals[0], /excerpt 2-4s/);
  assert.equal(requests.length, 1);
  const media = JSON.parse(requests[0].body).contents[0].parts[0].inlineData;
  assert.equal(media.mimeType, "audio/mpeg");
  const decoded = spawnSync("ffmpeg", ["-v", "error", "-i", "pipe:0", "-ac", "1", "-ar", "16000", "-f", "s16le", "pipe:1"], { input: Buffer.from(media.data, "base64") });
  assert.equal(decoded.status, 0);
  assert.ok(Math.abs(decoded.stdout.length / 32000 - 2) < 0.15);
});

test("no delegation after refusal, permission removal or a changed model assignment", async t => {
  const { input, provider, requests, settings } = await fixture(t);
  await assert.rejects(runMediaTool({ ...input, approve: async () => { throw new Error("declined"); } }), /not approved/);
  await assert.rejects(runMediaTool({ ...input, approve: async () => { settings.enabled = false; } }), /not available/);
  settings.enabled = true;
  await assert.rejects(runMediaTool({ ...input, approve: async () => { provider.models[0].upstreamModelId = "gemini-other"; } }), /not available/);
  assert.equal(requests.length, 0);
});

test("tools refuse private paths, wrong media, invalid ranges and other sessions before approval", async t => {
  const { input, approvals, requests } = await fixture(t);
  for (const args of [{ path: "../clip.mp4" }, { path: ".hidden/a.mp4" }, { path: ".opencode/openwork/inbox/chat-attachments/other/clip.mp4" },
    { path: "a.mp3" }, { start: 1 }, { start: 10, end: 5 }, { start: 0, end: 121 }]) {
    await assert.rejects(runMediaTool({ ...input, args: { ...input.args, ...args } }));
  }
  assert.equal(approvals.length, 0);
  assert.equal(requests.length, 0);
});
