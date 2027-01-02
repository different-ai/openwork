import { useEffect, useRef, useState } from "react"
import { arrange, COLORS, IDS, mod, NAMES, type Score } from "./score"
import { buildSong, loopCount, MAX_LOOPS, playingTime, recall, snapshot, type Section } from "./song"
import { Icon } from "./glyph"
import { IconButton } from "./deck"

function Overview({ part, base, at }: { part: Section; base: Score; at: number }) {
  const s = recall(part, base)
  const notes = arrange(s).steps.flat()
  const active = IDS.filter(id => s.parts[id].on && s.parts[id].gain > 0)
  return <svg viewBox="0 0 128 40" preserveAspectRatio="none" aria-hidden="true">
    {IDS.map((id, i) => {
      const y = i * 4 + 2
      const hits = notes.filter(n => n.id === id && n.vel > 0)
      const on = active.includes(id)
      return <g key={id}>
        <path d={`M0 ${y}H128`} stroke="#ffffff0b" strokeWidth="2.5" />
        {on && <path stroke={COLORS[id]} strokeWidth="2.6" strokeLinecap="round" fill="none"
          opacity={.45 + .55 * s.parts[id].gain} d={hits.map(n => `M${n.at * 2 + 1} ${y}h${Math.max(.55, n.len * 1.8)}`).join("")} />}
      </g>
    })}
    {at >= 0 && <path d={`M${mod(at, 64) * 2} 0v40`} stroke="#fff" strokeWidth="2" />}
  </svg>
}

export function Arranger({ score, sections, update, load, play, active, step, issue }: {
  score: Score; sections: Section[]; update: (list: Section[], title: string) => void; load: (part: Section) => void
  play: () => void; active: number; step: number; issue: (error: unknown) => void
}) {
  const [index, setIndex] = useState(0)
  const at = Math.max(0, Math.min(sections.length - 1, active >= 0 ? active : index))
  const selected = sections[at]
  const [name, setName] = useState(selected?.name || "")
  const rail = useRef<HTMLDivElement>(null)
  const running = active >= 0, count = loopCount(sections), extra = MAX_LOOPS - count
  useEffect(() => { setName(selected?.name || "") }, [selected])
  useEffect(() => {
    const bar = rail.current, cell = bar?.children[at] as HTMLElement | undefined
    if (!bar || !cell) return
    const left = cell.offsetLeft - bar.scrollLeft
    if (left < 0 || left + cell.offsetWidth > bar.clientWidth) bar.scrollLeft = cell.offsetLeft - (bar.clientWidth - cell.offsetWidth) / 2
  }, [at, sections])
  const add = () => {
    if (!extra) return
    setIndex(sections.length)
    update([...sections, snapshot(score, `Part ${sections.length + 1}`)], "Section added")
  }
  const replace = (part: Section, label: string) => update(sections.map((p, i) => i === at ? part : p), label)
  const move = (delta: number) => {
    const i = at + delta
    if (i < 0 || i >= sections.length) return
    const list = sections.slice()
      ;
    [list[at], list[i]] = [list[i], list[at]]
    setIndex(i);
    update(list, "Sections reordered")
  }
  const rename = () => {
    const title = name.trim()
    if (!title || title === selected.name) {
      setName(selected.name);
      return
    }
    replace({ ...selected, name: title }, "Section renamed")
  }
  if (!selected) return <div className="dr-empty-song">
    <div><h3>Turn this loop into a song</h3>
      <p>Save four bars at a time, or build a six-section arrangement with the instruments you hear now.</p></div>
    <div className="dr-flex dr-wrap">
      <button className="dr-soft" onClick={add}><Icon name="plus" size={15} />Save loop</button>
      <button className="dr-bright" onClick={() => { try { setIndex(0); update(buildSong(score), "Built a 24-bar song") } catch (e) { issue(e) } }}><Icon name="song" size={16} />Build song</button>
    </div>
  </div>
  return <div className="dr-arranger">
    <div className="dr-flex dr-song-heading dr-wrap">
      <button className="dr-bright" onClick={play}><Icon name={running ? "stop" : "play"} size={13} />{running ? "Stop song" : "Play song"}</button>
      <span>{4 * count} bars · {playingTime(sections, score.bpm)}</span>
      <span className="dr-song-hint">Shared tempo, master volume and vocal take</span>
      <button className="dr-soft" onClick={add} disabled={!extra || running} title={extra ? "Save the current loop as a new section" : "40-bar limit reached"}><Icon name="plus" size={14} />Save loop</button>
    </div>
    <div className="dr-rail" ref={rail}>
      {sections.map((part, i) => <button key={i} className={i === at ? "dr-selected-part" : ""} aria-label={`Select section ${i + 1}: ${part.name}`} aria-pressed={i === at} aria-disabled={running} onClick={() => { if (!running) setIndex(i) }} title={part.name + " · " + IDS.filter(id => part.score.parts[id].on).map(id => NAMES[id]).join(", ")}>
        <div><b>{part.name}</b><span>{part.loops * 4} bars</span></div>
        <Overview part={part} base={score} at={i === active ? step : -1} />
      </button>)}
    </div>
    <div className="dr-flex dr-section-tools dr-wrap">
      <input aria-label="Section name" disabled={running} value={name} maxLength={32} onBlur={rename} onChange={e => setName(e.target.value)} onKeyDown={e => { if (e.key === "Enter") e.currentTarget.blur() }} />
      <IconButton name="left" label="Move section earlier" disabled={!at || running} onClick={() => move(-1)} />
      <IconButton name="right" label="Move section later" disabled={at === sections.length - 1 || running} onClick={() => move(1)} />
      <span className="dr-divider" />
      <select aria-label="Section length" disabled={running} value={selected.loops} onChange={e => replace({ ...selected, loops: Number(e.target.value) }, "Section length changed")}>
        {Array.from({ length: selected.loops + extra }, (_, i) => <option key={i} value={i + 1}>{4 * (i + 1)} bars</option>)}
      </select>
      <button className="dr-soft" disabled={running} onClick={() => load(selected)}>Load loop</button>
      <button className="dr-soft" disabled={running} onClick={() => replace(snapshot(score, selected.name, selected.loops), "Section updated")}>Replace with loop</button>
      <IconButton name="trash" label="Remove section" disabled={running} onClick={() => { setIndex(Math.max(0, at - 1)); update(sections.filter((_, i) => i !== at), "Section removed") }} />
    </div>
  </div>
}
