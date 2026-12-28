import { spawn } from "node:child_process"
import { createInterface } from "node:readline"
import { fileURLToPath } from "node:url"
import { Fault, check } from "../../../../packages/module-host/index.mjs"

const marker = "OPENWORK_SCENE "
const unavailable = () => new Fault(503, "worker_unavailable", "The Blender worker stopped. Reopen the scene.")

// Only a trusted operator chooses the executable. All customer data travels through stdin.
export async function startBlender(executable = process.env.OPENWORK_BLENDER ||
  (process.platform === "darwin" ? "/Applications/Blender.app/Contents/MacOS/Blender" : "blender")) {
  const child = spawn(executable, [
    "--background", "--factory-startup", "--disable-autoexec", "--threads", "2",
    "--python-exit-code", "2", "--python", fileURLToPath(new URL("scene.py", import.meta.url)),
  ], { stdio: ["pipe", "pipe", "inherit"] })
  const stream = createInterface({ input: child.stdout })
  let pending, closed = false
  function shutdown() {
    if (closed) return
    closed = true
    if (pending) { clearTimeout(pending.timer); pending.reject(unavailable()); pending = undefined }
    child.stdin.end()
  }
  child.once("error", shutdown)
  child.stdin.on("error", shutdown)
  const exited = new Promise(resolve => child.once("close", () => { shutdown(); resolve() }))
  stream.on("line", line => {
    if (!line.startsWith(marker) || !pending) return
    clearTimeout(pending.timer)
    try {
      const value = JSON.parse(line.slice(marker.length))
      if (value.error) pending.reject(new Fault(409, value.error, "The scene changed. Compare the selected object again."))
      else pending.resolve(value)
    } catch { pending.reject(unavailable()) }
    pending = undefined
  })
  function next(command) {
    check(!closed, "worker_unavailable")
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { shutdown(); child.kill() }, 25_000)
      pending = { resolve, reject, timer }
      if (command) child.stdin.write(JSON.stringify(command) + "\n")
    })
  }
  const handshake = await next()
  check(handshake.ready, "worker_unavailable")
  let tail = Promise.resolve()
  let queue = 0
  return {
    send(data) {
      check(queue < 6, "busy", "The studio is busy. Try again shortly.", 429)
      queue++
      const result = tail.then(() => next(data)).finally(() => { queue-- })
      tail = result.catch(() => {})
      return result
    },
    async close() {
      shutdown()
      const timeout = setTimeout(() => child.kill(), 3000)
      try { await exited } finally { clearTimeout(timeout) }
    },
  }
}
