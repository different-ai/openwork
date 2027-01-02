import { available, request, type MediaLease } from "openwork:media"
import { clamp, mod, noteName, stepTime, type Score, type Take } from "./score"
import { clean, convertRate, fundamental, soundLevel } from "./voice"
import { Transport } from "./sound"
import { PhraseGate } from "./gate"

export type Mode = "Talk" | "Hum" | "Sing"
export type Trace = { at: number; pitch: number; level: number }
export type Indicator = { mode: Mode; phase: "request" | "count" | "capture"; beats: number; progress: number; level: number; pitch: string; handsFree: boolean; speaking?: boolean; seconds?: number; trace?: Trace[] }
export function supported() { try { return available("microphone") } catch { return false } }

// Timestamp at the render quantum, before the UI thread can introduce
// jitter. This fixed local processor emits silence and transfers only the
// current block to its own Input instance. No user text is interpreted.
const processor = `class DiscoInput extends AudioWorkletProcessor {
  constructor(){
    super()
    this.samples=new Float32Array(1024)
    this.used=0
    this.live=true
    this.port.onmessage=()=>{this.live=false;this.port.close()}
  }
  process(inputs,outputs){
    if(!this.live)return false
    const source=inputs[0][0]
    const size=outputs[0][0].length
    for(let i=0;i<size;i++){
      this.samples[this.used++]=source?source[i]:0
      if(this.used===this.samples.length){
        const start=(currentFrame+i+1-this.used)/sampleRate
        this.port.postMessage({samples:this.samples,start},[this.samples.buffer])
        this.samples=new Float32Array(1024)
        this.used=0
      }
    }
    return true
  }
}
registerProcessor("disco-room-input",DiscoInput)`
const registered = new WeakMap<AudioContext, Promise<boolean>>()
async function register(ctx: AudioContext) {
  if (!ctx.audioWorklet || typeof AudioWorkletNode === "undefined") return false
  const url = URL.createObjectURL(new Blob([processor], { type: "text/javascript" }))
  try {
    await ctx.audioWorklet.addModule(url);
    return true
  }
  catch { return false }
  finally { URL.revokeObjectURL(url) }
}
function prepareInput(ctx: AudioContext) {
  const ready = registered.get(ctx) ?? register(ctx)
  registered.set(ctx, ready)
  return ready
}
export function importClip(c: AudioContext, file: File, score: Score): Promise<Take> {
  if (file.size > 24 * 1024 * 1024) throw Error("Use a short recording under 24 MB.")
  return file.arrayBuffer().then(buffer => c.decodeAudioData(buffer)).then(audio => {
    const rate = audio.sampleRate
    const size = Math.min(audio.length, Math.floor(stepTime(score.bpm) * 64 * rate))
    if (size < rate * .1) throw Error("Use a recording of at least 0.1 seconds.")
    const samples = new Float32Array(size)
    for (let j = 0; j < audio.numberOfChannels; j++) {
      const a = audio.getChannelData(j)
      for (let i = 0; i < size; i++)samples[i] += a[i] / audio.numberOfChannels
    }
    return { data: clean(samples, rate), rate, bpm: score.bpm, offset: 0 }
  })
}
// Audio goes only to a silent sink. Never route the live microphone to the speakers.
// The audio clock stamps each block, including when UI frames take longer than a beat.
export class Input {
  private abort = new AbortController()
  private lease: MediaLease | null = null
  private source: MediaStreamAudioSourceNode | null = null
  private node: ScriptProcessorNode | null = null
  private processor: AudioWorkletNode | null = null
  private muted: GainNode | null = null
  private timer: number | undefined
  private live = false
  private finished = false
  private notify: (val: Indicator | null) => void
  private signal: (live: boolean) => void
  private success: (take: Take, mode: Mode) => void
  private error: (message: string) => void
  private mode: Mode
  private band: Transport
  private score: Score
  private samples: Float32Array = new Float32Array(0)
  private size = 0
  private rate = 48000
  private start = 0
  private finish = 0
  private lastSound = 0
  private noiseFloor = .0045
  private activeBlocks = 0
  private lastPaint = 0
  private offset = 0
  private lastPitch = ""
  private trace: Trace[] = []
  private ownPlayback = false
  private gate: PhraseGate | null = null
  private ctx: AudioContext | null = null
  private expiry = 0
  private idle = 0
  private changing = false
  readonly handsFree: boolean
  get listening() {
    return this.handsFree && this.mode === "Talk" && this.live && !this.finished && !this.changing
  }
  constructor(mode: Mode, band: Transport, score: Score, notify: (v: Indicator | null) => void, signal: (v: boolean) => void, success: (t: Take, mode: Mode) => void, error: (text: string) => void, handsFree = false) {
    this.mode = mode;
    this.band = band;
    this.score = score;
    this.notify = notify;
    this.signal = signal;
    this.success = success;
    this.error = error;
    this.handsFree = handsFree
  }
  async begin() {
    const mode = this.mode
    this.notify({ mode, phase: "request", beats: 0, level: 0, progress: 0, pitch: "", handsFree: this.handsFree })
    try {
      if (!supported()) throw Error("Microphone access needs a compatible OpenWork version. You can load a recording instead.")
      // Request before any await to keep the host's user-activation check.
      const response = request("microphone", { signal: this.abort.signal })
      const context = this.band.unlock().catch(e => {
        void response.then(l => { if (l.ok) l.release() }).catch(() => { })
        throw e
      })
      const [lease, ctx] = await Promise.all([response, context])
      if (!lease.ok) throw Error(lease.message)
      if (this.finished || lease.signal.aborted) {
        lease.release();
        if (!this.finished) throw Error("Microphone access ended.");
        return
      }
      this.lease = lease
      lease.signal.addEventListener("abort", () => {
        if (!this.finished) this.fail("Microphone access ended. The take was discarded.")
      }, { once: true })
      this.ctx = ctx;
      this.live = true;
      this.signal(true)
      if (document.hidden) throw Error("Return to Disco Room to use the mic.")
      document.addEventListener("visibilitychange", this.onVisibility)
      this.rate = ctx.sampleRate
      const worklet = await prepareInput(ctx)
      if (this.finished) return
      const muted = this.muted = ctx.createGain()
      muted.gain.value = 0
      this.source = ctx.createMediaStreamSource(lease.stream)
      if (worklet) {
        const input = this.processor = new AudioWorkletNode(ctx, "disco-room-input", { channelCount: 1, channelCountMode: "explicit", outputChannelCount: [1] })
        input.port.onmessage = ({ data }) => this.block(data.samples, data.start)
        input.onprocessorerror = () => {
          if (!this.finished) this.fail("Audio capture was interrupted. Try recording again.")
        }
      } else {
        // Hosts without AudioWorklet still have a foreground recording path.
        const node = this.node = ctx.createScriptProcessor(1024, 1, 1)
        node.onaudioprocess = e => this.block(e.inputBuffer.getChannelData(0), ctx.currentTime - e.inputBuffer.duration)
      }
      this.expiry = ctx.currentTime + 180
      if (this.handsFree) {
        this.gate = new PhraseGate(this.rate)
        this.awaitPhrase()
        this.timer = window.setTimeout(() => this.expire(), 180000)
      } else if (mode !== "Talk") await this.arm(mode, this.score)
      else {
        this.start = ctx.currentTime;
        this.finish = this.start + 5.5
        this.samples = new Float32Array(Math.ceil(5.5 * this.rate))
      }
      if (this.finished) return
      const node = this.processor ?? this.node!
      this.source.connect(node);
      node.connect(muted);
      muted.connect(ctx.destination)
      if (!this.handsFree) this.timer = window.setTimeout(() => { if (!this.finished) this.stop() }, Math.ceil((this.finish - ctx.currentTime) * 1000) + 550)
    } catch (e) {
      if (!this.finished) this.fail(e instanceof Error ? e.message : "Microphone unavailable. Try importing a recording.")
    }
  }
  private onVisibility = () => {
    if (document.hidden && !this.finished) this.fail("The microphone stopped when you left the room.")
  }
  private expire() {
    if (this.finished) return
    this.release()
    this.error("Hands-free session ended. The microphone is off.")
  }
  private awaitPhrase() {
    this.mode = "Talk";
    this.offset = 0;
    this.size = 0;
    this.lastPitch = "";
    this.ownPlayback = false
    this.samples = new Float32Array(0);
    this.trace = [];
    this.gate?.reset()
    this.start = this.ctx!.currentTime;
    this.idle = this.start + 45
    this.notify({ mode: "Talk", phase: "capture", beats: 0, progress: 0, level: 0, pitch: "", handsFree: true, seconds: Math.ceil(this.expiry - this.start) })
  }
  async arm(mode: "Hum" | "Sing", score: Score) {
    if (!this.live || this.finished || this.changing || !this.ctx) return
    const ctx = this.ctx
    const dt = stepTime(score.bpm)
    this.changing = true
    try {
      this.score = score;
      this.mode = mode;
      this.gate?.reset()
      this.lastPitch = "";
      this.size = 0;
      this.trace = []
      if (!this.band.playing) {
        // Play the last bar as a count-in, so a new take lands on bar one.
        this.ownPlayback = true;
        this.band.countIn(64);
        await this.band.play(48)
      }
      if (this.finished) return
      if (!this.band.playing) throw Error("Start playback before recording.")
      // Wait at least two beats before the next downbeat. A pending tempo
      // change takes effect before the take, never halfway through it.
      const next = this.band.nextStep
      const startStep = this.ownPlayback ? 64 : Math.ceil((next + 8) / 16) * 16
      this.band.countIn(startStep)
      // A singer follows the audible click, which reaches the headphones
      // after the render timestamp. Keep the correction bounded on devices
      // that report stale or unusually large latencies.
      const input = (this.lease?.stream.getAudioTracks()[0]?.getSettings() as { latency?: number } | undefined)?.latency
      const latency = clamp((ctx.outputLatency || 0) + (ctx.baseLatency || 0) + (input || .01) + .006, 0, .26)
      this.start = this.band.timeAt(startStep) + latency
      this.offset = mod(startStep, 64)
      this.finish = this.start + dt * 64
      if (this.handsFree && this.finish > this.expiry) {
        this.expire();
        return
      }
      this.samples = new Float32Array(Math.ceil(dt * 64 * this.rate))
      this.notify({ mode, phase: "count", beats: Math.max(1, Math.ceil((this.start - ctx.currentTime) / dt / 4)), progress: 0, level: 0, pitch: "", handsFree: this.handsFree })
    } catch (e) {
      if (!this.finished) this.fail((e as Error).message)
    } finally { this.changing = false }
  }
  private speech(data: Float32Array, time: number) {
    if (time >= this.expiry || time >= this.idle) {
      this.expire();
      return
    }
    const utterance = this.gate!.feed(data, this.band.playing)
    if (this.gate!.speaking) this.idle = time + 45
    if (utterance) {
      try {
        const clip = clean(utterance, this.rate)
        this.success({ data: clip, bpm: this.score.bpm, rate: this.rate, offset: 0 }, "Talk")
      } catch {/* A quiet click should not interrupt a hands-free session. */ }
    }
    if (!this.listening || time - this.lastPaint < .065) return
    this.lastPaint = time
    this.notify({
      mode: "Talk", phase: "capture", beats: 0,
      level: clamp(Math.sqrt(soundLevel(data)) * 2.7, 0, 1), progress: 0, pitch: "", handsFree: true,
      speaking: this.gate!.speaking, seconds: Math.ceil(Math.min(this.expiry, this.idle) - time)
    })
  }
  private block(data: Float32Array, time: number) {
    if (this.finished || this.changing) return
    if (this.listening) {
      this.speech(data, time);
      return
    }
    const level = soundLevel(data), elapsed = time - this.start
    const beat = stepTime(this.score.bpm) * 4
    const sourceIndex = Math.max(0, Math.round(-elapsed * this.rate))
    if (sourceIndex < data.length) {
      const begin = Math.max(0, Math.round(elapsed * this.rate))
      // Some hosts deliver adjacent blocks in one callback. Preserve continuity
      // for jitter under two blocks while keeping long gaps on the clock.
      const pos = !this.processor && this.size && Math.abs(begin - this.size) < 2049 ? this.size : begin
      const n = Math.min(this.samples.length - pos, data.length - sourceIndex)
      if (n > 0) {
        this.samples.set(data.subarray(sourceIndex, sourceIndex + n), pos)
        this.size = Math.max(this.size, pos + n)
      }
    }
    if (this.mode === "Talk") {
      if (elapsed < .09) this.noiseFloor = Math.min(.012, .8 * this.noiseFloor + .2 * level)
      if (level > Math.max(.006, this.noiseFloor * 2.5)) {
        this.lastSound = time;
        this.activeBlocks++
      }
      if (this.activeBlocks >= 4 && time - this.lastSound > .56 && elapsed > .65) {
        this.stop();
        return
      }
    }
    if (this.size === this.samples.length || time >= this.finish) {
      this.stop();
      return
    }
    if (time - this.lastPaint < .043) return
    this.lastPaint = time
    let midi = 0
    if (this.mode === "Hum" && this.size > this.rate * .06) {
      const window = convertRate(this.samples.subarray(this.size - Math.ceil(this.rate * .056), this.size), this.rate, 8000)
      const f = fundamental(window)
      midi = f ? Math.round(69 + 12 * Math.log2(f / 440)) : 0
      this.lastPitch = midi ? noteName(midi) : ""
    }
    const progress = clamp(elapsed / (this.finish - this.start), 0, 1)
    if (this.mode !== "Talk" && elapsed >= 0) this.trace.push({ at: progress, pitch: midi, level: Math.min(1, Math.sqrt(level) * 2.7) })
    this.notify({
      mode: this.mode, handsFree: this.handsFree, phase: elapsed < 0 ? "count" : "capture", level: clamp(Math.sqrt(level) * 2.7, 0, 1),
      beats: Math.max(1, Math.ceil(-elapsed / beat)), progress, pitch: this.lastPitch, trace: this.trace.slice()
    })
  }
  private release() {
    if (this.finished) return
    this.finished = true
    clearTimeout(this.timer);
    this.band.countIn(-1)
    document.removeEventListener("visibilitychange", this.onVisibility)
    this.gate?.reset();
    this.trace = [];
    this.samples = new Float32Array(0)
    if (this.node) {
      this.node.onaudioprocess = null;
      this.node.disconnect()
    }
    if (this.processor) {
      const input = this.processor
      input.onprocessorerror = null;
      input.port.onmessage = null
      input.port.postMessage("stop");
      input.port.close();
      input.disconnect()
      this.processor = null
    }
    this.source?.disconnect();
    this.muted?.disconnect()
    this.lease?.release();
    this.abort.abort()
    if (this.live) {
      this.signal(false);
      this.live = false
    }
    this.notify(null)
  }
  private fail(message: string) {
    this.release();
    if (this.ownPlayback) this.band.pause(true)
    this.error(message)
  }
  cancel() {
    if (this.finished) return
    this.release();
    if (this.ownPlayback) this.band.pause(true)
  }
  stop() {
    if (this.finished) return
    if (!this.live || !this.size) {
      this.cancel();
      return
    }
    const mode = this.mode, size = this.size, samples = this.samples, offset = this.offset
    if (this.handsFree) {
      this.band.countIn(-1);
      this.awaitPhrase()
    }
    else this.release()
    try {
      if (size / this.rate < .1) throw Error("Take too short. Hold a note a little longer.")
      const data = clean(samples.subarray(0, size), this.rate)
      this.success({ data, rate: this.rate, bpm: this.score.bpm, offset }, mode)
    } catch (e) {
      if (this.handsFree) this.release();
      this.error((e as Error).message)
    }
  }
}
