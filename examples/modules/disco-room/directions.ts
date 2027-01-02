import {
  type Id, type Score, type Style, STYLES, SCENES, ARPS, KIT, KEYS, LEADS, IDS,
  chord, clamp, lines, copyScore, readScore, transpose, remix, band, changeStyle, partOn, isolate, motif, factory, progressions, reharmonize, mod, banks, shiftLane, setNotes, bassFigure, vocalLayer, type Lane
} from "./score"
import type { DemoInputs } from "./example"

export type EventLabel = { title: string; code: string }
export type Edit = EventLabel & { score: Score; focus?: Id[]; transport?: "play" | "stop" | "undo" | "redo" | "restart" }
export function changes(s: Score, old: Score) {
  const prev = lines(old)
  const diff = lines(s).filter((l, i) => prev[i] !== l)
  if (!diff.length) return s.take !== old.take ? "vocal(" + JSON.stringify(s.vocal) + ")" : ""
  const compact = diff.map(l => {
    const match = /^track\("([a-z]+)",/.exec(l)
    if (match && s.parts[match[1] as Id]?.grid === old.parts[match[1] as Id]?.grid) return l.replace(/, "[Xx. ]{64,}"/, '')
    if (match) {
      const id = match[1] as Id, g = s.parts[id].grid, was = old.parts[id].grid
      const bar = [0, 1, 2, 3].find(i => g.slice(i * 16, i * 16 + 16) !== was.slice(i * 16, i * 16 + 16)) ?? 0
      return l.replace(/"[Xx. ]{64,}"/, `"${bar ? "… " : ""}${g.slice(bar * 16, bar * 16 + 16)}${bar < 3 ? " …" : ""}"`)
    }
    const pitched = /^pitches\("(arp|bass)"/.exec(l)
    if (pitched) {
      const n = s.pitches[pitched[1] as "arp" | "bass"].length
      return n === 0 ? `pitches("${pitched[1]}", [])` : n === 1 ? l : `pitches("${pitched[1]}", …${n} notes…)`
    }
    return l.replace(/notes\(.+\)/, `notes(…${s.melody.length} events…)`)
  })
  if (compact.length === 3 && compact.join("").length < 92) return compact.join("  ·  ")
  return compact.slice(0, 2).join("  ·  ") + (compact.length > 2 ? `  +${compact.length - 2}` : "")
}
const aliases: [RegExp, Id[]][] = [
  [/\b(?:drums?|beats?|rhythm section|kit)\b/, ["kick", "clap", "hats"]],
  [/\b(?:kicks?|four on the floor|bass drum|thump)\b/, ["kick"]],
  [/\b(?:hand ?claps?|claps?|snares?)\b/, ["clap"]],
  [/\b(?:(?:hi(?:gh)?[ -]?)?hats?|cymbals?)\b/, ["hats"]],
  [/\b(?:tambourines?|tambo|tamb|tamborine|shakers?|percussion)\b/, ["tamb"]],
  [/\b(?:bass(?:[ -]?lines?)?|low end|sub bass)\b/, ["bass"]],
  [/\b(?:keys?|chords?|harmony|keyboard|comping|organ|piano|rhodes|strings|pads?|hammond|plucks?)\b/, ["keys"]],
  [/\b(?:arp|arpeggiators?|arpeggios?|arpeggiate\w*)\b/, ["arp"]],
  [/\b(?:lead(?:s| line)?|melody|melodies|top ?line|hook|flute|bells?|brass|silk)\b/, ["lead"]],
  [/\b(?:voice|vocals?|vox|singing)\b/, ["voice"]],
]
function identify(t: string): Id[] {
  const plain = t.replace(/\bbass drum\b/g, "kick").replace(/\bkick drum\b/g, "kick").replace(/\bsnare drum\b/g, "snare").replace(/\bdrum beat\b/g, "drums")
    .replace(/\bfour on the floor (?:beat|pattern)\b/g, "four on the floor")
    .replace(/\b(?:\d+)\s+beats per minute\b/g, "")
    .replace(/\bkey of\b/g, "").replace(/\boff[- ]?beats?\b/g, "")
    .replace(/\b(?:beat|beats) (?:one|two|three|four|[1-4])\b/g, "")
    .replace(/\b(?:on|every|each|per|the (?:first|second|third|fourth|last)|off)\s+(?:(?:other|first|second|third|fourth|eighth|sixteenth|\d+)\s+)?beats?\b/g, "")
    .replace(/\b(?:except|skip|skipping) (?:for )?(?:(?:first|second|third|fourth|last) )?beats?\b/g, "")
  return Array.from(new Set(aliases.flatMap(([re, list]) => re.test(plain) ? list : [])))
}
function parseChords(src: string, strict = false, span = 4): string[] | null {
  const str = src.replace(/\b([a-g])[\s-]+flat\b/gi, "$1b").replace(/\b([a-g])[\s-]+sharp\b/gi, "$1#")
    .replace(/\b(?:[Aa]n|a)\s+(?=[A-G](?:[#b]|(?:m|maj|min)?\d|\s+(?:minor|major)|\b))/g, "")
    .replace(/\b[Aa]\s+(?=(?:new|bass|kick|lead|synth|snare|vocal|drum|clap|fill|bit|little|groove|beat|melody|swing|piano|tambourine|house|funk|disco|slow|warm|bright|dark|soft|higher|lower|deeper|wider|faster|slower)\b)/gi, "")
    .replace(/\ba\s+(?=chord\b)/g, "")
    .replace(/\b(?:make|give|want|in|with)\s+(?:it\s+|me\s+)?a\s+(minor|major)(?=\s+(?:key|vibe|feeling|sound|mood))/g, "$1")
    .replace(/\b(?:measures?)\b/gi, "bars")
    .replace(/\b(?:a|one) bar\b/gi, "1 bar")
    .replace(/\b(?:a|the)\s+(?=chord progression\b)/gi, "")
    .replace(/\b(?:seventh|seven)\b/gi, "7").replace(/\b(?:ninth|nine)\b/gi, "9")
    .replace(/\b(?:thirteen|thirteenth)\b/gi, "13").replace(/\bminor\b/gi, "min").replace(/\bmajor\b/gi, "maj")
    .replace(/\b(one|two|three|four)(?=\s+(?:bars?|of)\b)/gi, x => String(["one", "two", "three", "four"].indexOf(x.toLowerCase()) + 1))
    .replaceAll("♯", "#").replaceAll("♭", "b")
    // Normalize prefix durations before a comma can make them look like a
    // suffix on the preceding chord: "one bar of C, two of F, one of G".
    .replace(/\b([1-4])\s+(?:bars?\s+)?(?:of|on)\s+([A-G][#b]?(?:\s*(?:maj|min|madd|m|dim|aug|sus|add))?(?:\s*(?:7sus4|7b5|13|11|9|7|6|5|4|2))?)(?![A-Za-z0-9#])/gi, "$2 for $1 bars")
  if (/\b[A-G][#b]?(?:maj|min|m)?\d*\/[A-G][#b]?\b/i.test(str)) throw Error("Slash chords aren’t available. Use the chord name without the bass note.")
  if (/\b\d+\s*bars?\b/i.test(str) && /\b(?:0|[5-9]|\d{2,})\s*bars?\b/i.test(str)) throw Error("This loop has four bars. Choose a length from one to four.")
  const pattern = /\b([A-G])([#b]?)(?:\s*(maj|min|madd|m|dim|aug|sus|add)?\s*(7sus4|7b5|13|11|9|7|6|5|4|2)(?!\s*bars?\b)|\s*(maj|min|m|dim|aug))?(?![A-Za-z0-9#])(?:\s*[,:(]?\s*(?:for\s+)?([1-4])\s*bars?\)?)?/gi
  const groups = [...str.matchAll(pattern)]
  const residue = str.replace(pattern, " ").replace(/\b(?:and|then|into|to|next|play|chords?|progression|in|key|of|each)\b/gi, "").replace(/[\s,;→–—\-|>]/g, "")
  if (strict && residue) throw Error("Check the chord names. Try Am9 D9 Gmaj7 E7.")
  const found = groups.filter(g => g[3] || g[4] || g[2] || g[5] || g[6] || g[1].toLowerCase() !== "a" || !residue || /^(?:play\s+)?(?:an\s+)?A\s+chord\b/.test(src.trim()) || /^A(?:\s+(?:and|to|into)\s+|[,;])/.test(src.trim()) || /\b(?:in|play|key of|to)\s+[aA]\s*$/i.test(src.trim()))
  if (!found.length) return null
  if (found.length === 1 && !found[0][2] && !found[0][3] && !found[0][4] && !found[0][5] && !found[0][6] && !/\b(?:chords?|key|play|progression|in|start with|transpose|whole (?:song|track) to)\b/i.test(str) && str.trim().length > 2 && !strict) return null
  if (found.length > span) throw Error(span === 4 ? "A loop holds four chords, one per bar." : "Use one chord per selected bar.")
  const data = found.map(g => ({ name: chord(g[1] + g[2] + (g[3] ?? g[5] ?? "") + (g[4] ?? "")).name, len: g[6] ? Number(g[6]) : 0 }))
  if (/\bbars? each\b/i.test(str) && data.at(-1)?.len) for (const c of data) c.len = data.at(-1)!.len
  const specified = data.reduce((sum, c) => sum + (c.len || 1), 0)
  if (specified > span) throw Error(span === 4 ? "These chords need more than four bars." : "These chords need more than the selected bars.")
  const blank = data.filter(c => !c.len)
  if (blank.length === 1) blank[0].len = span + 1 - specified
  else if (span === 4 && blank.length === 2 && data.length === 2) blank.forEach(c => c.len = 2)
  const chords = data.flatMap(c => Array(c.len || 1).fill(c.name)) as string[]
  while (chords.length < span) chords.push(blank.length ? chords.at(-1)! : chords[chords.length % specified])
  return chords
}
function editBars(src: string, s: Score) {
  const request = src.trim().replace(/^(?:(?:please|can you|could you|can we|could we|let's|now)\s+)*(?:(?:make|set|replace|change|switch|put|try)\s+)?(?:(?:the|those|just the)\s+)?/i, "")
    .replace(/^(?:a )?(?:new|different) chord (?:in|on|for) (?:the )?(.+)$/i, "$1 different")
    .replace(/^(?:a |an )?([A-G][b#♯♭]?(?:m|maj|min|dim|sus|aug)?\d*(?: (?:minor|major)(?: (?:seven|seventh))?)?) (?:on|in|for|as) (?:the )?((?:(?:first|second|third|fourth|last) (?:chord|bar))|(?:chord|bar) (?:one|two|three|four|[1-4]))$/i, "$2 to $1")
  const match = /^(?:(first|last)\s+(two|three|[23])\s+(?:chords|bars|measures)|(?:the )?(first|second|third|fourth|last|1st|2nd|3rd|4th)\s+(?:chord|bar|measure)|(?:chord|bar|measure)\s+(one|two|three|four|[1-4]))\s*(?:[:=]\s*|\s+(?:(?:to|with|into|should be|is|play)\s+)?)(.+)$/i.exec(request)
  if (!match) return false
  const number = (v: string) => parseInt(v, 10) || ["", "one", "two", "three", "four"].indexOf(v.toLowerCase())
  const span = match[2] ? number(match[2]) : 1
  const ordinal = match[3]?.toLowerCase()
  const ordinalIndex: Record<string, number> = { first: 0, "1st": 0, second: 1, "2nd": 1, third: 2, "3rd": 2, fourth: 3, "4th": 3, last: 3 }
  const index = match[1] ? match[1].toLowerCase() === "last" ? 4 - span : 0 : match[4] ? number(match[4]) - 1 : ordinalIndex[ordinal]
  const value = match[5].trim().replace(/\s+please$/i, "")
  const quality = /^(major|minor|dominant)(?: (seven(?:th)?|7|nine|ninth|9|thirteen(?:th)?|13))?$/i.exec(value)
  const copy = /^(?:(?:the )?same as|like|match(?:ing)?) (?:the )?(?:(?:chord|bar|measure) (one|two|three|four|[1-4])|(first|second|third|fourth|last|1st|2nd|3rd|4th) (?:chord|bar|measure))$/i.exec(value)
  let replacement: string[] | null
  if (copy) replacement = Array(span).fill(s.chords[copy[1] ? number(copy[1]) - 1 : ordinalIndex[copy[2].toLowerCase()]])
  else if (/^(new|different)$/i.test(value)) {
    replacement = s.chords.slice(index, index + span).map((name, i) => {
      const options = progressions.map(p => p[index + i])
      return options[(options.indexOf(name) + 1) % options.length]
    })
  } else if (quality) {
    replacement = s.chords.slice(index, index + span).map(name => {
      const root = /^[A-G][#b]?/.exec(name)![0]
      const degree = quality[2]?.toLowerCase()
      const ext = degree ? /^(?:7|seven)/.test(degree) ? "7" : /^(?:9|nin)/.test(degree) ? "9" : "13" : name.match(/(?:7|9|13)$/)?.[0] ?? ""
      return chord(root + (/minor/i.test(quality[1]) ? "m" + ext : /dominant/i.test(quality[1]) ? ext || "7" : ext ? "maj" + ext : "")).name
    })
  } else replacement = parseChords(value, true, span)
  if (!replacement) throw Error("Name a chord for this bar, such as “change the last chord to Ebmaj7”.")
  const next = s.chords.slice()
  next.splice(index, span, ...replacement)
  reharmonize(s, next)
  return true
}
export function readChords(str: string) {
  const list = parseChords(str, true)
  if (!list) throw Error("Try four chords like Am9 D9 Gmaj7 E7.")
  return list
}
const first = (items: readonly string[], t: string) => items.find(s => new RegExp(`\\b${s.toLowerCase()}\\b`).test(t))
const neg = /\b(?:mute|lose|remove|take out|take away|without|no|stop|cut|kill|off(?![- ]?beats?\b)|drop out|drop (?:the )?(?=kick|clap|hats?|drums?|arp|bass|chords?|vocals?|lead|tambourine)(?!.*\b(?:in|down|by|to|octave|lower)\b)|drop the .+ out|take .+ out|silence|disable|ditch|get rid of|pull out|switch off|leave out|turn off)\b/
const up = /\b(?:louder|more|boost|stronger|heavier|bigger|up|increase)\b/
const down = /\b(?:quieter|quieten|softer|less|reduce|lower|down|decrease)\b/
const numbers = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"]
const tens = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"]
function amountWords(value: string) {
  const [a, b] = value.split(/[ -]/)
  return a === "one" && b === "hundred" ? 100 : numbers.includes(a) ? numbers.indexOf(a) : tens.indexOf(a) * 10 + (b ? numbers.indexOf(b) : 0)
}
function bpmWords(t: string) {
  if (!/\b(?:bpm|tempo|beats per minute)\b/.test(t)) return t
  if (/\b(?:two|three|four|five|six|seven|eight|nine|\d+) hundred\b/.test(t)) throw Error("Choose a tempo between 55 and 175 BPM.")
  return t.replace(/\b(?:(?:one |a )?hundred(?: and)?(?: |$)|one (?=ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy))?(?:(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:[ -](?:one|two|three|four|five|six|seven|eight|nine))?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen)?(?=\s*(?:bpm|beats per minute|$))/g, v => {
    const n = v.trim().replace(/^(?:(?:one |a )?hundred(?: and)?|one(?= ))\s*/, "")
    const value = (n !== v.trim() ? 100 : 0) + (n ? amountWords(n) : 0)
    return v && value > 0 ? value + (v.endsWith(" ") ? " " : "") : v
  })
}
const level = (v: number, t: string) => {
  const percent = t.match(/\b(\d{1,3})\s*(?:%|percent\b)/)
  const delta = percent ? Number(percent[1]) / 100 : /\b(?:a bit|a tiny bit|a little|slightly|touch)\b/.test(t) ? .065 : /\b(?:a lot|much|way)\b/.test(t) ? .25 : .13
  const relative = /\bby\s+\d/.test(t) || !/\b(?:to|at|set|exactly)\b/.test(t) && (down.test(t) || up.test(t))
  return clamp(percent && !relative ? delta : v + (down.test(t) ? -delta : delta), 0, 1)
}
function rhythm(t: string): string | null {
  const except = /\b(?:except|skipping|but skip)\s+(?:for\s+)?(?:the\s+)?(?:beats?\s+)?(?=first|second|third|fourth|last|one|two|three|four|[1-4])/.exec(t)
  if (except) {
    let base = rhythm(t.slice(0, except.index))
    if (!base) return null
    const numbers: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, first: 1, second: 2, third: 3, fourth: 4, last: 4 }
    const rest = t.slice(except.index + except[0].length).replace(/\b(first|second|third|fourth|last) one\b/g, "$1")
    for (const m of rest.matchAll(/\b(first|second|third|fourth|last|one|two|three|four|[1-4])\b/g)) {
      const n = Number(m[1]) || numbers[m[1]]
      base = base.slice(0, (n - 1) * 4) + "...." + base.slice(n * 4)
    }
    return base
  }
  if (/\b(?:on the off[- ]?beats?|off[- ]?beats?|upbeats?)\b/.test(t)) return "..X...X...X...X."
  if (/\b(?:every sixteenth|sixteenth notes?|16th notes?)\b/.test(t)) return "XxxxXxxxXxxxXxxx"
  if (/\b(?:every eighth|eighth notes?|8th notes?)\b/.test(t)) return "X.x.X.x.X.x.X.x."
  if (/\b(?:every beat|quarter notes?|four on the floor|each beat)\b/.test(t)) return "X...X...X...X..."
  if (/\b(?:backbeat|every other beat)\b/.test(t)) return "....X.......X..."
  if (/\b(?:once (?:a|per) bar|downbeats?)\b/.test(t)) return "X..............."
  t = t.replace(/\b(?:on )?(?:the )?(first|second|third|fourth|last) beat\b/, (_, w) => "on beat " + (w === "last" ? 4 : ["", "first", "second", "third", "fourth"].indexOf(w)))
  const match = t.match(/\b(?:on (?:the )?beats?|on)\s+((?:[1-4]|one|two|three|four)(?:(?:\s*(?:,|&|and|\+)\s*|\s+)(?:[1-4]|one|two|three|four))*)\b/)
  if (!match) return null
  const grid = Array(16).fill(".")
  for (const word of match[1].match(/\b(?:[1-4]|one|two|three|four)\b/g) ?? []) {
    const n = Number(word) || ["", "one", "two", "three", "four"].indexOf(word)
    grid[(n - 1) * 4] = "X"
  }
  return grid.join("")
}
const position = (word: string) => Number(word) || ["one", "two", "three", "four"].indexOf(word) + 1 || ["first", "second", "third", "fourth"].indexOf(word === "last" ? "fourth" : word) + 1
// Target note starts, so an edit to one beat never rewrites all four bars.
// A looping audio take has no step grid. Never trim it as a side effect.
function stepChange(t: string, s: Score, prior: Id[]): Id[] | null {
  t = t.replace(/\bfinal\b/g, "last").replace(/\b([1-4])(?:st|nd|rd|th) (bar|measure|beat)\b/g, (_, i, k) => ["", "first", "second", "third", "fourth"][i] + " " + k)
  const scope = /\b(?:(?:in|on|during|for|of|at)\s+)?(?:the )?(?:(first|last) (two|three|[23]) (?:bars|measures)|(first|second|third|fourth|last) (?:bar|measure)|(?:bars?|measures?) (one|two|three|four|\d+)(?: (and|through|to) (one|two|three|four|\d+))?)\b/.exec(t)
  const remove = neg.test(t) || /\b(?:delete|erase)\b|^skip\b/.test(t)
  const single = remove && /\b(first|last|final|second|third|fourth) (?!beat\b|bar\b|measure\b|chord\b)(?:kick|clap|snare|hat|hi[- ]?hat|tamb|note|hit|bass note|arp note|lead note)/.exec(t)
  const last = /\b(?:extra|one more|another|add|put)\b.*\bat the (?:very )?end\b/.test(t) && !/\bfill\b/.test(t)
  const body = scope ? t.replace(scope[0], " ").trim() : t
  const pattern = rhythm(body)
  if (!scope && !single && !last && !(remove && pattern) && !(pattern && /\b(?:extra|one more|another|also)\b/.test(t))) return null
  let ids = identify(body.replace(/\b(?:first|second|third|fourth|last) beat\b/g, ""))
  if (!ids.length && /\b(?:it|them|that|those|hit|note)\b/.test(body)) ids = prior.slice()
  if (!ids.length || /\b(?:(?:new|different) chord|chord progression|major|minor|same as|like the (?:first|second|third|fourth|last))\b/.test(body) || /\b[A-G][b#]?(?:m|maj|min)?\d+\b/i.test(body)) return null
  if (ids.includes("voice")) throw Error("The vocal loops as a single take. Use a song section to mute it.")
  if (/\b(?:drums|drum kit)\b/.test(body) && !ids.includes("tamb")) ids.push("tamb")
  let bars = [1, 2, 3, 4]
  if (scope) {
    const [, edge, count, ord, start, connect, end] = scope
    const a = position(ord || start || "one"), b = end ? position(end) : a
    if (a < 1 || a > 4 || b < 1 || b > 4 || (connect !== "and" && b < a)) throw Error("Choose bars 1–4 in this loop.")
    bars = edge ? bars.filter(i => edge === "first" ? i <= position(count) : i > 4 - position(count)) :
      bars.filter(i => connect === "and" ? i === a || i === b : i >= a && i <= b)
  }
  const inBar = (at: number) => bars.includes(1 + (at >> 4))
  const solo = /\b(?:solo|isolate|strip (?:it )?back to|(?:just|only) (?:an? |the )?(?:kick|clap|hat|bass|keys|organ|chords|lead|drums))\b/.test(body)
  if (solo && !remove && s.parts.voice.on) throw Error("Mute the vocal first or use a song section to solo this part.")
  const fill = /\bdrum fill\b/.test(t)
  const only = !solo && (/\bonly\b/.test(t) || !pattern && !fill && (/\b(?:bring in|add|play|introduce)\b.*\b(?:in|on|for|during) (?:the )?(?:first|second|third|fourth|last|bars?)\b/.test(t) || /\bfor (?:the )?(?:first|last)\b/.test(t)))
  const extra = /\b(?:extra|one more|another|also)\b/.test(body) || !!scope && /\badd\b.*\bon (?:the )?(?:beat|one|two|three|four|[1-4])/.test(body)
  if (fill) ids = ["kick", "clap"]
  if (!remove && !single && !pattern && !last && !fill && !solo && /\b(?:volume|louder|softer|quieter|turn .*(?:up|down)|pitch|pan|reverb|echo|gain|tone|level|brighter|darker|speed|faster|slower)\b/.test(body))
    throw Error("Mixer changes affect a full loop. Save a song section for a different mix.")
  if (!remove && /\borgan\b/.test(body)) s.keys = "Organ"
  for (const id of IDS) {
    const target = ids.includes(id), quiet = solo && !remove && !target
    if (!target && (!quiet || !s.parts[id].on) || id === "voice") continue
    const part = s.parts[id], was = part.on
    const grid = id === "lead" ? Array.from({ length: 64 }, (_, at) => s.melody.some(n => n.at === at) ? "X" : ".") : part.grid.split("")
    const active = grid.map((v, i) => v !== "." && inBar(i) ? i : -1).filter(n => n >= 0)
    const groups = /\b(?:every|each) (?:bar|measure)\b/.test(t) ? bars.map(b => active.filter(i => (i >> 4) + 1 === b)) : [active]
    const picked = single ? groups.map(list => single[1] === "last" ? list.at(-1) : list[position(single[1]) - 1]) : []
    if (single && picked.every(i => i === undefined)) throw Error("There’s no matching hit in that part of the loop.")
    if (id === "lead" && target && !remove && (pattern || last)) throw Error("Use Steps to place individual lead pitches.")
    for (let at = 0; at < 64; at++) {
      const i = at % 16, here = inBar(at)
      if (!here) {
        if (target && !remove && (only || !was)) grid[at] = "."
        continue
      }
      if (quiet) {
        grid[at] = ".";
        continue
      }
      if (single) {
        if (picked.includes(at)) grid[at] = ".";
        continue
      }
      if (fill) {
        if (i >= 8) grid[at] = (id === "kick" ? remove ? "X...X..." : "X..xX..." : remove ? "....X..." : "..x.XxXX")[i - 8]
      } else if (remove) {
        if (!pattern || pattern[i] !== "." || /\bbeats?\b/.test(body) && pattern[i & 12] !== ".") grid[at] = "."
      } else if (last) {
        if (at === Math.max(...bars) * 16 - 1) grid[at] = "X"
      } else if (pattern) {
        if (!extra || pattern[i] !== ".") grid[at] = pattern[i]
      } else if (!active.some(x => (x >> 4) === (at >> 4)) && id !== "lead" && target) grid[at] = banks[s.style].grids[IDS.indexOf(id)][i]
    }
    if (id === "lead") s.melody = s.melody.filter(n => grid[n.at] !== ".")
    else part.grid = grid.join("")
    if (id === "bass" || id === "arp") s.pitches[id] = s.pitches[id].filter(n => grid[n.at] !== ".")
    if (id === "lead" && target && !remove && !s.melody.length) throw Error("Add lead notes in those bars first.")
    if (target && !remove) partOn(s, id, true)
    if (!grid.some(c => c !== ".")) part.on = false
  }
  return ids
}
// Accents remain on the same pulse as the original pattern. Strong beats
// and pickups have different priorities for each part.
function varyGrid(s: Score, id: Id, kind: "more" | "less" | "new" | "bounce" | "walk" | "pulse") {
  if (id === "voice" || id === "lead") return false
  if (id === "bass" && (kind === "walk" || kind === "bounce")) {
    bassFigure(s, kind === "walk" ? "Walk" : "Bounce")
    return true
  }
  const p = s.parts[id]
  const rank = id === "hats" || id === "tamb" ? [2, 6, 10, 14, 0, 8, 4, 12, 3, 15, 7, 11, 1, 9, 5, 13] :
    id === "clap" ? [4, 12, 15, 7, 14, 10, 2, 6, 11, 5, 13, 3, 1, 9, 0, 8] :
      id === "kick" ? [0, 8, 4, 12, 6, 14, 11, 3, 10, 2, 7, 15, 1, 9, 5, 13] :
        [0, 6, 10, 13, 8, 3, 15, 2, 11, 4, 14, 7, 12, 9, 1, 5]
  const patterns = ["X.x...X..x...X.x", "X..x.X..X..x..x.", "X.....x.X.X..x.X", "X..x..x...X.X.x."]
  const grid = p.grid.split("")
  for (let bar = 0; bar < 4; bar++) {
    const start = bar * 16
    const was = p.grid.slice(start, start + 16)
    const first = patterns.findIndex(a => a === was)
    if (kind === "bounce" || kind === "new" || kind === "walk" || kind === "pulse") {
      const fresh = kind === "bounce" ? "X..x..X.x..X..x." : kind === "walk" ? "X...X...X...X..." : kind === "pulse" ? "X.x.X.x.X.x.X.x." : patterns[first >= 0 ? (first + 1) % 4 : (bar + s.variation) % 4]
      grid.splice(start, 16, ...fresh)
    } else {
      const less = kind === "less"
      const slots = rank.filter(i => less ? was[i] !== "." : was[i] === ".")
      if (less) slots.reverse()
      const count = less ? Math.max(0, Math.min(slots.length - 1, Math.ceil(slots.length * .34))) : Math.min(slots.length, Math.max(2, Math.round((16 - slots.length) * .42)))
      for (const i of slots.slice(0, count)) grid[start + i] = less ? "." : i % 4 === 0 ? "X" : "x"
    }
  }
  p.grid = grid.join("")
  if (id === "bass" || id === "arp") {
    s.pitches[id] = kind === "more" || kind === "less" ? s.pitches[id].filter(n => p.grid[n.at] !== ".") : []
    if (id === "bass" && (kind === "new" || kind === "pulse")) s.bassLine = "Groove"
  }
  return true
}
function pitchLine(src: string, s: Score): Lane | null {
  // Octave numbers distinguish a played line from a chord progression.
  const m = /^(?:play\s+|write\s+|set\s+)?(?:the\s+)?(bass(?:\s?line)?|lead|melody|arp(?:eggio)?)\s*(?:notes|to|:|=)?\s*((?:[a-g][#b♯♭]?[1-7](?:[\s,]+|$))+)$/i.exec(src.trim())
  if (!m) return null
  const id = /bass/i.test(m[1]) ? "bass" : /arp/i.test(m[1]) ? "arp" : "lead"
  const seq = m[2].trim().split(/[\s,]+/).filter(Boolean)
  if (!seq.length || seq.length > 16) throw Error("Give the instrument 1–16 notes with octaves, like C3 E3 G3.")
  const notes = seq.map(n => chord(n.slice(0, -1)).root + 12 * (1 + Number(n.at(-1))))
  if (notes.some(m => m < 24 || m > 96)) throw Error("Use pitches between C1 and C7.")
  const span = 16 / notes.length
  setNotes(s, id, [0, 1, 2, 3].flatMap(bar => notes.map((midi, i) => ({ at: 16 * bar + Math.round(i * span), midi, len: Math.max(.75, Math.floor(span) * .84), vel: i % 2 ? .74 : .93 }))))
  return id
}
export function direct(raw: string, base: Score, prior: Id[] = []): Edit {
  const text = raw.trim().replace(/[.!?]$/, "").replace(/’/g, "'").replace(/^(?:(?:okay|ok|now|all right|alright|please|yeah),\s*)+/i, "")
  if (!text || text.length > 500) throw Error("Enter a short musical direction.")
  const short = text.toLowerCase().replace(/^(?:please |let's )/, "")
  for (const [re, transport] of [
    [/^(?:undo|undo that|go back|undo it)$/, "undo"], [/^(?:redo|redo that)$/, "redo"], [/^(?:restart|from the top|rewind)$/, "restart"],
    [/^(?:play|start|start playing|play it|hear it|resume|start the music|play the music|play the track)$/, "play"], [/^(?:stop|stop the music|pause|pause it|stop playing|stop it|pause the music)$/, "stop"],
  ] as const) if (re.test(short)) return { score: base, title: text, code: `${transport}()`, transport }
  if (/^[a-z]+\(/.test(text)) {
    const score = readScore(text, base)
    return { score, title: "Score edited", code: changes(score, base) || text }
  }
  const s = copyScore(base)
  let matched = false, focus: Id[] = prior.slice()
  const chunks = text.replace(/\breplace (?:the )?drums with (?:a |an |the )?(?:single )?(?=kick|clap|hi[- ]?hat|snare)/gi, "mute drums;add ")
    .replace(/\b((?:drop|mute|cut|remove|lose) (?:all )?(?:the )?drums) (?:apart from|except|but)(?: for)? (?:the )?(?=kick|clap|hats?|hi[- ]?hat|snare|tamb)/gi, "$1;add ")
    .replace(/(?:\b(?:and then|then|and|into)\b|,)\s+(?:play|make it|change to|switch to|go to|go into)\s+(?=[A-G](?:[#b]|(?:maj|min|m)?\d|m\b|\b))/g, " then ")
    .replace(/\b(?:but |and )?without\s+(?=(?:the |a |any )?(?:kick|drum|beat|bass|hats?|hi[- ]?hat|clap|chord|strings|tamb|lead|vocal|arp|piano|organ))/gi, ";mute ")
    .replace(/\s+(?:but|and)\s+(?:keep|leave in)\s+(?=(?:the |my )?(?:kick|drum|bass|hats?|hi[- ]?hat|clap|chord|tamb|lead|vocal|arp|piano|organ))/gi, ";add ")
    .replace(/(?:\s+(?:and|then|with)\s+|,\s*)(?=(?:a |the )?(?:kick(?: drum)?s?|claps?|snare|(?:hi[- ]?)?hats?|tambourines?|bass(?: ?line)?|arp(?:eggio)?|chords?|lead)\s+(?:on|every|each|playing|off[- ]?beat|once|twice)\b)/gi, ";")
    .replace(/(\b(?:kick|drums?|bass|claps?|hats?|keys|chords?|vocals?|arp|lead)\b(?:\s+(?:up|down|to|by|a bit|a little|\d+(?:%| percent)?))?)\s+(?:and|but)\s+(?=(?:(?:much|a little|a bit) )?(?:louder|quieter|softer|brighter|darker|more|less)\s+(?:kick|drums?|bass|claps?|hats?|keys|chords?|vocals?|arp|lead)\b)/gi, "$1;")
    .replace(/\b(up|down|quieter|louder|softer|brighter|darker)\s+(?:and|but)\s+(?=(?:the\s+)?(?:bass|drums?|kick|claps?|hats|vocals?|lead|arp|chords?)\s+(?:up|down|louder|quieter|softer|brighter|darker)\b)/gi, "$1;")
    .replace(/\b(?:and then|then|also|and|but)\s+(?=(?:just )?(?:add\b|take|give|strip|stop|set|start|drop|put|use|boost|turn|more|less|make|lose|cut|no |switch|change|speed|slow|mute|unmute|remove|bring|play|solo|pan\b))/gi, ";")
    .split(/\s*;\s*|,\s*(?=(?:add|make|turn|play|drop|more|less|no|mute|unmute|faster|slower|slow|bring|switch|remove|cut|solo|use|give|set|change|take|speed|without|pan)\b)/i)
  for (const chunk of chunks) {
    let t = chunk.trim().toLowerCase().replace(/\b(?:disco-y|discoey|disco y)\b/, "disco").replace(/lo fi|lofi/, "lo-fi").replace(/\bfour[- ](?:on|to)[- ]the[- ]floor\b/, "four on the floor").replace(/\bbells\b/g, "bell")
      .replace(/\b(one hundred|(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:[ -](?:one|two|three|four|five|six|seven|eight|nine))?|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen)(?=\s*(?:percent\b|%|semitones?\b))/g, v => String(amountWords(v)))
      .replace(/\b(?:an|one) octave (higher|lower|up|down)\b/g, (_, v) => /higher|up/.test(v) ? "up an octave" : "down an octave")
      .replace(/\b(\d+) semitones? (higher|lower|up|down)\b/g, (_, n, v) => (/higher|up/.test(v) ? "up " : "down ") + n + " semitones")
      .replace(/\b(drop|lower|raise|lift|take up|take down) ((?:(?! up | down ).)*?)(?:by )?(an octave|one octave|a semitone|\d+ semitones?)\b/g, (_, verb, pick, unit) => `${pick.trim()} ${/raise|lift|take up/.test(verb) ? "up" : "down"} ${unit}`)
      .replace(/\btoo short\b/g, "longer").replace(/\btoo long\b/g, "shorter").replace(/\btoo loud\b/g, "quieter").replace(/\btoo quiet\b/g, "louder")
      .replace(/\b(?:softer|slower|longer|more) attack\b/g, "slow attack").replace(/\b(?:faster|shorter|less) attack\b/g, "fast attack")
      .replace(/\b(?:bring|pull) (up|down)\b/, "turn $1")
      .replace(/\bbring(?:ing)? out (?:that |the )?/, "turn up ")
      .replace(/\b(?:more plucky|pluckier)\b/, "plucky")
      .replace(/\bbring (?:the )?(.+?) (up|down)\b/, "turn $1 $2")
      .replace(/\b(?:hammond|church organ|b3 organ)\b/g, "organ")
      .replace(/\b(?:synth(?:esizer)? |string )?pads?\b/g, "strings")
      .replace(/\b(?:ascending|upward)\b/, "going up").replace(/\b(?:descending|downward)\b/, "going down")
    t = bpmWords(t)
    if (focus.length === 1 && focus[0] === "arp" && /\b(?:go|going|run|running|play|playing|move|moving|send it) (?:it )?(?:up|down)\b|\bbounce it\b/.test(t) && !/\b(?:octave|semitone|pitch|turn|volume|level)\b/.test(t) && !identify(t).length) t = "arp " + t
    if (!t.trim()) continue
    let ok = false
    const mark = () => {
      ok = true;
      matched = true
    }
    const pitched = pitchLine(chunk, s)
    if (pitched) {
      focus = [pitched];
      mark();
      continue
    }
    const local = stepChange(t, s, focus)
    if (local) {
      focus = local;
      mark();
      continue
    }
    if (editBars(chunk, s)) {
      focus = ["keys"];
      mark();
      continue
    }
    const muted = neg.test(t) && !/\bunmute\b/.test(t)
    const throat = /\b(?:throat|vocal tract|formants?)\b/.test(t) || /\b(?:deeper|lighter)\b/.test(t) &&
      (/\b(?:voice|vocals?|singing|vocod(?:e|er))\b/.test(t) || focus.includes("voice") && !identify(t).length)
    if (throat) {
      if (!s.take) throw Error("Sing or load a vocal before changing its tone.")
      const percent = t.match(/\b(\d{1,3}(?:\.\d+)?)\s*(?:%|percent)/)
      const relative = /\bby\b|\b\d+(?:\.\d+)?\s*(?:%|percent)\s*(?:deeper|lighter|shorter|longer|smaller|more|less)\b/.test(t)
      const less = /\b(?:shorten|shorter|less|decrease|reduce|down|lighter|smaller|lower)\b/.test(t)
      const delta = percent ? Number(percent[1]) / 100 : /little|bit|slightly/.test(t) ? .05 : .1
      const next = muted || /\b(?:normal|reset|natural|restore)\b/.test(t) ? 1 : percent && !relative ? Math.round(delta * 1000) / 1000 : Math.round((s.throat + (less ? -1 : 1) * delta) * 1000) / 1000
      if (next < .8 || next > 1.25) throw Error("Choose a throat length between 80% and 125%.")
      s.throat = next;
      partOn(s, "voice", true);
      focus = ["voice"];
      mark()
    }
    const alone = /\b(?:(?:everything|all|all tracks) (?:but|except)|strip (?:it |everything )?back to|break (?:it )?down to|leave (?:just |only )?)\b/.test(t)
    const style = (first(STYLES, t) || (/\bfunk(?:ier|y)\b/.test(t) ? "Funk" : /\b(?:retro|eighties|synth wave)\b/.test(t) ? "Synthwave" : null)) as Style | null
    const styled = identify(t)
    if (style) {
      if (!styled.length && /\bsynth(?:esizer|esiser)?\b/.test(t)) styled.push("keys")
      if (styled.length && !/\b(?:style|groove|song|track|music|whole|everything|beat)\b/.test(t)) {
        const patch = banks[style]
        for (const id of styled) {
          const grid = patch.grids[IDS.indexOf(id)]
          if (grid) s.parts[id].grid = grid.repeat(4)
          if (id === "bass") {
            s.bass = patch.bass;
            s.pitches.bass = [];
            s.bassLine = "Groove"
          }
          if (id === "arp") s.pitches.arp = []
          if (id === "keys") s.keys = patch.keys
          if (id === "lead") s.lead = patch.lead
        }
      } else changeStyle(s, style)
      mark()
    }
    const theme = first(SCENES, t) || (/\b(?:purple|pink|violet)\b/.test(t) ? "Bloom" : /\b(?:ocean|blue|teal|aqua)\b/.test(t) ? "Lagoon" : /\b(?:red|orange|sunset)\b/.test(t) ? "Ember" : /\b(?:night|monochrome)\b/.test(t) ? "Dusk" : null)
    if (theme) {
      s.scene = theme as Score["scene"];
      mark()
    }
    if (/\b(?:remix|new groove|variation|surprise me|switch it up|change it up|shuffle notes)\b/.test(t)) {
      remix(s);
      mark()
    }
    if (!alone && !styled.length && /\b(?:bring (?:it |them |everything |the (?:whole )?band |all the instruments )?(?:all )?back|bring back (?:the )?(?:band|everything)|all (?:in|together|on)|full band|unmute all|play everything|everyone in|drop it|the whole band)\b/.test(t)) {
      if (/\bbring (?:it|them) back\b/.test(t) && focus.length && !styled.length) focus.forEach(id => partOn(s, id, true))
      else {
        band(s);
        focus = []
      }
      mark()
    }
    if (!alone && /\b(?:breakdown|break it down|strip it back|just the chords|start with (?:(?:some|the|a couple of|a few|warm|disco|soft) )*chords)\b/.test(t)) {
      isolate(s, ["keys"]);
      focus = ["keys"];
      mark()
    }
    if (!alone && /\b(?:mute all(?: tracks| instruments)?$|everything off|silence everything|start empty|blank loop|clear all|start (?:from|with) (?:silence|nothing|an empty loop)|mute everything|start from scratch)\b/.test(t)) {
      isolate(s, []);
      focus = [];
      mark()
    }
    if (/\b(?:new|different|another|change (?:the )?)\s*(?:chords?|progression|harmony)\b/.test(t) && !/\bchange (?:the )?(?:chords?|harmony) (?:to|into|sound|patch|volume|instrument)\b/.test(t)) {
      const n = progressions.findIndex(v => v.join() === s.chords.join())
      reharmonize(s, progressions[(n + 1) % progressions.length]);
      mark()
    }
    if (/\b(?:drum fill|add a fill|play a fill)\b/.test(t)) {
      const add = !muted
      s.parts.clap.grid = s.parts.clap.grid.slice(0, 56) + (add ? "..x.XxXX" : "....X...")
      s.parts.kick.grid = s.parts.kick.grid.slice(0, 56) + (add ? "X..xX..." : "X...X...")
      if (add) {
        partOn(s, "clap", true);
        partOn(s, "kick", true)
      }
      focus = ["kick", "clap"]
      mark()
    }
    const bpm = t.match(/(?:\b(?:bpm|tempo)(?:\s+(?:of|at|to|is))?\s*|^)(\d{2,3})(?:\s*bpm)?$|\b(\d{2,3})\s*(?:bpm|beats per minute)\b|(?:tempo|bpm)\s*(?:to|=|:)?\s*(\d{2,3})\b|\b(?:at|(?:slow(?:er)?|fast(?:er)?|speed)(?: it)?(?: down| up)? to)\s+(\d{2,3})$/)
    const relative = /\b(?:faster|slower|slow (?:it )?down|speed (?:it )?up|(?:raise|lower|up|decrease|increase) (?:the )?tempo|tempo (?:up|down))\b/.test(t)
    const speedLane = styled.length && /\b(?:faster|slower|twice as fast|half as fast)\b/.test(t) && !/\b(?:tempo|bpm|whole|all|song|up to|down to)\b/.test(t)
    if (relative && !speedLane && !/\bto\s+\d/.test(t)) {
      s.bpm = clamp(s.bpm + (/slow|lower|down|decrease/.test(t) ? -1 : 1) * Number(t.match(/\b(\d{1,2})\b/)?.[1] || (/\b(?:slightly|a little|a bit)\b/.test(t) ? 3 : 6)), 55, 175);
      mark()
    } else if (bpm) {
      const target = Number(bpm[1] || bpm[2] || bpm[3] || bpm[4])
      if (target < 55 || target > 175) throw Error("Choose a tempo between 55 and 175 BPM.")
      s.bpm = target;
      mark()
    }
    const higher = /\bhigher\b/.test(t), lower = /\blower\b/.test(t)
    const register = (higher || lower) && !/\b(?:tempo|bpm|volume|level|reverb|attack|gain|swing|brightness|filter|speed|the mix|turn|quieter|louder)\b/.test(t) &&
      (higher || /\b(?:it|them|that|notes?|pitch|octave|play|sounds?|go)\b/.test(t) || /\blower$/.test(t))
    const shift = throat ? null : t.match(/\b(?:transpose|pitch(?! correction)|key|move|shift)\b.*?\b(up|down)\b(?:\s+(?:by )?(\d+|one octave|one|two|three|four|five|an octave|a semitone))?/)
      || t.match(/\b(up|down)\s+(?:by )?(an octave|one octave|\d+(?=\s*semitones?)|a semitone)\b/)
      || (register ? ["", higher ? "up" : "down", /\b(?:slightly|little|a bit|a touch|a semitone)\b/.test(t) ? "1" : "an octave"] : null)
    if (shift) {
      const num = ["", "one", "two", "three", "four", "five"].indexOf(shift[2])
      const semitones = clamp(num > 0 ? num : shift[2]?.endsWith("octave") ? 12 : Number(shift[2]) || 1, 1, 12) * (shift[1] === "up" ? 1 : -1)
      const contextual = !styled.length && /\b(?:it|that|them|those|synth|higher|lower)\b/.test(t) && !/\b(?:transpose|everything|key|all|whole|song)\b/.test(t)
      const picked = contextual ? focus : styled
      const lanes = (["bass", "keys", "arp", "lead"] as const).filter(id => !picked.length || picked.includes(id))
      if (!lanes.length) throw Error("Pitch shifts are for bass, chords, arp and lead. Try “make the vocal deeper” for voice.")
      if (!picked.length && Math.abs(semitones) !== 12) {
        s.chords = s.chords.map(c => transpose(c, semitones))
        for (const n of [...s.melody, ...s.pitches.arp, ...s.pitches.bass]) n.midi = clamp(n.midi + semitones, 24, 96)
      } else {
        for (const lane of lanes) {
          if (picked.length) partOn(s, lane, true)
          shiftLane(s, lane, semitones)
        }
      }
      focus = picked
      mark()
    }
    const progression = shift ? null : parseChords(chunk)
    if (progression && /\b(?:key of|in the key|transpose (?:it )?to|whole (?:song|track) to)\b/.test(t) && new Set(progression).size === 1) {
      const home = chord(progression[0]), d = mod(home.root - chord(s.chords[0]).root + 6, 12) - 6
      if (!/\btranspose\b/.test(t) && /\b(?:major|minor)\b/.test(t)) {
        reharmonize(s, (home.minor ? ["Cm9", "Abmaj7", "Fm9", "G7"] : ["Cmaj9", "Am7", "Dm9", "G13"]).map(c => transpose(c, home.root)))
      } else {
        s.chords = s.chords.map(c => transpose(c, d))
        for (const n of [...s.melody, ...s.pitches.arp, ...s.pitches.bass]) n.midi = clamp(n.midi + d, 24, 96)
      }
      focus = ["keys"];
      mark()
    } else if (progression) {
      reharmonize(s, progression)
      focus = ["keys"];
      mark()
    } else if (/\b(?:minor|major|happier|sadder|happy|sad)\b/.test(t)) {
      const root = chord(s.chords[0]).root
      const minor = /minor|sad/.test(t)
      reharmonize(s, (minor ? ["Cm9", "Abmaj7", "Fm9", "G7"] : ["Cmaj9", "Am7", "Dm9", "G13"]).map(c => transpose(c, root)))
      mark()
    }
    if (/\b(?:jazz|jazzier|jazzy|richer chords|lush chords|seventh chords|simplify (?:the )?chords|simple chords|triads?)\b/.test(t)) {
      const basic = /simpl|triads?/.test(t), seventh = /seventh/.test(t)
      reharmonize(s, s.chords.map(n => {
        const c = chord(n), root = c.name.match(/^[A-G][b#]?/)![0]
        const dominant = /^[A-G][b#]?(?:7|9|11|13)$/.test(n)
        return root + (basic ? (c.minor ? "m" : "") : c.minor ? (seventh ? "m7" : n.endsWith("m9") ? "m11" : "m9") : dominant ? (seventh ? "7" : n.endsWith("13") ? "9" : "13") : seventh ? "maj7" : n.endsWith("maj9") ? "maj13" : "maj9")
      }))
      focus = ["keys"];
      mark()
    }
    if (/\b(?:swing|shuffle|straighter|straighten|straight|groovier|groovy|more groove|less groove)\b/.test(t)) {
      s.swing = muted || /straight/.test(t) ? 0 : level(s.swing, t);
      mark()
    }
    if (/\b(?:more pop|poppier|make it pop|punchier mix)\b/.test(t)) {
      s.tone = clamp(s.tone + .125, 0, 1)
      s.shape.keys.attack = clamp(s.shape.keys.attack - .14, 0, 1)
      s.shape.bass.length = clamp(s.shape.bass.length - .13, 0, 1)
      s.parts.clap.gain = clamp(s.parts.clap.gain + .075, 0, 1)
      mark()
    }
    let targets = identify(t.replace(/\bdrum fill\b/g, ""))
    if (!targets.length && /\bsynth(?:esizer|esiser)?\b/.test(t)) targets = focus.filter(x => ["keys", "bass", "arp", "lead"].includes(x)).slice(0, 1)
    if (!targets.length && /\bsynth(?:esizer|esiser)?\b/.test(t)) targets = ["keys"]
    if (muted && /\b(?:drums|drum kit)\b/.test(t) && !targets.includes("tamb")) targets.push("tamb")
    if (!targets.length && /\b(?:it|them|that|those)\b/.test(t) && !ok && !/\b(?:volume|organ|piano|strings|rhodes|arpeggio|whole mix|vocoder)\b/.test(t)) targets = focus.slice()
    const fx = /\b(?:reverb|room|echo|delay|dreamy|spacey|spacious|drier|dry mix|make it dry)\b/.test(t)
    const pan = /\b(?:pan|panned|panning|hard left|hard right|to the left|to the right|center|centre)\b/.test(t)
    if (fx) {
      const dry = muted || /dry mix|make it dry/.test(t)
      const send = /\b(?:echo|delay)\b/.test(t) ? "delay" : "reverb"
      const value = (n: number) => dry ? 0 : level(n, t.replace("drier", "less"))
      if (!targets.length || /\b(?:mix|all|everything|whole)\b/.test(t)) s.room = value(s.room)
      else for (const id of targets) {
        const p = s.parts[id]
        p[send] = value(p[send])
        if (p[send] && !s.room) s.room = .26
      }
      mark()
    }
    if (pan && targets.length) {
      const amount = Number(t.match(/\b(\d{1,3})(?:\s*%|\s*percent)?\b/)?.[1] ?? (/hard|all the way/.test(t) ? 100 : /bit|little|slightly/.test(t) ? 20 : 58)) / 100
      const sign = /\bleft\b/.test(t) ? -1 : /\bright\b/.test(t) ? 1 : /cent(?:er|re)|middle/.test(t) ? 0 : null
      if (sign === null) throw Error("Try “pan the hats left”, “pan bass center” or “pan keys 30% right”.")
      for (const id of targets) s.parts[id].pan = sign * clamp(amount, 0, 1)
      mark()
    }
    const notes = targets.filter(id => id === "keys" || id === "bass" || id === "arp" || id === "lead")
    if (!targets.length && /\b(?:wider|wide|narrow(?:er)?|spread|mono)\b/.test(t)) notes.push("keys", "lead", "arp", "bass")
    let shaping = false
    if (/\b(?:darker|mellow|warm(?:er)?|dark|muffled|brighter|bright|brighten|treble|low pass|open the filter|close the filter)\b/.test(t)) {
      const delta = /dark|mellow|warm|muffled|less treble|close|low pass/.test(t) ? -.22 : .22
      if (!notes.length) s.tone = clamp(s.tone + delta, 0, 1)
      for (const id of notes) s.shape[id].tone = clamp(s.shape[id].tone + delta, 0, 1)
      shaping = true;
      mark()
    }
    if (notes.length && /\b(?:shorter|staccato|gated|tight(?:er)?|legato|longer|sustain(?:ed)?|hold|wider|wide|narrow(?:er)?|spread|mono|soft attack|slow attack|swell|fast attack|sharper attack|snappier|punchier)\b/.test(t)) {
      for (const id of notes) {
        const p = s.shape[id]
        if (/shorter|staccato|tight|gated/.test(t)) p.length = clamp(p.length - .28, 0, 1)
        if (/longer|legato|sustain|hold/.test(t)) p.length = clamp(p.length + .28, 0, 1)
        if (/wider|wide|spread/.test(t)) p.width = clamp(p.width + .27, 0, 1)
        if (/narrow|mono/.test(t)) p.width = /mono/.test(t) ? 0 : clamp(p.width - .27, 0, 1)
        if (/slow attack|soft attack|swell/.test(t)) p.attack = clamp(p.attack + .45, 0, 1)
        if (/fast attack|sharper attack|snappier|punchier/.test(t)) p.attack = clamp(p.attack - .25, 0, 1)
      }
      shaping = true;
      mark()
    }
    if (/\b(?:new|fresh|different|another|rewrite|change (?:the |my )?)\s*(?:melody|lead|hook|topline|top line)\b/.test(t) && !/\b(?:to|into|sound|patch|synth|instrument|volume|level|pitch)\b/.test(t)) {
      s.variation = mod(s.variation + 1, 12);
      s.melody = motif(s.chords, s.variation);
      mark()
    }
    if (/\b(?:change|different|another|new|swap|next)\b/.test(t) && /\b(?:sound|patch|synth|instrument)\b/.test(t) && !first([...KEYS, ...LEADS], t) && !/\b(?:piano|sub|finger|slap|like|to|into)\b/.test(t)) {
      if (targets.includes("keys")) s.keys = KEYS[(KEYS.indexOf(s.keys) + 1) % KEYS.length]
      if (targets.includes("lead")) s.lead = LEADS[(LEADS.indexOf(s.lead) + 1) % LEADS.length]
      if (targets.includes("bass")) s.bass = s.bass === "Synth" ? "Finger" : "Synth"
      mark()
    }
    if (targets.includes("bass") && /\b(?:octave bass|alternating octaves|octave jumps|octaves)\b/.test(t) && !shift) {
      bassFigure(s, "Octaves");
      mark()
    }
    if (/\b(?:punchy|punchier|snappier)\b/.test(t)) {
      for (const id of targets.filter(id => KIT.includes(id))) {
        const p = s.parts[id]
        p.grid = p.grid.replace(/[xX]/g, (v, i) => i % 4 === 0 ? "X" : v)
        p.gain = clamp(p.gain + .08, 0, 1);
        p.reverb *= .72;
        shaping = true;
        mark()
      }
    }
    const pattern = rhythm(t)
    const density = speedLane ? (/slower|half as fast/.test(t) ? "less" : "more") :
      /\b(?:sparser|sparse|less busy|fewer notes|fewer hits|simpler|simple (?!chords)|half[- ]time|simplify (?!the chords))\b/.test(t) ? "less" : /\b(?:busier|busy|denser|more notes|more hits|double[- ]time)\b/.test(t) ? "more" :
        /\b(?:walking|walk)\b/.test(t) && targets.includes("bass") ? "walk" : /\b(?:bounc(?:e|y|ing)|popping)\b/.test(t) && targets.includes("bass") ? "bounce" :
          /\b(?:pulsing|driving|pulsating)\b/.test(t) ? "pulse" : /\b(?:new|different|another|rewrite|vary|syncopated|syncopate)\s+(?:the\s+)?(?:bass|bassline|arp|arpeggio|beat|rhythm|groove|chord rhythm|pattern)\b|\bsyncopat(?:ed|e) (?:the )?chords\b/.test(t) ? "new" : null
    if (density && !pattern && !muted && !/\bnew groove\b/.test(t)) {
      const lanes = targets.length ? targets : focus.length ? focus : ["hats", "bass", "arp"] as Id[]
      for (const id of lanes) {
        if (id === "lead") {
          if (density === "less") s.melody = s.melody.filter((_, idx) => idx % 2 === 0)
          else if (density === "more") {
            const beats = new Set(s.melody.map(n => n.at))
            const added = s.melody.filter(n => n.at % 16 < 14 && !beats.has(n.at + 2)).map(n => ({ ...n, at: n.at + 2, len: 1, vel: n.vel * .72 }))
            s.melody = [...s.melody, ...added].sort((a, b) => a.at - b.at)
          }
          mark()
        } else if (varyGrid(s, id, density)) mark()
      }
      shaping = true
    }
    if (pattern) {
      for (const id of targets) {
        if (id === "lead" || id === "voice") continue
        s.parts[id].grid = pattern.repeat(4)
        if (id === "bass" || id === "arp") s.pitches[id] = []
        mark()
      }
    }
    if (/\b(?:arpeggia|arp\b|arpeggio)/.test(t)) {
      if (!targets.includes("arp")) targets.push("arp")
      if (/\barpeggiate\b/.test(t)) targets = targets.filter(v => v !== "keys")
      const d = shift || /\b(?:turn|level|volume|bring)\b/.test(t) ? null : /\b(?:up and down|down and up|up[- ]down|bouncing)\b/.test(t) ? "Bounce" : first(ARPS, t)
      if (d) {
        s.arp = d as Score["arp"];
        s.pitches.arp = []
      }
    }
    const dry = /\b(?:dry vocals?|natural voice|clean vocals?|original voice|(?:voice|vocals?) (?:back to )?(?:normal|natural|dry)|remove (?:the |all )?vocal effects|(?:remove|take off|turn off) (?:all )?(?:the )?effects (?:on|from) (?:my |the )?(?:voice|vocals?))\b/.test(t)
    const vocoder = /\b(?:vocoder|vocode|robotic|robot voice|sound like a robot)\b/.test(t)
    const singing = targets.includes("voice") || focus.includes("voice") && /\b(?:it|that|them)\b/.test(t) || vocoder || throat
    const tune = /\b(?:pitch correction|pitch correct|auto[ -]?tune|fix my pitch)\b/.test(t) || singing && /\b(?:tune|tuning)\b/.test(t)
    const doubling = singing && /\b(?:double|doubled|doubling)\b/.test(t) || /\b(?:add a double|vocal doubling|double track|double my voice)\b/.test(t)
    if (throat || dry || vocoder || tune || doubling) {
      if (!s.take) throw Error("Sing a vocal first, then try the effect.")
      if (dry) vocalLayer(s, "Dry")
      if (tune) vocalLayer(s, "Tune", !muted)
      if (doubling) vocalLayer(s, "Double", !muted)
      if (vocoder) vocalLayer(s, "Vocoder", !muted)
      targets = [];
      focus = ["voice"];
      mark()
    }
    const keyPatch = first(KEYS, t) || (/\bpiano\b/.test(t) ? "Rhodes" : /\b(?:pluck|plucky)\b/.test(t) ? "Pluck" : null)
    if (keyPatch && (!targets.includes("bass") && !targets.includes("lead") || /\b(?:organ|piano|strings|rhodes)\b/.test(t))) {
      if (!muted) s.keys = keyPatch as Score["keys"];
      if (!targets.includes("keys")) targets.push("keys");
      mark()
    }
    if (/\b(?:sub|slap|plucked|finger|synth)\b/.test(t) && targets.includes("bass")) {
      s.bass = /\bsub\b/.test(t) ? "Sub" : /synth/.test(t) ? "Synth" : "Finger";
      mark()
    }
    const lead = first(LEADS, t)
    if (lead) {
      if (!muted) s.lead = lead as Score["lead"]
      if (!targets.includes("lead")) targets.push("lead");
      mark()
    }
    if (targets.length) {
      focus = targets
      if (fx || pan) {
        if (!muted && /\b(?:add|bring in|give me|put in|play|enable|unmute)\b/.test(t) && !/\b(?:add|play) (?:a |some |more |a little )?(?:reverb|echo|delay|room|pan)\b/.test(t)) for (const id of targets) partOn(s, id, true)
        mark();
        continue
      }
      const isolated = /\b(?:solo|isolate|on (?:its|their) own|by (?:itself|themselves))\b/.test(t)
      const limited = !pattern && !shaping && !/\b(?:just|only) (?:add|give|make|put|mute|cut|remove|play a|turn|change|a (?:little|bit|touch)|slightly|more|less|up|down|on|in)\b/.test(t) &&
        !/\b(?:like|louder|quieter|softer|up|down|volume|percent)\b|%/.test(t) && /\b(?:only|just)\b/.test(t)
      if (alone || !muted && (isolated || limited)) {
        if (/\bdrums\b/.test(t)) targets = Array.from(new Set([...targets, ...KIT]))
        isolate(s, targets)
      } else {
        for (const id of targets) {
          if (id === "voice" && !s.take && muted) {
            s.parts.voice.on = false;
            continue
          }
          const adjust = !shift && !shaping && !pattern && !/tempo|speed|swing|reverb|groov|jazz|up and down|down and up|(?:go|going|run|running|move|moving) (?:up|down)|^arp (?:up|down)|echo|filter|bring|add |put |pick|bpm|drop|more like/.test(t) && (up.test(t) || down.test(t) || /%|percent/.test(t))
          if (adjust && !muted) {
            s.parts[id].gain = level(s.parts[id].gain, t)
            s.parts[id].on = s.parts[id].gain > 0
            if (id === "voice" && !s.take) throw Error("Sing a vocal first.")
          } else if (!(id === "keys" && shift)) partOn(s, id, !muted)
        }
      }
      mark()
    } else if (!ok && /\b(?:volume|louder|quieter|softer|turn (?:it )?(?:up|down))\b/.test(t)) {
      s.volume = muted ? 0 : level(s.volume, t);
      mark()
    }
    if (!ok && /\b(?:mute|solo|isolate|remove|cut) (?:it|that|them|those)\b/.test(t)) throw Error("Name an instrument first. Try “add a lead”, then “solo that”.")
    if (!ok) throw Error(`I couldn't map “${chunk.trim().slice(0, 65)}”. Try “organ chords”, “mute drums” or “120 BPM”.`)
  }
  if (!matched) throw Error("Try a track, style or tempo.")
  const code = changes(s, base)
  return { score: code ? s : base, title: text, code: code || "Already set", focus }
}
export const demoBars = (withVoice: boolean) => withVoice ? 28 : 22
export function stageTour(base: Score, inputs?: DemoInputs) {
  const first = factory("Disco")
  first.volume = base.volume
  first.scene = base.scene
  // A member's own vocal is never replaced by the example, or turned on by
  // the automatic band entrance. It stays muted in the instrumental tour.
  const samples = !base.take || base.take.example ? inputs : undefined
  const tour: { at: number; title: string; score: Score; code: string }[] = []
  let s = first
  const event = (bar: number, title: string, code: string) => {
    tour.push({ at: bar * 16, title, score: { ...s, take: samples ? s.take : base.take }, code })
  }
  const cue = (bar: number, title: string) => {
    const edit = direct(title, s)
    s = edit.score
    event(bar, title, bar ? edit.code : lines(edit.score)[2])
  }
  cue(0, "Start with warm disco chords")
  cue(2, "Make it sound like an organ")
  cue(4, "Give me a bouncing bass line")
  cue(6, "Bring in the kick and clap")
  if (samples) cue(8, "Two bars of A minor seven, then G major seven")
  cue(samples ? 9 : 8, "Add some hi-hats and tambourine")
  cue(10, "Add an arpeggiator")
  if (samples) {
    s = copyScore(s)
    s.take = samples.hum
    s.parts.voice.gain = .51
    partOn(s, "voice", true)
    event(12, "Let me hum a melody", `track("voice", true, 0.51)`)
    s = copyScore(s)
    s.take = null;
    s.parts.voice.on = false
    setNotes(s, "lead", samples.lead.map(n => ({ ...n })))
    const notes = s.melody.slice(0, 3).map(n => `[${n.at}, ${n.midi}, ${n.len}, ${Number(n.vel.toFixed(2))}]`)
    event(16, "Play that hum on the lead", `notes([${notes.join(", ")}, …])  ·  ${s.melody.length} notes`)
    s = copyScore(s);
    s.take = samples.vocal;
    s.parts.voice.gain = .84
    s.parts.lead.gain = .34;
    s.parts.arp.gain = .36
    partOn(s, "voice", true)
    event(20, "Make room for the vocal", `track("voice", true, 0.84)  ·  track("lead", true, 0.34)`)
    cue(24, "Double the vocals")
    cue(26, "Bring up the tambourine")
    cue(27, "Give me a drum fill")
    return tour
  }
  cue(12, "Play a lead over that")
  cue(16, "Strip it back to bass and keys")
  cue(18, "Bring the band back")
  cue(19, "Give me a drum fill")
  return tour
}
export const suggestions = ["Start with warm disco chords", "Make the chords sound like an organ", "Wider chords", "Give me a bouncing bass line", "Add an arpeggiator", "Kick on one and three", "Busier hi-hats", "Mute the drums", "Full band", "Solo the bass", "Add a flute lead", "Try a house beat at 124 BPM", "More swing", "Am9 D9 Gmaj7 E7", "Switch to a blue tunnel", "Make it jazzier", "Remix"]
