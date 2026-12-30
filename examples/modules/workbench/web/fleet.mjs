import { element, signIn, fail } from "/access.mjs"
const client = signIn()
const $ = id => document.getElementById(id)
const form = document.querySelector("form")
const active = new Set(["active", "paused"])
let inventory, revisions, current, working = false, history = []
const label = order => revisions.find(item => item.revision === order.revision)?.title ?? order.project

function price() {
  const cap = inventory.centsPerMinute * Number($("minutes").value)
  $("price").textContent = "Up to $" + (cap / 100).toFixed(2) + " in test credits. The device profiles are simulated. Each preview runs in a local worker."
}
function preview(value) {
  const root = $("preview")
  root.replaceChildren(element("h2", "Revision preview"))
  current = value?.operation
  if (!value) {
    root.append(element("p", "Open an active reservation to inspect its module.", "subtle"))
    return
  }
  const data = value.preview
  root.append(element("span", value.device + " · Boot " + data.boot + " · Visit " + data.opens, "eyebrow"),
    element("h3", data.name), element("p", data.reason),
    element("p", "Layout · " + data.variant, "subtle"),
    ...data.permissions.map(permission => element("span", permission, "pill")),
    element("p", "Revision " + value.revision.slice(0, 12) + " · Worker " + data.instance.slice(0, 8), "subtle"))
}
async function refresh() {
  const orders = await client.call("fleet.list@1")
  history = orders
  $("orders").replaceChildren()
  if (!orders.length) $("orders").append(element("p", "No reservations yet.", "subtle"))
  for (const order of orders) {
    const ref = { operation: order.operation }
    if (active.has(order.state)) order.state = (await client.call("fleet.status@1", ref)).state
    if (current === order.operation && order.state !== "active") preview()
    const item = element("article")
    const row = element("div", undefined, "row")
    row.append(element("h3", label(order)), element("span", order.state, "pill"))
    item.append(row, element("p", order.provider + " · " + order.profile.tool + " " + order.profile.version + " · " + order.revision.slice(0, 10), "subtle"))
    const controls = element("div", undefined, "row")
    const button = (title, action) => {
      const node = element("button", title)
      node.onclick = () => run(async () => {
        const result = await client.call("fleet." + action + "@1", ref)
        if (action === "preview") preview(result)
        else if (current === order.operation) preview()
      })
      controls.append(node)
    }
    if (active.has(order.state)) {
      if (order.state === "active") { button("Open preview", "preview"); button("Pause", "pause") }
      else button("Resume", "resume")
      button("Restart", "restart")
      button("Release", "close")
    }
    if (order.state === "pending") button("Check status", "status")
    item.append(controls)
    $("orders").append(item)
  }
}
async function run(fn) {
  if (working) return
  document.querySelector("[role=alert]").hidden = true
  working = true
  try { await fn(); await refresh() }
  catch (error) { fail(error) }
  finally { working = false }
}
form.onsubmit = event => {
  event.preventDefault()
  void run(async () => {
    const { project, revision } = revisions[$("revisions").selectedIndex]
    const profile = inventory.profiles[$("profiles").selectedIndex]
    const attempts = history.filter(row => row.project === project && row.revision === revision)
    const prior = attempts.find(row => !attempts.some(newer => newer.after === row.operation))
    const after = prior && !active.has(prior.state) && prior.state !== "pending" ? prior.operation : prior?.after
    const response = await client.call("fleet.obtain@1", { project, revision, profile, after, seconds: Number($("minutes").value) * 60 })
    if (response.state === "capacity") fail(new Error("All matching devices were busy when this revision was requested."))
    else if (!active.has(response.state)) fail(new Error("This reservation ended. Reserve again to start a new one."))
  })
}
$("minutes").onchange = price
$("refresh").onclick = () => run(async () => {})
try {
  ;[inventory] = await client.call("fleet.catalog@1")
  revisions = await (await fetch("/revisions.json")).json()
  for (const choice of revisions) $("revisions").add(new Option(choice.title + " · " + choice.revision.slice(0, 7)))
  for (const offer of inventory.profiles) $("profiles").add(new Option(offer.kind + " · " + offer.tool + " " + offer.version))
  $("profiles").selectedIndex = inventory.profiles.length - 1
  price()
  await refresh()
  form.querySelector("button").disabled = false
} catch (error) { fail(error) }
addEventListener("pagehide", () => client.close())
