import type { MediaFailure, MediaSourceKind } from "@openwork/types/extensions";

export class CaptureError extends Error {
  constructor(readonly reason: MediaFailure, message: string) { super(message); }
}

export function supports(source: MediaSourceKind) {
  const desktop = window.__OPENWORK_ELECTRON__;
  const media = navigator.mediaDevices;
  switch (source) {
    case "appAudio": return !!desktop?.pickApplicationAudio;
    case "tabAudio": case "screen": return !desktop && !!media?.getDisplayMedia;
    case "camera": return !desktop && !!media?.getUserMedia;
    case "microphone": return !!media?.getUserMedia;
    default: return false;
  }
}

function applicationAudio(signal: AbortSignal): Promise<MediaStream> {
  const pick = window.__OPENWORK_ELECTRON__?.pickApplicationAudio;
  if (!pick) throw new CaptureError("unsupported", "App audio needs OpenWork for Mac on macOS 15.2 or later.");
  const context = new AudioContext({ sampleRate: 48000 });
  const destination = context.createMediaStreamDestination();
  const track = destination.stream.getAudioTracks()[0];
  return new Promise((resolve, reject) => {
    let cancel: (() => void) | undefined, ready = false, done = false, time = 0;
    let remainder = new Uint8Array(0);
    function close(cancelled = false) {
      if (done) return;
      done = true;
      signal.removeEventListener("abort", abort);
      cancel?.();
      track.stop();
      void context.close();
      if (ready) track.dispatchEvent(new Event("ended"));
      else reject(cancelled ? new CaptureError("cancelled", "No app was shared.") :
        new CaptureError("unavailable", "Could not share app audio. Choose one running app in the Mac picker."));
    }
    const abort = () => close(true);
    signal.addEventListener("abort", abort, { once: true });
    try {
      const running = context.resume();
      void running.catch(() => close());
      cancel = pick(data => {
        if (done) return;
        if (data === "ready") {
          void running.then(() => {
            if (done) return;
            ready = true;
            resolve(destination.stream);
          }, () => close());
          return;
        }
        if (typeof data === "string") return close(data === "cancelled");
        if (!ready || track.readyState === "ended") return close();
        try {
          const bytes = new Uint8Array(remainder.length + data.byteLength);
          bytes.set(remainder);
          bytes.set(new Uint8Array(data), remainder.length);
          const count = Math.floor(bytes.length / 4);
          remainder = bytes.slice(count * 4);
          if (!count || !track.enabled || time > context.currentTime + 0.25) return;
          const buffer = context.createBuffer(1, count, 48000);
          buffer.copyToChannel(new Float32Array(bytes.buffer, 0, count), 0);
          const source = context.createBufferSource();
          source.buffer = buffer;
          source.connect(destination);
          time = Math.max(context.currentTime + 0.015, time);
          source.start(time);
          time += buffer.duration;
        } catch { close(); }
      });
    } catch { close(); }
  });
}

export async function openDevice(source: MediaSourceKind, signal: AbortSignal) {
  signal.throwIfAborted();
  if (source === "appAudio") return applicationAudio(signal);
  const devices = navigator.mediaDevices;
  if (source === "microphone") return devices.getUserMedia({ video: false, audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } });
  if (source === "camera") return devices.getUserMedia({ video: true, audio: false });
  if (source === "screen") return devices.getDisplayMedia({ video: true, audio: false });
  const options = {
    video: { displaySurface: "browser" }, audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    monitorTypeSurfaces: "exclude", systemAudio: "exclude", selfBrowserSurface: "exclude", surfaceSwitching: "exclude",
  } as const;
  const stream = await devices.getDisplayMedia(options);
  try {
    const surface = stream.getVideoTracks()[0]?.getSettings().displaySurface;
    for (const video of stream.getVideoTracks()) { video.stop(); stream.removeTrack(video); }
    if (surface !== "browser") throw new CaptureError("missing", "Choose a browser tab, not a window or screen.");
    if (stream.getAudioTracks()[0]?.readyState !== "live") throw new CaptureError("missing", "Select a tab and turn on Share tab audio.");
    return stream;
  } catch (error) {
    for (const track of stream.getTracks()) track.stop();
    throw error;
  }
}
