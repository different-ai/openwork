import { ApiError, authHeaders } from "../api.ts"
import { DEFAULT_API_URL } from "../config.ts"
import type { Context } from "../context.ts"
import { CliError } from "../io.ts"
import { field, optionalText } from "../json.ts"
import { runTerminalHost } from "../terminal/host.mjs"
import { terminalTransport } from "../terminal/register.ts"
import { loadSpawn, shareTerminal, sharingSession } from "./join.ts"

const path = "/v1/computer-terminals"
const device = /^rdv_[0-7][0-9a-hjkmnp-tv-z]{25}$/
const validLabel = /^[^\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]{1,80}$/u

function interactive({ io, json, flags, args }: Context) {
  if (!io.interactive || json || flags.dryRun || args.length) {
    throw new CliError("usage", "Pair in an interactive terminal. Enter the code only at the private prompt.")
  }
}

export async function pair(context: Context) {
  interactive(context)
  const { io, flags } = context
  const label = flags.name?.trim()
  const sourceId = flags.from
  if (!label || !validLabel.test(label) || (sourceId !== undefined && !device.test(sourceId))) {
    throw new CliError("usage", "Use `openwork computers pair --name <label> [--from <desktop-id>]`.")
  }
  const session = await sharingSession(context)
  if (session.auth.kind !== "token") throw new CliError("not_signed_in", "Sign in on this trusted device first.")
  const { send, baseUrl } = terminalTransport(io, session.baseUrl)
  if (!await io.confirm(`Pair ${JSON.stringify(label)} on ${baseUrl} for terminal access${sourceId ? ` and native chat commands from ${sourceId}` : ""}?`)) {
    throw new CliError("aborted", "Pairing cancelled.")
  }
  const result = await send(`${path}/pair`, authHeaders(session), { method: "POST", body: { label, sourceId } })
  const code = optionalText(result, "code")
  if (!code || !/^[a-f0-9]{32}$/.test(code)) throw new CliError("invalid_code", "Den returned an invalid pairing code.")
  io.out(`On the other computer, run openwork computers enroll --base-url ${baseUrl}\nPrivate pairing code (one use, 5 minutes): ${code}`)
}

export async function enroll(context: Context, dependencies = { loadSpawn, runTerminalHost }) {
  interactive(context)
  const { io, flags } = context
  const { send, baseUrl } = terminalTransport(io, flags.baseUrl ?? DEFAULT_API_URL)
  const spawn = await dependencies.loadSpawn()
  const code = (await io.hidden(`Pairing code for ${baseUrl} (hidden): `)).trim()
  if (!/^[a-f0-9]{32}$/.test(code)) throw new CliError("invalid_code", "Enter the 32-character code from the trusted computer.")
  const result = await send(`${path}/enroll`, {
    authorization: `Pair ${code}`, "X-OpenWork-Terminal-Lifetime": "while-running",
  }, { method: "POST", body: { platform: process.platform } })
    .catch((error: unknown) => {
      if (error instanceof ApiError && error.status === 401) {
        throw new CliError("invalid_code", "This code is invalid, expired or already used. Run `openwork computers pair` again on the trusted computer.")
      }
      throw error
    })
  const token = optionalText(result, "token")
  const label = optionalText(result, "label")
  const computerId = optionalText(result, "computerId")
  const sourceId = optionalText(result, "sourceId") ?? undefined
  const member = optionalText(result, "memberId")
  const org = optionalText(result, "organizationId")
  if (!token || !/^[a-f0-9]{64}$/.test(token) || !label || !validLabel.test(label) || !computerId || !device.test(computerId)
    || !member || !org || !/^[a-z0-9_]+$/.test(member + org) || (sourceId && !device.test(sourceId))) {
    throw new CliError("invalid_enrollment", "Den returned an invalid terminal enrollment.")
  }
  io.out(`Owner: ${member} in ${org}. Native commands can access files, programs and the network as this local user.`)
  if (sourceId) io.out(`Chats from ${sourceId} can also run native commands without the terminal access code.`)
  const duration = field(result, "renewWhileRunning") === true ? "while this command runs" : "for up to 8 hours on this older server"
  if (!await io.confirm(`Share ${JSON.stringify(label)} with this owner ${duration}? Press Ctrl+C to stop.`)) {
    throw new CliError("aborted", "Terminal sharing was not started.")
  }
  return shareTerminal(io, label, spawn, async (body, signal) => {
    const response = await send(`${path}/machine`, { authorization: `Machine ${token}` }, { method: "POST", body, signal })
    if (optionalText(response, "computerId") !== computerId) throw new CliError("wrong_device", "Unexpected terminal computer.")
    return response
  }, sourceId, dependencies.runTerminalHost)
}
