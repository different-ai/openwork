import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdir, realpath, rm } from "node:fs/promises"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { publish } from "../source/build.mjs"
import { connect } from "../client.mjs"
import { localServices } from "./worker-client.mjs"

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url))
const desktopEngine = "/Applications/OpenWork.app/Contents/Resources/sidecars/opencode"

export async function whisperService(python, cleanup) {
  if (!python) return
  const { localSpeech } = await import("../../../examples/modules/workbench/sound/notes.mjs")
  const token = randomUUID()
  const child = spawn(python, [join(repoRoot, "examples/modules/local-speech/provider.py")], {
    env: { HOME: process.env.HOME, PATH: process.env.PATH, SPEECH_CHECKPOINT: process.env.SPEECH_CHECKPOINT, SPEECH_TOKEN: token, SPEECH_PORT: "0" },
    stdio: ["ignore", "pipe", "ignore"],
  })
  cleanup.defer(() => child.kill("SIGINT"))
  const [line] = await Promise.race([
    once(child.stdout, "data", { signal: AbortSignal.timeout(45_000) }),
    once(child, "exit").then(() => { throw new Error("Local speech could not start. Check your Python environment and checkpoint.") }),
  ])
  const transcribe = localSpeech({ token, port: JSON.parse(String(line)).port })
  return async (clip, signal) => (await transcribe({ clip }, { signal })).text
}

export async function launch({ state, approved, account, relay, speech, ports, grants = [] }) {
  const { launchHeadlessWeb, resolveHeadlessWorldRuntimePaths } = await import("../../world/src/headless-web.ts")
  const { isolatedWebEnvironment } = await import("../../world/src/isolated-web.ts")
  const { root, database, localAccount } = state
  const name = "module-preview-" + randomUUID()
  const directory = join(root, name)
  const cleanup = new AsyncDisposableStack()
  try {
    await account.verify()
    await publish(approved, approved.digest, directory)
    cleanup.defer(() => rm(directory, { recursive: true, force: true }))
    const inference = approved.metadata.services.some(source => source.functions && source.permissions.includes("models.generate"))
    const services = await localServices({
      directory, digest: approved.digest, database, localAccount, speech: !!speech, inference, grants,
    }, {
      verify: account.verify, confirm: account.confirmMember, current: account.confirmMember, generate: relay.generate,
      speech: speech && (async (clip, signal) => {
        const active = AbortSignal.any([signal, account.revoked])
        await account.confirmMember(active)
        return speech(clip, active)
      }),
    }, join(root, "home"))
    cleanup.defer(services.close)
    const workspace = await realpath(join(root, "workspace"))
    let mcp
    if (services.agent) {
      const { serveModuleTools } = await import("../../../apps/server/src/module-tool-mcp.ts")
      const { identity, token, grants } = services.agent
      const client = connect(services.binding.origin, token)
      cleanup.defer(client.close)
      const relay = await serveModuleTools({ client, identity, grants })
      cleanup.defer(relay.close)
      mcp = JSON.stringify({ origin: relay.origin, token: relay.token, directory: workspace })
    }
    const hostToken = randomUUID()
    const paths = resolveHeadlessWorldRuntimePaths(repoRoot, name)
    await mkdir(paths.directory, { recursive: true, mode: 0o700 })
    cleanup.defer(async () => {
      if (!existsSync(paths.runtimeManifestPath)) await rm(paths.directory, { recursive: true, force: true })
    })
    const engine = process.env.OPENWORK_OPENCODE_BIN || (existsSync(desktopEngine) ? desktopEngine : "opencode")
    await account.confirmMember()
    const runtime = await launchHeadlessWeb({
      name, repoRoot, state: "isolated", v2Only: true, workspace,
      env: {
        PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, OPENWORK_OPENCODE_BIN: engine,
        ...isolatedWebEnvironment(root, true), ...ports, VITE_DEN_API_BASE_URL: "/api/den",
        OPENWORK_HOST_TOKEN: hostToken, VITE_OPENWORK_HOST_TOKEN: hostToken,
        OPENWORK_UI_RELEASE: directory, OPENWORK_UI_DIGEST: approved.digest, VITE_OPENWORK_MODULES_DEV: "1",
        VITE_OPENWORK_MODULES_ACCOUNT: "current",
      },
      preview: { mcp, gateway: JSON.stringify(relay.gateway), services: services.binding ? JSON.stringify(services.binding) : undefined },
    })
    cleanup.defer(() => runtime.stop())
    await account.confirmMember()
    const { webUrl, openworkUrl } = runtime.manifest
    return {
      webUrl, ports: { OPENWORK_PORT: new URL(openworkUrl).port, OPENWORK_WEB_PORT: new URL(webUrl).port },
      ended: Promise.race([runtime.waitForExit(), services.ended]), close: () => cleanup.disposeAsync(),
    }
  } catch (error) {
    await cleanup.disposeAsync()
    throw error
  }
}
