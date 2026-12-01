import { splitList, type Context } from "./context.ts"
import type { Member, OrgDetails, Team } from "./den.ts"
import { CliError } from "./io.ts"

export function teamByIdOrName(details: OrgDetails, wanted: string): Team {
  const byId = details.teams.find((team) => team.id === wanted)
  if (byId) return byId
  const named = details.teams.filter((team) => team.name.toLowerCase() === wanted.toLowerCase())
  if (named.length === 1 && named[0]) return named[0]
  throw new CliError(named.length ? "ambiguous_team" : "unknown_team", named.length
    ? `${named.length} teams are named "${wanted}". Use the id from \`openwork teams list\`.`
    : `No team with the id or name "${wanted}". Run \`openwork teams list\`.`)
}

export function membersByIdOrEmail(details: OrgDetails, wanted: string[]): Member[] {
  const found = wanted.map((entry) => details.members.find((member) => member.id === entry || member.email.toLowerCase() === entry.toLowerCase()))
  const unknown = wanted.filter((_, index) => !found[index])
  if (unknown.length) throw new CliError("unknown_member", `Not members of this organization: ${unknown.join(", ")}. Run \`openwork members list\`.`)
  return found.filter((member) => member !== undefined)
}

/** Who a change is for: the whole organization, or the teams and people named. */
export type Audience = { everyone: boolean; teams: Team[]; members: Member[] }

export const AUDIENCE_USAGE = "--everyone | --teams <ids-or-names> | --members <emails>"

/** Reads --everyone, --teams and --members. The command stops when none is given, so a change never reaches more people than was asked for. */
export function audienceFromFlags(context: Context, details: OrgDetails): Audience {
  const teams = splitList(context.flags.teams).map((wanted) => teamByIdOrName(details, wanted))
  const members = membersByIdOrEmail(details, splitList(context.flags.members))
  if (context.flags.everyone && (teams.length || members.length)) {
    throw new CliError("usage", "Pass --everyone, or --teams and --members, not both.")
  }
  if (!context.flags.everyone && !teams.length && !members.length) {
    throw new CliError("usage", "Say who this is for: --everyone, --teams <ids-or-names> or --members <emails>.")
  }
  return { everyone: context.flags.everyone, teams, members }
}

export function describeAudience(audience: Audience): string {
  if (audience.everyone) return "everyone"
  return [...audience.teams.map((team) => `team ${team.name}`), ...audience.members.map((member) => member.email)].join(", ")
}

/** How an access list reads in a table: "everyone", or the teams and people by name. */
export function describeAccess(details: OrgDetails, access: { everyone: boolean; teamIds: string[]; memberIds: string[] }): string {
  if (access.everyone) return "everyone"
  const teams = access.teamIds.map((id) => details.teams.find((team) => team.id === id)?.name ?? id)
  const members = access.memberIds.map((id) => details.members.find((member) => member.id === id)?.email ?? id)
  return [...teams.map((name) => `team ${name}`), ...members].join(", ") || "nobody"
}
