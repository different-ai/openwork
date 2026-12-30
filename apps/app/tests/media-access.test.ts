import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, beforeEach, expect, test } from "bun:test";
import type { MediaSourceKind } from "@openwork/types/extensions";

const owns = !GlobalRegistrator.isRegistered;
if (owns) GlobalRegistrator.register();
const { mediaAccess } = await import("../src/react-app/kernel/modules/media-access");
const was = Object.getOwnPropertyDescriptor(navigator, "userActivation");
const visibility = Object.getOwnPropertyDescriptor(document, "hidden");
const gesture = { isActive: true };
Object.defineProperty(navigator, "userActivation", { value: gesture, configurable: true });
Object.defineProperty(document, "hidden", { value: false, configurable: true });
beforeEach(() => { gesture.isActive = true; });
afterAll(() => {
  if (was) Object.defineProperty(navigator, "userActivation", was); else Reflect.deleteProperty(navigator, "userActivation");
  if (visibility) Object.defineProperty(document, "hidden", visibility); else Reflect.deleteProperty(document, "hidden");
  if (owns) GlobalRegistrator.unregister();
});

function source(kind = "audio") {
  const track = Object.assign(new EventTarget(), { kind, readyState: "live", stops: 0, stop() { this.stops++; this.readyState = "ended"; } });
  return { track, stream: { getTracks: () => [track] } as unknown as MediaStream };
}
function fixture() {
  const owner = new AbortController();
  const asked: string[] = [];
  const mic = source(), screen = source("video");
  const devices = {
    supports: (kind: MediaSourceKind) => kind !== "appAudio",
    openDevice: async (kind: MediaSourceKind) => kind === "microphone" ? mic.stream : screen.stream,
    confirmMedia: async (p: { name: string; source: MediaSourceKind; purpose: string }) => { asked.push(`${p.name}:${p.source}:${p.purpose}`); return true; },
  };
  const access = mediaAccess("Meeting Notes", { microphone: "Take notes", screen: "Read a diagram", appAudio: "Listen" }, () => true, owner.signal, devices);
  return { access, asked, owner, mic, screen, devices };
}

test("source detection is silent; unsupported, undeclared and background calls do not ask", async () => {
  const { access, asked } = fixture();
  expect(access.available("microphone")).toBe(true);
  expect(access.available("appAudio")).toBe(false);
  expect(await access.request("appAudio")).toMatchObject({ reason: "unsupported" });
  expect(await access.request("camera")).toMatchObject({ reason: "undeclared" });
  gesture.isActive = false;
  expect(await access.request("screen")).toMatchObject({ reason: "gesture" });
  expect(asked).toEqual([]);
});

test("host consent names the declared source; cancellation does not stop another grant", async () => {
  const { access, asked, devices, owner, mic } = fixture();
  const first = await access.request("microphone");
  expect(asked).toEqual(["Meeting Notes:microphone:Take notes"]);
  expect(await access.request("microphone")).toMatchObject({ reason: "busy" });
  devices.confirmMedia = async () => false;
  expect(await access.request("screen")).toMatchObject({ reason: "cancelled" });
  expect(mic.track.stops).toBe(0);
  owner.abort();
  expect(mic.track.stops).toBe(1);
  expect(first.ok && first.signal.aborted).toBe(true);
  if (first.ok) first.release();
  expect(mic.track.stops).toBe(1);
  expect(await access.request("microphone")).toMatchObject({ reason: "revoked" });
});

test("late picker results are discarded and a second prompt cannot queue behind consent", async () => {
  const { access, owner, devices, screen } = fixture();
  const pick = Promise.withResolvers<MediaStream>();
  const started = Promise.withResolvers<void>();
  devices.openDevice = () => { started.resolve(); return pick.promise; };
  const pending = access.request("screen");
  await started.promise;
  expect(await access.request("microphone")).toMatchObject({ reason: "busy" });
  owner.abort();
  expect(await pending).toMatchObject({ reason: "revoked" });
  pick.resolve(screen.stream);
  await Promise.resolve();
  expect(screen.track.stops).toBe(1);
});

test("user ending a screen share releases only its own lease; caller abort releases the mic", async () => {
  const { access, mic, screen } = fixture();
  const cancel = new AbortController();
  const recording = await access.request("microphone", { signal: cancel.signal });
  const sharing = await access.request("screen");
  screen.track.dispatchEvent(new Event("ended"));
  expect(sharing.ok && sharing.signal.aborted).toBe(true);
  expect(recording.ok && !recording.signal.aborted).toBe(true);
  cancel.abort();
  expect(mic.track.stops).toBe(1);
});

test("consent is asked once per approved source, except the camera", async () => {
  const { access, asked, devices } = fixture();
  devices.openDevice = async kind => source(kind === "microphone" ? "audio" : "video").stream;
  const first = await access.request("microphone");
  if (first.ok) first.release();
  expect(await access.request("microphone")).toMatchObject({ ok: true });
  await access.request("screen");
  expect(asked).toEqual(["Meeting Notes:microphone:Take notes", "Meeting Notes:screen:Read a diagram"]);
});

test("saved consent belongs to one member and one approved release", async () => {
  const { savedConsent } = await import("../src/react-app/kernel/modules/media-memory");
  savedConsent("org", "member", "notes", "digest-1").add("microphone");
  expect(savedConsent("org", "member", "notes", "digest-1").has("microphone")).toBe(true);
  expect(savedConsent("org", "member", "notes", "digest-1").has("appAudio")).toBe(false);
  expect(savedConsent("org", "member", "notes", "digest-2").has("microphone")).toBe(false);
  expect(savedConsent("org", "other", "notes", "digest-1").has("microphone")).toBe(false);
});
