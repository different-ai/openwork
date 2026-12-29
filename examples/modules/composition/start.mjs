import { randomUUID } from "node:crypto"
import { execFile, spawn } from "node:child_process"
import { once } from "node:events"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs, promisify } from "node:util"
import { launchHeadlessWeb } from "../../../packages/world/src/headless-web.ts"
import { isolatedRuntimeEnvironment } from "../../../evals/packages/env/src/app-web-runtime.ts"
import { readRelease } from "../../../packages/module-host/source/release.mjs"
import { demoBoard } from "./adapters/board.mjs"
import { startServices } from "./services.mjs"

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, "../../..")
const { positionals, values } = parseArgs({ allowPositionals: true, options: {
  approve: { type: "string" }, "demo-board": { type: "string" }, whisper: { type: "string" }, database: { type: "string" }, snapshots: { type: "string" },
} })
if (positionals.length !== 1 || !values.approve) throw new Error("Use start.mjs <release-folder> --approve <digest> [--whisper /path/to/python] [--demo-board read|edit] [--database ./demo.sqlite] [--snapshots ./inspections]")
const directory = resolve(positionals[0])
const digest = values.approve
const { review } = readRelease(directory, digest)
if (review.organizationId !== "local") throw new Error("This example launcher is for a local release only.")
const stopping = Promise.withResolvers()
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => stopping.resolve())
await using cleanup = new AsyncDisposableStack()
const root = await mkdtemp(join(tmpdir(), "openwork-apps-"))
cleanup.defer(() => rm(root, { recursive: true, force: true }))
const workspace = join(root, "workspace")
for (const path of ["workspace", "home", "data/openwork", "data/opencode", "config/opencode", "config/openwork", "state", "cache"]) {
  await mkdir(join(root, path), { recursive: true })
}
let speech
if (values.whisper) {
  const token = randomUUID()
  const child = spawn(values.whisper, [resolve(here, "../local-speech/provider.py")], {
    env: { HOME: process.env.HOME, PATH: process.env.PATH, SPEECH_CHECKPOINT: process.env.SPEECH_CHECKPOINT, SPEECH_TOKEN: token, SPEECH_PORT: "0" },
    stdio: ["ignore", "pipe", "inherit"],
  })
  cleanup.defer(() => child.kill("SIGINT"))
  const [line] = await Promise.race([
    once(child.stdout, "data", { signal: AbortSignal.timeout(45_000) }),
    once(child, "exit").then(() => { throw new Error("Local transcription could not start. Check the Python environment and checkpoint.") }),
  ])
  speech = { token, port: JSON.parse(String(line)).port }
}
const mode = values["demo-board"]
if (mode !== undefined && !["read", "edit"].includes(mode)) throw new Error("Use --demo-board read or --demo-board edit.")
if (mode && values.database) throw new Error("The sample board and its receipts reset together. Run it without --database.")
const board = mode && demoBoard({ writable: mode === "edit" })
const services = await startServices({ directory, digest, speech, board, filename: values.database && resolve(values.database) })
cleanup.defer(services.close)
const hostToken = randomUUID()
const name = "composition-" + randomUUID().slice(0, 8)
const runtime = await launchHeadlessWeb({
  name, repoRoot, workspace, state: "isolated", v2Only: true,
  env: {
    PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, OPENWORK_OPENCODE_BIN: process.env.OPENWORK_OPENCODE_BIN,
    ...isolatedRuntimeEnvironment(root, "v2"),
    OPENWORK_DEV_HEADLESS_WEB_DEN_PROXY: "0", VITE_DEN_API_BASE_URL: "/api/den",
    OPENWORK_HOST_TOKEN: hostToken, VITE_OPENWORK_HOST_TOKEN: hostToken,
    OPENWORK_UI_RELEASE: directory, OPENWORK_UI_DIGEST: digest, VITE_OPENWORK_MODULES_DEV: "1",
    OPENWORK_UI_SERVICES: JSON.stringify(services.binding),
  },
})
cleanup.defer(() => runtime.stop())
console.log("Open the local workspace at " + runtime.manifest.webUrl)
console.log("Apps: " + review.apps.map(app => app.name + " " + app.version).join(", "))
console.log(speech ? "Enable Team dictation in Customize app to use local Whisper." : "No speech service installed. Use --whisper /path/to/python for local transcription.")
console.log(values.database ? "Saved notes and reports use the selected demo database." : "Notes and reports are in memory and disappear when the demo stops.")
if (values.snapshots && process.stdin.isTTY) {
  const folder = resolve(values.snapshots)
  await mkdir(folder, { recursive: true, mode: 0o700 })
  const cli = join(repoRoot, "packages/cli/bin/openwork.mjs")
  const inspect = async () => {
    try {
      const { stdout } = await promisify(execFile)(process.execPath, [cli, "inspect", "ui", "--json"], {
        env: { OPENWORK_SERVER_TOKEN: runtime.manifest.token, OPENWORK_SERVER_URL: runtime.manifest.openworkUrl },
      })
      const view = JSON.parse(stdout)
      const file = join(folder, "ui-" + Date.now() + ".json")
      await writeFile(file, JSON.stringify(view, null, 2) + "\n", { mode: 0o600, flag: "wx" })
      console.log(view.state.app.name + " saved to " + file)
    } catch { console.error("Could not save a UI snapshot. Open this workspace and try again.") }
  }
  process.stdin.on("data", inspect)
  cleanup.defer(() => { process.stdin.off("data", inspect); process.stdin.pause() })
  console.log("Press Enter here to save the current public UI as JSON in " + folder)
}
console.log("Press Ctrl+C to stop. The example session expires after one hour.")
const exit = await Promise.race([runtime.waitForExit(), stopping.promise])
if (exit) {
  console.error("The example closed unexpectedly. " + exit)
  console.error("Check " + runtime.manifest.webLogPath + " and " + runtime.manifest.headlessLogPath)
  process.exitCode = 1
}
