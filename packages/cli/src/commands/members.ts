import { readFileSync } from "node:fs"
import { api, ApiError } from "../api.ts"
import type { Session } from "../config.ts"
import { confirmDestructive, dryRun, noArgs, oneArg, openSession, splitList, withRecentSignIn, type Context } from "../context.ts"
import { parseOrgDetails, parseTeamId, type Member, type OrgDetails, type Team } from "../den.ts"
import { teamByIdOrName } from "../directory.ts"
import { CliError } from "../io.ts"
import { emit, table } from "../output.ts"

async function findMemberByIdOrEmail(context: Context, session: Session, wanted: string): Promise<Member> {
  const details = parseOrgDetails(await api(context.io, session, "GET", "/v1/org"))
  const email = wanted.toLowerCase()
  const member = details.members.find((candidate) => candidate.id === wanted || candidate.email.toLowerCase() === email)
  if (!member) throw new CliError("unknown_member", `No member with the id or email "${wanted}". Run \`openwork members list\`.`)
  return member
}

export async function list(context: Context): Promise<void> {
  noArgs(context)
  const session = await openSession(context)
  const { members } = parseOrgDetails(await api(context.io, session, "GET", "/v1/org"))
  emit(context.io, context.json, { members }, table(["ID", "EMAIL", "NAME", "ROLE", "JOINED"],
    members.map((member) => [member.id, member.email, member.name, member.isOwner ? "owner" : member.role, member.joinedAt ? member.joinedAt.slice(0, 10) : "invited"])))
}

export async function setRole(context: Context): Promise<void> {
  const wanted = oneArg(context, "member id or email")
  const role = context.flags.role
  if (!role) throw new CliError("usage", "Pass the new role with --role, for example --role admin.")
  const session = await openSession(context)
  const member = await findMemberByIdOrEmail(context, session, wanted)
  const path = `/v1/members/${encodeURIComponent(member.id)}/role`
  if (dryRun(context, "POST", path, { role })) return
  await withRecentSignIn(context, session, (current) => api(context.io, current, "POST", path, { role }))
  emit(context.io, context.json, { memberId: member.id, email: member.email, role }, `${member.email} is now ${role}.`)
}

export async function remove(context: Context): Promise<void> {
  const wanted = oneArg(context, "member id or email")
  const session = await openSession(context)
  const member = await findMemberByIdOrEmail(context, session, wanted)
  const path = `/v1/members/${encodeURIComponent(member.id)}`
  if (dryRun(context, "DELETE", path)) return
  await confirmDestructive(context, `Remove ${member.email} from the organization?`)
  await withRecentSignIn(context, session, (current) => api(context.io, current, "DELETE", path))
  emit(context.io, context.json, { memberId: member.id, email: member.email, removed: true }, `Removed ${member.email}.`)
}

const MOST_PEOPLE_AT_ONCE = 500
const EMAIL = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/
const ABOUT_ONE_ADDRESS = new Set([400, 409, 422])

type AddStatus = "invited" | "already_member" | "already_invited" | "email_not_sent" | "failed" | "not_attempted"
type AddResult = { email: string; status: AddStatus; message?: string }

function emailsFromFile(path: string): string[] {
  let contents: string
  try {
    contents = readFileSync(path, "utf8")
  } catch {
    throw new CliError("file_not_found", `Could not read ${path}.`)
  }
  const rows = contents.replace(/^﻿/, "").split(/\r?\n/)
    .map((line) => line.split(/[,;\t]/).map((cell) => cell.trim().replace(/^"(.*)"$/, "$1").trim()))
    .filter((row) => row.some((cell) => cell !== ""))
  const emailColumn = rows[0]?.findIndex((cell) => /^e-?mail( address)?$/i.test(cell)) ?? -1
  const column = Math.max(emailColumn, 0)
  return (emailColumn >= 0 ? rows.slice(1) : rows).map((row) => row[column] ?? "").filter((cell) => cell !== "")
}

function countOf(results: AddResult[], status: AddStatus): number {
  return results.filter((result) => result.status === status).length
}

function people(amount: number): string {
  return amount === 1 ? "1 person" : `${amount} people`
}

function findInvitationTeam(details: OrgDetails, wanted: string, createTeam: boolean): Pick<Team, "id" | "name"> | null {
  try {
    return teamByIdOrName(details, wanted)
  } catch (error) {
    if (!(error instanceof CliError) || error.code !== "unknown_team") throw error
    if (!createTeam) throw new CliError(error.code, `${error.message} To create a new team, pass its name with --team and add --create-team.`)
    if (wanted.startsWith("tem_")) throw error
    return null
  }
}

/**
 * Invite many people at once. Someone who is already a member or already has
 * a pending invitation is skipped, so running the same command again only
 * reaches the people it missed.
 */
export async function add(context: Context): Promise<void> {
  const { createTeam } = context.flags
  const wantedTeam = createTeam ? context.flags.team?.trim() : context.flags.team
  if (createTeam && !wantedTeam) throw new CliError("usage", "Pass --team <id-or-name> with --create-team.")
  const typed = context.args.flatMap((arg) => splitList(arg))
  const wanted = [...new Set([...typed, ...(context.flags.file ? emailsFromFile(context.flags.file) : [])].map((email) => email.toLowerCase()))]
  if (!wanted.length) throw new CliError("usage", "Say who to add: email addresses, or --file <csv> with an email column.")
  const invalid = wanted.filter((email) => !EMAIL.test(email))
  if (invalid.length) throw new CliError("invalid_email", `Not email addresses: ${invalid.slice(0, 10).join(", ")}${invalid.length > 10 ? ` and ${invalid.length - 10} more` : ""}. Nobody was invited.`)
  if (wanted.length > MOST_PEOPLE_AT_ONCE) throw new CliError("usage", `That is ${wanted.length} people. Add at most ${MOST_PEOPLE_AT_ONCE} at once.`)
  const role = context.flags.role ?? "member"
  const session = await openSession(context)
  const details = parseOrgDetails(await api(context.io, session, "GET", "/v1/org"))
  let team = wantedTeam ? findInvitationTeam(details, wantedTeam, createTeam) : null
  const members = new Set(details.members.map((member) => member.email.toLowerCase()))
  const pending = new Set(details.invitations.filter((invitation) => invitation.status === "pending").map((invitation) => invitation.email.toLowerCase()))
  const results: AddResult[] = wanted.map((email) => ({ email, status: pending.has(email) ? "already_invited" : members.has(email) ? "already_member" : "not_attempted" }))
  const toInvite = results.filter((result) => result.status === "not_attempted")
  const newTeamName = createTeam && !team && toInvite.length ? wantedTeam : undefined
  if (newTeamName && newTeamName.length > 255) throw new CliError("usage", "Give the new team a name of at most 255 characters.")
  if (newTeamName && (!role.trim() || role.trim().length > 64)) throw new CliError("usage", "Pass a role of 1 to 64 characters with --role.")
  const teamRequest = newTeamName ? { method: "POST", path: "/v1/teams", body: { name: newTeamName, memberIds: [] } } as const : null
  const body = (email: string, teamId?: string) => ({ email, role, ...(teamId ? { teamId } : {}) })
  const destination = `as ${role}${team ? ` in team ${team.name}` : newTeamName ? ` in the new team ${newTeamName}` : ""}`
  if (context.flags.dryRun) {
    emit(context.io, context.json, {
      dryRun: true,
      requests: [
        ...(teamRequest ? [teamRequest] : []),
        ...toInvite.map((result) => ({ method: "POST", path: "/v1/invitations", body: body(result.email, team?.id), ...(newTeamName ? { newTeam: newTeamName } : {}) })),
      ],
      skipped: results.filter((result) => result.status !== "not_attempted"),
    }, `${newTeamName ? `Would create team ${newTeamName}. ` : ""}Would invite ${people(toInvite.length)} ${destination}. ${results.length - toInvite.length} already here or invited.`)
    return
  }
  let current = session
  let teamCreated = false
  if (teamRequest) {
    try {
      const created = await withRecentSignIn(context, current, (fresh) => {
        current = fresh
        return api(context.io, fresh, teamRequest.method, teamRequest.path, teamRequest.body)
      })
      team = { id: parseTeamId(created), name: teamRequest.body.name }
      teamCreated = true
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 409 || error.code !== "team_exists") throw error
      team = teamByIdOrName(parseOrgDetails(await api(context.io, current, "GET", "/v1/org")), teamRequest.body.name)
    }
  }
  for (const result of toInvite) {
    try {
      await withRecentSignIn(context, current, (fresh) => {
        current = fresh
        return api(context.io, fresh, "POST", "/v1/invitations", body(result.email, team?.id))
      })
      result.status = "invited"
    } catch (error) {
      if (error instanceof ApiError && error.status === 502) {
        result.status = "email_not_sent"
        result.message = `Saved, but the email could not be sent. Share the link from \`openwork invitations link ${result.email}\`.`
        continue
      }
      result.status = "failed"
      result.message = error instanceof Error ? error.message : String(error)
      if (!(error instanceof ApiError) || !ABOUT_ONE_ADDRESS.has(error.status)) break
    }
  }
  const invited = countOf(results, "invited")
  const unfinished = results.filter((result) => result.status === "failed" || result.status === "email_not_sent" || result.status === "not_attempted")
  emit(context.io, context.json, {
    invited,
    alreadyMembers: countOf(results, "already_member"),
    alreadyInvited: countOf(results, "already_invited"),
    unfinished: unfinished.length,
    role,
    team: team ? { id: team.id, name: team.name } : null,
    teamCreated,
    results,
  }, [
    ...(teamCreated && team ? [`Created team ${team.name} (${team.id}).`] : []),
    `Invited ${people(invited)} ${destination}.`,
    ...(countOf(results, "already_member") ? [`${people(countOf(results, "already_member"))} already in the organization.`] : []),
    ...(countOf(results, "already_invited") ? [`${people(countOf(results, "already_invited"))} already invited.`] : []),
    ...unfinished.map((result) => `${result.email}: ${result.message ?? "not tried, because an earlier invitation stopped the run"}`),
  ].join("\n"))
  if (unfinished.length) throw new CliError("members_not_added", `${people(unfinished.length)} of ${wanted.length} still to add. Fix the problem above and run the same command again: it skips everyone already invited.`)
}
