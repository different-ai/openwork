import { type Score, type Song, type Hit, type Id, IDS, stepTime, swingDelay, noteHz, arrange, mod, clamp } from "./score"
import { processVoice } from "./voice"
import { order, type Section } from "./song"
import type { Guide } from "./example"

type Context = BaseAudioContext
const tau = 2 * Math.PI
function random(seed: number) {
  return () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 2147483648 - 1
  }
}
function mono(c: Context, n: number, rate = c.sampleRate) { return c.createBuffer(1, Math.max(1, Math.round(n)), rate) }
function drum(c: Context, kind: string) {
  const rate = c.sampleRate, buf = mono(c, rate * ({ kick: .54, clap: .32, open: .37, hats: .15, tamb: .28, click: .06 }[kind] || .2))
  const a = buf.getChannelData(0), rnd = random(73 + kind.charCodeAt(0))
  let lo = 0, mid = 0, hi = 0, prev = 0
  for (let i = 0; i < a.length; i++) {
    const t = i / rate, noise = rnd()
    lo += .13 * (noise - lo);
    mid += .39 * (noise - mid);
    hi += .7 * (noise - hi)
    const crisp = noise - hi
    let value = 0
    if (kind === "kick") {
      const phase = 49 * t + 1.22 * (1 - Math.exp(-t * 89)) + .25 * (1 - Math.exp(-t * 460))
      const body = Math.sin(tau * phase) * Math.exp(-t * 10.24)
      const head = Math.sin(tau * (phase * 2.02 + .12)) * Math.exp(-t * 24)
      value = .94 * Math.tanh(1.52 * body + .28 * head + .36 * noise * Math.exp(-t * 370))
    } else if (kind === "clap") {
      let hands = 0
      for (const d of [0, .0105, .017, .0265]) {
        if (t >= d) hands += Math.exp(-(t - d) * (d === .0265 ? 21 : 270))
      }
      const wire = (mid - lo) * 1.88 + .32 * crisp
      const skin = .24 * Math.sin(tau * (182 * t + .11 * (1 - Math.exp(-61 * t)))) * Math.exp(-22 * t)
      value = Math.tanh(1.67 * wire * hands + skin + .13 * noise * Math.exp(-t * 21))
    } else if (kind === "click") {
      value = .44 * Math.sin(tau * 1050 * t) * Math.exp(-t * 100)
    } else {
      let metal = 0
      for (const freq of [3193, 4547, 6071, 7893, 9233, 11119]) metal += Math.sin(tau * freq * t + .2 * Math.sin(tau * 397 * t)) * .12
      const air = crisp * 2.8 + (noise - prev) * .12
      if (kind === "tamb") {
        const jingle = (.91 * Math.exp(-t * 38) + (t > .017 ? .85 * Math.exp(-(t - .017) * 28) : 0) + (t > .036 ? .55 * Math.exp(-(t - .036) * 25) : 0))
        value = (.46 * air + .52 * metal + .24 * Math.sin(tau * 5260 * t) + .18 * Math.sin(tau * 8311 * t)) * jingle
      } else {
        const env = Math.exp(-t * (kind === "open" ? 16 : 48))
        value = (.92 * air + .48 * metal) * env
      }
    }
    a[i] = value * Math.min(1, i / (rate * .00042), (a.length - 1 - i) / (rate * .009))
    prev = noise
  }
  return buf
}
function chamber(c: Context) {
  const fs = c.sampleRate, ir = c.createBuffer(2, Math.floor(fs * 1.86), fs)
  const rng = random(4531)
  for (let ch = 0; ch < 2; ch++) {
    const a = ir.getChannelData(ch)
    let l = 0
    for (let i = 0; i < a.length; i++) {
      const t = i / fs
      l += (rng() - l) * (.48 - .16 * t)
      a[i] = l * Math.exp(-t * 3.86) * clamp((t - .016) * 80, 0, 1) * Math.min(1, (a.length - i) / 512)
    }
    for (const t of [.022, .035, .058, .091]) a[Math.floor((t + ch * .0023) * fs)] += .8
  }
  return ir
}
type Channel = { level: GainNode, pan: StereoPannerNode, spread?: GainNode, reverb: GainNode, delay: GainNode }
const powers = [.415, .356, .309, .25, .235, .183, .274, .195, .55]
const harmonics: Record<string, number[]> = {
  Rhodes: [0, 1, .34, .135, .08, .065, .036, .022, .012, .05, .018],
  Organ: [0, .95, .84, .31, .62, .15, .13, .02, .19, .04, .02],
  Strings: [0, .88, .52, .34, .27, .19, .16, .125, .11, .093, .083, .067, .06, .054, .043, .035, .026, .022, .018, .015, .012],
  Pluck: [0, 1, .15, .42, .14, .21, .085, .09, .07, .025, .02],
  Finger: [0, 1, .59, .4, .17, .2, .21, .092, .12, .07, .025, .07, .04, .017, .021, .024, .01, .012, .008, .005, .009, .005],
  Synth: [0, 1, .54, .41, .23, .27, .13, .18, .13, .12, .07, .078, .092, .062, .053, .057, .051, .047, .04, .03, .03, .025, .025, .022, .02],
  Sub: [0, 1, .23, .07, .05],
  Glass: [0, 1, .43, .185, .064, .045, .13, .018, .07, .017, .021],
  Silk: [0, 1, .11, .33, .065, .16, .01, .088, .042, .064, .04, .011, .013],
  Brass: [0, 1, .91, .41, .38, .42, .24, .19, .12, .09, .1, .04, .035, .02],
  Flute: [0, 1, .21, .08, .06, .015, .014, .01, .008],
  Bell: [0, 1, .075, .42, .018, .275, .011, .08, .01, .055, .015, .005],
}
const presets = new WeakMap<Context, Map<string, PeriodicWave>>()
function timbre(c: Context, key: string) {
  let map = presets.get(c)
  if (!map) {
    map = new Map();
    presets.set(c, map)
  }
  if (!map.has(key)) {
    const a = new Float32Array(harmonics[key])
    map.set(key, c.createPeriodicWave(new Float32Array(a.length), a))
  }
  return map.get(key)!
}
const drumBanks = new WeakMap<Context, Map<string, AudioBuffer>>()
function sample(c: Context, kind: string) {
  let bank = drumBanks.get(c)
  if (!bank) {
    bank = new Map();
    drumBanks.set(c, bank)
  }
  if (!bank.has(kind)) bank.set(kind, drum(c, kind))
  return bank.get(kind)!
}
const reverbBank = new WeakMap<Context, AudioBuffer>()
function gain(c: Context, n: number, target?: AudioNode) {
  const g = c.createGain();
  g.gain.value = n
  if (target) g.connect(target)
  return g
}
function glide(param: AudioParam, value: number, at: number, first = false) {
  if (first) param.setValueAtTime(value, at)
  else param.setTargetAtTime(value, at, .012)
}
export class Rack {
  private lanes = {} as Record<Id, Channel>
  private master: GainNode
  private music: GainNode
  private guide: GainNode
  private speech: AudioBufferSourceNode | null = null
  private tone: BiquadFilterNode
  private wet: GainNode
  private echo: DelayNode
  private tails: GainNode
  private duck: GainNode
  private previous: Score | null = null
  private activeVoice: AudioBufferSourceNode | null = null
  private vocalBuffers = new WeakMap<Float32Array, AudioBuffer>()
  private sources = new Set<AudioScheduledSourceNode>()
  private c: Context
  private out: GainNode
  private convolver: ConvolverNode
  private modulator: OscillatorNode
  constructor(c: Context, destination: AudioNode) {
    this.c = c
    this.out = gain(c, 1, destination)
    const compressor = c.createDynamicsCompressor()
    compressor.threshold.value = -14;
    compressor.knee.value = 12;
    compressor.ratio.value = 4
    compressor.attack.value = .003;
    compressor.release.value = .155
    compressor.connect(this.out)
    const rumble = c.createBiquadFilter()
    rumble.type = "highpass";
    rumble.frequency.value = 27;
    rumble.Q.value = -3;
    rumble.connect(compressor)
    this.master = gain(c, 1, rumble)
    this.guide = gain(c, .88, this.master)
    this.music = gain(c, 1, this.master)
    this.tone = c.createBiquadFilter();
    this.tone.type = "lowpass";
    this.tone.Q.value = -.7;
    this.tone.connect(this.music)
    this.duck = gain(c, 1, this.tone)
    this.convolver = c.createConvolver()
    if (!reverbBank.has(c)) reverbBank.set(c, chamber(c))
    this.convolver.buffer = reverbBank.get(c)!
    this.wet = gain(c, .4, this.tone);
    this.convolver.connect(this.wet)
    this.tails = gain(c, 1, this.convolver)
    this.echo = c.createDelay(1.2)
    const filter = c.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = 3600
    const fb = gain(c, .295, this.echo)
    this.echo.connect(filter);
    filter.connect(fb)
    const echoPan = c.createStereoPanner();
    echoPan.pan.value = -.47
    filter.connect(echoPan);
    echoPan.connect(this.wet)
    // Stereo chorus from the dry melody bus. Keep bass and kick centered and
    // modulate the two delay lines in opposite directions at a musical rate.
    const chorus = c.createBiquadFilter()
    chorus.type = "highpass";
    chorus.frequency.value = 205;
    chorus.Q.value = -2
    this.modulator = c.createOscillator()
    this.modulator.frequency.value = .238
    for (const dir of [-1, 1]) {
      const delay = c.createDelay(.055)
      delay.delayTime.value = dir === 1 ? .0195 : .012
      const depth = gain(c, .0023 * dir);
      this.modulator.connect(depth);
      depth.connect(delay.delayTime)
      const pan = c.createStereoPanner();
      pan.pan.value = dir * .96
      chorus.connect(delay);
      delay.connect(pan);
      pan.connect(this.duck)
    }
    this.modulator.start()
    this.sources.add(this.modulator)
    IDS.forEach((id, i) => {
      const pan = c.createStereoPanner()
      const level = gain(c, 1, pan)
      pan.connect(i < 4 ? this.tone : this.duck)
      const reverb = gain(c, 0, this.tails), delay = gain(c, 0, this.echo)
      pan.connect(reverb);
      pan.connect(delay)
      const channel: Channel = { level, pan, reverb, delay }
      if (id === "keys" || id === "arp" || id === "lead" || id === "bass") {
        channel.spread = gain(c, 0, chorus)
        level.connect(channel.spread)
      }
      this.lanes[id] = channel
    })
  }
  private start(src: AudioScheduledSourceNode, t: number, end: number, done?: () => void) {
    this.sources.add(src)
    src.onended = () => {
      this.sources.delete(src);
      src.disconnect();
      done?.()
    }
    src.start(t);
    src.stop(end)
  }
  // The spoken demo is clocked alongside the notes. Duck just the backing
  // while someone is talking; the master fader always affects both.
  speak(line: Guide, at: number, elapsed = 0) {
    const length = line.duration - elapsed
    if (length < .025) return
    const source = this.c.createBufferSource()
    this.speech = source;
    source.buffer = line.audio
    source.connect(this.guide)
    this.music.gain.setTargetAtTime(.43, at, .028)
    this.music.gain.setTargetAtTime(1, at + length, .074)
    this.guide.gain.setTargetAtTime(.88, at, .005)
    this.sources.add(source)
    source.onended = () => {
      this.sources.delete(source);
      source.disconnect();
      if (this.speech === source) this.speech = null
    }
    source.start(at, line.offset + elapsed, length)
  }
  stopSpeech() {
    const t = this.c.currentTime
    this.music.gain.cancelScheduledValues(t);
    this.music.gain.setTargetAtTime(1, t, .038)
    this.guide.gain.cancelScheduledValues(t);
    this.guide.gain.setTargetAtTime(0, t, .006)
    if (this.speech) {
      try { this.speech.stop(t + .035) } catch { }
      this.speech = null
    }
  }
  apply(s: Score, at: number, absoluteStep = 0) {
    if (s === this.previous) return
    const prev = this.previous
    const first = !prev
    glide(this.master.gain, s.volume * 1.47, at, first)
    glide(this.modulator.frequency, s.bpm / 480, at, first)
    glide(this.tone.frequency, Math.min(this.c.sampleRate * .44, 650 + 17500 * s.tone ** 2), at, first)
    glide(this.wet.gain, s.room * 1.31, at, first)
    glide(this.echo.delayTime, 45 / s.bpm, at, first)
    IDS.forEach((id, i) => {
      const part = s.parts[id]
      glide(this.lanes[id].level.gain, part.on ? part.gain * powers[i] : 0, at, first)
      glide(this.lanes[id].pan.pan, part.pan, at, first)
      glide(this.lanes[id].reverb.gain, part.reverb, at, first)
      glide(this.lanes[id].delay.gain, part.delay, at, first)
      if (id === "keys" || id === "arp" || id === "lead" || id === "bass") {
        const amount = s.shape[id].width
        const send = id === "bass" ? Math.max(0, amount - .5) * .44 : amount * (id === "keys" ? .82 : id === "arp" ? .54 : .30)
        glide(this.lanes[id].spread!.gain, send, at, first)
      }
    })
    const voiceChanged = s.take !== prev?.take || s.bpm !== prev?.bpm || s.vocal !== prev?.vocal || s.throat !== prev?.throat || s.parts.voice.on !== prev?.parts.voice.on ||
      (s.vocal.includes("Vocoder") || s.vocal.includes("Tune")) && s.chords.join("/") !== prev?.chords.join("/")
    if (voiceChanged) {
      if (this.activeVoice) {
        try { this.activeVoice.stop(at + .006) } catch { }
        this.activeVoice = null
      }
      if (s.take && s.parts.voice.on) {
        const delta = mod(absoluteStep - s.take.offset, 64)
        if (delta !== 0) this.voice(s, at, delta)
      }
    }
    this.previous = s
  }
  private voice(s: Score, t: number, delta = 0) {
    const c = this.c, data = processVoice(s), take = s.take
    if (!data || !take) return
    const offset = delta * stepTime(s.bpm)
    if (offset >= data.length / take.rate - .005) return
    let b = this.vocalBuffers.get(data)
    if (!b) {
      b = mono(c, data.length, take.rate);
      b.getChannelData(0).set(data);
      this.vocalBuffers.set(data, b)
    }
    const source = c.createBufferSource();
    source.buffer = b
    const end = t + b.duration - offset
    const fade = gain(c, 0, this.lanes.voice.level)
    fade.gain.setValueAtTime(0, t);
    fade.gain.linearRampToValueAtTime(1, Math.min(end, t + .006))
    fade.gain.setValueAtTime(1, Math.max(t + .006, end - .018));
    fade.gain.linearRampToValueAtTime(0, Math.max(t + .007, end))
    const high = c.createBiquadFilter();
    high.type = "highpass";
    high.frequency.value = 92
    source.connect(high);
    high.connect(fade)
    this.sources.add(source);
    source.onended = () => {
      this.sources.delete(source);
      source.disconnect();
      high.disconnect();
      fade.disconnect();
      if (this.activeVoice === source) this.activeVoice = null
    }
    source.start(t, offset);
    this.activeVoice = source
  }
  click(t: number, first: boolean) {
    const source = this.c.createBufferSource()
    source.buffer = sample(this.c, "click")
    source.playbackRate.value = first ? 1.55 : 1
    source.connect(gain(this.c, .47, this.master))
    this.start(source, t, t + .065)
  }
  private percussion(h: Hit, t: number, s: Score) {
    const c = this.c, src = c.createBufferSource(), id = h.id
    src.buffer = sample(c, id === "hats" && h.midi === 46 ? "open" : id)
    src.playbackRate.value = (id === "kick" ? (s.style === "House" ? 1.06 : .99) : 1 + .03 * Math.sin(h.at * 17))
    const amp = gain(c, h.vel, this.lanes[id].level)
    src.connect(amp);
    this.start(src, t, t + src.buffer.duration / src.playbackRate.value + .004, () => amp.disconnect())
    if (id === "kick" && s.parts.kick.gain > .03) {
      const strength = s.style === "House" ? .47 : s.style === "Synthwave" ? .34 : .22
      this.duck.gain.setValueAtTime(1 - strength * h.vel, t)
      this.duck.gain.setTargetAtTime(1, t + .012, .055)
    }
  }
  private instrument(h: Hit, t: number, s: Score) {
    const c = this.c, id = h.id
    if (id !== "keys" && id !== "bass" && id !== "arp" && id !== "lead") return
    const shape = s.shape[id]
    const bass = id === "bass", keys = id === "keys", arp = id === "arp"
    const name = bass ? s.bass : keys ? s.keys : arp ? "Glass" : s.lead
    const f = noteHz(h.midi), len = stepTime(s.bpm) * h.len
    const strings = name === "Strings", organ = name === "Organ", ep = name === "Rhodes", bell = name === "Bell"
    const attack = Math.min(len * .65, (bass ? .005 : strings ? .088 : organ ? .008 : ep ? .005 : arp ? .003 : bell ? .002 : .022) * 2 ** ((shape.attack - .25) * 7))
    const release = (bass ? .064 : strings ? .41 : organ ? .103 : ep ? .28 : arp ? .146 : bell ? .50 : .185) * 2 ** ((shape.length - .5) * 1.7)
    const sustain = bass ? .54 : strings ? .91 : organ ? .77 : ep ? .32 : arp ? .22 : bell ? .26 : name === "Pluck" ? .13 : .65
    const cutoff = bass ? (name === "Synth" ? 1780 : name === "Sub" ? 530 : 2450) : arp ? 5200 : keys ? 5700 : 4900
    const body = bass ? (name === "Synth" ? 735 : 575) : organ ? 3310 : strings ? 2670 : ep ? 1580 : arp ? 1970 : 2020
    const peak = h.vel * (bass ? 1.12 : strings ? .82 : arp ? .99 : organ ? .92 : name === "Pluck" ? 1.21 : keys ? .99 : .93)
    const amp = gain(c, 0, this.lanes[id].level)
    const g = amp.gain
    g.setValueAtTime(.0001, t);
    g.linearRampToValueAtTime(peak, t + attack)
    g.exponentialRampToValueAtTime(Math.max(.0001, peak * sustain), t + Math.min(len * .94, attack + (bass ? .107 : arp ? .079 : .23)))
    g.setValueAtTime(Math.max(.0001, peak * sustain), t + len)
    g.exponentialRampToValueAtTime(.0001, t + len + release)
    const lpf = c.createBiquadFilter()
    lpf.type = "lowpass";
    lpf.Q.value = bass ? 1.35 : arp ? 1.18 : -2
    const color = 2 ** ((shape.tone - .5) * 4.3)
    const resonance = (hz: number) => clamp(hz * color, f * 1.08, c.sampleRate * .46)
    lpf.frequency.setValueAtTime(resonance(cutoff * (.6 + .6 * s.tone) * (.88 + h.vel * .12)), t)
    lpf.frequency.exponentialRampToValueAtTime(resonance(Math.max(f * 1.25, body)), t + Math.min(.32, len * (bass ? .7 : .92)))
    lpf.connect(amp)
    let active = 0
    const finish = () => {
      if (--active === 0) {
        lpf.disconnect();
        amp.disconnect()
      }
    }
    const osc = (frequency: number, spread: number, ampValue: number, type: string) => {
      const o = c.createOscillator()
      if (type === "sine") o.type = "sine"; else o.setPeriodicWave(timbre(c, type))
      o.frequency.setValueAtTime(frequency, t)
      if (bass) {
        o.detune.setValueAtTime(23, t);
        o.detune.linearRampToValueAtTime(spread, t + .027)
      } else {
        o.detune.setValueAtTime(spread, t)
        if (id === "lead" || strings) {
          for (let j = 1; j <= Math.ceil((len + release) * 18); j++)o.detune.linearRampToValueAtTime(spread + Math.sin(j * 1.67) * (strings ? 2.5 : 5), t + j / 18)
        }
      }
      if (ampValue === 1) o.connect(lpf); else o.connect(gain(c, ampValue, lpf))
      active++;
      this.start(o, t, t + len + release + .015, finish)
    }
    osc(f, strings ? -4 : 0, strings ? .72 : 1, name)
    if (bass) osc(f, 0, name === "Sub" ? .29 : .22, "sine")
    if (strings || organ || id === "lead" && name !== "Bell") osc(f, strings ? 6 : -7, strings ? .52 : .28, name)
    if (ep || bell || name === "Finger") {
      const tine = c.createOscillator();
      tine.frequency.value = f * (ep ? 3.007 : bell ? 2.73 : 4.03)
      const pop = gain(c, 0, lpf)
      pop.gain.setValueAtTime(ep ? .44 : bell ? .58 : .34, t)
      pop.gain.exponentialRampToValueAtTime(.001, t + (bell ? .29 : .106))
      tine.connect(pop);
      active++;
      this.start(tine, t, t + .31, finish)
    }
  }
  step(song: Song, absolute: number, time: number) {
    const s = song.score, i = mod(absolute, 64)
    this.apply(s, time, absolute)
    const when = time + swingDelay(s, i)
    for (const h of song.steps[i]) {
      if (!s.parts[h.id].on || !s.parts[h.id].gain || h.vel <= 0) continue
      if (h.id === "voice") this.voice(s, time)
      else if (["kick", "clap", "tamb", "hats"].includes(h.id)) this.percussion(h, when + (h.id === "clap" ? .006 : h.id === "tamb" ? .009 : 0), s)
      else this.instrument(h, when + (h.id === "keys" ? (h.midi % 7) * .0015 : 0), s)
    }
  }
  end() {
    const t = this.c.currentTime
    this.out.gain.cancelScheduledValues(t);
    this.out.gain.setTargetAtTime(0, t, .005)
    for (const src of this.sources) { try { src.stop(t + .035) } catch { } }
    this.sources.clear()
    setTimeout(() => {
      this.out.disconnect();
      this.echo.disconnect();
      this.convolver.disconnect()
    }, 85)
  }
}

type Tick = { step: number; at: number; dt: number; song: Song }
// The scheduling horizon is short enough to accept edits without starving
// the audio thread. UI frames follow audible audio time, never a CSS timer.
export class Transport {
  context: AudioContext | null = null
  private rack: Rack | null = null
  private timer: number | undefined
  private next = 0
  private pos = 0
  private anchor = 0
  private ticks: Tick[] = []
  private active: Song
  private pending: { song: Song; step: number } | null = null
  private main: GainNode | null = null
  private until = -1
  private ticket = 0
  private disposed = false
  private guides: Guide[] = []
  private speaking: Guide | null = null
  public beforeStep: ((step: number) => Score | undefined) | null = null
  private ending: { at: number; callback: () => void; timer?: number } | null = null
  finishAfter(steps: number, callback: () => void) {
    this.cancelFinish();
    this.ending = { at: steps, callback }
  }
  cancelFinish() {
    clearTimeout(this.ending?.timer);
    this.ending = null
  }
  constructor(initial: Score) { this.active = arrange(initial) }
  get playing() { return !!this.rack }
  get queued() { return this.pending?.step ?? null }
  get nextStep() { return this.pos }
  get nextTime() { return this.next }
  timeAt(step: number) {
    const nextChange = this.pending ? Math.max(this.pos, Math.min(step, this.pending.step)) : step
    return this.next + (nextChange - this.pos) * stepTime(this.active.score.bpm) + (step - nextChange) * stepTime(this.pending?.song.score.bpm ?? this.active.score.bpm)
  }
  get bus() { return this.main }
  get song() { return this.active }
  narrate(guides: Guide[]) {
    this.guides = guides;
    this.speaking = null
    if (!guides.length) this.rack?.stopSpeech()
  }
  async unlock() {
    if (this.disposed) throw Error("Reopen the studio to start audio.")
    if (!this.context || this.context.state === "closed") {
      const c = this.context = new AudioContext({ latencyHint: "interactive", sampleRate: 48000 })
      this.main = gain(c, 1, c.destination)
      for (const name of ["kick", "clap", "hats", "open", "tamb", "click"]) sample(c, name)
    }
    if (this.context.state !== "running") await this.context.resume()
    if (this.disposed) throw Error("Studio closed.")
    return this.context
  }
  update(score: Score, sync: "beat" | "bar" | "now" = "beat") {
    const song = arrange(score)
    if (!this.playing) {
      this.active = song;
      this.pending = null;
      return
    }
    const q = sync === "bar" ? 16 : sync === "beat" ? 4 : 1
    this.pending = { song, step: Math.ceil(this.pos / q) * q }
  }
  async play(from?: number) {
    const ticket = ++this.ticket
    const c = await this.unlock()
    if (this.disposed || ticket !== this.ticket || this.rack) return
    this.rack = new Rack(c, this.main!)
    this.speaking = null
    this.pos = from ?? this.anchor
    this.next = c.currentTime + .052
    this.ticks = []
    this.pump()
    this.timer = window.setInterval(() => this.pump(), 21)
  }
  private pump() {
    const c = this.context, r = this.rack
    if (!r || !c) return
    if (this.ending?.timer !== undefined) return
    const now = c.currentTime
    // Never fire an entire backlog of attacks after a suspended tab.
    if (this.next < now - .03) {
      const dt = stepTime(this.active.score.bpm)
      const missed = Math.ceil((now + .012 - this.next) / dt)
      this.pos += missed;
      this.next += missed * dt
    }
    while (this.next < now + .126) {
      if (this.ending && this.pos >= this.ending.at) {
        const end = this.ending
        end.timer = window.setTimeout(() => {
          if (this.ending !== end) return
          this.pause(true);
          end.callback()
        }, Math.max(0, this.next - c.currentTime + .012) * 1000)
        return
      }
      if (this.pending && this.pos >= this.pending.step) {
        this.active = this.pending.song;
        this.pending = null
      }
      const cue = this.beforeStep?.(this.pos)
      if (cue && cue !== this.active.score) this.active = arrange(cue)
      const dt = stepTime(this.active.score.bpm)
      const line = this.guides.find(l => l.step <= this.pos && (this.pos - l.step) * dt < l.duration)
      if (line && this.speaking !== line) {
        this.speaking = line;
        r.speak(line, this.next, (this.pos - line.step) * dt)
      }
      r.step(this.active, this.pos, this.next)
      if (this.pos < this.until && this.pos % 4 === 0) r.click(this.next, this.pos === this.until - 16)
      this.ticks.push({ step: this.pos, at: this.next, dt, song: this.active })
      if (this.ticks.length > 32) this.ticks.shift()
      this.next += dt;
      this.pos++
    }
  }
  clock(): { step: number; song: Song } {
    if (!this.rack || !this.context) return { step: this.anchor, song: this.active }
    const t = this.context.currentTime - Math.min(.085, this.context.outputLatency || .013)
    for (let j = this.ticks.length - 1; j >= 0; j--) {
      const frame = this.ticks[j]
      if (frame.at <= t) return { step: frame.step + clamp((t - frame.at) / frame.dt, 0, 1), song: frame.song }
    }
    return { step: this.ticks[0]?.step ?? this.anchor, song: this.ticks[0]?.song || this.active }
  }
  countIn(until: number) { this.until = until }
  pause(rewind = false) {
    this.ticket++
    if (this.ending) {
      clearTimeout(this.ending.timer);
      this.ending.timer = undefined
      if (rewind) this.ending = null
    }
    const heard = this.clock()
    this.anchor = rewind ? 0 : Math.floor(heard.step)
    if (this.beforeStep && !rewind) this.active = heard.song
    this.until = -1
    window.clearInterval(this.timer)
    this.rack?.end();
    this.rack = null;
    this.ticks = []
    if (this.pending) {
      this.active = this.pending.song;
      this.pending = null
    }
  }
  async dispose() {
    this.disposed = true;
    this.pause(true);
    this.main?.disconnect()
    if (this.context && this.context.state !== "closed") await this.context.close()
  }
}
// Enqueuing a whole song at once makes every silent future synth participate
// in every render quantum. Schedule just a bar ahead, in one continuous audio
// context. Suspend between steps, not on the first sample of a note. All
// envelopes, oscillator phases, delay and convolution tails remain intact.
export async function offline(c: OfflineAudioContext, steps: number, dt: number, schedule: (step: number) => void, progress?: (fraction: number) => void) {
  const size = typeof c.suspend === "function" && typeof c.resume === "function" ? 16 : steps
  let render: Promise<AudioBuffer> | undefined
  for (let i = 0; i < steps;) {
    const until = Math.min(steps, i + size)
    for (; i < until; i++)schedule(i)
    const stop = i < steps ? c.suspend(i * dt - .032) : null
    if (!render) render = c.startRendering()
    else await c.resume()
    if (stop) {
      await Promise.race([stop, render])
      progress?.(i / steps)
    }
  }
  if (!render) throw Error("No notes to render.")
  return render
}
export async function renderSong(base: Score, sections: Section[], rate = 48000, progress?: (fraction: number) => void) {
  const runs = order(sections, base)
  const dt = stepTime(base.bpm), duration = runs.length * dt * 64
  const c = new OfflineAudioContext(2, Math.ceil((duration + 1.65) * rate), rate)
  const rack = new Rack(c, c.destination)
  const songs = runs.map(run => arrange(run.score))
  const result = await offline(c, runs.length * 64, dt, step => rack.step(songs[step >> 6], step, step * dt), progress)
  const channels = [result.getChannelData(0), result.getChannelData(1)]
  const fade = Math.round(.35 * rate)
  for (const ch of channels) for (let i = 0; i < fade; i++)ch[ch.length - 1 - i] *= i / fade
  return channels
}
export async function renderLoop(score: Score, loops = 1, rate = 48000, progress?: (fraction: number) => void) {
  const song = arrange(score), dt = stepTime(score.bpm)
  const cycle = Math.round(64 * dt * rate)
  const seam = Math.floor(.023 * rate)
  const c = new OfflineAudioContext(2, cycle * (loops + 1) + seam + 1, rate)
  const rack = new Rack(c, c.destination)
  const data = await offline(c, 64 * (loops + 1) + 1, dt, i => rack.step(song, i, i * dt), progress)
  // Keep the reverb from a complete pre-roll and splice in the start of the
  // next cycle. This removes any sample discontinuity at fractional tempos.
  return [0, 1].map(ch => {
    const raw = data.getChannelData(ch), end = cycle * (loops + 1)
    const out = raw.slice(cycle, end)
    for (let i = 0; i < seam; i++) {
      const w = .5 - .5 * Math.cos(Math.PI * i / seam)
      out[i] = out[i] * w + raw[end + i] * (1 - w)
    }
    return out
  })
}
