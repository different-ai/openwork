import { readFileSync } from "node:fs"
import { api, ApiError } from "../api.ts"
import type { Session } from "../config.ts"
import { confirmDestructive, dryRun, noArgs, oneArg, openSession, twoArgs, withRecentSignIn, type Context } from "../context.ts"
import { parseOrgDetails } from "../den.ts"
import { audienceFromFlags, teamByIdOrName } from "../directory.ts"
import { CliError } from "../io.ts"
import { count, field, items, optionalText, text } from "../json.ts"
import { emit, table } from "../output.ts"

const CONFIGS = "/v1/org/opencode-configs"
const ASSIGNMENTS = "/v1/org/opencode-config-assignments"
const STATUS = "/v1/org/opencode-config-status"
const MAX_BYTES = 256 * 1024
const NAME = /^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/
const REPLACES = "It replaces the command, file edit, outside folder, web search and local skill rules of Agent permissions for the people it is assigned to."

type Target = { body: Record<string, unknown>; label: string }
type Config = { id: string; name: string; version: number; sizeBytes: number; assignments: number; updatedAt: string; runsCode: boolean; redirectsModels: boolean }
type Assignment = { scope: string; teamId: string | null; memberId: string | null; label: string; config: string; assignedAt: string; locked: boolean }
type Outcome = { data: Record<string, unknown>; lines: string[] }

const LOCKED = "Locked: each desktop app checks the file every 30 seconds and puts this version back when it was edited. An edit can be in effect until the next check."

function parseConfig(value: unknown): Config {
  const summary = field(value, "summary")
  return {
    id: text(value, "id"),
    name: text(value, "name"),
    version: count(value, "version"),
    sizeBytes: count(value, "sizeBytes"),
    assignments: count(value, "assignments"),
    updatedAt: text(value, "updatedAt"),
    runsCode: field(summary, "runsCode") === true,
    redirectsModels: field(summary, "redirectsModels") === true,
  }
}

function parseAssignment(value: unknown): Assignment {
  return {
    scope: text(value, "scope"),
    teamId: optionalText(value, "teamId"),
    memberId: optionalText(value, "memberId"),
    label: text(value, "label"),
    config: text(value, "config"),
    assignedAt: text(value, "assignedAt"),
    locked: field(value, "locked") === true,
  }
}

function configName(wanted: string): string {
  if (!NAME.test(wanted)) throw new CliError("usage", `"${wanted}" is not a config name. Use lowercase letters, digits and hyphens, up to 48 characters.`)
  return wanted
}

function documentFrom(path: string): Record<string, unknown> {
  let contents: string
  try {
    contents = readFileSync(path, "utf8")
  } catch {
    throw new CliError("file_not_found", `Could not read ${path}.`)
  }
  if (Buffer.byteLength(contents, "utf8") > MAX_BYTES * 2) throw new CliError("too_large", `${path} is larger than ${MAX_BYTES} bytes.`)
  let parsed: unknown
  try {
    parsed = JSON.parse(contents)
  } catch {
    throw new CliError("invalid_config", `${path} is not valid JSON. Comments and trailing commas are not accepted.`)
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new CliError("invalid_config", `${path} must hold one JSON object.`)
  return Object.fromEntries(Object.entries(parsed))
}

function warnings(config: Config): string[] {
  return [
    ...(config.runsCode ? ["This file adds plugins or MCP servers, which run code on every assigned member's computer."] : []),
    ...(config.redirectsModels ? ["This file adds or changes model providers, so assigned members' prompts can go to the addresses it names."] : []),
  ]
}

function targetsOf(context: Context, session: Session): Promise<Target[]> {
  return api(context.io, session, "GET", "/v1/org").then((answer) => {
    const audience = audienceFromFlags(context, parseOrgDetails(answer))
    if (audience.everyone) return [{ body: { everyone: true }, label: "everyone" }]
    return [
      ...audience.teams.map((team) => ({ body: { teamId: team.id }, label: `team ${team.name}` })),
      ...audience.members.map((member) => ({ body: { memberId: member.id }, label: member.email })),
    ]
  })
}

function lockOf(context: Context): boolean | undefined {
  if (context.flags.lock && context.flags.unlock) throw new CliError("usage", "Pass --lock or --unlock, not both.")
  if (context.flags.lock) return true
  return context.flags.unlock ? false : undefined
}

function label(entry: Assignment): string {
  return entry.locked ? `${entry.label} (locked)` : entry.label
}

export async function publish(context: Context): Promise<void> {
  const [wanted, path] = twoArgs(context, "a config name", "a file")
  const name = configName(wanted)
  const config = documentFrom(path)
  const outcome = await publishFile(context, await openSession(context), name, path, config, false)
  emit(context.io, context.json, outcome.data, outcome.lines.join("\n"))
}

async function publishFile(context: Context, session: Session, name: string, path: string, config: Record<string, unknown>, assigning: boolean): Promise<Outcome> {
  const route = `${CONFIGS}/${encodeURIComponent(name)}`
  if (context.flags.dryRun) {
    return { data: { dryRun: true, request: { method: "PUT", path: route, keys: Object.keys(config) } }, lines: [`Would publish ${path} as ${name} (${Object.keys(config).length} top-level ${Object.keys(config).length === 1 ? "key" : "keys"}). The server checks the file when it is published.`] }
  }
  let answer: unknown
  try {
    answer = await withRecentSignIn(context, session, (current) => api(context.io, current, "PUT", route, { config }))
  } catch (error) {
    if (!(error instanceof ApiError) || error.code !== "invalid_config") throw error
    const issues = items(error.details, "issues").map((issue) => `  ${text(issue, "path") || "(file)"}: ${text(issue, "message")}`)
    throw new CliError("invalid_config", [`${path} was not published:`, ...issues].join("\n"), error.details)
  }
  const result = text(answer, "result")
  const published = parseConfig(field(answer, "config"))
  const reach = published.assignments ? `It reaches assigned members the next time their desktop app checks in.` : assigning ? "" : `Nobody has it yet. Assign it with \`openwork opencode-config assign ${name} --teams <ids-or-names>\`.`
  return {
    data: { result, config: published, changed: result !== "unchanged" },
    lines: result === "unchanged"
      ? [`${name} already holds this file (version ${published.version}). Nothing changed.`]
      : [`${result === "created" ? "Published" : "Updated"} ${name} (version ${published.version}). ${reach}`.trim(), ...warnings(published)],
  }
}

export async function list(context: Context): Promise<void> {
  noArgs(context)
  const session = await openSession(context)
  const answer = await api(context.io, session, "GET", CONFIGS)
  const configs = items(answer, "configs").map(parseConfig)
  const assignments = items(answer, "assignments").map(parseAssignment)
  const assignedTo = (name: string) => assignments.filter((entry) => entry.config === name).map(label).join(", ") || "nobody"
  emit(context.io, context.json, { configs, assignments }, configs.length
    ? table(["NAME", "VERSION", "BYTES", "ASSIGNED TO", "UPDATED"], configs.map((entry) => [entry.name, String(entry.version), String(entry.sizeBytes), assignedTo(entry.name), entry.updatedAt]))
    : "No managed OpenCode configs. Publish one with `openwork opencode-config publish <name> <file>`.")
}

export async function show(context: Context): Promise<void> {
  const name = configName(oneArg(context, "config name"))
  const session = await openSession(context)
  const answer = await api(context.io, session, "GET", `${CONFIGS}/${encodeURIComponent(name)}`)
  const config = parseConfig(field(answer, "config"))
  const assignments = items(answer, "assignments").map(parseAssignment)
  const content = field(answer, "content")
  emit(context.io, context.json, { config, assignments, content }, [
    `${config.name}, version ${config.version}, ${config.sizeBytes} bytes, updated ${config.updatedAt}`,
    `Assigned to: ${assignments.map(label).join(", ") || "nobody"}`,
    ...warnings(config),
    "",
    JSON.stringify(content, null, 2),
  ].join("\n"))
}

export async function assign(context: Context): Promise<void> {
  const name = configName(oneArg(context, "config name"))
  const session = await openSession(context)
  const lock = lockOf(context)
  const outcome = await assignTo(context, session, name, await targetsOf(context, session), lock)
  emit(context.io, context.json, outcome.data, outcome.lines.join("\n"))
}

async function assignTo(context: Context, session: Session, name: string, targets: Target[], lock: boolean | undefined): Promise<Outcome> {
  const bodyFor = (target: Target) => ({ config: name, target: target.body, ...(lock === undefined ? {} : { lock }) })
  if (context.flags.dryRun) {
    return {
      data: { dryRun: true, requests: targets.map((target) => ({ method: "POST", path: ASSIGNMENTS, body: bodyFor(target) })) },
      lines: [`Would assign ${name} to ${targets.map((target) => target.label).join(", ")}${lock ? ", locked" : ""}. ${REPLACES}`],
    }
  }
  const results: Array<{ target: string; result: string; replaced: string | null; locked: boolean }> = []
  let current = session
  for (const target of targets) {
    const answer = await withRecentSignIn(context, current, (fresh) => {
      current = fresh
      return api(context.io, fresh, "POST", ASSIGNMENTS, bodyFor(target))
    })
    results.push({ target: target.label, result: text(answer, "result"), replaced: optionalText(answer, "replaced"), locked: field(field(answer, "assignment"), "locked") === true })
  }
  const changed = results.some((entry) => entry.result !== "exists")
  const reached = results.some((entry) => entry.result === "assigned" || entry.result === "replaced")
  const sentence = (entry: (typeof results)[number]) => {
    if (entry.result === "exists") return `${entry.target} already had ${name}${entry.locked ? ", locked" : ""}. Nothing changed.`
    if (entry.result === "updated") return entry.locked ? `Locked ${name} for ${entry.target}.` : `Unlocked ${name} for ${entry.target}. Local edits are no longer put back.`
    return `Assigned ${name} to ${entry.target}${entry.replaced ? `, replacing ${entry.replaced}` : ""}.`
  }
  return {
    data: { config: name, results, changed },
    lines: [
      ...results.map(sentence),
      ...(reached ? [`${REPLACES} Their desktop apps pick it up the next time they check in; see \`openwork opencode-config status ${name}\`.`] : []),
      ...(changed && results.some((entry) => entry.locked) ? [LOCKED] : []),
    ],
  }
}

function slug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48).replace(/-+$/, "")
}

export async function publishFor(context: Context): Promise<void> {
  const path = oneArg(context, "a file")
  if (!context.flags.team) throw new CliError("usage", "Say which team this is for: --team <id-or-name>.")
  const lock = lockOf(context)
  const config = documentFrom(path)
  const session = await openSession(context)
  const team = teamByIdOrName(parseOrgDetails(await api(context.io, session, "GET", "/v1/org")), context.flags.team)
  const name = configName(context.flags.name ?? slug(team.name))
  const published = await publishFile(context, session, name, path, config, true)
  let assigned: Outcome
  try {
    assigned = await assignTo(context, session, name, [{ body: { teamId: team.id }, label: `team ${team.name}` }], lock)
  } catch (error) {
    if (!(error instanceof ApiError)) throw error
    throw new CliError(error.code, `${published.lines[0]} It was not assigned to team ${team.name}: ${error.message}`, error.details)
  }
  if (context.flags.dryRun) {
    emit(context.io, context.json, { dryRun: true, requests: [field(published.data, "request"), ...items(assigned.data, "requests")] }, [...published.lines, ...assigned.lines].join("\n"))
    return
  }
  emit(context.io, context.json, { ...assigned.data, result: field(published.data, "result"), published: field(published.data, "config"), changed: field(published.data, "changed") === true || field(assigned.data, "changed") === true },
    [...published.lines, ...assigned.lines].join("\n"))
}

export async function unassign(context: Context): Promise<void> {
  noArgs(context)
  const session = await openSession(context)
  const targets = await targetsOf(context, session)
  const path = `${ASSIGNMENTS}/remove`
  if (context.flags.dryRun) {
    emit(context.io, context.json, { dryRun: true, requests: targets.map((target) => ({ method: "POST", path, body: { target: target.body } })) },
      `Would unassign the managed config of ${targets.map((target) => target.label).join(", ")}.`)
    return
  }
  await confirmDestructive(context, `Unassign the managed OpenCode config of ${targets.map((target) => target.label).join(", ")}? People it no longer reaches go back to Agent permissions.`)
  const results: Array<{ target: string; result: string; config: string | null }> = []
  let current = session
  for (const target of targets) {
    const answer = await withRecentSignIn(context, current, (fresh) => {
      current = fresh
      return api(context.io, fresh, "POST", path, { target: target.body })
    })
    results.push({ target: target.label, result: text(answer, "result"), config: optionalText(answer, "config") })
  }
  emit(context.io, context.json, { results, changed: results.some((entry) => entry.result === "unassigned") }, results.map((entry) => entry.result === "unassigned"
    ? `Unassigned ${entry.config} from ${entry.target}.`
    : `${entry.target} had no managed config. Nothing changed.`).join("\n"))
}

export async function status(context: Context): Promise<void> {
  const [wanted, ...rest] = context.args
  if (rest.length) throw new CliError("usage", "Expected at most one config name.")
  const name = wanted === undefined ? null : configName(wanted)
  const session = await openSession(context)
  const team = context.flags.team ? teamByIdOrName(parseOrgDetails(await api(context.io, session, "GET", "/v1/org")), context.flags.team) : null
  const answer = await api(context.io, session, "GET", name ? `${STATUS}?config=${encodeURIComponent(name)}` : STATUS)
  const members = items(answer, "members").filter((entry) => !team || team.memberIds.includes(text(entry, "memberId"))).map((entry) => ({
    memberId: text(entry, "memberId"),
    email: text(entry, "email"),
    config: text(entry, "config"),
    via: text(entry, "via"),
    state: text(entry, "state"),
    version: count(entry, "version"),
    deliveredVersion: typeof field(entry, "deliveredVersion") === "number" ? count(entry, "deliveredVersion") : null,
    deliveredAt: optionalText(entry, "deliveredAt"),
    appliedAt: optionalText(entry, "appliedAt"),
    locked: field(entry, "locked") === true,
    changedLocallyAt: optionalText(entry, "changedLocallyAt"),
    localChanges: typeof field(entry, "localChanges") === "number" ? count(entry, "localChanges") : 0,
  }))
  const locked = members.some((entry) => entry.locked)
  const nobody = team
    ? `Nobody in team ${team.name} has ${name ?? "a managed OpenCode config"}.`
    : name ? `${name} reaches nobody. Assign it with \`openwork opencode-config assign ${name} --teams <ids-or-names>\`.` : "No managed OpenCode config is assigned to anyone."
  emit(context.io, context.json, { members }, members.length
    ? [
        table(
          ["MEMBER", "CONFIG", "VIA", "STATE", "VERSION", "LAST CHECK-IN", ...(locked ? ["LOCKED", "LOCAL EDITS", "LAST EDIT"] : [])],
          members.map((entry) => [entry.email, entry.config, entry.via, entry.state, String(entry.version), entry.appliedAt ?? entry.deliveredAt, ...(locked ? [entry.locked ? "yes" : "no", String(entry.localChanges), entry.changedLocallyAt] : [])]),
        ),
        "applied: the desktop app wrote this version. delivered: it received it and has not confirmed yet. outdated: it last received an older version. waiting: it has not checked in.",
        ...(locked ? ["local edits: how many times the desktop app found the file changed and put the managed version back."] : []),
      ].join("\n")
    : nobody)
}

export async function remove(context: Context): Promise<void> {
  const name = configName(oneArg(context, "config name"))
  const session = await openSession(context)
  const path = `${CONFIGS}/${encodeURIComponent(name)}`
  if (dryRun(context, "DELETE", path)) return
  await confirmDestructive(context, `Remove the managed OpenCode config ${name}?`)
  const answer = await withRecentSignIn(context, session, (current) => api(context.io, current, "DELETE", path))
  const removed = text(answer, "result") === "removed"
  emit(context.io, context.json, { name, removed }, removed ? `Removed ${name}.` : `There is no config named ${name}. Nothing changed.`)
}
