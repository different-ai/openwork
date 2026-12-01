import { api } from "../api.ts"
import type { Session } from "../config.ts"
import { confirmDestructive, dryRun, noArgs, oneArg, openSession, withRecentSignIn, type Context } from "../context.ts"
import { parseComputers, parseOrgDetails, type CloudComputer, type Computer, type Computers } from "../den.ts"
import { audienceFromFlags, describeAudience, type Audience } from "../directory.ts"
import { CliError } from "../io.ts"
import { count, field, items, optionalText, text } from "../json.ts"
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
  const sized = found.cloud.some((instance) => instance.size !== undefined)
  const rows = [
    ...found.devices.map((device) => [device.id, device.label, device.kind, device.owner ?? (device.shared ? "shared" : null), device.availability, ...(sized ? [null] : []), device.lastSeenAt]),
    ...found.cloud.map((instance) => [instance.id, instance.name, "cloud", instance.owner, instance.status, ...(sized ? [instance.size ?? "default"] : []), instance.lastSeenAt]),
  ]
  emit(context.io, context.json, found, rows.length
    ? [
        table(["ID", "NAME", "KIND", "OWNER", "STATUS", ...(sized ? ["SIZE"] : []), "LAST SEEN"], rows),
        ...(found.total > found.devices.length ? [`Showing ${found.devices.length} of ${found.total} computers.`] : []),
      ].join("\n")
    : "No computers yet. One appears when a member signs in on the desktop app or starts a cloud computer.")
}

const SETUP_BATCH = 8
const SIZES = ["small", "medium", "large"]

type SetupResult = { memberId: string; email: string | null; result: string; reason: string | null; computerId: string | null; status: string | null; size?: string | null }

function sizeFromFlags(context: Context): string | undefined {
  const size = context.flags.size?.trim().toLowerCase()
  if (size === undefined) return undefined
  if (!SIZES.includes(size)) throw new CliError("usage", `--size must be one of ${SIZES.join(", ")}. Run \`openwork computers sizes\` to see which ones this deployment has set up.`)
  return size
}

function memberIdsOf(audience: Audience, everyone: string[]): string[] {
  if (audience.everyone) return everyone
  return [...new Set([...audience.teams.flatMap((team) => team.memberIds), ...audience.members.map((member) => member.id)])]
}

function describeSetup(entry: SetupResult): string {
  if (entry.result === "created") return "being set up"
  if (entry.result === "exists") return "already has one"
  if (entry.result === "skipped") return "skipped: no OpenWork Web"
  if (entry.result === "not_joined") return "skipped: has not joined yet"
  return "skipped: not a member"
}

/**
 * Creates the cloud computer of each person who has none, so it is ready before
 * they first use it. Each person keeps exactly one, so running it again only
 * reaches the people it missed. It never turns OpenWork Web on for anyone.
 */
export async function create(context: Context): Promise<void> {
  noArgs(context)
  const size = sizeFromFlags(context)
  const session = await openSession(context)
  const details = parseOrgDetails(await api(context.io, session, "GET", "/v1/org"))
  const audience = audienceFromFlags(context, details)
  const memberIds = memberIdsOf(audience, details.members.map((member) => member.id))
  const batches = Array.from({ length: Math.ceil(memberIds.length / SETUP_BATCH) }, (_, index) => memberIds.slice(index * SETUP_BATCH, (index + 1) * SETUP_BATCH))
  const bodyOf = (batch: string[]) => ({ memberIds: batch, ...(size ? { size } : {}) })
  if (context.flags.dryRun) {
    emit(context.io, context.json, { dryRun: true, requests: batches.map((batch) => ({ method: "POST", path: COMPUTERS, body: bodyOf(batch) })) },
      `Would set up a ${size ? `${size} ` : ""}cloud computer for ${describeAudience(audience)} (${memberIds.length} ${memberIds.length === 1 ? "person" : "people"}) where they have none.`)
    return
  }
  let current = session
  const results: SetupResult[] = []
  for (const batch of batches) {
    const answer = await withRecentSignIn(context, current, (fresh) => {
      current = fresh
      return api(context.io, fresh, "POST", COMPUTERS, bodyOf(batch))
    })
    for (const entry of items(answer, "results")) {
      const memberId = text(entry, "memberId")
      results.push({
        memberId,
        email: optionalText(entry, "email") ?? details.members.find((member) => member.id === memberId)?.email ?? null,
        result: text(entry, "result"),
        reason: optionalText(entry, "reason"),
        computerId: optionalText(entry, "computerId"),
        status: optionalText(entry, "status"),
        ...(field(entry, "size") === undefined ? {} : { size: optionalText(entry, "size") }),
      })
    }
  }
  const created = results.filter((entry) => entry.result === "created").length
  const existing = results.filter((entry) => entry.result === "exists").length
  const skipped = results.length - created - existing
  const sized = results.some((entry) => entry.size !== undefined)
  const kept = size ? results.filter((entry) => entry.result === "exists" && (entry.size ?? null) !== size).length : 0
  emit(context.io, context.json, { created, existing, skipped, results }, [
    table(["MEMBER", "COMPUTER", ...(sized ? ["SIZE"] : []), "RESULT"], results.map((entry) => [
      entry.email ?? entry.memberId,
      entry.computerId,
      ...(sized ? [entry.computerId ? entry.size ?? "default" : null] : []),
      describeSetup(entry),
    ])),
    `${created} set up, ${existing} already had one${skipped ? `, ${skipped} skipped` : ""}.`,
    ...(kept ? [`${kept} already had a computer of another size, which was not changed.`] : []),
  ].join("\n"))
}

export async function sizes(context: Context): Promise<void> {
  noArgs(context)
  const session = await openSession(context)
  const found = items(await api(context.io, session, "GET", `${COMPUTERS}/sizes`), "sizes").map((entry) => ({
    size: text(entry, "size"),
    available: field(entry, "available") === true,
    cpu: numberOrNull(field(entry, "cpu")),
    memoryGb: numberOrNull(field(entry, "memoryGb")),
    diskGb: numberOrNull(field(entry, "diskGb")),
  }))
  const amount = (value: number | null, unit: string) => value === null ? null : `${value}${unit}`
  emit(context.io, context.json, { sizes: found }, [
    table(["SIZE", "AVAILABLE", "CPU", "MEMORY", "DISK"], found.map((entry) => [entry.size, entry.available ? "yes" : "no", amount(entry.cpu, ""), amount(entry.memoryGb, " GB"), amount(entry.diskGb, " GB")])),
    found.some((entry) => entry.available)
      ? "Choose one with `openwork computers create --size <size>`. A size marked no has not been set up on this deployment."
      : "This deployment has not set up any size. Cloud computers are created with its default.",
  ].join("\n"))
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null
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

async function cloudComputers(context: Context, session: Session): Promise<CloudComputer[]> {
  const found: CloudComputer[] = []
  for (let page = 1; ; page += 1) {
    const body = await api(context.io, session, "GET", `${COMPUTERS}?instanceDestination=cloud&instancePage=${page}`)
    const cloud = parseComputers(body).cloud
    found.push(...cloud)
    if (cloud.length === 0 || found.length >= count(body, "instancesTotal")) return found
  }
}

function cloudComputerByIdNameOrOwner(found: CloudComputer[], wanted: string): CloudComputer {
  const lower = wanted.toLowerCase()
  const byId = found.filter((computer) => computer.id === wanted)
  const byName = byId.length ? byId : found.filter((computer) => computer.name.toLowerCase() === lower)
  const matches = byName.length ? byName : found.filter((computer) => computer.owner?.toLowerCase() === lower)
  if (matches.length === 1 && matches[0]) return matches[0]
  throw new CliError(matches.length ? "ambiguous_computer" : "unknown_computer", matches.length
    ? `${matches.length} cloud computers match "${wanted}". Use the id from \`openwork computers list\`, or the owner's email.`
    : `No cloud computer with the id, name or owner "${wanted}". Run \`openwork computers list\`.`)
}

export async function stop(context: Context): Promise<void> {
  const wanted = oneArg(context, "cloud computer id, name or owner's email")
  const session = await openSession(context)
  const computer = cloudComputerByIdNameOrOwner(await cloudComputers(context, session), wanted)
  const path = `${COMPUTERS}/instances/${encodeURIComponent(computer.id)}/stop`
  if (dryRun(context, "POST", path)) return
  const label = computer.owner ? `${computer.name} (${computer.owner})` : computer.name
  if (computer.status !== "stopped") await confirmDestructive(context, `Stop ${label}? Its files are saved first, and it starts again the next time it is needed.`)
  const answer = await withRecentSignIn(context, session, (current) => api(context.io, current, "POST", path))
  const changed = text(answer, "result") === "stopped"
  emit(context.io, context.json, { id: computer.id, name: computer.name, owner: computer.owner, stopped: true, changed },
    changed ? `Stopped ${label}. It starts again the next time it is needed.` : `${label} was already stopped. Nothing changed.`)
}
