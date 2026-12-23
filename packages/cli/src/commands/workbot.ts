import { api } from "../api.ts"
import { noArgs, openSession, splitList, withRecentSignIn, type Context } from "../context.ts"
import { CliError } from "../io.ts"
import { field, requiredText } from "../json.ts"
import { emit, table } from "../output.ts"

const SETTINGS = "/v1/org/workbot-settings"
const TEAMS = `${SETTINGS}/teams`

type Team = { id: string; name: string; settings: unknown }

function readTeams(view: unknown): Team[] {
  const teams = field(view, "teams")
  if (!Array.isArray(teams)) throw new CliError("unexpected_response", "The API's answer is missing the Workbot teams.")
  return teams.map((settings) => ({ id: requiredText(settings, "teamId"), name: requiredText(settings, "teamName"), settings }))
}

function requiredBoolean(settings: unknown, key: string): boolean {
  const value = field(settings, key)
  if (typeof value !== "boolean") throw new CliError("unexpected_response", `The API's Workbot settings are missing "${key}".`)
  return value
}

function teamByIdOrName(teams: Team[], wanted: string): Team {
  const byId = teams.find((team) => team.id === wanted)
  if (byId) return byId
  const named = teams.filter((team) => team.name.toLowerCase() === wanted.toLowerCase())
  if (named.length === 1 && named[0]) return named[0]
  throw new CliError(named.length ? "ambiguous_team" : "unknown_team", named.length
    ? `${named.length} teams are named "${wanted}". Use the ID from \`openwork workbot list\`.`
    : `No team with the ID or name "${wanted}". Run \`openwork workbot list\`.`)
}

function onOff(enabled: boolean): string {
  return enabled ? "On" : "Off"
}

export async function list(context: Context): Promise<void> {
  noArgs(context)
  const session = await openSession(context)
  const view = await api(context.io, session, "GET", TEAMS)
  const baseline = requiredBoolean(field(view, "organization"), "enabled")
  const rows = readTeams(view).map(({ id, name, settings }) => {
    const enabled = field(settings, "enabled")
    const inherit = requiredBoolean(enabled, "inherit")
    return [name, id, onOff(inherit ? baseline : requiredBoolean(enabled, "value")), inherit ? "Inherits organization" : "Team override"]
  })
  emit(context.io, context.json, view, [
    `Workbot — organization baseline: ${onOff(baseline)}`,
    ...(rows.length ? [table(["TEAM", "ID", "WORKBOT", "SETTING"], rows), "Members whose teams disagree use the organization baseline."] : []),
  ].join("\n"))
}

async function setEnabled(context: Context, enabled: boolean): Promise<void> {
  noArgs(context)
  const { everyone, teams } = context.flags
  const wanted = splitList(teams)
  if (everyone ? teams !== undefined : wanted.length === 0) {
    throw new CliError("usage", "Choose exactly one audience: --everyone or --teams <ids-or-names>.")
  }

  let session = await openSession(context)
  const targets = everyone ? [] : await api(context.io, session, "GET", TEAMS).then((view) => {
    const available = readTeams(view)
    return [...new Map(wanted.map((entry) => {
      const team = teamByIdOrName(available, entry)
      return [team.id, team] as const
    })).values()]
  })
  const requests = everyone
    ? [{ method: "PUT", path: `${SETTINGS}/everyone`, body: { enabled } }]
    : targets.map(({ id }) => ({ method: "PUT", path: `${TEAMS}/${encodeURIComponent(id)}`, body: { enabled: { inherit: false, value: enabled } } }))
  const scope = everyone ? "the organization baseline" : targets.map(({ name }) => name).join(", ")
  const note = everyone ? " Existing team overrides are unchanged." : " The organization baseline is unchanged."

  if (context.flags.dryRun) {
    emit(context.io, context.json, { dryRun: true, requests }, `Would turn Workbot ${onOff(enabled).toLowerCase()} for ${scope}.${note}`)
    return
  }

  let settings: unknown
  for (const { method, path, body } of requests) {
    settings = await withRecentSignIn(context, session, (fresh) => {
      session = fresh
      return api(context.io, fresh, method, path, body)
    })
  }
  emit(context.io, context.json, settings, `Workbot: ${onOff(enabled)} for ${scope}.${note}`)
}

export function enable(context: Context): Promise<void> {
  return setEnabled(context, true)
}

export function disable(context: Context): Promise<void> {
  return setEnabled(context, false)
}
