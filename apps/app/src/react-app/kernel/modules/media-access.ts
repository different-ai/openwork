import type { ExtensionManifest, MediaAccess, MediaFailure, MediaResult, MediaSourceKind } from "@openwork/types/extensions";
import { CaptureError, openDevice, supports } from "./media-devices";
import { beginPermissionPrompt, confirmMedia } from "./media-consent";
import { sessionConsent } from "./media-memory";

const failure = (reason: MediaFailure, message: string) => ({ ok: false as const, reason, message });
const revoked = failure("revoked", "This request is no longer active.");
function explain(source: MediaSourceKind, error: unknown) {
  if (error instanceof CaptureError) return failure(error.reason, error.message);
  const code = error instanceof DOMException ? error.name : "";
  if (code === "NotFoundError" || code === "OverconstrainedError") return failure("missing", "No matching device found. Connect one and try again.");
  if (code === "AbortError") return failure("cancelled", "Sharing was cancelled.");
  if (code === "NotAllowedError" || code === "SecurityError") {
    if (source === "screen" || source === "tabAudio") return failure("cancelled", "Nothing was shared. Try again and confirm your choice in the browser picker.");
    if (window.__OPENWORK_ELECTRON__) return failure("denied", "Allow OpenWork to use your microphone in system privacy settings. Restart OpenWork if prompted.");
    return failure("denied", `Allow the ${source} in your browser’s site settings and check the browser’s system permissions.`);
  }
  return failure("unavailable", "Could not start capture. Check the device and try again.");
}

export function mediaAccess(name: string, media: NonNullable<ExtensionManifest["media"]>, current: () => boolean,
  lifetime: AbortSignal, devices = { supports, openDevice, confirmMedia }, memory = sessionConsent()): MediaAccess {
  const declared = (source: MediaSourceKind) => typeof source === "string" && Object.hasOwn(media, source);
  const live = () => current() && !lifetime.aborted;
  const active = new Set<MediaSourceKind>();
  async function request(source: MediaSourceKind, options?: { signal?: AbortSignal }): Promise<MediaResult> {
    if (!declared(source)) return failure("undeclared", "This extension has not declared that media source.");
    if (!live() || options?.signal?.aborted) return revoked;
    if (!devices.supports(source)) return failure("unsupported", "This media source is not available in this version of OpenWork.");
    if (!navigator.userActivation?.isActive || document.hidden) return failure("gesture", "Start sharing from a button in OpenWork.");
    const owner = options?.signal ? AbortSignal.any([options.signal, lifetime]) : lifetime;
    const finishPrompt = active.has(source) ? undefined : beginPermissionPrompt();
    if (!finishPrompt) return failure("busy", "Finish the current permission request first.");
    const controller = new AbortController();
    const signal = controller.signal;
    let tracks: MediaStreamTrack[] = [];
    let granted = false;
    function release() {
      if (signal.aborted) return;
      active.delete(source);
      owner.removeEventListener("abort", release);
      window.removeEventListener("pagehide", release);
      for (const track of tracks) { track.removeEventListener("ended", release); track.stop(); }
      controller.abort();
    }
    owner.addEventListener("abort", release, { once: true });
    window.addEventListener("pagehide", release);
    try {
      const purpose = media[source];
      if (!purpose) return failure("undeclared", "This source has no reviewed purpose.");
      let problem: ReturnType<typeof failure> | undefined;
      while (live() && !signal.aborted) {
        const openSettings = window.__OPENWORK_ELECTRON__?.shell?.openExternal;
        const settings = problem?.reason === "denied" && source === "microphone" && /Mac/.test(navigator.platform) && openSettings
          ? () => { void openSettings("x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone").catch(() => {}); } : undefined;
        const remembered = !problem && source !== "camera" && memory.has(source);
        const allowed = remembered || await devices.confirmMedia({ name, purpose, source, problem: problem?.message, settings }, signal);
        if (!live() || signal.aborted) return revoked;
        if (!allowed) return problem ?? failure("cancelled", "Nothing was shared.");
        memory.add(source);
        if (!navigator.userActivation.isActive || document.hidden) return failure("gesture", "Choose the source from OpenWork.");
        const attempt = new AbortController();
        const pending = AbortSignal.any([signal, attempt.signal]);
        try {
          const opened = devices.openDevice(source, pending).then(stream => {
            if (pending.aborted || !live()) {
              for (const track of stream.getTracks()) track.stop();
              return;
            }
            return stream;
          });
          const stream = await Promise.race([opened, new Promise<undefined>(resolve => {
            pending.addEventListener("abort", () => resolve(undefined), { once: true });
          })]);
          if (!stream) return revoked;
          tracks = stream.getTracks();
          if (!live() || signal.aborted) { for (const track of tracks) track.stop(); return revoked; }
          const kind = source === "screen" || source === "camera" ? "video" : "audio";
          if (tracks.length !== 1 || tracks[0].kind !== kind || tracks[0].readyState !== "live") {
            throw new CaptureError("missing", "The selected source did not provide a live track.");
          }
          tracks[0].addEventListener("ended", release, { once: true });
          active.add(source);
          granted = true;
          return { ok: true, stream, signal, release };
        } catch (error) {
          attempt.abort();
          for (const track of tracks) track.stop();
          tracks = [];
          if (!live() || signal.aborted) return revoked;
          problem = explain(source, error);
          if (problem.reason === "cancelled") return problem;
        }
      }
      return revoked;
    } finally {
      finishPrompt();
      if (!granted) release();
    }
  }
  return Object.freeze({ available: (source: MediaSourceKind) => live() && declared(source) && devices.supports(source), request });
}
