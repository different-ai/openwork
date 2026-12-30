import { connect } from "/client.mjs"

const storage = "workbench-credential"
addEventListener("pageshow", event => { if (event.persisted) location.reload() })
export function signOut() {
  sessionStorage.removeItem(storage)
  location.replace("/apps")
}
export function signIn(optional = false) {
  const params = new URLSearchParams(location.hash.slice(1))
  history.replaceState({}, "", location.pathname + location.search)
  const key = params.get("key") || sessionStorage.getItem(storage)
  if (!key && optional) return
  if (!key) {
    location.replace("/#next=" + encodeURIComponent(location.pathname.slice(1)))
    const client = connect(location.origin, "")
    client.close()
    return client
  }
  sessionStorage.setItem(storage, key)
  return connect(location.origin, key)
}

export function element(tag, text, className) {
  const node = document.createElement(tag)
  if (text !== undefined) node.textContent = text
  if (className) node.className = className
  return node
}

export function fail(error) {
  const alert = document.querySelector("[role=alert]")
  if (alert) {
    alert.hidden = false
    alert.textContent = error.message || "The operation could not finish."
  }
}
