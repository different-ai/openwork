import { find, signIn, alertError } from "/access.mjs"

const signed = await signIn("shelf.list@1")
if (signed) {
  const { client } = signed
  const title = find("#title"), body = find("#body"), email = find("#invite input")
  const search = find("[type=search]")
  let notes = [], note, locked = false, expiry
  const dirty = () => title.value !== (note?.title ?? "") || body.value !== (note?.body ?? "")
  const live = () => note?.share && note.share.until > Date.now()
  const version = () => ({ key: note.key, revision: note.revision })
  function buttons() {
    find("#save").disabled = !dirty() || !body.value.trim() || !title.value.trim()
    find("#invite button").disabled = dirty()
    find("#hint").textContent = live()
      ? dirty() ? "Saving ends guest access." : "Shared with one guest."
      : "Only you can see this note."
  }
  function list() {
    const nav = find("nav")
    nav.replaceChildren()
    const term = search.value.trim().toLowerCase()
    for (const item of notes.filter(row => row.title.toLowerCase().includes(term))) {
      const button = document.createElement("button")
      button.setAttribute("aria-current", item.key === note?.key ? "true" : "false")
      const heading = document.createElement("strong"), caption = document.createElement("span")
      heading.textContent = item.title
      caption.textContent = (item.share?.until > Date.now() ? "Shared" : "Private") + " · Revision " + item.revision
      button.append(heading, caption)
      button.onclick = () => switchTo(item.key)
      nav.append(button)
    }
    if (!nav.childElementCount) nav.textContent = term ? "No matching titles." : "Create your first note."
  }
  function render() {
    clearTimeout(expiry)
    title.value = note?.title ?? ""
    body.value = note?.body ?? ""
    find("#source").textContent = note
      ? (note.source === "agent" ? "Saved by assistant" : "Your note") + " · Revision " + note.revision : "New note"
    find("#sharing").hidden = !note
    find("#active").hidden = !live()
    find("#invite").hidden = Boolean(live())
    find("#copy").textContent = "Copy ID"
    if (live()) {
      find("#target").textContent = note.share.email + " until " + new Date(note.share.until).toLocaleTimeString()
      find("#item").value = note.key
      expiry = setTimeout(() => {
        find("#active").hidden = true
        find("#invite").hidden = false
        buttons()
        list()
      }, note.share.until - Date.now() + 10)
    } else {
      find("#target").textContent = ""
      find("#item").value = ""
    }
    buttons()
    list()
  }
  async function load(key) {
    const rows = await client.call("shelf.list@1")
    if (key === undefined) key = rows[0]?.key
    const next = key ? await client.call("shelf.open@1", { key }) : undefined
    notes = rows
    note = next
    render()
  }
  async function execute(task) {
    if (locked) return
    locked = true
    find("#app").inert = true
    alertError()
    find("[role=status]").textContent = ""
    try { await task() }
    catch (error) { alertError(error) }
    finally { locked = false; find("#app").inert = false }
  }
  const switchTo = key => {
    if (dirty() && !confirm("Discard unsaved changes?")) return
    void execute(() => load(key))
  }
  find("#add").onclick = () => switchTo(null)
  find("#reset").onclick = () => switchTo(note?.key ?? null)
  find("#edit").oninput = buttons
  find("#edit").onsubmit = event => {
    event.preventDefault()
    void execute(async () => {
      const fields = { title: title.value, body: body.value }
      const saved = note ? await client.call("shelf.edit@1", { ...version(), ...fields }) : await client.call("shelf.create@1", fields)
      search.value = ""
      await load(saved.key)
      find("[role=status]").textContent = "Private note saved."
    })
  }
  function share(recipient) {
    const draft = dirty() ? { title: title.value, body: body.value } : null
    void execute(async () => {
      const result = await client.call("shelf.share@1", { ...version(), email: recipient })
      await load(result.key)
      if (draft) { title.value = draft.title; body.value = draft.body; buttons() }
      find("[role=status]").textContent = recipient ? "Guest access enabled." : "Guest access ended."
    })
  }
  find("#invite").onsubmit = event => { event.preventDefault(); if (!dirty()) share(email.value.trim()) }
  find("#revoke").onclick = () => share(null)
  find("#copy").onclick = async () => {
    try { await navigator.clipboard.writeText(note.key); find("#copy").textContent = "Copied" }
    catch { find("#item").select(); find("#copy").textContent = "Copy selected text" }
  }
  search.oninput = list
  await execute(() => load())
}
