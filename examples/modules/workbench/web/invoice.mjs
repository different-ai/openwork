import { element, signIn, fail } from "/access.mjs"
const $ = id => document.getElementById(id)
const client = signIn()
const key = "INV-0148"
const money = cents => new Intl.NumberFormat("en-US", { currency: "USD", style: "currency" }).format(cents / 100)
const lines = new Map()
let revision, generation = 0, source = 0, file

async function locate(id) {
  const current = ++source
  try {
    const { line } = await client.call("invoices.locate@1", { key, revision, line: id })
    if (current !== source) return
    for (const [ref, { row }] of lines) row.setAttribute("aria-current", String(ref === line.id))
    $("source").textContent = line.id + " · Page " + line.page + ", row " + line.row + " · " + line.label
    lines.get(line.id).row.scrollIntoView({ block: "nearest" })
  } catch (error) { fail(error) }
}
async function explain() {
  const current = ++generation
  const excluded = [...lines].filter(([, { check }]) => !check.checked).map(([id]) => id)
  try {
    const summary = await client.call("invoices.explain@1", { key, revision, excluded })
    if (current !== generation) return
    $("amount").textContent = money(summary.cents)
    $("kind").textContent = excluded.length ? "What if" : "Invoice total"
    $("difference").textContent = excluded.length ? money(summary.original - summary.cents) +
      " excluded. The recorded total is still " + money(summary.original) + "." : "All lines included."
    $("restore").hidden = !excluded.length
    $("breakdown").replaceChildren(...summary.categories.map(group => {
      const node = element("div", undefined, "group")
      const label = element("div", group.label)
      for (const ref of group.source) {
        const open = element("button", ref)
        open.onclick = () => locate(ref)
        label.append(open)
      }
      node.append(label, element("strong", money(group.cents)))
      return node
    }))
  } catch (error) { if (current === generation) fail(error) }
}

async function invoice() {
  const data = await client.call("invoices.open@1", { key })
  revision = data.revision
  $("customer").textContent = data.customer + " · " + key
  $("revision").textContent = "Revision " + revision
  $("explain").textContent = "Explain " + money(data.cents)
  $("explain").disabled = false
  $("explain").onclick = () => {
    $("breakdown").hidden = false
    $("breakdown").scrollIntoView({ block: "nearest" })
  }
  $("restore").onclick = () => {
    for (const { check } of lines.values()) check.checked = true
    void explain()
  }
  for (const item of data.lines) {
    const row = element("div", undefined, "item")
    const check = element("input")
    Object.assign(check, { type: "checkbox", checked: true })
    check.setAttribute("aria-label", "Include " + item.label)
    check.onchange = () => { $("breakdown").hidden = false; void explain() }
    const text = element("div")
    text.append(element("strong", item.label), element("small", item.id + " · Page " + item.page + ", row " + item.row))
    const open = element("button", money(item.cents))
    open.setAttribute("aria-label", "Locate " + item.label + " for " + money(item.cents))
    open.onclick = () => locate(item.id)
    row.append(check, text, open)
    lines.set(item.id, { row, check })
    $("lines").append(row)
  }
  $("breakdown").hidden = true
  await explain()
}

function reports() {
  $("reports").hidden = false
  const reset = () => {
    if (file) URL.revokeObjectURL(file.href)
    file?.remove()
    file = null
  }
  document.querySelector("#reports input").onchange = reset
  $("export").onclick = async () => {
    reset()
    $("export").disabled = true
    const date = document.querySelector("#reports input")
    const asOf = date.value
    try {
      const { key } = await client.call("reports.aging@1", { asOf })
      const result = await client.call("reports.file@1", { key })
      if (asOf !== date.value) return
      file = element("a", "Download " + result.name)
      file.download = result.name
      file.href = URL.createObjectURL(new Blob([result.body], { type: result.type }))
      $("reports").append(file)
    } catch (error) { fail(error) } finally { $("export").disabled = false }
  }
  addEventListener("pagehide", reset)
}
try {
  const { operations } = await client.discover()
  if (operations.some(op => op.action === "reports.aging@1")) reports()
  if (operations.some(op => op.action === "invoices.open@1")) await invoice()
  else {
    document.querySelector(".split").hidden = true
    document.querySelector(".split").replaceChildren()
    $("explain").hidden = true
    document.querySelector("h1").textContent = "Office reports"
  }
} catch (error) { fail(error) }
addEventListener("pagehide", () => client.close())
