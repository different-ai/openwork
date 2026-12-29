import { setTimeout as delay } from "node:timers/promises"
import { build, fingerprintFiles } from "./project.mjs"
import { serveGateway } from "./gateway.mjs"
import { workspaceState } from "./state.mjs"
import { launch, whisperService } from "./session.mjs"

export { build, project } from "./project.mjs"

export function selectModel(models, key) {
  if (!models.length) throw new Error("No granted Gateway models are available.")
  if (!key) return models.find(item => item.npm !== "@ai-sdk/google") ?? models[0]
  const matches = models.filter(item => item.provider + "/" + item.model === key || item.model === key || item.name === key)
  if (matches.length !== 1) throw new Error("Choose one granted provider/model pair. Available models:\n" +
    models.map(item => item.provider + "/" + item.model + "  " + item.name).join("\n"))
  return matches[0]
}

// Re-read every input after confirmation. A working preview survives compiler
// errors, rejected edits and a file changing while its digest is under review.
export async function watch({ file, initial, approve, report, replace, signal, interval = 800 }) {
  let current = initial
  let files = initial.files
  let previous
  let failed = false
  let rejected
  while (!signal.aborted) {
    const stamp = await fingerprintFiles(files)
    if (previous !== stamp || failed) {
      previous = stamp
      let candidate
      try {
        candidate = await build(file)
        if (failed) report({ type: "recovered", message: "The preview builds again." })
        failed = false
      } catch {
        if (!failed) report({ type: "invalid", message: "Build failed. Keeping the approved preview. Run --once for diagnostics." })
        failed = true
      }
      if (candidate) {
        files = candidate.files
        if (candidate.digest === current.digest) rejected = undefined
        if (candidate.digest !== current.digest && candidate.digest !== rejected && !signal.aborted) {
          if (!await approve(candidate, signal)) {
            rejected = candidate.digest
            report({ type: "retained", digest: current.digest, message: "Keeping the current preview. Restart with --approve to load the reviewed change." })
          } else if (!signal.aborted) {
            const fresh = await build(file).catch(() => null)
            if (fresh?.digest !== candidate.digest) {
              report({ type: "stale", message: "The sources changed during review. Review the new version." })
              previous = undefined
            } else {
              const applied = await replace(fresh)
              if (applied) current = fresh
              else rejected = candidate.digest
            }
          }
        }
      }
    }
    await delay(failed ? Math.max(3_000, interval) : interval, undefined, { signal }).catch(error => {
      if (!signal.aborted) throw error
    })
  }
}

export function approvedTools({ services }, requested) {
  return services.flatMap(service => (service.functions ?? [])
    .filter(fn => fn.tool && requested.includes(service.id + "." + fn.name))
    .map(fn => service.id + "." + fn.name))
}

export async function run({ file, initial, account, home, model, whisper, grants = [], report, approve }, stop) {
  account.revoked.throwIfAborted()
  const chosen = selectModel(account.models, model)
  const cleanup = new AsyncDisposableStack()
  const controller = new AbortController()
  const finish = () => controller.abort()
  if (stop?.aborted) return
  stop?.addEventListener("abort", finish, { once: true })
  cleanup.defer(() => stop?.removeEventListener("abort", finish))
  for (const name of ["SIGINT", "SIGTERM"]) {
    process.on(name, finish)
    cleanup.defer(() => process.off(name, finish))
  }
  let active
  let failure
  // A connected preview must retire even when there is no UI traffic (for
  // example, a background tab or a long-running native chat stream).
  const revoke = () => {
    failure = account.revoked.reason
    finish()
  }
  account.revoked.addEventListener("abort", revoke, { once: true })
  cleanup.defer(() => account.revoked.removeEventListener("abort", revoke))
  let checking = false
  const check = setInterval(async () => {
    if (checking || controller.signal.aborted) return
    checking = true
    try { await account.confirmMember(controller.signal) }
    catch (error) {
      if (!controller.signal.aborted) {
        failure = error
        finish()
      }
    } finally { checking = false }
  }, 10_000)
  cleanup.defer(() => clearInterval(check))
  try {
    const state = await workspaceState(home, file, account)
    cleanup.defer(state.close)
    const relay = await serveGateway(account, chosen)
    cleanup.defer(relay.close)
    const speech = await whisperService(whisper, cleanup)
    cleanup.defer(async () => { await active?.close() })
    let last = initial
    let lastGrants = []
    async function start(approved, ports, allowed = grants) {
      const selectedTools = approvedTools(approved.metadata, allowed)
      const session = await launch({ state, approved, account, relay, speech, ports, grants: selectedTools })
      active = session
      last = approved
      lastGrants = selectedTools
      session.ended.then(() => {
        if (active === session && !controller.signal.aborted) {
          failure = new Error("The local preview stopped unexpectedly.")
          finish()
        }
      })
      const selected = chosen.provider + "/" + chosen.model
      const native = account.models
      const offered = new Set(approved.metadata.services.flatMap(service => service.functions?.map(fn => fn.action) ?? []))
      if (speech && approved.metadata.services.some(service => service.id === "dictation")) offered.add("dictation.transcribe@1")
      const unavailable = [...new Set(approved.metadata.clients.flatMap(client => client.permissions.filter(action => !offered.has(action))))]
      report({
        type: ports ? "reloaded" : "ready", grantedTools: selectedTools, url: session.webUrl, digest: approved.digest, database: state.database,
        organizationId: account.organizationId, userId: account.userId, model: selected, models: account.models, unavailable,
        message: [
          "Open " + session.webUrl, "Member " + account.userId + " in " + account.organizationId,
          "Extension model " + chosen.name + " (" + selected + ")", "Local storage " + state.database,
          native.length + " granted chat models. Pick a Gateway model in the composer.",
          ...native.map(row => "  " + row.provider + "/" + row.model + "   " + row.name),
          ...selectedTools.map(name => "Chat can read your saved records through " + name),
          ...unavailable.map(name => name === "dictation.transcribe@1" ? "Local dictation is off. Supply --whisper <python> to enable it." : "Unavailable in this preview: " + name),
          "Gateway requests use your account and may incur charges. Save edits before approving a reload.",
          "Watching for changes. Press Ctrl+C to stop. The local service grant expires after one hour.",
        ].join("\n"),
      })
    }
    async function replace(approved) {
      await account.verify(controller.signal)
      const { ports, close } = active
      active = undefined
      await close()
      try {
        await start(approved, ports)
        return true
      } catch (error) {
        if (controller.signal.aborted) throw failure ?? error
        report({ type: "rollback", message: "The new preview could not start. Restoring the previous build." })
        await start(last, ports, approvedTools(approved.metadata, lastGrants))
        return false
      }
    }
    const fresh = await build(file)
    if (fresh.digest !== initial.digest) throw new Error("The sources changed. Review the new digest before starting.")
    account.revoked.throwIfAborted()
    if (controller.signal.aborted) return
    await start(fresh)
    await watch({ file, initial: fresh, report, approve, signal: controller.signal, replace })
    if (failure) throw failure
  } catch (error) {
    throw failure ?? error
  } finally {
    controller.abort()
    await cleanup.disposeAsync()
  }
}
