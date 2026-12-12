import assert from "node:assert/strict";
import { mkdtemp, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { analyzeVertexRecording } from "../src/media-vertex.js";

type Body = Record<string, unknown>;
const BYTE_LIMIT = 32 * 1024 * 1024;
const generic = { name: "Error", message: "Could not analyze this recording." };
const canceled = { name: "AbortError", message: "Recording analysis was canceled." };
const candidate = (parts: Body[] = [{ text: "A bell rang." }], finishReason = "STOP") => ({
  finishReason,
  content: { role: "model", parts },
});
const answer = (...parts: Body[]) => Response.json({ candidates: [candidate(parts.length ? parts : undefined)] });

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "openwork-vertex-recording-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "fixture");
  await writeFile(path, Buffer.from([1, 2, 3]));
  const args = { path, mime: "video/mp4", question: "What happened?", model: "gemini-fixture", signal: new AbortController().signal };
  return { path, args };
}

test("Vertex generateContent sends a single inline audio or video part without model or local path", async (t) => {
  const { args } = await fixture(t);
  for (const [mime, mimeType] of [
    ["audio/mpeg", "audio/mpeg"], ["audio/mp3", "audio/mpeg"], ["audio/x-wav", "audio/wav"],
    ["video/mp4", "video/mp4"], ["video/quicktime", "video/quicktime"], ["video/webm", "video/webm"],
  ]) {
    const send = t.mock.fn(async (body: Body) => {
      assert.deepEqual(Object.keys(body).sort(), ["contents", "systemInstruction"]);
      assert.deepEqual(body.contents, [{ role: "user", parts: [{ inlineData: { mimeType, data: "AQID" } }, { text: args.question }] }]);
      assert.doesNotMatch(JSON.stringify(body), /gemini-fixture|openwork-vertex-recording/);
      return answer({ text: "not public", thought: true }, { text: " A bell " }, { text: "rang. " });
    });
    assert.equal(await analyzeVertexRecording({ ...args, mime, send }), "A bell rang.");
    assert.equal(send.mock.callCount(), 1);
  }
});

test("the strict 32 MiB budget accounts for base64, escaped text, UTF-8 and the full JSON envelope", async (t) => {
  const { path, args } = await fixture(t);
  const question = 'Find the line "🛎️" and the speaker.';
  let overhead = 0;
  await analyzeVertexRecording({ ...args, question, send: async (body) => {
    overhead = Buffer.byteLength(JSON.stringify(body)) - 4;
    return answer();
  } });
  const rawLimit = Math.floor((BYTE_LIMIT - 1 - overhead) / 4) * 3;
  await truncate(path, rawLimit);
  const send = t.mock.fn(async (body: Body) => {
    const bytes = Buffer.byteLength(JSON.stringify(body));
    assert.ok(bytes < BYTE_LIMIT && bytes >= BYTE_LIMIT - 4);
    return answer();
  });
  assert.equal(await analyzeVertexRecording({ ...args, question, send }), "A bell rang.");
  await truncate(path, rawLimit + 1);
  await assert.rejects(analyzeVertexRecording({ ...args, question, send }), generic);
  assert.equal(send.mock.callCount(), 1);
});

test("unsupported recordings, empty files, blank questions and an already stopped operation do not send", async (t) => {
  const { path, args } = await fixture(t);
  const send = t.mock.fn(async () => answer());
  await assert.rejects(analyzeVertexRecording({ ...args, mime: "application/octet-stream", send }), generic);
  await assert.rejects(analyzeVertexRecording({ ...args, question: " ", send }), generic);
  await truncate(path, 0);
  await assert.rejects(analyzeVertexRecording({ ...args, send }), generic);
  const controller = new AbortController();
  controller.abort(new Error("private reason"));
  await assert.rejects(analyzeVertexRecording({ ...args, signal: controller.signal, send }), canceled);
  assert.equal(send.mock.callCount(), 0);
});

test("non-success, blocked, incomplete or malformed provider results never return partial or private text", async (t) => {
  const { args } = await fixture(t);
  const responses = [
    new Response("private provider detail", { status: 502 }),
    new Response("not JSON"),
    new Response(null, { status: 204 }),
    Response.json({ error: { message: "private provider detail" }, candidates: [candidate()] }),
    Response.json({ promptFeedback: { blockReason: "SAFETY", blockReasonMessage: "private provider detail" }, candidates: [candidate()] }),
    Response.json({ candidates: [candidate([{ text: "partial" }], "MAX_TOKENS")] }),
    Response.json({ candidates: [{ ...candidate(), safetyRatings: [{ blocked: true }] }] }),
    Response.json({ candidates: [{ content: { parts: [{ text: "missing completion status" }] } }] }),
    Response.json({ candidates: [candidate([{ text: "internal only", thought: true }])] }),
    Response.json({ candidates: [candidate([{ functionCall: { name: "unexpected" } }])] }),
    Response.json({ candidates: [candidate([{ text: " " }])] }),
    Response.json({ candidates: [] }),
  ];
  for (const response of responses) {
    await assert.rejects(analyzeVertexRecording({ ...args, send: async () => response }), generic);
  }
  await assert.rejects(analyzeVertexRecording({ ...args, send: async () => { throw new Error("private transport detail"); } }), generic);
});

test("oversized streamed response is canceled without buffering the rest", async (t) => {
  const { args } = await fixture(t);
  let discarded = false;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new Uint8Array(BYTE_LIMIT)); },
    cancel() { discarded = true; },
  });
  await assert.rejects(analyzeVertexRecording({ ...args, send: async () => new Response(stream) }), generic);
  assert.equal(discarded, true);
});

test("abort settles promptly if transport is pending and discards any late body", { timeout: 2000 }, async (t) => {
  const { args } = await fixture(t);
  const controller = new AbortController();
  const sent = Promise.withResolvers<void>();
  const late = Promise.withResolvers<Response>();
  const discarded = Promise.withResolvers<void>();
  const result = analyzeVertexRecording({ ...args, signal: controller.signal, send: () => {
    sent.resolve();
    return late.promise;
  } });
  await sent.promise;
  controller.abort(new Error("private reason"));
  await assert.rejects(result, canceled);
  late.resolve(new Response(new ReadableStream({ cancel() { discarded.resolve(); } })));
  await discarded.promise;
});

test("abort cancels a stalled response body and never returns partial output", { timeout: 2000 }, async (t) => {
  const { args } = await fixture(t);
  const controller = new AbortController();
  const reading = Promise.withResolvers<void>();
  let discarded = false;
  const stream = new ReadableStream({
    pull() { reading.resolve(); },
    cancel() { discarded = true; },
  }, { highWaterMark: 0 });
  const result = analyzeVertexRecording({ ...args, signal: controller.signal, send: async () => new Response(stream) });
  await reading.promise;
  controller.abort(new Error("private reason"));
  await assert.rejects(result, canceled);
  assert.equal(discarded, true);
});
