import { element, signIn, fail } from "/access.mjs"
const client = signIn()
const $ = id => document.getElementById(id)
const clock = time => new Date(time).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit", second: "2-digit" })
let generation = 0, timer, actions
async function refresh() {
  clearTimeout(timer)
  const current = ++generation
  try {
    const { rooms, alarms, now } = await client.call("home.layout@1")
    const labels = new Map(rooms.map(room => [room.id, room.name]))
    const results = await Promise.all(rooms.map(async room => ({
      ...room,
      state: await client.call("home.read@1", { device: room.id }),
      history: await client.call("home.history@1", { device: room.id }),
    })))
    if (generation !== current) return
    $("rooms").replaceChildren()
    $("count").textContent = results.filter(r => r.state.on).length + " of " + rooms.length + " lights on"
    const selected = $("device").value
    $("device").replaceChildren()
    for (const room of results) {
      const button = element("button", undefined, room.area)
      button.setAttribute("role", "switch")
      button.setAttribute("aria-label", room.name)
      button.setAttribute("aria-checked", String(room.state.on))
      button.disabled = !actions.has("home.switch@1")
      button.append(element("strong", room.name), element("small", room.device), element("span", room.state.on ? "On" : "Off", "toggle"))
      button.onclick = () => act(button, "home.switch@1", { device: room.id, on: !room.state.on })
      $("rooms").append(button)
      $("device").add(new Option(room.name, room.id))
    }
    if (labels.has(selected)) $("device").value = selected
    $("status").textContent = "Checked at " + clock(now)
    $("alarms").replaceChildren()
    for (const { key, value } of alarms) {
      const item = element("div", undefined, "row")
      const cancel = element("button", "Cancel")
      cancel.onclick = () => act(cancel, "home.cancel@1", { alarm: key })
      item.append(element("span", labels.get(value.device) + (value.on ? " on" : " off") + " at " + clock(value.at)), cancel)
      $("alarms").append(item)
    }
    const history = results.flatMap(row => row.history).sort((a, b) => b.when - a.when || b.revision - a.revision).slice(0, 6)
    $("history").replaceChildren()
    if (!history.length) $("history").append(element("p", "No switches changed yet.", "subtle"))
    for (const item of history) {
      const row = element("div", undefined, "row")
      row.append(element("span", labels.get(item.id) + (item.on ? " on" : " off") + " · " + item.actor), element("time", clock(item.when)))
      $("history").append(row)
    }
    if (alarms.length) timer = setTimeout(refresh, Math.max(1000, Math.min(...alarms.map(row => row.value.at - now + 1500))))
  } catch (error) {
    if (current !== generation) return
    $("status").textContent = "State unknown"
    for (const id of ["rooms", "alarms", "history", "count"]) $(id).replaceChildren()
    fail(error)
  }
}

async function act(button, action, input) {
  button.disabled = true
  document.querySelector("[role=alert]").hidden = true
  try {
    await client.call(action, input)
    if (action === "workspace.start@1") $("default").textContent = "Startup view saved"
  } catch (error) { fail(error) }
  finally { button.disabled = false; await refresh() }
}
$("refresh").onclick = refresh
$("default").onclick = () => act($("default"), "workspace.start@1", { view: "home" })
document.querySelector("form").onsubmit = event => {
  event.preventDefault()
  void act(event.submitter, "home.schedule@1", { device: $("device").value, on: $("switch").value === "on", after: Number($("delay").value) })
}
try {
  actions = new Set((await client.discover()).operations.map(item => item.action))
  $("default").hidden = !actions.has("workspace.start@1")
  $("routines").hidden = !actions.has("home.schedule@1")
  await refresh()
} catch (error) { fail(error) }
addEventListener("pagehide", () => { generation++; clearTimeout(timer); client.close() })
