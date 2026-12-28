import { connect } from "/client.mjs"

export function signIn() {
  const params = new URLSearchParams(location.hash.slice(1))
  history.replaceState({}, "", location.pathname + location.search)
  const key = params.get("key") || sessionStorage.getItem("workbench-credential")
  if (!key) throw new Error("Open this view from your signed-in workspace.")
  sessionStorage.setItem("workbench-credential", key)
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
