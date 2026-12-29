import { mix, rate } from "./pcm.mjs"

function shift(samples, semitones) {
  if (!semitones) return samples
  const speed = 2 ** (semitones / 12)
  const output = new Float32Array(Math.floor(samples.length / speed))
  for (let i = 0; i < output.length; i++) {
    const x = i * speed
    const a = Math.floor(x)
    output[i] = samples[a] + (x - a) * ((samples[a + 1] ?? 0) - samples[a])
  }
  return output
}

function vocode(samples) {
  const output = new Float32Array(samples.length)
  const carrier = Float32Array.from({ length: samples.length }, (_, i) => 2 * ((i * 110 / rate) % 1) - 1)
  for (const frequency of [140, 230, 380, 620, 990, 1550, 2500, 4000, 6400]) {
    const w = 2 * Math.PI * frequency / rate
    const alpha = Math.sin(w) / 4
    const c = alpha / (1 + alpha)
    const a = 2 * Math.cos(w) / (1 + alpha)
    const b = (1 - alpha) / (1 + alpha)
    let v1 = 0, v2 = 0, s1 = 0, s2 = 0, envelope = 0
    for (let i = 0; i < samples.length; i++) {
      const voice = c * (samples[i] - (samples[i - 2] ?? 0)) + a * v1 - b * v2
      const synth = c * (carrier[i] - (carrier[i - 2] ?? 0)) + a * s1 - b * s2
      v2 = v1
      v1 = voice
      s2 = s1
      s1 = synth
      envelope += (Math.abs(voice) - envelope) * (Math.abs(voice) > envelope ? .009 : .0007)
      output[i] += synth * envelope * 5
    }
  }
  return output
}

export function processMix(tracks) {
  return mix(tracks.map(({ audio, gain, semitones, vocoder }) => {
    if (!audio) return { gain }
    const shifted = shift(audio, semitones)
    return { gain, audio: vocoder ? vocode(shifted) : shifted }
  }))
}
