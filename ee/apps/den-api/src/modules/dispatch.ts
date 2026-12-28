import { moduleRun, type ModuleManifest, type ModuleRun, type ModuleView } from "@openwork/types/modules"
import { createPrimitive } from "./primitives.js"
import { assertCurrent, snapshot, type Actor } from "./registry.js"
import { runRemote } from "./remote.js"
import { runSandbox } from "./sandbox.js"

const RUN_TIMEOUT_MS = 30_000
const MAX_TEXT_BYTES = 64 * 1024

export class ModuleApprovalRequired extends Error {}

export function viewOf(manifest: ModuleManifest): ModuleView {
  const { server, remote, ...view } = manifest
  return { ...view, hosting: remote ? "remote" : server ? "sandbox" : "client" }
}

export async function runModule(actor: Actor, request: ModuleRun, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted()
  const run = moduleRun.parse(request)
  const currentActor = Object.freeze({
    organizationId: actor.organizationId,
    userId: actor.userId,
    memberId: actor.memberId,
  })
  const lifetime = new AbortController()
  const runSignal = AbortSignal.any([signal, lifetime.signal])
  const timeout = new Error("Module run timed out")
  const deadline = performance.now() + RUN_TIMEOUT_MS
  const timer = setTimeout(() => lifetime.abort(timeout), RUN_TIMEOUT_MS)
  const stop = () => {
    if (performance.now() >= deadline) lifetime.abort(timeout)
    runSignal.throwIfAborted()
  }
  const check = async () => {
    stop()
    await assertCurrent(currentActor, run.revision)
    stop()
  }

  let onAbort: (() => void) | undefined
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(runSignal.reason)
    runSignal.addEventListener("abort", onAbort, { once: true })
  })

  async function execute() {
    await check()
    const installed = await snapshot(currentActor.organizationId)
    stop()
    if (installed.revision !== run.revision) throw new Error("Module revision is no longer current")
    const manifest = installed.modules.find((module) => module.id === run.moduleId)
    const action = manifest?.actions.find(({ id }) => id === run.action)
    if (!manifest || action?.kind !== "run") throw new Error("Module run action not found")

    const mode = action.input ?? "none"
    if (mode === "none" ? run.text !== undefined : run.text === undefined) {
      throw new Error("Invalid module run input")
    }
    const text = run.text ?? ""
    if (Buffer.byteLength(text) > MAX_TEXT_BYTES) throw new Error("Module run input limit exceeded")
    if ((mode === "draft" && !manifest.permissions.includes("composer.read")) ||
      (action.result === "insert" && !manifest.permissions.includes("composer.insert"))) {
      throw new Error("Module composer access not permitted")
    }

    const input = { text, action: action.id }
    const runnerLifetime = new AbortController()
    const runnerSignal = AbortSignal.any([runSignal, runnerLifetime.signal])
    const invoke = createPrimitive(currentActor, manifest, runnerSignal, check, {
      moduleId: manifest.id, revision: run.revision, action: action.id, text,
      pending: () => lifetime.abort(new ModuleApprovalRequired()),
    })
    let result: string
    try {
      if (manifest.remote) {
        const { connectionId, tool } = manifest.remote
        if (manifest.server || !manifest.permissions.includes("connections.call") || !manifest.connections?.some(
          (binding) => binding.connectionId === connectionId && binding.tool === tool,
        )) {
          throw new Error("Module remote runner not permitted")
        }
        result = await runRemote(currentActor, manifest, input, invoke, runnerSignal, check)
      } else {
        const source = manifest.server && Object.hasOwn(manifest.server, action.id) ? manifest.server[action.id] : undefined
        if (typeof source !== "string") throw new Error("Module sandbox source not found")
        result = await runSandbox(source, input, invoke, runnerSignal)
      }
    } finally {

      runnerLifetime.abort(new Error("Module runner ended"))
    }
    stop()
    if (typeof result !== "string" || Buffer.byteLength(result) > MAX_TEXT_BYTES) {
      throw new Error("Invalid module run result")
    }
    await check()
    return result
  }

  try {
    return await Promise.race([execute(), aborted])
  } finally {
    clearTimeout(timer)
    if (onAbort) runSignal.removeEventListener("abort", onAbort)
    lifetime.abort(new Error("Module run ended"))
  }
}
