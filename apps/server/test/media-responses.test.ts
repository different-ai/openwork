import assert from "node:assert/strict";
import { mkdtemp, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "bun:test";

type Item = Record<string, unknown>;
const genericError = /^Error: Could not analyze this recording\.$/;
const audioDuration = mock(async (_path: string, _signal: AbortSignal) => 20);
const metadata = (duration = 25) => ({ duration_seconds: duration, width: 1280, height: 720, source_fps: 30, has_audio: true });
const clip = (call: Item, image = "data:image/jpeg;base64,YQ=="): Item => ({
  type: "video_read_call_output",
  call_id: call.call_id,
  execution: "client",
  status: "completed",
  output: { frames: [{ timestamp_seconds: 1, image_url: image }] },
});
const decodeVideoCall = mock(async (_path: string, call: Item, _signal: AbortSignal): Promise<Item> =>
  call.type === "video_metadata_call"
    ? { type: "video_metadata_call_output", call_id: call.call_id, execution: "client", output: metadata() }
    : clip(call),
);
const decodeAudioWindow = mock(async (_path: string, _start: number, _duration: number, _signal: AbortSignal) => "data:audio/wav;base64,AQID");
mock.module("../src/media-decoder.js", () => ({ audioDuration, decodeAudioWindow, decodeVideoCall }));
const { analyzeRecording } = await import("../src/media-responses.js");

const metaCall = { type: "video_metadata_call", id: "vmc_1", call_id: "call_meta", execution: "client", video_id: "recording" };
const readCall = (index: number) => ({
  type: "video_read_call", id: `vrc_${index}`, call_id: `call_${index}`, execution: "client", video_id: "recording",
  status: "completed", start_seconds: 1, end_seconds: 2, modalities: ["frames"], frames: { fps: 1 }, compression: 0.05,
});
const message = (text: string, id = "msg_final") => ({ type: "message", id, status: "completed", role: "assistant", content: [{ type: "output_text", text }] });
const reply = (...output: Item[]) => Response.json({ status: "completed", output });
const analyze = (send: (body: Item) => Promise<Response>, overrides: Partial<Parameters<typeof analyzeRecording>[0]> = {}) =>
  analyzeRecording({ path: "/private/example.mp4", mime: "video/mp4", question: "What happened?", model: "gpt-6.3-astra", signal: new AbortController().signal, send, ...overrides });

async function recording() {
  const root = await mkdtemp(join(tmpdir(), "openwork-media-responses-"));
  const path = join(root, "recording");
  await writeFile(path, Buffer.from([1, 2, 3]));
  return { path, [Symbol.asyncDispose]: () => rm(root, { recursive: true, force: true }) };
}

test("audio uses inline input_audio without tools or uploads, for MP3 and WAV", async () => {
  await using file = await recording();
  for (const [mime, wire] of [["audio/mp3", "audio/mpeg"], ["audio/x-wav", "audio/wav"]]) {
    const send = mock(async (body: Item) => {
      assert.equal(body.store, false);
      assert.deepEqual(body.include, ["reasoning.encrypted_content"]);
      assert.equal(body.model, "gpt-6.3-astra");
      assert.equal(body.tools, undefined);
      assert.deepEqual(body.input, [{ role: "user", content: [{ type: "input_audio", audio_url: `data:${wire};base64,AQID` }, { type: "input_text", text: "What happened?" }] }]);
      return reply(message("  A doorbell rang.  "));
    });
    assert.equal(await analyze(send, { mime, path: file.path }), "A doorbell rang.");
    assert.equal(send.mock.calls.length, 1);
  }
});

test("video replays full encrypted reasoning and mixed client calls in order", async () => {
  const read = readCall(1);
  const reasoning = { type: "reasoning", id: "rs_1", summary: [], encrypted_content: "ciphertext" };
  const interim = message("Not grounded yet.", "msg_interim");
  const bodies: Item[] = [];
  const result = await analyze(async (body) => {
    bodies.push(body);
    return bodies.length === 1 ? reply(reasoning, metaCall, read, interim) : reply(message("The car turned left."));
  }, { mime: "video/quicktime" });
  assert.equal(result, "The car turned left.");
  assert.equal(bodies.length, 2);
  for (const body of bodies) {
    assert.equal(body.store, false);
    assert.equal(body.previous_response_id, undefined);
    assert.deepEqual(body.include, ["reasoning.encrypted_content"]);
    assert.deepEqual(body.tools, [{ type: "video_read", execution: "client" }]);
    assert.ok(!JSON.stringify(body).includes("/private/example.mp4"));
  }
  assert.deepEqual(bodies[0].input, [{ role: "user", content: [
    { type: "input_video_reference", execution: "client", video_id: "recording" },
    { type: "input_text", text: "What happened?" },
  ] }]);
  assert.deepEqual(bodies[1].input, [
    ...(bodies[0].input as Item[]), reasoning, metaCall, read, interim,
    { type: "video_metadata_call_output", call_id: "call_meta", execution: "client", output: metadata() },
    clip(read),
  ]);
});

test("early, metadata-only, and unavailable video answers do not count as grounded", async () => {
  await assert.rejects(analyze(async () => reply(message("A guess."))), genericError);
  let requests = 0;
  await assert.rejects(analyze(async () => ++requests === 1 ? reply(metaCall) : reply(message("Another guess."))), genericError);
  assert.equal(requests, 2);
  requests = 0;
  decodeVideoCall.mockImplementationOnce(async (_path, call) => ({ type: "video_metadata_call_output", call_id: call.call_id, execution: "client", output: metadata() }));
  decodeVideoCall.mockImplementationOnce(async () => { throw new Error("/private/decoder stderr"); });
  await assert.rejects(analyze(async (body) => {
    if (++requests === 1) return reply(readCall(1));
    assert.ok(!JSON.stringify(body).includes("/private/decoder"));
    const diagnostic = (body.input as Item[]).at(-1);
    assert.equal(diagnostic?.call_id, "call_1");
    assert.equal(typeof diagnostic?.output, "string");
    return reply(message("Still a guess."));
  }), genericError);
  assert.equal(requests, 2);
});

test("bad call identifiers, wrong source, duplicate IDs and stale unencrypted reasoning never decode", async () => {
  const read = readCall(1);
  for (const output of [
    [{ ...read, call_id: "bad\n" }],
    [{ ...read, id: "bad id" }],
    [{ ...read, video_id: "different" }],
    [{ ...read, execution: "server" }],
    [{ ...read, file_id: "file_unrelated" }],
    [read, { ...read, id: "vrc_2" }],
    [{ type: "reasoning", id: "rs_1", summary: [] }, read],
  ]) {
    const before = decodeVideoCall.mock.calls.length;
    const send = mock(async () => reply(...output));
    await assert.rejects(analyze(send), genericError);
    assert.equal(decodeVideoCall.mock.calls.length - before, 1, "only local preflight metadata is decoded");
    assert.equal(send.mock.calls.length, 1);
  }
});

test("mismatched decoder outputs do not supply evidence to the gateway", async () => {
  decodeVideoCall.mockImplementationOnce(async (_path, call) => ({ type: "video_metadata_call_output", call_id: call.call_id, execution: "client", output: metadata() }));
  decodeVideoCall.mockImplementationOnce(async (_path, call) => ({ ...clip(call), call_id: "call_other" }));
  let round = 0;
  await assert.rejects(analyze(async (body) => {
    if (++round === 1) return reply(readCall(1));
    const last = (body.input as Item[]).at(-1);
    assert.equal(last?.call_id, "call_1");
    assert.equal(typeof last?.output, "string");
    assert.ok(!JSON.stringify(body).includes("call_other"));
    return reply(message("A guess."));
  }), genericError);
  assert.equal(round, 2);
});

test("32 MiB budget includes previous inline media and all replay; oversized new reads get a diagnostic", async () => {
  const image = `data:image/jpeg;base64,${"A".repeat(18 * 1024 * 1024)}`;
  decodeVideoCall.mockImplementationOnce(async (_path, call) => ({ type: "video_metadata_call_output", call_id: call.call_id, execution: "client", output: metadata() }));
  decodeVideoCall.mockImplementationOnce(async (_path, call) => clip(call, image));
  decodeVideoCall.mockImplementationOnce(async (_path, call) => clip(call, image));
  let round = 0;
  const result = await analyze(async (body) => {
    assert.ok(Buffer.byteLength(JSON.stringify(body)) < 32 * 1024 * 1024);
    if (++round <= 2) return reply(readCall(round));
    const items = body.input as Item[];
    assert.deepEqual(items[2], clip(readCall(1), image));
    assert.equal(items.at(-1)?.call_id, "call_2");
    assert.equal(typeof items.at(-1)?.output, "string");
    return reply(message("I can describe only the first shot."));
  }, { mime: "video/webm" });
  assert.equal(result, "I can describe only the first shot.");
  assert.equal(round, 3);
});

test("repeated reads and excessive call batches stop at fixed limits", async () => {
  let rounds = 0;
  await assert.rejects(analyze(async () => reply(readCall(++rounds))), genericError);
  assert.equal(rounds, 8);
  const before = decodeVideoCall.mock.calls.length;
  await assert.rejects(analyze(async () => reply(...Array.from({ length: 17 }, (_, i) => readCall(i)))), genericError);
  assert.equal(decodeVideoCall.mock.calls.length - before, 1);
});

test("large and long audio uses independent windows with original offsets", async () => {
  await using file = await recording();
  const audio = { path: file.path, mime: "audio/wav" };
  const send = mock(async (body: Item) => {
    assert.ok(Array.isArray(body.input) && body.input.length === 1);
    return reply(message("a sound"));
  });
  audioDuration.mockResolvedValueOnce(1260);
  const result = await analyze(send, audio);
  assert.match(result, /840.00–1260.00 seconds/);
  assert.equal(send.mock.calls.length, 3);
  await truncate(file.path, 24 * 1024 * 1024);
  await analyze(send, audio);
  assert.equal(send.mock.calls.length, 4);
});

test("invalid duration or MIME fails before sending", async () => {
  await using file = await recording();
  const send = mock(async () => reply(message("Not sent")));
  const audio = { path: file.path, mime: "audio/wav" };
  audioDuration.mockResolvedValueOnce(3600);
  await assert.rejects(analyze(send, audio), genericError);
  decodeVideoCall.mockImplementationOnce(async (_path, call) => ({ type: "video_metadata_call_output", call_id: call.call_id, execution: "client", output: metadata(0) }));
  await assert.rejects(analyze(send), genericError);
  await assert.rejects(analyze(send, { mime: "video/mpeg" }), genericError);
  assert.equal(send.mock.calls.length, 0);
});

test("aborts and errors are generic and no follow-up is sent after cancellation", async () => {
  const controller = new AbortController();
  let requests = 0;
  await assert.rejects(analyze(async () => {
    requests++;
    controller.abort(new Error("/private/path"));
    return reply(readCall(1));
  }, { signal: controller.signal }), { name: "AbortError", message: "Recording analysis was canceled." });
  assert.equal(requests, 1);
  await assert.rejects(analyze(async () => new Response("provider secret", { status: 502 })), genericError);
  await assert.rejects(analyze(async () => Response.json({ status: "incomplete", output: [message("Partial output")] })), genericError);
});
