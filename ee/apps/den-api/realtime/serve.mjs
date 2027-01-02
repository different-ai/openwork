import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { stop } from "esbuild"
import { binary } from "../../../packages/cell-host/src/workerd-process.mjs"
import { roomArguments, writeRoomConfig } from "./config.mjs"

const key = process.env.OPENWORK_WORKSPACE_ROOM_KEY
const port = Number(process.env.PORT)
if (!key || key.length < 32) throw new Error("Set OPENWORK_WORKSPACE_ROOM_KEY to at least 32 characters.")
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Set PORT to the port this service listens on.")

const bin = await binary()
const directory = await mkdtemp(join(tmpdir(), "workspace-rooms-"))
await writeRoomConfig(directory, key)
await stop()

const child = spawn(bin, roomArguments("0.0.0.0:" + port), { cwd: directory, env: { PATH: process.env.PATH }, stdio: "inherit" })
let stopping = false
for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => {
  stopping = true
  child.kill("SIGTERM")
  setTimeout(() => child.kill("SIGKILL"), 2000).unref()
})
console.log("Starting extension rooms on port " + port)
const [code] = await once(child, "exit")
process.exitCode = stopping ? 0 : code || 1
