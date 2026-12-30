import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { open, unlink } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { z } from "zod";

const MAX_FILE_BYTES = 2 * 1024 ** 3;
const MAX_OUTPUT_BYTES = 12 * 1024 ** 2;
const MAX_SOURCE_PIXELS = 4096 ** 2;
const MAX_DURATION = 24 * 60 * 60;
const MAX_READ_SECONDS = 60;
const MAX_EXCERPT_SECONDS = 120;
const MAX_EXCERPT_BYTES = 24 * 1024 ** 2;
const EXCERPT_TIMEOUT_MS = 45_000;
const MICROSECONDS_PER_SECOND = 1_000_000;
const MAX_FRAMES = 48;
const AUDIO_RATE = 24_000;
const AUDIO_SAMPLE_BYTES = 2;
const MIN_AUDIO_SECONDS = 0.0125;
const TIMEOUT_MS = 20_000;

const allowedLocalDemuxers = "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,wav,mp3,flac,ogg,aac";
const preopenedInput = "fd:";
const localInputOptions = [
  "-protocol_whitelist", "fd", "-format_whitelist", allowedLocalDemuxers,
  "-probesize", "5000000", "-analyzeduration", "5000000", "-max_probe_packets", "512", "-indexmem", "1048576",
  "-max_streams", "16", "-max_pixels", String(MAX_SOURCE_PIXELS), "-threads", "1",
];

class MediaDiagnostic extends Error {}

async function runMedia(
  program: "ffmpeg" | "ffprobe", path: string, args: string[], limit: number, signal: AbortSignal,
): Promise<Buffer> {
  signal.throwIfAborted();
  if (!isAbsolute(path)) throw new MediaDiagnostic("Expected an absolute media path");
  const input = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = await input.stat();
    if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_FILE_BYTES) {
      throw new MediaDiagnostic("The media must be a nonempty regular file no larger than 2 GiB.");
    }
    signal.throwIfAborted();
    return await new Promise<Buffer>((resolve, reject) => {
      const child = spawn(program, ["-hide_banner", "-loglevel", "error", "-max_alloc", "67108864", ...args], {
        shell: false,
        windowsHide: true,
        stdio: [input.fd, "pipe", "ignore"],
        env: { ...process.env, FFREPORT: undefined },
      });
      const chunks: Buffer[] = [];
      let bytes = 0;
      let failure: unknown;
      let stopping = false;
      function stop(error: unknown) {
        if (stopping) return;
        stopping = true;
        failure = error;
        child.kill("SIGKILL");
      }
      const abort = () => stop(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
      const stdout = child.stdout;
      stdout?.on("data", (chunk: Buffer) => {
        if (stopping) return;
        bytes += chunk.length;
        if (bytes > limit) {
          stop(new MediaDiagnostic("The media result is too large. Request a shorter interval or smaller frames."));
          return;
        }
        chunks.push(chunk);
      });
      stdout?.on("error", stop);
      child.on("error", (error: NodeJS.ErrnoException) => {
        stop(error.code === "ENOENT" ? new MediaDiagnostic("The worker needs FFmpeg and FFprobe to read local media.") : error);
      });
      child.once("close", (code) => {
        signal.removeEventListener("abort", abort);
        if (stopping) reject(failure);
        else if (!stdout || code !== 0) reject(new MediaDiagnostic("The media format is unsupported or the recording could not be decoded."));
        else resolve(Buffer.concat(chunks, bytes));
      });
    });
  } finally {
    await input.close();
  }
}

const objectSchema = z.record(z.string(), z.unknown());

function record(value: unknown) {
  return objectSchema.safeParse(value).data;
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function numberIn(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
}

function integerIn(value: unknown, min: number, max: number): value is number {
  return numberIn(value, min, max) && Number.isSafeInteger(value);
}

function duration(value: unknown): number | undefined {
  if (typeof value !== "string" || !/^\d+(?:\.\d+)?$/.test(value)) return;
  const seconds = Number(value);
  if (numberIn(seconds, 0.000001, MAX_DURATION)) return seconds;
}

function frameRate(value: unknown): number | undefined {
  if (typeof value !== "string" || !/^\d{1,10}\/\d{1,10}$/.test(value)) return;
  const [numerator, denominator] = value.split("/").map(Number);
  const fps = numerator / denominator;
  if (numberIn(fps, 0.000001, 1000)) return fps;
}

async function probe(path: string, signal: AbortSignal) {
  const raw = await runMedia("ffprobe", path, [
    ...localInputOptions, "-show_entries",
    "format=duration:stream=index,codec_type,width,height,avg_frame_rate,r_frame_rate,duration,sample_rate:stream_disposition=attached_pic:stream_side_data=rotation",
    "-of", "json", "-i", preopenedInput,
  ], 64 * 1024, signal);
  const data = record(JSON.parse(raw.toString("utf8")));
  const streams = list(data?.streams).map(record);
  const audio = streams.find((stream) => stream?.codec_type === "audio");
  const video = streams.find((stream) => stream?.codec_type === "video" && record(stream.disposition)?.attached_pic !== 1);
  const formatDuration = duration(record(data?.format)?.duration);
  return { audio, video, formatDuration };
}

export async function audioDuration(path: string, signal: AbortSignal): Promise<number> {
  const deadline = AbortSignal.timeout(TIMEOUT_MS);
  try {
    const media = await probe(path, AbortSignal.any([signal, deadline]));
    signal.throwIfAborted();
    const seconds = media.audio && (duration(media.audio.duration) ?? media.formatDuration);
    if (seconds === undefined) throw new MediaDiagnostic("The audio recording's duration is unavailable.");
    return seconds;
  } catch (error) {
    signal.throwIfAborted();
    if (deadline.aborted) throw new MediaDiagnostic("The audio duration probe timed out.");
    if (error instanceof MediaDiagnostic) throw error;
    throw new MediaDiagnostic("The worker could not read this audio recording.");
  }
}

function videoTrack(video: Record<string, unknown> | undefined) {
  if (!video || !integerIn(video.index, 0, 15) || !integerIn(video.width, 1, 8192) || !integerIn(video.height, 1, 8192)
    || video.width * video.height > MAX_SOURCE_PIXELS) {
    throw new MediaDiagnostic("The video is missing a usable track or exceeds the source size limit.");
  }
  return { index: video.index, width: video.width, height: video.height };
}

export async function videoDuration(path: string, signal: AbortSignal) {
  const media = await probe(path, AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]));
  return videoMetadata(media).output.duration_seconds;
}

function videoMetadata(media: Awaited<ReturnType<typeof probe>>) {
  const video = media.video;
  const { index, width, height } = videoTrack(video);
  const seconds = duration(video?.duration) ?? media.formatDuration;
  const fps = frameRate(video?.avg_frame_rate) ?? frameRate(video?.r_frame_rate);
  if (seconds === undefined || fps === undefined) throw new MediaDiagnostic("The video is missing usable duration or frame rate metadata.");
  const rotation = list(video?.side_data_list).map(record).find((entry) => entry?.rotation !== undefined)?.rotation ?? 0;
  if (!integerIn(rotation, -360, 360) || rotation % 90 !== 0) {
    throw new MediaDiagnostic("The video's display rotation is unsupported.");
  }
  const swapped = Math.abs(rotation % 180) === 90;
  return {
    index,
    output: {
      duration_seconds: seconds,
      width: swapped ? height : width,
      height: swapped ? width : height,
      source_fps: fps,
      has_audio: media.audio !== undefined,
    },
  };
}

function readRequest(call: Record<string, unknown>) {
  const { start_seconds: start, end_seconds: end, modalities, compression } = call;
  if (!numberIn(start, 0, MAX_DURATION) || !numberIn(end, 0, MAX_DURATION) || end - start < 0.000001
    || !Array.isArray(modalities) || modalities.length < 1 || modalities.length > 2
    || modalities.some((m: unknown) => m !== "frames" && m !== "audio") || new Set(modalities).size !== modalities.length
    || (compression != null && !numberIn(compression, 0, 1))) {
    throw new MediaDiagnostic("The requested video interval or modalities are invalid.");
  }
  const wantsFrames = modalities.includes("frames");
  const wantsAudio = modalities.includes("audio");
  const frames = call.frames != null || wantsFrames ? frameRequest(call.frames) : undefined;
  return { start, end, wantsAudio, frames: wantsFrames ? frames : undefined };
}

function frameRequest(value: unknown) {
  const frames = record(value);
  if (!frames || !numberIn(frames.fps, 0.001, 60)) {
    throw new MediaDiagnostic("The requested frame rate is invalid or outside the supported range.");
  }
  return {
    fps: frames.fps,
    size: frames.size == null ? undefined : frameSize(frames.size),
    crop: frames.crop == null ? undefined : frameCrop(frames.crop),
  };
}

function frameSize(value: unknown) {
  const size = record(value);
  if (!size || !integerIn(size.width, 1, 1920) || !integerIn(size.height, 1, 1920)
    || size.width * size.height > 1920 * 1080) {
    throw new MediaDiagnostic("The requested frame dimensions exceed the output size limit.");
  }
  return { width: size.width, height: size.height };
}

function frameCrop(value: unknown) {
  const crop = record(value);
  if (!crop || !integerIn(crop.width, 1, 8192) || !integerIn(crop.height, 1, 8192)
    || !integerIn(crop.x, 0, 8191) || !integerIn(crop.y, 0, 8191)) {
    throw new MediaDiagnostic("The requested crop rectangle is invalid.");
  }
  return { width: crop.width, height: crop.height, x: crop.x, y: crop.y };
}

function jpegFrames(bytes: Buffer, timestamps: number[]) {
  const frames: Array<{ timestamp_seconds: number; image_url: string }> = [];
  let offset = 0;
  for (const timestamp of timestamps) {
    const headerEnd = bytes.indexOf("\r\n\r\n", offset);
    if (headerEnd < offset || headerEnd - offset > 128) break;
    const header = bytes.toString("ascii", offset, headerEnd);
    const match = /^--ffmpeg\r\nContent-type: image\/jpeg\r\nContent-length: (\d+)$/i.exec(header);
    const length = Number(match?.[1]);
    const start = headerEnd + 4;
    if (!integerIn(length, 4, MAX_OUTPUT_BYTES) || start + length > bytes.length) break;
    const image = bytes.subarray(start, start + length);
    frames.push({ timestamp_seconds: timestamp, image_url: `data:image/jpeg;base64,${image.toString("base64")}` });
    offset = start + length + 2;
  }
  if (frames.length !== timestamps.length) throw new MediaDiagnostic("The requested frames could not all be decoded.");
  return frames;
}

function wavDataUrl(pcm: Buffer): string {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  const pcmFormatCode = 1;
  const monoChannels = 1;
  header.writeUInt16LE(pcmFormatCode, 20);
  header.writeUInt16LE(monoChannels, 22);
  header.writeUInt32LE(AUDIO_RATE, 24);
  header.writeUInt32LE(AUDIO_RATE * AUDIO_SAMPLE_BYTES, 28);
  header.writeUInt16LE(AUDIO_SAMPLE_BYTES, 32);
  header.writeUInt16LE(AUDIO_SAMPLE_BYTES * 8, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return `data:audio/wav;base64,${Buffer.concat([header, pcm]).toString("base64")}`;
}

export async function decodeAudioWindow(path: string, start: number, seconds: number, signal: AbortSignal) {
  if (!numberIn(start, 0, MAX_DURATION) || !numberIn(seconds, MIN_AUDIO_SECONDS, 420)) throw new MediaDiagnostic("Invalid audio window.");
  const pcm = await runMedia("ffmpeg", path, ["-nostdin", "-filter_threads", "1", ...localInputOptions,
    "-ss", start.toFixed(6), "-i", preopenedInput, "-map", "0:a:0", "-vn", "-t", seconds.toFixed(6),
    "-ac", "1", "-ar", String(AUDIO_RATE), "-c:a", "pcm_s16le", "-f", "s16le", "pipe:1"],
    Math.ceil((seconds + 1) * AUDIO_RATE * AUDIO_SAMPLE_BYTES), AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]));
  if (pcm.length < Math.max(MIN_AUDIO_SECONDS, seconds - 1) * AUDIO_RATE * AUDIO_SAMPLE_BYTES) throw new MediaDiagnostic("Incomplete audio window.");
  return wavDataUrl(pcm);
}

async function readVideo(
  path: string, request: ReturnType<typeof readRequest>, media: Awaited<ReturnType<typeof probe>>,
  video: ReturnType<typeof videoMetadata>, signal: AbortSignal,
) {
  const end = Math.min(request.end, video.output.duration_seconds);
  const seconds = end - request.start;
  if (seconds < 0.000001) throw new MediaDiagnostic("The requested interval is outside the video.");
  if (seconds > MAX_READ_SECONDS) throw new MediaDiagnostic("Request a video interval of 60 seconds or less.");
  const ffmpegInput = (seekOptions: string[] = []) => [
    "-nostdin", "-filter_threads", "1", ...localInputOptions, ...seekOptions, "-ss", request.start.toFixed(9), "-i", preopenedInput,
  ];
  const output: Record<string, unknown> = {};
  let mediaBytes = 0;
  if (request.frames) {
    const { fps, crop, size } = request.frames;
    const { width, height } = video.output;
    if (crop && (crop.x + crop.width > width || crop.y + crop.height > height)) {
      throw new MediaDiagnostic("The requested crop extends outside the video.");
    }
    const source = crop ?? video.output;
    const longest = Math.max(source.width, source.height);
    const scale = longest > 1920 || source.width * source.height > 1920 * 1080 ? 1280 / longest : 1;
    const outputWidth = size?.width ?? Math.max(1, Math.round(source.width * scale));
    const outputHeight = size?.height ?? Math.max(1, Math.round(source.height * scale));
    const timestamps: number[] = [];
    for (let i = 0; request.start + i / fps < end; i++) {
      if (i >= MAX_FRAMES) throw new MediaDiagnostic("Request at most 48 frames per read.");
      timestamps.push(request.start + i / fps);
    }
    const filters = [`fps=fps=${fps.toFixed(9)}:start_time=0:round=up:eof_action=pass`];
    if (crop) filters.push(`crop=${crop.width}:${crop.height}:${crop.x}:${crop.y}:exact=1`);
    filters.push(`scale=${outputWidth}:${outputHeight}`, "setsar=1");
    const seekWithPreroll = ["-noaccurate_seek"];
    const bytes = await runMedia("ffmpeg", path, [...ffmpegInput(seekWithPreroll),
      "-map", `0:${video.index}`, "-an", "-vf", filters.join(","), "-threads", "1", "-fps_mode", "passthrough",
      "-frames:v", String(timestamps.length), "-c:v", "mjpeg", "-pix_fmt", "yuvj444p", "-q:v", "3", "-f", "mpjpeg", "pipe:1",
    ], MAX_OUTPUT_BYTES, signal);
    mediaBytes = bytes.length;
    output.frames = jpegFrames(bytes, timestamps);
  }
  const audioSeconds = Math.round(seconds * MICROSECONDS_PER_SECOND) / MICROSECONDS_PER_SECOND;
  if (request.wantsAudio && media.audio && integerIn(media.audio.index, 0, 15) && audioSeconds >= MIN_AUDIO_SECONDS) {
    const pcm = await runMedia("ffmpeg", path, [...ffmpegInput(),
      "-map", `0:${media.audio.index}`, "-vn", "-t", audioSeconds.toFixed(6), "-af", `aresample=${AUDIO_RATE}:first_pts=0`,
      "-ac", "1", "-ar", String(AUDIO_RATE), "-c:a", "pcm_s16le", "-f", "s16le", "pipe:1",
    ], Math.min(MAX_OUTPUT_BYTES - mediaBytes - 44, Math.ceil(audioSeconds * AUDIO_RATE + 1) * AUDIO_SAMPLE_BYTES), signal);
    if (pcm.length >= MIN_AUDIO_SECONDS * AUDIO_RATE * AUDIO_SAMPLE_BYTES) {
      output.audio = { start_seconds: request.start, audio_url: wavDataUrl(pcm) };
    }
  }
  if (!output.audio && (request.wantsAudio && media.audio || !output.frames)) {
    throw new MediaDiagnostic("No usable audio is available for the requested interval (minimum 12.5 ms).");
  }
  return output;
}

function excerptVideoArgs(media: Awaited<ReturnType<typeof probe>>, startUs: number, endUs: number) {
  const { index } = videoTrack(media.video);
  const filters = [
    `settb=1/${MICROSECONDS_PER_SECOND}`,
    `trim=start_pts=${startUs}:end_pts=${endUs}`,
    `setpts=PTS-${startUs}`,
    "select='isnan(prev_selected_t)+gte(t-prev_selected_t,0.033332)'",
    "scale=w='min(iw,1280)':h='min(ih,720)':force_original_aspect_ratio=decrease:force_divisible_by=2",
  ];
  return ["-map", `0:${index}`, "-vf", filters.join(","), "-fps_mode", "vfr",
    "-c:v", "libx264", "-preset", "veryfast", "-bf", "0", "-threads:v", "2", "-pix_fmt", "yuv420p",
    "-crf", "24", "-maxrate", "1200k", "-bufsize", "2400k"];
}

function excerptAudioArgs(audio: Record<string, unknown>, startUs: number, endUs: number, kind: "audio" | "video") {
  const sampleRate = typeof audio.sample_rate === "string" && /^\d{1,6}$/.test(audio.sample_rate) ? Number(audio.sample_rate) : NaN;
  if (!integerIn(sampleRate, 1, 384_000) || !integerIn(audio.index, 0, 15)) {
    throw new MediaDiagnostic("The audio track is unsupported.");
  }
  const startSample = Math.ceil(startUs * sampleRate / MICROSECONDS_PER_SECOND);
  const endSample = Math.floor(endUs * sampleRate / MICROSECONDS_PER_SECOND);
  if (endSample <= startSample) throw new MediaDiagnostic("The approved interval is too short for this audio track.");
  const filters = [`asettb=1/${sampleRate}`, `atrim=start_pts=${startSample}:end_pts=${endSample}`, `asetpts=PTS-${startSample}`];
  return ["-map", `0:${audio.index}`, "-af", filters.join(","), ...(kind === "audio"
    ? ["-ac", "1", "-ar", "24000", "-c:a", "libmp3lame", "-b:a", "64k"]
    : ["-ac", "2", "-ar", "48000", "-c:a", "aac", "-b:a", "96k"])];
}

export async function writeMediaExcerpt(input: {
  path: string; destination: string; kind: "audio" | "video"; start: number; end: number; signal: AbortSignal;
}): Promise<void> {
  const { path, destination, kind, start, end, signal } = input;
  signal.throwIfAborted();
  if (kind !== "audio" && kind !== "video") throw new MediaDiagnostic("Unsupported media excerpt kind.");
  if (!numberIn(start, 0, MAX_DURATION) || !numberIn(end, 0, MAX_DURATION) || end <= start
    || end - start > MAX_EXCERPT_SECONDS) {
    throw new MediaDiagnostic("The approved media interval must be positive and at most 120 seconds.");
  }
  if (!isAbsolute(destination)) throw new MediaDiagnostic("Expected an absolute excerpt destination.");
  const seekSeconds = Math.floor(start);
  const seekUs = seekSeconds * MICROSECONDS_PER_SECOND;
  const startUs = Math.ceil(start * MICROSECONDS_PER_SECOND) - seekUs;
  const endUs = Math.floor(end * MICROSECONDS_PER_SECOND) - seekUs;
  if (endUs <= startUs) throw new MediaDiagnostic("The approved media interval is too short.");

  const deadline = AbortSignal.timeout(EXCERPT_TIMEOUT_MS);
  const excerptSignal = AbortSignal.any([signal, deadline]);
  let created = false;
  try {
    const media = await probe(path, excerptSignal);
    if (kind === "audio" && !media.audio) throw new MediaDiagnostic("The recording has no usable audio track.");
    const video = kind === "video" ? excerptVideoArgs(media, startUs, endUs) : ["-vn"];
    const audio = media.audio ? excerptAudioArgs(media.audio, startUs, endUs, kind) : ["-an"];
    const format = kind === "video"
      ? ["-movflags", "+frag_keyframe+empty_moov+default_base_moof", "-f", "mp4"]
      : ["-write_xing", "0", "-f", "mp3"];
    const bytes = await runMedia("ffmpeg", path, [
      "-nostdin", "-filter_threads", "1", ...localInputOptions, "-noaccurate_seek", "-ss", String(seekSeconds), "-i", preopenedInput,
      "-map_metadata", "-1", "-map_metadata:s", "-1", "-map_chapters", "-1", "-sn", "-dn",
      ...video, ...audio, "-t", ((endUs - startUs) / MICROSECONDS_PER_SECOND).toFixed(6),
      "-abort_on", "empty_output_stream", ...format, "pipe:1",
    ], MAX_EXCERPT_BYTES, excerptSignal);
    excerptSignal.throwIfAborted();
    const output = await open(destination, "wx", 0o600);
    created = true;
    try {
      await output.writeFile(bytes);
    } finally {
      await output.close();
    }
    excerptSignal.throwIfAborted();
  } catch (error) {
    if (created) await unlink(destination).catch(() => {});
    signal.throwIfAborted();
    if (deadline.aborted) throw new MediaDiagnostic("Preparing the media excerpt timed out.");
    if (error instanceof MediaDiagnostic) throw error;
    if (error !== null && typeof error === "object" && "code" in error && error.code === "EEXIST") {
      throw new MediaDiagnostic("The excerpt destination already exists.");
    }
    throw new MediaDiagnostic("The worker could not prepare the media excerpt.");
  }
}

export async function decodeVideoCall(
  path: string, call: Record<string, unknown>, signal: AbortSignal,
): Promise<Record<string, unknown>> {
  signal.throwIfAborted();
  const metadata = call.type === "video_metadata_call";
  if ((!metadata && call.type !== "video_read_call") || call.execution !== "client"
    || typeof call.call_id !== "string" || call.call_id.length === 0 || Buffer.byteLength(call.call_id) > 64) {
    throw new Error("Invalid client video call envelope");
  }
  const envelope = metadata
    ? { type: "video_metadata_call_output", execution: "client", call_id: call.call_id }
    : { type: "video_read_call_output", execution: "client", call_id: call.call_id, status: "completed" };
  const deadline = AbortSignal.timeout(TIMEOUT_MS);
  const decodeSignal = AbortSignal.any([signal, deadline]);
  try {
    const request = metadata ? undefined : readRequest(call);
    const media = await probe(path, decodeSignal);
    const video = videoMetadata(media);
    const output = request ? await readVideo(path, request, media, video, decodeSignal) : video.output;
    signal.throwIfAborted();
    return { ...envelope, output };
  } catch (error) {
    signal.throwIfAborted();
    const output = deadline.aborted ? "The media read timed out. Request a shorter interval."
      : error instanceof MediaDiagnostic ? error.message : "The worker could not read this recording.";
    return { ...envelope, output };
  }
}
