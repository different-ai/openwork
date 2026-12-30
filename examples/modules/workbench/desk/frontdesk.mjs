import { signIn, fail } from "/access.mjs"
import { draw } from "/ink.mjs"
const client = signIn()
const $ = id => document.getElementById(id)
const canvas = document.querySelector("canvas")
const drawing = []
let current, open, reset, pending, pointer
function clear() {
  drawing.length = 0
  pointer = null
  draw(canvas, drawing)
  $("send").disabled = true
}
function finish() {
  clearTimeout(reset)
  clear()
  open = null
  $("entry").hidden = true
  $("welcome").hidden = false
  document.querySelector("[role=alert]").hidden = true
}
function lock(busy) {
  pending = busy
  $("ask").disabled = $("clear").disabled = $("skip").disabled = busy
  $("send").disabled = busy || !drawing.length
}
$("ask").onclick = async () => {
  if (pending) return
  lock(true)
  current ??= crypto.randomUUID()
  try {
    open = await client.call("visits.arrive@1", {}, { request: current })
    current = null
    $("welcome").hidden = true
    $("entry").hidden = false
    document.querySelector("[role=alert]").hidden = true
    reset = setTimeout(finish, 60_000)
  } catch (error) { fail(error) } finally { lock(false) }
}
function point(event) {
  const box = canvas.getBoundingClientRect()
  const unit = n => Math.max(0, Math.min(1000, Math.round(n * 1000)))
  return [unit((event.clientX - box.left) / box.width), unit((event.clientY - box.top) / box.height)]
}
canvas.onpointerdown = event => {
  if (!open || pending || pointer != null || drawing.length >= 24) return
  pointer = event.pointerId
  canvas.setPointerCapture(pointer)
  drawing.push([point(event)])
}
canvas.onpointermove = event => {
  if (pending || event.pointerId !== pointer) return
  const stroke = drawing.at(-1)
  if (stroke.length < 300) stroke.push(point(event))
  draw(canvas, drawing)
}
canvas.onlostpointercapture = event => {
  if (event.pointerId !== pointer) return
  pointer = null
  if (drawing.at(-1)?.length === 1) drawing.pop()
  $("send").disabled = !drawing.length || pending
}
$("skip").onclick = finish
$("clear").onclick = clear
$("send").onclick = async () => {
  if (pending || !open || pointer != null || !drawing.length) return
  const { key, revision } = open
  lock(true)
  try {
    await client.call("visits.sign@1", { key, revision, drawing }, { request: key })
    finish()
  } catch (error) { if (open) fail(error) }
  finally { lock(false) }
}
document.addEventListener("visibilitychange", () => { if (document.hidden && open) finish() })
addEventListener("pagehide", () => { finish(); client.close() })
try {
  const { brand, location } = await client.call("visits.welcome@1")
  document.querySelector("#brand span").textContent = brand
  document.querySelector("footer").textContent = location
  finish()
} catch {
  document.querySelector("a").hidden = false
  fail(new Error("This desk is offline. Please contact staff."))
}
