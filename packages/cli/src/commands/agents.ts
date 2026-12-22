import { readFileSync } from "node:fs"
import { api, ApiError } from "../api.ts"
import type { Session } from "../config.ts"
import { confirmDestructive, dryRun, noArgs, oneArg, openSession, splitList, twoArgs, withRecentSignIn, type Context } from "../context.ts"
import { parseAgent, parseAgentRun, parseAgents, parseCreatedRoutine, parseRoutines, type Agent, type Routine } from "../den.ts"
import { CliError } from "../io.ts"
import { field, isRecord, items, optionalText, text } from "../json.ts"
import { microsToUsd, usdToMicros } from "../money.ts"
import { emit, table } from "../output.ts"

const MINE = "/v1/personal-agents"
const EVERYONES = "/v1/org/personal-agents"
const POLICY = "/v1/org/personal-agent-policy"
const MOST_AGENTS_PER_MEMBER = 1_000
const PAGE = 100

function minePath(agent: Agent, rest = ""): string {
  return `${MINE}/${encodeURIComponent(agent.id)}${rest}`
}

function everyonesPath(agent: Agent, rest: string): string {
  return `${EVERYONES}/${encodeURIComponent(agent.id)}${rest}`
}

async function myAgents(context: Context, session: Session): Promise<Agent[]> {
  return parseAgents(await api(context.io, session, "GET", `${MINE}?limit=${PAGE}`)).filter((agent) => agent.state === "active")
}

async function everyonesAgents(context: Context, session: Session): Promise<Agent[]> {
  return parseAgents(await api(context.io, session, "GET", EVERYONES))
}

function matching(agents: Agent[], wanted: string): Agent[] {
  const byId = agents.filter((agent) => agent.id === wanted)
  return byId.length ? byId : agents.filter((agent) => agent.name.toLowerCase() === wanted.toLowerCase())
}

function only(found: Agent[], wanted: string): Agent | undefined {
  if (found.length > 1) throw new CliError("ambiguous_agent", `${found.length} agents are named "${wanted}". Use the id from \`openwork agents list\`.`)
  return found[0]
}

function unknownAgent(wanted: string): CliError {
  return new CliError("unknown_agent", `No agent with the id or name "${wanted}". Run \`openwork agents list\`, or \`openwork agents list --all\` as an admin.`)
}

export async function myAgent(context: Context, session: Session, wanted: string): Promise<Agent> {
  const agent = only(matching(await myAgents(context, session), wanted), wanted)
  if (!agent) throw unknownAgent(wanted)
  return agent
}

async function anyAgent(context: Context, session: Session, wanted: string): Promise<Agent> {
  const agent = only(matching(await everyonesAgents(context, session), wanted), wanted)
  if (!agent) throw unknownAgent(wanted)
  return agent
}

export async function mineOrAnyAgent(context: Context, session: Session, wanted: string): Promise<Agent> {
  const mine = only(matching(await myAgents(context, session), wanted), wanted)
  if (mine) return mine
  try {
    return await anyAgent(context, session, wanted)
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) throw unknownAgent(wanted)
    throw error
  }
}

function budget(agent: Agent): string {
  return agent.budgetMicros === null ? "no limit" : `${microsToUsd(agent.budgetMicros)} a month`
}

function status(agent: Agent): string {
  if (agent.state !== "active") return agent.state
  if (agent.paused) return "paused"
  return agent.overBudget ? "over budget" : "active"
}

function routinesLine(agent: Agent): string {
  return agent.routines.map((routine) => `${routine.name} (${routine.schedule})`).join("; ") || "none"
}

export async function list(context: Context): Promise<void> {
  noArgs(context)
  const session = await openSession(context)
  const agents = context.flags.all ? await everyonesAgents(context, session) : await myAgents(context, session)
  emit(context.io, context.json, { agents }, agents.length
    ? table(["ID", "NAME", "OWNER", "STATUS", "SPENT THIS MONTH", "BUDGET", "ROUTINES"], agents.map((agent) => [agent.id, agent.name, agent.owner, status(agent), microsToUsd(agent.spentMicros), budget(agent), routinesLine(agent)]))
    : context.flags.all ? "The organization has no agents." : "You have no agents. Create one with `openwork agents create <name> --brief <what it does>`.")
}

function briefFromFlags(context: Context): string {
  if (context.flags.brief && context.flags.briefFile) throw new CliError("usage", "Pass --brief or --brief-file, not both.")
  if (context.flags.brief) return context.flags.brief
  if (!context.flags.briefFile) throw new CliError("usage", "Say what the agent does: --brief <text>, or --brief-file <file> for a longer one.")
  try {
    return readFileSync(context.flags.briefFile, "utf8")
  } catch {
    throw new CliError("file_not_found", `Could not read ${context.flags.briefFile}.`)
  }
}

function monthlyBudget(value: string): number | null {
  return value.toLowerCase() === "none" ? null : usdToMicros(value)
}

function connectorsGiven(created: unknown): number {
  const connections = field(field(field(created, "revision"), "toolPolicy"), "connections")
  return isRecord(connections) ? Object.values(connections).filter((rule) => rule === "allow").length : 0
}

/**
 * Create an agent you own. It gets a connector only when you can use that
 * connector yourself and it is connected, so an agent never reaches further
 * than the person who made it.
 */
export async function create(context: Context): Promise<void> {
  const name = oneArg(context, "agent name")
  const connectors = splitList(context.flags.connectors)
  const body = {
    name,
    brief: briefFromFlags(context),
    ...(connectors.length ? { connectorNames: connectors } : {}),
    ...(context.flags.budget === undefined ? {} : { monthlyBudgetMicros: monthlyBudget(context.flags.budget) }),
  }
  const session = await openSession(context)
  if (dryRun(context, "POST", MINE, body)) return
  const answer = await withRecentSignIn(context, session, (current) => api(context.io, current, "POST", MINE, body))
  const agent = parseAgent(answer)
  const given = connectorsGiven(answer)
  emit(context.io, context.json, { ...agent, connectorsAsked: connectors.length, connectorsGiven: given }, [
    `Created the agent ${agent.name} (${agent.id}). Budget: ${budget(agent)}.`,
    ...(connectors.length ? [given >= connectors.length
      ? `It can use ${connectors.join(", ")}.`
      : `It was given ${given} of the ${connectors.length} connectors you named. An agent gets a connector only when you can use it and it is connected; check \`openwork connectors list\`.`] : []),
    `Give it something to do with \`openwork agents schedule ${JSON.stringify(agent.name)} <routine-name> --instructions <text> --at 09:00\`.`,
  ].join("\n"))
}

export async function get(context: Context): Promise<void> {
  const wanted = oneArg(context, "agent id or name")
  const session = await openSession(context)
  const found = await mineOrAnyAgent(context, session, wanted)
  const brief = found.role === null ? null : optionalText(field(await api(context.io, session, "GET", minePath(found)), "revision"), "brief")
  emit(context.io, context.json, { ...found, brief }, [
    `${found.name} (${found.id})`,
    `Owner: ${found.owner ?? "you"}`,
    `Status: ${status(found)}`,
    `Spent this month: ${microsToUsd(found.spentMicros)} of ${budget(found)}`,
    `Routines: ${routinesLine(found)}`,
    ...(brief ? ["", brief] : []),
  ].join("\n"))
}

async function pauseOrResume(context: Context, verb: "pause" | "resume"): Promise<void> {
  const wanted = oneArg(context, "agent id or name")
  const session = await openSession(context)
  const agent = await anyAgent(context, session, wanted)
  const path = everyonesPath(agent, `/${verb}`)
  if (dryRun(context, "POST", path)) return
  const changed = parseAgent(await withRecentSignIn(context, session, (current) => api(context.io, current, "POST", path)))
  emit(context.io, context.json, changed, verb === "pause"
    ? `Paused ${changed.name}. Its routines start no new runs until \`openwork agents resume ${JSON.stringify(changed.name)}\`.`
    : `Resumed ${changed.name}. Its routines run on their schedules again.`)
}

/** Admins only: stop an agent's routines from starting new runs. */
export async function pause(context: Context): Promise<void> {
  await pauseOrResume(context, "pause")
}

export async function resume(context: Context): Promise<void> {
  await pauseOrResume(context, "resume")
}

/**
 * Cap what an agent may spend each month. On your own agent this is your own
 * limit; on someone else's it is the admin's. The lower of the two applies,
 * and an agent over it starts no new runs until the month ends.
 */
export async function setBudget(context: Context): Promise<void> {
  const [wanted, amount] = twoArgs(context, "an agent id or name", "a dollar amount or `none`")
  const body = { monthlyBudgetMicros: monthlyBudget(amount) }
  const session = await openSession(context)
  const agent = await mineOrAnyAgent(context, session, wanted)
  const own = agent.role === "owner"
  const [method, path] = own ? ["PATCH", minePath(agent)] as const : ["PUT", everyonesPath(agent, "/budget")] as const
  if (dryRun(context, method, path, body)) return
  const changed = parseAgent(await withRecentSignIn(context, session, (current) => api(context.io, current, method, path, body)))
  emit(context.io, context.json, changed, body.monthlyBudgetMicros === null
    ? `Removed ${own ? "your" : "the admin's"} limit on ${changed.name}. It may now spend: ${budget(changed)}.`
    : `${changed.name} may spend ${budget(changed)}. Once it reaches that, it starts no new runs until next month.`)
}

function agentLimit(value: string): number | null {
  if (value.toLowerCase() === "none") return null
  const count = Number(value)
  if (!/^\d+$/.test(value) || count < 1 || count > MOST_AGENTS_PER_MEMBER) {
    throw new CliError("usage", `Expected a whole number of agents from 1 to ${MOST_AGENTS_PER_MEMBER}, or \`none\`. Got "${value}".`)
  }
  return count
}

function limitFromPolicy(policy: unknown): number | null {
  const limit = isRecord(policy) ? policy.maxAgentsPerMember : undefined
  if (limit === null || typeof limit === "number") return limit
  throw new CliError("unsupported", "This OpenWork server does not have a limit on agents per member yet.")
}

function limitInWords(limit: number | null): string {
  if (limit === null) return "Members may have any number of agents."
  return `Each member may have ${limit} ${limit === 1 ? "agent" : "agents"}.`
}

/**
 * Show or set how many agents each member may own. The limit counts active
 * agents: someone at it archives one before making another, and agents people
 * already have are kept when the limit is lowered. Admins only.
 */
export async function limit(context: Context): Promise<void> {
  const [wanted, ...rest] = context.args
  if (rest.length) throw new CliError("usage", `Unexpected argument "${rest[0]}".`)
  if (wanted === undefined) {
    const session = await openSession(context)
    const current = limitFromPolicy(await api(context.io, session, "GET", POLICY))
    emit(context.io, context.json, { maxAgentsPerMember: current }, limitInWords(current))
    return
  }
  const body = { maxAgentsPerMember: agentLimit(wanted) }
  const session = await openSession(context)
  if (dryRun(context, "PUT", POLICY, body)) return
  const changed = limitFromPolicy(await withRecentSignIn(context, session, (current) => api(context.io, current, "PUT", POLICY, body)))
  emit(context.io, context.json, { maxAgentsPerMember: changed }, changed === null
    ? limitInWords(changed)
    : `${limitInWords(changed)} Someone at the limit archives an agent before making another; agents people already have are kept.`)
}

function routineByIdOrName(routines: Routine[], wanted: string): Routine {
  const found = routines.filter((routine) => routine.id === wanted || routine.name.toLowerCase() === wanted.toLowerCase())
  if (found.length === 1 && found[0]) return found[0]
  throw new CliError(found.length ? "ambiguous_routine" : "unknown_routine", found.length
    ? `${found.length} routines are named "${wanted}". Use the id from \`openwork agents routines\`.`
    : `This agent has no routine with the id or name "${wanted}". It has: ${routines.map((routine) => routine.name).join(", ") || "none"}.`)
}

/** Start one run now, on top of the schedule. */
export async function run(context: Context): Promise<void> {
  const wanted = oneArg(context, "agent id or name")
  const session = await openSession(context)
  const agent = await myAgent(context, session, wanted)
  const routine = context.flags.routine
    ? routineByIdOrName(parseRoutines(await api(context.io, session, "GET", minePath(agent, "/routines"))), context.flags.routine)
    : undefined
  const body = routine ? { routineId: routine.id } : {}
  if (dryRun(context, "POST", minePath(agent, "/run"), body)) return
  const started = parseAgentRun(await withRecentSignIn(context, session, (current) => api(context.io, current, "POST", minePath(agent, "/run"), body)))
  emit(context.io, context.json, { agent: { id: agent.id, name: agent.name }, ...started }, `Started ${agent.name}: ${started.routine} (run ${started.runId}, ${started.status}).`)
}

export async function archive(context: Context): Promise<void> {
  const wanted = oneArg(context, "agent id or name")
  const session = await openSession(context)
  const agent = await mineOrAnyAgent(context, session, wanted)
  const [method, path] = agent.role === "owner" ? ["DELETE", minePath(agent)] as const : ["POST", everyonesPath(agent, "/archive")] as const
  if (dryRun(context, method, path)) return
  await confirmDestructive(context, `Archive the agent ${agent.name}? Its ${agent.routines.length} routines stop for good. Run history is kept.`)
  await withRecentSignIn(context, session, (current) => api(context.io, current, method, path))
  emit(context.io, context.json, { id: agent.id, name: agent.name, archived: true }, `Archived ${agent.name}. Its routines no longer run.`)
}

export async function routines(context: Context): Promise<void> {
  const wanted = oneArg(context, "agent id or name")
  const session = await openSession(context)
  const agent = await myAgent(context, session, wanted)
  const listed = parseRoutines(await api(context.io, session, "GET", minePath(agent, "/routines")))
  emit(context.io, context.json, { agent: { id: agent.id, name: agent.name }, routines: listed }, listed.length
    ? table(["ID", "NAME", "WHEN", "STATE", "NEXT RUN"], listed.map((routine) => [routine.id, routine.name, routine.schedule, routine.state, routine.nextDueAt]))
    : `${agent.name} has no routines. Add one with \`openwork agents schedule\`.`)
}

const COMPUTER = "computer"

function onOrOff(value: string): boolean {
  const choice = value.toLowerCase()
  if (choice !== "on" && choice !== "off") throw new CliError("usage", `Expected \`on\` or \`off\`. Got "${value}".`)
  return choice === "on"
}

function accessRules(policy: unknown, key: "connections" | "tools"): Record<string, unknown> {
  const rules = field(policy, key)
  return isRecord(rules) ? rules : {}
}

/**
 * Gives an agent a computer of its own to run commands and read files on, or
 * takes it away. It is the agent's own computer, never a member's.
 */
export async function computer(context: Context): Promise<void> {
  const [wanted, choice] = twoArgs(context, "an agent id or name", "`on` or `off`")
  const on = onOrOff(choice)
  const session = await openSession(context)
  const agent = await myAgent(context, session, wanted)
  const offered = items(await api(context.io, session, "GET", minePath(agent, "/tools")), "connections").find((connection) => text(connection, "connectionId") === COMPUTER)
  if (!offered) throw new CliError("agent_computers_off", "Computers for agents are not turned on for this organization.")
  if (field(offered, "lockedByOrganization") === true) throw new CliError("locked_by_organization", "Your organization does not let agents use a computer, so this cannot be changed here.")
  const summary = { id: agent.id, name: agent.name }
  if ((field(offered, "blocked") !== true) === on) {
    emit(context.io, context.json, { agent: summary, computer: on, changed: false, waitingForOwner: false }, `${agent.name} ${on ? "already has its own computer" : "has no computer"}. Nothing changed.`)
    return
  }
  const policy = field(field(await api(context.io, session, "GET", minePath(agent)), "revision"), "toolPolicy")
  const body = { toolPolicy: { connections: { ...accessRules(policy, "connections"), [COMPUTER]: on ? "allow" : "block" }, tools: accessRules(policy, "tools") } }
  if (dryRun(context, "PATCH", minePath(agent), body)) return
  const answer = await withRecentSignIn(context, session, (current) => api(context.io, current, "PATCH", minePath(agent), body))
  if (isRecord(field(answer, "request"))) {
    emit(context.io, context.json, { agent: summary, computer: on, changed: false, waitingForOwner: true, request: field(answer, "request") },
      `Asked ${agent.owner ?? "the owner"} to ${on ? "give" : "take away"} ${agent.name}${on ? "" : "'s"} ${on ? "its own computer" : "computer"}. It changes once they approve.`)
    return
  }
  emit(context.io, context.json, { agent: summary, computer: on, changed: true, waitingForOwner: false }, on
    ? `${agent.name} has its own computer. It can run commands and read files there from its next run.`
    : `${agent.name} no longer has a computer, from its next run.`)
}

type AgentToolRow = { name: string; title: string; write: boolean; access: string; chosen: string | null; lockedByOrganization: boolean }
type AgentConnector = { id: string; name: string; on: boolean; locked: boolean; onlyChosenTools: boolean; tools: AgentToolRow[] }

const CONNECTOR_ID = /^(emc_[0-9a-z]{26}|computer|github-cloud-coding)$/

function sameConnectorName(one: string, other: string): boolean {
  const plain = (name: string) => name.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase()
  return plain(one) === plain(other)
}

async function agentConnectors(context: Context, session: Session, agent: Agent): Promise<AgentConnector[]> {
  return items(await api(context.io, session, "GET", minePath(agent, "/tools")), "connections").map((connection) => ({
    id: text(connection, "connectionId"),
    name: text(connection, "name"),
    on: field(connection, "blocked") !== true,
    locked: field(connection, "lockedByOrganization") === true,
    onlyChosenTools: field(connection, "onlyChosenTools") === true,
    tools: items(connection, "tools").map((tool) => ({
      name: text(tool, "name"),
      title: optionalText(tool, "title") ?? text(tool, "name"),
      write: field(tool, "write") === true,
      access: optionalText(tool, "access") ?? "allow",
      chosen: optionalText(tool, "chosen"),
      lockedByOrganization: field(tool, "lockedByOrganization") === true,
    })),
  }))
}

function connectorUse(connector: AgentConnector): string {
  if (connector.locked) return "blocked by your organization"
  if (!connector.on) return connector.onlyChosenTools ? "chosen tools only" : "no"
  return connector.onlyChosenTools ? "chosen tools only" : "yes"
}

function parseAgentToolPolicy(detail: unknown): { connections: Record<string, "allow" | "ask" | "block">; tools: Record<string, Record<string, "allow" | "ask" | "block">> } {
  const revision = field(detail, "revision")
  const rawPolicy = isRecord(revision) ? field(revision, "toolPolicy") : undefined
  const connections: Record<string, "allow" | "ask" | "block"> = {}
  const tools: Record<string, Record<string, "allow" | "ask" | "block">> = {}
  if (!isRecord(rawPolicy)) return { connections, tools }
  const rawConnections = field(rawPolicy, "connections")
  if (isRecord(rawConnections)) {
    for (const [key, value] of Object.entries(rawConnections)) {
      if (value === "allow" || value === "ask" || value === "block") connections[key] = value
    }
  }
  const rawTools = field(rawPolicy, "tools")
  if (isRecord(rawTools)) {
    for (const [connId, entry] of Object.entries(rawTools)) {
      if (!isRecord(entry)) continue
      const parsed: Record<string, "allow" | "ask" | "block"> = {}
      for (const [toolName, access] of Object.entries(entry)) {
        if (access === "allow" || access === "ask" || access === "block") parsed[toolName] = access
      }
      if (Object.keys(parsed).length > 0) tools[connId] = parsed
    }
  }
  return { connections, tools }
}

async function resolveAgentConnector(context: Context, session: Session, agent: Agent, wanted: string): Promise<AgentConnector> {
  const listed = await agentConnectors(context, session, agent)
  const byId = listed.find((connector) => connector.id === wanted)
  if (byId) return byId
  const found = listed.filter((connector) => sameConnectorName(connector.name, wanted))
  if (found.length === 1 && found[0]) return found[0]
  throw new CliError(found.length ? "ambiguous_connector" : "unknown_connector", found.length
    ? `${found.length} connectors are named "${wanted}". Use the id from \`openwork agents connectors list ${JSON.stringify(agent.name)}\`.`
    : `No connector named "${wanted}" for ${agent.name}. Run \`openwork agents connectors list ${JSON.stringify(agent.name)}\`, or use the connector's id.`)
}

async function connectorToRemove(context: Context, session: Session, agent: Agent, wanted: string): Promise<{ id: string; name: string }> {
  if (CONNECTOR_ID.test(wanted)) return { id: wanted, name: wanted }
  const found = await resolveAgentConnector(context, session, agent, wanted)
  return { id: found.id, name: found.name }
}

async function connectorTools(context: Context, wanted: string, connectorArg: string): Promise<void> {
  const allow = splitList(context.flags.allow)
  const block = splitList(context.flags.block)
  const ask = splitList(context.flags.ask)
  const resetAll = context.flags.all
  const hasMutation = allow.length > 0 || block.length > 0 || ask.length > 0 || resetAll
  if (resetAll && (allow.length > 0 || block.length > 0 || ask.length > 0)) {
    throw new CliError("usage", "Pass --all by itself, or choose tools with --allow, --block or --ask.")
  }
  const session = await openSession(context)
  const agent = await myAgent(context, session, wanted)
  const target = await resolveAgentConnector(context, session, agent, connectorArg)
  if (!hasMutation) {
    emit(context.io, context.json, { agent: { id: agent.id, name: agent.name }, connector: { id: target.id, name: target.name, mode: connectorUse(target) }, tools: target.tools }, target.tools.length
      ? table(["TOOL", "CAN CHANGE THINGS", "ACCESS", "ORG LOCKED"], target.tools.map((tool) => [tool.name, tool.write ? "yes" : "no", tool.access, tool.lockedByOrganization ? "yes" : "no"]))
      : `${target.name} lists no tools for ${agent.name} yet.`)
    return
  }
  if (target.locked) {
    throw new CliError("connector_blocked_by_organization", `${target.name} is blocked for agents by your organization.`)
  }
  const known = new Set(target.tools.map((tool) => tool.name))
  if (known.size > 0) {
    const unknown = [...allow, ...block, ...ask].filter((name) => !known.has(name))
    if (unknown.length > 0) {
      throw new CliError("unknown_tool", `${target.name} has no tool named: ${unknown.join(", ")}. Run \`openwork agents connectors tools ${JSON.stringify(agent.name)} ${JSON.stringify(target.name)}\` to see its tools.`)
    }
  }
  const detail = await api(context.io, session, "GET", minePath(agent))
  const policy = parseAgentToolPolicy(detail)
  const nextConnections: Record<string, "allow" | "ask" | "block"> = { ...policy.connections }
  const nextTools: Record<string, Record<string, "allow" | "ask" | "block">> = {}
  for (const [connId, map] of Object.entries(policy.tools)) nextTools[connId] = { ...map }
  if (resetAll) {
    nextConnections[target.id] = "allow"
    delete nextTools[target.id]
  } else if (allow.length > 0 && block.length === 0 && ask.length === 0) {
    nextConnections[target.id] = "ask"
    nextTools[target.id] = Object.fromEntries(allow.map((name) => [name, "allow" as const]))
  } else {
    if (nextConnections[target.id] === "block") nextConnections[target.id] = "allow"
    const current: Record<string, "allow" | "ask" | "block"> = { ...(nextTools[target.id] ?? {}) }
    for (const name of allow) current[name] = "allow"
    for (const name of ask) current[name] = "ask"
    for (const name of block) current[name] = "block"
    nextTools[target.id] = current
  }
  const body = { toolPolicy: { connections: nextConnections, tools: nextTools } }
  if (dryRun(context, "PATCH", minePath(agent), body)) return
  const answer = await withRecentSignIn(context, session, (current) => api(context.io, current, "PATCH", minePath(agent), body))
  const summary = { id: agent.id, name: agent.name }
  const request = field(answer, "request")
  if (isRecord(request)) {
    emit(context.io, context.json, { agent: summary, connector: { id: target.id, name: target.name }, waitingForOwner: true, request },
      `Asked ${agent.owner ?? "the owner"} to update ${target.name} tools on ${agent.name}. It changes once they approve.`)
    return
  }
  const mode = resetAll ? "all tools" : allow.length > 0 && block.length === 0 && ask.length === 0 ? `chosen tools only (${allow.length})` : "updated tool rules"
  emit(context.io, context.json, { agent: summary, connector: { id: target.id, name: target.name }, mode, toolPolicy: body.toolPolicy, waitingForOwner: false },
    resetAll
      ? `${agent.name} can use all tools on ${target.name} from its next run.`
      : allow.length > 0 && block.length === 0 && ask.length === 0
        ? `${agent.name} can use only ${allow.length} chosen ${allow.length === 1 ? "tool" : "tools"} on ${target.name}: ${allow.join(", ")}.`
        : `Updated ${target.name} tool rules on ${agent.name}.`)
}

export async function connectors(context: Context): Promise<void> {
  const [verb, wanted, connector, ...rest] = context.args
  if (verb !== "add" && verb !== "remove" && verb !== "list" && verb !== "tools") throw new CliError("usage", "Expected `add`, `remove`, `list` or `tools`.")
  if (!wanted) throw new CliError("usage", "Expected an agent id or name.")
  if (verb === "list") {
    if (connector !== undefined) throw new CliError("usage", `Unexpected argument "${connector}".`)
    const session = await openSession(context)
    const agent = await myAgent(context, session, wanted)
    const listed = await agentConnectors(context, session, agent)
    emit(context.io, context.json, { agent: { id: agent.id, name: agent.name }, connectors: listed }, listed.length
      ? table(["ID", "NAME", "AGENT CAN USE"], listed.map((entry) => [entry.id, entry.name, connectorUse(entry)]))
      : `${agent.name} has no connectors to use. See yours with \`openwork connectors list\`.`)
    return
  }
  if (!connector || rest.length) throw new CliError("usage", "Expected an agent id or name and a connector id or name.")
  if (verb === "tools") {
    await connectorTools(context, wanted, connector)
    return
  }
  const adding = verb === "add"
  const session = await openSession(context)
  const agent = await myAgent(context, session, wanted)
  const target = adding ? { id: connector, name: connector } : await connectorToRemove(context, session, agent, connector)
  const [method, path, body] = adding
    ? ["POST", minePath(agent, "/connectors"), CONNECTOR_ID.test(connector) ? { connectionId: connector } : { name: connector }] as const
    : ["DELETE", minePath(agent, `/connectors/${encodeURIComponent(target.id)}`), undefined] as const
  if (dryRun(context, method, path, body)) return
  const answer = await withRecentSignIn(context, session, (current) => api(context.io, current, method, path, body))
  const summary = { id: agent.id, name: agent.name }
  const request = field(answer, "request")
  if (isRecord(request)) {
    emit(context.io, context.json, { agent: summary, connector: { id: adding ? null : target.id, name: target.name }, enabled: adding, changed: false, waitingForOwner: true, request },
      `Asked ${agent.owner ?? "the owner"} to ${adding ? "add" : "remove"} ${target.name} ${adding ? "to" : "from"} ${agent.name}. It changes once they approve.`)
    return
  }
  const changed = field(answer, "changed") === true
  const name = optionalText(answer, "name") ?? target.name
  const result = { agent: summary, connector: { id: optionalText(answer, "connectionId") ?? target.id, name }, enabled: adding, changed, waitingForOwner: false }
  if (!changed) {
    emit(context.io, context.json, result, `${agent.name} ${adding ? "can already use" : "does not use"} ${name}. Nothing changed.`)
    return
  }
  emit(context.io, context.json, result, adding
    ? `${agent.name} can use ${name} from its next run. A tool that changes something still asks first.`
    : `${agent.name} can no longer use ${name}, from its next run.`)
}

const DAYS: Record<string, number> = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 }
const DAY_GROUPS: Record<string, number[]> = { weekdays: [1, 2, 3, 4, 5], weekends: [0, 6] }

export function daysOfWeek(value: string): number[] {
  const days = splitList(value).flatMap((entry) => {
    const lower = entry.toLowerCase()
    const day = DAY_GROUPS[lower] ?? (/^(sun|mon|tues?|wed(nes)?|thu(rs?)?|fri|sat(ur)?)(day)?s?$/.test(lower) ? [DAYS[lower.slice(0, 3)]] : undefined)
    if (!day) throw new CliError("usage", `"${entry}" is not a day. Use names such as fri or mon,wed,fri, or weekdays.`)
    return day
  }).filter((day) => day !== undefined)
  return [...new Set(days)].sort((a, b) => a - b)
}

export function timeOfDay(value: string | undefined): { hour: number; minute: number } {
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(value ?? "")
  if (!match) throw new CliError("usage", "Say when it runs: --at HH:MM on a 24-hour clock, such as --at 16:00.")
  return { hour: Number(match[1]), minute: Number(match[2]) }
}

/**
 * Give an agent a routine: instructions that run on a schedule in OpenWork
 * Cloud. Without --on it runs every day. The time is in --timezone, or this
 * computer's zone.
 */
export async function schedule(context: Context): Promise<void> {
  const [wanted, name] = twoArgs(context, "an agent id or name", "a name for the routine")
  if (!context.flags.instructions) throw new CliError("usage", "Say what the routine does each time: --instructions <text>.")
  const schedule = () => {
    if (context.flags.eventOnly) {
      if ([context.flags.at, context.flags.on, context.flags.timezone].some((value) => value !== undefined)) throw new CliError("usage", "--event-only does not take --at, --on or --timezone.")
      return { kind: "event" }
    }
    const timezone = context.flags.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone
    const time = timeOfDay(context.flags.at)
    const days = context.flags.on && context.flags.on.toLowerCase() !== "daily" ? daysOfWeek(context.flags.on) : []
    return days.length ? { kind: "weekly", timezone, daysOfWeek: days, ...time } : { kind: "daily", timezone, ...time }
  }
  const body = { name, instructions: context.flags.instructions, schedule: schedule() }
  const session = await openSession(context)
  const agent = await myAgent(context, session, wanted)
  if (dryRun(context, "POST", minePath(agent, "/routines"), body)) return
  const answer = await withRecentSignIn(context, session, (current) => api(context.io, current, "POST", minePath(agent, "/routines"), body))
  if (isRecord(field(answer, "request"))) {
    emit(context.io, context.json, { agent: { id: agent.id, name: agent.name }, waitingForOwner: true, request: field(answer, "request") }, `Asked ${agent.owner ?? "the owner"} to approve the routine "${name}" on ${agent.name}. It runs once they do.`)
    return
  }
  const routine = parseCreatedRoutine(answer)
  emit(context.io, context.json, { agent: { id: agent.id, name: agent.name }, waitingForOwner: false, routine }, `${agent.name} runs "${routine.name}" ${routine.schedule}${routine.nextDueAt ? `. Next run: ${routine.nextDueAt}` : ""}.`)
}

const SLACK_CHANNEL_ID = /^[CG][A-Z0-9]{1,63}$/
const SLACK_CHANNEL_NAME = /^#?[a-z0-9._-]{1,80}$/i
const INVITE_FIRST = "Invite the bot to the channel in Slack first: /invite @openwork"

function validateSlackChannel(raw: string): string {
  const channel = raw.trim()
  if (!SLACK_CHANNEL_ID.test(channel) && !SLACK_CHANNEL_NAME.test(channel)) {
    throw new CliError("usage", "Give the Slack channel by #name (such as #accounting-help) or by id (such as C0123ABCD).")
  }
  if (/^D[A-Z0-9]{1,63}$/.test(channel)) {
    throw new CliError("usage", "Give a public or private Slack channel (#name or C.../G... id), not a direct message.")
  }
  return channel
}

function slackChannelFromFlags(context: Context): string {
  return validateSlackChannel(context.flags.channel ?? "")
}

function slackChannelIds(listed: unknown): string[] {
  return items(listed, "channels").map((channel) => text(channel, "channelId"))
}

function slackChannelLabel(channel: unknown): string {
  const id = text(channel, "channelId")
  const name = optionalText(channel, "channelName")
  return name ? `#${name} (${id})` : id
}

async function addAgentToSlackChannel(context: Context, wanted: string, channelRef: string): Promise<void> {
  const session = await openSession(context)
  const agent = await myAgent(context, session, wanted)
  const path = minePath(agent, "/slack-channels")
  const displayName = context.flags.as?.trim()
  const body = {
    ...(SLACK_CHANNEL_ID.test(channelRef) ? { channelId: channelRef } : { channel: channelRef }),
    ...(displayName ? { displayName } : {}),
  }
  if (dryRun(context, "POST", path, body)) return
  const added = await withRecentSignIn(context, session, (current) => api(context.io, current, "POST", path, body))
  const label = slackChannelLabel(added)
  const postsAs = optionalText(added, "displayName") ?? agent.name
  emit(context.io, context.json, { agent: { id: agent.id, name: agent.name }, channel: added },
    `Mentions of the bot in ${label} now go to ${agent.name} and reply as "${postsAs}". Only people who can use the agent are let through. ${INVITE_FIRST}`)
}

export async function channel(context: Context): Promise<void> {
  const [wanted, target] = twoArgs(context, "an agent id or name", "a Slack channel (#name or id)")
  await addAgentToSlackChannel(context, wanted, validateSlackChannel(target))
}

export async function slackList(context: Context): Promise<void> {
  const wanted = oneArg(context, "agent id or name")
  const session = await openSession(context)
  const agent = await myAgent(context, session, wanted)
  const listed = await api(context.io, session, "GET", minePath(agent, "/slack-channels"))
  const channels = items(listed, "channels")
  emit(context.io, context.json, { agent: { id: agent.id, name: agent.name }, channels }, channels.length
    ? table(["CHANNEL", "NAME", "POSTS AS", "ADDED"], channels.map((entry) => [
      text(entry, "channelId"),
      optionalText(entry, "channelName") ? `#${optionalText(entry, "channelName")}` : "—",
      optionalText(entry, "displayName") ?? agent.name,
      text(entry, "addedAt").slice(0, 10),
    ]))
    : `${agent.name} is in no Slack channel. Add one with \`openwork agents channel ${JSON.stringify(agent.name)} "#accounting-help"\`. ${INVITE_FIRST}`)
}

export async function slackPosting(context: Context): Promise<void> {
  const [wanted, access] = twoArgs(context, "agent id or name", "allow, ask or block")
  const team = context.flags.team?.trim() ?? ""
  const channel = context.flags.channel?.trim() ?? ""
  if (!/^T[A-Z0-9]{8,}$/.test(team) || !/^C[A-Z0-9]{8,}$/.test(channel) || !["allow", "ask", "block"].includes(access)) {
    throw new CliError("usage", "Choose allow, ask or block and pass a Slack workspace ID (--team T0123ABCD) and channel ID (--channel C0123ABCD).")
  }
  const session = await openSession(context)
  const agent = await myAgent(context, session, wanted)
  const name = `slack_post:${agent.id}:${team}:${channel}`
  if (name.length > 128) throw new CliError("usage", "Check the Slack workspace and channel IDs.")
  if (access !== "block") {
    const connector = (await agentConnectors(context, session, agent)).find((entry) => entry.id === "openwork")
    const bot = connector?.tools.find((tool) => tool.name === "slack_send_as_bot")
    if (!bot || bot.access === "block" || bot.lockedByOrganization || connector?.locked) {
      throw new CliError("permission_denied", "Enable the OpenWork Slack messaging tool for this agent and check organization restrictions first.")
    }
  }
  const path = minePath(agent)
  const detail = await api(context.io, session, "GET", path)
  const policy = parseAgentToolPolicy(detail)
  const body = { toolPolicy: { ...policy, tools: { ...policy.tools, openwork: { ...policy.tools.openwork, [name]: access } } } }
  if (dryRun(context, "PATCH", path, body)) return
  const answer = await withRecentSignIn(context, session, (current) => api(context.io, current, "PATCH", path, body))
  const request = field(answer, "request")
  const destination = `${agent.name} posting as OpenWork to ${channel} in Slack workspace ${team}`
  emit(context.io, context.json, { agent: agent.id, sender: "OpenWork", team, channel, access, waitingForOwner: isRecord(request) },
    isRecord(request) ? `Requested ${access} for ${destination}. Waiting for owner approval.`
      : `Set ${access} for ${destination}.${access === "block" ? "" : " The Slack messaging tool must also allow the send. Invite @openwork to the channel before scheduling."}`)
}

export async function slackAdd(context: Context): Promise<void> {
  const wanted = oneArg(context, "agent id or name")
  await addAgentToSlackChannel(context, wanted, slackChannelFromFlags(context))
}

export async function slackRemove(context: Context): Promise<void> {
  const wanted = oneArg(context, "agent id or name")
  const channelRef = slackChannelFromFlags(context)
  const session = await openSession(context)
  const agent = await myAgent(context, session, wanted)
  const path = minePath(agent, `/slack-channels/${encodeURIComponent(channelRef.replace(/^#/, ""))}`)
  if (dryRun(context, "DELETE", path)) return
  await confirmDestructive(context, `Take ${agent.name} out of the Slack channel ${channelRef}? Mentions there stop going to this agent.`)
  const left = await withRecentSignIn(context, session, (current) => api(context.io, current, "DELETE", path))
  emit(context.io, context.json, { agent: { id: agent.id, name: agent.name }, channels: items(left, "channels") },
    `Took ${agent.name} out of ${channelRef}. It is in ${slackChannelIds(left).length} Slack channels now.`)
}
