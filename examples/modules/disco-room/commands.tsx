import { useState, useRef } from "react"
import { suggestions } from "./directions"
import { labels } from "./intent"
import { Icon } from "./glyph"

// The same labels feed the recognizer and the help sheet. Keep the longer
// typed examples separate so people know what they can ask for out loud.
const spoken = labels.filter(s => s && !s.startsWith("Chord "))
const harmony = labels.filter(s => s.startsWith("Chord "))
const groups: [string, RegExp][] = [
  ["Play and record", /^(?:Play$|Stop|Restart|Undo|Redo|Hum |Record |Start empty|Full band|Breakdown|Finish chords)/],
  ["Sound and style", /^(?:Disco|Funk|House|Synthwave|Ambient|Lo-fi|Organ|Electric piano|Strings|Sub bass|Synth bass|Brass|Bell|Flute|Remix|More pop|Make it jazzier|.*tunnel)/],
  ["Voice", /voice|vocals|vocoder/i],
  ["Rhythm and melody", /drum fill|offbeats|swing|kick on|arp (?:up|down|bounce)|chords$|^new |bass$|busier|punchier|play it/i],
  ["Instruments and mix", /./],
]
const sections = groups.map(([title], i) => ({ title, items: spoken.filter(s => groups.findIndex(([, re]) => re.test(s)) === i) }))
function pronounce(label: string) {
  const [, root, sign, quality] = /^Chord ([A-G])([b#]?)(.*)$/.exec(label)!
  return root + (sign === "b" ? " flat" : sign ? " sharp" : "") + (quality.startsWith("m") && !quality.startsWith("maj") ? " minor" : " major") + (quality.endsWith("7") ? " seven" : "")
}
function normalize(v: string) {
  return v.toLowerCase().replaceAll("♭", "b").replaceAll("♯", "#").replaceAll("7", "seven").replace(/[-\s]+/g, " ").trim()
}
export function Commands({ listen, submit, choose }: { listen: () => void; submit: (s: string) => void; choose: (s: string) => void }) {
  const [text, setText] = useState("")
  const field = useRef<HTMLInputElement>(null)
  const filter = (v: string) => {
    setText(v)
    field.current?.closest(".dr-panel-body")?.scrollTo(0, 0)
  }
  const q = normalize(text)
  const match = (v: string) => normalize(v).includes(q)
  const commands = spoken.filter(match)
  const chords = harmony.filter(s => match(s.slice(6)) || match(pronounce(s)))
  const typed = suggestions.filter(v => !spoken.includes(v) && match(v))
  return <>
    <div className="dr-field dr-command-filter">
      <input ref={field} type="search" value={text} maxLength={64} aria-label="Find a command" placeholder="Find a command or chord" onChange={e => filter(e.target.value)} />
      {text && <button className="dr-link" onClick={() => { filter(""); field.current?.focus() }}>Clear</button>}
    </div>
    {!q && <><p className="dr-body">Tap a phrase here to try it. Use Talk for one short English command, or Hands-free to keep playing between requests.</p>
      <button className="dr-bright" onClick={listen}><Icon name="mic" />Hands-free jam</button></>}
    {!commands.length && !chords.length && !typed.length && <p role="status" className="dr-body">No match. Try “bass”, “drums” or “A minor”. You can type longer directions in the studio.</p>}
    {(q ? [{ title: "Spoken commands", items: commands }] : sections).map(({ title, items }) => items.length ? <div className="dr-command-group" key={title}>
      <h3>{title}</h3><div className="dr-chips">{items.map(s => <button key={s} onClick={() => submit(s)}>{s}</button>)}</div>
    </div> : null)}
    {!!chords.length && <><h3>Speak one chord at a time</h3><p className="dr-body">Say the root, then major, minor, major seven or minor seven. Two chords get two bars each. With four, each gets one bar.</p>
      <div className="dr-chips">{chords.map(s => <button key={s} title={pronounce(s)} aria-label={pronounce(s)} onClick={() => choose(s)}>{s.slice(6)}</button>)}</div></>}
    {!!typed.length && <><h3>Try a typed direction</h3><div className="dr-chips">{typed.map(s => <button key={s} onClick={() => submit(s)}>{s}</button>)}</div></>}
  </>
}
