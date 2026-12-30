import { connect } from "/client.mjs"

export const find = selector => document.querySelector(selector)
export function alertError(error) {
  const alert = find("[role=alert]")
  alert.hidden = !error
  alert.textContent = error?.message || ""
}

export async function signIn(action) {
  const storage = "shelf-session"
  const params = new URLSearchParams(location.hash.slice(1))
  history.replaceState({}, "", "/")
  const key = params.get("key") || sessionStorage.getItem(storage)
  const exit = () => {
    sessionStorage.removeItem(storage)
    location.replace("/")
  }
  const login = find("#login")
  login.onsubmit = event => {
    event.preventDefault()
    sessionStorage.setItem(storage, new FormData(login).get("key").trim())
    location.replace("/")
  }
  addEventListener("pageshow", e => { if (e.persisted) location.reload() })
  if (!key) { login.hidden = false; return }
  const client = connect(location.origin, key)
  try {
    const { operations, identity } = await client.discover()
    if (!operations.some(op => op.action === action)) throw new Error("Use the key for this app.")
    sessionStorage.setItem(storage, key)
    find("#exit").hidden = false
    find("#exit").onclick = exit
    find("#app").hidden = false
    addEventListener("pagehide", () => { client.close(); find("#app").hidden = true })
    return { client, identity }
  } catch (error) {
    client.close()
    sessionStorage.removeItem(storage)
    login.hidden = false
    alertError(error)
  }
}
