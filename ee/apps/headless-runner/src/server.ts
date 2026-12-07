import { serve } from "@hono/node-server"
import { loadConfig } from "./config.js"
import { Store } from "./store.js"
import { nodeSqlite } from "./node-sqlite.js"
import { createRuntime, type EngineFactory } from "./runtime.js"

const SELF_RESUME_INTERVAL_MS = 60_000
const BACKGROUND_INTERVAL_MS = 5_000

function nodeEngineFactory(enabled: boolean, dbPath: string): EngineFactory | undefined {
  if (!enabled) return undefined
  return async (options) => {
    const [{ PiEngine }, { nodePiStorageHost }] = await Promise.all([import("./pi/engine.js"), import("./pi/node-host.js")])
    return new PiEngine({ ...options, host: nodePiStorageHost(dbPath) })
  }
}

const config = loadConfig()
const store = new Store(nodeSqlite(config.dbPath))
const { app, shutdown, recovered, steps, blobKind, computer, selfResume, background } = await createRuntime(config, store, undefined, { createEngine: nodeEngineFactory(config.piEngine, config.dbPath) })
const server = serve({ fetch: app.fetch, port: config.port }, (info) => {
  console.log(
    `[headless-runner] listening on :${info.port} (${recovered} interrupted turn(s) recovered, ${steps.continued} step-mode turn(s) continued, files: ${blobKind}, computer: ${config.computer && computer ? `${config.computer.kind} ${computer.image}` : "off"}, self-resume: ${selfResume ? "on" : "off"})`,
  )
})

let resumeTimer: ReturnType<typeof setInterval> | undefined
if (selfResume) {
  void selfResume.sweep()
  resumeTimer = setInterval(() => {
    const due = selfResume.nextSweepAt()
    if (due !== null && due <= Date.now()) void selfResume.sweep()
  }, SELF_RESUME_INTERVAL_MS)
  resumeTimer.unref()
}

const backgroundTimer = setInterval(() => {
  const due = background.nextAt()
  if (due !== null && due <= Date.now()) void background.runDue()
}, BACKGROUND_INTERVAL_MS)
backgroundTimer.unref()

let stopping = false
async function stop(signal: string) {
  if (stopping) return
  stopping = true
  console.log(`[headless-runner] ${signal}: interrupting in-flight turns`)
  server.close()
  clearInterval(resumeTimer)
  clearInterval(backgroundTimer)
  await shutdown()
  store.close()
  process.exit(0)
}
process.on("SIGTERM", () => void stop("SIGTERM"))
process.on("SIGINT", () => void stop("SIGINT"))
