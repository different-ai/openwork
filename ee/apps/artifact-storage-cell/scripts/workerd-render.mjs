import { createSocket } from "node:dgram"
import { once } from "node:events"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"

// Select the instance interface routed to Den, including on multihomed hosts.
// Connecting the UDP socket selects a route without sending an application packet.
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
process.execve(process.execPath, [
  process.execPath, cli, "node", "--service", "openwork-artifact-storage",
  "--bucket", process.env.CELL_HOST_BUCKET, "--listen", "0.0.0.0:8080",
  "--cluster-addr", ip + ":7000", "--data-dir", resolve(process.env.TMPDIR || "/tmp", "artifact-workerd"),
], process.env)
