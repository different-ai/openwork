import { transcriptionDurationMs, transcriptionWavLimit } from "@openwork/types/den/media-capabilities";

const sampleRate = 16_000;
const header = 44;

export function encodeClip(samples: Float32Array) {
  const size = samples.length * 2;
  if (!size || size + header > transcriptionWavLimit) throw new Error("Invalid clip length");
  const bytes = new Uint8Array(size + header);
  const view = new DataView(bytes.buffer);
  const tag = (offset: number, text: string) => bytes.set(new TextEncoder().encode(text), offset);
  tag(0, "RIFF");
  view.setUint32(4, size + header - 8, true);
  tag(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  tag(36, "data");
  view.setUint32(40, size, true);
  for (let i = 0; i < samples.length; i++) {
    const value = Math.min(1, Math.max(-1, samples[i]));
    view.setInt16(header + i * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true);
  }
  if (!transcriptionDurationMs(bytes)) throw new Error("Invalid clip");
  return bytes;
}

export async function recordClip(signal: AbortSignal, onFailure: (code: string) => void, level: (value: number) => void) {
  signal.throwIfAborted();
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 }, video: false });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let frame: number | undefined;
  let meter: AudioContext | undefined;
  let recorder: MediaRecorder | undefined;
  let stopping = false;
  let closed = false;
  let size = 0;
  const chunks: Blob[] = [];
  const finished = Promise.withResolvers<Blob | null>();
  const release = () => {
    clearTimeout(timer);
    if (frame !== undefined) cancelAnimationFrame(frame);
    if (meter && meter.state !== "closed") void meter.close().catch(() => {});
    meter = undefined;
    for (const track of stream.getTracks()) track.stop();
  };
  function cancel() {
    if (closed) return;
    closed = true;
    signal.removeEventListener("abort", cancel);
    chunks.length = 0;
    finished.resolve(null);
    if (recorder?.state === "recording") recorder.stop();
    release();
  }
  function fail(code = "audio-capture") {
    if (closed) return;
    cancel();
    if (!signal.aborted) onFailure(code);
  }
  try {
    signal.throwIfAborted();
    signal.addEventListener("abort", cancel, { once: true });
    const track = stream.getAudioTracks()[0];
    if (!track || track.readyState !== "live") throw new Error("Microphone not available");
    track.onended = () => fail();
    const mimeType = "audio/webm;codecs=opus";
    recorder = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 64_000 });
    recorder.onerror = () => fail();
    recorder.ondataavailable = ({ data }) => {
      if (closed) return;
      size += data.size;
      if (size > 1024 * 1024) return fail("clip-too-long");
      chunks.push(data);
    };
    recorder.onstop = () => {
      if (closed) return;
      if (!stopping || !size) return fail("no-speech");
      finished.resolve(new Blob(chunks, { type: mimeType }));
      cancel();
    };
    meter = new AudioContext();
    const analyser = meter.createAnalyser();
    meter.createMediaStreamSource(stream).connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    const tick = () => {
      if (closed || stopping) return;
      analyser.getFloatTimeDomainData(samples);
      let peak = 0;
      for (const value of samples) peak = Math.max(peak, Math.abs(value));
      level(peak);
      frame = requestAnimationFrame(tick);
    };
    recorder.start(250);
    frame = requestAnimationFrame(tick);
    timer = setTimeout(() => fail("clip-too-long"), 30_000);
    return async () => {
      if (closed || stopping || recorder?.state !== "recording") throw new Error("Recording stopped");
      stopping = true;
      recorder.stop();
      release();
      const clip = await finished.promise;
      signal.throwIfAborted();
      if (!clip) throw new Error("Audio unavailable");
      const decoder = new OfflineAudioContext(1, 1, sampleRate);
      const audio = await decoder.decodeAudioData(await clip.arrayBuffer());
      signal.throwIfAborted();
      if (audio.sampleRate !== sampleRate || audio.numberOfChannels > 2) throw new Error("Unexpected audio format");
      const mono = audio.getChannelData(0);
      if (audio.numberOfChannels === 2) {
        const right = audio.getChannelData(1);
        for (let i = 0; i < mono.length; i++) mono[i] = (mono[i] + right[i]) / 2;
      }
      return encodeClip(mono);
    };
  } catch (error) {
    cancel();
    throw error;
  }
}
