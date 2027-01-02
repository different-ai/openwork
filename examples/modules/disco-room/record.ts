import { type Transport } from "./sound"

// Record only the generated projection and the music bus; no screen or
// microphone capture is requested by this export.
export class Performance {
  private save: (blob: Blob, extension: string) => void
  private reject: (message: string) => void
  private stream: MediaStream | null = null
  private sink: MediaStreamAudioDestinationNode | null = null
  private bus: GainNode | null = null
  private recorder: MediaRecorder | null = null
  private parts: Blob[] = []
  private stopped = false
  private timer: number | undefined
  constructor(save: (b: Blob, ext: string) => void, reject: (msg: string) => void) {
    this.save = save;
    this.reject = reject
  }
  static available() {
    return typeof MediaRecorder !== "undefined" && typeof HTMLCanvasElement.prototype.captureStream === "function"
  }
  start(stage: HTMLCanvasElement, band: Transport) {
    if (!Performance.available() || !band.bus || !band.context) throw Error("Video recording needs a newer browser. Export the WAV instead.")
    this.stream = stage.captureStream(30)
    this.sink = band.context.createMediaStreamDestination()
    this.bus = band.bus;
    this.bus.connect(this.sink)
    this.stream.addTrack(this.sink.stream.getAudioTracks()[0])
    const mimeType = ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/mp4", "video/webm"].find(t => MediaRecorder.isTypeSupported(t))
    const recorder = this.recorder = new MediaRecorder(this.stream, { mimeType, videoBitsPerSecond: 7200000, audioBitsPerSecond: 192000 })
    recorder.ondataavailable = e => { if (e.data.size && !this.stopped) this.parts.push(e.data) }
    recorder.onerror = () => {
      this.cancel();
      this.reject("Video recording failed. You can still export your WAV.")
    }
    recorder.onstop = () => {
      if (this.stopped) return
      const type = recorder.mimeType
      const blob = new Blob(this.parts, { type })
      this.clean()
      if (!blob.size) this.reject("Nothing recorded. Try again with the loop playing.")
      else this.save(blob, type.includes("mp4") ? "mp4" : "webm")
    }
    recorder.start(1000)
    this.timer = window.setTimeout(() => this.stop(), 180000)
  }
  stop() { if (this.recorder?.state === "recording") this.recorder.stop() }
  cancel() {
    this.stopped = true;
    this.stop();
    this.clean()
  }
  private clean() {
    clearTimeout(this.timer)
    this.stream?.getTracks().forEach(t => t.stop())
    if (this.bus && this.sink) { try { this.bus.disconnect(this.sink) } catch { } }
    this.sink = null;
    this.stream = null;
    this.parts = []
  }
}
