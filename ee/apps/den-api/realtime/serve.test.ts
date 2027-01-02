import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import { once } from "node:events"
import { createServer } from "node:net"
import { createRequire } from "node:module"
import { test } from "node:test"
import { setTimeout as pause } from "node:timers/promises"
import { opaque, sign, type Grant } from "../src/modules/workspace-ticket.js"
import { connect, post } from "./fixture.js"

const script = new URL("serve.mjs", import.meta.url).pathname
const runner = createRequire(new URL("../../headless-runner/package.json", import.meta.url))
const workerd: string = process.env.WORKERD_BIN ?? createRequire(runner.resolve("wrangler"))("workerd").default

async function freePort() {
  const server = createServer().listen(0, "127.0.0.1")
  await once(server, "listening")
  const address = server.address()
  server.close()
  assert.ok(address && typeof address === "object")
  return address.port
}

test("the service answers health checks, carries a room and closes its pages when it stops", { timeout: 40_000 }, async t => {
  const key = randomBytes(32).toString("hex")
  const port = await freePort()
  const origin = "http://127.0.0.1:" + port
  const child = spawn(process.execPath, [script], {
    env: { PATH: process.env.PATH, WORKERD_BIN: workerd, PORT: String(port), OPENWORK_WORKSPACE_ROOM_KEY: key },
    stdio: ["ignore", "pipe", "pipe"],
  })
  t.after(() => child.kill("SIGKILL"))
  let log = ""
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", chunk => { log += chunk })
  let healthy = false
  for (let i = 0; i < 100 && !healthy; i++) {
    healthy = await fetch(origin + "/health").then(r => r.ok, () => false)
    if (!healthy) await pause(100)
  }
  assert.ok(healthy, log)
  assert.equal((await fetch(origin + "/v1/workspace")).status, 403)
  assert.equal((await fetch(origin + "/")).status, 403)

  const room = opaque(key, ["installation"])
  const topic = opaque(key, ["workspace"])
  const grant: Grant = { op: "join", room, topic, audience: "member", subject: opaque(key, ["subject"]), viewer: opaque(key, ["member"]) }
  const client = await connect({ v: 1, url: origin.replace("http:", "ws:") + "/v1/workspace", proof: sign(key, grant) })
  client.ack(sign(key, { ...grant, challenge: await client.next() }))
  await client.ping()
  assert.equal((await post({ key, origin }, { op: "invalidate", room, topic, index: false })).status, 204)
  await client.next()

  const closed = once(client.socket, "close", { signal: AbortSignal.timeout(15_000) })
  const exited = once(child, "exit", { signal: AbortSignal.timeout(15_000) })
  const start = performance.now()
  child.kill("SIGTERM")
  await closed
  assert.deepEqual(await exited, [0, null])
  t.diagnostic(JSON.stringify({ stopMs: Math.round(performance.now() - start) }))
  assert.ok(!log.includes(key))
})

test("the service refuses to start without a usable key or port", async () => {
  for (const env of [{ PORT: "8799" }, { PORT: "8799", OPENWORK_WORKSPACE_ROOM_KEY: "short" }, { OPENWORK_WORKSPACE_ROOM_KEY: "k".repeat(32) }]) {
    const child = spawn(process.execPath, [script], { env: { PATH: process.env.PATH, WORKERD_BIN: workerd, ...env }, stdio: "ignore" })
    const [code] = await once(child, "exit")
    assert.equal(code, 1)
  }
})
