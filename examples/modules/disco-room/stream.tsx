import { useMemo } from "react"
import { arrange, COLORS, IDS, mod, noteName, type Id, type Score } from "./score"

// Build the readout from the same events as the sequencer, including swing
// and the live instrument mix. These are notes, never a speech transcript.
export function LiveNotes({ score, step, playing }: { score: Score; step: number; playing: boolean }) {
  const groups = useMemo(() => {
    const parts = score.parts
    return arrange(score).steps.map(hits => IDS.flatMap(id => {
      if (!parts[id].on || parts[id].gain <= 0) return []
      const notes = hits.filter(h => h.id === id && h.vel > 0)
      if (!notes.length) return []
      const { len, vel } = notes[0], pct = Math.round(vel * parts[id].gain * 100)
      const text = id === "voice" ? `${(score.take!.data.length / score.take!.rate).toFixed(2)}s` :
        id === "keys" ? `[${notes.map(n => noteName(n.midi)).join(", ")}]` :
          id === "lead" || id === "arp" || id === "bass" ? `${noteName(notes[0].midi)}, ${Number(len.toFixed(2))}` : `${pct}%`
      return [{ id, text }]
    }))
  }, [score])
  const rows: { id: Id; text: string; step: number }[] = []
  for (let i = 0; i < 64 && rows.length < 6; i++) {
    const at = playing ? step - i : step + i
    rows.push(...groups[mod(at, 64)].map(row => ({ ...row, step: at })))
  }
  // The newest event stays visible when the compact stage hides earlier rows.
  const shown = rows.slice(0, 6).reverse()
  return <div className="dr-log" aria-hidden="true">
    <div className="dr-log-heading">
      <i />{playing ? "Live notes" : "Up next"}
      <span>{score.bpm} BPM</span>
    </div>
    {shown.length ? shown.map(({ step: tick, id, text }, i) => {
      const cell = mod(tick, 64)
      return <div key={tick + id} className="dr-log-line" style={{ opacity: 1 - (shown.length - i - 1) * .085 }}>
        <span>{1 + (cell >> 4)}.{String(cell % 16 + 1).padStart(2, "0")}</span>
        <code><b style={{ color: COLORS[id] }}>{id}</b>({text})</code>
      </div>
    }) : <div className="dr-log-line">No notes enabled</div>}
  </div>
}
