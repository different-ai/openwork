import { signIn, element, fail } from "/access.mjs"
import { draw } from "/ink.mjs"
const client = signIn()
const $ = id => document.getElementById(id)
const canvas = document.querySelector("canvas")
const time = stamp => new Date(stamp).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })
let timer, request = 0, selected, revision, last, view = 0

function close() {
  view++
  draw(canvas, [])
  selected = revision = undefined
  $("receipt").hidden = true
  $("receive").onclick = null
  document.querySelector("#receipt p").textContent = ""
}
async function inspect({ key, revision: version }) {
  close()
  const token = view
  try {
    const row = await client.call("visits.open@1", { key, revision: version })
    if (token !== view) return
    selected = key
    revision = version
    $("receipt").hidden = false
    document.querySelector("#receipt p").textContent = row.label + " · " + time(row.arrived) + " · Revision " + version
    canvas.hidden = !row.drawing
    draw(canvas, row.drawing ?? [])
    for (const item of document.querySelectorAll("#queue button")) item.setAttribute("aria-current", String(item.dataset.id === key))
    $("receive").hidden = Boolean(row.receivedBy)
    $("receive").disabled = false
    $("receive").onclick = async () => {
      $("receive").disabled = true
      try { await client.call("visits.receive@1", { key, revision: version }, { request: key }) }
      catch (error) { fail(error) }
      await refresh()
    }
  } catch (error) { if (token === view) fail(error) }
}
async function refresh() {
  clearTimeout(timer)
  const token = ++request
  try {
    const rows = await client.call("visits.queue@1")
    if (token !== request) return
    const waiting = rows.filter(row => !row.receivedBy).length
    $("live").textContent = waiting + " waiting"
    const stamp = JSON.stringify(rows)
    if (stamp !== last) {
      last = stamp
      $("queue").replaceChildren()
      if (!rows.length) $("queue").append(element("p", "No visitors yet.", "subtle"))
      for (const row of rows) {
        const button = element("button")
        button.dataset.id = row.key
        const info = element("span")
        info.append(element("strong", row.label), element("small", time(row.arrived) + (row.signed ? " · Mark saved" : ""), "subtle"))
        button.append(info, element("span", row.receivedBy ? "Met by " + row.receivedBy : "Waiting", "pill"))
        button.setAttribute("aria-current", String(selected === row.key))
        button.onclick = () => inspect(row)
        $("queue").append(button)
      }
      const chosen = rows.find(row => row.key === selected)
      if (!chosen) close()
      else if (chosen.revision !== revision) await inspect(chosen)
    }
    if (request === token) timer = setTimeout(refresh, 1000)
  } catch (error) {
    if (token !== request) return
    close()
    last = null
    $("queue").replaceChildren()
    $("live").textContent = "Offline"
    fail(error)
  }
}
$("refresh").onclick = () => { document.querySelector("[role=alert]").hidden = true; void refresh() }
addEventListener("pagehide", () => { request++; clearTimeout(timer); close(); client.close() })
await refresh()
