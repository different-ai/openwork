import { capture, attachTap } from "/input.mjs"
import { rate, mix, assemble, wav, play } from "/pcm.mjs"
import { element, fail, signIn } from "/access.mjs"
const client = signIn()
const $ = id => document.getElementById(id)
const captureDevice = capture()
const tracks = ["A", "B"].map(name => ({ name, audio: null, gain: .75 }))
const history = []
let playing, recording, committed = false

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
  const active = Boolean(recording || playing)
  const any = tracks.some(track => track.audio)
  $("undo").disabled = active || !history.length
  $("play").disabled = $("export").disabled = active || !any
  $("stop").disabled = !active
  $("monitor").disabled = active
  $("status").textContent = recording ? (committed ? "Recording " : "Starting ") + recording.name : playing ? "Playing locally" : "Microphone off"
  $("status").classList.toggle("live", Boolean(recording))
  tracks.forEach((track, i) => {
    track.button.disabled = track.volume.disabled = active
    track.duration.textContent = track.audio ? (track.audio.length / rate).toFixed(2) + " seconds" : "No take"
    waveform(track.canvas, track.audio, i)
  })
}
function stop() {
  captureDevice.stop()
  if (playing) void playing.close()
  playing = recording = null
  committed = false
  render()
}
async function take(track) {
  if (recording || playing) return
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
        history.push({ track, before: track.audio })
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
  const label = element("span", "Level " + track.name + " · 75%")
  const volume = track.volume = element("input")
  Object.assign(volume, { type: "range", min: 0, max: 100, value: 75 })
  volume.oninput = () => {
    track.gain = Number(volume.value) / 100
    label.textContent = "Level " + track.name + " · " + volume.value + "%"
  }
  level.append(label, volume)
  track.duration = element("span", undefined, "subtle")
  right.append(track.duration, level)
  box.append(left, track.canvas, right)
  $("tracks").append(box)
}

$("stop").onclick = stop
$("undo").onclick = () => {
  const entry = history.pop()
  if (entry) entry.track.audio = entry.before
  render()
}
$("play").onclick = async () => {
  const context = playing = new AudioContext({ sampleRate: rate })
  render()
  try {
    await context.resume()
    if (playing !== context) return
    const source = play(context, mix(tracks), context.currentTime + .04)
    source.onended = () => { if (playing === context) stop() }
  } catch (error) { stop(); fail(error) }
}
$("export").onclick = () => {
  const link = element("a")
  link.href = URL.createObjectURL(new Blob([wav(mix(tracks))], { type: "audio/wav" }))
  link.download = "mix.wav"
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 2000)
}
document.addEventListener("keydown", event => { if (event.key === "Escape") stop() })
document.addEventListener("visibilitychange", () => { if (document.hidden) stop() })
addEventListener("pagehide", () => { stop(); client.close() })
try {
  const format = await client.call("daybook.audio@1")
  if (format.rate !== rate || format.tracks !== tracks.length) throw new Error("The audio format has changed.")
  tracks.forEach(setup)
  render()
} catch (error) { fail(error) }
