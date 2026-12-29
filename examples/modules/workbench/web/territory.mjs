import { element, signIn, fail } from "/access.mjs"
const client = signIn()
const $ = id => document.getElementById(id)
const points = nodes => nodes.map(({ x, y }) => x + "," + y).join(" ")
const clock = value => String(Math.floor(value / 60)).padStart(2, "0") + ":" + String(value % 60).padStart(2, "0")
const marks = new Map()
const svg = (tag, attrs, label) => {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag)
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value)
  if (label) node.textContent = label
  return node
}
function inside({ x, y }, vertices) {
  let included = false
  for (let i = 0, j = vertices.length - 1; i < vertices.length; j = i++) {
    const a = vertices[i], b = vertices[j]
    if ((a.y > y) !== (b.y > y) && x < (b.x - a.x) * (y - a.y) / (b.y - a.y) + a.x) included = !included
  }
  return included
}
async function init() {
  const { identity } = await client.discover()
  const key = identity.actor
  const { base, stops } = await client.call("territory.stops@1")
  const all = new Map(stops.map(stop => [stop.id, stop]))
  let revision = 0, generation = 0, saving = Promise.resolve()
  const lookup = id => all.get(id)
  const selected = () => stops.filter(item => marks.get(item.id).checked).map(item => item.id)
  function show(result) {
    const sequence = result?.visits.map(visit => visit.id) ?? []
    const pin = $("first").value
    const active = selected()
    $("count").textContent = result ? sequence.length + " of " + active.length + " visits" : active.length + " selected"
    $("path").setAttribute("points", points([base, ...sequence.map(lookup)]))
    $("pins").replaceChildren()
    for (const stop of [base, ...stops]) {
      const { id, x, y, title } = stop
      const tint = stop === base ? "#293d52" : id === pin ? "#ad4928" : active.includes(id) ? "#00675c" : "#8e9a9e"
      const order = sequence.indexOf(id)
      $("pins").append(svg("circle", { cx: x, cy: y, r: 15, fill: tint, stroke: "white", "stroke-width": 3 }),
        svg("text", { x, y: y + 5, fill: "white" }, order >= 0 ? String(order + 1) : stop === base ? "O" : id === pin ? "1" : ""),
        svg("text", { x, y: y + 33, fill: "#203d39", "paint-order": "stroke", stroke: "white", "stroke-width": 4 }, title))
    }
    const list = $("itinerary")
    list.replaceChildren()
    if (!result) {
      list.append(element("p", "Plan the route to check your new selection.", "subtle"))
      return
    }
    if (result.conflict) {
      list.append(element("p", result.conflict, "conflict"))
      return
    }
    result.visits.forEach((visit, index) => {
      const row = element("div", undefined, "row")
      row.append(element("span", (index + 1) + ". " + lookup(visit.id).title),
        element("strong", clock(visit.arrival) + " – " + clock(visit.departure)))
      list.append(row)
    })
    if (result.omitted.length) list.append(element("h3", "Outside today’s window"),
      element("p", result.omitted.map(id => lookup(id).title).join(", "), "subtle"))
  }

  function changed() {
    generation++
    $("plan").disabled = !selected().length
    $("plan").textContent = "Plan route"
    show()
  }
  function recalculate() {
    if (!$("start").reportValidity() || !$("start").value) return
    const token = ++generation
    $("plan").textContent = "Planning…"
    $("plan").disabled = true
    const entry = { key, first: $("first").value, selected: selected(), start: $("start").valueAsNumber / 60000 }
    const store = saving.then(async () => {
      const choice = await client.call("territory.select@1", { ...entry, revision })
      revision = choice.revision
      return choice
    })
    saving = store.catch(() => {})
    void store.then(choice => client.call("territory.plan@1", choice)).then(plan => {
      if (generation === token && plan.revision === revision) show(plan.result)
    }).catch(error => {
      if (generation === token) fail(error)
    }).finally(() => {
      if (generation === token) {
        $("plan").disabled = false
        $("plan").textContent = "Plan route"
      }
    })
  }

  for (const stop of stops) {
    $("first").add(new Option(stop.title, stop.id))
    const checkbox = element("input")
    Object.assign(checkbox, { type: "checkbox", checked: true })
    const label = element("label")
    label.append(checkbox, stop.title)
    $("choices").append(label)
    marks.set(stop.id, checkbox)
    checkbox.onchange = () => { $("region").removeAttribute("points"); changed() }
  }
  let drawing = false, polygon = []
  const map = $("map")
  const setMode = enabled => {
    drawing = enabled
    polygon = []
    $("draw").setAttribute("aria-pressed", String(drawing))
    $("draw").textContent = drawing ? "Cancel drawing" : "Draw area"
    map.classList.toggle("drawing", drawing)
  }
  $("draw").onclick = () => setMode(!drawing)
  $("reset").onclick = () => {
    setMode(false)
    for (const control of marks.values()) control.checked = true
    $("region").removeAttribute("points")
    changed()
  }
  function trace(event) {
    const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(map.getScreenCTM().inverse())
    if (polygon.length < 1200) polygon.push(point)
    $("region").setAttribute("points", points(polygon))
  }
  map.onpointerdown = event => {
    if (!drawing || !event.isPrimary) return
    map.setPointerCapture(event.pointerId)
    trace(event)
  }
  map.onpointermove = event => { if (drawing && map.hasPointerCapture(event.pointerId)) trace(event) }
  map.onpointercancel = () => { setMode(false); $("region").removeAttribute("points") }
  map.onpointerup = event => {
    if (!drawing || !map.hasPointerCapture(event.pointerId)) return
    trace(event)
    if (polygon.length >= 3) for (const stop of stops) marks.get(stop.id).checked = inside(stop, polygon)
    setMode(false)
    changed()
  }
  $("first").onchange = $("start").onchange = changed
  $("plan").onclick = recalculate
  let saved
  try { saved = await client.call("territory.open@1", { key }) }
  catch (error) { if (error.code !== "not_found") throw error }
  if (saved) {
    revision = saved.revision
    $("first").value = saved.value.first
    $("start").value = clock(saved.value.start)
    for (const [id, checkbox] of marks) checkbox.checked = saved.value.selected.includes(id)
    show(saved.result)
  } else show()
}
init().catch(fail)
addEventListener("pagehide", () => client.close())
