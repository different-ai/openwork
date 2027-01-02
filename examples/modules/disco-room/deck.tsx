import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react"
import { type Id, type Score, type Song, type Lane, type Note, IDS, NAMES, COLORS, STYLES, ARPS, FX, KEYS, BASES, LEADS, SCENES, type Style, clamp, mod, arrange, lines, noteName, readScore, setBeat, isolate, partOn, motif, defaultPatch, reharmonize } from "./score"
import { readChords } from "./directions"
import { BASS_LINES, bassFigure, channelDefaults, shiftLane } from "./score"
import { Icon, type GlyphName } from "./glyph"

export type Modify = (title: string, edit: (s: Score) => void, now?: boolean, combine?: string) => void
type Shared = { score: Score; modify: Modify; step: number; playing: boolean }
export const ink = (id: Id) => ({ "--ink": COLORS[id] } as CSSProperties)
export function IconButton({ name, onClick, label, disabled = false, active = false, size = 17, extra = "" }: { name: GlyphName; onClick: () => void; label: string; disabled?: boolean; active?: boolean; size?: number; extra?: string }) {
  return <button type="button" aria-label={label} title={label} className={`dr-icon ${active ? "dr-active" : ""} ${extra}`} onClick={onClick} disabled={disabled}><Icon name={name} size={size} /></button>
}
export function Slider({ value, change, title, disabled = false }: { value: number; change: (n: number) => void; title: string; disabled?: boolean }) {
  return <input type="range" aria-label={title} title={`${title} · ${Math.round(value * 100)}%`} min="0" max="100" step="1" style={{ "--fill": `${value * 100}%` } as CSSProperties} value={Math.round(value * 100)} disabled={disabled} onChange={e => change(Number(e.target.value) / 100)} />
}
function Preview({ id, song, play, step }: { id: Id; song: Song; play: boolean; step: number }) {
  const take = song.score.take
  const graphic = useMemo(() => {
    if (id === "voice") {
      if (!take) return <path d="M1 17H123" stroke="currentColor" strokeDasharray="2 4" strokeWidth="1.5" />
      const w = take.rate * 15 / take.bpm
      return Array.from({ length: 64 }, (_, i) => {
        let max = .012
        const k = mod(i - take.offset, 64)
        for (let j = Math.floor(k * w); j < Math.min(take.data.length, (k + 1) * w); j += 16)max = Math.max(max, Math.abs(take.data[j] || 0))
        const height = clamp(max * 36, 1, 32)
        return <rect key={i} x={2 * i} y={17 - height / 2} width="1.55" height={height} rx=".65" fill="currentColor" />
      })
    }
    const hits = song.steps.flat().filter(h => h.id === id)
    const pitches = hits.map(h => h.midi)
    const min = Math.min(...pitches), max = Math.max(...pitches)
    const melodic = ["bass", "keys", "lead", "arp"].includes(id)
    return hits.map((h, i) => {
      const ht = melodic ? id === "keys" ? 3.2 : 4.2 : Math.round(4 + h.vel * (id === "kick" ? 22 : 18))
      const y = melodic ? max === min ? 15 : 2 + (max - h.midi) * 26 / (max - min) : 17 - ht / 2
      return <rect key={i} x={h.at * 2 + .25} y={y} width={melodic ? Math.max(2.35, h.len * 1.9) : id === "kick" ? 4.2 : 2.4} height={ht} rx={melodic ? 1.35 : 1} opacity={.23 + .74 * h.vel} fill="currentColor" />
    })
  }, [id, song, take])
  return <svg className="dr-preview" aria-hidden="true" viewBox="0 0 128 34" preserveAspectRatio="none">
    {graphic}
    {play && <path d={`M${step * 2 + 1} 0v34`} stroke="white" strokeWidth="1.5" opacity=".9" />}
  </svg>
}
export function Mixer({ score, step, playing, modify, openVoice, edit }: { openVoice: () => void; edit: (id: Id) => void } & Shared) {
  const song = useMemo(() => arrange(score), [score])
  return <div className="dr-mixer">
    {IDS.map(id => {
      const p = score.parts[id], empty = id === "voice" && !score.take, label = NAMES[id], on = p.on && p.gain > 0
      const selected = playing && song.steps[step]?.some(h => h.id === id) && on
      const name = empty ? "Add a vocal" : (on ? "Mute " : "Enable ") + label
      return <div key={id} style={ink(id)} className={`dr-strip ${on ? "is-on" : ""} ${selected ? "dr-hit" : ""}`}>
        <button className="dr-track" aria-label={name} aria-pressed={on} title={name} onClick={() => empty ? openVoice() : modify(name, s => partOn(s, id, !on), true)}>
          <span className="dr-lane-name"><Icon name={id} size={16} /><span>{id === "tamb" ? "Tamb." : label}</span><i /></span>
          {empty ? <span className="dr-empty"><Icon name="plus" size={15} /> Add take</span> : <Preview id={id} song={song} play={playing && on} step={step} />}
        </button>
        <div className="dr-strip-level">
          {empty ? <button onClick={openVoice}>Load audio</button> : <>
            <Slider title={`${label} volume`} value={p.gain} change={v => modify(`${label} · ${Math.round(v * 100)}%`, s => { s.parts[id].gain = v; if (v) s.parts[id].on = true }, true, `gain-${id}`)} />
            <button aria-label={`Edit ${label}`} title={`Edit ${label}`} onClick={() => edit(id)}><Icon name="settings" size={12} /></button>
          </>}
        </div>
      </div>
    })}
  </div>
}

export function Sequencer({ score, step, playing, modify, edit, initial }: { edit: (id: Id) => void; initial: Id } & Shared) {
  const [follow, setFollow] = useState(true)
  const [fixed, setFixed] = useState(0)
  const [noteAt, setNoteAt] = useState<number | null>(null)
  const [lane, setLane] = useState<Id>(initial)
  const bar = follow ? step >> 4 : fixed, local = step % 16
  const notes = useMemo(() => {
    const byLane: Partial<Record<Id, Map<number, Note>>> = {}
    const events = arrange(score).steps.flat()
    for (const id of ["bass", "arp", "lead"] as const) {
      const found = new Map<number, Note>()
      for (const hit of events.filter(h => h.id === id)) {
        const { at, midi, len, vel } = hit
        found.set(at, { at, midi, len: clamp(len / 2 ** ((score.shape[id].length - .5) * 2.6), .25, 16), vel })
      }
      byLane[id] = found
    }
    return byLane
  }, [score])
  const selected = noteAt !== null ? notes[lane]?.get(noteAt) : undefined
  const select = (n: number) => {
    setFollow(false);
    setFixed(n);
    setNoteAt(null)
  }
  const changeNote = (prop: "midi" | "len" | "vel", value: number) => modify("Edit " + NAMES[lane].toLowerCase() + " note", s => {
    if (!selected || (lane !== "bass" && lane !== "arp" && lane !== "lead")) return
    const list = lane === "lead" ? s.melody : s.pitches[lane]
    let n = list.find(n => n.at === noteAt)
    if (!n) {
      n = { ...selected };
      list.push(n);
      list.sort((a, b) => a.at - b.at)
    }
    n[prop] = value
    if (lane !== "lead" && prop === "vel") {
      const p = s.parts[lane]
      p.grid = p.grid.slice(0, n.at) + (value > .80 ? "X" : "x") + p.grid.slice(n.at + 1)
    }
    partOn(s, lane, true)
  }, true, prop === "vel" ? `note-${lane}-${noteAt}` : undefined)
  return <div className="dr-seq">
    <div className="dr-seq-tools"><div className="dr-flex">
      <span className="dr-caption">Bar</span>
      {[0, 1, 2, 3].map(b => <button key={b} className={bar === b ? "dr-on" : ""} onClick={() => select(b)} aria-label={`Edit bar ${b + 1}`}>{b + 1}</button>)}
      <button className={follow ? "dr-on" : ""} aria-pressed={follow} onClick={() => { setFixed(bar); setFollow(!follow); setNoteAt(null) }}>Follow</button>
    </div>
      {selected && noteAt !== null ? <div className="dr-flex dr-note" style={ink(lane)}>
        <button aria-label="Lower pitch" onClick={() => changeNote("midi", Math.max(24, selected.midi - 1))}>−</button><b>{noteName(selected.midi)}</b>
        <button aria-label="Raise pitch" onClick={() => changeNote("midi", Math.min(96, selected.midi + 1))}>+</button>
        <label>Steps <select value={Math.ceil(selected.len)} onChange={e => changeNote("len", Number(e.target.value))}>{Array.from({ length: 16 }, (_, i) => <option key={i}>{i + 1}</option>)}</select></label>
        <label title="Velocity"><Icon name="sound" size={14} /><Slider title="Note velocity" value={selected.vel} change={v => changeNote("vel", v)} /></label>
        <button aria-label="Delete note" onClick={() => { modify(`Remove ${NAMES[lane].toLowerCase()} note`, s => setBeat(s, lane, noteAt), true); setNoteAt(null) }}>Delete</button>
      </div> : <span className="dr-hint">Tap to edit · Shift-click for a softer hit</span>}
    </div>
    <div className="dr-seq-body">
      {IDS.slice(0, -1).map(id => {
        const part = score.parts[id]
        return <div key={id} className={`dr-seq-row ${part.on ? "" : "dr-off"}`} style={ink(id)}>
          <button className={"dr-row-name " + (id === lane ? "dr-chosen" : "")} title={`Edit ${NAMES[id]}`} onClick={() => edit(id)}><Icon name={id} size={13} />{id === "tamb" ? "Tamb." : NAMES[id]}</button>
          <button className="dr-dot" title={`${part.on ? "Mute" : "Enable"} ${NAMES[id]}`} aria-label={`${part.on ? "Mute" : "Enable"} ${NAMES[id]} track`} aria-pressed={part.on} onClick={() => modify(`${NAMES[id]} ${part.on ? "off" : "on"}`, s => partOn(s, id, !part.on), true)}><i /></button>
          {Array.from({ length: 16 }, (_, j) => {
            const at = bar * 16 + j, n = notes[id]?.get(at)
            const value = id === "lead" ? n ? n.vel > .80 ? "X" : "x" : "." : part.grid[at]
            const desc = `${NAMES[id]} · ${bar + 1}:${j + 1}${n ? ` ${noteName(n.midi)}` : ""}`
            return <button key={j} aria-label={desc} title={desc} aria-pressed={value !== "."}
              className={`dr-cell ${j % 4 === 0 ? "dr-division" : ""} ${value === "X" ? "accent" : value === "x" ? "soft" : ""} ${playing && bar === (step >> 4) && j === local ? "dr-now" : ""} ${id === lane && noteAt === at ? "dr-selected" : ""}`}
              onClick={e => {
                setFixed(bar); setFollow(false); setLane(id); setNoteAt(notes[id] ? at : null)
                if (n && !e.shiftKey) return
                modify(desc, s => setBeat(s, id, at, e.shiftKey), true)
              }}>{n ? <span>{noteName(n.midi)}</span> : null}</button>
          })}
        </div>
      })}
    </div>
    <div className="dr-seq-bottom"><span>Bar {bar + 1} · {score.chords[bar]}</span>
      <button onClick={() => modify(`Repeat bar ${bar + 1}`, s => {
        for (const id of IDS.slice(0, 7)) { const g = s.parts[id].grid; s.parts[id].grid = g.slice(16 * bar, 16 * bar + 16).repeat(4) }
        const notes = s.melody.filter(n => (n.at >> 4) === bar)
        s.melody = [0, 1, 2, 3].flatMap(b => notes.map(n => ({ ...n, at: n.at % 16 + b * 16 })))
        for (const id of ["bass", "arp"] as const) {
          const selected = s.pitches[id].filter(n => (n.at >> 4) === bar)
          s.pitches[id] = [0, 1, 2, 3].flatMap(b => selected.map(n => ({ ...n, at: n.at % 16 + b * 16 })))
        }
      })}>Repeat across loop</button>
      <button onClick={() => modify(`${NAMES[lane]} · clear bar ${bar + 1}`, s => {
        if (lane === "lead") s.melody = s.melody.filter(n => (n.at >> 4) !== bar)
        else {
          if (lane === "bass" || lane === "arp") s.pitches[lane] = s.pitches[lane].filter(n => (n.at >> 4) !== bar)
          const p = s.parts[lane]; p.grid = p.grid.slice(0, bar * 16) + ".".repeat(16) + p.grid.slice(bar * 16 + 16)
        }
      })}>Clear {NAMES[lane].toLowerCase()}</button>
    </div>
  </div>
}
export function CodeView({ score, apply }: { score: Score; apply: (s: Score) => void }) {
  const source = lines(score).join("\n")
  const [draft, setDraft] = useState(source), prev = useRef(source), [error, setError] = useState("")
  useEffect(() => {
    if (draft === prev.current) setDraft(source);
    prev.current = source
  }, [source])
  const run = () => {
    try {
      const next = readScore(draft, score)
      setError("");
      apply(next);
      setDraft(lines(next).join("\n"))
    } catch (e) { setError((e as Error).message) }
  }
  return <div className="dr-code-view"><div className="dr-editor">
    <div aria-hidden="true">{draft.split("\n").map((_, i) => <span key={i}>{i + 1}</span>)}</div>
    <textarea value={draft} aria-label="Live score" spellCheck={false} autoCorrect="off" autoCapitalize="off" wrap="off"
      onChange={e => { setDraft(e.target.value); setError("") }} onScroll={e => { e.currentTarget.previousElementSibling!.scrollTop = e.currentTarget.scrollTop }}
      onKeyDown={e => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); run() } }} />
  </div>
    <div className="dr-code-actions"><span className={error ? "dr-bad" : ""} role="status">{error || "X hit · x soft · . rest   /   notes: step, MIDI pitch, length, velocity"}</span>
      <button disabled={draft === source} onClick={() => { setDraft(source); setError("") }}>Revert</button>
      <button className="dr-bright" disabled={draft === source} onClick={run}>Apply score</button></div>
  </div>
}
export function Choice({ title, value, options, onPick }: { title: string; value: string; options: readonly string[]; onPick: (v: string) => void }) {
  return <label className="dr-field"><span>{title}</span><select aria-label={title} value={value} onChange={e => onPick(e.target.value)}>{options.map(v => <option key={v}>{v}</option>)}</select></label>
}
export function Range({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  return <div className="dr-range"><span>{label}</span><Slider title={label} value={value} change={onChange} /><output>{Math.round(value * 100)}%</output></div>
}
export function SoundPanel({ score, modify, pickStyle, sync, setSync, raw, setRaw, motion, setMotion, openFile }: { score: Score; modify: Modify; pickStyle: (v: Style) => void; sync: boolean; setSync: (v: boolean) => void; raw: boolean; setRaw: (v: boolean) => void; motion: boolean; setMotion: (v: boolean) => void; openFile: (id: "Hum" | "Sing") => void }) {
  const [input, setInput] = useState(score.chords.join("  "))
  const [err, setErr] = useState("")
  useEffect(() => setInput(score.chords.join("  ")), [score.chords.join("/")])
  const apply = () => {
    try {
      const arr = readChords(input)
      setErr("");
      setInput(arr.join("  "))
      modify(arr.join(" → "), s => reharmonize(s, arr))
    } catch (e) { setErr((e as Error).message) }
  }
  return <>
    <div className="dr-fields">
      <Choice title="Groove" value={score.style} options={STYLES} onPick={x => pickStyle(x as Style)} />
      <Choice title="Projection" value={score.scene} options={SCENES} onPick={v => modify(v, s => s.scene = v as Score["scene"], true)} />
    </div>
    <div className="dr-field dr-chord-entry"><label htmlFor="dr-chords">Chords · four bars</label><div className="dr-flex">
      <input id="dr-chords" type="text" value={input} onChange={e => { setInput(e.target.value); setErr("") }} onKeyDown={e => { if (e.key === "Enter") apply() }} maxLength={120} />
      <button className="dr-soft" onClick={apply}>Apply</button></div>{err && <span className="dr-bad" role="alert">{err}</span>}
    </div>
    <div className="dr-fields">
      <Choice title="Chords" value={score.keys} options={KEYS} onPick={v => modify(v, s => { s.keys = v as Score["keys"]; partOn(s, "keys", true) })} />
      <Choice title="Bass" value={score.bass} options={BASES} onPick={v => modify(v + " bass", s => { s.bass = v as Score["bass"]; partOn(s, "bass", true) })} />
      <Choice title="Arpeggiator" value={score.arp} options={ARPS} onPick={v => modify(v + " arp", s => { s.arp = v as Score["arp"]; s.pitches.arp = []; partOn(s, "arp", true) })} />
      <Choice title="Lead" value={score.lead} options={LEADS} onPick={v => modify(v + " lead", s => { s.lead = v as Score["lead"]; partOn(s, "lead", true) })} />
    </div>
    <div className="dr-separate">
      {(["swing", "tone", "room"] as const).map((id, i) => <Range key={id} label={["Swing", "Brightness", "Reverb"][i]} value={score[id]} onChange={v => modify(`${["Swing", "Brightness", "Reverb"][i]} · ${Math.round(100 * v)}%`, s => s[id] = v, true, id)} />)}
    </div>
    <div className="dr-fields dr-separate">
      <Choice title="Apply edits" value={sync ? "Next bar" : "Next beat"} options={["Next beat", "Next bar"]} onPick={v => setSync(v === "Next bar")} />
      <Choice title="Hummed notes" value={raw ? "Chromatic" : "Fit chords"} options={["Fit chords", "Chromatic"]} onPick={v => setRaw(v === "Chromatic")} />
    </div>
    <label className="dr-check"><input type="checkbox" checked={motion} onChange={e => setMotion(e.target.checked)} />Animate the tunnel during playback</label>
    <div className="dr-flex dr-wrap"><button className="dr-soft" onClick={() => openFile("Hum")}><Icon name="upload" />Load hum</button><button className="dr-soft" onClick={() => openFile("Sing")}><Icon name="upload" />Load vocal</button></div>
  </>
}
export function TrackPanel({ score, id, modify, load, sing, showGrid }: { score: Score; id: Id; modify: Modify; load: (m: "Hum" | "Sing", lane?: Lane) => void; sing: (m: "Hum" | "Sing", lane?: Lane) => void; showGrid: () => void }) {
  const part = score.parts[id], voice = id === "voice"
  const options = ({ keys: KEYS, lead: LEADS, bass: BASES, arp: ARPS } as Partial<Record<Id, readonly string[]>>)[id]
  const only = IDS.every(k => k === id ? score.parts[k].on : !score.parts[k].on)
  return <div style={ink(id)} className="dr-track-detail">
    {!voice || score.take ? <><div className="dr-flex"><button className="dr-soft" onClick={() => modify(`${part.on ? "Mute" : "Enable"} ${NAMES[id]}`, s => partOn(s, id, !part.on), true)}><Icon name={part.on ? "mute" : "sound"} />{part.on ? "Mute" : "Enable"}</button>
      <button className="dr-soft" disabled={only} onClick={() => modify("Solo " + NAMES[id], s => isolate(s, [id]), true)}>Solo</button>
      {!voice && <button className="dr-soft" onClick={showGrid}><Icon name="seq" />Edit steps</button>}
    </div>
      <Range label="Level" value={part.gain} onChange={v => modify("Adjust " + NAMES[id], s => { s.parts[id].gain = v; if (v) s.parts[id].on = true }, true, `gain-${id}`)} /></> : null}
    {options && <Choice title={id === "arp" ? "Direction" : "Sound"} value={String(score[id as "keys" | "lead" | "bass" | "arp"])} options={options} onPick={v => modify(v, s => { Object.assign(s, { [id]: v }); if (id === "arp") s.pitches.arp = []; partOn(s, id, true) })} />}
    {id === "bass" && <Choice title="Bass line" value={score.pitches.bass.length ? "Custom" : score.bassLine}
      options={score.pitches.bass.length ? ["Custom", ...BASS_LINES] : BASS_LINES}
      onPick={v => { if (v !== "Custom") modify(v + " bass line", s => bassFigure(s, v as Score["bassLine"])) }} />}
    {(id === "keys" || id === "bass" || id === "lead" || id === "arp") && <div className="dr-synth">
      <div className="dr-flex"><h3>Shape the sound</h3><button className="dr-link" onClick={() => modify("Reset " + NAMES[id].toLowerCase() + " sound", s => { s.shape[id] = defaultPatch() })}>Reset</button></div>
      {(["attack", "length", "tone", "width"] as const).map((key, i) => <Range key={key} label={["Attack", "Note length", "Brightness", "Stereo width"][i]} value={score.shape[id][key]} onChange={v => modify(`${NAMES[id]} · ${key} ${Math.round(v * 100)}%`, s => { s.shape[id][key] = v; partOn(s, id, true) }, true, "shape-" + id + "-" + key)} />)}
      <div className="dr-flex dr-octaves">{[-12, 12].map(n => <button className="dr-soft" key={n}
        disabled={id !== "lead" && Math.abs(score.register[id] + n) > 24}
        onClick={() => modify(`${NAMES[id]} · octave ${n > 0 ? "up" : "down"}`, s => { partOn(s, id, true); shiftLane(s, id, n) })}>
        <Icon name={n > 0 ? "arrow" : "down"} size={14} />{n > 0 ? "Octave up" : "Octave down"}</button>)}</div>
    </div>}
    {(id === "lead" || id === "bass" || id === "arp") && <><div className="dr-flex dr-wrap"><button className="dr-soft" onClick={() => sing("Hum", id)}><Icon name="hum" />Hum {id === "bass" ? "a bass line" : id === "arp" ? "an arp" : "a lead"}</button><button className="dr-soft" onClick={() => load("Hum", id)}><Icon name="upload" />Load hum</button>
      {id === "lead" ? <button className="dr-soft" onClick={() => modify("Fit a new lead to these chords", s => { s.variation = mod(s.variation + 1, 12); s.melody = motif(s.chords, s.variation); partOn(s, "lead", true) })}>New melody</button> :
        score.pitches[id].length > 0 ? <button className="dr-soft" onClick={() => modify("Follow the chords", s => s.pitches[id] = [])}>Follow chords</button> : null}</div>
      <p className="dr-body">After the count-in, hum one note at a time for up to four bars. In Steps, select a note to edit its pitch, length or velocity.</p></>}
    {voice && <>
      {score.take && <><Choice title="Vocal effect" options={FX} value={score.vocal} onPick={v => modify(v + " vocal", s => { s.vocal = v as Score["vocal"]; s.parts.voice.on = true; if (v === "Dry") s.throat = 1 })} />
        <div className="dr-fields">
          <label className="dr-field"><span>Throat length</span>
            <select aria-label="Throat length" value={score.throat} onChange={e => {
              const n = Number(e.target.value)
              modify(`Throat length · ${Math.round(100 * n)}%`, s => { s.throat = n; partOn(s, "voice", true) })
            }}>
              {Array.from(new Set([.80, .85, .90, .95, 1, 1.05, 1.10, 1.15, 1.20, 1.25, score.throat])).sort((a, b) => a - b).map(n =>
                <option key={n} value={n}>{Number((n * 100).toFixed(1))}%{n === 1 ? " · Natural" : n === .80 ? " · Short" : n === 1.25 ? " · Long" : ""}</option>)}
            </select>
          </label>
          <p className="dr-body">A longer throat gives a deeper sound at the same pitch.</p>
        </div></>}
      {score.take && <div className="dr-flex dr-offset"><button className="dr-soft" aria-label="Move vocal earlier" onClick={() => modify("Vocal one step earlier", s => s.take = { ...s.take!, offset: mod(s.take!.offset - 1, 64) }, false, "nudge")}>−</button><span>Starts on bar {1 + (score.take.offset >> 4)}, step {1 + score.take.offset % 16}</span><button className="dr-soft" aria-label="Move vocal later" onClick={() => modify("Vocal one step later", s => s.take = { ...s.take!, offset: mod(s.take!.offset + 1, 64) }, false, "nudge")}>+</button></div>}
      <p className="dr-body">{score.take ? `${score.take.example ? `Synthetic ${score.take.example} from the demo · ` : ""}${(score.take.data.length / score.take.rate).toFixed(1)} seconds · ${score.take.bpm} BPM. Export the project to keep your take before leaving.` : "Sing after the count-in or load a short recording. Up to four bars will loop with the band. Use headphones to keep the backing track out of the mic."}</p>
      <div className="dr-flex dr-wrap"><button className="dr-bright" onClick={() => sing("Sing")}><Icon name="sing" />{score.take ? "Sing again" : "Sing"}</button><button className="dr-soft" onClick={() => load("Sing")}><Icon name="upload" />Load vocal</button>
        {score.take && <button className="dr-soft" onClick={() => modify("Vocal removed", s => { s.take = null; s.parts.voice.on = false })}>Remove take</button>}</div>
    </>}
    {(!voice || score.take) && <div className="dr-synth">
      <div className="dr-flex"><h3>Position & effects</h3><button className="dr-link" onClick={() => modify(`Reset ${NAMES[id].toLowerCase()} effects`, s => Object.assign(s.parts[id], channelDefaults(id)))}>Reset</button></div>
      <div className="dr-range"><span>Pan</span>
        <Slider title="Pan" value={(part.pan + 1) / 2} change={v => modify(`Pan ${NAMES[id].toLowerCase()}`, s => s.parts[id].pan = v * 2 - 1, true, `pan-${id}`)} />
        <output>{Math.abs(part.pan) < .01 ? "C" : `${Math.round(Math.abs(part.pan) * 100)}${part.pan < 0 ? "L" : "R"}`}</output></div>
      {(["reverb", "delay"] as const).map((fx, i) => <Range key={fx} label={i ? "Echo send" : "Reverb send"} value={part[fx]} onChange={v => modify(`${NAMES[id]} · ${fx} ${Math.round(v * 100)}%`, s => { s.parts[id][fx] = v; if (v && !s.room) s.room = .26 }, true, `send-${id}-${fx}`)} />)}
    </div>}
  </div>
}
