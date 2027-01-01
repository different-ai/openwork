import { spawn } from "node:child_process"
import { createSocket } from "node:dgram"
import { once } from "node:events"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"

const peerNetwork = process.env.WORKERD_PRIVATE_NETWORK_HOST
if (!peerNetwork || !process.env.CELL_HOST_BUCKET) throw new Error("Set WORKERD_PRIVATE_NETWORK_HOST and CELL_HOST_BUCKET")
const probe = createSocket("udp4")
let ip
try {
  const connected = once(probe, "connect")
  probe.connect(8080, peerNetwork)
  await connected
  ip = probe.address().address
} finally {
  probe.close()
}
if (ip.startsWith("127.") || ip === "0.0.0.0") throw new Error("The peer address must be reachable from the second instance")

const cli = fileURLToPath(new URL("../../../packages/cell-host/bin/cell-host.mjs", import.meta.url))
const mode = process.env.WORKERD_SHARED_FLEET || "dedicated"
if (!["dedicated", "artifacts", "all"].includes(mode)) throw new Error("Unknown WORKERD_SHARED_FLEET")
const args = [
  cli, "node", "--service", "openwork-headless-runner",
  "--bucket", process.env.CELL_HOST_BUCKET, "--listen", "0.0.0.0:8080",
  "--cluster-addr", ip + ":7000",
  "--data-dir", resolve(process.env.TMPDIR || "/tmp", "headless-workerd"),
]
if (mode === "dedicated") process.execve(process.execPath, [process.execPath, ...args, "--outbound", "public,private"], process.env)
if (!process.env.CELL_HOST_BUCKET.endsWith("/headless-runner")) throw new Error("Shared nodes require the runner prefix")
const ports = [8080, 8081]
args.push("--artifact-listen", "0.0.0.0:8081")
let relay
if (mode === "all") {
  const { callbackRelay, denOrigin, gatewayOrigin } = await import("../cloud-chats/fleet/relay.mjs")
  const { relayOrigin } = await import("../cloud-chats/den-callback.mjs")
  relay = callbackRelay({
    origin: denOrigin(process.env.CHAT_DEN_ADDRESS), gatewayOrigin: gatewayOrigin(process.env.CHAT_GATEWAY_ADDRESS),
    token: process.env.OPENWORK_CHAT_DEN_TOKEN, org: process.env.OPENWORK_CHAT_ORG_ID, memberHashes: process.env.OPENWORK_CHAT_MEMBER_HASHES,
  })
  relay.listen(Number(new URL(relayOrigin).port), "127.0.0.1")
  await once(relay, "listening")
  ports.push(10000)
  args.push("--chat-listen", "0.0.0.0:10000")
}
const env = {}
for (const name of ["WORKERD_BIN", "WORKERD_CLUSTER_KEY", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_REGION", "AWS_ENDPOINT_URL", "PATH", "TMPDIR"]) {
  if (process.env[name]) env[name] = process.env[name]
}
const child = spawn(process.execPath, args, { env, stdio: "inherit" })
let stopping = false
for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => {
  stopping = true
  child.kill(signal)
})

let ready = false
async function check() {
  const healthy = await Promise.all(ports.map(async port => {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(3000), redirect: "error" })
      return r.ok && (await r.json()).ok === true
    } catch { return false }
  }))
  if (stopping) return
  if (healthy.every(Boolean)) {
    if (!ready) console.log(`Shared workers ready (${mode})`)
    ready = true
  } else if (ready) {
    console.error("Shared worker health failed", ports.filter((_, i) => !healthy[i]))
  }
}
const poll = setInterval(check, 5000)
const deadline = setTimeout(() => {
  if (!ready && !stopping) {
    console.error("Shared worker health failed at startup")
    child.kill("SIGTERM")
  }
}, 45000)
const [code, signal] = await once(child, "exit")
clearInterval(poll)
clearTimeout(deadline)
relay?.close()
relay?.closeAllConnections()
process.exitCode = stopping && signal === "SIGTERM" ? 0 : (code || (stopping ? 0 : 1))
