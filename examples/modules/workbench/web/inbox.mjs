import { element, signIn, fail } from "/access.mjs"

const $ = selector => document.querySelector(selector)
const client = signIn()
const workspace = $("#workspace")
const thread = $("#thread")
const reply = $("#reply")
const alert = $("[role=alert]")
const money = cents => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100)
const input = ({ key, run, decision, digest, destination, items }) => ({ key, run, decision, digest, destination, items })
let cancel, selected, file, identity, timer
const clear = () => { alert.hidden = true }
const isActive = run => run && run.status !== "done"
const runName = run => run?.status === "waiting" ? "Needs review" : run?.status === "working" ? "Working" : run ? "Done" : "New"

function select(key) {
  cancel?.()
  selected = null
  file = null
  reply.reset()
  $("#attachment").textContent = ""
  thread.hidden = true
  for (const control of document.querySelectorAll("aside button")) control.setAttribute("aria-current", String(control.dataset.key === key))
  cancel = client.follow("sessions.observe@1", { key }, page => {
    if (page.revision === selected?.revision) return
    selected = page
    const { customer, run, review, messages } = page.value
    thread.hidden = false
    $("#thread h2").textContent = customer + " · " + key
    $("#status").textContent = runName(run)
    $("#run").textContent = (run ? "Run " + run.id + " · " : "") + "Revision " + page.revision
    $("#messages").replaceChildren(...messages.map(message => {
      const line = element("article")
      line.append(element("h3", message.actor + (message.via === "steer" ? " · Steering" : "")), element("p", message.text))
      if (message.files.length) line.append(element("small", message.files.length + " file attached"))
      return line
    }))
    $("#reply button").textContent = isActive(run) ? "Steer" : "Send"
    reply.hidden = run?.status === "waiting"
    const summary = $("#summary")
    summary.replaceChildren()
    if (review) {
      summary.append(element("p", "Batch " + review.status + " · " + review.destination + " · " +
        money(review.items.reduce((sum, row) => sum + row.cents, 0))))
      if (review.status === "approved" && identity.member === review.author) {
        const action = element("button", "Post to local ledger", "primary")
        action.onclick = () => client.call("sessions.deliver@1", input(review), { request: review.id }).catch(fail)
        summary.append(action)
      }
    }
    if (run?.status === "working" && !review) addRequest(summary, page)
  }, error => {
    selected = null
    thread.hidden = true
    $("#messages").replaceChildren()
    $("#summary").replaceChildren()
    $("aside").replaceChildren()
    fail(error)
  }, { interval: 300 })
}

function addRequest(summary, { key, revision }) {
  const form = element("form")
  const field = (title, value, type) => {
    const label = element("label", title)
    const el = element("input")
    el.type = type
    el.value = value
    el.required = true
    label.append(el)
    form.append(label)
    return el
  }
  const destination = field("Destination", "ledger", "text")
  const amount = field("Amount in cents", "1250", "number")
  amount.min = 1
  amount.max = 1_000_000
  form.append(element("button", "Request review"))
  form.onsubmit = async event => {
    event.preventDefault()
    clear()
    try {
      await client.call("sessions.propose@1", { key, revision, destination: destination.value, lifetime: 300,
        items: [{ line: "service", cents: amount.valueAsNumber }] })
    } catch (error) { fail(error) }
  }
  summary.append(element("p", "Ask a second person to review a local ledger entry.", "subtle"), form)
}

async function upload(blob) {
  if (!blob || !selected) return
  const key = selected.key
  clear()
  try {
    if (blob.size > 12_000) throw new Error("Choose a text file smaller than 12 KB.")
    const result = await client.call("sessions.upload@1", { key, filename: blob.name, content: await blob.text() })
    if (key !== selected?.key) return
    file = result.file
    $("#attachment").textContent = blob.name
  } catch (error) { fail(error) }
}

$("#reply input").onchange = event => upload(event.target.files[0])
reply.ondragover = event => event.preventDefault()
reply.ondrop = event => { event.preventDefault(); void upload(event.dataTransfer.files[0]) }
reply.onsubmit = async event => {
  event.preventDefault()
  if (!selected) return
  clear()
  const { key, value } = selected
  const text = $("textarea").value
  try {
    $("#reply button").disabled = true
    await client.call("sessions.submit@1", { key, text, via: isActive(value.run) ? "steer" : "send", files: file ? [file] : [] })
    if (selected?.key === key && text === $("textarea").value) {
      reply.reset()
      $("#attachment").textContent = ""
      file = null
    }
  } catch (error) { fail(error) } finally { $("#reply button").disabled = false }
}

async function inbox() {
  const groups = await client.call("sessions.inbox@1")
  if (!groups.length) $("aside").append(element("p", "You have no open threads."))
  for (const group of groups) {
    $("aside").append(element("h2", group.customer), element("p", "Assigned to " + group.owner, "subtle"))
    for (const item of group.threads) {
      const control = element("button", item.key)
      control.dataset.key = item.key
      control.onclick = () => { clear(); select(item.key) }
      $("aside").append(control)
    }
  }
  if (groups.length) select(groups[0].threads[0].key)
}

function showReview(review) {
  const section = element("section", undefined, "panel decision")
  section.append(element("span", review.key + " · " + review.author, "eyebrow"),
    element("h2", "Post to " + review.destination + "?"),
    element("p", "Run " + review.run.slice(0, 8) + " · Expires " + new Date(review.expires).toLocaleTimeString(), "subtle"))
  const list = element("dl")
  for (const item of review.items) list.append(element("dt", item.line), element("dd", money(item.cents)))
  const total = review.items.reduce((sum, item) => sum + item.cents, 0)
  list.append(element("dt", "Total"), element("dd", money(total)))
  const controls = element("div", undefined, "row")
  for (const allow of [false, true]) {
    const button = element("button", allow ? "Approve " + money(total) : "Decline", allow ? "primary" : "")
    button.onclick = async () => {
      clear()
      for (const action of controls.children) action.disabled = true
      try {
        const result = await client.call("sessions.answer@1", { ...input(review), allow })
        $("#identity").textContent = result.status === "approved" ? "Approved" : "Declined"
        section.remove()
      } catch (error) { previous = null; fail(error) }
      void decisions()
    }
    controls.append(button)
  }
  section.append(list, controls)
  return section
}
let previous, attempt = 0
async function decisions() {
  clearTimeout(timer)
  const current = ++attempt
  try {
    const rows = await client.call("sessions.pending@1")
    if (attempt !== current) return
    const stamp = JSON.stringify(rows)
    if (stamp !== previous) {
      previous = stamp
      workspace.replaceChildren(...(rows.length ? rows.map(showReview) : [element("p", "All caught up.")]))
    }
    timer = setTimeout(decisions, 1200)
  } catch (error) { if (attempt === current) { workspace.replaceChildren(); fail(error) } }
}
try {
  const session = await client.discover()
  identity = session.identity
  const can = action => session.operations.some(item => item.action === action)
  $("#identity").textContent = identity.actor
  if (location.pathname === "/decisions") {
    $("h1").textContent = "Decisions"
    $(".title a").textContent = "Open inbox"
    $(".title a").href = "/inbox"
    $(".title a").hidden = !can("sessions.inbox@1")
    workspace.className = "decisions"
    workspace.replaceChildren()
    await decisions()
  } else {
    $(".title a").hidden = !can("sessions.pending@1")
    await inbox()
  }
} catch (error) { fail(error) }
addEventListener("pagehide", () => { attempt++; clearTimeout(timer); cancel?.(); client.close() })
