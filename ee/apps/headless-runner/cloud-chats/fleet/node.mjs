import { spawn } from "node:child_process"
import { createSocket } from "node:dgram"
import { once } from "node:events"
import { resolve } from "node:path"
import { tmpdir } from "node:os"
import { callbackRelay, denOrigin, gatewayOrigin } from "./relay.mjs"
import { relayOrigin } from "../den-callback.mjs"
import { script } from "./bundle.mjs"

const origin = denOrigin(process.env.CHAT_DEN_ADDRESS)
const gateway = gatewayOrigin(process.env.CHAT_GATEWAY_ADDRESS)
const bucket = process.env.CELL_HOST_BUCKET
if (!bucket?.endsWith("/cloud-chats") || process.env.PORT !== "10000") throw new Error("Expected the chat fleet prefix and private Render port.")
const socket = createSocket("udp4")
let ip
try {
  const connected = once(socket, "connect")
  socket.connect(10000, new URL(origin).hostname)
  await connected
  ip = socket.address().address
} finally { socket.close() }
if (!ip || ip.startsWith("127.") || ip === "0.0.0.0") throw new Error("The instance needs a private network address.")
const relay = callbackRelay({ origin, gatewayOrigin: gateway, token: process.env.OPENWORK_CHAT_DEN_TOKEN, org: process.env.OPENWORK_CHAT_ORG_ID, memberHashes: process.env.OPENWORK_CHAT_MEMBER_HASHES })
relay.listen(Number(new URL(relayOrigin).port), "127.0.0.1")
await once(relay, "listening")
const env = {}
for (const name of ["WORKERD_BIN", "WORKERD_CLUSTER_KEY", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_REGION", "AWS_ENDPOINT_URL", "PATH", "TMPDIR"]) {
  if (process.env[name]) env[name] = process.env[name]
}
const cli = resolve(import.meta.dirname, "../../../../packages/cell-host/bin/cell-host.mjs")
const node = spawn(process.execPath, [cli, "node", "--service", script,
  "--bucket", bucket, "--listen", "0.0.0.0:10000", "--cluster-addr", `${ip}:7000`,
  "--outbound", "127.0.0.1/32", "--data-dir", resolve(tmpdir(), "chat-workerd")], { env, stdio: "inherit" })
for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => node.kill(signal))
const [code, signal] = await once(node, "exit")
relay.close()
relay.closeAllConnections()
process.exitCode = code ?? (signal === "SIGTERM" ? 0 : 1)
