import { isIPv4 } from "node:net"
import { openSession, type Context } from "../context.ts"
import { CliError } from "../io.ts"
import { field } from "../json.ts"
import { runTerminalHost, type TerminalPtySpawn } from "../terminal/host.mjs"
import { registerTerminalHost } from "../terminal/register.ts"

function isTerminalSpawn(value: unknown): value is TerminalPtySpawn {
  return typeof value === "function"
}

async function loadSpawn(): Promise<TerminalPtySpawn> {
  const nativeModule = "node-pty"
  try {
    const spawn = field(await import(nativeModule), "spawn")
    if (isTerminalSpawn(spawn)) return spawn
  } catch {}
  throw new CliError("terminal_unavailable", "This CLI installation is missing native terminal support. Use the native runner archive for this computer.")
}

const defaults = { registerTerminalHost, runTerminalHost, loadSpawn }

export async function sharingSession(context: Context) {
  const { io } = context
  if (io.env.OPENWORK_API_KEY?.trim()) {
    throw new CliError("member_sign_in_required", "Unset OPENWORK_API_KEY and sign in with `openwork auth login` before sharing a terminal.")
  }
  try {
    return await openSession({
      ...context,
      io: {
        ...io,
        fetch: (input, init) => {
          const url = new URL(input instanceof Request ? input.url : String(input))
          const host = url.hostname
          const loopback = host === "localhost" || host === "[::1]" || (isIPv4(host) && host.startsWith("127."))
          if ((url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) || url.username || url.password || /[?#]/.test(url.href)) {
            throw new CliError("invalid_api_url", "Terminal sharing requires an HTTPS OpenWork API address, or HTTP on loopback.")
          }
          return io.fetch(input, { ...init, redirect: "error" })
        },
      },
    })
  } catch (error) {
    if (error instanceof CliError) {
      if (error.code === "not_signed_in") throw new CliError(error.code, "Run `openwork auth login` to sign in before sharing a terminal.")
      if (error.code === "network_error" || error.code === "invalid_api_url") {
        throw new CliError(error.code, "Could not connect to OpenWork. Use an HTTPS API address, or HTTP on loopback, without redirects.")
      }
    }
    throw error
  }
}

export async function join(context: Context, dependencies = defaults): Promise<void> {
  const { io, flags } = context
  const label = flags.name?.trim()
  if (context.args.length || !label || label.length > 80 || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(label)) {
    throw new CliError("usage", "Use `openwork computers join --name <label>` with a single-line label of 1–80 characters.")
  }
  if (!io.interactive || context.json) {
    throw new CliError("interactive_required", "Share this computer from an interactive terminal without --json.")
  }
  if (flags.dryRun) throw new CliError("usage", "Leave out --dry-run to share this computer.")

  const session = await sharingSession(context)
  io.out("This terminal runs outside the sandbox. It can run commands and access files with your local account's permissions.")
  if (!(await io.confirm("Share this computer's terminal?"))) {
    throw new CliError("aborted", "Terminal sharing was not started.")
  }

  const spawn = await dependencies.loadSpawn()
  const { request } = await dependencies.registerTerminalHost(io, session, label)
  const controller = new AbortController()
  const stop = () => controller.abort()
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const
  for (const signal of signals) process.on(signal, stop)
  try {
    await dependencies.runTerminalHost({
      request,
      spawn,
      cwd: process.cwd(),
      signal: controller.signal,
      onReady: ({ code, computerId }) => {
        if (controller.signal.aborted) return
        if (!/^[a-z0-9][a-z0-9_-]*$/i.test(computerId)) throw new CliError("invalid_computer_id", "OpenWork returned an invalid computer ID.")
        io.out([
          `Sharing terminal on ${label}.`,
          `Computer ID: ${computerId}`,
          `Access code: ${code}`,
          `On a device signed in to the same account and organization, run \`openwork computers terminal ${computerId}\`.`,
          "Keep the code private. Press Ctrl+C to stop sharing.",
        ].join("\n"))
      },
    })
  } catch (error) {
    if (!controller.signal.aborted) {
      const status = error instanceof Error && "status" in error && typeof error.status === "number" ? error.status : undefined
      throw new CliError("terminal_host_stopped", status !== undefined && status >= 300
        ? `OpenWork stopped terminal sharing (HTTP ${status}).`
        : "Terminal sharing stopped because the connection or local terminal failed.")
    }
  } finally {
    for (const signal of signals) process.off(signal, stop)
  }
  io.out("Terminal sharing stopped.")
}
