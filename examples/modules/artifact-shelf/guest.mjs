import { find, signIn, alertError } from "/access.mjs"

const signed = await signIn("reader.open@1")
if (signed) {
  const { client, identity } = signed
  const view = find("article")
  const field = find("#find input")
  find("#account").textContent = "Guest account · " + identity.actor
  let pending, poll, expiry
  function close() {
    pending?.abort()
    clearTimeout(poll)
    clearTimeout(expiry)
    view.hidden = true
    for (const el of view.querySelectorAll("h2, #text, #version, #until")) el.textContent = ""
  }
  async function refresh(key, signal) {
    try {
      const result = await client.call("reader.open@1", { key }, { signal })
      if (signal.aborted) return
      const remaining = result.until - Date.now()
      if (remaining <= 0) throw new Error("The sharing period ended.")
      find("h2").textContent = result.title
      find("#text").textContent = result.body
      find("#version").textContent = "Read only · Revision " + result.revision
      find("#until").textContent = "Shared until " + new Date(result.until).toLocaleTimeString()
      view.hidden = false
      clearTimeout(expiry)
      expiry = setTimeout(() => {
        close()
        alertError(new Error(remaining <= 7000 ? "The sharing period ended." : "Access could not be confirmed. Open the note again."))
      }, Math.min(remaining, 7000))
      poll = setTimeout(() => refresh(key, signal), 1500)
    } catch (error) {
      if (signal.aborted) return
      close()
      alertError(error)
    }
  }
  find("#find").onsubmit = event => {
    event.preventDefault()
    close()
    alertError()
    pending = new AbortController()
    void refresh(field.value.trim(), pending.signal)
  }
  field.oninput = close
  find("#close").onclick = close
  addEventListener("pagehide", close)
  addEventListener("offline", close)
}
