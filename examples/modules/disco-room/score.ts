// One source of truth for the sound, projection, editor and MIDI writer.
export const IDS = ["kick", "clap", "hats", "tamb", "bass", "keys", "arp", "lead", "voice"] as const
export type Id = typeof IDS[number]
export const KIT: Id[] = ["kick", "clap", "hats", "tamb"]
export const NAMES: Record<Id, string> = {
  kick: "Kick", clap: "Clap", hats: "Hi-hats", tamb: "Tambourine", bass: "Bass",
  keys: "Chords", arp: "Arp", lead: "Lead", voice: "Vocal",
}
export const COLORS: Record<Id, string> = {
  kick: "#ff9265", clap: "#ffad82", hats: "#fed766", tamb: "#ffe69a", bass: "#64e6db",
  keys: "#c0aaff", arp: "#b0d6ff", lead: "#ff98c9", voice: "#fcf4df",
}
export const STYLES = ["Disco", "Funk", "House", "Synthwave", "Lo-fi", "Ambient"] as const
export const KEYS = ["Rhodes", "Organ", "Strings", "Pluck"] as const
export const BASES = ["Finger", "Synth", "Sub"] as const
export const LEADS = ["Silk", "Brass", "Flute", "Bell"] as const
export const LAYERS = ["Tune", "Double", "Vocoder"] as const
export const FX = ["Dry", "Double", "Tune", "Vocoder", "Tune + Double", "Tune + Vocoder", "Double + Vocoder", "Tune + Double + Vocoder"] as const
export const SCENES = ["Bloom", "Lagoon", "Ember", "Dusk", "Orchid"] as const
export const ARPS = ["Up", "Down", "Bounce", "Scatter"] as const
export const BASS_LINES = ["Groove", "Bounce", "Walk", "Octaves"] as const
export type Style = typeof STYLES[number]
export type VocalFX = typeof FX[number]
export type Chord = { name: string; root: number; tones: number[]; minor: boolean }
export type Note = { at: number; len: number; midi: number; vel: number }
export type Lane = "bass" | "arp" | "lead"
export type Patch = { attack: number; length: number; tone: number; width: number }
export type Take = { data: Float32Array; rate: number; bpm: number; offset: number; example?: "hum" | "vocal" }
export type Part = { on: boolean; gain: number; grid: string; pan: number; reverb: number; delay: number }
export type Score = {
  bpm: number; style: Style; room: number; tone: number; swing: number; volume: number; scene: typeof SCENES[number]
  keys: typeof KEYS[number]; bass: typeof BASES[number]; lead: typeof LEADS[number]; arp: typeof ARPS[number]; bassLine: typeof BASS_LINES[number]
  chords: string[]; parts: Record<Id, Part>; melody: Note[]; variation: number; vocal: VocalFX; throat: number; take: Take | null
  pitches: Record<"bass" | "arp", Note[]>
  register: Record<"bass" | "keys" | "arp", number>
  shape: Record<Lane | "keys", Patch>
}
export type Hit = { id: Id; midi: number; len: number; vel: number; at: number }
export type Song = { score: Score; steps: Hit[][]; chords: Chord[] }
export const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x))
export const mod = (n: number, b: number) => ((n % b) + b) % b
export const within = (value: number, lo: number, hi: number) => Number.isFinite(value) && value >= lo && value <= hi
export const semis = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"]
export const noteName = (n: number) => semis[mod(n, 12)] + (Math.floor(n / 12) - 1)
export const noteHz = (n: number) => 440 * 2 ** ((n - 69) / 12)
export const stepTime = (bpm: number) => 15 / bpm
export const swingDelay = (s: Score, i: number) => (i % 2 ? s.swing * .58 : 0) * stepTime(s.bpm)
const roots: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }
const intervals: Record<string, number[]> = {
  "": [0, 4, 7], m: [0, 3, 7], maj7: [0, 4, 7, 11], m7: [0, 3, 7, 10], "7": [0, 4, 7, 10], maj9: [0, 4, 7, 11, 14],
  m9: [0, 3, 7, 10, 14], "9": [0, 4, 7, 10, 14], "6": [0, 4, 7, 9], m6: [0, 3, 7, 9], add9: [0, 4, 7, 14],
  "13": [0, 4, 10, 14, 21], sus2: [0, 2, 7], sus4: [0, 5, 7], dim: [0, 3, 6], dim7: [0, 3, 6, 9], m7b5: [0, 3, 6, 10], aug: [0, 4, 8],
  "11": [0, 4, 7, 10, 17], m11: [0, 3, 7, 10, 17], "7sus4": [0, 5, 7, 10], m13: [0, 3, 10, 14, 21],
  maj13: [0, 4, 11, 14, 21], madd9: [0, 3, 7, 14], "7b5": [0, 4, 6, 10], "5": [0, 7],
}
export function chord(value: string): Chord {
  const name = value.trim().replace(/♭/g, "b").replace(/♯/g, "#")
  const match = /^([a-gA-G])([#b]?)([a-z0-9]*)$/i.exec(name)
  if (!match) throw Error(`Unknown chord “${value.slice(0, 20)}”. Try Cm7 or Fmaj9.`)
  const accidental = match[2].toLowerCase()
  const root = mod(roots[match[1].toUpperCase()] + (accidental === "#" ? 1 : accidental === "b" ? -1 : 0), 12)
  const q = match[3].replace(/^M(?=\d)/, "maj").toLowerCase().replace(/^major/, "maj").replace(/^min(or)?/, "m").replace(/^maj$/, "")
  if (!Object.hasOwn(intervals, q)) throw Error(`Unknown chord quality “${q.slice(0, 16)}”.`)
  // Fold upper extensions into a compact, playable voicing while the bass carries the root.
  const tones = intervals[q].map((n, k) => {
    let pitch = 48 + root + n
    while (pitch > 76) pitch -= 12
    if (k === 0 && pitch < 55) pitch += 12
    return pitch
  }).sort((a, b) => a - b)
  return { name: match[1].toUpperCase() + accidental + q, root, tones, minor: intervals[q][1] === 3 }
}
export function transpose(name: string, n: number) {
  const c = chord(name)
  return semis[mod(c.root + n, 12)] + c.name.replace(/^[A-G][#b]?/, "")
}

export const banks: Record<Style, { bpm: number; keys: Score["keys"]; bass: Score["bass"]; lead: Score["lead"]; swing: number; chords: string[]; grids: string[]; room: number; tone: number }> = {
  Disco: {
    bpm: 116, keys: "Rhodes", bass: "Finger", lead: "Silk", swing: .13, room: .26, tone: .68,
    chords: ["Gm9", "C13", "Fmaj9", "D7"],
    grids: ["X...X...X...X...", "....X.......X...", "..Xx..X...Xx..X.", "..x.x.x...x.x.xx", "X..x..X.X.x..X.x", "X..x..X...x..X..", "..x.x..x..x..x.x"]
  },
  Funk: {
    bpm: 104, keys: "Pluck", bass: "Finger", lead: "Brass", swing: .32, room: .19, tone: .63,
    chords: ["Em9", "A13", "Em9", "B7"],
    grids: ["X..x...xX..x....", "....X..x....X..x", "X.xX..x.X.xx..Xx", "..x...x...x..x..", "X.x..x.X..xX..x.", "..X..x...X...x.x", "..x...x..x...x.."]
  },
  House: {
    bpm: 124, keys: "Organ", bass: "Synth", lead: "Silk", swing: .08, room: .30, tone: .78,
    chords: ["Bbm7", "Abmaj7", "Gbmaj7", "Fm7"],
    grids: ["X...X...X...X...", "....X.......X...", "x.X.x.X.x.X.x.X.", "..x...x..x....xx", "..X...X...X..xX.", "..X...x.X..x..X.", "X.x.x.X.x.X.x.X."]
  },
  Synthwave: {
    bpm: 108, keys: "Strings", bass: "Synth", lead: "Brass", swing: 0, room: .39, tone: .66,
    chords: ["C#m7", "B", "Amaj7", "G#m7"],
    grids: ["X...X...X...X...", "....X.......X..x", "X.x.X.x.X.x.X.xx", "..x.x.x...x.x.x.", "X.x.X.x.X.x.X.x.", "X.......x.......", "X.x.x.x.X.x.x.x."]
  },
  "Lo-fi": {
    bpm: 82, keys: "Rhodes", bass: "Sub", lead: "Flute", swing: .42, room: .42, tone: .29,
    chords: ["Ebmaj9", "Cm9", "Fm7", "Bb13"],
    grids: ["X.....x..X.x....", "....X.......X...", "..x.x.xx..x.x..x", "..x.......x.....", "X..x...x.X....x.", "X.....x...X.....", "..x....x..x....x"]
  },
  Ambient: {
    bpm: 76, keys: "Strings", bass: "Sub", lead: "Bell", swing: .05, room: .72, tone: .42,
    chords: ["Dmaj9", "F#m7", "Aadd9", "E6"],
    grids: ["X.......x.......", "............x...", "..x.......x.....", "......x.......x.", "X.......x.......", "X...............", "X...x.....x...x."]
  },
}
export const progressions = [["Gm9", "C13", "Fmaj9", "D7"], ["Am9", "D9", "Gmaj7", "E7"], ["Cm7", "Fm9", "Abmaj7", "G7"], ["Dbmaj7", "Fm7", "Gbmaj9", "Ab13"], ["Bbm9", "Eb13", "Abmaj7", "F7"]]
export function motif(chords: string[], variation = 0): Note[] {
  const choices = [
    [[2, 3, 1], [6, 0, 2], [9, 2, 3], [14, 1, 1]],
    [[0, 1, 2], [3, 3, 2], [7, 2, 1], [10, 1, 4]],
    [[1, 2, 2], [5, 3, 3], [10, 0, 1], [12, 1, 2], [15, 2, 1]],
    [[0, 2, 5], [7, 1, 2], [11, 0, 3]],
  ]
  return chords.flatMap((n, b) => {
    const tones = chord(n).tones
    return choices[mod(b + variation, 4)].map(([x, d, len], j) => {
      const raw = tones[mod(d + variation, tones.length)]
      const midi = raw + (raw < 65 ? 12 : 0) + (j === 1 && b === 2 ? 12 : 0)
      return { at: b * 16 + x, len, midi, vel: j % 2 ? .76 : .94 }
    })
  })
}
export const defaultPatch = (): Patch => ({ attack: .25, length: .5, tone: .5, width: .5 })
export function channelDefaults(id: Id) {
  const i = IDS.indexOf(id)
  return {
    pan: [0, .035, .34, -.43, 0, -.18, .31, -.04, 0][i],
    reverb: [.035, .26, .17, .24, .038, .36, .37, .38, .36][i],
    delay: id === "arp" || id === "lead" || id === "voice" ? .38 : 0
  }
}
export function factory(style: Style = "Disco"): Score {
  const { grids, chords, ...common } = banks[style]
  const parts = {} as Record<Id, Part>
  IDS.forEach((id, i) => {
    const on = style === "Ambient" ? ["keys", "arp", "lead", "bass"].includes(id) : !["voice", "lead"].includes(id)
    parts[id] = { on, gain: [.86, .70, .57, .49, .82, .70, .56, .66, .84][i], grid: grids[i]?.repeat(4) ?? ".".repeat(64), ...channelDefaults(id) }
  })
  return {
    ...common, style, parts, scene: "Bloom", vocal: "Dry", throat: 1, arp: "Bounce", bassLine: "Groove", chords: chords.slice(), variation: 0, volume: .72, take: null, melody: motif(chords),
    pitches: { bass: [], arp: [] }, register: { bass: 0, keys: 0, arp: 0 }, shape: { bass: defaultPatch(), keys: defaultPatch(), arp: defaultPatch(), lead: defaultPatch() }
  }
}
const cloneNotes = (notes: Note[]) => notes.map(n => ({ ...n }))
export function copyScore(s: Score): Score {
  return {
    ...s, parts: Object.fromEntries(IDS.map(id => [id, { ...s.parts[id] }])) as Record<Id, Part>, chords: [...s.chords], melody: cloneNotes(s.melody),
    pitches: { bass: cloneNotes(s.pitches.bass), arp: cloneNotes(s.pitches.arp) }, register: { ...s.register },
    shape: { bass: { ...s.shape.bass }, keys: { ...s.shape.keys }, arp: { ...s.shape.arp }, lead: { ...s.shape.lead } }
  }
}
export function reharmonize(s: Score, names: string[]) {
  // Saved note tuples and newly generated notes have different property order.
  // Revoice only the untouched automatic lead; preserve hand edits and hums.
  const generated = motif(s.chords, s.variation)
  const isAuto = generated.length === s.melody.length && generated.every((a, i) => {
    const b = s.melody[i]
    return a.at === b.at && a.midi === b.midi && a.len === b.len && a.vel === b.vel
  })
  s.chords = names.slice()
  if (isAuto) s.melody = motif(s.chords, s.variation)
  partOn(s, "keys", true)
}
export function setNotes(s: Score, id: Lane, notes: Note[]) {
  if (id === "lead") s.melody = notes
  else {
    s.pitches[id] = notes
    const grid = Array(64).fill(".")
    for (const n of notes) grid[n.at] = n.vel > .8 ? "X" : "x"
    s.parts[id].grid = grid.join("")
  }
  s.parts[id].on = notes.length > 0
  if (notes.length && !s.parts[id].gain) s.parts[id].gain = .68
}
export function partOn(s: Score, id: Id, on: boolean) {
  if (on && id === "voice" && !s.take) throw Error("Sing a take or load a vocal file first.")
  s.parts[id].on = on
  if (on && !s.parts[id].gain) s.parts[id].gain = .68
  if (on && id === "lead" && !s.melody.length) s.melody = motif(s.chords, s.variation)
}
export function vocalLayer(s: Score, mode: typeof LAYERS[number] | "Dry", enable = true) {
  if (mode === "Dry") {
    s.vocal = "Dry";
    s.throat = 1
  }
  else s.vocal = (LAYERS.filter(k => k === mode ? enable : s.vocal.includes(k)).join(" + ") || "Dry") as VocalFX
  partOn(s, "voice", true)
}
// Automatic notes follow the current chord, even after a register shift.
// Explicit MIDI edits are absolute, including any notes added by humming.
export function shiftLane(s: Score, id: Lane | "keys", amount: number) {
  if (id !== "lead") {
    const next = s.register[id] + amount
    if (!within(next, -24, 24)) throw Error("Stay within two octaves of the original instrument.")
    s.register[id] = next
  }
  const notes = id === "lead" ? s.melody : id === "keys" ? [] : s.pitches[id]
  for (const n of notes) n.midi = clamp(n.midi + amount, 24, 96)
}
export function isolate(s: Score, ids: Id[]) {
  if (ids.includes("voice") && !s.take) throw Error("Sing a take or load a vocal file first.")
  for (const id of IDS) partOn(s, id, ids.includes(id))
}
export function band(s: Score) {
  for (const id of IDS) if (id !== "voice" || s.take) partOn(s, id, true)
}
export function changeStyle(s: Score, style: Style, keep = true) {
  const fresh = factory(style)
  for (const id of IDS) {
    if (keep) {
      fresh.parts[id] = { ...s.parts[id], grid: fresh.parts[id].grid }
      if ((id === "bass" || id === "arp") && s.pitches[id].length) fresh.parts[id].grid = s.parts[id].grid
    }
  }
  Object.assign(s, { ...fresh, take: s.take, volume: s.volume, scene: s.scene, vocal: s.vocal, throat: s.throat, ...(keep ? { chords: s.chords, melody: s.melody, variation: s.variation, pitches: s.pitches, register: s.register, shape: s.shape } : {}) })
}
export function remix(s: Score) {
  s.variation = mod(s.variation + 1, 12)
  s.chords = [...progressions[s.variation % progressions.length]]
  s.melody = motif(s.chords, s.variation)
  s.arp = ARPS[s.variation % 4]
  for (const id of ["bass", "keys", "arp", "hats"] as const) {
    if ((id === "bass" || id === "arp") && s.pitches[id].length) continue
    const p = s.parts[id]
    p.grid = p.grid.match(/.{16}/g)!.map((g, b) => {
      const shift = (s.variation + b + (id === "arp" ? 2 : 0)) % 3
      return g.slice(shift) + g.slice(0, shift)
    }).join("")
  }
}
// Keep chord-relative figures symbolic, so a new progression immediately
// retunes them. A hummed line or an individual piano-roll edit takes priority.
export function bassFigure(s: Score, kind: Score["bassLine"]) {
  const pattern = { Groove: banks[s.style].grids[4], Bounce: "X..x..X.x..X..x.", Walk: "X...X...X...X...", Octaves: "X.x.X.x.X.x.X.x." }
  s.bassLine = kind
  s.parts.bass.grid = pattern[kind].repeat(4)
  s.pitches.bass = []
  partOn(s, "bass", true)
}
export function setBeat(s: Score, id: Id, at: number, accent = false) {
  const part = s.parts[id]
  if (id === "lead") {
    const i = s.melody.findIndex(n => n.at === at)
    if (i >= 0) {
      if (accent) s.melody[i].vel = s.melody[i].vel > .82 ? .65 : 1
      else s.melody.splice(i, 1)
    } else {
      const tones = chord(s.chords[at >> 4]).tones
      s.melody.push({ at, len: 2, midi: tones[(at >> 1) % tones.length] + 12, vel: .9 })
      s.melody.sort((a, b) => a.at - b.at)
    }
  } else {
    const ch = part.grid[at]
    const next = accent ? (ch === "x" ? "X" : "x") : ch === "." ? "X" : "."
    part.grid = part.grid.slice(0, at) + next + part.grid.slice(at + 1)
    if (id === "arp" || id === "bass") {
      const n = s.pitches[id].find(n => n.at === at)
      if (n && next === ".") s.pitches[id] = s.pitches[id].filter(n => n.at !== at)
      else if (n) n.vel = next === "X" ? 1 : .65
    }
  }
  if (!part.gain) part.gain = .68
  part.on = true
}
export function arrange(score: Score): Song {
  const chords = score.chords.map(chord), steps: Hit[][] = Array.from({ length: 64 }, () => [])
  const { parts, variation, style } = score
  const add = (at: number, id: Id, midi: number, len: number, vel: number) => steps[at].push({ at, id, midi, len, vel })
  for (let b = 0; b < 4; b++) {
    const c = chords[b], next = chords[(b + 1) % 4]
    let nArp = 0
    for (let i = 0; i < 16; i++) {
      const at = b * 16 + i
      for (const id of IDS.slice(0, 7)) {
        const ch = parts[id].grid[at]
        if (ch === ".") continue
        const vel = (ch === "X" ? 1 : .65) * (.97 + .03 * Math.sin(at * 7.3 + id.length))
        if (id === "bass" || id === "arp") {
          const n = score.pitches[id].find(n => n.at === at)
          if (n) {
            add(at, id, n.midi, n.len, n.vel)
            if (id === "arp") nArp++
            continue
          }
        }
        if (id === "keys") {
          const next = parts[id].grid.slice(at + 1, (b + 1) * 16).search(/[Xx]/)
          const len = Math.min(next < 0 ? 16 - i : next + 1, score.keys === "Strings" ? 16 : style === "Lo-fi" ? 5 : score.keys === "Pluck" ? 1.05 : (i === 0 ? 2.65 : 1.58))
          c.tones.forEach((p, j) => add(at, id, clamp(p + score.register.keys, 24, 96), len, vel * (j === 0 ? .81 : 1)))
        } else if (id === "bass") {
          const base = 36 + c.root - (c.root > 7 ? 12 : 0)
          let d = [0, 0, 12, 12, 0, 7, 12, 0, 0, 12, 7, 12, 0, 12, 7, 0][mod(i + variation * 2, 16)]
          if (i === 0 || style === "Ambient") d = 0
          if (style === "Synthwave") d = i % 4 === 2 ? 12 : 0
          if (i === 15) d = mod(next.root - c.root + 5, 12) - 6
          if (b === 2 && i === 10) d = c.minor ? 3 : 4
          let len = style === "Ambient" ? 7.4 : (i === 0 ? 2.31 : i % 4 === 0 ? 1.75 : i === 6 ? 1.54 : .88)
          const approach = mod(next.root - c.root + 5, 12) - 6
          if (score.bassLine === "Walk") {
            d = [0, c.minor ? 3 : 4, 7, approach][i >> 2]
            len = 3.62
          } else if (score.bassLine === "Bounce") {
            d = ({ 0: 0, 3: 12, 6: 7, 8: 0, 11: 12, 14: b % 2 ? approach : (c.minor ? 15 : 16) } as Record<number, number>)[i] ?? d
            len = i % 4 ? .94 : 2.15
          } else if (score.bassLine === "Octaves") {
            d = i % 4 >= 2 ? 12 : 0
            len = 1.38
          }
          add(at, id, clamp(base + d + score.register.bass, 24, 96), len, vel)
        } else if (id === "arp") {
          const z = c.tones.length, idx = nArp++ + (b % 2 ? 1 : 0)
          const d = score.arp === "Up" ? idx % z : score.arp === "Down" ? z - 1 - idx % z : score.arp === "Bounce" ? Math.abs((idx + z - 1) % (2 * z - 2) - z + 1) : mod(idx * 7 + Math.floor(idx / 3) + b, z)
          add(at, id, clamp(c.tones[d] + 12 + score.register.arp, 24, 96), style === "Ambient" ? 2.6 : 1.12, vel)
        } else add(at, id, id === "kick" ? 36 : id === "clap" ? 39 : id === "tamb" ? 54 : i % 8 === 6 ? 46 : 42, 1, vel)
      }
    }
  }
  for (const n of score.melody) add(n.at, "lead", n.midi, n.len, n.vel)
  for (const list of steps) for (const h of list) {
    if (h.id === "bass" || h.id === "keys" || h.id === "lead" || h.id === "arp") {
      h.len = clamp(h.len * 2 ** ((score.shape[h.id].length - .5) * 2.6), .18, 16)
    }
  }
  if (score.take) add(mod(score.take.offset, 64), "voice", 60, Math.min(64, score.take.data.length / score.take.rate / stepTime(score.take.bpm)), 1)
  return { score, steps, chords }
}

// This is a data-only score language, never JavaScript. It accepts named calls
// with JSON literals, validates the whole edit, then swaps one complete score.
const rounded = (n: number) => Number(n.toFixed(3))
export function lines(s: Score): string[] {
  const line = (verb: string, ...args: unknown[]) => verb + "(" + args.map(a => JSON.stringify(a)).join(", ") + ")"
  return [
    line("style", s.style), line("tempo", s.bpm), line("chords", ...s.chords),
    line("instruments", s.keys, s.bass, s.lead, s.arp), line("mix", rounded(s.volume), rounded(s.tone), rounded(s.room), rounded(s.swing)),
    line("scene", s.scene), line("variation", s.variation),
    ...IDS.map(id => line("track", id, s.parts[id].on, rounded(s.parts[id].gain), ...(id === "voice" || id === "lead" ? [] : [s.parts[id].grid.match(/.{16}/g)!.join(" ")]))),
    line("notes", s.melody.map(n => [n.at, n.midi, n.len, rounded(n.vel)])), line("vocal", s.vocal), line("throat", rounded(s.throat)),
    ...(["bass", "arp"] as const).map(id => line("pitches", id, s.pitches[id].map(n => [n.at, n.midi, n.len, rounded(n.vel)]))),
    ...(["bass", "keys", "arp", "lead"] as const).map(id => {
      const p = s.shape[id]
      return line("shape", id, rounded(p.attack), rounded(p.length), rounded(p.tone), rounded(p.width))
    }),
    line("bassline", s.bassLine),
    line("register", s.register.bass, s.register.keys, s.register.arp),
    ...IDS.map(id => {
      const p = s.parts[id]
      return line("channel", id, rounded(p.pan), rounded(p.reverb), rounded(p.delay))
    }),
  ]
}
export function validNote(v: unknown): Note {
  if (!Array.isArray(v) || v.length !== 4 || v.some(n => typeof n !== "number" || !Number.isFinite(n)) ||
    !Number.isInteger(v[0]) || !Number.isInteger(v[1]) || !within(v[0], 0, 63) || !within(v[1], 24, 96) || !within(v[2], .25, 16) || !within(v[3], 0, 1)) throw Error("Use [step 0–63, MIDI 24–96, length 0.25–16, velocity 0–1].")
  return { at: v[0], midi: v[1], len: v[2], vel: v[3] }
}
function member<T extends string>(v: unknown, list: readonly T[]): T {
  if (typeof v !== "string" || !list.includes(v as T)) throw Error("Choose " + list.join(", ") + ".")
  return v as T
}
function number(v: unknown, lo = 0, hi = 1, integer = false) {
  if (typeof v !== "number" || !within(v, lo, hi) || (integer && !Number.isInteger(v))) throw Error(`Expected ${integer ? "a whole number" : "a value"} from ${lo} to ${hi}.`)
  return v
}
export function readScore(text: string, base: Score): Score {
  if (!text.trim() || text.length > 14000) throw Error("Use 1–14,000 characters of score.")
  const s = copyScore(base)
  let actions = 0
  for (const [i, row] of text.split(/\r?\n/).entries()) {
    const str = row.trim()
    if (!str || str.startsWith("//")) continue
    try {
      const m = /^([a-z]+)\((.*)\);?$/.exec(str)
      if (!m) throw Error("Write one instruction per line, such as tempo(116).")
      const args: unknown[] = JSON.parse("[" + m[2] + "]")
      const [a, b, c, d] = args
      const count = (n: number) => { if (args.length !== n) throw Error(`${m[1]} expects ${n} values.`) }
      switch (m[1]) {
        case "tempo": count(1); s.bpm = number(a, 55, 175, true); break
        case "style": count(1); s.style = member(a, STYLES); break
        case "scene": count(1); s.scene = member(a, SCENES); break
        case "vocal": count(1); s.vocal = member(a, FX); break
        case "throat": count(1); s.throat = number(a, .8, 1.25); break
        case "variation": count(1); s.variation = number(a, 0, 11, true); break
        case "mix": count(4);[s.volume, s.tone, s.room, s.swing] = args.map(v => number(v)); break
        case "chords": {
          count(4)
          const wasOn = s.parts.keys.on, gain = s.parts.keys.gain
          reharmonize(s, args.map(v => {
            if (typeof v !== "string") throw Error("Use four quoted chord names.");
            return chord(v).name
          }))
          s.parts.keys.on = wasOn;
          s.parts.keys.gain = gain
          break
        }
        case "bassline": count(1); s.bassLine = member(a, BASS_LINES); break
        case "register": count(3);[s.register.bass, s.register.keys, s.register.arp] = args.map(v => number(v, -24, 24, true)); break
        case "channel": {
          count(4)
          const p = s.parts[member(a, IDS)]
          p.pan = number(b, -1, 1);
          p.reverb = number(c);
          p.delay = number(d)
          break
        }
        case "instruments": count(4); s.keys = member(a, KEYS); s.bass = member(b, BASES); s.lead = member(c, LEADS); s.arp = member(d, ARPS); break
        case "shape": {
          count(5)
          const id = member(a, ["bass", "keys", "arp", "lead"] as const)
          s.shape[id] = { attack: number(b), length: number(c), tone: number(d), width: number(args[4]) }
          break
        }
        case "track": {
          const id = member(a, IDS)
          if (args.length !== 3) count(id === "voice" || id === "lead" ? 3 : 4)
          if (typeof b !== "boolean") throw Error("Use true to enable a track or false to mute it.")
          if (b && id === "voice" && !s.take) throw Error("Record a vocal first.")
          s.parts[id].on = b;
          s.parts[id].gain = number(c)
          if (args.length === 4) {
            if (typeof d !== "string" || !/^[.Xx]{64}$/.test(d.replaceAll(" ", ""))) throw Error("Each grid needs 64 steps: X, x or .")
            s.parts[id].grid = d.replaceAll(" ", "")
          }
          break
        }
        case "notes":
        case "pitches": {
          const lead = m[1] === "notes"
          count(lead ? 1 : 2)
          const list = lead ? a : b
          if (!Array.isArray(list) || list.length > 64) throw Error("Use up to 64 notes.")
          const notes = list.map(validNote).sort((n, m) => n.at - m.at)
          if (new Set(notes.map(n => n.at)).size !== notes.length) throw Error("Use one note per step.")
          if (lead) s.melody = notes
          else s.pitches[member(a, ["bass", "arp"] as const)] = notes
          break
        }
        default: throw Error(`Unknown instruction “${m[1].slice(0, 24)}”.`)
      }
      actions++
    } catch (e) {
      throw Error(`Line ${i + 1}: ${e instanceof SyntaxError ? "Check quotes, numbers and commas." : (e as Error).message}`)
    }
  }
  if (!actions) throw Error("Add a score instruction first.")
  return s
}
