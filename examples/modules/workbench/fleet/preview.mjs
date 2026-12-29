import { readFileSync } from "node:fs"
import { randomUUID } from "node:crypto"
import { Worker, workerData, parentPort, isMainThread } from "node:worker_threads"
import { check, digest } from "../../../../packages/module-host/index.mjs"

// A revision contains a reviewed data file. The provider never runs commands or code chosen by the caller.
export function sampleRevisions() {
  return ["one-button", "field-notes"].map(slug => {
    const source = readFileSync(new URL("../../" + slug + "/openwork.json", import.meta.url), "utf8")
    return { project: "composer", revision: digest(source), source }
  })
}

if (!isMainThread && workerData?.purpose === "module-preview") {
  const { revision, source, boot } = workerData
  if (digest(source) !== revision) throw new Error("Wrong revision.")
  const { name, reason, permissions, modifications, surfaces } = JSON.parse(source)
  const instance = randomUUID()
  let opens = 0
  parentPort.on("message", id => {
    parentPort.postMessage({
      id, instance, boot, opens: ++opens, name, reason, permissions,
      variant: surfaces?.composer?.view?.layout ?? modifications?.["composer.button.voice"]?.when ?? "standard",
    })
  })
}

export function previewPool(revisions = sampleRevisions()) {
  const workers = new Map()
  let launches = 0
  const discard = operation => {
    const current = workers.get(operation)
    if (current) { workers.delete(operation); void current.worker.terminate() }
    return true
  }
  const ensure = (operation, boot, spec) => {
    const current = workers.get(operation)
    if (current?.boot === boot) return current
    const source = revisions.find(item => item.project === spec.project && item.revision === spec.revision)?.source
    check(source && digest(source) === spec.revision, "unknown_revision", "Choose a staged revision.", 409)
    discard(operation)
    const worker = new Worker(new URL("./preview.mjs", import.meta.url), {
      workerData: { purpose: "module-preview", boot, revision: spec.revision, source },
      env: {}, resourceLimits: { maxOldGenerationSizeMb: 64, maxYoungGenerationSizeMb: 16 },
    })
    const state = { worker, boot }
    const retire = () => { if (workers.get(operation) === state) workers.delete(operation) }
    worker.once("exit", retire)
    worker.once("error", retire)
    launches++
    workers.set(operation, state)
    return state
  }
  return {
    ensure, discard,
    revisions: revisions.map(({ project, revision }) => ({ project, revision })),
    async visit(operation, boot, spec) {
      const { worker } = ensure(operation, boot, spec)
      const id = randomUUID()
      return new Promise((resolve, reject) => {
        function done() {
          clearTimeout(timeout)
          worker.off("message", message)
          worker.off("exit", failed)
          worker.off("error", failed)
        }
        function failed() { done(); reject(new Error("Preview unavailable.")) }
        function message(reply) { if (reply.id === id) { done(); resolve(reply) } }
        const timeout = setTimeout(failed, 3000)
        worker.on("message", message)
        worker.once("exit", failed)
        worker.once("error", failed)
        worker.postMessage(id)
      })
    },
    get launches() { return launches },
    get size() { return workers.size },
    close() { for (const operation of workers.keys()) discard(operation) },
  }
}
