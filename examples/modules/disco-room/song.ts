import { type Id, type Score, IDS, copyScore, lines, readScore, factory } from "./score"

// A section freezes the notes and the mix. Tempo, output volume and one
// vocal take are shared by the whole performance, including after a retake.
export type Section = { name: string; loops: number; score: Score }
export type Project = { score: Score; sections: Section[] }
export const MAX_LOOPS = 10
export const loopCount = (sections: Section[]) => sections.reduce((n, x) => n + x.loops, 0)
export const playingTime = (sections: Section[], bpm: number) => {
  const total = Math.round(loopCount(sections) * 960 / bpm)
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`
}
export function snapshot(score: Score, name: string, loops = 1): Section {
  return { name, loops, score: { ...copyScore(score), take: null } }
}
export function recall(section: Section, base: Score): Score {
  const s = copyScore(section.score)
  s.volume = base.volume;
  s.bpm = base.bpm;
  s.take = base.take
  if (!base.take) s.parts.voice.on = false
  return s
}
export function order(sections: Section[], base: Score) {
  const runs = sections.flatMap((part, i) => {
    const score = recall(part, base)
    return Array.from({ length: part.loops }, (_, j) => ({ name: part.name, section: i, repeat: j, score }))
  })
  if (!runs.length || runs.length > MAX_LOOPS) throw Error("Keep the song between 4 and 40 bars.")
  return runs
}
export function buildSong(score: Score): Section[] {
  const enabled = IDS.filter(id => score.parts[id].on && score.parts[id].gain > 0)
  if (!enabled.length) throw Error("Turn on an instrument first.")
  function group(name: string, allowed: Id[] | null, edit?: (s: Score) => void) {
    const section = snapshot(score, name)
    const s = section.score
    const kept = allowed ? enabled.filter(id => allowed.includes(id)) : enabled
    const lanes = kept.length ? kept : [enabled[0]]
    for (const id of IDS) s.parts[id].on = lanes.includes(id)
    edit?.(s)
    return section
  }
  return [
    group("Intro", ["keys", "arp"], s => {
      s.tone = Math.max(.12, s.tone * .62);
      s.room = Math.min(1, s.room + .16)
      if (s.parts.keys.on) s.shape.keys.length = Math.max(.7, s.shape.keys.length)
    }),
    group("Groove", ["bass", "keys", "kick", "clap", "hats"], s => {
      s.parts.hats.gain *= .83
      s.shape.bass.length = Math.min(.46, s.shape.bass.length)
    }),
    group("Verse", ["kick", "clap", "hats", "bass", "keys", "voice", "lead"], s => {
      if (s.parts.voice.on) s.parts.lead.gain *= .53
    }),
    group("Chorus", null),
    group("Break", ["bass", "keys", "voice", "tamb"], s => {
      s.room = Math.min(1, s.room + .21);
      s.tone = Math.max(.12, s.tone * .8)
      s.shape.keys.attack = Math.min(.78, s.shape.keys.attack + .21)
    }),
    group("Finale", null, s => {
      for (const id of ["keys", "lead", "arp"] as const) s.shape[id].width = Math.min(1, s.shape[id].width + .23)
      if (s.parts.clap.on) s.parts.clap.grid = s.parts.clap.grid.slice(0, 52) + "X...x.x.XX.."
      if (s.parts.kick.on) s.parts.kick.grid = s.parts.kick.grid.slice(0, 56) + "X...X..."
    }),
  ]
}
export function serializeSections(sections: Section[]) {
  return sections.map(({ name, loops, score }) => {
    const dry = copyScore(score)
    const vocal = dry.parts.voice.on
    dry.parts.voice.on = false
    return { name, loops, vocal, score: lines(dry).join("\n") }
  })
}
export function parseSections(raw: unknown): Section[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw) || raw.length > MAX_LOOPS) throw Error("Invalid song. Use at most ten sections.")
  const list = raw.map(entry => {
    if (!entry || typeof entry.name !== "string" || !entry.name.trim() || entry.name.length > 32 || /[\u0000-\u001f]/.test(entry.name) ||
      !Number.isInteger(entry.loops) || entry.loops < 1 || entry.loops > MAX_LOOPS || typeof entry.vocal !== "boolean" || typeof entry.score !== "string") throw Error("Invalid song section.")
    const score = readScore(entry.score, factory())
    score.parts.voice.on = entry.vocal
    return { name: entry.name, loops: entry.loops, score }
  })
  if (loopCount(list) > MAX_LOOPS) throw Error("This song exceeds 40 bars.")
  return list
}
