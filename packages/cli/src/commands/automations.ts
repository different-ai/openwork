import { readFileSync } from "node:fs"
import { api, ApiError } from "../api.ts"
import type { Session } from "../config.ts"
import { confirmDestructive, dryRun, noArgs, oneArg, openSession, withRecentSignIn, type Context, type Flags } from "../context.ts"
import { describeSchedule } from "../den.ts"
import { CliError } from "../io.ts"
import { count, field, items, optionalText, requiredText, text } from "../json.ts"
import { emit, table } from "../output.ts"
import { daysOfWeek, timeOfDay } from "./agents.ts"

const AUTOMATIONS = "/v1/automations"
const CLOUD_AUTOMATIONS = "/v1/cloud-automations"
const AUTOMATION_ID = /^atm_[0-7][0-9a-hjkmnp-tv-z]{25}$/

function pathFor(id: string): string {
  return `${AUTOMATIONS}/${encodeURIComponent(id)}`
}

async function request(context: Context, session: Session, method: "GET" | "POST" | "DELETE", path: string, body?: unknown): Promise<unknown> {
  try {
    return await api(context.io, session, method, path, body)
  } catch (error) {
    if (error instanceof ApiError && error.status === 403 && error.code === "automation_cloud_disabled") {
      throw new CliError(error.code, "Cloud Automations are not available for this organization. Ask an admin to check the Cloud Automations settings.")
    }
    throw error
  }
}

function standaloneCloud(detail: unknown): boolean {
  return field(field(detail, "revision"), "executionTarget") === "cloud"
    && field(field(detail, "automation"), "agentId") == null
}

function isoTime(value: unknown): string | null {
  if (typeof value !== "number") return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

function scheduleText(schedule: unknown): string {
  const timezone = text(schedule, "timezone")
  switch (text(schedule, "kind")) {
    case "once": return `once at ${isoTime(field(schedule, "at")) ?? "an unknown time"}`
    case "interval": return `${describeSchedule(schedule)} ${timezone}`.trim()
    case "calendar": {
      const offset = count(schedule, "offsetMinutes")
      const edge = text(schedule, "edge")
      return `at the meeting ${edge}${offset === 0 ? "" : ` ${Math.abs(offset)} min ${offset < 0 ? "earlier" : "later"}`} (${timezone})`
    }
    default: return describeSchedule(schedule)
  }
}

function runSummary(run: unknown) {
  return { id: requiredText(run, "id"), status: requiredText(run, "status") }
}

function automationIdentity(automation: unknown) {
  return { id: requiredText(automation, "id"), name: requiredText(automation, "name") }
}

function automationState(detail: unknown) {
  const automation = field(detail, "automation")
  return { ...automationIdentity(automation), state: requiredText(automation, "state"), nextDueAt: isoTime(field(automation, "nextDueAt")) }
}

function automationSummary(detail: unknown) {
  const latest = field(detail, "latestRun")
  return {
    ...automationState(detail),
    schedule: scheduleText(field(field(detail, "revision"), "schedule")),
    latestRun: latest == null ? null : runSummary(latest),
  }
}

function automationDetails(detail: unknown) {
  const revision = field(detail, "revision")
  const selection = field(revision, "model")
  const variant = field(selection, "variant")
  return {
    ...automationSummary(detail),
    instructions: requiredText(revision, "instructions"),
    model: {
      providerId: requiredText(selection, "providerId"),
      modelId: requiredText(selection, "modelId"),
      ...(variant === null || typeof variant === "string" ? { variant } : {}),
    },
  }
}

async function cloudAutomations(context: Context, session: Session, includeArchived: boolean): Promise<unknown[]> {
  const found: unknown[] = []
  const seen = new Set<string>()
  let cursor: string | null = null
  do {
    const query = new URLSearchParams({ limit: "100" })
    if (cursor) query.set("cursor", cursor)
    const page = await request(context, session, "GET", `${AUTOMATIONS}?${query}`)
    for (const detail of items(page, "items")) {
      if (standaloneCloud(detail) && (includeArchived || field(field(detail, "automation"), "state") !== "archived")) found.push(detail)
    }
    cursor = optionalText(page, "nextCursor")
    if (cursor) {
      if (seen.has(cursor)) throw new CliError("unexpected_response", "The API repeated an Automations page. Try `openwork automations list` again.")
      seen.add(cursor)
    }
  } while (cursor)
  return found
}

function unknownAutomation(wanted: string): CliError {
  return new CliError("unknown_automation", `No standalone Cloud Automation with the id or name "${wanted}". Run \`openwork automations list\` (or add --all to see archived ones).`)
}

async function cloudDetail(context: Context, session: Session, id: string): Promise<unknown> {
  try {
    const detail = await request(context, session, "GET", pathFor(id))
    return standaloneCloud(detail) ? detail : null
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null
    throw error
  }
}

async function resolveAutomation(context: Context, session: Session, wanted: string) {
  if (AUTOMATION_ID.test(wanted)) {
    const detail = await cloudDetail(context, session, wanted)
    if (detail) return { ...automationIdentity(field(detail, "automation")), detail }
  }
  const automations = (await cloudAutomations(context, session, false)).map((detail) => automationIdentity(field(detail, "automation")))
  const exact = automations.find((entry) => entry.id === wanted)
  if (exact) return { ...exact, detail: null }
  const matches = automations.filter((entry) => entry.name.toLowerCase() === wanted.toLowerCase())
  const [match] = matches
  if (matches.length > 1) {
    throw new CliError("ambiguous_automation", `More than one Cloud Automation is named "${wanted}". Run \`openwork automations list\` and use an id: ${matches.map((entry) => entry.id).join(", ")}.`)
  }
  if (!match) throw unknownAutomation(wanted)
  return { ...match, detail: null }
}

export async function list(context: Context): Promise<void> {
  noArgs(context)
  const session = await openSession(context)
  const automations = (await cloudAutomations(context, session, context.flags.all)).map(automationSummary)
  emit(context.io, context.json, { automations }, automations.length
    ? table(["NAME", "STATE", "SCHEDULE", "NEXT RUN", "LAST RUN STATUS", "ID"], automations.map((entry) => [
      entry.name, entry.state, entry.schedule, entry.nextDueAt, entry.latestRun?.status, entry.id,
    ]))
    : "No Cloud Automations.")
}

export async function get(context: Context): Promise<void> {
  const wanted = oneArg(context, "automation id or name")
  const session = await openSession(context)
  const resolved = await resolveAutomation(context, session, wanted)
  const detail = resolved.detail ?? await cloudDetail(context, session, resolved.id)
  if (!detail) throw unknownAutomation(wanted)
  const automation = automationDetails(detail)
  emit(context.io, context.json, automation, [
    `${automation.name} (${automation.id})`,
    `State: ${automation.state}`,
    `Schedule: ${automation.schedule}`,
    `Next run: ${automation.nextDueAt ?? "none scheduled"}`,
    `Last run: ${automation.latestRun ? `${automation.latestRun.id} (${automation.latestRun.status})` : "none"}`,
    `Model: ${automation.model.providerId}/${automation.model.modelId}${automation.model.variant ? ` (${automation.model.variant})` : ""}`,
    `Instructions:\n${automation.instructions}`,
  ].join("\n"))
}

function instructionsFromFlags({ instructions, instructionsFile }: Flags): string {
  if ((instructions === undefined) === (instructionsFile === undefined)) {
    throw new CliError("usage", "Pass exactly one of --instructions <text> or --instructions-file <file>.")
  }
  let value = instructions ?? ""
  if (instructionsFile !== undefined) {
    if (!instructionsFile.trim()) throw new CliError("usage", "Give --instructions-file a file path.")
    try {
      value = readFileSync(instructionsFile, "utf8")
    } catch {
      throw new CliError("file_not_found", `Could not read ${instructionsFile}.`)
    }
  }
  if (!value.trim()) throw new CliError("usage", "Give the automation instructions that are not empty.")
  return value
}

function scheduleFromFlags(flags: Flags) {
  const { at, on, every, once } = flags
  if ([at, every, once].filter((value) => value !== undefined).length !== 1 || (on !== undefined && at === undefined)) {
    throw new CliError("usage", "Pass exactly one of --at HH:MM [--on <days>], --every <hours>, or --once <date-time>.")
  }
  const timezone = flags.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone
  if (every !== undefined) {
    const everyHours = Number(every)
    if (!/^\d+$/.test(every) || everyHours < 1 || everyHours > 24) throw new CliError("usage", "Give --every a whole number of hours from 1 to 24.")
    return { kind: "interval", timezone, everyHours }
  }
  if (once !== undefined) {
    const when = Date.parse(once)
    if (!Number.isFinite(when) || when <= Date.now()) throw new CliError("usage", "Give --once a date and time in the future, such as an ISO date-time with a UTC offset.")
    return { kind: "once", timezone, at: when }
  }
  const time = timeOfDay(at)
  if (on === undefined || on.toLowerCase() === "daily") return { kind: "daily", timezone, ...time }
  const days = daysOfWeek(on)
  if (!days.length) throw new CliError("usage", "Give --on one or more days, such as mon,wed.")
  return { kind: "weekly", timezone, daysOfWeek: days, ...time }
}

export async function create(context: Context): Promise<void> {
  const name = oneArg(context, "automation name")
  if ((context.flags.provider === undefined) !== (context.flags.model === undefined)) {
    throw new CliError("usage", "Pass --model and --provider together, or neither to use the organization's default model.")
  }
  const { provider = "openwork-cloud", model = "default" } = context.flags
  const schedule = scheduleFromFlags(context.flags)
  const instructions = instructionsFromFlags(context.flags)
  const body = { name, schedule, action: { kind: "agent", instructions, model: { providerId: provider, modelId: model } } }
  const session = await openSession(context)
  if (dryRun(context, "POST", CLOUD_AUTOMATIONS, body)) return
  const answer = await withRecentSignIn(context, session, (current) => request(context, current, "POST", CLOUD_AUTOMATIONS, body))
  const automation = automationState(answer)
  emit(context.io, context.json, automation, `Created ${automation.name} (${automation.id}). State: ${automation.state}. Next run: ${automation.nextDueAt ?? "none scheduled"}.`)
}

export async function run(context: Context): Promise<void> {
  const wanted = oneArg(context, "automation id or name")
  const session = await openSession(context)
  const automation = await resolveAutomation(context, session, wanted)
  const path = `${pathFor(automation.id)}/run`
  const body = {}
  if (dryRun(context, "POST", path, body)) return
  const answer = await withRecentSignIn(context, session, (current) => request(context, current, "POST", path, body))
  const { id: runId, status } = runSummary(field(answer, "run"))
  emit(context.io, context.json, { runId, status }, `Asked for a run of ${automation.name}: ${runId} (${status}).`)
}

async function changeState(context: Context, action: "activate" | "deactivate" | "archive"): Promise<void> {
  const wanted = oneArg(context, "automation id or name")
  const session = await openSession(context)
  const automation = await resolveAutomation(context, session, wanted)
  const archived = action === "archive"
  const method = archived ? "DELETE" : "POST"
  const path = archived ? pathFor(automation.id) : `${pathFor(automation.id)}/${action}`
  const body = archived ? undefined : {}
  if (dryRun(context, method, path, body)) return
  if (archived) await confirmDestructive(context, `Archive ${automation.name} and stop its schedule? Its run history is kept.`)
  const answer = await withRecentSignIn(context, session, (current) => request(context, current, method, path, body))
  const updated = automationState(answer)
  emit(context.io, context.json, updated, archived
    ? `Archived ${updated.name}. Its run history is kept.`
    : `${action === "activate" ? "Resumed" : "Paused"} ${updated.name}.`)
}

export async function pause(context: Context): Promise<void> {
  await changeState(context, "deactivate")
}

export async function resume(context: Context): Promise<void> {
  await changeState(context, "activate")
}

export async function remove(context: Context): Promise<void> {
  await changeState(context, "archive")
}
