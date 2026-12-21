import { createHash, randomBytes, randomUUID } from "node:crypto"
import { lstat, mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { fileURLToPath } from "node:url"

const usage = `From apps/server, with Node 24 and workspace dependencies installed:
  node --conditions=development --import tsx ../../ee/apps/headless-runner/cloud-chats/daytona-proof.mjs --live
Requires DAYTONA_API_KEY in the environment, a disposable loopback MySQL server
(DEN_API_TEST_MYSQL_URL), and a linux-vm snapshot (HEADLESS_COMPUTER_SNAPSHOT,
default daytona-vm-medium). DAYTONA_TARGET defaults to us-west-3.
Creates one billable private Daytona VM and an isolated local Den test database.
Uses the signed-in app registered-VM route, not the Cloud chats desktop runner.
The VM has a provider TTL backstop; INT/TERM and ordinary failures attempt deletion.`
const apiUrl = "https://app.daytona.io/api"
const denOrigin = "http://127.0.0.1:8790" // bootDen's in-process origin; no listener

function check(condition, message) {
  if (!condition) throw new Error(message)
}

function expectStatus(result, status) {
  check(result.status === status, "Unexpected Den response")
  return result.body
}

async function rejectDotenv() {
  for (const path of new Set([join(process.cwd(), ".env"), join(process.cwd(), ".env.local"),
    fileURLToPath(new URL("../../den-api/.env", import.meta.url)),
    fileURLToPath(new URL("../../den-api/.env.local", import.meta.url))])) {
    const present = await lstat(path).then(() => true, error => {
      if (error.code === "ENOENT") return false
      throw error
    })
    check(!present, "Dotenv files are not allowed for this proof")
  }
}

async function destroyOwned(provider, query, handle) {
  // Creation can time out after admission. Recover by the unique name + exact ownership labels,
  // including when no ID was returned. Never use an ID supplied by the environment or Den here.
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      const owned = await provider.find(query)
      if (owned) {
        check(!handle || owned.ref.ref.sandboxId === handle.ref.ref.sandboxId, "Refusing mismatched cleanup target")
        if (owned.state !== "missing") await provider.destroy(owned, { timeoutMs: 45_000 })
        const remaining = await provider.get(owned.ref)
        if (!remaining || remaining.state === "missing") return "removed"
      } else if (handle) {
        const remaining = await provider.get(handle.ref)
        if (!remaining || remaining.state === "missing") return "removed"
      } else if (attempt === 7) {
        return "not_found_after_create_failure"
      }
    } catch {
      // Do not print provider responses; they can contain request credentials.
    }
    await delay(2_000)
  }
  return null
}

async function proof() {
  const key = process.env.DAYTONA_API_KEY?.trim()
  const mysql = URL.parse(process.env.DEN_API_TEST_MYSQL_URL ?? "")
  if (!key || !mysql || mysql.protocol !== "mysql:" || mysql.hostname !== "127.0.0.1" || !mysql.port
    || !["", "/"].includes(mysql.pathname) || mysql.search || mysql.hash || process.env.OPENWORK_RUNTIME_DB?.trim()
    || (process.env.DAYTONA_API_URL && process.env.DAYTONA_API_URL.replace(/\/$/, "") !== apiUrl)) {
    console.error("Use an inherited Daytona key for app.daytona.io, a disposable 127.0.0.1 MySQL URL with an explicit port and no database, and no runtime DB override.")
    return 1
  }
  const snapshot = process.env.HEADLESS_COMPUTER_SNAPSHOT?.trim() || "daytona-vm-medium"
  const target = process.env.DAYTONA_TARGET?.trim() || "us-west-3"
  const name = `ow-registered-proof-${randomUUID()}`
  const folder = `/tmp/${name}`
  const labels = { kind: "openwork-registered-vm-proof", owner: name }
  const query = { idempotencyKey: name, labels }
  const controller = new AbortController()
  const stop = () => controller.abort()
  process.on("SIGINT", stop)
  process.on("SIGTERM", stop)
  let stage = "prepare isolated environment"
  let scratch, den, provider, handle, createAttempted = false, verified = false
  try {
    await rejectDotenv()
    // Do not pass inherited provider credentials or deployment settings into the Den harness.
    const inherited = Object.fromEntries(["HOME", "USER", "PATH", "TMPDIR", "LANG", "LC_ALL"].map(key => [key, process.env[key]]).filter(([, value]) => value !== undefined))
    for (const key of Object.keys(process.env)) delete process.env[key]
    Object.assign(process.env, inherited, { NODE_ENV: "development", DEN_API_TEST_MYSQL_URL: mysql.href, DEN_API_TEST_DATABASE_PREFIX: "den_vm_proof_" })
    scratch = await mkdtemp(join(tmpdir(), "ow-daytona-proof-"))
    const directory = join(scratch, "workspace")
    await mkdir(directory, { mode: 0o700 })

    stage = "boot disposable Den and enable Computers"
    const [{ bootDen }, { createComputersDen }, { createComputerService }, { createDaytonaProvider }] = await Promise.all([
      import("../../den-api/test/api/harness.ts"),
      import("../../../../apps/server/src/computers/den.ts"),
      import("../../../../apps/server/src/computers/service.ts"),
      import("../../../../packages/sandbox-daytona/src/index.ts"),
    ])
    den = await bootDen({ productionLike: false, env: {
      DEN_DEPLOYMENT: "cloud", BETTER_AUTH_SECRET: randomBytes(32).toString("hex"),
      DEN_DB_ENCRYPTION_KEY: randomBytes(32).toString("hex"),
    } })
    const { orgId, owner } = await den.createOrg(await den.signUp("Registered VM Proof"), "Disposable VM Proof")
    const request = den.as(owner, orgId)
    check(expectStatus(await request("GET", "/v1/org"), 200).features.computers, "Computers are disabled")
    expectStatus(await request("PATCH", "/v1/org/computer-rules", { runCode: true }), 200)
    const client = createComputersDen(() => ({ baseUrl: denOrigin, token: owner.token, orgId }), {
      fetch: (url, init) => {
        check(new URL(url).origin === denOrigin, "Den transport must stay in-process")
        return den.app.request(url, init)
      },
    })
    check((await client.listComputers()).status === "enabled", "Computers are not available in the test organization")

    stage = "create one private Linux VM with a provider TTL"
    controller.signal.throwIfAborted()
    provider = createDaytonaProvider({ apiKey: key, apiUrl, target, snapshot, image: "",
      platform: { os: "linux", isolation: "microvm" }, supportsPause: true, idleRetentionMinutes: 30,
      resources: { cpu: 2, memoryGb: 4, diskGb: 8 }, pollIntervalMs: 500, helperCreateTimeoutMs: 60_000 })
    check(!await provider.find({ idempotencyKey: name }), "Proof VM name already exists")
    // Print only the non-secret generated name so an operator can find it after a hard kill.
    console.log(JSON.stringify({ stage: "creating", vm: name }))
    createAttempted = true
    handle = await provider.create({ idempotencyKey: name, image: { id: snapshot }, public: false,
      labels, env: {}, storage: [], exposePorts: [], lifecycle: { autoStopMinutes: 5, autoDeleteMinutes: 15 } }, { timeoutMs: 120_000 })
    const vmId = handle.ref.ref.sandboxId
    check(vmId && (await provider.find(query))?.ref.ref.sandboxId === vmId, "Could not verify ownership of the new VM")

    stage = "register VM and apply explicit owner consent"
    controller.signal.throwIfAborted()
    const { device } = expectStatus(await request("POST", "/v1/remote-devices", {
      provider: "daytona", platform: "linux", label: "Disposable Daytona proof", externalId: vmId, shared: false,
    }), 201)
    check(device?.id?.startsWith("rdv_"), "Den did not register the VM")
    const action = { type: "read", path: `${folder}/receipt.txt` }
    const before = await client.authorize(device.id, action, controller.signal)
    check(before.decision.outcome === "refuse" && !before.connection, "VM unexpectedly allowed before consent")
    expectStatus(await request("PUT", `/v1/computers/${device.id}/access`, {
      choice: "allow", scope: "whole_vm", folders: [folder],
    }), 200)
    const allowed = await client.authorize(device.id, action, controller.signal)
    check(allowed.decision.outcome === "allow" && allowed.connection?.provider === "daytona"
      && allowed.connection.externalId === vmId, "Consent did not authorize exactly the new VM")

    // Only the default registered-computer executor receives Daytona credentials; nothing is
    // mounted or copied from the host. Every separate task selects and authorizes the VM anew.
    process.env.DAYTONA_API_KEY = key
    process.env.DAYTONA_TARGET = target
    const config = { configPath: join(scratch, "server.json") }
    const task = async (tool, input) => {
      const service = createComputerService(config, client)
      const taskId = `ses_${randomUUID().replaceAll("-", "")}`
      check((await service.selectById(directory, taskId, device.id)).selected, "Task could not select the registered VM")
      const binding = await service.binding(directory, taskId)
      check(binding?.id === device.id && binding.folder === folder, "Task selected an unexpected binding")
      const { bindingId } = service.permissions(binding, tool, input)
      return service.execute(directory, taskId, bindingId, tool, input, controller.signal)
    }
    stage = "write receipt inside the registered VM"
    const written = await task("shell", {
      workdir: "/tmp", timeout: 10_000,
      command: `set -eu\numask 077\nmkdir '${folder}'\ncd '${folder}'\ncat /proc/sys/kernel/random/uuid > receipt.txt\nsha256sum < receipt.txt`,
    })
    const digest = /^([a-f0-9]{64})\s+-\s*$/.exec(written.content[0]?.text)?.[1]
    check(digest && written.metadata.exitCode === 0 && !written.metadata.truncated, "Receipt write did not complete")
    stage = "read and verify receipt from a distinct registered-VM task"
    const read = await task("read", { path: "receipt.txt" })
    const receipt = /^1: ([a-f0-9-]{36})\n2: $/.exec(read.content[0]?.text)?.[1]
    check(receipt && !read.metadata.truncated && createHash("sha256").update(`${receipt}\n`).digest("hex") === digest,
      "Read did not return the receipt generated inside the VM")
    controller.signal.throwIfAborted()
    verified = true
  } catch {
    console.error(`Proof failed: ${stage}.`)
  } finally {
    delete process.env.DAYTONA_API_KEY
    const cleanup = async (label, work) => {
      try { return await work() } catch { console.error(`Could not clean up ${label}.`); return null }
    }
    const [vm, denClosed, localClosed] = await Promise.all([
      cleanup("Daytona VM", () => createAttempted ? destroyOwned(provider, query, handle) : "not_created"),
      cleanup("disposable Den database", async () => { await den?.close(); return true }),
      cleanup("local proof files", async () => { if (scratch) await rm(scratch, { recursive: true, force: true }); return true }),
    ])
    if (!vm || vm === "not_found_after_create_failure") console.error(`Deletion not confirmed for ${name}; check the Daytona dashboard. Provider TTL is the backstop.`)
    process.off("SIGINT", stop)
    process.off("SIGTERM", stop)
    if (!verified || vm !== "removed" || !denClosed || !localClosed || controller.signal.aborted) return 1
    console.log(JSON.stringify({ verified: true, tasks: 2, vm: name, cleanup: vm }))
  }
  return 0
}

const args = process.argv.slice(2)
if (args.length === 1 && args[0] === "--live") {
  try { process.exitCode = await proof() } catch { console.error("Proof could not start."); process.exitCode = 1 }
} else {
  console.log(usage)
  if (args.length && (args.length !== 1 || args[0] !== "--help")) process.exitCode = 2
}
