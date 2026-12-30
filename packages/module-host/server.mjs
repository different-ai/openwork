import { scope } from "./source/scope.mjs"

// Resolve on every use. An imported function can be shared by overlapping
// requests, but its identity and bindings cannot be captured at import time.
export const request = () => scope().request()
export const identity = () => scope().identity()
export const storage = Object.freeze({
  get: key => scope().storage.get(key),
  list: options => scope().storage.list(options),
  put: (key, value, revision) => scope().storage.put(key, value, revision),
})
export const blobs = Object.freeze({
  get: key => scope().blobs.get(key),
  put: (key, bytes, options) => scope().blobs.put(key, bytes, options),
})
export const models = Object.freeze({
  generate(prompt) {
    const task = scope().models.generate(prompt)
    task.catch(() => {})
    return task
  },
})

export const workspace = Object.freeze({
  open: id => scope().workspace.open(id),
})
