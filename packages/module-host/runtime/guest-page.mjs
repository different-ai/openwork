import { createElement } from "react"
import { flushSync } from "react-dom"
import { createRoot } from "react-dom/client"
import GuestPage from "openwork:guest-entry"

const { port1, port2 } = new MessageChannel()
const pending = new Map()
const root = createRoot(document.getElementById("guest"), {
  onUncaughtError() { port1.postMessage({ type: "failed" }) },
})

function save(change) {
  if (pending.size) return Promise.reject(new Error("Wait for the previous save to finish."))
  const request = crypto.randomUUID()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(request)
      reject(new Error("Check the latest version before trying again."))
    }, 20_000)
    pending.set(request, error => {
      clearTimeout(timer)
      pending.delete(request)
      if (error) reject(new Error(error))
      else resolve()
    })
    port1.postMessage({ type: "change", request, change })
  })
}

function renderGuestPage(page) {
  flushSync(() => root.render(createElement(GuestPage, {
    ...page,
    create: (path, data) => save({ op: "create", path, data }),
    update: ({ id, revision }, data) => save({ op: "update", id, expected: revision, data }),
    remove: ({ id, revision }) => save({ op: "delete", id, expected: revision }),
  })))
}

port1.onmessage = ({ data }) => {
  if (data.type === "result") pending.get(data.request)?.(data.error)
  if (data.type === "page") {
    renderGuestPage(data.page)
    port1.postMessage({ type: "rendered", cursor: data.cursor })
  }
}
window.parent.postMessage({ type: "openwork-guest", nonce: document.currentScript.nonce }, "*", [port2])
