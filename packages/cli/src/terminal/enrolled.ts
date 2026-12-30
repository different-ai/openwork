import { setTimeout as delay } from "node:timers/promises"
import { ApiError } from "../api.ts"
import { CliError, type Io } from "../io.ts"
import { field, requiredText, strings } from "../json.ts"
import { runTerminalHost } from "./host.mjs"
import { stateDir } from "./host-service.ts"
import { terminalTransport } from "./register.ts"
import { targetModule } from "./sandbox-runtime.ts"

export const endpoint = "/v1/computer-terminals"
type Machine = { baseUrl: string; proof: string; id: string }
type Sandbox = (options: Machine & { sources: string[]; directory: string; signal: AbortSignal; ready(): void }) => Promise<void>

export async function sandboxRuntime(): Promise<Sandbox> {
  const module = await targetModule()
  try {
    const runtime = await import(module.href)
    if (typeof runtime.runEnrolledSandbox === "function") return runtime.runEnrolledSandbox
  } catch {}
  throw new CliError("sandbox_missing", "Cloud chats and --sandbox require the OpenWork chat target build. Install it on this computer before enrolling.")
}

export function machineTransport(io: Io, baseUrl: string, proof: string) {
  const { send } = terminalTransport(io, baseUrl)
  const headers = { authorization: `Enrollment ${proof}` }
  return {
    inspect: () => send(`${endpoint}/refresh`, { ...headers, "x-openwork-activate": "status" }, { method: "POST" }),
    release: () => send(`${endpoint}/refresh`, { ...headers, "x-openwork-activate": "release" }, { method: "POST" }),
    refresh: (activate = false) => send(`${endpoint}/refresh`, activate ? { ...headers, "x-openwork-activate": "yes" } : headers, { method: "POST" }),
    channel: (body: unknown, signal: AbortSignal) => send(`${endpoint}/channel`, { ...headers, "X-OpenWork-Native-Jobs": "2" }, { method: "POST", body, signal }),
  }
}

export async function serve(io: Io, machine: Machine, signal: AbortSignal, ready: () => void, heartbeat?: () => void) {
  const client = machineTransport(io, machine.baseUrl, machine.proof)
  while (!signal.aborted) {
    const scope = await client.refresh()
    if (field(scope, "computerId") !== machine.id) throw new CliError("wrong_device", "Computer identity changed.")
    const native = strings(scope, "native")
    const sandbox = strings(scope, "sandbox")
    const revision = requiredText(scope, "revision")
    const changed = (next: unknown) => revision !== field(next, "revision") || JSON.stringify(native) !== JSON.stringify(strings(next, "native"))
      || JSON.stringify(sandbox) !== JSON.stringify(strings(next, "sandbox"))
    const controller = new AbortController()
    const stop = AbortSignal.any([signal, controller.signal])
    let pending = native.length + Number(sandbox.length > 0)
    const started = () => { if (--pending === 0) ready() }
    if (!pending) ready()
    const tasks = native.map(chatSourceId => runTerminalHost({
      cwd: io.homeDir, chatSourceId, signal: stop,
      spawn() { throw new Error("An interactive terminal requires separate pairing.") },
      request: (body, abort) => client.channel(body, abort),
      onReady: started,
    }))
    if (sandbox.length) tasks.push(sandboxRuntime().then(run => run({
      ...machine, directory: stateDir(io.homeDir), sources: sandbox, signal: stop, ready: started,
    })))
    tasks.push((async () => {
      while (!stop.aborted) {
        await delay(15_000, undefined, { signal: stop })
        const next = await client.refresh()
        if (field(next, "computerId") !== machine.id) throw new CliError("wrong_device", "Computer identity changed.")
        if (changed(next)) return
        if (!pending) heartbeat?.()
      }
    })())
    try {
      await Promise.race(tasks)
    } catch (error) {
      if (signal.aborted) return
      if (error instanceof ApiError && error.status === 401) throw error
      if (changed(await client.refresh())) continue
      throw new CliError("host_failed", "Computer sharing stopped. Check your connection, permissions and sandbox runtime.")
    } finally {
      controller.abort()
      await Promise.allSettled(tasks)
    }
  }
}
