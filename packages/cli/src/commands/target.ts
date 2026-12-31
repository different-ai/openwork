import { realpath, stat } from "node:fs/promises"
import { dirname, join, parse } from "node:path"
import { storePath } from "../config.ts"
import type { Context } from "../context.ts"
import { CliError } from "../io.ts"
import { registerComputerHost } from "../terminal/register.ts"
import { sharingSession } from "./join.ts"
import { targetModule } from "../terminal/sandbox-runtime.ts"

type Host = Awaited<ReturnType<typeof registerComputerHost>>
type RunTarget = (options: {
  directory: string
  configPath: string
  excluded: string[]
  sourceId: string
  write: boolean
  signal: AbortSignal
  ready(): void
  refresh: Host["refresh"]
  verify: Host["verify"]
}) => Promise<void>

async function loadTarget(): Promise<RunTarget> {
  const entry = await targetModule()
  try {
    const runtime = await import(entry.href)
    if (typeof runtime.runTarget === "function") return runtime.runTarget
  } catch {}
  throw new CliError("target_unavailable", "Install the OpenWork chat target archive for this computer to host a sandbox.")
}

export async function target(context: Context, load = loadTarget) {
  const { io, flags, args } = context
  const from = flags.from?.trim()
  const label = flags.name?.trim()
  if (!label || label.length > 80 || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(label) || !from
    || args.length !== 1 || !args[0]?.trim() || flags.dryRun) {
    throw new CliError("usage", "Use `openwork computers target <folder> --name <label> --from <computer-name-or-id> [--write]`.")
  }
  if (!io.interactive || context.json) throw new CliError("interactive_required", "Start sharing from an interactive terminal without --json.")
  const directory = await realpath(args[0]).catch(() => null)
  if (!directory || directory === parse(directory).root || directory === await realpath(io.homeDir).catch(() => io.homeDir)
    || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(directory) || !(await stat(directory)).isDirectory()) {
    throw new CliError("invalid_folder", "Choose a project folder, not a drive root or your home directory.")
  }
  const run = await load()
  const session = await sharingSession(context)
  const write = flags.write === true
  const { refresh, verify, sourceId } = await registerComputerHost(io, session, label, "target", {
    from,
    confirm(name, id) {
      io.out(`Chats from ${name} (${id}) can run commands in a Linux sandbox on ${label}.\n${directory} → /workspace (${write ? "can edit and delete files" : "read-only"}).`)
      return io.confirm("Make this computer available while this command runs?")
    },
  })
  if (!sourceId) throw new CliError("unknown_source", "Choose a source computer.")
  const controller = new AbortController()
  const stop = () => controller.abort()
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const
  for (const signal of signals) process.on(signal, stop)
  try {
    const configPath = storePath(io)
    const excluded = [dirname(configPath), join(io.homeDir, ".openwork")]
    if (io.env.OPENWORK_CREDENTIALS_PATH) excluded.push(io.env.OPENWORK_CREDENTIALS_PATH)
    await run({
      directory, configPath, excluded, sourceId, write, refresh, verify, signal: controller.signal,
      ready: () => io.out(`Ready. In your chat, open “Run this chat on” and choose ${label}. Press Ctrl+C to stop.`),
    })
  } catch (error) {
    if (controller.signal.aborted) return
    if (error instanceof CliError) throw error
    throw new CliError("target_stopped", "Could not run this chat target. Check virtualization, folder access, your source computer ID, and the organization's sandbox permissions.")
  } finally {
    for (const signal of signals) process.off(signal, stop)
  }
}
