import { projectView } from "/project-client.mjs"
import { element, signIn, fail } from "/access.mjs"
const client = signIn()
const key = "launch"
const root = document.querySelector("#project")
const state = document.querySelector("#connection")
const counter = location.pathname === "/counter"
const lanes = { todo: "To do", doing: "In progress", done: "Done" }
let stamp, draft = "", canEdit = false

function render(record) {
  if (!record) {
    root.replaceChildren()
    state.textContent = "Offline"
    stamp = null
    draft = ""
    return
  }
  const version = JSON.stringify([record.revision, record.evidence])
  if (version === stamp) return
  stamp = version
  const { cards, title } = record.value
  const done = cards.filter(card => card.state === "done").length
  state.textContent = "Revision " + record.revision
  const heading = element("div", undefined, "title")
  const titleBlock = element("div")
  titleBlock.append(element("span", counter ? "Progress" : "Shared project", "eyebrow"), element("h1", title))
  const link = element("a", counter ? "Open board" : "Open counter")
  link.href = counter ? "/board" : "/counter"
  heading.append(titleBlock)
  if (!counter || canEdit) heading.append(link)
  root.replaceChildren(heading)
  if (counter || !canEdit) {
    const box = element("section", undefined, "panel")
    const meter = element("progress", undefined, "project-progress")
    meter.max = Math.max(1, cards.length)
    meter.value = done
    meter.setAttribute("aria-label", "Completed tasks")
    box.append(element("div", done + " of " + cards.length, "meter"), meter, element("p", "Tasks completed", "subtle"))
    root.append(box)
    return
  }
  const save = cards => client.call("projects.edit@1", { key, revision: record.revision, title, cards })
  const form = element("div", undefined, "project-form")
  const input = element("input")
  input.value = draft
  input.oninput = () => { draft = input.value }
  input.placeholder = "New task"
  input.setAttribute("aria-label", "New task")
  input.maxLength = 140
  const add = element("button", "Add task", "primary")
  add.onclick = async () => {
    const previous = input.value
    if (!previous.trim() || add.disabled) return
    add.disabled = true
    try {
      await save([...cards, { id: crypto.randomUUID(), title: previous.trim(), state: "todo" }])
      if (previous === draft) {
        draft = ""
        const editor = root.querySelector("input")
        if (editor) editor.value = ""
      }
    } catch (error) { fail(error) } finally { add.disabled = false }
  }
  input.onkeydown = event => { if (event.key === "Enter") add.click() }
  form.append(input, add)
  const columns = element("div", undefined, "columns")
  for (const [id, name] of Object.entries(lanes)) {
    const group = cards.filter(card => card.state === id)
    const lane = element("div", undefined, "column")
    lane.append(element("h2", name + " · " + group.length))
    for (const card of group) {
      const item = element("section", undefined, "panel card")
      const select = element("select")
      select.setAttribute("aria-label", "Status of " + card.title)
      for (const [key, label] of Object.entries(lanes)) select.add(new Option(label, key))
      select.value = card.state
      select.onchange = () => save(cards.map(other => other.id === card.id ? { ...other, state: select.value } : other)).catch(error => { select.value = card.state; fail(error) })
      item.append(element("h3", card.title), select)
      lane.append(item)
    }
    columns.append(lane)
  }
  const activity = element("div", undefined, "panel activity")
  activity.append(element("h2", "Recent changes"))
  const history = element("ol")
  for (const event of record.events.slice(-5).reverse()) history.append(element("li",
    event.actor + " · " + event.detail.kind + " · revision " + event.revision))
  activity.append(history)
  root.append(form, columns, activity)
}
const view = projectView(render, fail)
try {
  const session = await client.discover()
  canEdit = session.operations.some(op => op.action === "projects.edit@1")
  view.select(client, key)
} catch (error) { fail(error) }
window.addEventListener("pagehide", () => { view.clear(); client.close() })
