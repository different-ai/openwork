import { createHash, randomBytes } from "node:crypto"
import { existsSync } from "node:fs"
import { hostname } from "node:os"
import { join } from "node:path"
import { api, ApiError } from "../api.ts"
import { DEFAULT_API_URL } from "../config.ts"
import { oneArg, type Context } from "../context.ts"
import { CliError } from "../io.ts"
import { field, items, requiredText, strings } from "../json.ts"
import { emit } from "../output.ts"
import { endpoint, machineTransport, sandboxRuntime, serve } from "../terminal/enrolled.ts"
import { clearState, connected, readState, saveState, service, stateDir } from "../terminal/host-service.ts"
import { terminalTransport } from "../terminal/register.ts"
import { enroll } from "./enroll.ts"
import { sharingSession } from "./join.ts"

const bad = /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/u
const valid = (s: string) => s.length > 0 && s.length <= 80 && !bad.test(s)

export function enrollmentOptions({ flags, args, io, json }: Context) {
  const name = (flags.name ?? hostname()).trim()
  const sources = (flags.computerSources ?? []).map(s => s.trim())
  if (!io.interactive || json || args.length || flags.force || flags.dryRun || !valid(name) ||
      sources.some(s => !valid(s)) || new Set(sources).size !== sources.length ||
      (sources.includes("all") && sources.length > 1) || (flags.pairingCode && (flags.name || flags.temporary || flags.sandbox || sources.length))) {
    throw new CliError("usage", "Enroll from a terminal. Repeat --allow for named computers and cloud, or use --allow all alone. Use --pairing-code separately.")
  }
  return { name, sources, sandbox: !!flags.sandbox, temporary: !!flags.temporary }
}

export async function enrollComputer(context: Context) {
  const { io, flags } = context
  const { name, sources, sandbox, temporary } = enrollmentOptions(context)
  if (flags.pairingCode) return enroll(context)
  const { baseUrl } = terminalTransport(io, flags.baseUrl ?? io.env.OPENWORK_API_URL ?? DEFAULT_API_URL)
  const dir = stateDir(io.homeDir)
  if (existsSync(join(dir, "host.json"))) {
    throw new CliError("already_enrolled", "This computer is already enrolled. Check `openwork computers status` or change access with `computers allow` and `computers revoke`.")
  }
  if (sandbox || sources.includes("cloud") || sources.includes("all")) await sandboxRuntime()
  const proof = randomBytes(32).toString("hex")
  const challenge = createHash("sha256").update(proof).digest("hex")
  const web = baseUrl === DEFAULT_API_URL ? "https://app.openworklabs.com" : io.env.OPENWORK_WEB_URL ?? baseUrl
  const url = new URL("/device", terminalTransport(io, web).baseUrl)
  url.searchParams.set("enroll", challenge)
  url.searchParams.set("name", name)
  url.searchParams.set("platform", process.platform)
  if (temporary) url.searchParams.set("temporary", "1")
  if (sandbox) url.searchParams.set("sandbox", "1")
  for (const id of sources) url.searchParams.append("allow", id)
  io.out(`Approve ${JSON.stringify(name)} in your browser. Match code ${challenge.slice(0, 8).toUpperCase()}:\n\n${url.href}\n\nWaiting for approval (5 minutes)…`)
  const client = machineTransport(io, baseUrl, proof)
  const deadline = Date.now() + 300_000
  let approved: unknown
  while (Date.now() < deadline) {
    try {
      approved = await client.refresh()
      break
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 401)) throw error
      await io.sleep(3000)
    }
  }
  if (!approved) throw new CliError("expired", "Approval expired. Run enrollment again.")
  if (field(approved, "pending") !== true || field(approved, "label") !== name || field(approved, "platform") !== process.platform || field(approved, "temporary") !== temporary || field(approved, "sandbox") !== sandbox) {
    throw new CliError("invalid_approval", "The approval did not match this request.")
  }
  const allowed = strings(approved, "sources")
  if (sandbox || allowed.includes("cloud") || allowed.includes("all")) await sandboxRuntime()
  const names = strings(approved, "names")
  const description = allowed.map((id, i) => id === "all" ? "All current and future personal computers and Cloud chats" :
    id === "cloud" ? "Cloud chats (sandbox only)" : `${JSON.stringify(names[i])} (${id})`)
  const startup = process.platform === "win32" ? "Installing the startup task requires administrator access. Commands run as your current user." : "Installing the boot service requires sudo. Commands run as your current user."
  io.out(`Owner: ${JSON.stringify(requiredText(approved, "owner"))}\nAllowed: ${description.join(", ")}\n${temporary ? "Until you stop this command." : startup}`)
  if (!sandbox && allowed.some(id => id !== "cloud")) io.out("Desktop chats can run native commands, read and change files, and access the network as this local user.")
  if (!await io.confirm("Do you recognize this account and approve these permissions?")) throw new CliError("cancelled", "Enrollment cancelled.")
  const id = requiredText(await client.refresh(true), "computerId")
  if (temporary) {
    const controller = new AbortController()
    const stop = () => controller.abort()
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(signal, stop)
    try {
      await serve(io, { id, proof, baseUrl }, controller.signal, () => io.out(`Connected ${name}. Press Ctrl+C to disconnect.`))
    } finally {
      for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.off(signal, stop)
      await client.release().catch(() => undefined)
    }
    return
  }
  let saved = false
  try {
    saveState(io.homeDir, baseUrl, id, proof)
    saved = true
    service(true)
  } catch (error) {
    await client.release().catch(() => undefined)
    if (saved) clearState(io.homeDir)
    throw error
  }
  for (let attempt = 0; attempt < 45; attempt++) {
    if (connected(io.homeDir, id)) {
      io.out(`Enrolled ${name}. The background service is connected. You can close this terminal.`)
      return
    }
    await io.sleep(1000)
  }
  throw new CliError("not_ready", "Registered, but the background service hasn't connected. Check `openwork computers status`.")
}

function unique(rows: unknown[], name: string) {
  const matches = rows.filter(row => field(row, "id") === name || requiredText(row, "label").toLowerCase() === name.toLowerCase())
  if (matches.length !== 1) throw new CliError("unknown_computer", "Use a unique computer name or ID from `openwork computers list`.")
  return requiredText(matches[0], "id")
}

export async function manageComputer(context: Context, action: "allow" | "revoke" | "unenroll" | "status") {
  const { io, flags, args, json } = context
  if (flags.dryRun || flags.agent || flags.team || (action === "status" && args.length)) throw new CliError("usage", "Check the options for this command.")
  if ((action === "status" || action === "unenroll") && !args.length) {
    const dir = stateDir(io.homeDir)
    if (!existsSync(join(dir, "host.json"))) return emit(io, json, { enrolled: false }, "This computer is not enrolled.")
    const host = readState(io.homeDir)
    const client = machineTransport(io, host.baseUrl, host.proof)
    if (action === "status") {
      const result = await client.inspect().catch(error => {
        if (error instanceof ApiError && error.status === 401) return null
        throw error
      })
      if (!result) return emit(io, json, { enrolled: false }, "Registration inactive. Run `openwork computers unenroll` to remove the local service.")
      const running = connected(io.homeDir, host.id)
      const except = strings(result, "except")
      return emit(io, json, { enrolled: true, running, registration: result }, `${requiredText(result, "label")}: ${running ? "running" : "waiting for service"}\nAllowed: ${strings(result, "sources").join(", ") || "none"}${except.length ? ` except ${except.join(", ")}` : ""}`)
    }
    if (!flags.force && !await io.confirm("Unenroll this computer and stop sharing?")) return
    await client.release().catch(error => { if (!(error instanceof ApiError && error.status === 401)) throw error })
    service(false)
    clearState(io.homeDir)
    return emit(io, json, { enrolled: false }, "Unenrolled this computer.")
  }
  const name = oneArg(context, `computers ${action} <computer>`)
  const session = await sharingSession(context)
  const options = await api(io, session, "GET", `${endpoint}/registrations`)
  const deviceId = unique(items(options, "computers"), name)
  const from = flags.from?.trim()
  if (action !== "unenroll" && !from) throw new CliError("usage", "Choose --from <computer|cloud|all>.")
  const source = from && from !== "all" && from !== "cloud" ? unique(items(options, "devices"), from) : from
  if (action === "allow" && source !== "cloud" && !field(items(options, "computers").find(row => field(row, "id") === deviceId), "sandbox")) {
    io.out("Desktop chats will be able to run native commands as the local user, including reading and changing files.")
  }
  if (!flags.force && !await io.confirm(`${action} ${JSON.stringify(name)}${from ? ` for ${JSON.stringify(from)}` : ""}?`)) return
  const result = await api(io, session, "POST", `${endpoint}/manage`, { deviceId, action, source })
  emit(io, json, result, `Updated enrollment for ${name}.`)
}
