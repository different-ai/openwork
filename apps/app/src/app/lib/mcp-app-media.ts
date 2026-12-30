import type { OpenworkMcpAppResource } from "./openwork-server"
import type { VerifiedDenIdentity } from "@/react-app/kernel/den-auth-context"

export type Device = "microphone" | "camera"
export type Preference = "ask" | "allow" | "block"
export type Choice = "once" | "deny" | "allow" | "block"
type Preferences = Partial<Record<Device, Preference>>
type Capture = { request: number; track: MediaStreamTrack }
type ViewState = { active: Device[]; prompt?: Device[]; error?: string }
export type MediaView = ViewState & { answer: (choice: Choice) => void; stop: () => void }
export type Provider = NonNullable<OpenworkMcpAppResource["provider"]>

export function permissionKey(identity: VerifiedDenIdentity | null, connection: string) {
  return "openwork.mcp.media.v1." + JSON.stringify([identity?.organizationId, identity?.principalId, connection])
}

const change = "openwork:mcp-media-changed"
export function preferences(key: string): Preferences {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) ?? "{}")
    const valid = (value: unknown) => value === "allow" || value === "block" ? value : "ask"
    return { microphone: valid(parsed.microphone), camera: valid(parsed.camera) }
  } catch { return {} }
}

export function setPreferences(key: string, next: Preferences) {
  try {
    if (Object.keys(next).length) localStorage.setItem(key, JSON.stringify(next))
    else localStorage.removeItem(key)
  } catch { return false }
  window.dispatchEvent(new CustomEvent(change, { detail: key }))
  return true
}

export function observePreferences(key: string, changed: () => void) {
  const listener = (event: Event) => {
    if (event instanceof StorageEvent ? !event.key || event.key === key : event instanceof CustomEvent && event.detail === key) changed()
  }
  window.addEventListener(change, listener)
  window.addEventListener("storage", listener)
  return () => {
    window.removeEventListener(change, listener)
    window.removeEventListener("storage", listener)
  }
}

// Keep physical tracks in the host. A view gets only a stream of frames for
// the selected devices and can't prevent revocation by cloning its tracks.
type Processor = new (input: { track: MediaStreamTrack }) => { readable: ReadableStream<AudioData | VideoFrame> }

// WebCodecs frames cannot cross agent clusters directly. Let the consumer
// pull one frame at a time and release native buffers even on cancellation.
function frameBytes(processor: InstanceType<Processor>) {
  const reader = processor.readable.getReader()
  return new ReadableStream({
    async pull(controller) {
      const { value: frame, done } = await reader.read()
      if (done) return controller.close()
      try {
        const { timestamp } = frame
        if (frame instanceof AudioData) {
          const { numberOfChannels, numberOfFrames, sampleRate } = frame
          const data = new Float32Array(numberOfChannels * numberOfFrames)
          for (let i = 0; i < numberOfChannels; i++) {
            frame.copyTo(data.subarray(i * numberOfFrames), { planeIndex: i, format: "f32-planar" })
          }
          controller.enqueue({ data, timestamp, numberOfChannels, numberOfFrames, sampleRate, format: "f32-planar" })
        } else {
          const { format, codedWidth, codedHeight } = frame
          const rect = { x: 0, y: 0, width: codedWidth, height: codedHeight }
          const data = new Uint8Array(frame.allocationSize({ rect }))
          const layout = await frame.copyTo(data, { rect })
          controller.enqueue({ data, timestamp, codedWidth, codedHeight, format, layout })
        }
      } finally { frame.close() }
    },
    cancel: () => reader.cancel(),
  }, { highWaterMark: 0 })
}

export function connectMedia(port: MessagePort, devices: Device[], key: string, show: (state: MediaView | null) => void) {
  let closed = false
  let epoch = 0
  let asking = false
  let answer: ((choice: Choice) => void) | undefined
  const tracks = new Set<Capture>()
  const device = (track: MediaStreamTrack) => track.kind === "audio" ? "microphone" : "camera"
  const update = (extra: Partial<ViewState> = {}) => {
    if (closed) return
    const active = Array.from(tracks, entry => device(entry.track))
    show(active.length || extra.prompt || extra.error
      ? { active, ...extra, answer: choice => answer?.(choice), stop: () => reset() } : null)
  }
  const release = (entry: Capture) => {
    tracks.delete(entry)
    entry.track.stop()
  }
  function reset() {
    epoch++
    answer?.("deny")
    answer = undefined
    tracks.forEach(release)
    update()
  }
  const unsubscribe = observePreferences(key, reset)
  function close() {
    if (closed) return
    reset()
    closed = true
    unsubscribe()
    port.close()
  }
  const deny = (id: number) => port.postMessage({ id })
  port.onmessage = async ({ data }) => {
    if (!data || closed) return
    if (data.close) return close()
    if (data.stop) {
      for (const entry of tracks) if (entry.request === data.stop && (!data.kind || entry.track.kind === data.kind)) release(entry)
      if (!answer) update()
      return
    }
    const { id } = data
    const requested: Device[] = []
    if (data.audio === true) requested.push("microphone")
    if (data.video === true) requested.push("camera")
    if (!Number.isSafeInteger(id) || asking || !requested.length || document.visibilityState !== "visible"
      || requested.some(d => !devices.includes(d) || Array.from(tracks).some(t => device(t.track) === d))) return deny(id)
    const saved = preferences(key)
    if (requested.some(d => saved[d] === "block")) {
      update({ error: "Device access is blocked for this app." })
      return deny(id)
    }
    const ask = requested.filter(d => saved[d] !== "allow")
    asking = true
    let generation = epoch
    try {
      if (ask.length) {
        const choice = await new Promise<Choice>(resolve => {
          answer = resolve
          update({ prompt: ask })
        })
        answer = undefined
        if (closed || epoch !== generation) return deny(id)
        update()
        if (choice === "allow" || choice === "block") {
          for (const d of ask) saved[d] = choice
          if (!setPreferences(key, saved)) {
            update({ error: "Couldn’t save device access. Try allowing once." })
            return deny(id)
          }
          generation = epoch
        }
        if (choice === "deny" || choice === "block") return deny(id)
      }
      const Processor = (window as Window & { MediaStreamTrackProcessor?: Processor }).MediaStreamTrackProcessor
      if (!Processor || !navigator.mediaDevices?.getUserMedia) throw new Error("Capture unavailable")
      const video = requested.includes("camera")
      const camera = video ? window.__OPENWORK_ELECTRON__?.requestCamera : undefined
      if (camera && !await camera(true)) throw new Error("Camera unavailable")
      let stream: MediaStream
      try {
        if (closed || epoch !== generation) return deny(id)
        stream = await navigator.mediaDevices.getUserMedia({ audio: requested.includes("microphone"), video })
      } finally { void camera?.(false).catch(() => {}) }
      if (closed || epoch !== generation) {
        stream.getTracks().forEach(track => track.stop())
        return deny(id)
      }
      const entries = stream.getTracks().map(track => ({ request: id, track }))
      for (const entry of entries) {
        tracks.add(entry)
        entry.track.onended = () => { release(entry); update() }
      }
      const output = entries.map(({ track }) => ({ kind: track.kind, frames: frameBytes(new Processor({ track })) }))
      port.postMessage({ id, tracks: output }, output.map(t => t.frames))
      update()
    } catch {
      for (const entry of tracks) if (entry.request === id) release(entry)
      if (generation === epoch) update({ error: "Device unavailable. Check camera and microphone access in system or browser settings." })
      deny(id)
    } finally { asking = false }
  }
  return close
}
