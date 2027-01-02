import { soundLevel } from "./voice"

// Voice activity detection for a foreground, user-initiated mic session.
// Keep only a small look-behind, the current phrase, and no earlier audio.
export class PhraseGate {
  private roll: Float32Array[] = []
  private active: Float32Array[] = []
  private energy: number[] = []
  private voiced = 0
  private quiet = 0
  private ticks = 0
  private floor = 0.0022
  private background = 0
  private peak = 0
  private playback = false
  private calibrate = 0
  private above = 0
  private rate: number
  constructor(rate: number) {
    this.rate = rate
  }
  get speaking() {
    return this.active.length > 0
  }
  reset() {
    this.active = []
    this.roll = []
    this.voiced = 0
    this.quiet = 0
    this.above = 0
    this.peak = 0
  }
  private measure() {
    const ordered = this.energy.slice().sort((a, b) => a - b)
    this.floor = Math.max(0.0005, Math.min(0.06, ordered[Math.floor(ordered.length * 0.24)]))
    this.background = Math.min(0.06, this.floor * 3, ordered[Math.floor(ordered.length * 0.8)])
  }
  feed(samples: Float32Array, playing = false) {
    const rms = soundLevel(samples)
    const sec = samples.length / this.rate
    // We know when the transport starts. Measure speaker leakage then, so
    // the beginning of a quiet spoken request isn't mistaken for music.
    if (this.playback !== playing) {
      this.playback = playing
      this.energy = []
      this.floor = 0.0013
      this.background = 0
      this.ticks = 0
      this.calibrate = playing && !this.speaking ? 0.27 : 0
    }
    const learning = this.calibrate > 0
    if (learning) this.calibrate -= sec
    // A kick or a loud hat leaking from the speakers can otherwise reset the
    // end-of-phrase timer every beat. Learn the upper part of the room noise
    // as well as its floor and compare it with the recent speaking level.
    const threshold = this.speaking
      ? Math.max(0.003, this.floor * 2.6, this.background * 1.86, this.peak * 0.046)
      : Math.max(0.0042, this.floor * 3.35, this.background * 2.15)
    const above = rms > threshold
    if (learning || !above) {
      this.energy.push(rms)
      if (this.energy.length > Math.ceil(2.6 / sec)) this.energy.shift()
      if (++this.ticks % 6 === 0 && this.energy.length >= 6) this.measure()
    }
    if (!this.speaking) {
      this.roll.push(samples.slice())
      while (this.roll.length > Math.ceil(0.215 / sec)) this.roll.shift()
      if (learning) return null
      this.above = above ? this.above + sec : Math.max(0, this.above - sec * 1.4)
      if (this.above >= 0.048) {
        this.active = this.roll
        this.roll = []
        this.voiced = this.above
        this.above = 0
        this.peak = rms
      }
      return null
    }
    this.active.push(samples.slice())
    this.peak = Math.max(rms, this.peak * 0.995)
    this.quiet = above ? 0 : this.quiet + sec
    if (above) this.voiced += sec
    if (this.quiet < 0.475 && this.active.length * sec < 4.8) return null
    const ok = this.voiced >= 0.083 && this.active.length * sec < 4.8
    const parts =
      this.background > 0.004 ? this.active.slice(0, -Math.max(1, Math.floor(0.335 / sec))) : this.active
    this.reset()
    if (!ok) return null
    const joined = new Float32Array(parts.reduce((n, p) => n + p.length, 0))
    let pos = 0
    for (const p of parts) {
      joined.set(p, pos)
      pos += p.length
    }
    return joined
  }
}
