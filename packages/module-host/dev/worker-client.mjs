import { Worker } from "node:worker_threads"
import { setTimeout as delay } from "node:timers/promises"

// This separates provider credentials and activation lifetimes. Trusted user
// code still runs with the local OS user's privileges.
export async function localServices(options, { verify, confirm = verify, current = verify, generate, speech }, home) {
  const worker = new Worker(new URL("./worker.mjs", import.meta.url), {
    workerData: options, execArgv: [], env: { HOME: home, USERPROFILE: home },
    stdout: true, stderr: true, resourceLimits: { maxOldGenerationSizeMb: 256 },
  })
  worker.stdout.resume()
  worker.stderr.resume()
  const started = Promise.withResolvers()
  const stopped = Promise.withResolvers()
  const ended = Promise.withResolvers()
  const active = new Map()
  let closing = false
  const fail = () => {
    started.reject(new Error("The approved server did not start. Check its exports and permissions."))
    stopped.resolve()
    ended.resolve()
    for (const controller of active.values()) controller.abort()
  }
  worker.on("error", fail)
  worker.once("exit", fail)
  worker.on("message", async message => {
    if (message.closed) return stopped.resolve()
    if (message.ready) return started.resolve({ binding: message.binding, agent: message.agent })
    if (message.cancel) return active.get(message.cancel)?.abort()
    const { id, method, value } = message
    if (closing || !Number.isSafeInteger(id) || active.has(id)) return
    const controller = new AbortController()
    active.set(id, controller)
    try {
      const { signal } = controller
      let result
      if (method === "verify") await verify(signal)
      else if (method === "confirm") await confirm(signal)
      else if (method === "current") await current(signal)
      else if (method === "generate" && options.inference) result = await generate(value, signal)
      else if (method === "speech" && options.speech) result = await speech(value, signal)
      else throw new Error("Unavailable")
      worker.postMessage({ id, ok: true, value: result })
    } catch (error) {
      const restricted = ["verify", "confirm", "current"].includes(method) || error?.status === 403
      worker.postMessage({ id, ok: false, status: error?.status === 429 ? 429 : restricted ? 403 : 502 })
    } finally { active.delete(id) }
  })
  const timer = setTimeout(fail, 20_000)
  try {
    const { binding, agent } = await started.promise
    return { binding, agent, ended: ended.promise, async close() {
      if (closing) return
      closing = true
      for (const controller of active.values()) controller.abort()
      worker.postMessage({ close: true })
      await Promise.race([stopped.promise, delay(1500, undefined, { ref: false })])
      await worker.terminate()
    } }
  } catch (error) {
    await worker.terminate()
    throw error
  } finally { clearTimeout(timer) }
}
