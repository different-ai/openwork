import { readFileSync } from "node:fs"
import { api } from "../api.ts"
import type { Session } from "../config.ts"
import { confirmDestructive, dryRun, noArgs, oneArg, openSession, type Context } from "../context.ts"
import { CliError } from "../io.ts"
import { count, field, items, optionalText, text } from "../json.ts"
import { emit, table } from "../output.ts"
import { myAgent } from "./agents.ts"

const LISTENERS = "/v1/listeners"
const NAME = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/
const SOURCE = /^webhook:(stripe|github|custom)\/(\*|[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127})$/
const AUTOMATION_ID = /^atm_[0-9a-z]{26}$/
const MAX_TEST_BYTES = 80_000

type Listener = {
  id: string
  name: string
  provider: string
  event: string
  filter: string | null
  automationId: string
  targetName: string | null
  agentId: string | null
  available: boolean
  url: string | null
  hasSecret: boolean
  lastEventAt: string | null
  source: { connection: string; attention: string | null; missedEvents: boolean } | null
}

type Source = { provider: string; event: string; connectionId?: string; arguments?: unknown }

function parseListener(value: unknown): Listener {
  const target = field(value, "target")
  const source = field(value, "source")
  return {
    id: text(value, "id"),
    name: text(value, "name"),
    provider: text(value, "provider"),
    event: text(value, "event"),
    filter: optionalText(value, "filter"),
    automationId: text(target, "automationId"),
    targetName: optionalText(target, "name"),
    agentId: optionalText(target, "agentId"),
    available: field(target, "available") === true,
    url: optionalText(value, "url"),
    hasSecret: field(value, "hasSecret") === true,
    lastEventAt: optionalText(value, "lastEventAt"),
    source: source ? { connection: text(source, "connectionName"), attention: optionalText(source, "attention"), missedEvents: field(source, "missedEvents") === true } : null,
  }
}

function listenerName(wanted: string): string {
  if (!NAME.test(wanted)) throw new CliError("usage", `"${wanted}" is not a listener name. Use lowercase letters, digits and hyphens, up to 64 characters.`)
  return wanted
}

async function myListeners(context: Context, session: Session): Promise<Listener[]> {
  return items(await api(context.io, session, "GET", LISTENERS), "listeners").map(parseListener)
}

async function myListener(context: Context, session: Session, wanted: string): Promise<Listener> {
  const found = (await myListeners(context, session)).find((entry) => entry.id === wanted || entry.name === wanted)
  if (!found) throw new CliError("unknown_listener", `You have no listener with the id or name "${wanted}". Run \`openwork listeners list\`.`)
  return found
}

async function connectedApps(context: Context, session: Session): Promise<{ id: string; name: string }[]> {
  return items(await api(context.io, session, "GET", `${LISTENERS}/sources`), "connections").map((entry) => ({ id: text(entry, "id"), name: text(entry, "name") }))
}

function eventArguments(context: Context): unknown {
  if (context.flags.args === undefined) return undefined
  try {
    const parsed: unknown = JSON.parse(context.flags.args)
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) return parsed
  } catch {}
  throw new CliError("usage", `--args takes a JSON object, such as --args '{"project":"web"}'.`)
}

function onlyApp(apps: { id: string; name: string }[], wanted: string): { id: string; name: string } {
  const found = apps.filter((app) => app.id === wanted || app.name.toLowerCase() === wanted.toLowerCase())
  if (found.length > 1) throw new CliError("ambiguous_connection", `You have more than one connected app named "${wanted}". Use its id: ${found.map((app) => app.id).join(", ")}.`)
  if (!found[0]) throw new CliError("unknown_connection", `You have no connected app with the id or name "${wanted}". Run \`openwork listeners sources\`.`)
  return found[0]
}

async function connectedAppSource(context: Context, session: Session, wanted: string): Promise<Source> {
  const args = eventArguments(context)
  const apps = await connectedApps(context, session)
  const prefix = (label: string) => wanted.toLowerCase().startsWith(`${label.toLowerCase()}/`) ? label : null
  const label = apps.flatMap((app) => [prefix(app.id), prefix(app.name)]).filter((entry) => entry !== null).sort((a, b) => b.length - a.length)[0]
    ?? wanted.slice(0, Math.max(0, wanted.indexOf("/")))
  const event = wanted.slice(label.length + 1)
  if (!label || !event) throw new CliError("usage", "Name the connected app and its event: --on mcp:<connected-app>/<event>. See both with `openwork listeners sources`.")
  return { provider: "mcp", connectionId: onlyApp(apps, label).id, event, ...(args === undefined ? {} : { arguments: args }) }
}

function waitsFor(listener: Listener): string {
  return listener.source ? `mcp:${listener.source.connection}/${listener.event}` : `webhook:${listener.provider}/${listener.event}`
}

const ATTENTION: Record<string, string> = {
  connection_unavailable: "reconnect the app",
  source_failed: "the app is not answering",
  ended_by_source: "the app ended it; trying again",
}

function readiness(listener: Listener): string {
  if (!listener.source) return listener.hasSecret ? "yes" : "needs secret"
  if (listener.source.attention) return `needs attention: ${ATTENTION[listener.source.attention] ?? listener.source.attention}`
  return listener.source.missedEvents ? "yes, but may have missed events" : "yes"
}

async function sourceFromFlags(context: Context, session: () => Promise<Session>): Promise<Source> {
  const wanted = context.flags.on
  if (!wanted) throw new CliError("usage", "Say what to wait for: --on webhook:<stripe|github|custom>/<event>, such as --on webhook:stripe/charge.dispute.created, or --on mcp:<connected-app>/<event>.")
  if (wanted.startsWith("mcp:")) return connectedAppSource(context, await session(), wanted.slice(4))
  if (context.flags.args !== undefined) throw new CliError("usage", "--args goes with --on mcp:<connected-app>/<event>. Narrow a webhook with --filter.")
  const match = SOURCE.exec(wanted)
  if (!match?.[1] || !match[2]) throw new CliError("usage", `"${wanted}" is not something a listener can wait for. Use webhook:stripe/<event>, webhook:github/<event> or webhook:custom/<event>, where the event can be * for every event, or mcp:<connected-app>/<event>.`)
  return { provider: match[1], event: match[2] }
}

async function targetFromFlags(context: Context, session: Session): Promise<{ body: Record<string, string>; label: string }> {
  const wanted = context.flags.run
  if (!wanted) throw new CliError("usage", "Say what to run: --run agent:<id-or-name> or --run automation:<id>.")
  if (wanted.startsWith("computer:")) throw new CliError("not_supported", "A listener runs an agent or a Cloud Automation. Running a computer directly (--run computer:...) is not available yet.")
  const [kind, ...rest] = wanted.split(":")
  const value = rest.join(":")
  if (kind === "agent" && value) {
    const agent = await myAgent(context, session, value)
    return { body: { agentId: agent.id }, label: `agent ${agent.name}` }
  }
  if (kind === "automation" && AUTOMATION_ID.test(value)) return { body: { automationId: value }, label: `Automation ${value}` }
  throw new CliError("usage", `"${wanted}" is not something a listener can run. Use agent:<id-or-name> or automation:<id>.`)
}

function howToConnect(listener: Listener, secret: string | null): string[] {
  if (listener.source) return [
    `OpenWork watches ${listener.source.connection} for you. There is no address or secret to set up.`,
    `Try it now with \`openwork listeners test ${listener.name}\`.`,
  ]
  const address = listener.url ? `Send events to: ${listener.url}` : "This server has no public address for events."
  if (listener.provider === "stripe") {
    return [
      address,
      `In Stripe, add this address as a webhook endpoint for ${listener.event === "*" ? "the events you want" : listener.event}, then store the signing secret Stripe shows:`,
      `  openwork listeners secret ${listener.name} --file <file-holding-the-secret>`,
      "It accepts nothing until that secret is stored.",
    ]
  }
  return [
    address,
    ...(secret ? [`Signing secret (shown once): ${secret}`] : []),
    listener.provider === "github"
      ? "In GitHub, add the address as a webhook with content type application/json and this secret."
      : "Sign each request the Standard Webhooks way (webhook-id, webhook-timestamp, webhook-signature) with this secret.",
  ]
}

export async function create(context: Context): Promise<void> {
  const name = listenerName(oneArg(context, "a listener name"))
  let opened: Session | undefined
  const open = async () => opened ??= await openSession(context)
  const source = await sourceFromFlags(context, open)
  const session = await open()
  const target = await targetFromFlags(context, session)
  const body = { name, ...source, ...(context.flags.filter ? { filter: context.flags.filter } : {}), target: target.body }
  if (dryRun(context, "POST", LISTENERS, body)) return
  const answer = await api(context.io, session, "POST", LISTENERS, body)
  const listener = parseListener(field(answer, "listener"))
  const secret = optionalText(answer, "secret")
  emit(context.io, context.json, { listener, secret }, [
    `Created ${listener.name}. Each ${listener.source?.connection ?? listener.provider} event ${listener.event === "*" ? "of any kind" : listener.event}${listener.filter ? ` where ${listener.filter}` : ""} runs ${listener.targetName ?? target.label} once, as you.`,
    ...howToConnect(listener, secret),
  ].join("\n"))
}

export async function list(context: Context): Promise<void> {
  noArgs(context)
  const session = await openSession(context)
  const listeners = await myListeners(context, session)
  emit(context.io, context.json, { listeners }, listeners.length
    ? table(["NAME", "WAITS FOR", "FILTER", "RUNS", "READY", "LAST EVENT"], listeners.map((entry) => [
        entry.name,
        waitsFor(entry),
        entry.filter,
        entry.available ? entry.targetName ?? entry.automationId : "(removed)",
        readiness(entry),
        entry.lastEventAt,
      ]))
    : "You have no listeners. Create one with `openwork listeners create <name> --on webhook:<provider>/<event> --run agent:<id-or-name>`.")
}

function argumentNames(schema: unknown): string {
  const properties = field(schema, "properties")
  if (typeof properties !== "object" || properties === null) return "none"
  const required = field(schema, "required")
  const needed = Array.isArray(required) ? required : []
  return Object.keys(properties).map((name) => needed.includes(name) ? `${name} (required)` : name).join(", ") || "none"
}

export async function sources(context: Context): Promise<void> {
  const wanted = context.args[0]
  if (wanted === undefined) noArgs(context)
  const session = await openSession(context)
  const apps = await connectedApps(context, session)
  if (wanted === undefined) {
    emit(context.io, context.json, { connections: apps }, apps.length
      ? [table(["CONNECTED APP", "ID"], apps.map((app) => [app.name, app.id])), "See the events one offers with `openwork listeners sources <connected-app>`. Not every app offers events."].join("\n")
      : "You have no connected apps that listeners can use. Connect one in OpenWork first.")
    return
  }
  const app = onlyApp(apps, oneArg(context, "a connected app id or name"))
  const events = items(await api(context.io, session, "GET", `${LISTENERS}/sources/${encodeURIComponent(app.id)}/events`), "events")
  emit(context.io, context.json, { connection: app, events }, events.length
    ? [
        table(["EVENT", "ARGUMENTS", "ABOUT"], events.map((entry) => [text(entry, "name"), argumentNames(field(entry, "inputSchema")), optionalText(entry, "description")])),
        `Wait for one with \`openwork listeners create <name> --on "mcp:${app.name}/<event>" --run agent:<id-or-name>\`.`,
      ].join("\n")
    : `${app.name} offers no events.`)
}

function testData(context: Context): unknown {
  const path = context.flags.file
  if (!path) return undefined
  let contents: string
  try {
    contents = readFileSync(path, "utf8")
  } catch {
    throw new CliError("file_not_found", `Could not read ${path}.`)
  }
  if (contents.length > MAX_TEST_BYTES) throw new CliError("too_large", `${path} is larger than ${MAX_TEST_BYTES} characters.`)
  try {
    return JSON.parse(contents)
  } catch {
    throw new CliError("invalid_event", `${path} is not valid JSON.`)
  }
}

export async function test(context: Context): Promise<void> {
  const wanted = oneArg(context, "a listener id or name")
  const data = testData(context)
  const session = await openSession(context)
  const listener = await myListener(context, session, wanted)
  const path = `${LISTENERS}/${encodeURIComponent(listener.id)}/test`
  const body = data === undefined ? {} : { data }
  if (dryRun(context, "POST", path, body)) return
  const answer = await api(context.io, session, "POST", path, body)
  const result = text(answer, "result")
  const event = text(answer, "event")
  const readable = result === "queued"
    ? `Sent a test ${event} event to ${listener.name}. ${listener.targetName ?? listener.automationId} runs once; see it with \`openwork listeners events ${listener.name}\`.`
    : result === "filtered"
      ? `The test event does not pass the filter of ${listener.name} (${listener.filter}). Nothing ran. Pass matching data with --file <json>.`
      : `${listener.name} does not wait for ${event}. Nothing ran.`
  emit(context.io, context.json, { listener: listener.name, result, event, queued: result === "queued" }, readable)
}

export async function events(context: Context): Promise<void> {
  const session = await openSession(context)
  const listener = await myListener(context, session, oneArg(context, "a listener id or name"))
  const answer = await api(context.io, session, "GET", `${LISTENERS}/${encodeURIComponent(listener.id)}/deliveries`)
  const deliveries = items(answer, "deliveries").map((entry) => ({
    id: text(entry, "id"),
    event: text(entry, "event"),
    status: text(entry, "status"),
    attempts: count(entry, "attempts"),
    runId: optionalText(entry, "runId"),
    error: optionalText(entry, "error"),
    receivedAt: text(entry, "receivedAt"),
  }))
  emit(context.io, context.json, { listener: listener.name, events: deliveries }, deliveries.length
    ? [
        table(["RECEIVED", "EVENT", "STATUS", "RUN", "WHY"], deliveries.map((entry) => [entry.receivedAt, entry.event, entry.status, entry.runId, entry.error])),
        "pending: waiting to start. delivered: a run started. skipped or failed: no run; WHY says why.",
      ].join("\n")
    : `${listener.name} has received no matching events in the last 7 days.`)
}

function secretFromFile(path: string): string {
  let contents: string
  try {
    contents = readFileSync(path, "utf8")
  } catch {
    throw new CliError("file_not_found", `Could not read ${path}.`)
  }
  const secret = contents.trim()
  if (!secret) throw new CliError("invalid_secret", `${path} is empty.`)
  return secret
}

export async function secret(context: Context): Promise<void> {
  const wanted = oneArg(context, "a listener id or name")
  const session = await openSession(context)
  const listener = await myListener(context, session, wanted)
  if (listener.source) throw new CliError("usage", `${listener.name} watches a connected app, so it has no signing secret to set. OpenWork manages it.`)
  const path = `${LISTENERS}/${encodeURIComponent(listener.id)}/secret`
  if (listener.provider === "stripe") {
    if (!context.flags.file) throw new CliError("usage", "Put the signing secret Stripe shows in a file and pass --file <file>. It is never taken from the command line.")
    const supplied = secretFromFile(context.flags.file)
    if (context.flags.dryRun) {
      emit(context.io, context.json, { dryRun: true, request: { method: "POST", path } }, `Would store the signing secret from ${context.flags.file} for ${listener.name}.`)
      return
    }
    await api(context.io, session, "POST", path, { secret: supplied })
    emit(context.io, context.json, { listener: listener.name, stored: true, secret: null }, `Stored the signing secret for ${listener.name}. It now accepts signed events from Stripe.`)
    return
  }
  if (context.flags.file) throw new CliError("usage", `OpenWork generates the signing secret of a ${listener.provider} listener. Run this without --file to get a new one.`)
  if (dryRun(context, "POST", path, {})) return
  await confirmDestructive(context, `Replace the signing secret of ${listener.name}? The current one stops working at once.`)
  const answer = await api(context.io, session, "POST", path, {})
  const generated = optionalText(answer, "secret")
  emit(context.io, context.json, { listener: listener.name, stored: true, secret: generated }, [
    `Replaced the signing secret of ${listener.name}. The old one no longer works.`,
    `Signing secret (shown once): ${generated}`,
  ].join("\n"))
}

export async function remove(context: Context): Promise<void> {
  const wanted = oneArg(context, "a listener id or name")
  const session = await openSession(context)
  const listener = await myListener(context, session, wanted)
  const path = `${LISTENERS}/${encodeURIComponent(listener.id)}`
  if (dryRun(context, "DELETE", path)) return
  await confirmDestructive(context, `Remove the listener ${listener.name}? ${listener.source ? `It stops watching ${listener.source.connection}` : "Its address stops accepting events"}.`)
  await api(context.io, session, "DELETE", path)
  emit(context.io, context.json, { name: listener.name, removed: true }, `Removed ${listener.name}. ${listener.source ? `It no longer watches ${listener.source.connection}` : "Its address no longer accepts events"}.`)
}
