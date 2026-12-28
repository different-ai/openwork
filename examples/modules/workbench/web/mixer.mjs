import { capture, attachTap } from "/input.mjs"
import { rate, mix, assemble, wav, play } from "/pcm.mjs"
import { element, fail, signIn } from "/access.mjs"
import { viewers, download } from "/viewers.mjs"
import { collaboration } from "/forma.mjs"
const client = signIn()
const $ = id => document.getElementById(id)
const captureDevice = capture()
const tracks = ["A", "B"].map(name => ({ name, audio: null, gain: .75, semitones: 0, vocoder: false }))
const history = []
let playing, recording, processor, sharing, committed = false

function waveform(canvas, samples, index) {
  const g = canvas.getContext("2d")
  const { width, height } = canvas
  g.clearRect(0, 0, width, height)
  g.fillStyle = index ? "#5065b6" : "#007164"
  g.fillRect(0, height / 2, width, 1)
  if (!samples?.length) return
  const length = Math.max(...tracks.map(t => t.audio?.length ?? 0))
  for (let x = 0; x < width; x++) {
    let peak = 0
    const end = Math.min(samples.length, Math.ceil(length * (x + 1) / width))
    for (let i = Math.floor(length * x / width); i < end; i++) peak = Math.max(peak, Math.abs(samples[i]))
    const size = Math.min(height, peak * height * 2.8)
    g.fillRect(x, (height - size) / 2, 1, size)
  }
}
function render() {
  const active = Boolean(recording || playing || processor)
  const any = tracks.some(track => track.audio)
  const busy = sharing?.controls(active, any)
  const locked = active || Boolean(sharing?.locked)
  $("undo").disabled = locked || !history.length
  $("play").disabled = $("export").disabled = $("save-file").disabled = active || !any
  $("open").disabled = active || Boolean(busy)
  $("stop").disabled = !active
  $("monitor").disabled = active
  $("status").textContent = recording ? (committed ? "Recording " : "Starting ") + recording.name : processor ? "Mixing locally" : playing ? "Playing locally" : "Microphone off"
  $("status").classList.toggle("live", Boolean(recording))
  tracks.forEach((track, i) => {
    track.button.disabled = track.volume.disabled = track.pitch.disabled = track.fx.disabled = locked
    track.volume.value = Math.round(track.gain * 100)
    track.label.textContent = "Level " + track.name + " · " + track.volume.value + "%"
    track.pitch.value = track.semitones
    track.fx.checked = track.vocoder
    track.duration.textContent = track.audio ? (track.audio.length / rate).toFixed(2) + " seconds" : "No take"
    waveform(track.canvas, track.audio, i)
  })
}
function stop() {
  processor?.terminate()
  processor = null
  captureDevice.stop()
  if (playing) void playing.close()
  playing = recording = null
  committed = false
  render()
}
async function take(track) {
  if (recording || playing || processor || sharing?.locked) return
  recording = track
  render()
  try {
    await captureDevice.start(session => {
      const { context } = session
      if (context.sampleRate !== rate) throw new Error("A 48 kHz audio device is required.")
      const at = context.currentTime + .08
      const chunks = []
      const detach = attachTap(session, "record", chunk => {
        chunks.push(chunk)
        track.duration.textContent = ((chunk.offset + chunk.samples.length) / rate).toFixed(2) + " seconds"
      }, at, $("monitor").checked)
      const other = tracks.find(item => item !== track)
      const playback = play(context, mix([other]), at)
      committed = true
      render()
      return () => {
        detach()
        playback?.stop()
        if (!chunks.length) return
        const samples = assemble(chunks)
        history.push({ track, before: track.audio, id: track.takeId })
        track.takeId = crypto.randomUUID()
        if (history.length > 6) history.shift()
        track.audio = samples
      }
    }, { clock: true, seconds: 60, onEnd: stop })
  } catch (error) { stop(); fail(error) }
}
function setup(track) {
  const box = element("section", undefined, "panel track")
  const left = element("div")
  track.button = element("button", "Record " + track.name, "rec")
  track.button.onclick = () => take(track)
  left.append(element("h2", "Track " + track.name), track.button)
  track.canvas = element("canvas")
  Object.assign(track.canvas, { width: 1060, height: 185 })
  track.canvas.setAttribute("aria-label", "Waveform " + track.name)
  const right = element("div")
  const level = element("label")
  const label = track.label = element("span", "Level " + track.name + " · 75%")
  const volume = track.volume = element("input")
  Object.assign(volume, { type: "range", min: 0, max: 100, value: 75 })
  volume.oninput = () => {
    track.gain = Number(volume.value) / 100
    label.textContent = "Level " + track.name + " · " + volume.value + "%"
  }
  level.append(label, volume)
  track.duration = element("span", undefined, "subtle")
  const pitch = element("label", "Pitch " + track.name, "pitch")
  const choice = track.pitch = element("select")
  for (let i = -12; i <= 12; i++) choice.add(new Option((i > 0 ? "+" : "") + i + " st", i))
  choice.onchange = () => { track.semitones = Number(choice.value) }
  pitch.append(choice)
  const effect = element("label", undefined, "fx")
  const fx = track.fx = element("input")
  fx.type = "checkbox"
  fx.onchange = () => { track.vocoder = fx.checked }
  effect.append(fx, "Vocoder " + track.name)
  right.append(track.duration, level, pitch, effect)
  box.append(left, track.canvas, right)
  $("tracks").append(box)
}

$("stop").onclick = stop
$("undo").onclick = () => {
  const entry = history.pop()
  if (entry) Object.assign(entry.track, { audio: entry.before, takeId: entry.id })
  render()
}
$("play").onclick = async () => {
  const context = playing = new AudioContext({ sampleRate: rate })
  render()
  try {
    await context.resume()
    if (playing !== context) return
    prepare(samples => {
      const source = play(context, samples, context.currentTime + .04)
      source.onended = () => { if (playing === context) stop() }
    })
  } catch (error) { stop(); fail(error) }
}
function prepare(complete) {
  const worker = processor = new Worker("/render-mix.mjs", { type: "module" })
  render()
  worker.onmessage = ({ data }) => {
    if (processor !== worker) return
    worker.terminate()
    processor = null
    try { complete(data); render() } catch (error) { stop(); fail(error) }
  }
  worker.onerror = () => {
    if (processor !== worker) return
    stop()
    fail(new Error("Mixing failed. Your takes are still here."))
  }
  worker.postMessage(tracks.map(({ audio, gain, semitones, vocoder }) => ({ audio, gain, semitones, vocoder })))
}
$("export").onclick = () => prepare(samples => download(wav(samples), "audio/wav", "mix.wav"))
document.addEventListener("keydown", event => { if (event.key === "Escape") stop() })
document.addEventListener("visibilitychange", () => { if (document.hidden) stop() })
addEventListener("pagehide", () => { stop(); client.close() })
try {
  const format = await client.call("daybook.audio@1")
  if (format.rate !== rate || format.tracks !== tracks.length) throw new Error("The audio format has changed.")
  const { operations, identity } = await client.discover()
  tracks.forEach(setup)
  if (["forma.save@1", "forma.open@1"].every(name => operations.some(op => op.action === name))) {
    sharing = collaboration(client, tracks, render)
  }
  viewers(identity, tracks, project => {
    if (recording || playing || processor || $("open").disabled) throw new Error("Finish the current operation before opening a project.")
    tracks.forEach((track, i) => Object.assign(track, project[i], { takeId: crypto.randomUUID() }))
    history.length = 0
    sharing?.reset()
    render()
  })
  render()
} catch (error) { fail(error) }
