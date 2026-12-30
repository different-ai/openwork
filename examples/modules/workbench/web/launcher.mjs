import { element, signIn, signOut, fail } from "/access.mjs"
const labels = {
  arrivals: ["Front desk", "Arrivals", "Review visitor requests and meet someone at the door."],
  frontdesk: ["Welcome", "Front desk", "Return to check-in on this device."],
  inbox: ["Support", "Inbox", "Steer a live conversation or request a review."],
  decisions: ["Support", "Decisions", "Review pending batches on any device."],
  board: ["Projects", "Project board", "Move a task and see who edited it."],
  counter: ["Projects", "Progress", "Follow the team’s completed tasks."],
  territory: ["Field sales", "Visit planner", "Draw a territory and keep your first stop."],
  invoice: ["Accounts", "Invoice breakdown", "Trace amounts and download an aging report."],
  transcript: ["Media", "Transcript", "Jump to a phrase in a recording."],
  review: ["Media", "Recording review", "Select a recording for a presentation."],
  slides: ["Media", "Presenter", "Control playback on a separate screen."],
  lighting: ["Design", "Scene lighting", "Compare three lights on the selected object."],
  studio: ["Design", "Vessel workshop", "Render a measured design and compare versions."],
  fleet: ["Infrastructure", "Computer pool", "Reserve a matching development device."],
  daybook: ["Meetings", "Daybook", "Record a clip or save a private note."],
  mixer: ["Audio", "Two-track recorder", "Layer takes and review shared FORMA settings."],
  memory: ["Knowledge", "Company memory", "Find an approved passage and verify its source."],
  home: ["Devices", "Home", "Inspect rooms and control the lights."],
}
const $ = id => document.getElementById(id)
const expected = new URLSearchParams(location.hash.slice(1)).get("next")
const client = signIn(true)
const safe = view => Object.hasOwn(labels, view)
let state, draft

async function show(first = false) {
  state = await client.call("workspace.open@1")
  const route = state.managed ? state.start : expected || state.start
  if (first && location.pathname === "/" && safe(route) && state.available.some(item => item.view === route)) {
    location.replace("/" + route)
    return
  }
  $("login").hidden = true
  $("workspace").hidden = $("actor").hidden = $("logout").hidden = false
  $("actor").textContent = state.actor
  $("tools").hidden = $("layout").hidden = Boolean(state.managed)
  if (state.managed) $("settings").hidden = true
  $("layout").textContent = state.layout === "tiles" ? "List view" : "Grid view"
  $("apps").className = state.layout
  $("apps").replaceChildren()
  $("start").replaceChildren(new Option("Team apps", ""))
  for (const { view } of state.available) if (safe(view)) $("start").add(new Option(labels[view][1], view))
  $("start").value = state.start ?? ""
  for (const { view } of state.tools) {
    if (!safe(view)) continue
    const [group, title, body] = labels[view]
    const link = element("a", undefined, "panel")
    link.href = "/" + view
    link.append(element("span", group, "eyebrow"), element("strong", title), element("span", body, "subtle"), element("span", "↗", "arrow"))
    $("apps").append(link)
  }
  if (!$("apps").children.length) $("apps").append(element("p", state.managed ? "The assigned app is unavailable. Sign out to switch accounts." : "No tools are enabled for this account."))
}
function attempt(action) {
  return async event => {
    document.querySelector("[role=alert]").hidden = true
    try { await action(event) } catch (error) { fail(error) }
  }
}
$("login").onsubmit = event => {
  event.preventDefault()
  const key = document.querySelector("#login input").value.trim()
  if (!/^[A-Za-z0-9_-]{43}$/.test(key)) return fail(new Error("Check your temporary access key."))
  sessionStorage.setItem("workbench-credential", key)
  if (safe(expected)) history.replaceState({}, "", "/#next=" + expected)
  location.reload()
}
$("logout").onclick = signOut
$("tools").onclick = () => { $("settings").hidden = !$("settings").hidden }
$("start").onchange = attempt(async event => {
  await client.call("workspace.start@1", { view: event.target.value || null })
  await show()
})
$("restore").onclick = attempt(async () => {
  await client.call("workspace.restore@1")
  await show()
})
$("layout").onclick = attempt(async () => {
  const recipe = await client.call("workspace.export@1")
  recipe.layout = state.layout === "tiles" ? "rows" : "tiles"
  await client.call("workspace.install@1", { recipe, revision: state.revision })
  await show()
})
$("save").onclick = attempt(async () => {
  const data = await client.call("workspace.export@1")
  const file = element("a")
  file.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }))
  file.download = "workspace.recipe.json"
  file.click()
  setTimeout(() => URL.revokeObjectURL(file.href), 1000)
})
$("discard").onclick = () => { draft = null; $("preview").hidden = true }
document.querySelector("#upload input").onchange = attempt(async event => {
  const file = event.target.files[0]
  event.target.value = ""
  $("discard").click()
  if (!file || file.size > 65536) throw new Error("Choose a workspace recipe smaller than 64 KB.")
  const recipe = JSON.parse(await file.text())
  const verified = await client.call("workspace.inspect@1", { recipe })
  document.querySelector("#preview p").textContent = "Install the " + verified.layout + " layout for " + verified.actor +
    " and start at " + (labels[verified.start]?.[1] ?? "Team apps") + "?"
  document.querySelector("#preview ul").replaceChildren(...verified.tools.map(item => element("li", labels[item.view][1], "pill")))
  draft = { recipe, revision: verified.revision }
  $("preview").hidden = false
})
$("install").onclick = attempt(async () => {
  await client.call("workspace.install@1", draft)
  $("discard").click()
  await show()
})
if (!client) $("login").hidden = false
else try { await show(true) } catch (error) {
  fail(error)
  $("login").hidden = false
  $("logout").hidden = false
}
addEventListener("pagehide", () => client?.close())
