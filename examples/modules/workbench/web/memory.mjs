import { element, signIn, fail } from "/access.mjs"
const client = signIn()
const form = document.querySelector("form")
const results = document.getElementById("results")
let generation = 0, canForget = false
function render(row, epoch) {
  const card = element("section", undefined, "panel")
  const { source, passage, revision, digest } = row
  const details = element("div", undefined, "row")
  const verify = element("button", "Verify citation")
  const actions = element("div", undefined, "row")
  const feedback = element("footer")
  verify.onclick = async () => {
    try {
      const checked = await client.call("memory.cite@1", { source, passage, revision, digest })
      feedback.textContent = "Verified at the source · " + checked.title + " · " + passage
      feedback.className = "status"
    } catch (error) {
      if (generation === epoch) { results.replaceChildren(); fail(error) }
    }
  }
  actions.append(verify)
  if (canForget) {
    const remove = element("button", "Remove from memory")
    remove.onclick = async () => {
      if (!confirm("Remove this document and its citations from memory? The original source file stays in the office archive.")) return
      try {
        await client.call("memory.forget@1", { source, revision })
        if (generation === epoch) form.requestSubmit()
      } catch (error) { fail(error) }
    }
    actions.append(remove)
  }
  details.append(element("h2", row.title), element("span", "Revision " + revision + " · " + passage, "subtle"))
  card.append(details, element("p", row.snippet), actions, feedback)
  return card
}
form.onsubmit = async event => {
  event.preventDefault()
  const epoch = ++generation
  results.replaceChildren()
  document.querySelector("[role=alert]").hidden = true
  try {
    const rows = await client.call("memory.find@1", { q: form.querySelector("input").value })
    if (epoch !== generation) return
    results.replaceChildren(...rows.map(row => render(row, epoch)))
    if (!rows.length) results.append(element("p", "No approved excerpts match the search."))
  } catch (error) { if (epoch === generation) fail(error) }
}
try {
  const { operations } = await client.discover()
  canForget = operations.some(action => action.action === "memory.forget@1")
  const health = await client.call("memory.health@1")
  document.getElementById("health").textContent = health.readable ? "Connected" : "No shared documents"
} catch (error) { fail(error) }
addEventListener("pagehide", () => { generation++; results.replaceChildren(); client.close() })
