import { useState, useRef, useEffect, useLayoutEffect, type ReactNode, type KeyboardEvent as ReactKey } from "react"
import type { ClientExports, PageProps } from "@openwork/ui/modules"
import { type Score, type Style, type Id, type Take, type Lane, IDS, STYLES, NAMES, SCENES, copyScore, mod, clamp, changeStyle, factory, lines, partOn, remix, setNotes } from "./score"
import { direct, changes, stageTour, demoBars, readChords, type EventLabel } from "./directions"
import { Commands } from "./commands"
import { example, lyrics, type DemoInputs, type Guide } from "./example"
import { Transport, renderLoop, renderSong } from "./sound"
import { Arranger } from "./arranger"
import { type Section, order, loopCount, playingTime, recall, snapshot, buildSong, MAX_LOOPS } from "./song"
import { Input, importClip, type Mode, type Indicator } from "./capture"
import { recognize, prepareRecognizer, isTakeRequest, requiredConfidence } from "./listen"
import { recognizePair, pairThreshold } from "./progression"
import { labels } from "./intent"
import { melodyFrom, processVoice } from "./voice"
import { startProjection } from "./tunnel"
import { LiveNotes } from "./stream"
import { download, midi, parseProject, project, restore, wave, autosave } from "./files"
import { Performance } from "./record"
import { Icon, Orbit, type GlyphName } from "./glyph"
import { type Modify, Slider, IconButton, CodeView, Sequencer, Mixer, SoundPanel, TrackPanel } from "./deck"
import { Ideas } from "./ideas"
import { skin } from "./skin"
import { fitPanel } from "./panel"

type Tab = "Mixer" | "Steps" | "Score" | "Song"
type Sheet = "sounds" | "save" | "help" | "track" | "groove" | "ideas" | "leave" | "commands" | "listen" | null
type Cue = EventLabel & { kind?: "demo" | "take" | "edit" }
type Snapshot = { score: Score; cue: Cue; sections: Section[] }
type FileUse = "project" | "Hum" | "Sing"
type Notice = { message: string; alert: boolean; options?: string[] }
const defaults = (s: Score): Cue => ({ title: `${s.style} groove`, code: lines(s)[2] })
const pair = (n: number) => String(n).padStart(2, "0")
const name = (s: Score) => `Disco-Room-${s.style}-${s.bpm}bpm`
const keyOf = (p: PageProps) => p.sessions?.storageKey || p.workspaceId || "device"
const short = (v: string, n = 96) => v.length > n ? v.slice(0, n - 1) + "…" : v
const words = (e: unknown) => e instanceof Error ? e.message : "Something went wrong. Your current loop is unchanged."
const modes: Mode[] = ["Talk", "Hum", "Sing"]
const glyphs: Record<Mode, GlyphName> = { Talk: "mic", Hum: "hum", Sing: "sing" }
function ModeIcon({ mode }: { mode: Mode }) { return <Icon name={glyphs[mode]} size={18} /> }
function Widget({ title, close, children, stopMic }: { title: string; close: () => void; children: ReactNode; stopMic?: () => void }) {
  const panel = useRef<HTMLElement>(null)
  // Capture the opener before React makes the controls behind the sheet inert.
  const [prior] = useState(() => document.activeElement)
  useEffect(() => {
    const first = panel.current?.querySelector<HTMLElement>(".dr-panel-body :is(input:not([type=range]), textarea, button:not(.dr-icon)):enabled")
      ;
    (first || panel.current)?.focus({ preventScroll: true })
  }, [title])
  useEffect(() => () => {
    if (prior instanceof HTMLElement && prior.isConnected) prior.focus({ preventScroll: true })
  }, [prior])
  const keys = (e: ReactKey) => {
    if (e.key !== "Tab") return
    const nodes = panel.current?.querySelectorAll<HTMLElement>("button:enabled,input:enabled,select:enabled,textarea:enabled,a[href]")
    if (!nodes?.length) return
    if ((document.activeElement === nodes[0] && e.shiftKey) || (!e.shiftKey && document.activeElement === nodes[nodes.length - 1])) {
      e.preventDefault();
      nodes[e.shiftKey ? nodes.length - 1 : 0].focus()
    }
  }
  return <div className="dr-shade" onMouseDown={e => { if (e.target === e.currentTarget) close() }}>
    <section className="dr-panel" role="dialog" aria-modal="true" aria-label={title} ref={panel} tabIndex={-1} onKeyDown={keys}>
      <div className="dr-panel-title"><h2>{title}</h2>{stopMic && <button className="dr-glass dr-demo dr-mic-stop" onClick={stopMic}><span className="dr-rec-light" />Stop mic</button>}<IconButton name="close" label="Close panel" onClick={close} /></div>
      <div className="dr-panel-body">{children}</div>
    </section>
  </div>
}
function MenuItem({ icon, title, detail, action, disabled }: { icon: GlyphName; title: string; detail: string; action: () => void; disabled?: boolean }) {
  return <button type="button" className="dr-menu-item" onClick={action} disabled={disabled}><Icon name={icon} size={20} /><span><b>{title}</b><small>{detail}</small></span><Icon name="right" size={15} /></button>
}
function LiveTake({ cap, lane }: { cap: Indicator; lane: Lane }) {
  if (cap.phase === "count") {
    return <div className="dr-count" aria-hidden="true">
      <strong>{cap.beats}</strong>
      <span>{cap.mode === "Hum" ? `Hum ${NAMES[lane].toLowerCase()}` : "Sing after the count"}</span>
    </div>
  }
  const hum = cap.mode === "Hum", trace = cap.trace ?? []
  const tones = trace.map(t => t.pitch).filter(Boolean)
  const middle = tones.length ? (Math.max(...tones) + Math.min(...tones)) / 2 : 60
  const span = tones.length ? Math.max(10, Math.max(...tones) - Math.min(...tones)) : 10
  const path = trace.map((t, i) => {
    if (hum && !t.pitch) return ""
    const x = Math.round(t.at * 800)
    const height = Math.max(.6, Math.round(20 * t.level))
    const y = 24 + Math.round(38 * (middle - t.pitch) / span)
    return hum ? `M${x} ${y}h${Math.max(2, Math.round(800 * ((trace[i + 1]?.at ?? cap.progress) - t.at)))}` : `M${x} ${24 - height}v${2 * height}`
  }).join("")
  return <div className="dr-trace" aria-hidden="true">
    <span><i className="dr-rec-light" />{hum ? NAMES[lane] : "Vocal"}<b>{hum ? cap.pitch || "—" : `Bar ${Math.min(4, 1 + Math.floor(cap.progress * 4))} / 4`}</b></span>
    <svg viewBox="0 0 800 48" preserveAspectRatio="none">
      {Array.from({ length: 17 }, (_, i) => <path key={i} d={`M${i * 50} 0v48`} stroke={i % 4 ? "#ffffff21" : "#ffffff77"} strokeWidth={i % 4 ? 1 : 1.5} />)}
      <path d="M0 24H800" stroke="#ffffff38" />
      <path d={path} fill="none" stroke={hum ? "#8fffe8" : "#ffb7dc"} strokeWidth={hum ? 4.4 : 2.9} strokeLinecap="round" />
      <path d={`M${800 * cap.progress} 0v48`} stroke="white" strokeWidth="2" />
    </svg>
  </div>
}
function MicFeedback({ cap, stop, cancel, arm, lane, empty }: { cap: Indicator; stop: () => void; cancel: () => void; arm: (v: "Sing" | "Hum") => void; lane: Lane; empty: boolean }) {
  const waiting = cap.phase === "request", count = cap.phase === "count"
  if (cap.handsFree && cap.mode === "Talk" && !waiting) return <div className="dr-capturing dr-listening">
    <span className="dr-rec-light" />
    <div className="dr-cap-info"><b>{cap.speaking ? "Hearing you…" : "Hands-free · listening"}</b>
      <small>{(cap.seconds ?? 0) < 12 ? `Mic turns off in ${cap.seconds} s` : empty ? "Try “add chords”, “organ” or “add drums”" : "Pause between directions · say “stop listening” to end"}</small>
    </div>
    <div className="dr-meter" aria-hidden="true">{Array.from({ length: 19 }, (_, i) => <i key={i} style={{ height: `${3 + cap.level * (9 + 18 * Math.abs(Math.sin(17 * i + cap.level * 21)))}px` }} />)}</div>
    <button className="dr-soft" onClick={() => arm("Hum")}><Icon name="hum" size={15} />Hum</button>
    <button className="dr-soft" onClick={() => arm("Sing")}><Icon name="sing" size={15} />Sing</button>
    <button className="dr-bright" aria-label="Stop listening" onClick={cancel}><Icon name="stop" size={13} />Stop mic</button>
  </div>
  const title = waiting ? "Waiting for microphone…" : count ? `Get ready · ${cap.beats}` : cap.mode === "Talk" ? "Say one direction" : cap.mode === "Hum" ? lane === "bass" ? "Hum a bass line" : lane === "arp" ? "Hum an arpeggio" : "Hum a melody" : "Sing your part"
  return <div className="dr-capturing">
    <div className="dr-cap-fill" style={{ width: `${100 * cap.progress}%` }} />
    <span className="dr-rec-light" /><div className="dr-cap-info"><b aria-live="polite">{title}{cap.pitch ? "  ·  " + cap.pitch : ""}</b>
      <small>{waiting ? "Allow access in OpenWork" : count ? "Use headphones · start after the count" : cap.mode === "Talk" ? "Try “organ”, “mute drums” or “more swing”" : "Up to four bars · tap Done to finish early"}</small></div>
    <div className="dr-meter" aria-hidden="true">{Array.from({ length: 19 }, (_, i) => <i key={i} style={{ height: `${3 + cap.level * (9 + 18 * Math.abs(Math.sin(17 * i + cap.progress * 21)))}px` }} />)}</div>
    {!waiting && !count && <button className="dr-bright" onClick={stop}><Icon name="stop" size={13} />Done</button>}
    <IconButton name="close" label="Cancel microphone" onClick={cancel} />
  </div>
}
function Bpm({ bpm, onSet, locked }: { bpm: number; onSet: (n: number) => void; locked: boolean }) {
  const [text, setText] = useState(String(bpm))
  useEffect(() => setText(String(bpm)), [bpm])
  function commit(v: number) {
    const value = clamp(Math.round(v || bpm), 55, 175)
    setText(String(value));
    if (value !== bpm) onSet(value)
  }
  return <div className="dr-tempo">
    <button aria-label="Slower" disabled={locked} onClick={() => commit(bpm - 1)}><Icon name="minus" size={13} /></button>
    <label><input type="text" inputMode="numeric" maxLength={3} value={text} disabled={locked} aria-label="Tempo in BPM" onChange={e => setText(e.target.value.replace(/\D/g, ""))} onFocus={e => e.currentTarget.select()} onBlur={() => commit(Number(text))} onKeyDown={e => {
      if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur() }
      if (e.key === "ArrowUp" || e.key === "ArrowDown") { e.preventDefault(); commit(bpm + (e.key === "ArrowUp" ? 1 : -1)) }
    }} /><span>BPM</span></label>
    <button aria-label="Faster" disabled={locked} onClick={() => commit(bpm + 1)}><Icon name="plus" size={13} /></button>
  </div>
}

function Studio(props: PageProps) {
  const storage = keyOf(props)
  const [initial] = useState(() => restore(storage))
  const [score, setScore] = useState(initial.score)
  const [sections, setSections] = useState(initial.sections)
  const [section, setSection] = useState(-1)
  const [cue, setCue] = useState<Cue>(() => defaults(score))
  const [band] = useState(() => new Transport(score))
  const [playing, setPlaying] = useState(false)
  const [pos, setPos] = useState(0), [queued, setQueued] = useState(false)
  const [tab, setTab] = useState<Tab>("Mixer")
  const [track, setTrack] = useState<Id>("lead")
  const [sheet, setSheet] = useState<Sheet>(null)
  const [input, setInput] = useState(""), [notice, setNotice] = useState<Notice | null>(null)
  const [cap, setCap] = useState<Indicator | null>(null)
  const [quietStart, setQuietStart] = useState(false)
  const [allowTakes, setAllowTakes] = useState(false)
  const [tour, setTour] = useState(false)
  const [voices, setVoices] = useState(true)
  const [dialogue, setDialogue] = useState<(Guide & EventLabel)[]>([])
  const [bars, setBars] = useState(demoBars(false))
  const [theater, setTheater] = useState(false)
  const [liveNotes, setLiveNotes] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [rendered, setRendered] = useState(0)
  const [recordSeconds, setRecordSeconds] = useState<number | null>(null)
  const [sync, setSync] = useState(false), [raw, setRaw] = useState(false), [motion, setMotion] = useState(true)
  const [buried, setBuried] = useState(false)
  const [saved, setSaved] = useState<Take | null>(null)
  const stage = useRef<HTMLCanvasElement>(null), root = useRef<HTMLDivElement>(null), field = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => fitPanel(root.current), [])
  const file = useRef<HTMLInputElement>(null), fileUse = useRef<FileUse>("project")
  const state = useRef<Snapshot>({ score, cue, sections }), live = useRef(true), visibleMotion = useRef(motion)
  const performing = useRef<Snapshot | null>(null), beforeDemo = useRef<Snapshot | null>(null)
  // Audio is scheduled ahead. On-screen notes, sections and captions must
  // instead change on the tick the listener is actually hearing.
  const onTick = useRef<((i: number) => void) | null>(null)
  const back = useRef<Snapshot[]>([]), forward = useRef<Snapshot[]>([])
  const combine = useRef({ what: "", when: 0 }), oldVolume = useRef(.72)
  const mic = useRef<Input | null>(null), host = useRef(props), clip = useRef<Performance | null>(null), clipAt = useRef(0)
  const inTour = useRef(false), popup = useRef(0), timer = useRef(0)
  const spokenChords = useRef<{ names: string[]; time: number }>({ names: [], time: 0 })
  const phrase = useRef(0)
  const autoTakes = useRef(false)
  const humLane = useRef<Lane>("lead"), lastFocus = useRef<Id[]>([])
  const settings = useRef({ sync, raw })
  settings.current = { sync, raw }
  const locked = !!cap && !(cap.handsFree && cap.mode === "Talk" && cap.phase === "capture")
  const isPlaying = useRef(false), errorSaving = useRef(false), waitingForPlay = useRef(false)
  host.current = props;
  visibleMotion.current = motion
  const step = mod(pos, 64), chordIndex = step >> 4
  const close = () => setSheet(null)
  function flash(message: string, alert = false, options?: string[]) {
    if (!live.current) return
    clearTimeout(popup.current);
    setNotice({ message, alert, options })
    popup.current = window.setTimeout(() => setNotice(null), options ? 11000 : alert ? 6600 : 3200)
  }
  function problem(e: unknown) { flash(words(e), true) }
  function show(next: Pick<Snapshot, "score" | "cue"> & Partial<Pick<Snapshot, "sections">>) {
    state.current = { sections: state.current.sections, ...next }
    setScore(next.score);
    setCue(next.cue);
    setSections(state.current.sections)
  }
  function endTour() {
    if (inTour.current) {
      band.narrate([]);
      setDialogue([])
      if (band.song.score !== state.current.score) band.update(state.current.score, "now")
    }
    onTick.current = null
    inTour.current = false;
    beforeDemo.current = null;
    setTour(false);
    band.beforeStep = null;
    band.cancelFinish()
    if (performing.current) {
      performing.current = null;
      setSection(-1)
    }
  }
  function remember(prev: Snapshot, group?: string) {
    const time = performance.now()
    if (!group || group !== combine.current.what || time - combine.current.when > 620) {
      back.current.push(prev)
      if (back.current.length > 48) back.current.shift()
      const takes = new Set<Take>()
      for (let j = back.current.length - 1; j >= 0; j--) {
        const t = back.current[j].score.take
        if (t) takes.add(t)
        if (takes.size > 6) {
          back.current.splice(0, j + 1);
          break
        }
      }
    }
    combine.current = { what: group ?? "", when: time }
    forward.current = []
  }
  function apply(next: Score, info: Cue, now = false, group?: string, parts?: Section[]) {
    if (!live.current) return
    if (mic.current && !mic.current.listening) {
      flash("Finish or cancel the microphone first.");
      return
    }
    if (next === state.current.score) {
      flash("Already set.");
      return
    }
    if (next.take && next.parts.voice.on) processVoice(next)
    phrase.current++
    const previous = performing.current ?? state.current
    endTour()
    remember(previous, group)
    show({ score: next, cue: info, sections: parts ?? state.current.sections });
    band.update(next, now ? "now" : settings.current.sync ? "bar" : "beat")
    setNotice(null)
  }
  const modify: Modify = (title, edit, now, group) => {
    try {
      const prev = state.current.score, next = copyScore(prev)
      edit(next)
      const code = changes(next, prev)
      if (!code) return
      apply(next, { title, code }, now, group)
    } catch (e) { problem(e) }
  }
  function history(redo = false) {
    if (mic.current && !mic.current.listening) return
    const src = redo ? forward : back, dest = redo ? back : forward
    const next = src.current.pop()
    if (!next) {
      flash(`Nothing to ${redo ? "redo" : "undo"}.`);
      return
    }
    phrase.current++;
    endTour();
    combine.current.what = "";
    lastFocus.current = [];
    spokenChords.current.names = [];
    dest.current.push(state.current)
    show(next);
    band.update(next.score, "now");
    setNotice(null)
    flash(`${redo ? "Restored" : "Undid"} · ${short(redo ? next.cue.title : dest.current.at(-1)!.cue.title, 54)}`)
  }
  function persist(value: Score, parts: Section[]) {
    const ok = autosave(value, storage, parts)
    if (!ok && !errorSaving.current) {
      errorSaving.current = true;
      flash("Local saving is unavailable. Export the project to keep your loop.", true)
    }
  }
  useEffect(() => {
    if (tour || section >= 0) return
    const id = window.setTimeout(() => persist(score, sections), 150)
    return () => clearTimeout(id)
  }, [score, storage, tour, sections, section])
  useEffect(() => {
    live.current = true
    const stopDraw = stage.current ? startProjection(stage.current, band, () => visibleMotion.current) : () => { }
    let id = 0, last = -1, prevQueue = false, recSecond = -1
    function frame() {
      if (!live.current) return
      const current = Math.floor(band.clock().step)
      if (current !== last) {
        last = current;
        setPos(current);
        if (band.playing) onTick.current?.(current)
      }
      const q = !onTick.current && (band.queued !== null || band.clock().song !== band.song)
      if (prevQueue !== q) {
        prevQueue = q;
        setQueued(q)
      }
      if (isPlaying.current !== band.playing) {
        isPlaying.current = band.playing;
        setPlaying(band.playing)
      }
      if (clip.current) {
        const sec = Math.floor((performance.now() - clipAt.current) / 1000)
        if (sec !== recSecond) {
          setRecordSeconds(sec);
          recSecond = sec
        }
      } else recSecond = -1
      id = requestAnimationFrame(frame)
    }
    id = requestAnimationFrame(frame)
    const onExit = () => { if (!document.fullscreenElement) setTheater(false) }
    document.addEventListener("fullscreenchange", onExit)
    // A tab reload may never unmount the React tree. Flush debounced edits
    // before suspension or navigation, without saving a play-through preview.
    const flush = () => {
      const current = beforeDemo.current ?? performing.current ?? state.current
      autosave(current.score, storage, current.sections)
    }
    const onHide = () => { if (document.hidden) flush() }
    window.addEventListener("pagehide", flush)
    document.addEventListener("visibilitychange", onHide)
    return () => {
      live.current = false;
      phrase.current++;
      stopDraw();
      cancelAnimationFrame(id);
      document.removeEventListener("fullscreenchange", onExit)
      window.removeEventListener("pagehide", flush)
      document.removeEventListener("visibilitychange", onHide)
      clearTimeout(popup.current);
      clearTimeout(timer.current)
      mic.current?.cancel();
      mic.current = null
      clip.current?.cancel();
      clip.current = null
      flush()
      queueMicrotask(() => { if (!live.current) void band.dispose() })
    }
  }, [band, storage])
  async function play(from?: number) {
    if (waitingForPlay.current) return
    waitingForPlay.current = true
    try { await band.play(from) } catch (e) {
      if (live.current) {
        endTour();
        problem(e)
      }
    } finally { waitingForPlay.current = false }
  }
  function pause(reset = false) {
    if (mic.current && !mic.current.listening) { cancelMic() }
    if (reset && performing.current) {
      stopSong();
      return
    }
    band.pause(reset)
    if (reset) endTour()
  }
  const toggle = () => {
    if (mic.current && !mic.current.listening) {
      mic.current.stop();
      return
    }
    if (band.playing) pause(); else void play()
  }
  function restart() {
    if (performing.current) {
      stopSong();
      runSong();
      return
    }
    const playing = band.playing;
    pause(true);
    if (playing) void play(0)
  }
  function editSections(parts: Section[], title: string) {
    if (performing.current || mic.current || !live.current) return
    if (loopCount(parts) > MAX_LOOPS) {
      flash("A song holds up to 40 bars.", true);
      return
    }
    endTour();
    remember(state.current)
    show({ score: state.current.score, cue: { title, code: `${parts.length} sections  ·  ${4 * loopCount(parts)} bars  ·  ${playingTime(parts, state.current.score.bpm)}` }, sections: parts })
    setNotice(null)
  }
  function stopSong() {
    const original = performing.current
    if (!original) return
    band.pause(true);
    endTour()
    band.update(original.score);
    show(original)
  }
  function runSong() {
    if (performing.current) {
      stopSong();
      return
    }
    if (mic.current) return
    try {
      const original = beforeDemo.current ?? state.current
      const runs = order(original.sections, original.score)
      phrase.current++;
      close();
      setNotice(null);
      band.pause(true);
      endTour();
      lastFocus.current = []
      performing.current = original
      let previous = -1
      const runIndex = (i: number) => Math.min(runs.length - 1, Math.floor(i / 64))
      const change = onTick.current = (i: number) => {
        const index = runIndex(i)
        if (previous === index) return
        const run = runs[index], prev = previous < 0 ? original.score : runs[previous].score
        previous = index;
        setSection(run.section)
        show({ score: run.score, cue: { title: run.name, code: changes(run.score, prev) || lines(run.score)[2] } })
      }
      change(0);
      band.update(runs[0].score)
      band.beforeStep = i => runs[runIndex(i)].score
      band.finishAfter(runs.length * 64, () => {
        if (live.current) {
          stopSong();
          flash("Song finished. Your loop is ready.")
        }
      })
      void play(0)
    } catch (e) {
      stopSong();
      problem(e)
    }
  }
  async function runDemo() {
    if (inTour.current) {
      endTour();
      flash("Demo ended. Keep editing, or undo to restore your loop.");
      return
    }
    if (mic.current) return
    const token = ++phrase.current, original = state.current
    close();
    setNotice(null);
    band.pause(true);
    lastFocus.current = []
    let samples: DemoInputs | undefined
    if (!original.score.take || original.score.take.example) {
      try { samples = await example(await band.unlock()) }
      catch {/* Hosts without an MP3 decoder can still play the instrumental tour. */ }
    }
    if (!live.current || token !== phrase.current || state.current !== original || band.playing || mic.current) return
    beforeDemo.current = state.current
    remember(state.current)
    const list = stageTour(state.current.score, samples)
    const spoken = (samples?.guides ?? []).map(line => {
      const { title, code } = list.find(x => x.at === line.bar * 16)!
      return { ...line, title, code }
    })
    setDialogue(spoken)
    if (voices) band.narrate(spoken)
    const duration = demoBars(!!samples)
    setBars(duration)
    setTour(true);
    inTour.current = true
    const start = list[0]
    show({ score: start.score, cue: { title: start.title, code: start.code, kind: "demo" } })
    band.update(start.score)
    const eventAt = (i: number) => {
      let idx = list.length - 1
      while (idx > 0 && list[idx].at > i) idx--
      return list[idx]
    }
    band.beforeStep = i => eventAt(i).score
    onTick.current = i => {
      const e = eventAt(i)
      if (e.score !== state.current.score) show({ score: e.score, cue: { title: e.title, code: e.code, kind: "demo" } })
      if (i >= duration * 16) {
        endTour();
        flash("The demo loop is yours to edit. Undo restores your previous loop.");
        return
      }
    }
    void play(0)
  }
  function submit(text: string, voice = false) {
    if (!text.trim() || (mic.current && !mic.current.listening)) return
    try {
      phrase.current++
      if (!voice) spokenChords.current.names = []
      const songCommand = text.trim().toLowerCase()
      if (/^(?:build (?:a )?song|arrange (?:the )?song|save (?:this )?(?:loop|section)|play (?:the )?song|stop (?:the )?song)$/.test(songCommand)) {
        const { score, sections } = state.current
        if (mic.current) throw Error("Turn off the microphone before arranging.")
        if (songCommand.startsWith("play")) { if (!performing.current) runSong(); else if (!band.playing) void play() }
        else if (songCommand.startsWith("stop")) stopSong()
        else if (performing.current) throw Error("Stop the song before changing sections.")
        else if (songCommand.startsWith("save")) editSections([...sections, snapshot(score, `Part ${sections.length + 1}`)], "Section added")
        else if (sections.length) throw Error("You already have a song. Use Save loop to add another section.")
        else editSections(buildSong(score), "Built a 24-bar song")
        setTab("Song");
        setInput("");
        close();
        return
      }
      const spoken = songCommand.replace(/[.!?]$/, "").replace(/^(?:i(?:'m|’m| am) going to |i want to |can i |let me |please )/, "")
      if (/^(?:sing|sing (?:something|a part|a vocal|some lyrics)|record (?:my |the |a |some |me )?(?:vocals?|voice(?: singing)?|singing|vocal take))$/.test(spoken)) {
        special("Record vocals")
        if (!voice) setInput("")
        return
      }
      if (/^(?:hum(?: (?:you )?(?:(?:a|an|my|the) )?(?:melody|tune|lead|bass|bass ?line|arp|arpeggio))?|stop listening|finish chords|chord [a-g][#b]?(?:maj7|m7|m)?)$/i.test(spoken)) {
        special(spoken === "hum" ? "Hum a melody" : spoken.startsWith("chord ") ? text.trim() : spoken)
        if (!voice) setInput("")
        return
      }
      const edit = direct(text, state.current.score, lastFocus.current)
      if (edit.focus) lastFocus.current = edit.focus
      if (edit.transport === "undo" || edit.transport === "redo") history(edit.transport === "redo")
      else if (edit.transport === "play") void play()
      else if (edit.transport === "stop") pause(true)
      else if (edit.transport === "restart") restart()
      else {
        if (edit.score === state.current.score) flash(`${short(edit.title, 48)} · already set`)
        else apply(edit.score, { title: edit.title, code: edit.code, kind: "edit" })
        if (!band.playing) void play()
      }
      if (!voice) {
        setInput("");
        close()
      }
    } catch (e) {
      if (voice) {
        flash(words(e), true);
        return
      }
      flash(words(e), true, ["Try examples", "Ask OpenWork"]);
      field.current?.focus()
    }
  }
  function special(text: string) {
    const cmd = text.toLowerCase()
    if (cmd === "stop listening") {
      cancelMic();
      close();
      flash("Microphone off.");
      return
    }
    if (cmd.startsWith("hum ") || cmd.startsWith("record ")) {
      const mode = cmd.startsWith("hum ") ? "Hum" : "Sing"
      const lane = cmd.includes("bass") ? "bass" : cmd.includes("arp") ? "arp" : "lead"
      if (mic.current?.listening) startMic(mode, false, lane)
      else flash(`Tap to start a ${mode === "Sing" ? "vocal" : NAMES[lane].toLowerCase()} take.`, false, [mode === "Hum" ? "Hum " + NAMES[lane] : "Sing"])
      close();
      return
    }
    if (cmd === "finish chords") {
      spokenChords.current.names = [];
      close();
      flash("Progression set.");
      return
    }
    const now = performance.now(), progress = spokenChords.current
    const label = text.slice(6)
    const next = now - progress.time > 14000 || progress.names.length >= 4 ? [label] : [...progress.names, label]
    const chordNames = readChords(next.join(" "))
    spokenChords.current = { names: next, time: now }
    const result = direct(chordNames.join(" "), state.current.score)
    lastFocus.current = ["keys"]
    if (result.score !== state.current.score) {
      apply(result.score, { title: `Chord ${next.length} · ${label}`, code: lines(result.score)[2], kind: "take" })
    }
    if (!band.playing) void play()
    flash(next.length === 4 ? "Four chords set." : `${label} · say the next chord or “finish chords”.`)
    if (!mic.current?.listening) close()
  }
  async function hear(take: Take) {
    const id = ++phrase.current, session = mic.current
    const current = () => live.current && id === phrase.current && !document.hidden && session === mic.current && (!session || session.listening)
    try {
      await prepareRecognizer()
      if (!current()) return
      const heard = recognize(take.data, take.rate), best = heard[0]
      const jam = !!session?.listening
      // Split long requests only between audio ticks. A newer direction,
      // a closed mic session, or a hand edit invalidates a pending result.
      const pair = await recognizePair(take.data, take.rate, heard, () => new Promise(resolve => window.setTimeout(() => resolve(current()), 9)))
      if (!current()) return
      if (pair && pair.confidence >= .58) {
        const name = pair.names.join(" ")
        spokenChords.current.names = []
        if (pair.confidence >= pairThreshold) submit(name, true)
        else flash("Two bars each?", false, [name, ...heard.filter(z => z.phrase.startsWith("Chord ")).slice(0, 1).map(z => z.phrase)])
        return
      }
      if (jam && !best.phrase) return
      const capture = isTakeRequest(best.phrase)
      // Let even a tentative request to end hands-free mode release the mic.
      // Starting a take always requires a confident match or an explicit tap.
      const threshold = requiredConfidence(best.phrase, jam)
      if (jam && capture && best.confidence >= .65) {
        const replacing = best.phrase === "Record vocals" && state.current.score.take && !state.current.score.take.example
        if (!autoTakes.current || replacing || best.confidence < threshold) {
          flash(replacing ? "Replace your vocal?" : "Tap to start the count-in.", false, [best.phrase])
          return
        }
      }
      if (!best.phrase || best.confidence < threshold) {
        if (jam && best.confidence < .28) return
        const options = heard.filter(z => z.phrase).slice(0, 3).map(z => z.phrase)
        flash("I’m not sure which change you meant.", true, options);
        return
      }
      if (!best.phrase.startsWith("Chord ")) spokenChords.current.names = []
      submit(best.phrase, true)
    } catch (e) { if (current()) problem(e) }
  }
  function process(mode: Mode, take: Take) {
    if (!live.current) return
    const prev = state.current.score
    if (mode === "Talk") {
      void hear(take);
      return
    }
    const next = copyScore(prev)
    if (mode === "Hum") {
      const lane = humLane.current
      const notes = melodyFrom(take, next.chords, !settings.current.raw, lane)
      setNotes(next, lane, notes)
      const preview = notes.slice(0, 3).map(n => `[${n.at}, ${n.midi}, ${n.len}, ${Number(n.vel.toFixed(2))}]`).join(", ")
      const fn = lane === "lead" ? "notes(" : `pitches("${lane}", `
      apply(next, { kind: "take", title: `Your hum · ${notes.length} ${notes.length === 1 ? "note" : "notes"} · ${NAMES[lane]}`, code: `${fn}[${preview}${notes.length > 3 ? ", …" : ""}])` }, true)
      lastFocus.current = [lane]
      setTrack(lane)
    } else {
      next.take = take;
      partOn(next, "voice", true)
      apply(next, { kind: "take", title: "Your vocal · " + (take.data.length / take.rate).toFixed(1) + " s", code: `vocal("${next.vocal}")  ·  ${take.bpm} BPM` }, true)
      setTrack("voice");
      lastFocus.current = ["voice"]
    }
    if (!band.playing) void play(take.offset)
  }
  function cancelMic() {
    phrase.current++
    const current = mic.current;
    mic.current = null;
    current?.cancel();
    setCap(null);
    setNotice(null)
  }
  function startMic(mode: Mode, handsFree = false, lane: Lane = "lead") {
    phrase.current++
    humLane.current = lane
    if (mic.current?.listening && mode !== "Talk") {
      close();
      setNotice(null);
      void mic.current.arm(mode, state.current.score);
      return
    }
    if (mic.current) {
      mic.current.stop();
      return
    }
    // OpenWork mounts its consent dialog at the document root, outside of
    // our full-screen subtree. Reveal it without deferring the user gesture.
    if (document.fullscreenElement === root.current) takeStage()
    const fromSilence = handsFree && quietStart
    autoTakes.current = handsFree && allowTakes;
    setAllowTakes(false)
    let ready = false
    // A song audition shows temporary section scores. Return to the working
    // loop before recording, even if the incoming permission request fails.
    if (performing.current) stopSong()
    if (handsFree && tab === "Song") setTab("Mixer")
    close();
    endTour();
    setNotice(null);
    setQuietStart(false)
    const current: Input = new Input(mode, band, state.current.score, value => {
      if (!live.current || current !== mic.current) return
      setCap(value)
      // Never change the mix if the member cancels the permission prompt.
      if (!ready && fromSilence && value?.phase === "capture" && current.listening) {
        ready = true
        band.pause(true);
        lastFocus.current = [];
        spokenChords.current.names = []
        const next = direct("Start empty", state.current.score)
        if (next.score !== state.current.score) apply(next.score, { title: "Start from silence", code: "All tracks muted · say “add chords”" }, true)
      }
      if (value === null) mic.current = null
    }, value => host.current.reportRecording(value), (take, source) => {
      if (!live.current) return
      try { process(source, take) } catch (e) { problem(e) }
    }, message => {
      if (mic.current === current) mic.current = null
      if (live.current) flash(message, !message.startsWith("Hands-free session"), handsFree ? undefined : mode === "Talk" ? ["Try examples"] : ["Load audio"])
    }, handsFree)
    fileUse.current = mode === "Talk" ? "Hum" : mode;
    mic.current = current
    void current.begin()
  }
  function load(mode: FileUse, lane: Lane = "lead") {
    if (mic.current?.listening) cancelMic()
    if (mic.current || !file.current) return
    humLane.current = lane
    fileUse.current = mode;
    file.current.accept = mode === "project" ? ".json,application/json" : "audio/*"
    file.current.value = "";
    file.current.click()
  }
  async function fileIn(f: File) {
    const kind = fileUse.current
    try {
      if (kind === "project") {
        if (f.size > 6000000) throw Error("The project is larger than 6 MB.")
        const value = parseProject(await f.text())
        if (!live.current) return
        close();
        pause(true);
        apply(value.score, { title: "Project opened", code: lines(value.score)[2] }, false, undefined, value.sections);
        setSaved(value.score.take)
      } else {
        const ctx = await band.unlock()
        const take = await importClip(ctx, f, state.current.score)
        if (!live.current) return
        close();
        process(kind, take)
      }
    } catch (e) {
      close();
      flash(e instanceof SyntaxError ? "Choose a valid Disco Room project." : words(e), true)
    }
  }
  function toggleFilm() {
    close()
    if (clip.current) {
      clip.current.stop();
      return
    }
    void (async () => {
      try {
        if (!band.playing) await play()
        if (!live.current || !stage.current || !band.playing) return
        const rec = new Performance((blob, ext) => {
          clip.current = null;
          setRecordSeconds(null)
          if (live.current) {
            download(blob, `${name(state.current.score)}-live.${ext}`);
            flash("Projection and audio exported.")
          }
        }, msg => {
          clip.current = null;
          setRecordSeconds(null);
          flash(msg, true)
        })
        clip.current = rec;
        clipAt.current = performance.now()
        rec.start(stage.current, band);
        setRecordSeconds(0)
      } catch (e) {
        clip.current?.cancel();
        clip.current = null;
        setRecordSeconds(null);
        problem(e)
      }
    })()
  }
  async function output(kind: "wav" | "midi" | "project" | "voice" | "songWav" | "songMidi") {
    if (exporting) return
    const { score: s, sections } = kind === "project" && performing.current ? performing.current : state.current
    setExporting(true);
    setRendered(0);
    close()
    try {
      if (kind === "wav" || kind === "songWav") {
        if (!s.volume || kind === "wav" && !IDS.some(id => s.parts[id].on && s.parts[id].gain)) throw Error("Turn on a track and raise the volume before exporting.")
        const progress = (n: number) => { if (live.current) setRendered(Math.floor(n * 100)) }
        const data = kind === "wav" ? await renderLoop(s, 1, 48000, progress) : await renderSong(s, sections, 48000, progress)
        if (!live.current) return
        if (!data[0].some(x => Math.abs(x) > .0001)) throw Error("No audible notes. Add some steps before exporting.")
        download(new Blob([wave(data)], { type: "audio/wav" }), name(s) + (kind === "wav" ? ".wav" : "-song.wav"))
      }
      if (kind === "midi") download(new Blob([midi(s)], { type: "audio/midi" }), name(s) + ".mid")
      if (kind === "songMidi") download(new Blob([midi(s, sections)], { type: "audio/midi" }), name(s) + "-song.mid")
      if (kind === "project") {
        download(new Blob([project(s, sections)], { type: "application/json" }), name(s) + ".json");
        setSaved(s.take)
      }
      if (kind === "voice" && s.take) download(new Blob([wave([s.take.data], s.take.rate, false)], { type: "audio/wav" }), name(s) + "-vocal.wav")
      flash(kind === "project" ? "Project exported." : "Export ready.")
    } catch (e) { problem(e) } finally { if (live.current) setExporting(false) }
  }
  function takeStage() {
    if (theater) {
      if (document.fullscreenElement === root.current) void document.exitFullscreen().catch(() => { })
      setTheater(false)
    } else {
      setTheater(true)
      const target = root.current
      if (target && target.requestFullscreen && document.fullscreenEnabled) void target.requestFullscreen().catch(() => { })
    }
  }
  function leave() {
    if (theater) {
      takeStage();
      return
    }
    if (clip.current || mic.current || score.take && !score.take.example && score.take !== saved) {
      setSheet("leave");
      return
    }
    props.close()
  }
  function chooseGroove(style: Style) {
    lastFocus.current = [];
    modify(`${style} groove`, s => changeStyle(s, style, false));
    if (sheet === "groove") close()
  }
  function inspect(id: Id) {
    lastFocus.current = [id];
    setTrack(id);
    setSheet("track")
  }
  const escape = () => {
    if (sheet) close(); else if (mic.current) cancelMic(); else if (notice) setNotice(null); else if (theater) takeStage()
  }
  const shortcuts = useRef<(e: KeyboardEvent) => void>(() => { })
  shortcuts.current = e => {
    if (e.defaultPrevented || e.repeat || e.isComposing) return
    if (e.key === "Escape" && (root.current?.contains(document.activeElement) || document.activeElement === document.body) && !document.fullscreenElement) {
      escape();
      return
    }
    if (sheet) return
    const el = e.target as HTMLElement
    if (el !== document.body && el !== document.documentElement && !root.current?.contains(el)) return
    if (el.closest("input,textarea,select,[contenteditable=true]")) return
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
      e.preventDefault();
      history(e.shiftKey);
      return
    }
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
    if (e.code === "Space" && !el.closest("button")) {
      e.preventDefault();
      toggle()
    }
    if (e.key === "/" && !mic.current) {
      e.preventDefault();
      field.current?.focus()
    }
    if (e.key === "n") {
      e.preventDefault();
      setLiveNotes(v => !v)
    }
    if (e.key === "f" && !mic.current) {
      e.preventDefault();
      takeStage()
    }
  }
  useEffect(() => {
    const handler = (e: KeyboardEvent) => shortcuts.current(e)
    window.addEventListener("keydown", handler)
    return () => window.removeEventListener("keydown", handler)
  }, [])
  const wake = () => {
    setBuried(false);
    clearTimeout(timer.current)
    if (theater) timer.current = window.setTimeout(() => { if (!root.current?.querySelector("input:focus")) setBuried(true) }, 3500)
  }
  useEffect(() => {
    wake();
    return () => clearTimeout(timer.current)
  }, [theater])
  const panelTitle = sheet === "sounds" ? "Sound & visuals" : sheet === "save" ? "Export & open" : sheet === "help" ? "How to play" : sheet === "track" ? NAMES[track] : sheet === "ideas" ? "Ask OpenWork" : sheet === "groove" ? "Choose a groove" : sheet === "leave" ? "Before you leave" : sheet === "listen" ? "Hands-free jam" : "Voice commands"
  const elapsed = tour ? Math.min(bars, Math.floor(pos / 16) + 1) : 0
  const sample = tour && score.parts.voice.on ? score.take?.example : undefined
  // Spoken requests begin before their downbeat. Show the matching code as
  // a preview and keep it visible right through the gap after the last word.
  const line = tour && voices ? dialogue.find(l => pos >= l.step && pos < Math.max(l.bar * 16, l.step + l.duration * 116 / 15)) : undefined
  const caption = line ?? cue
  const incoming = !!line && pos < line.bar * 16
  function openIdeas() {
    if (mic.current) return
    if (theater) takeStage()
    // A proposed change must refer to one stable score, even mid-demonstration.
    if (inTour.current || performing.current) pause()
    setNotice(null);
    setSheet("ideas")
  }
  function option(x: string) {
    setNotice(null)
    if (x === "Try examples") setSheet("commands")
    else if (x === "Ask OpenWork") openIdeas()
    else if (x === "Load audio") load(fileUse.current, humLane.current)
    else if (x === "Sing") startMic(x)
    else if (["Hum Bass", "Hum Arp", "Hum Lead"].includes(x)) startMic("Hum", false, x.slice(4).toLowerCase() as Lane)
    else if (x.startsWith("Chord ") || x.startsWith("Hum ") || ["Record vocals", "Stop listening", "Finish chords"].includes(x)) special(x)
    else submit(x)
  }
  const displayCue = cue.kind || tour
  const songBars = 4 * loopCount(sections)
  const recording = cap && cap.mode !== "Talk" && cap.phase !== "request"
  return <div ref={root} data-disco-room="" className={`dr-root ${theater ? "dr-theater" : ""} ${buried && theater && !cap && !notice && !sheet ? "dr-hidden" : ""} ${tour || section >= 0 ? "dr-is-demo" : ""}`} tabIndex={-1}
    onPointerMove={theater ? wake : undefined} onPointerDown={theater ? wake : undefined} onFocus={theater ? wake : undefined} onKeyDown={e => { if (e.key === "Escape" && !document.fullscreenElement) { e.preventDefault(); escape() } }}>
    <style>{skin}</style>
    <input ref={file} type="file" hidden aria-label="Import file" onChange={e => { const f = e.target.files?.[0]; if (f) void fileIn(f) }} />
    <div className="dr-layout" data-tab={tab} inert={!!sheet}>
      <header className="dr-top">
        <div className="dr-brand"><Orbit size={31} /><h1>Disco Room</h1><IconButton name="help" label="How to play" disabled={!!cap} size={16} onClick={() => setSheet("help")} /></div>
        <div className="dr-transport">
          <IconButton name="rewind" label="Back to start" disabled={locked} size={16} onClick={restart} />
          <button className="dr-play" aria-label={playing ? "Pause" : "Play"} title={playing ? "Pause · Space" : "Play · Space"} onClick={toggle} disabled={locked}><Icon name={playing ? "pause" : "play"} size={18} /></button>
          <div className="dr-position" title={`Bar ${tour || section >= 0 ? Math.floor(pos / 16) + 1 : chordIndex + 1}, beat ${Math.floor(step % 16 / 4) + 1}`}>
            <div className="dr-beats">{[0, 1, 2, 3].map(n => <i key={n} className={Math.floor(step % 16 / 4) === n ? "now" : ""} />)}</div>
            <span>{pair(tour || section >= 0 ? Math.floor(pos / 16) + 1 : chordIndex + 1)}<em>.</em>{Math.floor(step % 16 / 4) + 1}</span>
          </div>
          <span className="dr-divider" />
          <Bpm bpm={score.bpm} locked={locked} onSet={n => modify(`${n} BPM`, s => s.bpm = n, false, "tempo")} />
        </div>
        <div className="dr-tools">
          {recordSeconds !== null && <button className="dr-recording" title="Stop and save video" aria-label="Stop and save video" onClick={toggleFilm}><i />{pair(Math.floor(recordSeconds / 60))}:{pair(recordSeconds % 60)}</button>}
          <IconButton name="undo" label="Undo" disabled={!back.current.length || locked} onClick={() => history()} />
          <IconButton name="redo" label="Redo" extra="dr-redo" disabled={!forward.current.length || locked} onClick={() => history(true)} />
          <button className="dr-soft dr-export" aria-label={exporting ? `Rendering ${rendered}%` : "Export and open"} disabled={exporting || !!cap} onClick={() => setSheet("save")}>
            {exporting ? <span style={{ display: "inline", fontVariantNumeric: "tabular-nums" }}>{rendered}%</span> : <><Icon name="downfile" size={15} /><span>Export</span></>}
          </button>
          <IconButton name="close" label="Back to chat" onClick={leave} extra="dr-close-page" />
        </div>
      </header>

      <section className="dr-stage" aria-label="Live music projection">
        <canvas ref={stage} aria-label="A three-dimensional tunnel of notes, with a lane for each instrument." />
        <div className="dr-stage-top">
          <div className="dr-flex">
            {cap ? <button className="dr-glass dr-demo dr-mic-stop" onClick={cancelMic} aria-label="Turn off microphone"><span className="dr-rec-light" />{cap.phase === "request" ? "Cancel" : "Stop mic"}</button> : section >= 0 ?
              <button className="dr-glass dr-demo dr-touring" onClick={stopSong}><Icon name="stop" size={13} />End song · {Math.min(songBars, Math.floor(pos / 16) + 1)}/{songBars}</button> :
              <button className={`dr-glass dr-demo ${tour ? "dr-touring" : ""}`} title={tour ? "Keep the current arrangement" : "Hear the groove build one part at a time"} onClick={runDemo}>
                <Icon name={tour ? "stop" : "play"} size={13} />{tour ? `End demo · ${elapsed}/${bars}` : "Play demo"}</button>}
            {tour && dialogue.length ? <button className="dr-glass dr-demo dr-hands" aria-label={voices ? "Mute demo speech" : "Enable demo speech"} title={voices ? "Mute demo speech" : "Enable demo speech"} onClick={() => {
              band.narrate(voices ? [] : dialogue); setVoices(!voices)
            }}><Icon name={voices ? "sound" : "mute"} size={15} /><span>{voices ? "Voices on" : "Voices off"}</span></button> :
              !cap && <button className="dr-glass dr-demo dr-hands" aria-label="Hands-free jam" title="Use several spoken commands in a row" onClick={() => setSheet("listen")}><Icon name="mic" size={14} /><span>Hands-free</span></button>}
          </div>
          <div className="dr-flex">
            {recordSeconds !== null && theater && <button className="dr-recording" onClick={toggleFilm}><i />Stop video</button>}
            {!recording && <button className="dr-glass dr-round dr-note-view" aria-label={liveNotes ? "Hide live notes" : "Show live notes"} aria-pressed={liveNotes} title={liveNotes ? "Hide live notes" : "Show live notes · N"} onClick={() => setLiveNotes(v => !v)}><Icon name="code" size={17} /></button>}
            <button className="dr-glass dr-round" aria-label="Change projection color" disabled={locked} title={`Projection: ${score.scene} · change color`} onClick={() => modify("Change projection", s => s.scene = SCENES[(SCENES.indexOf(s.scene) + 1) % SCENES.length], true)}><Icon name="palette" size={17} /></button>
            <button className="dr-glass dr-round" aria-label={theater ? "Exit full screen" : "Full screen"} title={theater ? "Exit full screen · F" : "Full screen · F"} onClick={takeStage}><Icon name={theater ? "shrink" : "expand"} size={16} /></button>
          </div>
        </div>
        {liveNotes && !recording && <LiveNotes score={band.clock().song.score} step={pos} playing={playing} />}
        {recording && cap.phase === "count" && <LiveTake cap={cap} lane={humLane.current} />}
        <div className={`dr-stage-bottom ${displayCue ? "dr-message" : ""}`}>
          {recording && cap.phase === "capture" ? <LiveTake cap={cap} lane={humLane.current} /> : <div className="dr-message-body" key={caption.title + caption.code} aria-live="polite">
            {line ? <span className={"dr-example dr-speaker-" + line.who}><Icon name="sound" size={15} /><b>Synthetic voice {line.who}</b>{incoming && <em>On bar {line.bar + 1}</em>}</span> :
              sample ? <span className="dr-example"><ModeIcon mode={sample === "hum" ? "Hum" : "Sing"} /><b>Synthetic {sample}</b>{sample === "vocal" && <em>{lyrics[chordIndex]}</em>}</span> :
                queued ? <span className="dr-wait">Next {sync ? "bar" : "beat"}</span> : null}
            <div className="dr-cue-title">{line ? `“${line.title}”` : displayCue && cue.kind !== "take" ? `“${short(cue.title, 78)}”` : short(cue.title, 78)}</div>
            <button className="dr-cue-code" onClick={() => { if (theater) takeStage(); setTab("Score") }} title={caption.code}><code>{short(caption.code, 102)}</code></button>
          </div>}
          <button className="dr-chord-strip" aria-label="Edit chord progression" title="Edit chord progression" disabled={locked} onClick={() => setSheet("sounds")}>
            {score.chords.map((ch, i) => <span className={i === chordIndex ? "dr-lit" : ""} key={i}>{ch}</span>)}
          </button>
        </div>
        {(tour || section >= 0) && <div className="dr-tour-progress" style={{ width: `${Math.min(100, 100 * pos / ((tour ? bars : songBars) * 16))}%` }} />}
      </section>
      <div className="dr-control">
        {notice && <aside role={notice.alert ? "alert" : "status"} className={`dr-status ${notice.alert ? "is-alert" : ""}`}>
          <span>{notice.message}</span>{notice.options?.map(x => <button key={x} onClick={() => option(x)}>{x}</button>)}<IconButton name="close" size={14} label="Dismiss" onClick={() => setNotice(null)} />
        </aside>}
        {cap ? <MicFeedback cap={cap} lane={humLane.current} empty={!IDS.some(id => score.parts[id].on && score.parts[id].gain)} stop={() => mic.current?.stop()} cancel={cancelMic} arm={mode => startMic(mode)} /> : <>
          {theater && <button onClick={toggle} className="dr-play" aria-label={playing ? "Pause" : "Play"}><Icon name={playing ? "pause" : "play"} /></button>}
          <div className="dr-command">
            <button className="dr-talk" aria-label="Talk" title="Speak one short command" onClick={() => startMic("Talk")}><ModeIcon mode="Talk" /><span>Talk</span></button>
            <form onSubmit={e => { e.preventDefault(); submit(input) }}>
              <input ref={field} aria-label="Musical direction" type="text" autoComplete="off" value={input} onFocus={() => { if (notice?.alert) setNotice(null) }} onChange={e => setInput(e.target.value)} maxLength={500} placeholder={'Try “mute drums”'} />
              <IconButton name="sparkle" label="Ask OpenWork" onClick={openIdeas} extra="dr-ai" size={17} />
              <button className="dr-enter" type="submit" aria-label={input.trim() ? "Apply direction" : "Show examples"} title={input.trim() ? "Apply direction · Enter" : "Show examples"} onClick={e => { if (!input.trim()) { e.preventDefault(); setSheet("commands") } }}>
                <Icon name={input.trim() ? "arrow" : "down"} size={17} /></button>
            </form>
          </div>
          <div className="dr-input-modes">
            {modes.slice(1).map(m => <button key={m} aria-label={m} className="dr-mode" title={m === "Hum" ? "Turn a hummed melody into lead notes" : "Record and loop your voice"} onClick={() => startMic(m)}><ModeIcon mode={m} /><span>{m}</span></button>)}
          </div>
        </>}
      </div>
      <div className={`dr-deck ${locked ? "dr-locked" : ""}`} inert={locked}>
        <div className="dr-row">
          <nav aria-label="Music tools">{(["Mixer", "Steps", "Score", "Song"] as Tab[]).map((x, i) => <button className={tab === x ? "selected" : ""} key={x} aria-pressed={tab === x} disabled={x === "Song" && !!cap} title={x === "Song" && cap ? "Stop the mic before arranging" : undefined} onClick={() => setTab(x)}><Icon name={i === 0 ? "mix" : i === 1 ? "seq" : i === 2 ? "code" : "song"} size={16} />{x}</button>)}</nav>
          <div className="dr-flex dr-deck-actions">
            <div className="dr-flex dr-master" style={{ gap: 3 }}>
              <IconButton name={score.volume ? "sound" : "mute"} size={16} label={score.volume ? "Mute master" : "Unmute master"} onClick={() => modify("Master volume", s => {
                if (s.volume) oldVolume.current = s.volume
                s.volume = s.volume ? 0 : oldVolume.current
              }, true)} />
              <Slider title="Master volume" value={score.volume} change={v => modify(`Volume · ${Math.round(v * 100)}%`, s => s.volume = v, true, "master")} />
            </div>
            <span className="dr-divider" />
            <button className="dr-style" onClick={() => setSheet("groove")} aria-label="Choose a groove">{score.style}<Icon name="down" size={13} /></button>
            <IconButton name="shuffle" label="Remix" onClick={() => modify("Remix the groove", remix)} />
            <IconButton name="settings" label="Sound & visuals" onClick={() => setSheet("sounds")} />
          </div>
        </div>
        {tab === "Mixer" ? <Mixer score={score} step={step} playing={playing} modify={modify} edit={inspect} openVoice={() => inspect("voice")} /> :
          tab === "Steps" ? <Sequencer score={score} step={step} playing={playing} modify={modify} edit={inspect} initial={track === "voice" ? "lead" : track} /> :
            tab === "Song" ? <Arranger score={score} sections={sections} update={editSections} load={part => { const s = recall(part, score); apply(s, { title: part.name, code: lines(s)[2] }) }} play={runSong} active={section} step={step} issue={problem} /> :
              <CodeView score={score} apply={s => apply(s, { title: "Live score updated", code: changes(s, score), kind: "edit" })} />}
      </div>
    </div>
    {sheet && <Widget title={panelTitle} close={close} stopMic={cap ? cancelMic : undefined}>
      {sheet === "sounds" && <SoundPanel score={score} modify={modify} pickStyle={chooseGroove} sync={sync} setSync={setSync} raw={raw} setRaw={setRaw} motion={motion} setMotion={setMotion} openFile={load} />}
      {sheet === "track" && <TrackPanel score={score} modify={modify} id={track} load={load} sing={(mode, lane) => startMic(mode, false, lane)} showGrid={() => { setTab("Steps"); close() }} />}
      {sheet === "ideas" && <Ideas sessions={props.sessions} initial={input} score={score}
        guard={clip.current ? "Save your video before opening the chat." : score.take && !score.take.example && score.take !== saved ? "Save the project before opening the chat. Reopen the file to restore your vocal." : ""}
        save={() => clip.current ? toggleFilm() : void output("project")}
        apply={(s, title) => { apply(s, { title, code: changes(s, score), kind: "edit" }); close(); setInput(""); if (!band.playing) void play() }} />}
      {sheet === "groove" && <><p className="dr-body">Start with a four-bar arrangement. Your current vocal stays available in the mixer. Undo returns to your previous loop.</p>
        <div className="dr-presets">{STYLES.map(x => {
          const p = factory(x)
          return <button key={x} onClick={() => chooseGroove(x)}><span>{x}{score.style === x ? <Icon name="check" size={15} /> : null}</span><small>{p.bpm} BPM · {p.keys}</small>
            <div aria-hidden="true">{p.parts.bass.grid.slice(0, 16).split("").map((v, i) => <i key={i} className={v !== "." ? "on" : ""} />)}</div>
          </button>
        })}</div>
        <button className="dr-soft" onClick={() => { modify("Start from silence", s => { for (const id of IDS) s.parts[id].on = false }); close() }}>Start from silence</button>
      </>}
      {sheet === "save" && <><div className="dr-menu">
        <MenuItem icon="hum" title="WAV loop" detail="Four bars · 48 kHz stereo · includes audible vocals" action={() => void output("wav")} />
        <MenuItem icon="keys" title="Multitrack MIDI" detail="Enabled instruments, tempo, swing and chord markers" action={() => void output("midi")} />
        {sections.length > 0 && <>
          <MenuItem icon="song" title="Song WAV" detail={`${songBars} bars · ${playingTime(sections, score.bpm)} plus reverb · 48 kHz stereo`} action={() => void output("songWav")} />
          <MenuItem icon="keys" title="Song MIDI" detail="All sections with instrument tracks and markers" action={() => void output("songMidi")} />
        </>}
        <MenuItem icon="file" title="Save project" detail="Editable loop, song and original vocal take · JSON" action={() => void output("project")} />
        {score.take && <MenuItem icon="mic" title="Dry vocal" detail="Your unprocessed vocal track · mono WAV" action={() => void output("voice")} />}
        {Performance.available() && <MenuItem icon="film" title={clip.current ? "Stop and save video" : "Record performance"} detail="Tunnel and live mix only · up to 3 minutes" action={toggleFilm} />}
        <MenuItem icon="upload" title="Open project" detail="Load a saved Disco Room session" action={() => load("project")} />
        <MenuItem icon="notes" title="Load hum" detail="Detect lead notes in an audio file · up to four bars" action={() => load("Hum")} />
        <MenuItem icon="sing" title="Load vocal" detail="Loop your recording · up to four bars" action={() => load("Sing")} />
      </div><p className="dr-body">The score saves on this device. Microphone audio stays in memory until you leave. Save the project to keep your take.</p></>}
      {sheet === "listen" && <>
        <p className="dr-body">Use headphones. Say {quietStart ? "“add chords”" : "“breakdown”"}, “organ”, “add bass”, then “add drums”. Pause briefly between requests.</p>
        <p className="dr-body">For chords, say “A minor”, pause, then “G major” and “finish chords”. If a match is uncertain, tap a suggestion.</p>
        <p className="dr-body">The mic stays on while this room is visible, for up to 3 minutes or 45 seconds of silence. Audio stays on this device. Tap Stop mic anytime or say “stop listening” between takes.</p>
        <label className="dr-check"><input type="checkbox" checked={quietStart} onChange={e => setQuietStart(e.target.checked)} />Start with all tracks muted</label>
        {labels.includes("Record vocals") && <label className="dr-check"><input type="checkbox" checked={allowTakes} onChange={e => setAllowTakes(e.target.checked)} />Let “hum a melody” and “record vocals” start takes after a count-in this session</label>}
        <div className="dr-flex dr-wrap"><button className="dr-bright" onClick={() => startMic("Talk", true)}><Icon name="mic" size={16} />Start listening</button>
          <button className="dr-soft" onClick={() => setSheet("commands")}>Voice commands</button></div>
      </>}
      {sheet === "commands" && <Commands listen={() => setSheet("listen")} submit={text => { close(); submit(text) }} choose={special} />}
      {sheet === "help" && <>
        <p className="dr-body">Press Play for the current loop. Play demo follows two synthetic voices as they build a band, hum a lead and add an original vocal. Turn off the spoken cues with Voices on. No mic needed. If you have a take, the demo stays instrumental and keeps your recording muted. Edit at any time to take over.</p>
        <div className="dr-menu">
          <MenuItem icon="mic" title="Talk or type" detail="Use a short English command or type a musical direction." action={() => setSheet("commands")} />
          <MenuItem icon="hum" title="Hum a lead" detail="Headphones on. After the count-in, hum one note at a time. Edit pitches in Steps." action={() => inspect("lead")} />
          <MenuItem icon="sing" title="Sing a vocal" detail="Loop your voice. Adjust throat length or combine Tune, Double and Vocoder." action={() => inspect("voice")} />
          <MenuItem icon="mix" title="Mix the loop" detail="Tap tracks to mute. Change the sound, chords and timing." action={() => setSheet("sounds")} />
          <MenuItem icon="code" title="Edit the score" detail="Write one instruction per line. Apply with ⌘/Ctrl + Enter." action={() => { setTab("Score"); close() }} />
          <MenuItem icon="song" title="Arrange a song" detail="Save loops as sections or build a song. Load a section, edit it, then choose Replace with loop. Export as WAV or MIDI." action={() => { setTab("Song"); close() }} />
        </div>
        <p className="dr-body">Space · play or pause &nbsp; / · type &nbsp; F · full screen &nbsp; N · live notes &nbsp; ⌘/Ctrl Z · undo</p>
        <p className="dr-body">Short commands, pitch detection and synthesis run locally. Ask OpenWork is optional and uses a private Cloud chat only when you choose it. Export a project to keep a vocal.</p>
      </>}
      {sheet === "leave" && <><p className="dr-body">{clip.current ? "Leaving will discard the video in progress." : mic.current ? "Leaving stops the microphone and discards this recording." : "Your vocal is in memory. Save a project to keep it with your mix."}</p>
        <div className="dr-flex dr-wrap">
          {clip.current ? <button className="dr-bright" onClick={toggleFilm}>Save video</button> : !mic.current ? <button className="dr-bright" onClick={() => void output("project")}>Save project</button> : null}
          <button className="dr-soft" onClick={props.close}>Leave without saving</button></div></>}
    </Widget>}
  </div>
}
function Room(props: PageProps) { return <Studio key={keyOf(props)} {...props} /> }
export const sidebar = { top: { label: "Disco Room", href: "@studio", icon: Orbit } } satisfies ClientExports["sidebar"]
export const content = { "@studio": { label: "Disco Room", render: Room } } satisfies ClientExports["content"]
