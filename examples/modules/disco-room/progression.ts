import { recognize, type Heard } from "./listen"
import { soundLevel } from "./voice"

// A pair of chords can be spoken without stopping the jam to enter a second
// direction. Find boundaries for the *outer* chord names; the words in the
// middle may be a pause, "then", or "for two bars, into". Both get two bars.
// Only chord labels can come back from this pass. It can never arm a mic.
export type PairReading = { names: string[]; confidence: number; detail: number[] }
// The split search tries several cuts. Reserve automatic changes for matches
// with very strong evidence on both sides; show all other pairs for review.
export const pairThreshold = .979

function bounds(input: Float32Array, rate: number) {
  const width = Math.round(.01 * rate)
  const levels: number[] = []
  for (let i = 0; i < input.length; i += width)levels.push(soundLevel(input.subarray(i, i + width)))
  const peak = Math.max(...levels)
  const sorted = levels.slice().sort((a, b) => a - b)
  const cutoff = Math.max(.0012, peak * .046, sorted[Math.floor(.13 * levels.length)] * 2.5)
  const first = levels.findIndex(l => l > cutoff)
  let end = levels.length
  while (end && levels[end - 1] < cutoff) end--
  const duration = end - first
  if (first < 0 || duration < 108 || duration > 476 || peak < .012) return null
  const cuts: { pos: number; weight: number }[] = []
  for (let i = first; i < end; i++) {
    if (levels[i] > cutoff) continue
    let j = i + 1
    while (j < end && levels[j] <= cutoff) j++
    const pos = Math.round((i + j) / 2)
    if (j - i >= 3 && pos - first > 30 && end - pos > 30) cuts.push({ pos, weight: Math.min(22, j - i) })
    i = j - 1
  }
  return { first, end, duration, width, cuts }
}
export async function recognizePair(input: Float32Array, rate: number, whole: Heard[], yieldFrame: () => Promise<boolean>): Promise<PairReading | null> {
  const top = whole[0]
  if (top.phrase === "Stop listening" && top.confidence >= .2) return null
  if (top.phrase && !top.phrase.startsWith("Chord ") && top.confidence >= .70) return null
  const edges = bounds(input, rate)
  if (!edges) return null
  const { first, end, duration, width, cuts } = edges
  // A fast pair can sound like the first root to the whole-phrase model.
  // For a plausible single chord, require strong evidence on both sides.
  const single = duration < 154 && top.phrase.startsWith("Chord ") && top.confidence > .64
  if (single && top.confidence > .94) return null
  type Match = { at: number; confidence: number; name: string }
  const options: Match[][] = [[], []]
  let best: PairReading | null = null
  for (const side of [0, 1]) {
    const targeted = duration < 235 ? .455 : duration < 294 ? .342 : .286
    const distance = (pos: number) => side === 0 ? pos - first : end - pos
    const preferred = cuts.map(({ pos, weight }) => ({ pos, rank: Math.abs(distance(pos) / duration - targeted) - weight * .012 }))
      .filter(x => distance(x.pos) >= 38 && distance(x.pos) <= Math.min(186, duration * .68))
      .sort((a, b) => a.rank - b.rank)
    const fallbacks = [targeted, .50, .355, .27, .59].map(f => ({ pos: Math.round(side === 0 ? first + f * duration : end - f * duration), rank: 1 }))
    const attempts: number[] = []
    for (const { pos } of [...preferred, ...fallbacks]) {
      if (attempts.some(x => Math.abs(x - pos) < 8) || distance(pos) < 37 || distance(pos) > 184) continue
      if (!await yieldFrame()) return null
      attempts.push(pos)
      const pad = 6
      const slice = side === 0 ? input.subarray(Math.max(0, (first - pad) * width), pos * width) : input.subarray(pos * width, (end + pad) * width)
      let reading: Heard
      try { reading = recognize(slice, rate)[0] } catch { continue }
      if (reading.phrase.startsWith("Chord ") && reading.confidence > .41) {
        options[side].push({ at: pos, confidence: reading.confidence, name: reading.phrase.slice(6) })
        if (side === 1) for (const left of options[0]) {
          const right = options[1].at(-1)!
          if (left.at > right.at + 5 || left.name === right.name) continue
          const a = left.confidence, b = right.confidence
          const confidence = Math.min(a, b) * .68 + Math.max(a, b) * .32
          if (!best || confidence > best.confidence) best = { names: [left.name, right.name], confidence, detail: [a, b] }
        }
      }
      if (attempts.length === 5 || side === 0 && reading.confidence > .915 && options[0].length && distance(pos) < duration * .52 || best && best.confidence > .94) break
    }
    if (!options[side].length) return null
  }
  if (single && best && (best.confidence < .87 || Math.min(...best.detail) < .78)) return null
  return best
}
