import { type Take, stepTime, noteHz } from "./score"
import { clean, melodyFrom } from "./voice"
import { verse } from "./verse"
import { speakers, timings } from "./speakers"
import { unpack } from "./packed"

// An offline demonstration needs no microphone, chat, permission or download.
// Its two voices go through the same pitch detector and vocal mixer as a take.
export const lyrics = ["Two cups on the counter", "Shoes at the door", "My shadow spins a little", "Faster than before"]
const bpm = 116
const rate = 16000
const tick = stepTime(bpm)
const examples = new WeakMap<BaseAudioContext, Promise<DemoInputs>>()
export type DemoInputs = { hum: Take; vocal: Take; lead: ReturnType<typeof melodyFrom>; guides: Guide[] }
export type Guide = { bar: number; step: number; who: string; offset: number; duration: number; audio: AudioBuffer }

// These lines are a scripted demonstration. They have their own level and
// never enter the recognizer, the editable score, a vocal take or saved MIDI.
async function dialogue(ctx: BaseAudioContext): Promise<Guide[]> {
  const samples = unpack(speakers)
  const audio = await ctx.decodeAudioData(samples.buffer)
  if (audio.numberOfChannels !== 1 || audio.duration > 20) throw Error("Example speech unavailable.")
  return timings.map(([bar, step, who, offset, duration]) => ({ bar, step, who: who ? "B" : "A", offset, duration, audio }))
}

// A hummed contour an octave below the synth. Add a little drift, vibrato
// and a rising attack to each note, then infer the lead from the waveform.
export function makeHum(): Take {
  const data = new Float32Array(Math.round(rate * tick * 64))
  const phrase = [
    [0, 48, 2.3], [3, 52, 2.1], [6, 55, 3.1], [11, 52, 3.2],
    [16, 57, 4.9], [22, 55, 1.8], [25, 52, 1.7], [28, 48, 2.5],
    [32, 47, 2.1], [35, 50, 2.1], [38, 54, 4.9], [44, 52, 2.6],
    [48, 50, 3.1], [53, 47, 2.3], [56, 45, 1.8], [59, 43, 3.3],
  ]
  const sin = Math.sin, tau = 2 * Math.PI
  for (const [at, midi, length] of phrase) {
    let phase = 0
    const start = Math.round(at * tick * rate)
    const n = Math.round(length * tick * rate)
    for (let i = 0; i < n; i++) {
      const t = i / rate
      phase += tau * noteHz(midi + .115 * sin(tau * 5.1 * t) - .48 * Math.exp(-38 * t) + .04 * sin(at * 1.12)) / rate
      const body = sin(phase) + .42 * sin(phase * 2) + .23 * sin(phase * 3) + .044 * sin(phase * 5) + .025 * sin(phase * 7)
      const env = Math.min(1, t / .027, (n - 1 - i) / (.046 * rate)) * (.44 + .024 * Math.cos(t * 31))
      data[start + i] = body * env
    }
  }
  return { data: clean(data, rate), rate, bpm, offset: 0, example: "hum" }
}
export function example(ctx: BaseAudioContext) {
  const existing = examples.get(ctx)
  if (existing) return existing
  const input = unpack(verse)
  const ready = Promise.all([ctx.decodeAudioData(input.buffer), dialogue(ctx).catch(() => [])]).then(([audio, guides]) => {
    const length = Math.round(64 * tick * audio.sampleRate)
    if (audio.numberOfChannels !== 1 || Math.abs(audio.length - length) > .08 * audio.sampleRate) throw Error("Example audio unavailable.")
    const data = clean(audio.getChannelData(0).subarray(0, length), audio.sampleRate)
    const vocal: Take = { data, rate: audio.sampleRate, bpm, offset: 0, example: "vocal" }
    const hum = makeHum()
    const lead = melodyFrom(hum, ["Am7", "Am7", "Gmaj7", "Gmaj7"], true)
    return { hum, vocal, lead, guides }
  })
  examples.set(ctx, ready)
  return ready
}
