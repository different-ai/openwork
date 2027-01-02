import assert from "node:assert/strict"
import { once } from "node:events"
import { setTimeout as pause } from "node:timers/promises"
import {
  workspaceProtocol, workspaceWake, type LiveSession, type WorkspaceWake,
} from "@openwork/types/workspace-realtime"
import { sign, type Control } from "../src/modules/workspace-ticket.js"

export async function connect(session: LiveSession) {
  const socket = new WebSocket(session.url, [workspaceProtocol, session.proof])
  const frames: WorkspaceWake[] = []
  let pongs = 0
  let received = 0
  let bytes = 0
  socket.addEventListener("message", event => {
    if (event.data === "pong") { pongs++; return }
    bytes += Buffer.byteLength(event.data)
    received++
    frames.push(workspaceWake.parse(JSON.parse(event.data)))
  })
  await Promise.race([
    once(socket, "open", { signal: AbortSignal.timeout(5000) }),
    once(socket, "error").then(() => { throw new Error("Room connection failed.") }),
  ])
  assert.equal(socket.protocol, workspaceProtocol)
  async function next() {
    if (!frames.length) await once(socket, "message", { signal: AbortSignal.timeout(5000) })
    const frame = frames.shift()
    assert.ok(frame)
    return frame.challenge
  }
  return {
    socket, frames, next, count: () => received, bytes: () => bytes,
    ack(proof: string) { socket.send(JSON.stringify({ v: 1, type: "ack", proof })) },
    async ping() {
      const before = pongs
      socket.send("ping")
      for (let i = 0; i < 100 && pongs === before; i++) await pause(10)
      assert.equal(pongs, before + 1)
    },
    close() { socket.close() },
  }
}

export function post(provider: { key: string; origin: string }, op: Control) {
  return fetch(provider.origin + "/v1/workspace", {
    method: "POST", headers: { authorization: "Bearer " + sign(provider.key, op) },
    signal: AbortSignal.timeout(2000),
  })
}
