import { type Score, type Take, type Id, IDS, NAMES, arrange, lines, readScore, factory, clamp, stepTime, within } from "./score"
import { type Section, type Project, parseSections, serializeSections, order } from "./song"

export const KEY = "disco-room:v1"
export function restore(workspace: string): Project {
  try {
    const value = localStorage.getItem(`${KEY}:${workspace}:score`)
    if (value) {
      if (!value.startsWith("{")) return { score: readScore(value, factory()), sections: [] }
      const row = JSON.parse(value)
      return { score: readScore(row.score, factory()), sections: parseSections(row.sections) }
    }
  } catch {/* Damaged or disabled storage should never block playback. */ }
  return { score: factory(), sections: [] }
}
export function autosave(score: Score, workspace: string, sections: Section[] = []) {
  const dry = { ...score, take: null, parts: { ...score.parts, voice: { ...score.parts.voice, on: false } } }
  try {
    const safe = JSON.stringify({ score: lines(dry).join("\n"), sections: serializeSections(sections) })
    localStorage.setItem(`${KEY}:${workspace}:score`, safe);
    return true
  }
  catch { return false }
}
export function wave(channels: Float32Array[], sampleRate = 48000, normalize = true): Uint8Array<ArrayBuffer> {
  const n = channels.length, length = channels[0].length, bytes = length * n * 2
  const a = new Uint8Array(44 + bytes), view = new DataView(a.buffer)
  const put = (i: number, s: string) => { for (const ch of s) view.setUint8(i++, ch.charCodeAt(0)) }
  const u16 = (i: number, v: number) => view.setUint16(i, v, true)
  const u32 = (i: number, v: number) => view.setUint32(i, v, true)
  put(0, "RIFF");
  u32(4, 36 + bytes);
  put(8, "WAVEfmt ");
  u32(16, 16);
  u16(20, 1);
  u16(22, n)
  u32(24, sampleRate);
  u32(28, sampleRate * n * 2);
  u16(32, n * 2);
  u16(34, 16);
  put(36, "data");
  u32(40, bytes)
  let peak = 0
  for (const c of channels) for (let i = 0; i < c.length; i++)peak = Math.max(peak, Math.abs(c[i]))
  const factor = normalize && peak > .0001 ? Math.min(2.2, .92 / peak) : 1
  for (let i = 0; i < length; i++)for (let j = 0; j < n; j++) {
    const v = clamp(channels[j][i] * factor, -1, 1)
    view.setInt16(44 + 2 * (i * n + j), Math.round(v * (v < 0 ? 32768 : 32767)), true)
  }
  return a
}
const ascii = (s: string) => Array.from(s).map(x => x.charCodeAt(0))
const be16 = (n: number) => [n >> 8 & 255, n & 255]
const be32 = (n: number) => [n >>> 24, n >> 16 & 255, ...be16(n)]
function vlq(n: number) {
  const r = [n & 127]
  while (n >>= 7) r.unshift(128 | (n & 127))
  return r
}
type Event = { tick: number; value: number[] }
function midiTrack(name: string, events: Event[], endTick: number) {
  const data = [0, 255, 3, ...vlq(name.length), ...ascii(name)]
  let last = 0
  for (const e of events.sort((a, b) => a.tick - b.tick)) {
    data.push(...vlq(e.tick - last), ...e.value)
    last = e.tick
  }
  data.push(...vlq(Math.max(0, endTick - last)), 255, 47, 0)
  return [...ascii("MTrk"), ...be32(data.length), ...data]
}
export function midi(s: Score, sections: Section[] = []) {
  const trackList: number[][] = []
  const micros = Math.round(60000000 / s.bpm)
  const runs = sections.length ? order(sections, s) : [{ score: s, name: "", repeat: 0 }]
  const endTick = 7680 * runs.length
  const conductor: Event[] = [{ tick: 0, value: [255, 81, 3, ...be32(micros).slice(1)] }, { tick: 0, value: [255, 88, 4, 4, 2, 24, 8] }]
  const perTrack = new Map<Id, Event[]>()
  for (const [index, run] of runs.entries()) {
    // Use the same precision as the editable project. A fractional send or
    // level near a MIDI rounding boundary must survive saving and reopening.
    const s = readScore(lines(run.score).join("\n"), run.score), base = index * 7680
    if (run.name && run.repeat === 0) {
      const text = Array.from(new TextEncoder().encode(run.name))
      conductor.push({ tick: base, value: [255, 6, ...vlq(text.length), ...text] })
    }
    s.chords.forEach((label, i) => conductor.push({ tick: base + i * 1920, value: [255, 6, label.length, ...ascii(label)] }))
    const events = arrange(s).steps.flat()
    const patches: Partial<Record<Id, number>> = { bass: s.bass === "Finger" ? 33 : 38, keys: { Rhodes: 4, Organ: 16, Strings: 48, Pluck: 7 }[s.keys], arp: 10, lead: { Silk: 80, Brass: 62, Flute: 73, Bell: 14 }[s.lead] }
    for (const [i, id] of IDS.entries()) {
      if (!s.parts[id].on || !s.parts[id].gain || id === "voice") continue
      const channel = i < 4 ? 9 : i - 4
      const data: Event[] = perTrack.get(id) ?? []
      perTrack.set(id, data)
      // Each pitched instrument has its own channel. The percussion lanes
      // share MIDI channel 10, where per-lane control changes would conflict.
      if (i >= 4) {
        data.push({ tick: base, value: [192 | channel, patches[id] ?? 0] })
        data.push({ tick: base, value: [176 | channel, 10, Math.round(63.5 * (s.parts[id].pan + 1))] })
        data.push({ tick: base, value: [176 | channel, 91, Math.round(s.parts[id].reverb * 127 * s.room)] })
      }
      const notes = events.filter(h => h.id === id && h.vel > 0)
      const tickOf = (step: number) => step * 120 + Math.round(step % 2 ? s.swing * .58 * 120 : 0)
      for (const [j, h] of notes.entries()) {
        const tick = h.at * 120 + Math.round(h.at % 2 ? s.swing * .58 * 120 : 0)
        const vel = clamp(Math.round(h.vel * s.parts[id].gain * 127), 1, 127)
        const next = notes.slice(j + 1).find(hit => hit.midi === h.midi)
        const end = Math.min(next ? tickOf(next.at) - 1 : 7680, tick + Math.round(h.len * 120))
        data.push({ tick: base + tick, value: [144 | channel, h.midi, vel] }, { tick: base + Math.max(tick + 1, end), value: [128 | channel, h.midi, 0] })
      }
    }
  }
  trackList.push(midiTrack("Disco Room", conductor, endTick))
  for (const id of IDS) {
    const events = perTrack.get(id)
    if (events) trackList.push(midiTrack(NAMES[id], events, endTick))
  }
  return new Uint8Array([...ascii("MThd"), ...be32(6), ...be16(1), ...be16(trackList.length), ...be16(480), ...trackList.flat()])
}
export function download(blob: Blob, name: string) {
  const a = document.createElement("a")
  const url = URL.createObjectURL(blob)
  a.download = name;
  a.href = url
  try { a.click() } finally { setTimeout(() => URL.revokeObjectURL(url), 15000) }
}
export function project(s: Score, sections: Section[] = []) {
  let take = null
  if (s.take) {
    const { data, rate, bpm, offset } = s.take
    const bytes = new Uint8Array(data.length * 2)
    const v = new DataView(bytes.buffer)
    for (let i = 0; i < data.length; i++)v.setInt16(i * 2, clamp(Math.round(data[i] * 32768), -32768, 32767), true)
    let raw = ""
    for (let i = 0; i < bytes.length; i += 14592)raw += String.fromCharCode(...bytes.subarray(i, i + 14592))
    take = { rate, bpm, offset, pcm16: btoa(raw) }
  }
  return JSON.stringify({ format: "disco-room.1", score: lines(s).join("\n"), take, sections: serializeSections(sections) }, null, 2)
}
export function parseProject(raw: string): Project {
  if (raw.length > 6000000) throw Error("This project is too large.")
  const row = JSON.parse(raw)
  if (row?.format !== "disco-room.1" || typeof row.score !== "string") throw Error("Select a Disco Room project (.json).")
  let take: Take | null = null
  if (row.take) {
    const { rate, bpm, offset, pcm16 } = row.take
    if (!Number.isInteger(rate) || !within(rate, 8000, 96000) || !Number.isInteger(bpm) || !within(bpm, 55, 175) ||
      !Number.isInteger(offset) || !within(offset, 0, 63) || typeof pcm16 !== "string") throw Error("Invalid vocal metadata.")
    const raw = atob(pcm16)
    if (raw.length % 2 || raw.length < 2 * rate * .1 || raw.length > 2 * rate * stepTime(bpm) * 64 + 4) throw Error("Invalid vocal length.")
    const data = new Float32Array(raw.length / 2)
    for (let i = 0; i < data.length; i++) {
      const n = raw.charCodeAt(2 * i) | (raw.charCodeAt(2 * i + 1) << 8)
      data[i] = (n > 32767 ? n - 65536 : n) / 32768
    }
    take = { rate, bpm, offset, data }
  }
  return { score: readScore(row.score, { ...factory(), take }), sections: parseSections(row.sections) }
}
