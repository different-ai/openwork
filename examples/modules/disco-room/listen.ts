import { labels, layers, parameters } from "./intent"
import { convertRate, soundLevel } from "./voice"
import { clamp } from "./score"
import { unpack } from "./packed"

// Speech intent recognition is fully local: 48 log-Mel bands, 160 frames,
// followed by a compact quantized convolutional network. There is no dictation
// service, transcript retention or generation of audio from these weights.
const N = 512, bins = 48, frames = 160
const sin = Float64Array.from({ length: N / 2 }, (_, i) => Math.sin(-2 * Math.PI * i / N))
const cos = Float64Array.from({ length: N / 2 }, (_, i) => Math.cos(-2 * Math.PI * i / N))
const win = Float32Array.from({ length: 400 }, (_, i) => .5 - .5 * Math.cos(2 * Math.PI * i / 399))
const rev = Uint16Array.from({ length: N }, (_, i) => {
  let r = 0;
  for (let j = 0; j < 9; j++) {
    r = 2 * r + (i & 1);
    i >>= 1
  }
  return r
})
const edges = Array.from({ length: bins + 2 }, (_, i) => 700 * Math.expm1(Math.log1p(85 / 700) + (Math.log1p(7500 / 700) - Math.log1p(85 / 700)) * i / (bins + 1)))
const melWeights = Array.from({ length: bins }, (_, i) => {
  const [a, b, c] = edges.slice(i, i + 3)
  const pairs: number[][] = []
  for (let n = 0; n <= 256; n++) {
    const f = n * 16000 / N
    if (f > a && f < c) pairs.push([n, Math.min((f - a) / (b - a), (c - f) / (c - b))])
  }
  return pairs
})
function features(samples: Float32Array, rate: number) {
  const a = convertRate(samples, rate, 16000)
  if (a.length < 2000 || soundLevel(a) < .0012) throw Error("I couldn't hear a command. Try “add drums” closer to the mic.")
  const n = Math.floor((a.length - 400) / 160) + 1
  const re = new Float64Array(N), im = new Float64Array(N)
  const mel = new Float32Array(n * bins), total = new Float32Array(n)
  for (let frame = 0; frame < n; frame++) {
    re.fill(0);
    im.fill(0)
    for (let i = 0; i < 400; i++) {
      const j = 160 * frame + i
      re[rev[i]] = (a[j] - .96 * (j ? a[j - 1] : 0)) * win[i]
    }
    for (let size = 2; size <= N; size *= 2) {
      const half = size / 2, step = N / size
      for (let j = 0; j < N; j += size)for (let k = 0; k < half; k++) {
        const x = j + k, y = x + half, l = k * step
        const tr = re[y] * cos[l] - im[y] * sin[l], ti = re[y] * sin[l] + im[y] * cos[l]
        re[y] = re[x] - tr;
        im[y] = im[x] - ti;
        re[x] += tr;
        im[x] += ti
      }
    }
    for (let i = 0; i <= N / 2; i++)re[i] = re[i] * re[i] + im[i] * im[i]
    for (let f = 0; f < bins; f++) {
      let sum = 0
      for (const [idx, w] of melWeights[f]) sum += w * re[idx]
      mel[frame * bins + f] = sum;
      total[frame] += sum
    }
  }
  const sorted = total.slice().sort()
  const threshold = Math.max(sorted[n - 1] * .00065, sorted[Math.floor((n - 1) * .12)] * 1.8)
  let start = total.findIndex(v => v > threshold), end = n - 1
  while (end > 0 && total[end] <= threshold) end--
  if (start < 0 || end - start < 4) throw Error("No clear words. Say one short request, like “play” or “more swing”.")
  start = Math.max(0, start - 4);
  end = Math.min(n - 1, end + 4)
  const spec = new Float32Array(frames * bins)
  let max = -1e5
  for (let i = 0; i < frames; i++) {
    const t = start + i * (end - start) / (frames - 1), j = Math.floor(t), k = Math.min(end, j + 1), f = t - j
    for (let m = 0; m < bins; m++) {
      const value = 10 * Math.log10(Math.max(1e-10, (1 - f) * mel[j * bins + m] + f * mel[k * bins + m]))
      spec[i * bins + m] = value;
      max = Math.max(max, value)
    }
  }
  const center = new Float64Array(bins)
  let mean = 0, rms = 0
  for (let i = 0; i < spec.length; i++) {
    spec[i] = clamp(spec[i] - max, -55, 0);
    center[i % bins] += spec[i] / frames
  }
  for (let i = 0; i < spec.length; i++) {
    spec[i] -= .6 * center[i % bins];
    mean += spec[i] / spec.length
  }
  for (let i = 0; i < spec.length; i++) {
    spec[i] -= mean;
    rms += spec[i] * spec[i] / spec.length
  }
  const scale = 1 / Math.sqrt(rms + 2)
  for (let i = 0; i < spec.length; i++)spec[i] *= scale
  return spec
}
type Layer = { k: number; h: number; w: number; channels: number; out: number; b: Float32Array; weights: Float32Array }
let net: Layer[] | undefined
let loaded: Promise<void> | undefined
// The 8-bit model is stored losslessly as a Base85-encoded zlib stream, so
// the whole studio, including speech and the examples, fits in one release.
// Only the bundled numeric weights pass through this decoder, never user data.
async function loadWeights() {
  if (typeof DecompressionStream === "undefined") throw Error("Talk needs a newer browser. Type a direction instead.")
  const bytes = unpack(parameters)
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"))
  const data = new DataView(await new Response(stream).arrayBuffer())
  let pos = 0, prev = 1
  function layer([out, k, h, w]: number[]): Layer {
    const size = prev * k * k
    const b = new Float32Array(out), weights = new Float32Array(size * out), scale = new Float32Array(out)
    for (const array of [scale, b]) for (let j = 0; j < out; j++) {
      array[j] = data.getFloat32(pos, true);
      pos += 4
    }
    // Put output channels together so one input value can fan out to a
    // contiguous vector; this matters on the Electron main rendering thread.
    for (let j = 0; j < out; j++)for (let i = 0; i < size; i++)weights[i * out + j] = scale[j] * data.getInt8(pos++)
    const channels = prev;
    prev = out
    return { k, h, w, channels, out, b, weights }
  }
  const blocks = layers.map(layer);
  prev *= 2
  blocks.push(layer([labels.length, 1, 1, 1]))
  if (pos !== data.byteLength) throw Error("Couldn't load the voice controls. Try typing.")
  net = blocks
}
export function prepareRecognizer() { return loaded ??= loadWeights() }
export type Heard = { phrase: string; confidence: number }
export const isTakeRequest = (name: string) => /^(?:Record vocals|Hum )/.test(name)
// A one-shot Talk request can ask for a take but never starts one. A
// hands-free take also needs an explicit, per-session opt-in in the studio.
export function requiredConfidence(name: string, handsFree = true) {
  if (!handsFree) return .65
  if (name === "Stop listening") return .20
  if (isTakeRequest(name)) return .965
  if (name.startsWith("Chord ")) return .86
  return .74
}
export function recognize(samples: Float32Array, rate: number): Heard[] {
  const layers = net
  if (!layers) throw Error("Voice controls are still loading.")
  let x = features(samples, rate)
  let rows = frames, cols = bins
  for (const { k, h, w, channels, out, b, weights } of layers.slice(0, -1)) {
    const H = Math.ceil(rows / h), W = Math.ceil(cols / w), pad = k >> 1
    const y = new Float32Array(H * W * out)
    for (let row = 0; row < H; row++)for (let col = 0; col < W; col++) {
      const dest = (row * W + col) * out
      y.set(b, dest)
      for (let dr = 0; dr < k; dr++) {
        const r = row * h + dr - pad
        if (r < 0 || r >= rows) continue
        for (let dc = 0; dc < k; dc++) {
          const c = col * w + dc - pad
          if (c < 0 || c >= cols) continue
          const index = (r * cols + c) * channels, base = (dr * k + dc) * channels
          for (let i = 0; i < channels; i++) {
            const value = x[index + i]
            if (!value) continue
            const p = (base + i) * out
            for (let j = 0; j < out; j++)y[dest + j] += value * weights[p + j]
          }
        }
      }
      for (let j = 0; j < out; j++)if (y[dest + j] < 0) y[dest + j] = 0
    }
    rows = H;
    cols = W;
    x = y
  }
  const { b, weights, channels, out } = layers.at(-1)!
  const pool = new Float32Array(channels)
  for (let i = 0; i < x.length; i++) {
    const j = i % (channels >> 1)
    pool[j] += x[i] / (rows * cols);
    pool[j + channels / 2] = Math.max(pool[j + channels / 2], x[i])
  }
  const logits = b.slice()
  for (let j = 0; j < out; j++)for (let i = 0; i < channels; i++)logits[j] += weights[i * out + j] * pool[i]
  const peak = Math.max(...logits), prob = Array.from(logits, v => Math.exp(v - peak)), sum = prob.reduce((a, b) => a + b, 0)
  return labels.map((phrase, i) => ({ phrase, confidence: prob[i] / sum })).sort((a, b) => b.confidence - a.confidence)
}
