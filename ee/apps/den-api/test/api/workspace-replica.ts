import assert from "node:assert/strict"
import { fork } from "node:child_process"
import { once } from "node:events"
import { serve } from "@hono/node-server"
import type { Member } from "./harness.js"

if (process.send && process.argv[2] === "--room-replica") {
  const database = new URL(process.env.DATABASE_URL ?? "")
  assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(database.hostname))
  assert.match(database.pathname, /^\/den_api_test_\d+_[a-z0-9]+_[a-f0-9]{8}$/)
  const { default: app } = await import("../../src/app.js")
  const { startWakes, stopWakes } = await import("../../src/modules/workspace-wakes.js")
  if (process.argv[3] === "--paused") await stopWakes()
  else startWakes()
  process.once("disconnect", () => process.exit(0))
  serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 }, ({ port }) => process.send?.(port))
}

export async function replica(paused = false) {
  const child = fork(new URL("./workspace-replica.ts", import.meta.url), ["--room-replica", ...(paused ? ["--paused"] : [])],
    { stdio: ["ignore", "ignore", "ignore", "ipc"] })
  const exit = once(child, "exit")
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL")
    await exit
  }
  try {
    const [port] = await once(child, "message", { signal: AbortSignal.timeout(20_000) })
    assert.ok(Number.isInteger(port) && port > 0 && port < 65536)
    return {
      stop,
      async post(member: Member, orgId: string, path: string, body: object) {
        const response = await fetch("http://127.0.0.1:" + port + path, {
          method: "POST", redirect: "error", signal: AbortSignal.timeout(10_000),
          headers: { "content-type": "application/json", cookie: member.cookie, origin: process.env.BETTER_AUTH_URL ?? "",
            authorization: "Bearer " + member.token, "x-openwork-org-id": orgId },
          body: JSON.stringify(body),
        })
        return { status: response.status }
      },
    }
  } catch (error) {
    await stop()
    throw error
  }
}
