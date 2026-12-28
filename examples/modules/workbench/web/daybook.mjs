import { signIn, element, fail } from "/access.mjs"
import { capture, attachTap } from "/input.mjs"
import { footControl } from "/gesture.mjs"

const $ = id => document.getElementById(id)
const client = signIn()
const input = capture()
const audio = document.querySelector("audio")
const filter = document.querySelector("input[type=search]")
let key = crypto.randomUUID(), revision = 0, seconds = 0, recording, clip, markTimer
let generation = 0, listRequest = 0, opening = 0, transcribing
const clock = value => [Math.floor(value / 60), value % 60].map(n => String(n).padStart(2, "0")).join(":")
const notice = (label, live = false) => {
  $("status").textContent = label
  $("status").classList.toggle("live", live)
}
function addStamp(label) {
  const target = $("note")
  const text = "[" + (input.active && recording ? clock(seconds) : new Date().toLocaleTimeString()) + "] " + label
  target.setRangeText(text, target.selectionStart, target.selectionEnd, "end")
  target.dispatchEvent(new Event("input"))
}
const pedal = footControl($("note"), () => addStamp(""))
function setPedal(enabled) {
  if (enabled) pedal.arm()
  else pedal.stop()
  $("foot").textContent = enabled ? "Disarm pedal" : "Arm pedal"
  $("foot").setAttribute("aria-pressed", String(enabled))
}
$("foot").onclick = () => setPedal(!pedal.armed)
function resetClip() {
  generation++
  transcribing?.abort()
  transcribing = null
  clip = null
  audio.pause()
  if (audio.src) URL.revokeObjectURL(audio.src)
  audio.removeAttribute("src")
  audio.hidden = true
  $("transcribe").disabled = true
  $("transcribe").textContent = "Transcribe on this computer"
}
function stop() {
  input.stop()
  clearInterval(recording)
  clearTimeout(markTimer)
  $("cooldown").textContent = ""
  recording = null
  notice("Microphone off")
  $("listen").textContent = "Listen for claps"
  $("listen").disabled = false
  $("stop").disabled = true
  $("record").disabled = false
}
function emergency() {
  stop()
  setPedal(false)
}
async function begin(mode) {
  if (input.active) return
  const record = mode === "record"
  if (record) resetClip()
  const take = generation
  $("stop").disabled = false
  $("record").disabled = true
  $("listen").disabled = record
  if (!record) $("listen").textContent = "Pause listening"
  notice("Requesting microphone…", true)
  try {
    await input.start(session => {
      if (!record) {
        notice("Listening locally", true)
        return attachTap(session, "gesture", async () => {
          $("cooldown").textContent = "Cooling down"
          clearTimeout(markTimer)
          markTimer = setTimeout(() => { $("cooldown").textContent = "Ready" }, 2200)
          try {
            await client.call("daybook.mark@1", { source: "double-clap" })
            if (session.current() && generation === take) addStamp("Clap marker ")
          } catch (error) { if (session.current()) fail(error) }
        })
      }
      const chunks = []
      const recorder = new MediaRecorder(session.stream, { mimeType: "audio/webm", audioBitsPerSecond: 64_000 })
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data) }
      recorder.onerror = session.ended
      recorder.onstop = () => {
        if (generation !== take || !chunks.length) return
        clip = new Blob(chunks, { type: "audio/webm" })
        audio.src = URL.createObjectURL(clip)
        audio.hidden = false
        $("transcribe").disabled = false
      }
      recorder.start()
      notice("Recording", true)
      const start = performance.now()
      const show = () => {
        seconds = Math.floor((performance.now() - start) / 1000)
        $("time").textContent = clock(seconds)
      }
      show()
      recording = setInterval(show, 200)
      return () => { if (recorder.state === "recording") recorder.stop() }
    }, { seconds: record ? 30 : 120, clock: !record, onEnd: stop })
  } catch (error) { stop(); fail(error) }
}
$("listen").onclick = () => input.active ? stop() : begin("listen")
$("record").onclick = () => begin("record")
$("stop").onclick = emergency
document.addEventListener("keydown", event => { if (event.key === "Escape") emergency() }, true)
document.addEventListener("visibilitychange", () => { if (document.hidden) emergency() })

$("transcribe").onclick = async () => {
  if (!clip) return
  const turn = generation
  const target = clip
  transcribing = new AbortController()
  const { signal } = transcribing
  $("transcribe").disabled = true
  $("transcribe").textContent = "Transcribing…"
  try {
    const bytes = new Uint8Array(await target.arrayBuffer())
    let binary = ""
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
    const value = await client.call("daybook.transcribe@1", { clip: btoa(binary) }, { signal })
    if (turn !== generation) return
    $("note").value += ($("note").value ? "\n" : "") + value.text
    $("note").dispatchEvent(new Event("input"))
  } catch (error) { if (!signal.aborted) fail(error) }
  finally {
    if (turn === generation) {
      $("transcribe").disabled = false
      $("transcribe").textContent = "Transcribe on this computer"
    }
  }
}
function load(item) {
  opening++
  emergency()
  resetClip()
  key = item?.key ?? crypto.randomUUID()
  revision = item?.revision ?? 0
  seconds = item?.value.duration ?? 0
  $("time").textContent = clock(seconds)
  $("title").value = item?.value.title ?? ""
  $("note").value = item?.value.text ?? ""
  $("saved").textContent = revision ? "Saved · Revision " + revision : ""
}
$("new").onclick = () => load()
async function list() {
  const request = ++listRequest
  try {
    const rows = await client.call("daybook.list@1", { q: filter.value })
    if (request !== listRequest) return
    $("saved-notes").replaceChildren(...rows.map(row => {
      const open = element("button", row.title + " · " + clock(row.duration))
      open.onclick = async () => {
        const sequence = ++opening
        try {
          const item = await client.call("daybook.open@1", { key: row.key })
          if (sequence === opening) load(item)
        } catch (error) { fail(error) }
      }
      return open
    }))
  } catch (error) { fail(error) }
}
$("save").onclick = async () => {
  const text = $("note").value, title = $("title").value
  if (!text.trim() || !title.trim()) return fail(new Error("Give the note a title and some text."))
  $("save").disabled = true
  try {
    const saved = await client.call("daybook.save@1", { key, revision, title, text, duration: seconds })
    if (saved.key === key) {
      revision = saved.revision
      if (text === $("note").value && title === $("title").value) $("saved").textContent = "Saved · Revision " + revision
    }
    await list()
  } catch (error) { fail(error) }
  finally { $("save").disabled = false }
}
filter.oninput = list
$("note").oninput = $("title").oninput = () => { opening++; $("saved").textContent = "Unsaved changes" }
addEventListener("pagehide", () => { emergency(); pedal.close(); resetClip(); client.close() })
try {
  const { operations } = await client.discover()
  if (operations.some(item => item.action === "daybook.transcribe@1")) {
    $("transcribe").hidden = false
    $("scope").textContent = "Clips stay in this tab unless you send one to local transcription. Only the written note is saved."
  }
  await list()
} catch (error) { fail(error) }
