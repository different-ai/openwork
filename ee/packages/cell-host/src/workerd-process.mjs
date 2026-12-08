import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { constants } from "node:fs"
import { access, mkdir, rename, rm, writeFile } from "node:fs/promises"
import { constants as osConstants } from "node:os"
import { delimiter, dirname, join, resolve } from "node:path"

export async function binary() {
  const bin = process.env.WORKERD_BIN || "workerd"
  const candidates = bin.includes("/") ? [resolve(bin)] : (process.env.PATH ?? "").split(delimiter).map(dir => resolve(dir, bin))
  for (const candidate of candidates) {
    try { await access(candidate, constants.X_OK); return candidate } catch (e) { if (!["ENOENT", "ENOTDIR", "EACCES"].includes(e.code)) throw e }
  }
  throw new Error("workerd executable not found; set WORKERD_BIN to the cluster-capable workerd binary")
}

/** Atomically replaces even an existing, less restrictive config, without following its symlink. */
export async function writeConfig(path, text) {
  const dir = dirname(path)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const temp = join(dir, `.cell-host-${randomUUID()}.tmp`)
  try {
    await writeFile(temp, text, { mode: 0o600, flag: "wx" })
    await rename(temp, path)
  } finally { await rm(temp, { force: true }) }
}

/** Short-lived workerd command. Never include config bytes or stderr containing binding values in diagnostics. */
export async function run(bin, args, { discard = false } = {}) {
  const child = spawn(bin, args, { stdio: ["ignore", discard ? "ignore" : "pipe", "ignore"] })
  let output = ""
  child.stdout?.setEncoding("utf8").on("data", chunk => { output += chunk })
  const forward = signal => child.kill(signal)
  const signals = ["SIGTERM", "SIGINT", "SIGHUP"]
  for (const signal of signals) process.on(signal, forward)
  try {
    const code = await new Promise((ok, fail) => {
      child.once("error", fail)
      child.once("close", (code, signal) => ok(code ?? 128 + osConstants.signals[signal]))
    })
    if (code !== 0) throw Object.assign(new Error(`workerd ${args[0]} exited with status ${code}`), { exitCode: code })
    return output.trim()
  } finally { for (const signal of signals) process.off(signal, forward) }
}
