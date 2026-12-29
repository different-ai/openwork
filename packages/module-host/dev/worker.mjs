import { workerData, parentPort } from "node:worker_threads"
import { Fault } from "../protocol.mjs"
import { serveModules } from "./services.mjs"

const pending = new Map()
let nextId = 0
function remote(method, value, signal = AbortSignal.timeout(15_000)) {
  signal.throwIfAborted()
  const id = ++nextId
  const response = Promise.withResolvers()
  pending.set(id, response)
  const cancel = () => {
    parentPort.postMessage({ cancel: id })
    response.reject(signal.reason)
  }
  signal.addEventListener("abort", cancel, { once: true })
  parentPort.postMessage({ id, method, value })
  return response.promise.finally(() => {
    signal.removeEventListener("abort", cancel)
    pending.delete(id)
  })
}

parentPort.on("message", message => {
  if (message.close) {
    void runtime.close().then(() => parentPort.postMessage({ closed: true }))
    return
  }
  const request = pending.get(message.id)
  if (message.ok) request?.resolve(message.value)
  else if (message.status === 429) request?.reject(new Fault(429, "request_limited", "Request limited. Check your usage or retry later."))
  else request?.reject(new Fault(message.status === 403 ? 403 : 502, "operation_denied", "Check access to this service."))
})
const runtime = await serveModules(workerData, remote)
parentPort.postMessage({ ready: true, binding: runtime.binding, agent: runtime.agent })
