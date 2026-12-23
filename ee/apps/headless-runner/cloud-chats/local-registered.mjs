import { randomBytes, randomUUID } from "node:crypto"
import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { COMPUTER_SHELL_RUNNER_CAPABILITY, CLOUD_CHAT_SOURCE_ID } from "../../../../packages/types/src/den/computers.ts"
import { createIncomingRunner } from "../../../../apps/server/src/computers/incoming-runner.ts"
import { incomingFolderGrant } from "../../../../apps/server/src/computers/sharing-settings.ts"
import { createIncomingSandbox, IncomingSandboxUnavailable } from "../../../../apps/server/src/computers/incoming-sandbox.ts"
import { loadSandboxImageSdk, sandboxImagePin } from "../../../../apps/server/src/packaged-sandbox-assets.ts"

const label = "Registered test Computer"
export const registeredTestNote = "This note was read on the registered test Computer."

function expectOk(result, action) {
  if (result.status < 200 || result.status >= 300) throw new Error(`${action} failed (HTTP ${result.status}).`)
  return result.body
}

async function readyImage() {
  try {
    const pin = sandboxImagePin()
    const sdk = await loadSandboxImageSdk()
    if ((await sdk.Image.get(pin.reference)).manifestDigest === pin.manifestDigest) return
  } catch {}
  throw new IncomingSandboxUnavailable("The pinned local test sandbox image is unavailable. Nothing ran.")
}

export async function startRegisteredTestComputer({ root, denUrl, den, request, consent, name = label, note = registeredTestNote }) {
  const url = URL.parse(denUrl)
  if (consent !== true || process.env.OPENWORK_RUNTIME_DB?.trim()
    || !url || url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !url.port || denUrl !== url.origin) {
    throw new Error("A disposable test profile, explicit consent, and a local Den listener are required.")
  }
  const directory = await realpath(await mkdtemp(join(root, "registered-computer-")))
  const folder = join(directory, "shared")
  const runtime = join(directory, "runtime")
  await Promise.all([mkdir(folder, { mode: 0o700 }), mkdir(runtime, { mode: 0o700 })])
  await writeFile(join(folder, "notes.txt"), `Read-only fixture\n`, { mode: 0o600, flag: "wx" })
  const source = { kind: "computer", id: CLOUD_CHAT_SOURCE_ID }
  const workspaceKey = randomBytes(32).toString("hex")
  const settings = { enabled: true, sources: [source], folders: [{ path: folder, access: "read" }], workspaceKey }
  expectOk(await request("PATCH", "/v1/org/computer-rules", { runCode: true }), "Enable code on Computers in the test organization")
  const runnerId = `cloud-fixture-${randomUUID()}`
  const platform = process.platform
  const appVersion = "1.7.0"
  const { device } = expectOk(await request("PUT", "/v1/remote-devices/this-computer", {
    installId: runnerId, label: name, platform, appVersion,
  }), "Register the test Computer")
  if (!device?.id?.startsWith("rdv_")) throw new Error("Den did not register the test Computer.")
  const { token } = expectOk(await request("POST", "/v1/session-runners/token", {
    runnerId, protocolVersion: 1, supportedExecutionTargets: ["desktop"], appVersion, platform, concurrency: 1,
    capabilities: [COMPUTER_SHELL_RUNNER_CAPABILITY],
  }), "Mint the test runner credential")
  if (typeof token !== "string" || !token) throw new Error("Den did not issue a test runner credential.")
  expectOk(await den.request(token, "PUT", "/v1/computer-runners/access", {
    body: { choice: "allow", grants: [{ source, ...incomingFolderGrant(settings.folders, true) }] },
  }), "Apply private workspace and read-only folder consent for Cloud chats")
  expectOk(await den.request(token, "GET", "/v1/computer-runners/commands"), "Check in the test Computer")

  let enabled = true
  const sandbox = createIncomingSandbox({ configPath: join(runtime, "server.json") }, {
    admit: async () => enabled && !process.env.OPENWORK_RUNTIME_DB?.trim(),
  })
  try {
    await readyImage()
    await sandbox.run({ tool: "write", input: { path: "/shared/notes.txt", content: `${note}\n` } }, settings.folders, AbortSignal.timeout(60_000), workspaceKey)
  } catch (error) {
    await sandbox.close()
    throw error
  }
  const runner = createIncomingRunner({
    sandbox,
    settings: async () => ({ ...settings, enabled }),
    available: async () => enabled,
    rejected: () => { enabled = false },
    featureOff: () => {},
  })
  runner.update({ baseUrl: denUrl, token })
  let closing
  return {
    id: device.id, label: device.label, readOnlyNote: join(folder, "notes.txt"),
    close() {
      enabled = false
      runner.close()
      return closing ??= sandbox.close()
    },
  }
}
