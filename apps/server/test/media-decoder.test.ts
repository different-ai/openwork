import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { decode } from "jpeg-js";
import { z } from "zod";
import { audioDuration, decodeAudioWindow, decodeVideoCall, writeMediaExcerpt } from "../src/media-decoder.js";

const signal = new AbortController().signal;
const baseCall = { call_id: "call_fixture", execution: "client", video_id: "fixture", status: "completed" };
const metadata = { ...baseCall, type: "video_metadata_call" };
const read = { ...baseCall, type: "video_read_call", start_seconds: 0.25, end_seconds: 1.25, modalities: ["frames", "audio"], frames: { fps: 4 }, compression: 0.05 };
const framesOutput = z.strictObject({ frames: z.array(z.object({ timestamp_seconds: z.number(), image_url: z.string() })) });
const audioField = { audio: z.object({ start_seconds: z.number(), audio_url: z.string() }) };
const audioOutput = z.strictObject(audioField);
const combinedOutput = framesOutput.extend(audioField);

function ffmpeg(...args: string[]) {
  return execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-nostdin", "-y", ...args], { timeout: 10_000, stdio: "pipe" });
}

function dataUrl(value: string, mime: string) {
  const prefix = `data:${mime};base64,`;
  assert.ok(value.startsWith(prefix));
  return Buffer.from(value.slice(prefix.length), "base64");
}

describe("client video decoder with local synthetic recordings", { timeout: 45_000 }, () => {
  let directory: string;
  let video: string;
  let silent: string;
  let rotated: string;
  let audio: string;
  before(async () => {
    directory = await mkdtemp(join(tmpdir(), "openwork-media-decoder-"));
    video = join(directory, "recording.mp4");
    silent = join(directory, "silent.mp4");
    rotated = join(directory, "rotated.mov");
    audio = join(directory, "audio.wav");
    ffmpeg("-f", "lavfi", "-i", "color=c=red:s=112x64:r=8:d=2,drawbox=x=56:y=0:w=56:h=64:color=blue:t=fill,drawbox=color=lime:t=fill:enable='gte(t,1.25)'",
      "-c:v", "mpeg4", silent);
    ffmpeg("-i", silent, "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=24000:duration=2",
      "-c:v", "copy", "-c:a", "aac", video);
    ffmpeg("-display_rotation:v:0", "90", "-i", silent, "-c", "copy", rotated);
    ffmpeg("-i", video, "-vn", "-t", "0.625", "-c:a", "pcm_s16le", audio);
  });
  after(async () => { if (directory) await rm(directory, { recursive: true, force: true }); });

  test("reports metadata, including displayed dimensions and whether audio exists", async () => {
    assert.deepEqual(await decodeVideoCall(video, metadata, signal), {
      type: "video_metadata_call_output", execution: "client", call_id: baseCall.call_id,
      output: { duration_seconds: 2, source_fps: 8, width: 112, height: 64, has_audio: true },
    });
    assert.deepEqual((await decodeVideoCall(rotated, metadata, signal)).output,
      { duration_seconds: 2, source_fps: 8, width: 64, height: 112, has_audio: false });
    assert.equal(await audioDuration(audio, signal), 0.625);
    const excerpt = await decodeAudioWindow(audio, 0.125, 0.5, signal);
    assert.ok(excerpt.startsWith("data:audio/wav;base64,"));
    assert.equal(Buffer.from(excerpt.split(",")[1], "base64").length, 44 + 24_000);
    await assert.rejects(audioDuration(silent, signal), /duration is unavailable/);
  });

  test("fits 4K MOV frames to the default preview size without changing the source or explicit limits", async () => {
    const movie = join(directory, "large.mov");
    ffmpeg("-f", "lavfi", "-i", "color=s=3840x2160:r=2:d=1", "-c:v", "mpeg4", movie);
    const request = { ...read, start_seconds: 0, end_seconds: 0.5, modalities: ["frames"], frames: { fps: 2 } };
    const { frames } = framesOutput.parse((await decodeVideoCall(movie, request, signal)).output);
    const jpeg = decode(dataUrl(frames[0].image_url, "image/jpeg"));
    assert.deepEqual([jpeg.width, jpeg.height], [1280, 720]);
    const oversized = { ...request, frames: { fps: 2, size: { width: 3840, height: 2160 } } };
    assert.match(String((await decodeVideoCall(movie, oversized, signal)).output), /dimensions exceed/);
  });

  test("returns the exact timestamp grid, crops before resizing, and supplies a playable WAV", async () => {
    const request = { ...read, frames: { fps: 4, crop: { x: 57, y: 3, width: 55, height: 59 }, size: { width: 31, height: 21 } } };
    const { output, ...envelope } = await decodeVideoCall(video, request, signal);
    assert.deepEqual(envelope, { type: "video_read_call_output", execution: "client", call_id: baseCall.call_id, status: "completed" });
    assert.equal(typeof output, "object", String(output));
    const media = combinedOutput.parse(output);
    assert.deepEqual(media.frames.map((frame) => frame.timestamp_seconds), [0.25, 0.5, 0.75, 1]);
    for (const frame of media.frames) {
      const jpeg = decode(dataUrl(frame.image_url, "image/jpeg"));
      assert.equal(jpeg.width, 31);
      assert.equal(jpeg.height, 21);
      const center = (10 * 31 + 15) * 4;
      assert.ok(jpeg.data[center + 2] > 200 && jpeg.data[center] < 30, "crop should contain blue, not the red half");
    }
    assert.equal(media.audio.start_seconds, 0.25);
    const wav = dataUrl(media.audio.audio_url, "audio/wav");
    assert.equal(wav.toString("ascii", 0, 4), "RIFF");
    assert.equal(wav.readUInt32LE(40), wav.length - 44);
    const segment = join(directory, "segment.wav");
    await writeFile(segment, wav);
    assert.equal(await audioDuration(segment, signal), 1);
  });

  test("stops before EOF and omits audio for a silent source", async () => {
    const { output } = await decodeVideoCall(silent, { ...read, start_seconds: 1.625, end_seconds: 3, frames: { fps: 8 } }, signal);
    assert.equal(typeof output, "object", String(output));
    const media = framesOutput.parse(output);
    assert.deepEqual(media.frames.map((frame) => frame.timestamp_seconds), [1.625, 1.75, 1.875]);
    const tail = await decodeVideoCall(silent, { ...read, start_seconds: 1.99, end_seconds: 2, modalities: ["frames"] }, signal);
    assert.equal(typeof tail.output, "object", String(tail.output));
    assert.deepEqual(framesOutput.parse(tail.output).frames.map((frame) => frame.timestamp_seconds), [1.99]);
    assert.match(String((await decodeVideoCall(silent, { ...read, modalities: ["audio"], frames: null }, signal)).output), /No usable audio/);
    assert.match(String((await decodeVideoCall(video, { ...read, end_seconds: 0.26, modalities: ["audio"], frames: null }, signal)).output), /12\.5 ms/);
  });

  test("samples the source frame on screen at each requested timestamp", async () => {
    const { output } = await decodeVideoCall(silent, {
      ...read, start_seconds: 1.24, end_seconds: 1.6, modalities: ["frames"], frames: { fps: 4 },
    }, signal);
    assert.equal(typeof output, "object", String(output));
    const { frames } = framesOutput.parse(output);
    assert.deepEqual(frames.map((frame) => frame.timestamp_seconds), [1.24, 1.49]);
    const first = decode(dataUrl(frames[0].image_url, "image/jpeg"));
    const second = decode(dataUrl(frames[1].image_url, "image/jpeg"));
    assert.ok(first.data[0] > 200 && first.data[1] < 30, "the source is still red at 1.24s");
    assert.ok(second.data[0] < 30 && second.data[1] > 200, "the source has changed to green by 1.49s");
  });

  test("decodes audio-only reads without returning frames", async () => {
    const { output } = await decodeVideoCall(video, { ...read, modalities: ["audio"], frames: null }, signal);
    assert.equal(typeof output, "object", String(output));
    const audioOnly = audioOutput.parse(output);
    assert.equal(audioOnly.audio.start_seconds, 0.25);
    assert.ok(dataUrl(audioOnly.audio.audio_url, "audio/wav").length > 44);
    const minClip = await decodeVideoCall(video, {
      ...read, start_seconds: 1, end_seconds: 1.0125, modalities: ["audio"], frames: null,
    }, signal);
    assert.equal(typeof minClip.output, "object", String(minClip.output));
    const wav = dataUrl(audioOutput.parse(minClip.output).audio.audio_url, "audio/wav");
    assert.equal(wav.readUInt32LE(40), 600);
  });

  test("rejects malformed parameters and excessive decoding work", async () => {
    const invalid = [
      { start_seconds: NaN }, { end_seconds: Infinity }, { end_seconds: 0 }, { start_seconds: -1 },
      { start_seconds: "0.25" }, { start_seconds: 2.5, end_seconds: 3 }, { compression: -1 },
      { modalities: ["frames", "frames"] }, { modalities: ["unknown"] }, { frames: { fps: -1 } },
      { frames: { fps: "1:evil" } }, { frames: { fps: 60 }, end_seconds: 2 },
      { frames: { fps: 4, size: { width: 1e9, height: 1 } } },
      { frames: { fps: 4, size: { width: 31.5, height: 21 } } },
      { frames: { fps: 4, crop: { x: 60, y: 0, width: 60, height: 1 } } },
    ];
    for (const override of invalid) {
      const result = await decodeVideoCall(video, { ...read, ...override }, signal);
      assert.equal(result.status, "completed");
      assert.equal(result.call_id, baseCall.call_id);
      assert.equal(typeof result.output, "string", JSON.stringify(override));
      assert.ok(!String(result.output).includes(directory));
    }
  });

  test("rejects indirect inputs and treats the authorized filename as data", async () => {
    const playlist = join(directory, "pretend.mp4");
    for (const content of [
      `ffconcat version 1.0\nfile '${audio}'\n`,
      `#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,\n${video}\n#EXT-X-ENDLIST\n`,
      "#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,\nhttps://example.invalid/media.mp4\n#EXT-X-ENDLIST\n",
    ]) {
      await writeFile(playlist, content);
      const result = await decodeVideoCall(playlist, metadata, signal);
      assert.match(String(result.output), /unsupported/);
      assert.ok(!String(result.output).includes(directory));
    }
    const literal = join(directory, "-media & 'literal;.wav");
    await rename(audio, literal);
    assert.equal(await audioDuration(literal, signal), 0.625);
    await assert.rejects(audioDuration("https://example.invalid/media.wav", signal), /absolute media path/);
  });

  test("propagates caller cancellation rather than returning an API diagnostic", async () => {
    const aborted = new AbortController();
    aborted.abort();
    await assert.rejects(decodeVideoCall(video, read, aborted.signal), { name: "AbortError" });
    const running = new AbortController();
    const pending = decodeVideoCall(video, read, running.signal);
    setImmediate(() => running.abort());
    await assert.rejects(pending, { name: "AbortError" });
  });
});

describe("approved media excerpts", { timeout: 60_000 }, () => {
  let directory: string;
  let source: string;
  let audioSource: string;
  before(async () => {
    directory = await mkdtemp(join(tmpdir(), "openwork-media-excerpts-"));
    source = join(directory, "bounded source.mov");
    ffmpeg("-f", "lavfi", "-i",
      "color=c=red:s=64x48:r=8:d=4,drawbox=color=blue:t=fill:enable='gte(t,1.375)',drawbox=color=lime:t=fill:enable='gte(t,2.25)'",
      "-f", "lavfi", "-i", "aevalsrc=if(between(t\\,1.2501\\,2.24999)\\,0\\,0.8*sin(2*PI*400*t)):sample_rate=24000:duration=4",
      "-c:v", "mpeg4", "-c:a", "pcm_s16le", "-metadata", "comment=private-source-metadata", source);
    audioSource = join(directory, "audio source.wav");
    ffmpeg("-i", source, "-vn", "-c:a", "copy", "-metadata", "comment=private-source-metadata", audioSource);
  });
  after(async () => { if (directory) await rm(directory, { recursive: true, force: true }); });

  function excerpt(kind: "audio" | "video", filename: string) {
    return { path: kind === "audio" ? audioSource : source, destination: join(directory, filename), kind, start: 1.2501, end: 2.25, signal };
  }

  test("writes a private MP3 with neither audio outside the approved interval nor source metadata", async () => {
    const input = excerpt("audio", "audio excerpt.mp3");
    await writeMediaExcerpt(input);
    if (process.platform !== "win32") assert.equal((await stat(input.destination)).mode & 0o777, 0o600);
    const bytes = await readFile(input.destination);
    assert.ok(bytes.length > 1_000);
    assert.ok(!bytes.includes("private-source-metadata"));
    const seconds = await audioDuration(input.destination, signal);
    assert.ok(seconds >= 0.98 && seconds < 1.12, `unexpected MP3 duration: ${seconds}`);
    const pcm = ffmpeg("-i", input.destination, "-vn", "-f", "s16le", "pipe:1");
    assert.ok(pcm.length > 44_000);
    assert.ok(pcm.every((byte) => byte === 0), "tones outside the selected silent window must not be encoded");
    const tone = { ...input, destination: join(directory, "selected tone.mp3"), start: 0.2, end: 0.8 };
    await writeMediaExcerpt(tone);
    const tonePcm = ffmpeg("-i", tone.destination, "-vn", "-f", "s16le", "pipe:1");
    assert.ok(tonePcm.some((byte) => byte !== 0), "audio inside a different approved window remains audible");
  });

  test("writes MP4 with the in-bound frames and its approved audio track", async () => {
    const input = excerpt("video", "video excerpt.mp4");
    await writeMediaExcerpt(input);
    const bytes = await readFile(input.destination);
    assert.equal(bytes.toString("ascii", 4, 8), "ftyp");
    assert.ok(!bytes.includes("private-source-metadata"));
    const rgb = ffmpeg("-i", input.destination, "-map", "0:v:0", "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1");
    const frameBytes = 64 * 48 * 3;
    assert.equal(rgb.length, 7 * frameBytes);
    for (let offset = 0; offset < rgb.length; offset += frameBytes) {
      assert.ok(rgb[offset] < 30 && rgb[offset + 1] < 30 && rgb[offset + 2] > 200, "only blue frames are inside the approved window");
    }
    const pcm = ffmpeg("-i", input.destination, "-map", "0:a:0", "-f", "s16le", "pipe:1");
    assert.ok(pcm.length > 185_000);
    assert.ok(pcm.length < 205_000);
    assert.ok(pcm.every((byte) => byte === 0), "the MP4's audio must contain only the approved silent window");
  });

  test("validates duration and never overwrites a destination or leaves output on failure", async () => {
    const input = excerpt("audio", "occupied.mp3");
    await writeFile(input.destination, "existing data");
    await assert.rejects(writeMediaExcerpt(input), /destination already exists/);
    assert.equal(await readFile(input.destination, "utf8"), "existing data");
    const destination = join(directory, "never-created.mp3");
    for (const options of [{ start: -1 }, { end: Infinity }, { end: 0 }, { end: 121.251 }]) {
      await assert.rejects(writeMediaExcerpt({ ...input, destination, ...options }), /approved media interval/);
    }
    const aborted = AbortSignal.abort();
    await assert.rejects(writeMediaExcerpt({ ...input, destination, signal: aborted }), { name: "AbortError" });
    const playlist = join(directory, "playlist.wav");
    await writeFile(playlist, `ffconcat version 1.0\nfile '${source}'\n`);
    await assert.rejects(writeMediaExcerpt({ ...input, destination, path: playlist }), /unsupported/);
    await assert.rejects(writeMediaExcerpt({ ...input, destination, start: 5, end: 6 }), /could not be decoded/);
    await assert.rejects(stat(destination), { code: "ENOENT" });
  });
});
