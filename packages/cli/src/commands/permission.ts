import { api } from "../api.ts"
import type { Session } from "../config.ts"
import { confirmDestructive, dryRun, noArgs, oneArg, openSession, twoArgs, withRecentSignIn, type Context } from "../context.ts"
import { CliError } from "../io.ts"
import { field, items, optionalText, requiredText, text } from "../json.ts"
import { emit, table } from "../output.ts"
import { mineOrAnyAgent, myAgent } from "./agents.ts"

const SUBRECORDS = ["brief", "routines", "memory", "history"] as const
const UNSUPPORTED_WHO = 'For now a permission on an agent\'s records can only be given to that agent itself, for example agent:"Morning Brief".'
const END_OF_DAY = "T23:59:59.999Z"
const LATEST_EXPIRY = Date.parse("2038-01-01T00:00:00.000Z")
const FULL_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/

type Subrecord = typeof SUBRECORDS[number]
type RecordKind = "agent" | `agent_${Subrecord}`
type Access = "read" | "write"
type Grant = { recordKind: RecordKind; subject: { kind: "agent"; id: string }; access: Access; asksFirst?: boolean; once?: boolean; expiresAt?: string }
type PermissionRequest = { method: "POST"; path: string; body: Grant } | { method: "DELETE"; path: string; body?: never }

function agentName(value: string): string | null {
  const opens = value.startsWith('"')
  const closes = value.endsWith('"')
  if (opens !== closes) return null
  if (!opens) return value.trim() ? value : null
  const name = value.slice(1, -1)
  return name.trim() ? name : null
}

function recordTarget(value: string): { wanted: string; kind: RecordKind } {
  if (value.startsWith("agent:")) {
    const ref = value.slice("agent:".length)
    const slash = ref.lastIndexOf("/")
    const subrecord = slash < 0 ? undefined : SUBRECORDS.find((part) => part === ref.slice(slash + 1))
    const wanted = agentName(subrecord ? ref.slice(0, slash) : ref)
    if (wanted) return { wanted, kind: subrecord ? `agent_${subrecord}` : "agent" }
  }
  throw new CliError("usage", 'Name the record with agent:<name-or-id>, for example agent:"Morning Brief"/brief.')
}

function agentSubject(value: string): string {
  if (value.startsWith("agent:")) {
    const wanted = agentName(value.slice("agent:".length))
    if (wanted) return wanted
  } else if (value.startsWith("team:") || /^[^@\s]+@[^@\s]+$/.test(value)) {
    throw new CliError("unsupported_who", UNSUPPORTED_WHO)
  }
  throw new CliError("usage", 'Name who gets the permission with agent:<name-or-id>, for example agent:"Morning Brief".')
}

function expiryFrom(value: string): string {
  const day = value.slice(0, 10)
  const midnight = new Date(`${day}T00:00:00.000Z`)
  const when = day === value ? Date.parse(`${day}${END_OF_DAY}`) : FULL_DATE_TIME.test(value) ? Date.parse(value) : NaN
  if (!Number.isFinite(when) || !Number.isFinite(midnight.getTime()) || midnight.toISOString().slice(0, 10) !== day) {
    throw new CliError("usage", "Give --until a date like YYYY-MM-DD or an ISO date and time with a time zone.")
  }
  if (when >= LATEST_EXPIRY) throw new CliError("usage", "Choose an end date before 2038.")
  if (when <= Date.now()) throw new CliError("usage", "Give --until a date or time in the future.")
  return new Date(when).toISOString()
}

function permissionPath(agentId: string): string {
  return `/v1/personal-agents/${encodeURIComponent(agentId)}/record-permissions`
}

function recordLabel(kind: string): string {
  return kind === "agent" ? "name" : kind.slice("agent_".length)
}

function expiryLabel(expiresAt: string): string {
  return expiresAt.endsWith(END_OF_DAY) ? expiresAt.slice(0, 10) : expiresAt
}

function changeAction(kind: RecordKind): string {
  return kind === "agent_memory" ? "add a note to its memory" : `change its ${recordLabel(kind)}`
}

function grantMessage(name: string, grant: Grant): string {
  const kind = grant.recordKind
  if (grant.access === "read") return `Recorded: ${name} may read its ${recordLabel(kind)}. Reads are not limited by these rows yet.`
  if (kind === "agent_history") return `Recorded: write on its history for ${name}. These rows do not change what it can do to its history.`
  const action = changeAction(kind)
  if (grant.asksFirst) return `By default, ${name} asks first before it can ${action}.`
  if (grant.once) return `${name} can ${action} once without asking first.`
  if (grant.expiresAt) return `${name} can ${action} without asking first until ${expiryLabel(grant.expiresAt)}.`
  return `${name} can now ${action} without asking first. A Block or Ask tool rule still wins.`
}

function revokeMessage(subject: { id: string; name: string }, agent: { id: string; name: string }, kind: RecordKind, row: unknown): string {
  const access = text(row, "access")
  const ownRecord = subject.id === agent.id
  if (ownRecord && access === "write" && kind !== "agent_history" && field(row, "asksFirst") !== true) {
    return `By default, ${subject.name} asks first again before it can ${changeAction(kind)}.`
  }
  const owner = ownRecord ? "its" : `${agent.name}'s`
  return `Removed: ${access} on ${owner} ${recordLabel(kind)} for ${subject.name}.`
}

async function writeRows(context: Context, session: Session, requests: PermissionRequest[], messages: string[]): Promise<void> {
  const [first] = requests
  if (requests.length === 1 && first && dryRun(context, first.method, first.path, first.body)) return
  if (context.flags.dryRun) {
    emit(context.io, context.json, { dryRun: true, requests }, requests.map(({ method, path, body }) =>
      `Would send ${method} ${path}${body === undefined ? "" : ` ${JSON.stringify(body)}`}`).join("\n"))
    return
  }
  let current = session
  const answers: unknown[] = []
  for (const request of requests) {
    answers.push(await withRecentSignIn(context, current, (fresh) => {
      current = fresh
      return api(context.io, fresh, request.method, request.path, request.body)
    }))
  }
  emit(context.io, context.json, answers.length === 1 ? answers[0] : { permissions: answers.map((answer) => field(answer, "permission")) }, messages.join("\n"))
}

export async function grant(context: Context): Promise<void> {
  const [record, who] = twoArgs(context, "a record", "who gets the permission")
  const target = recordTarget(record)
  const grantee = agentSubject(who)
  const { read, write, askFirst, permissionOnce, until } = context.flags
  if (!read && !write) throw new CliError("usage", "Choose --read, --write, or both.")
  if (permissionOnce && until !== undefined) throw new CliError("usage", "Choose --once or --until, not both.")
  if (askFirst && permissionOnce) throw new CliError("usage", "Choose --ask-first or --once, not both.")
  if (!write && (askFirst || permissionOnce || until !== undefined)) {
    throw new CliError("usage", "Use --ask-first, --once, and --until only with --write.")
  }
  const expiresAt = until === undefined ? undefined : expiryFrom(until)
  const session = await openSession(context)
  const agent = await myAgent(context, session, target.wanted)
  const subject = grantee === target.wanted || grantee === agent.id ? agent : await mineOrAnyAgent(context, session, grantee)
  if (subject.id !== agent.id) throw new CliError("unsupported_who", UNSUPPORTED_WHO)
  const path = permissionPath(agent.id)
  const base = { recordKind: target.kind, subject: { kind: "agent", id: subject.id } } as const
  const grants: Grant[] = []
  if (read) grants.push({ ...base, access: "read" })
  if (write) grants.push({
    ...base,
    access: "write",
    ...(askFirst ? { asksFirst: true } : {}),
    ...(permissionOnce ? { once: true } : {}),
    ...(expiresAt === undefined ? {} : { expiresAt }),
  })
  await writeRows(context, session, grants.map((body) => ({ method: "POST", path, body })), grants.map((body) => grantMessage(agent.name, body)))
}

export async function revoke(context: Context): Promise<void> {
  const [record, who] = twoArgs(context, "a record", "who has the permission")
  const target = recordTarget(record)
  const grantee = agentSubject(who)
  const { read, write } = context.flags
  if (read && write) throw new CliError("usage", "Choose --read or --write, or leave both out to revoke both.")
  const access = read ? "read" : write ? "write" : undefined
  const session = await openSession(context)
  const agent = await myAgent(context, session, target.wanted)
  const subject = grantee === target.wanted || grantee === agent.id ? agent : await mineOrAnyAgent(context, session, grantee)
  const path = permissionPath(agent.id)
  const rows = items(await api(context.io, session, "GET", path), "permissions").filter((row) => {
    const who = field(row, "subject")
    return text(row, "recordKind") === target.kind && text(who, "kind") === "agent" && text(who, "id") === subject.id
      && (access === undefined || text(row, "access") === access)
  })
  if (!rows.length) throw new CliError("unknown_permission", `${subject.name} has no matching permission on that record.`)
  await writeRows(context, session, rows.map((row) => ({ method: "DELETE", path: `${path}/${encodeURIComponent(requiredText(row, "id"))}` })),
    rows.map((row) => revokeMessage(subject, agent, target.kind, row)))
}

export async function list(context: Context): Promise<void> {
  noArgs(context)
  const { on, for: who } = context.flags
  if ((on === undefined) === (who === undefined)) throw new CliError("usage", "Choose --on <record> or --for <who>, not both.")
  const target = on === undefined ? null : recordTarget(on)
  const wanted = target ? target.wanted : agentSubject(who ?? "")
  const session = await openSession(context)
  const agent = await mineOrAnyAgent(context, session, wanted)
  const rows = items(await api(context.io, session, "GET", permissionPath(agent.id)), "permissions").filter((row) => {
    if (target) return target.kind === "agent" || text(row, "recordKind") === target.kind
    const subject = field(row, "subject")
    return text(subject, "kind") === "agent" && text(subject, "id") === agent.id
  })
  emit(context.io, context.json, { permissions: rows }, rows.length ? table(["Record", "Who", "Access", "Asks first", "Limit", "From"], rows.map((row) => {
    const kind = text(row, "recordKind")
    const subject = field(row, "subject")
    const source = text(row, "source")
    const creator = optionalText(field(row, "createdBy"), "name")
    const expiresAt = optionalText(row, "expiresAt")
    return [
      `agent:${JSON.stringify(agent.name)}${kind === "agent" ? "" : `/${recordLabel(kind)}`}`,
      `${text(subject, "kind")}:${JSON.stringify(text(subject, "name"))}`,
      text(row, "access"),
      field(row, "asksFirst") === true ? "yes" : "no",
      field(row, "once") === true ? "once" : expiresAt ? `until ${expiryLabel(expiresAt)}` : " ",
      source === "person" && creator ? `person (${creator})` : source,
    ]
  })) : "No record permissions match.")
}

export async function reset(context: Context): Promise<void> {
  const wanted = agentName(oneArg(context, "agent id or name"))
  if (!wanted) throw new CliError("usage", "Give the agent's id or name.")
  const session = await openSession(context)
  const agent = await myAgent(context, session, wanted)
  const path = `${permissionPath(agent.id)}/reset`
  if (dryRun(context, "POST", path)) return
  await confirmDestructive(context, `Replace ${agent.name}'s record permissions with its starter permissions?`)
  const answer = await withRecentSignIn(context, session, (current) => api(context.io, current, "POST", path))
  emit(context.io, context.json, answer, `${agent.name} is back to its starter permissions.`)
}
