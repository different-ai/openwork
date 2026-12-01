import { readFileSync } from "node:fs"
import { api, ApiError } from "../api.ts"
import type { Session } from "../config.ts"
import { confirmDestructive, dryRun, noArgs, oneArg, openSession, twoArgs, withRecentSignIn, type Context } from "../context.ts"
import { parseOrgDetails } from "../den.ts"
import { audienceFromFlags } from "../directory.ts"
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
type Assignment = { scope: string; teamId: string | null; memberId: string | null; label: string; config: string; assignedAt: string }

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

export async function publish(context: Context): Promise<void> {
  const [wanted, path] = twoArgs(context, "a config name", "a file")
  const name = configName(wanted)
  const config = documentFrom(path)
  const session = await openSession(context)
  const route = `${CONFIGS}/${encodeURIComponent(name)}`
  if (context.flags.dryRun) {
    emit(context.io, context.json, { dryRun: true, request: { method: "PUT", path: route, keys: Object.keys(config) } },
      `Would publish ${path} as ${name} (${Object.keys(config).length} top-level ${Object.keys(config).length === 1 ? "key" : "keys"}). The server checks the file when it is published.`)
    return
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
  const reach = published.assignments
    ? `It reaches assigned members the next time their desktop app checks in.`
    : `Nobody has it yet. Assign it with \`openwork opencode-config assign ${name} --teams <ids-or-names>\`.`
  emit(context.io, context.json, { result, config: published, changed: result !== "unchanged" },
    result === "unchanged"
      ? `${name} already holds this file (version ${published.version}). Nothing changed.`
      : [`${result === "created" ? "Published" : "Updated"} ${name} (version ${published.version}). ${reach}`, ...warnings(published)].join("\n"))
}

export async function list(context: Context): Promise<void> {
  noArgs(context)
  const session = await openSession(context)
  const answer = await api(context.io, session, "GET", CONFIGS)
  const configs = items(answer, "configs").map(parseConfig)
  const assignments = items(answer, "assignments").map(parseAssignment)
  const assignedTo = (name: string) => assignments.filter((entry) => entry.config === name).map((entry) => entry.label).join(", ") || "nobody"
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
    `Assigned to: ${assignments.map((entry) => entry.label).join(", ") || "nobody"}`,
    ...warnings(config),
    "",
    JSON.stringify(content, null, 2),
  ].join("\n"))
}

export async function assign(context: Context): Promise<void> {
  const name = configName(oneArg(context, "config name"))
  const session = await openSession(context)
  const targets = await targetsOf(context, session)
  if (context.flags.dryRun) {
    emit(context.io, context.json, { dryRun: true, requests: targets.map((target) => ({ method: "POST", path: ASSIGNMENTS, body: { config: name, target: target.body } })) },
      `Would assign ${name} to ${targets.map((target) => target.label).join(", ")}. ${REPLACES}`)
    return
  }
  const results: Array<{ target: string; result: string; replaced: string | null }> = []
  let current = session
  for (const target of targets) {
    const answer = await withRecentSignIn(context, current, (fresh) => {
      current = fresh
      return api(context.io, fresh, "POST", ASSIGNMENTS, { config: name, target: target.body })
    })
    results.push({ target: target.label, result: text(answer, "result"), replaced: optionalText(answer, "replaced") })
  }
  const changed = results.some((entry) => entry.result !== "exists")
  emit(context.io, context.json, { config: name, results, changed }, [
    ...results.map((entry) => entry.result === "exists"
      ? `${entry.target} already had ${name}. Nothing changed.`
      : `Assigned ${name} to ${entry.target}${entry.replaced ? `, replacing ${entry.replaced}` : ""}.`),
    ...(changed ? [`${REPLACES} Their desktop apps pick it up the next time they check in; see \`openwork opencode-config status ${name}\`.`] : []),
  ].join("\n"))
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
  const answer = await api(context.io, session, "GET", name ? `${STATUS}?config=${encodeURIComponent(name)}` : STATUS)
  const members = items(answer, "members").map((entry) => ({
    memberId: text(entry, "memberId"),
    email: text(entry, "email"),
    config: text(entry, "config"),
    via: text(entry, "via"),
    state: text(entry, "state"),
    version: count(entry, "version"),
    deliveredVersion: typeof field(entry, "deliveredVersion") === "number" ? count(entry, "deliveredVersion") : null,
    deliveredAt: optionalText(entry, "deliveredAt"),
    appliedAt: optionalText(entry, "appliedAt"),
  }))
  emit(context.io, context.json, { members }, members.length
    ? [
        table(["MEMBER", "CONFIG", "VIA", "STATE", "VERSION", "LAST CHECK-IN"], members.map((entry) => [entry.email, entry.config, entry.via, entry.state, String(entry.version), entry.appliedAt ?? entry.deliveredAt])),
        "applied: the desktop app wrote this version. delivered: it received it and has not confirmed yet. outdated: it last received an older version. waiting: it has not checked in.",
      ].join("\n")
    : name ? `${name} reaches nobody. Assign it with \`openwork opencode-config assign ${name} --teams <ids-or-names>\`.` : "No managed OpenCode config is assigned to anyone.")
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
