import { ApiError, authHeaders } from "../api.ts"
import { DEFAULT_API_URL } from "../config.ts"
import type { Context } from "../context.ts"
import { CliError } from "../io.ts"
import { field, optionalText } from "../json.ts"
import { runTerminalHost } from "../terminal/host.mjs"
import { ownedDesktops, resolveDesktop, terminalTransport } from "../terminal/register.ts"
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
  const label = flags.name ?? await io.prompt?.("Name for the other computer: ")
  const from = flags.from
  if (!label?.trim() || !validLabel.test(label) || label !== label.trim() || (from !== undefined && (!from.trim() || from !== from.trim() || !validLabel.test(from)))) {
    throw new CliError("usage", "Use `openwork computers pair --name <label> [--from <desktop-name-or-id>]`.")
  }
  const session = await sharingSession(context)
  if (session.auth.kind !== "token") throw new CliError("not_signed_in", "Sign in on this trusted device first.")
  const { send, baseUrl } = terminalTransport(io, session.baseUrl)
  const headers = authHeaders(session)
  let sourceId: string | undefined
  let source: string | undefined
  if (from || (!flags.name && io.prompt)) {
    const devices = ownedDesktops(await send("/v1/remote-devices", headers))
    let choice = from
    if (!choice) {
      io.out("Allow native commands from chats on one computer:\n0. Interactive terminal only")
      devices.forEach((d, i) => io.out(`${i + 1}. ${d.name} (${d.online ? "online" : "offline"}, …${d.id.slice(-6)})`))
      const number = await io.prompt?.("Choose a number: ")
      if (!number || !/^(0|[1-9]\d*)$/.test(number) || Number(number) > devices.length) throw new CliError("usage", "Choose a listed number.")
      choice = devices[Number(number) - 1]?.id
    }
    if (choice) {
      const desktop = resolveDesktop(devices, choice)
      sourceId = desktop.id
      source = `${JSON.stringify(desktop.name)} (${sourceId})`
    }
  }
  if (!await io.confirm(`Pair ${JSON.stringify(label)} on ${baseUrl} for ${source ? `terminal access and native chat commands from ${source}` : "interactive terminal only (no chat commands; use --from for chats)" }?`)) {
    throw new CliError("aborted", "Pairing cancelled.")
  }
  const result = await send(`${path}/pair`, authHeaders(session), { method: "POST", body: { label, sourceId } })
  const code = optionalText(result, "code")
  if (!code || !/^[a-f0-9]{32}$/.test(code)) throw new CliError("invalid_code", "Den returned an invalid pairing code.")
  io.out(`On the other computer, run openwork computers enroll --pairing-code --base-url ${baseUrl}\nEnter this only in the hidden prompt, never in chat. If expired, run pair again.\nPrivate pairing code (one use, 5 minutes): ${code}`)
  const id = optionalText(result, "computerId")
  if (!id || !device.test(id)) return
  io.out(`Waiting for ${label} to connect. Ctrl+C stops this check.`)
  const deadline = Date.now() + 5 * 60_000
  for (let attempt = 0; attempt < 150 && Date.now() < deadline; attempt++) {
    await io.sleep(2_000)
    const state = await send(path, { ...headers, "X-OpenWork-Pairing-Device": id }).catch(() => null)
    if (field(state, "connected") !== true || field(state, "computerId") !== id) continue
    if (sourceId && field(state, "sourceId") !== sourceId) {
      throw new CliError("source_unavailable", `The terminal connected, but chat access from ${source} was not verified. Check sharing and organization rules in Settings → Devices.`)
    }
    io.out(`${label} connected. ${sourceId ? `Native shell is available from ${source}.` : "Interactive terminal only."}`)
    return
  }
  throw new CliError("pairing_unverified", `Could not verify ${label}. Check that enroll is still running. If the code expired, run openwork computers pair again.`)
}

export async function rename(context: Context) {
  const { io, args, flags } = context
  const label = flags.name?.trim()
  if (!io.interactive || args.length !== 1 || !args[0]?.trim() || !label || !validLabel.test(label) || context.json || flags.dryRun) {
    throw new CliError("usage", "Use `openwork computers rename <computer-name-or-id> --name <new-name>` in an interactive terminal.")
  }
  const session = await sharingSession(context)
  if (session.auth.kind !== "token") throw new CliError("not_signed_in", "Sign in first.")
  const { send } = terminalTransport(io, session.baseUrl)
  const headers = authHeaders(session)
  const desktop = resolveDesktop(ownedDesktops(await send("/v1/remote-devices", headers)), args[0].trim())
  if (!desktop.canRename) throw new CliError("forbidden", "You can’t rename this computer in OpenWork.")
  if (!await io.confirm(`Rename ${JSON.stringify(desktop.name)} (${desktop.id}) to ${JSON.stringify(label)} only in OpenWork?`)) throw new CliError("aborted", "Rename cancelled.")
  const result = field(await send(`/v1/remote-devices/${desktop.id}`, headers, { method: "PATCH", body: { label } }), "device")
  if (field(result, "label") !== label || field(result, "id") !== desktop.id) throw new CliError("invalid_response", "Check the new name in Settings → Devices.")
  io.out(`Renamed to ${label} in OpenWork.`)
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
  const sourceName = optionalText(result, "sourceName")
  const source = sourceName && validLabel.test(sourceName) ? `${JSON.stringify(sourceName)} (${sourceId})` : sourceId
  if (sourceId) io.out(`Chats from ${source} can also run native commands without the terminal access code. The chat owner can allow commands without a prompt.`)
  else io.out("Interactive terminal only. To run chat commands, pair again with --from and the name of your desktop.")
  const duration = field(result, "renewWhileRunning") === true ? "while this command runs" : "for up to 8 hours on this older server"
  if (!await io.confirm(`Share ${JSON.stringify(label)} with this owner ${duration}? Press Ctrl+C to stop.`)) {
    throw new CliError("aborted", "Terminal sharing was not started.")
  }
  return shareTerminal(io, label, spawn, async (body, signal) => {
    const response = await send(`${path}/machine`, { authorization: `Machine ${token}`, "X-OpenWork-Native-Jobs": "2" }, { method: "POST", body, signal })
    if (optionalText(response, "computerId") !== computerId) throw new CliError("wrong_device", "Unexpected terminal computer.")
    return response
  }, sourceId, dependencies.runTerminalHost)
}
