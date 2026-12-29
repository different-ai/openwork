import { AsyncLocalStorage } from "node:async_hooks"

const active = new AsyncLocalStorage()

export function run(resources, fn) {
  return active.run(resources, fn)
}

export function scope() {
  const env = active.getStore()
  if (!env) throw new Error("This server resource needs an active OpenWork request.")
  return env
}
