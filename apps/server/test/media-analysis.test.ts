import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { analyzeAttachment } from "../src/media-analysis.js";

const session = { baseUrl: "https://den.invalid", orgId: "org_fixture", token: "fixture" };
const body = { path: "chat-attachments/session/clip.wav", providerId: "ipr_fixture", model: "gwm_fixture", question: "What plays?" };
const base = "https://gateway.invalid/api/v1/providers/ipr_fixture";
const input = { workspace: "/missing", body, signal: new AbortController().signal, currentSession: () => session };
const enabled = () => Response.json({ features: { mediaUnderstanding: true } });
const connected = (upstreamModelId = "gpt-6.3-astra") => Response.json({ inferenceProvider: {
  id: body.providerId, apiKey: "ow_gw_fixture", providerConfig: { npm: "@ai-sdk/openai", options: { baseURL: base } },
  models: [{ id: body.model, upstreamModelId }],
} });

test("only an explicit managed model and a chat upload may start analysis", async () => {
  let calls = 0;
  for (const override of [{ model: "auto" }, { path: "chat-attachments/../clip.wav" }, { path: "chat-attachments/s/..\\clip.wav" }, { path: "notes/a/b.wav" }, { path: "chat-attachments/s/a.pdf" }]) {
    await assert.rejects(analyzeAttachment({ ...input, body: { ...body, ...override }, fetcher: async () => { calls++; return enabled(); } }), /Choose a supported/);
  }
  assert.equal(calls, 0);
});

test("disabled feature, model mismatch and session switch fail before reading media", async () => {
  await assert.rejects(analyzeAttachment({ ...input, fetcher: async () => Response.json({ features: {} }) }), /not available/);
  await assert.rejects(analyzeAttachment({ ...input, fetcher: async url => url.endsWith("/org") ? enabled() : connected("other") }), /not available/);
  let active = true;
  await assert.rejects(analyzeAttachment({ ...input, currentSession: () => active ? session : null, fetcher: async () => { active = false; return enabled(); } }), /not available/);
});

test("inbox symlinks cannot select a file outside the chat", async t => {
  const workspace = await mkdtemp(join(tmpdir(), "media-test-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const inbox = join(workspace, ".opencode/openwork/inbox/chat-attachments");
  await mkdir(inbox, { recursive: true });
  await writeFile(join(workspace, "clip.wav"), "not an attachment");
  await symlink(workspace, join(inbox, "session"), "junction");
  await assert.rejects(analyzeAttachment({ ...input, workspace, fetcher: async url => url.endsWith("/org") ? enabled() : connected() }), /Choose a supported/);
});

test("real WAV upload reaches managed Responses as sound, without workspace paths", async t => {
  if (spawnSync("ffprobe", ["-version"]).status !== 0) return t.skip("requires ffprobe");
  const workspace = await mkdtemp(join(tmpdir(), "media-test-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const dir = join(workspace, ".opencode/openwork/inbox/chat-attachments/session");
  await mkdir(dir, { recursive: true });
  const wav = Buffer.alloc(32044);
  wav.write("RIFF"); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8); wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(16000, 24); wav.writeUInt32LE(32000, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write("data", 36); wav.writeUInt32LE(32000, 40);
  await writeFile(join(dir, "clip.wav"), wav);
  const requests: Array<[string, RequestInit | undefined]> = [];
  const result = await analyzeAttachment({ ...input, workspace, fetcher: async (url, init) => {
    if (url.endsWith("/org")) return enabled();
    if (url.endsWith("/connect")) return connected();
    requests.push([url, init]);
    return Response.json({ status: "completed", output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "Silence" }] }] });
  } });
  assert.deepEqual(result, { analysis: "Silence" });
  assert.equal(requests.length, 1);
  const [[url, request]] = requests;
  assert.equal(url, `${base}/responses`);
  assert.equal(new Headers(request?.headers).get("authorization"), "Bearer ow_gw_fixture");
  assert.ok(String(request?.body).includes(wav.toString("base64")));
  assert.ok(!String(request?.body).includes(workspace));
});
