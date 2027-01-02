// A vocal-tract length control. Change the broad resonances of a voice while
// keeping its harmonics, phase, syllable timing and fundamental in place.
// A longer tract has lower resonances. This is an effect, not a voice model.
import { clamp } from "./score"

function spectrum(size: number) {
  const bits = Math.log2(size), half = size >> 1
  const flip = Uint16Array.from({ length: size }, (_, k) => {
    let n = 0
    for (let i = 0; i < bits; i++) {
      n = 2 * n + (k & 1);
      k >>= 1
    }
    return n
  })
  const cos = Float64Array.from({ length: half }, (_, i) => Math.cos(2 * Math.PI * i / size))
  const sin = Float64Array.from({ length: half }, (_, i) => Math.sin(2 * Math.PI * i / size))
  const re = new Float64Array(size), im = new Float64Array(size)
  function transform(inverse = false) {
    for (let i = 0; i < size; i++) {
      const j = flip[i]
      if (j <= i) continue
      const a = re[i], b = im[i]
      re[i] = re[j];
      im[i] = im[j];
      re[j] = a;
      im[j] = b
    }
    for (let width = 2; width <= size; width *= 2) {
      const span = width / 2, step = size / width
      for (let k = 0; k < span; k++) {
        const c = cos[k * step], s = inverse ? sin[k * step] : -sin[k * step]
        for (let i = k; i < size; i += width) {
          const j = i + span
          const a = c * re[j] - s * im[j], b = s * re[j] + c * im[j]
          re[j] = re[i] - a;
          im[j] = im[i] - b;
          re[i] += a;
          im[i] += b
        }
      }
    }
  }
  return { re, im, transform }
}

// Two moving averages form a triangular smoother. The resulting envelope
// follows broad vowel resonances without following each individual partial.
function smooth(x: Float64Array, y: Float64Array, radius: number) {
  let sum = 0
  for (let k = 0; k < radius; k++)sum += x[k]
  for (let k = 0; k < x.length; k++) {
    if (k + radius < x.length) sum += x[k + radius]
    if (k > radius) sum -= x[k - radius - 1]
    y[k] = Math.max(0, sum / (1 + Math.min(k, radius) + Math.min(x.length - k - 1, radius)))
  }
}

export function shiftFormants(input: Float32Array, rate: number, length: number) {
  if (length === 1) return input
  const out = new Float32Array(input.length)
  const size = 2 ** Math.round(Math.log2(.024 * rate)), hop = size >> 1
  const { re, im, transform } = spectrum(size)
  // The squares of adjacent sine windows sum to one, including at the edges.
  const win = Float64Array.from({ length: size }, (_, k) => Math.sin(Math.PI * (k + .5) / size))
  const width = rate / size, span = Math.max(2, Math.round(166 / width))
  const count = Math.min(hop + 1, Math.ceil(8300 / width))
  const power = new Float64Array(count), env = new Float64Array(count), buffer = new Float64Array(count)
  const top = Math.min(6350, rate * .37), limit = Math.floor(top / width)
  const blend = Float64Array.from({ length: limit }, (_, k) => clamp((k * width - 100) / 240, 0, 1) * clamp((top - k * width) / 1300, 0, 1))
  const gain = new Float64Array(limit)
  for (let start = -hop; start < input.length; start += hop) {
    const a = Math.max(0, -start), b = Math.min(size, input.length - start)
    re.fill(0);
    im.fill(0)
    let energy = 0
    for (let k = a; k < b; k++) {
      const y = input[start + k] * win[k]
      re[k] = y;
      energy += y * y
    }
    if (energy < 1e-12) continue
    transform()
    for (let k = 0; k < count; k++)power[k] = re[k] * re[k] + im[k] * im[k]
    smooth(power, buffer, span);
    smooth(buffer, env, span)
    // Limit the boost in quiet bands and on breaths. Normalize the changed
    // bands together so vowel movement doesn't move the level fader.
    const floor = energy * .001
    let was = 0, now = 0
    for (let k = 1; k < limit; k++) {
      const p = k * length, j = Math.floor(p)
      const dest = env[j] + (env[j + 1] - env[j]) * (p - j)
      const g = clamp(Math.sqrt((dest + floor) / (env[k] + floor)) * Math.pow(length, .6), .17, 5.6)
      gain[k] = 1 + blend[k] * (g - 1)
      was += power[k];
      now += power[k] * gain[k] ** 2
    }
    const adjust = clamp(Math.sqrt((was + floor) / (now + floor)), .6, 1.65)
    for (let k = 1; k < limit; k++) {
      const g = gain[k] * adjust
      re[k] *= g;
      im[k] *= g;
      re[size - k] *= g;
      im[size - k] *= g
    }
    transform(true)
    for (let k = a; k < b; k++)out[start + k] += re[k] * win[k] / size
  }
  let peak = 0
  for (let i = 0; i < out.length; i++)peak = Math.max(peak, Math.abs(out[i]))
  if (peak > .975) for (let i = 0; i < out.length; i++)out[i] *= .975 / peak
  return out
}
