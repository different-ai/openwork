import { test } from "bun:test"
import assert from "node:assert/strict"
import { direct, readChords, stageTour, suggestions } from "../directions"
import { IDS, STYLES, FX, arrange, copyScore, factory, lines, readScore, type Score } from "../score"
import { makeHum } from "../example"
import { processVoice, melodyFrom } from "../voice"
import { labels } from "../intent"
import { buildSong, order, parseSections, serializeSections } from "../song"
import { midi, parseProject, project } from "../files"

const base = factory()
const edit = (text: string, input = base) => direct(text, input).score
const enabled = (s: Score) => IDS.filter((id) => s.parts[id].on)
const approx = (n: number, want: number) => assert.ok(Math.abs(n - want) < 1e-5, `${n} ≠ ${want}`)
const chords = [
  ["One bar of G major, two bars of E minor, one bar of C", "G Em Em C"],
  ["D minor for one bar then two of G7 then one of C major seven", "Dm G7 G7 Cmaj7"],
  ["two bars of A minor seven, then two bars of G major seven", "Am7 Am7 Gmaj7 Gmaj7"],
  ["A♭maj7, B♭m7, E♭9, C7", "Abmaj7 Bbm7 Eb9 C7"],
  ["C# minor for two bars, then G sharp minor", "C#m C#m G#m G#m"],
  ["Change the first two bars to D minor and G major seven", "Dm Gmaj7 Fmaj9 D7"],
  ["Now, make the third chord minor", "Gm9 C13 Fm9 D7"],
  ["Can we change bar 2 to E flat major seven?", "Gm9 Ebmaj7 Fmaj9 D7"],
  ["Make the last two chords F#7", "Gm9 C13 F#7 F#7"],
  ["Replace the 3rd chord with D9", "Gm9 C13 D9 D7"],
  ["Make the third bar like the first bar", "Gm9 C13 Gm9 D7"],
  ["Change chord two to the same as chord four", "Gm9 D7 Fmaj9 D7"],
  ["Put a G7 in the second bar", "Gm9 G7 Fmaj9 D7"],
  ["Try a different chord on the last bar", "Gm9 C13 Fmaj9 E7"],
  ["Set the first chord to major seven", "Gmaj7 C13 Fmaj9 D7"],
  ["Put D7 in the third bar and add a tambourine", "Gm9 C13 D7 D7"],
]

test("chord durations, accidentals and invalid edits", () => {
  for (const [request, want] of chords) assert.equal(edit(request).chords.join(" "), want, request)
  assert.throws(() => readChords("C D E F G"))
  assert.throws(() => readChords("C for 3 bars and D for two bars"))
  assert.throws(() => readChords("D#m/A#"))
  assert.throws(() => edit("Make the first chord D E"))
  assert.throws(() => edit("change bar 2 to Q"))
  assert.throws(() => edit("tempo(77)\nunknown(5)"))
  assert.throws(() => readScore("notes([[1,64,1,1],[1,66,1,0.5]])", base))
  assert.equal(base.bpm, 116)
})

test("levels, transposition and instrument changes", () => {
  const louder = edit("make the drums 10% louder")
  for (const id of ["kick", "clap", "hats"] as const) approx(louder.parts[id].gain, base.parts[id].gain + 0.1)
  approx(edit("turn the kick up 5 percent").parts.kick.gain, 0.91)
  approx(edit("turn the kick down to 5 percent").parts.kick.gain, 0.05)
  approx(edit("reduce the bass by 15%").parts.bass.gain, 0.67)
  approx(edit("Make the bassline bounce a bit more").parts.bass.gain, base.parts.bass.gain)
  assert.equal(edit("Make the bassline bounce a bit more").bassLine, "Bounce")
  assert.deepEqual(enabled(edit("Give the bass to me on its own")), ["bass"])
  assert.deepEqual(edit("Transpose it to Bb").chords, ["Bbm9", "Eb13", "Abmaj9", "F7"])
  assert.deepEqual(edit("Transpose to A").chords, ["Am9", "D13", "Gmaj9", "E7"])
  assert.deepEqual(enabled(edit("Okay, can we start with a couple of disco chords?")), ["keys"])
  assert.deepEqual(enabled(edit("Make those keys just a little more like an organ")), enabled(base))
  assert.equal(edit("Make those keys just a little more like an organ").keys, "Organ")
})

test("bar and beat selections, hits, fills, solos and spoken tempos", () => {
  const groove = edit("Kick on one and three, clap on two and four, hats on the offbeats")
  assert.equal(groove.parts.kick.grid, "X.......X.......".repeat(4))
  assert.equal(groove.parts.clap.grid, "....X.......X...".repeat(4))
  assert.equal(groove.parts.hats.grid, "..X...X...X...X.".repeat(4))
  for (const [req, want] of [
    ["Kick on every beat except the last one", "X...X...X......."],
    ["Kick on every beat except beat two", "X.......X...X..."],
    ["Kick on every beat except the second beat", "X.......X...X..."],
    ["Kick on every beat except the second and fourth", "X.......X......."],
    ["Kick on beat one only", "X..............."],
  ]) {
    const score = edit(req)
    assert.equal(score.parts.kick.grid, want.repeat(4), req)
    for (const id of IDS.slice(1)) assert.deepEqual(score.parts[id], base.parts[id], `${req} changed ${id}`)
  }
  const rest = ".".repeat(16)
  const lastKick = edit("Remove the last kick")
  assert.equal(lastKick.parts.kick.grid, base.parts.kick.grid.slice(0, 60) + "....")
  assert.equal(lastKick.parts.kick.on, true)
  const lastHat = edit("Remove the last hi-hat in the first bar")
  assert.equal(
    lastHat.parts.hats.grid,
    base.parts.hats.grid.slice(0, 14) + ".." + base.parts.hats.grid.slice(16)
  )
  assert.equal(
    edit("add a tambourine in the last bar").parts.tamb.grid,
    rest.repeat(3) + base.parts.tamb.grid.slice(48)
  )
  assert.equal(
    edit("Add offbeat hats in bar three").parts.hats.grid,
    base.parts.hats.grid.slice(0, 32) + "..X...X...X...X." + base.parts.hats.grid.slice(48)
  )
  const drop = edit("Mute the drums in bars two through four")
  for (const id of ["kick", "clap", "hats", "tamb"] as const)
    assert.equal(drop.parts[id].grid, base.parts[id].grid.slice(0, 16) + rest.repeat(3))
  assert.deepEqual(drop.parts.keys, base.parts.keys)
  const extra = edit("Clap on two and four, then add an extra clap at the end")
  assert.equal(extra.parts.clap.grid, base.parts.clap.grid.slice(0, 63) + "X")
  assert.equal(edit("Take the bass out on beat four").parts.bass.grid, "X..x..X.X.x.....".repeat(4))
  assert.equal(
    edit("No snare on beat four of bar three").parts.clap.grid,
    base.parts.clap.grid.slice(0, 44) + "...." + base.parts.clap.grid.slice(48)
  )
  assert.equal(
    edit("Add a drum fill in the second bar").parts.clap.grid,
    base.parts.clap.grid.slice(0, 24) + "..x.XxXX" + base.parts.clap.grid.slice(32)
  )
  assert.deepEqual(enabled(edit("Replace the drums with a single kick every beat")), [
    "kick",
    "bass",
    "keys",
    "arp",
  ])
  assert.deepEqual(enabled(edit("Drop the drums except for the kick")), ["kick", "bass", "keys", "arp"])
  assert.throws(() => edit("Mute the bass on bar 5"))
  assert.throws(() => edit("Mute the bass in bars four through one"))
  assert.throws(() => edit("Turn the bass down in bar three"))
  const intro = edit("Strip it back to just the keys for the first two bars")
  for (const id of ["kick", "clap", "hats", "tamb", "bass", "arp"] as const)
    assert.equal(intro.parts[id].grid, rest.repeat(2) + base.parts[id].grid.slice(32))
  assert.deepEqual(intro.parts.keys, base.parts.keys)
  assert.equal(edit("Set the tempo to one hundred and twenty BPM").bpm, 120)
  assert.equal(edit("One thirty five bpm").bpm, 135)
  assert.equal(edit("Make the tempo eighty-six").bpm, 86)
  assert.throws(() => edit("Two hundred BPM"))
  approx(edit("Turn the bass down a touch and just give me a kick on every beat").parts.bass.gain, 0.755)
  approx(edit("Bring out that tambourine").parts.tamb.gain, 0.62)
  const mutedBass = edit("Mute bass in bars 1 and 3", edit("Bass C3 D3 E3 F3"))
  assert.deepEqual(
    mutedBass.pitches.bass.map((n) => n.at),
    [16, 20, 24, 28, 48, 52, 56, 60]
  )
  assert.deepEqual(
    edit("Mute lead on the third bar", edit("Lead C4 D4 E4 G4")).melody.map((n) => n.at),
    [0, 4, 8, 12, 16, 20, 24, 28, 48, 52, 56, 60]
  )
})

test("automatic leads follow new chords after reload while edited pitches stay fixed", () => {
  const bar1 = edit("Lead C4 E4 G4 A4")
  assert.deepEqual(edit("Change the first chord to Bb7", bar1).melody, bar1.melody)
  for (const style of STYLES) {
    const fresh = factory(style)
    const request = "Dm Em Am G"
    const reopened = parseProject(project(fresh)).score
    const next = edit(request, fresh)
    assert.notDeepEqual(next.melody, fresh.melody)
    assert.deepEqual(edit(request, reopened).melody, next.melody)
    const edited = copyScore(fresh)
    edited.melody[0].vel = 0.6
    const manual = parseProject(project(edited)).score
    assert.deepEqual(edit(request, manual).melody, manual.melody)
  }
})

test("follow-up directions retain their instrument and register", () => {
  const walk = edit("Walking bass")
  assert.notDeepEqual(
    arrange(walk).steps[0].filter((h) => h.id === "bass"),
    arrange(edit("Bm7 Amaj7", walk)).steps[0].filter((h) => h.id === "bass")
  )
  assert.equal(edit("Give me a blue tunnel").scene, "Lagoon")
  assert.deepEqual(lines(base), lines(factory()))
  approx(edit("a bit quieter").volume, 0.655)
  approx(direct("make it a bit quieter", base, ["keys"]).score.parts.keys.gain, 0.635)
  approx(edit("turn the keys down by ten percent").parts.keys.gain, 0.6)
  approx(edit("set the keys to eighty five percent").parts.keys.gain, 0.85)
  assert.equal(edit("turn the keys up").register.keys, 0)
  assert.equal(edit("Raise the chords by two semitones").register.keys, 2)
  assert.equal(edit("Drop the bass by an octave").register.bass, -12)
  const organ = direct("I want it to sound more like an organ", base)
  const higher = direct("Play it higher", organ.score, organ.focus)
  assert.deepEqual(higher.score.register, { bass: 0, keys: 12, arp: 0 })
  assert.deepEqual(higher.score.melody, organ.score.melody)
  assert.deepEqual(direct("Play it lower", higher.score, higher.focus).score, organ.score)
  assert.equal(direct("Make that go down instead", base, ["arp"]).score.arp, "Down")
  assert.equal(direct("Make it go up and down", edit("arp down"), ["arp"]).score.arp, "Bounce")
  assert.equal(direct("Mute that", base, ["keys"]).score.parts.keys.on, false)
  assert.deepEqual(enabled(direct("Solo that", base, ["keys"]).score), ["keys"])
  assert.throws(() => direct("Mute that", base))
  assert.throws(() => direct("Solo that", base))
  assert.throws(() => direct("Give me a deeper voice", base))
  assert.throws(() => readScore("throat(1.26)", base))
  assert.throws(() => readScore("register(0, 25, 0)", base))
})

test("pitch detection, layered vocal effects and throat length preserve the original take", () => {
  const t = makeHum(),
    pitches = melodyFrom(t, ["Am7", "Am7", "Gmaj7", "Gmaj7"], true)
  assert.equal(pitches.length, 16)
  const sung = { ...factory(), take: t }
  const together = edit("Add a vocoder with a deeper voice", sung)
  assert.equal(together.vocal, "Vocoder")
  approx(together.throat, 1.1)
  const larger = direct("Make it a little deeper", together, ["voice"]).score
  approx(larger.throat, 1.15)
  approx(edit("Make my voice twenty percent deeper", sung).throat, 1.2)
  approx(edit("Make my voice sound a bit lighter", sung).throat, 0.95)
  approx(edit("Set throat length to 110%", sung).throat, 1.1)
  approx(edit("Decrease throat length by five percent", sung).throat, 0.95)
  assert.throws(() => edit("Set throat length to 135%", sung))
  const trio = edit("Tune the vocals, double them and add a vocoder", larger)
  assert.equal(trio.vocal, "Tune + Double + Vocoder")
  assert.equal(edit("Remove the vocoder", trio).vocal, "Tune + Double")
  assert.equal(edit("Dry vocals", trio).vocal, "Dry")
  approx(edit("Make my voice normal", trio).throat, 1)
  const originalData = t.data.slice()
  for (const vocal of FX)
    for (const throat of [0.8, 1, 1.25]) {
      const combo = { ...sung, vocal, throat }
      const samples = processVoice(combo)!
      assert.equal(samples.length, t.data.length)
      assert.ok(samples.every(Number.isFinite) && samples.some((x) => Math.abs(x) > 0.08))
      assert.equal(processVoice(combo) === samples, true)
      assert.equal(lines(readScore(lines(combo).join("\n"), base)).join("\n"), lines(combo).join("\n"))
    }
  assert.deepEqual(t.data, originalData)
}, 30000)

test("instrumental demo enters on the intended bars", () => {
  assert.deepEqual(
    stageTour(base).map((x) => x.at / 16),
    [0, 2, 4, 6, 8, 10, 12, 16, 18, 19]
  )
})

const cases = [
  ...new Set([
    ...suggestions,
    ...chords.map(([s]) => s),
    ...labels
      .filter((x) => x && !/^(?:Hum |Finish chords|Record vocals|Stop listening)/.test(x))
      .map((x) => x.replace(/^Chord /, "")),
    "128 BPM",
    "play bass C3 E3 G3 A3",
    "Lead C5 D5 F5 G5",
    "arp E4 B4 G4 D5",
    "Start with warm disco chords",
    "New groove",
    "Give me a driving bass",
    "Try a walking bass",
    "make the bassline bounce a bit more",
    "Put the clap on two and four",
    "Try punchier drums",
    "turn the kick down by 15 percent",
    "Set master volume to 66%",
    "pan bass to the left",
    "pan lead 15% right",
    "more echo on keys",
    "wider bass",
    "busier hats",
    "bass up two semitones",
    "transpose up an octave",
    "transpose it to Bb",
    "key of D major",
    "change the piano to an organ",
    "make the drums 10% louder",
    "Kick on every beat except the last one",
    "just the bass",
    "add a tambourine and an arpeggiator",
    "more reverb on the vocals",
    "switch to a red tunnel",
    "give me new chords",
    "major chords",
    "arpeggio up and down",
    "simpler chords",
    "swing 25%",
    "make it more pop",
    "the bassline is too loud",
    "make those strings a little warmer",
    "kick on one and three, clap on two and four, hats on the offbeats",
    "Remove the last kick",
    "Remove the last hi-hat in the first bar",
    "Mute the drums for the last bar",
    "Add a tambourine in bar 4",
    "Offbeat hats on bar 3",
    "No snare on beat four of bar three",
    "Add a drum fill in the second bar",
    "Set the tempo to one hundred and twenty BPM",
    "Kick on beats 1 and 2 of bar three",
    "Clap on two and four, then add an extra clap at the end",
    "Replace the drums with a single kick every beat",
    "Strip it back to just the keys for the first two bars",
  ]),
]
for (const style of STYLES) {
  test(`${style}: scores, sections, vocal data and MIDI survive ${cases.length} edits`, () => {
    const s = factory(style)
    s.take = {
      rate: 8000,
      bpm: s.bpm,
      offset: 0,
      data: Float32Array.from({ length: 4000 }, (_, i) => 0.14 * Math.sin(0.183 * i)),
    }
    const original = lines(s)
    for (const request of cases) {
      try {
        const x = /^(Mute|Solo) that$/.test(request) ? direct(request, s, ["keys"]).score : edit(request, s),
          rows = lines(x)
        assert.deepEqual(lines(readScore(rows.join("\n"), copyScore(s))), rows)
        assert.deepEqual(lines(s), original)
        const song = arrange(x)
        assert.equal(song.steps.length, 64)
        for (const hit of song.steps.flat()) {
          assert.ok(Number.isInteger(hit.midi) && hit.midi >= 0 && hit.midi <= 127)
          assert.ok(Number.isFinite(hit.len) && hit.len > 0 && hit.vel >= 0 && hit.vel <= 1)
        }
        if (enabled(x).length) {
          const parts = buildSong(x)
          const saved = serializeSections(parts)
          assert.deepEqual(serializeSections(parseSections(saved)), saved)
          assert.equal(order(parts, x).length, 6)
        }
      } catch (e) {
        throw Error(`${style}: ${request}: ${String(e)}`)
      }
    }
    const arranged = buildSong(s)
    const restored = parseProject(project(s, arranged))
    assert.deepEqual(lines(restored.score), original)
    assert.deepEqual(serializeSections(restored.sections), serializeSections(arranged))
    assert.equal(project(restored.score, restored.sections) === project(s, arranged), true)
    assert.deepEqual(midi(restored.score, restored.sections), midi(s, arranged))
  }, 15000)
}
