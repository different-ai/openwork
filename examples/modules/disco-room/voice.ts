import { type Note, type Take, type Score, type Lane, clamp, mod, chord, noteHz, stepTime } from "./score"
import { shiftFormants } from "./formants"

// Band-limited-enough for the analysis paths: anti-alias the input with an
// overlapping box filter. Original vocal samples remain at the native rate.
export function convertRate(src: Float32Array, old: number, rate: number) {
  if (old === rate) return src
  const k = old / rate, output = new Float32Array(Math.floor(src.length / k))
  for (let i = 0; i < output.length; i++) {
    const a = i * k, b = a + k
    let sum = 0
    for (let j = Math.floor(a); j < Math.ceil(b) && j < src.length; j++)sum += src[j] * (Math.min(j + 1, b) - Math.max(a, j))
    output[i] = sum / k
  }
  return output
}
export function soundLevel(a: Float32Array) {
  let p = 0
  for (let i = 0; i < a.length; i++)p += a[i] * a[i]
  return Math.sqrt(p / Math.max(1, a.length))
}
export function clean(input: Float32Array, rate: number) {
  const out = new Float32Array(input.length)
  let peak = 0, lp = 0, env = 0
  const a = 1 - Math.exp(-2 * Math.PI * 60 / rate)
  for (let i = 0; i < input.length; i++) {
    const v = Number.isFinite(input[i]) ? input[i] : 0
    lp += (v - lp) * a
    out[i] = v - lp
    peak = Math.max(peak, Math.abs(out[i]))
  }
  if (peak < .006 || soundLevel(out) < .00065) throw Error("That take was too quiet. Move closer to the mic and try again.")
  const gain = Math.min(22, .87 / peak)
  for (let i = 0; i < out.length; i++) {
    const v = out[i] * gain
    env = Math.max(Math.abs(v), env * .9994)
    const fade = Math.min(1, i / (rate * .009), (out.length - i - 1) / (rate * .018))
    out[i] = v * fade * clamp((env - .003) * 90, 0, 1)
  }
  return out
}
// YIN's cumulative mean normalized difference, then quadratic refinement.
export function fundamental(x: Float32Array, start = 0, rate = 8000) {
  const end = Math.floor(rate / 69), first = Math.max(2, Math.floor(rate / 970)), len = Math.floor(rate * .030)
  if (start < 0 || start + len + end > x.length) return 0
  let power = 0
  for (let i = 0; i < len; i++)power += x[start + i] * x[start + i]
  if (power / len < .000011) return 0
  const d = new Float32Array(end + 1)
  let running = 0, best = 1, bestValue = 1
  d[0] = 1
  for (let lag = 1; lag <= end; lag++) {
    let sum = 0
    for (let j = start; j < start + len; j++) {
      const h = x[j] - x[j + lag];
      sum += h * h
    }
    running += sum
    d[lag] = running ? sum * lag / running : 1
    if (lag >= first && d[lag] < bestValue) {
      best = lag;
      bestValue = d[lag]
    }
    if (lag > first && d[lag] > d[lag - 1] && d[lag - 1] < .15) {
      best = lag - 1;
      break
    }
  }
  if (bestValue > .32 || best >= end) return 0
  const denom = d[best - 1] - 2 * d[best] + d[best + 1]
  return rate / (best + (denom ? (d[best - 1] - d[best + 1]) / (2 * denom) : 0))
}
export type PitchFrame = { t: number; midi: number; rms: number }
export function contour(take: Take): PitchFrame[] {
  const x = convertRate(take.data, take.rate, 8000)
  const frames: PitchFrame[] = []
  let peak = 0
  for (let i = 0; i < x.length - 358; i += 80) {
    const hz = fundamental(x, i), rms = soundLevel(x.subarray(i, i + 240))
    if (rms > peak) peak = rms
    frames.push({ t: (i + 165) / 8000, midi: hz > 0 ? 69 + 12 * Math.log2(hz / 440) : 0, rms })
  }
  return frames.map((p, i) => {
    const window = frames.slice(Math.max(0, i - 2), i + 3).filter(f => f.midi && f.rms > peak * .053).map(f => f.midi).sort((a, b) => a - b)
    return { ...p, midi: window.length >= 3 ? window[window.length >> 1] : 0 }
  })
}
function nearestChord(p: number, key: string) {
  const c = chord(key), scale = c.minor ? [0, 2, 3, 5, 7, 9, 10] : /^\w[#b]?(7|9|13)$/.test(key) ? [0, 2, 4, 5, 7, 9, 10] : [0, 2, 4, 5, 7, 9, 11]
  const n = Math.round(p)
  return [n, n + 1, n - 1].filter(v => scale.includes(mod(v - c.root, 12))).sort((a, b) => Math.abs(a - p) - Math.abs(b - p))[0] ?? n
}
export function melodyFrom(take: Take, chords: string[], snap: boolean, lane: Lane = "lead"): Note[] {
  const frames = contour(take)
  const valid = frames.filter(p => p.midi)
  if (valid.length < 7) throw Error("No clear pitch yet. Try a steady hum, one note at a time, with headphones.")
  const segment = stepTime(take.bpm)
  const midi = valid.map(f => f.midi).sort((a, b) => a - b)
  const octave = clamp(Math.round(((lane === "bass" ? 40 : lane === "arp" ? 74 : 70) - midi[midi.length >> 1]) / 12), -4, 3) * 12
  const loudest = Math.max(...valid.map(f => f.rms)) || 1
  const notes: Note[] = []
  let cluster: PitchFrame[] = []
  function commit() {
    if (cluster.length < 5) return
    const tones = cluster.map(n => n.midi).sort((a, b) => a - b)
    const raw = tones[tones.length >> 1] + octave
    const start = cluster[0].t
    const duration = cluster.at(-1)!.t - start + .014
    const idx = clamp(Math.round(start / segment), 0, 63)
    const at = mod(idx + take.offset, 64)
    const pitch = clamp(snap ? nearestChord(raw, chords[Math.floor(at / 16)]) : Math.round(raw), 24, 96)
    const vel = clamp(.53 + .48 * Math.sqrt(cluster.reduce((s, n) => s + n.rms, 0) / cluster.length / loudest), .5, 1)
    const len = clamp(Math.round(duration / segment), 1, 16)
    const old = notes.at(-1)
    if (old && old.at === at) {
      if (old.len >= len) return
      notes.pop()
    }
    notes.push({ at, midi: pitch, len, vel })
  }
  for (const f of frames) {
    if (!f.midi) {
      if (cluster.length && f.t - cluster.at(-1)!.t > .055) {
        commit();
        cluster = []
      }
      continue
    }
    if (cluster.length) {
      const key = cluster.reduce((a, b) => a + b.midi, 0) / cluster.length
      if (Math.abs(key - f.midi) > .83 && cluster.length >= 4) {
        commit();
        cluster = []
      }
    }
    cluster.push(f)
  }
  commit()
  if (!notes.length) throw Error("Hold the notes a little longer so the instrument can follow.")
  notes.sort((a, b) => a.at - b.at)
  return notes.map((n, i) => ({ ...n, len: Math.min(n.len, (notes[i + 1]?.at ?? 64) - n.at) }))
}

// Period-synchronous overlap-add. Place a grain on each output pitch mark,
// keeping its original waveform and duration. Unvoiced intervals stay dry.
function correct(take: Take, chords: string[]) {
  const { rate, data } = take
  const frames = contour(take), out = new Float32Array(data.length), norm = new Float32Array(data.length)
  let target = 0, source = 0, last = 0, correction = 1
  while (target < data.length) {
    const frame = frames[Math.round((target / rate - .02) * 100)]
    if (!frame?.midi) {
      target += Math.round(rate * .005);
      source = target;
      last = 0;
      continue
    }
    const bars = mod(Math.floor((target / rate / stepTime(take.bpm) + take.offset) / 16), 4)
    const period = rate / noteHz(frame.midi)
    if (!last || Math.abs(last - period) > period * .3) {
      source = target;
      correction = 1
    }
    last = period
    const pitch = nearestChord(frame.midi, chords[bars])
    correction += .35 * (2 ** ((frame.midi - pitch) * .90 / 12) - correction)
    while (source < target - period * .5) source += period
    const a = Math.round(source), b = Math.round(target)
    for (let j = -Math.floor(period); j <= Math.floor(period); j++) {
      if (a + j < 0 || a + j >= data.length || b + j < 0 || b + j >= out.length) continue
      const g = .5 + .5 * Math.cos(Math.PI * j / period)
      out[b + j] += g * data[a + j];
      norm[b + j] += g
    }
    target += period * correction
  }
  for (let i = 0; i < out.length; i++) {
    const wet = clamp(norm[i], 0, 1) * .92
    out[i] = data[i] * (1 - wet) + out[i] / Math.max(.001, norm[i]) * wet
  }
  return out
}
// A 16-band channel vocoder, envelope followers on a pair of matched
// band-pass filters. The carrier is driven by this loop's actual chord notes.
function robot(take: Take, chords: string[]) {
  const { rate, data } = take
  const notes = chords.map(c => chord(c).tones.map(midi => noteHz(midi - 12) / rate))
  const carrier = new Float32Array(data.length), out = new Float32Array(data.length)
  const phase = [.15, .47, .3, .93, .72]
  for (let i = 0; i < data.length; i++) {
    const bar = mod(Math.floor((i / rate / stepTime(take.bpm) + take.offset) / 16), 4)
    let value = 0
    for (let j = 0; j < notes[bar].length; j++) {
      phase[j] = (phase[j] + notes[bar][j] * (1 + .0017 * j)) % 1
      value += phase[j] * 2 - 1
    }
    carrier[i] = value * .34
  }
  for (let b = 0; b < 16; b++) {
    const freq = 135 * (Math.min(6600, rate * .44) / 135) ** (b / 15)
    const w = 2 * Math.PI * freq / rate, alpha = Math.sin(w) / (2 * 3.4)
    const g = alpha / (1 + alpha), p = 2 * Math.cos(w) / (1 + alpha), q = -(1 - alpha) / (1 + alpha)
    let a1 = 0, a2 = 0, b1 = 0, b2 = 0, env = 0
    const rise = 1 - Math.exp(-1 / (rate * .004)), fall = 1 - Math.exp(-1 / (rate * .036))
    for (let i = 2; i < data.length; i++) {
      const a = g * (data[i] - data[i - 2]) + p * a1 + q * a2
      const c = g * (carrier[i] - carrier[i - 2]) + p * b1 + q * b2
      a2 = a1;
      a1 = a;
      b2 = b1;
      b1 = c
      env += (Math.abs(a) - env) * (Math.abs(a) > env ? rise : fall)
      out[i] += c * env * (b > 8 ? 1.8 : 1)
    }
  }
  let max = .001
  for (const n of out) max = Math.max(max, Math.abs(n))
  for (let i = 0; i < out.length; i++)out[i] = .16 * data[i] + .78 * out[i] / max
  return out
}
// WSOLA: move along the recorded waveform at the new tempo, finding the
// nearest matching wavefront for each splice. This keeps the singer in tune.
export function stretch(input: Float32Array, rate: number, speed: number): Float32Array {
  if (speed === 1) return input
  const length = Math.max(1, Math.round(input.length / speed))
  const output = new Float32Array(length)
  const hop = Math.round(rate * .021), margin = Math.round(rate * .009)
  const w = Float32Array.from({ length: hop }, (_, i) => .5 - .5 * Math.cos(Math.PI * i / hop))
  const stride = Math.max(2, Math.floor(rate / 4000))
  for (let dst = 0; dst < length; dst += hop) {
    const target = Math.round(dst * speed)
    let best = -2, src = target
    if (dst > 0 && dst + hop < length && target + hop < input.length) {
      const left = Math.max(0, target - margin)
      const right = Math.min(input.length - hop - 1, target + margin)
      const scan = (lo: number, hi: number, step: number) => {
        for (let off = lo; off <= hi; off += step) {
          let cross = 0, power = .00004
          for (let j = 0; j < hop; j += stride) {
            const a = output[dst + j], b = input[off + j]
            cross += a * b;
            power += a * a + b * b
          }
          const score = 2 * cross / power - .045 * Math.abs(off - target) / margin
          if (score > best) {
            best = score;
            src = off
          }
        }
      }
      const coarse = Math.max(2, Math.floor(stride * .66))
      scan(left, right, coarse)
      scan(Math.max(left, src - coarse), Math.min(right, src + coarse), 1)
    }
    const n = Math.min(2 * hop, length - dst)
    for (let j = 0; j < n; j++) {
      const sample = input[src + j] || 0
      if (j >= hop || dst === 0) output[dst + j] = sample
      else output[dst + j] += (sample - output[dst + j]) * w[j]
    }
  }
  const fade = Math.min(length, Math.ceil(.008 * rate))
  for (let i = 0; i < fade; i++)output[length - i - 1] *= i / fade
  return output
}
const byTake = new WeakMap<Take, Map<string, Float32Array>>()
const tuned = new WeakMap<Take, { key: string; data: Float32Array }>()
const formants = new WeakMap<Float32Array, { length: number; data: Float32Array }>()
export function processVoice(score: Score): Float32Array | null {
  const t = score.take
  if (!t) return null
  if (score.vocal === "Dry" && t.bpm === score.bpm && score.throat === 1) return t.data
  const tune = score.vocal.includes("Tune"), vocode = score.vocal.includes("Vocoder")
  const harmony = score.chords.join("/")
  const key = score.vocal + ":" + score.bpm + ":" + score.throat + ":" + (tune || vocode ? harmony : "")
  let cache = byTake.get(t)
  if (!cache) {
    cache = new Map();
    byTake.set(t, cache)
  }
  const saved = cache.get(key)
  if (saved) return saved
  let out = t.data
  if (tune) {
    const previous = tuned.get(t)
    if (previous?.key === harmony) out = previous.data
    else {
      out = correct(t, score.chords);
      tuned.set(t, { key: harmony, data: out })
    }
  }
  if (score.throat !== 1) {
    const prior = formants.get(out)
    if (prior?.length === score.throat) out = prior.data
    else {
      const source = out
      out = shiftFormants(source, t.rate, score.throat)
      formants.set(source, { length: score.throat, data: out })
    }
  }
  if (vocode) out = robot({ ...t, data: out }, score.chords)
  if (score.vocal.includes("Double")) {
    const input = out
    out = new Float32Array(t.data.length)
    for (let i = 0; i < out.length; i++) {
      const offset = t.rate * (.022 + .0045 * Math.sin(2 * Math.PI * .83 * i / t.rate)), a = Math.floor(i - offset)
      const frac = i - offset - a
      out[i] = .84 * input[i] + (a < 0 ? 0 : .51 * (input[a] + frac * (input[a + 1] - input[a])))
    }
  }
  out = stretch(out, t.rate, score.bpm / t.bpm)
  if (cache.size >= 3) cache.delete(cache.keys().next().value!)
  cache.set(key, out)
  return out
}
