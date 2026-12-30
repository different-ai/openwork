import { api, ApiError } from "../api.ts"
import type { Session } from "../config.ts"
import { confirmDestructive, dryRun, noArgs, oneArg, openSession, withRecentSignIn, type Context } from "../context.ts"
import { parseComputers, parseOrgDetails, type CloudComputer, type Computer, type Computers } from "../den.ts"
import { audienceFromFlags, describeAudience, membersByIdOrEmail, teamByIdOrName, type Audience } from "../directory.ts"
import { CliError } from "../io.ts"
import { count, field, items, optionalText, text } from "../json.ts"
import { emit, table } from "../output.ts"
import { mineOrAnyAgent } from "./agents.ts"

const COMPUTERS = "/v1/org/computers"

async function computers(context: Context, session: Session): Promise<Computers> {
  return parseComputers(await api(context.io, session, "GET", COMPUTERS))
}

/** Every computer the organization knows: people's desktops and virtual machines, then the cloud computers OpenWork runs for them. */
export async function list(context: Context): Promise<void> {
  noArgs(context)
  const session = await openSession(context)
  const found = await computers(context, session).catch(async error => {
    if (!(error instanceof ApiError) || ![403, 404].includes(error.status) || session.auth.kind === "apiKey") throw error
    const data = await api(context.io, session, "GET", "/v1/computer-terminals/registrations").catch(() => null)
    if (!field(data, "enabled")) throw error
    const devices = items(data, "devices")
    const hosts = items(data, "computers")
    const rows = [...devices.map(d => [text(d, "id"), text(d, "label"), "desktop"]),
      ...hosts.map(d => [text(d, "id"), text(d, "label"), "enrolled"])]
    emit(context.io, context.json, { devices, computers: hosts }, rows.length ? table(["ID", "NAME", "KIND"], rows) : "No personal computers yet.")
    return null
  })
  if (!found) return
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
  if (context.flags.name !== undefined) return createShared(context, context.flags.name, size)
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

const SHARED = `${COMPUTERS}/shared`
const SHARED_NAME = /^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/

type SharedComputer = { id: string; name: string; status: string; grants: number; teamGrants: number; size?: string | null }
type SharedGrant = { memberId: string; kind: string; name: string | null; email: string | null; agentId: string | null; grantedAt: string | null }
type SharedTeamGrant = { teamId: string; name: string; members: number; grantedAt: string | null }
type Grantee = { body: { memberId: string } | { agentId: string }; label: string }

function parseShared(value: unknown): SharedComputer {
  return {
    id: text(value, "id"),
    name: text(value, "name"),
    status: text(value, "status"),
    grants: count(value, "grants"),
    teamGrants: field(value, "teamGrants") === undefined ? 0 : count(value, "teamGrants"),
    ...(field(value, "size") === undefined ? {} : { size: optionalText(value, "size") }),
  }
}

function parseGrant(value: unknown): SharedGrant {
  return {
    memberId: text(value, "memberId"),
    kind: text(value, "kind"),
    name: optionalText(value, "name"),
    email: optionalText(value, "email"),
    agentId: optionalText(value, "agentId"),
    grantedAt: optionalText(value, "grantedAt"),
  }
}

function parseTeamGrant(value: unknown): SharedTeamGrant {
  return {
    teamId: text(value, "teamId"),
    name: text(value, "name"),
    members: count(value, "members"),
    grantedAt: optionalText(value, "grantedAt"),
  }
}

function grantLabel(grant: SharedGrant): string {
  return grant.kind === "agent" ? `the agent ${grant.name ?? grant.agentId ?? grant.memberId}` : grant.email ?? grant.name ?? grant.memberId
}

async function createShared(context: Context, given: string, size: string | undefined): Promise<void> {
  const name = given.trim()
  if (context.flags.everyone || context.flags.teams !== undefined || context.flags.members !== undefined) {
    throw new CliError("usage", "A shared computer belongs to the organization, not to a person. Leave out --everyone, --teams and --members, then grant it with `openwork computers grant`.")
  }
  if (!SHARED_NAME.test(name)) throw new CliError("usage", "--name must be lowercase letters, digits and hyphens, up to 48 characters, and must start and end with a letter or a digit.")
  const body = { name, ...(size ? { size } : {}) }
  let session = await openSession(context)
  const wantedTeam = context.flags.team?.trim()
  if (wantedTeam === "") throw new CliError("usage", "--team needs a team id or name.")
  const team = wantedTeam === undefined ? null : teamByIdOrName(parseOrgDetails(await api(context.io, session, "GET", "/v1/org")), wantedTeam)
  if (team && context.flags.dryRun) {
    emit(context.io, context.json, {
      dryRun: true,
      requests: [{ method: "POST", path: SHARED, body }, { method: "POST", path: `${SHARED}/<computer-id>/team-grants`, body: { teamId: team.id } }],
    }, `Would create the shared computer ${name} and grant it to the team ${team.name}.`)
    return
  }
  if (dryRun(context, "POST", SHARED, body)) return
  const answer = await withRecentSignIn(context, session, (current) => {
    session = current
    return api(context.io, current, "POST", SHARED, body)
  })
  const stored = parseShared(field(answer, "computer"))
  const created = text(answer, "result") === "created"
  const kept = !created && size !== undefined && stored.size !== undefined && (stored.size ?? null) !== size
  const teamAnswer = team
    ? await api(context.io, session, "POST", `${SHARED}/${encodeURIComponent(stored.id)}/team-grants`, { teamId: team.id })
    : null
  const computer = teamAnswer ? parseShared(field(teamAnswer, "computer")) : stored
  const teamChanged = teamAnswer !== null && text(teamAnswer, "result") === "granted"
  emit(context.io, context.json, { created, computer, ...(teamAnswer ? { teamGrant: parseTeamGrant(field(teamAnswer, "grant")), teamChanged } : {}) }, [
    created
      ? `Created the shared computer ${computer.name}. It is not started, and nobody can open a shared computer yet.`
      : `A shared computer named ${computer.name} already exists. Nothing changed.`,
    ...(kept ? ["It has another size, which was not changed."] : []),
    ...(team ? [teamChanged ? `Granted it to the team ${team.name}.` : `It was already granted to the team ${team.name}.`] : [`Grant it with \`openwork computers grant ${computer.name} <email>\`.`]),
  ].join("\n"))
}

async function sharedComputers(context: Context, session: Session): Promise<SharedComputer[]> {
  return items(await api(context.io, session, "GET", SHARED), "computers").map(parseShared)
}

function sharedByIdOrName(found: SharedComputer[], wanted: string): SharedComputer {
  const computer = found.find((entry) => entry.id === wanted) ?? found.find((entry) => entry.name === wanted.toLowerCase())
  if (computer) return computer
  throw new CliError("unknown_computer", `No shared computer with the id or name "${wanted}". A member's own computer can never be granted. Run \`openwork computers grants\` to see the shared ones.`)
}

function computerAndTarget(context: Context): { wanted: string; email: string | null; agent: string | null; team: string | null } {
  const agent = context.flags.agent?.trim()
  const team = context.flags.team?.trim()
  const [wanted, email, ...rest] = context.args
  const named = [agent, team].filter((entry) => entry !== undefined)
  if (!wanted || rest.length || named.length > 1 || named[0] === "" || (named.length ? email !== undefined : !email)) {
    throw new CliError("usage", "Expected a shared computer and one of: a member's email, --agent <id-or-name> or --team <id-or-name>.")
  }
  return { wanted, email: email ?? null, agent: agent ?? null, team: team ?? null }
}

export async function grant(context: Context): Promise<void> {
  const { wanted, email, agent, team } = computerAndTarget(context)
  const session = await openSession(context)
  const computer = sharedByIdOrName(await sharedComputers(context, session), wanted)
  if (team !== null) {
    const found = teamByIdOrName(parseOrgDetails(await api(context.io, session, "GET", "/v1/org")), team)
    const teamPath = `${SHARED}/${encodeURIComponent(computer.id)}/team-grants`
    if (dryRun(context, "POST", teamPath, { teamId: found.id })) return
    const teamAnswer = await withRecentSignIn(context, session, (current) => api(context.io, current, "POST", teamPath, { teamId: found.id }))
    const granted = text(teamAnswer, "result") === "granted"
    emit(context.io, context.json, { computer: parseShared(field(teamAnswer, "computer")), grant: parseTeamGrant(field(teamAnswer, "grant")), changed: granted },
      granted
        ? `Granted ${computer.name} to the team ${found.name}. Whoever is in the team is covered, for as long as they are in it. Nobody can open a shared computer yet; the grant is recorded for when they can.`
        : `${computer.name} was already granted to the team ${found.name}. Nothing changed.`)
    return
  }
  const grantee = await granteeOf(context, session, email, agent)
  const path = `${SHARED}/${encodeURIComponent(computer.id)}/grants`
  if (dryRun(context, "POST", path, grantee.body)) return
  const answer = await withRecentSignIn(context, session, (current) => api(context.io, current, "POST", path, grantee.body))
  const changed = text(answer, "result") === "granted"
  emit(context.io, context.json, { computer: parseShared(field(answer, "computer")), grant: parseGrant(field(answer, "grant")), changed },
    changed
      ? `Granted ${computer.name} to ${grantee.label}. Nobody can open a shared computer yet; the grant is recorded for when they can.`
      : `${computer.name} was already granted to ${grantee.label}. Nothing changed.`)
}

async function granteeOf(context: Context, session: Session, email: string | null, agent: string | null): Promise<Grantee> {
  if (agent !== null) {
    const found = await mineOrAnyAgent(context, session, agent)
    return { body: { agentId: found.id }, label: `the agent ${found.name}` }
  }
  const details = parseOrgDetails(await api(context.io, session, "GET", "/v1/org"))
  const [member] = membersByIdOrEmail(details, [email ?? ""])
  if (!member) throw new CliError("unknown_member", `Not a member of this organization: ${email}. Run \`openwork members list\`.`)
  return { body: { memberId: member.id }, label: member.email }
}

async function sharedGrants(context: Context, session: Session, computer: SharedComputer): Promise<SharedGrant[]> {
  return items(await api(context.io, session, "GET", `${SHARED}/${encodeURIComponent(computer.id)}/grants`), "grants").map(parseGrant)
}

function grantOf(found: SharedGrant[], email: string | null, agent: string | null): SharedGrant | undefined {
  if (agent === null) {
    const lower = (email ?? "").toLowerCase()
    return found.find((entry) => entry.kind === "member" && (entry.memberId === email || entry.email?.toLowerCase() === lower))
  }
  const agents = found.filter((entry) => entry.kind === "agent")
  const byId = agents.filter((entry) => entry.agentId === agent)
  const matches = byId.length ? byId : agents.filter((entry) => entry.name?.toLowerCase() === agent.toLowerCase())
  if (matches.length > 1) throw new CliError("ambiguous_agent", `${matches.length} granted agents are named "${agent}". Use the agent id from \`openwork computers grants\`.`)
  return matches[0]
}

export async function revoke(context: Context): Promise<void> {
  const { wanted, email, agent, team } = computerAndTarget(context)
  const session = await openSession(context)
  const computer = sharedByIdOrName(await sharedComputers(context, session), wanted)
  if (team !== null) return revokeTeam(context, session, computer, team)
  const found = grantOf(await sharedGrants(context, session, computer), email, agent)
  if (!found) {
    emit(context.io, context.json, { id: computer.id, name: computer.name, revoked: true, changed: false },
      `${computer.name} is not granted to ${agent === null ? email : `the agent ${agent}`}. Nothing changed.`)
    return
  }
  const path = `${SHARED}/${encodeURIComponent(computer.id)}/grants/${encodeURIComponent(found.memberId)}`
  if (dryRun(context, "DELETE", path)) return
  await confirmDestructive(context, `Revoke ${computer.name} from ${grantLabel(found)}?`)
  const answer = await withRecentSignIn(context, session, (current) => api(context.io, current, "DELETE", path))
  const changed = text(answer, "result") === "revoked"
  emit(context.io, context.json, { id: computer.id, name: computer.name, memberId: found.memberId, revoked: true, changed },
    changed ? `Revoked ${computer.name} from ${grantLabel(found)}.` : `${computer.name} was no longer granted to ${grantLabel(found)}. Nothing changed.`)
}

async function sharedTeamGrants(context: Context, session: Session, computer: SharedComputer): Promise<SharedTeamGrant[]> {
  const answer = await api(context.io, session, "GET", `${SHARED}/${encodeURIComponent(computer.id)}/grants`)
  return field(answer, "teams") === undefined ? [] : items(answer, "teams").map(parseTeamGrant)
}

async function revokeTeam(context: Context, session: Session, computer: SharedComputer, wanted: string): Promise<void> {
  const granted = await sharedTeamGrants(context, session, computer)
  const byId = granted.filter((entry) => entry.teamId === wanted)
  const matches = byId.length ? byId : granted.filter((entry) => entry.name.toLowerCase() === wanted.toLowerCase())
  if (matches.length > 1) throw new CliError("ambiguous_team", `${matches.length} granted teams are named "${wanted}". Use the team id from \`openwork computers grants ${computer.name}\`.`)
  const [found] = matches
  if (!found) {
    emit(context.io, context.json, { id: computer.id, name: computer.name, revoked: true, changed: false },
      `${computer.name} is not granted to the team ${wanted}. Nothing changed.`)
    return
  }
  const path = `${SHARED}/${encodeURIComponent(computer.id)}/team-grants/${encodeURIComponent(found.teamId)}`
  if (dryRun(context, "DELETE", path)) return
  await confirmDestructive(context, `Revoke ${computer.name} from the team ${found.name}?`)
  const answer = await withRecentSignIn(context, session, (current) => api(context.io, current, "DELETE", path))
  const changed = text(answer, "result") === "revoked"
  emit(context.io, context.json, { id: computer.id, name: computer.name, teamId: found.teamId, revoked: true, changed },
    changed
      ? `Revoked ${computer.name} from the team ${found.name}. Someone granted it directly keeps that grant.`
      : `${computer.name} was no longer granted to the team ${found.name}. Nothing changed.`)
}

export async function grants(context: Context): Promise<void> {
  const [wanted, ...rest] = context.args
  if (rest.length) throw new CliError("usage", "Expected at most one shared computer.")
  const session = await openSession(context)
  const found = await sharedComputers(context, session)
  if (!wanted) {
    const sized = found.some((entry) => entry.size !== undefined)
    emit(context.io, context.json, { computers: found }, found.length
      ? table(["ID", "NAME", ...(sized ? ["SIZE"] : []), "STATUS", "GRANTED TO", "TEAMS"], found.map((entry) => [entry.id, entry.name, ...(sized ? [entry.size ?? "default"] : []), entry.status, String(entry.grants), String(entry.teamGrants)]))
      : "No shared computers. Create one with `openwork computers create --name <name>`.")
    return
  }
  const computer = sharedByIdOrName(found, wanted)
  const answer = await api(context.io, session, "GET", `${SHARED}/${encodeURIComponent(computer.id)}/grants`)
  const granted = items(answer, "grants").map(parseGrant)
  const teams = field(answer, "teams") === undefined ? [] : items(answer, "teams").map(parseTeamGrant)
  emit(context.io, context.json, { computer, grants: granted, teams }, granted.length || teams.length
    ? table(["GRANTED TO", "KIND", "ID", "SINCE"], [
      ...teams.map((entry) => [`${entry.name} (${entry.members} ${entry.members === 1 ? "member" : "members"})`, "team", entry.teamId, entry.grantedAt]),
      ...granted.map((entry) => [entry.email ?? entry.name ?? entry.memberId, entry.kind, entry.agentId ?? entry.memberId, entry.grantedAt]),
    ])
    : `${computer.name} is granted to nobody. Grant it with \`openwork computers grant ${computer.name} <email>\` or \`--team <id-or-name>\`.`)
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
