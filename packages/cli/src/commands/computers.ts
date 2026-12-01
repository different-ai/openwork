import { api } from "../api.ts"
import type { Session } from "../config.ts"
import { confirmDestructive, dryRun, noArgs, oneArg, openSession, withRecentSignIn, type Context } from "../context.ts"
import { parseComputers, type Computer, type Computers } from "../den.ts"
import { CliError } from "../io.ts"
import { emit, table } from "../output.ts"

const COMPUTERS = "/v1/org/computers"

async function computers(context: Context, session: Session): Promise<Computers> {
  return parseComputers(await api(context.io, session, "GET", COMPUTERS))
}

/** Every computer the organization knows: people's desktops and virtual machines, then the cloud computers OpenWork runs for them. */
export async function list(context: Context): Promise<void> {
  noArgs(context)
  const session = await openSession(context)
  const found = await computers(context, session)
  const rows = [
    ...found.devices.map((device) => [device.id, device.label, device.kind, device.owner ?? (device.shared ? "shared" : null), device.availability, device.lastSeenAt]),
    ...found.cloud.map((instance) => [instance.id, instance.name, "cloud", instance.owner, instance.status, instance.lastSeenAt]),
  ]
  emit(context.io, context.json, found, rows.length
    ? [
        table(["ID", "NAME", "KIND", "OWNER", "STATUS", "LAST SEEN"], rows),
        ...(found.total > found.devices.length ? [`Showing ${found.devices.length} of ${found.total} computers.`] : []),
      ].join("\n")
    : "No computers yet. One appears when a member signs in on the desktop app or starts a cloud computer.")
}

function computerById(found: Computers, wanted: string): Computer {
  const computer = found.devices.find((device) => device.id === wanted)
  if (computer) return computer
  throw new CliError("unknown_computer", found.cloud.some((instance) => instance.id === wanted)
    ? `"${wanted}" is a cloud computer OpenWork runs; it has no sign-in to disconnect.`
    : `No computer with the id "${wanted}". Run \`openwork computers list\`.`)
}

/** Stop accepting a member's desktop as their computer, and end its sign-in where OpenWork knows it. Signing in on it again connects it again. */
export async function disconnect(context: Context): Promise<void> {
  const wanted = oneArg(context, "computer id")
  const session = await openSession(context)
  const computer = computerById(await computers(context, session), wanted)
  const path = `${COMPUTERS}/${encodeURIComponent(computer.id)}/disconnect`
  if (dryRun(context, "POST", path)) return
  if (!computer.canDisconnect) throw new CliError("cannot_disconnect", `${computer.label} cannot be disconnected: it is not a signed-in desktop of a current member, or you may not disconnect computers.`)
  await confirmDestructive(context, `Disconnect ${computer.label}${computer.owner ? ` (${computer.owner})` : ""}? It stops taking remote tasks and is signed out.`)
  const answer = await withRecentSignIn(context, session, (current) => api(context.io, current, "POST", path))
  const signedOut = typeof answer === "object" && answer !== null && "signedOut" in answer && answer.signedOut === true
  emit(context.io, context.json, { id: computer.id, label: computer.label, disconnected: true, signedOut }, `Disconnected ${computer.label}.${signedOut ? " The app on it was signed out." : ""}`)
}

/** Take a computer off the list once nothing is connected through it. */
export async function remove(context: Context): Promise<void> {
  const wanted = oneArg(context, "computer id")
  const session = await openSession(context)
  const computer = computerById(await computers(context, session), wanted)
  const path = `${COMPUTERS}/${encodeURIComponent(computer.id)}`
  if (dryRun(context, "DELETE", path)) return
  if (!computer.canRemove) throw new CliError("cannot_remove", `${computer.label} is still connected. Disconnect it first with \`openwork computers disconnect ${computer.id}\`.`)
  await confirmDestructive(context, `Remove ${computer.label}${computer.owner ? ` (${computer.owner})` : ""} from the list?`)
  await withRecentSignIn(context, session, (current) => api(context.io, current, "DELETE", path))
  emit(context.io, context.json, { id: computer.id, label: computer.label, removed: true }, `Removed ${computer.label}.`)
}
