import { readFileSync } from "node:fs"
import { api, ApiError } from "../api.ts"
import type { Session } from "../config.ts"
import { dryRun, noArgs, oneArg, openSession, splitList, withRecentSignIn, type Context } from "../context.ts"
import { parseConnectorPresets, parseConnectorTools, parseConnectors, parseCreatedConnector, parseOrgDetails, parseToolPermissionRules, parseWrittenToolRules, type Connector, type ConnectorPreset, type ConnectorTools } from "../den.ts"
import { audienceFromFlags, describeAccess, describeAudience, type Audience } from "../directory.ts"
import { CliError } from "../io.ts"
import { field, optionalText } from "../json.ts"
import { emit, table } from "../output.ts"

const AUTH_TYPES = ["oauth", "apikey", "none"]
const MOST_TOOLS_IN_A_POLICY = 500
const TOOL_PERMISSIONS = "/v1/org/tool-permissions"
const MAX_WRITTEN_RULES_LENGTH = 4000
const CATALOG_NOTE = "This is the sample catalog because this account has not connected the connector yet."
const CATALOG_COVERAGE_NOTE = "Tools the sample catalog does not list are not covered until someone connects the connector."

function connectionPath(connector: Connector, rest = ""): string {
  return `/v1/mcp-connections/${encodeURIComponent(connector.id)}${rest}`
}

async function manageableConnectors(context: Context, session: Session): Promise<Connector[]> {
  return parseConnectors(await api(context.io, session, "GET", "/v1/mcp-connections?scope=manageable"))
}

function connectorByIdOrName(connectors: Connector[], wanted: string): Connector {
  const byId = connectors.find((connector) => connector.id === wanted)
  if (byId) return byId
  const named = connectors.filter((connector) => connector.name.toLowerCase() === wanted.toLowerCase())
  if (named.length === 1 && named[0]) return named[0]
  throw new CliError(named.length ? "ambiguous_connector" : "unknown_connector", named.length
    ? `${named.length} connectors are named "${wanted}". Use the id from \`openwork connectors list\`.`
    : `No connector with the id or name "${wanted}". Run \`openwork connectors list\`.`)
}

function accessBody(audience: Audience) {
  return { orgWide: audience.everyone, teamIds: audience.teams.map((team) => team.id), memberIds: audience.members.map((member) => member.id) }
}

function signIn(connector: Connector): string {
  if (connector.authType === "none") return "none"
  return `${connector.authType === "oauth" ? "sign-in" : "key"}, ${connector.credentialMode === "per_member" ? "each person" : "shared"}`
}

function status(connector: Connector): string {
  if (connector.setupRequired) return "needs setup"
  if (connector.credentialMode === "per_member") return "ready"
  return connector.connected || connector.authType === "none" ? "ready" : "not connected"
}

export async function list(context: Context): Promise<void> {
  noArgs(context)
  const session = await openSession(context)
  const details = parseOrgDetails(await api(context.io, session, "GET", "/v1/org"))
  const connectors = await manageableConnectors(context, session)
  emit(context.io, context.json, { connectors }, connectors.length
    ? table(["ID", "NAME", "SIGN-IN", "STATUS", "WHO CAN USE IT"], connectors.map((connector) => [connector.id, connector.name, signIn(connector), status(connector), connector.access ? describeAccess(details, connector.access) : null]))
    : "No connectors. Add one with `openwork connectors add <name>`; `openwork connectors presets` lists the ones OpenWork knows.")
}

export async function presets(context: Context): Promise<void> {
  noArgs(context)
  const session = await openSession(context)
  const known = parseConnectorPresets(await api(context.io, session, "GET", "/v1/mcp-connections/presets"))
  emit(context.io, context.json, { presets: known }, table(["NAME", "SERVICE", "SIGN-IN", "URL"], known.map((preset) => [preset.id, preset.name, preset.authType === "oauth" ? "sign-in" : preset.authType === "apikey" ? "key" : "none", preset.url])))
}

function presetByIdOrName(known: ConnectorPreset[], wanted: string): ConnectorPreset | undefined {
  const lower = wanted.toLowerCase()
  return known.find((preset) => preset.id === lower || preset.name.toLowerCase() === lower)
}

/**
 * Add a connector the organization can use. A name OpenWork knows (`slack`,
 * `github`, `notion`…) needs nothing else; any other server needs --url and
 * --auth. A sign-in connector is added so each person signs in with their own
 * account, unless --credentials shared says one account serves everyone. A key
 * is never passed here: the API refuses one from a command line, and a person
 * enters it in OpenWork.
 */
export async function add(context: Context): Promise<void> {
  const wanted = oneArg(context, "connector name")
  const session = await openSession(context)
  const details = parseOrgDetails(await api(context.io, session, "GET", "/v1/org"))
  const audience = audienceFromFlags(context, details)
  const preset = context.flags.url ? undefined : presetByIdOrName(parseConnectorPresets(await api(context.io, session, "GET", "/v1/mcp-connections/presets")), wanted)
  if (!preset && !context.flags.url) {
    throw new CliError("unknown_connector", `OpenWork has no connector named "${wanted}". Pass its address with --url and how it signs in with --auth, or pick one from \`openwork connectors presets\`.`)
  }
  const authType = context.flags.auth ?? preset?.authType
  if (!authType || !AUTH_TYPES.includes(authType)) throw new CliError("usage", "--auth is oauth (people sign in), apikey (a key) or none.")
  const credentials = context.flags.credentials ?? (authType === "oauth" ? "personal" : "shared")
  if (credentials !== "personal" && credentials !== "shared") throw new CliError("usage", "--credentials is personal (each person signs in) or shared (one account for everyone).")
  const body = {
    name: context.flags.name ?? preset?.name ?? wanted,
    url: context.flags.url ?? preset?.url,
    authType,
    credentialMode: credentials === "personal" ? "per_member" : "shared",
    access: accessBody(audience),
  }
  if (dryRun(context, "POST", "/v1/mcp-connections", body)) return
  const created = parseCreatedConnector(await withRecentSignIn(context, session, (current) => api(context.io, current, "POST", "/v1/mcp-connections", body)))
  const whatIsLeft = created.nextStep
    ?? (created.oauthClientRequired ? "An admin must add this service's OAuth app in OpenWork before anyone can sign in."
      : created.credentialMode === "per_member" ? "Each person signs in the first time they use it."
        : created.authType === "none" ? null : "Connect the shared account in OpenWork.")
  emit(context.io, context.json, created, [
    `Added ${created.name} (${created.id}) for ${describeAudience(audience)}.`,
    ...(whatIsLeft ? [whatIsLeft] : []),
    ...(created.signInLink && created.authType !== "none" ? [`Sign in: ${created.signInLink}`] : []),
  ].join("\n"))
}

/** Replace who can use a connector. */
export async function access(context: Context): Promise<void> {
  const wanted = oneArg(context, "connector id or name")
  const session = await openSession(context)
  const details = parseOrgDetails(await api(context.io, session, "GET", "/v1/org"))
  const audience = audienceFromFlags(context, details)
  const connector = connectorByIdOrName(await manageableConnectors(context, session), wanted)
  const body = { access: accessBody(audience) }
  if (dryRun(context, "PUT", connectionPath(connector, "/access"), body)) return
  await withRecentSignIn(context, session, (current) => api(context.io, current, "PUT", connectionPath(connector, "/access"), body))
  emit(context.io, context.json, { id: connector.id, name: connector.name, access: body.access }, `${connector.name} can now be used by ${describeAudience(audience)}.`)
}

type ToolRuleSubject = { kind: "organization"; id: null; label: string } | { kind: "team" | "member"; id: string; label: string }

function hasNamedAudience(context: Context): boolean {
  return splitList(context.flags.teams).length > 0 || splitList(context.flags.members).length > 0
}

async function requireCloudToolPermissions(context: Context, session: Session): Promise<unknown> {
  const org = await api(context.io, session, "GET", "/v1/org")
  if (field(field(org, "deploymentCapabilities"), "deployment") !== "cloud") {
    throw new CliError("tool_rules_unavailable", "Tool rules require a server that identifies itself as OpenWork Cloud.")
  }
  return org
}

async function resolveToolRuleSubjects(context: Context, session: Session): Promise<ToolRuleSubject[]> {
  const named = hasNamedAudience(context)
  if (!named && !context.flags.everyone) return []
  const org = await requireCloudToolPermissions(context, session)
  if (!named) return [{ kind: "organization", id: null, label: "everyone" }]
  const details = parseOrgDetails(org)
  const { teams, members } = audienceFromFlags(context, details)
  return [
    ...teams.map((team): ToolRuleSubject => ({ kind: "team", id: team.id, label: `team ${team.name}` })),
    ...members.map((member): ToolRuleSubject => ({ kind: "member", id: member.id, label: member.email })),
  ]
}

function toolPermissionsApi(context: Context, session: Session, method: "GET" | "PUT", path: string, body?: unknown): Promise<unknown> {
  return api(context.io, session, method, path, body).catch((error: unknown) => {
    if (error instanceof ApiError && error.status === 404) {
      if (error.code === "feature_disabled" && field(error.details, "feature") === "toolPermissions") {
        throw new CliError("feature_disabled", "Tool rules are not turned on for this organization. A platform admin can turn them on.")
      }
      if (error.code === "not_found") {
        throw new CliError("not_found", "Tool rules are not available on this server. They are available on OpenWork Cloud.")
      }
    }
    throw error
  })
}

async function listConnectorTools(context: Context, session: Session, connector: Connector): Promise<ConnectorTools> {
  const body = await api(context.io, session, "GET", connectionPath(connector, "/tools?fallback=catalog")).catch((error: unknown) => {
    if (error instanceof ApiError && error.status === 409 && error.code === "connection_not_ready") {
      const reason = optionalText(error.details, "message")
      throw new CliError("connection_not_ready", `${connector.name} cannot list its tools yet. ${reason ?? "Connect it in OpenWork first."} Then run this again.`)
    }
    throw error
  })
  return parseConnectorTools(body)
}

function emitToolResult(context: Context, source: ConnectorTools["source"], data: object, readable: string, coverage = false): void {
  const notes = source === "catalog" ? [CATALOG_NOTE, ...(coverage ? [CATALOG_COVERAGE_NOTE] : [])] : []
  emit(context.io, context.json, { ...data, ...(source ? { source } : {}) }, [readable, ...notes].join("\n"))
}

async function scopedToolRules(context: Context, session: Session, connector: Connector, subjects: ToolRuleSubject[]) {
  const existing = parseToolPermissionRules(await toolPermissionsApi(context, session, "GET", `${TOOL_PERMISSIONS}?connectionId=${encodeURIComponent(connector.id)}`))
  const subjectIds = new Set(subjects.map((subject) => `${subject.kind}:${subject.id}`))
  return existing.filter((rule) => subjectIds.has(`${rule.subjectKind}:${rule.subjectId}`))
}

async function putToolRules(
  context: Context,
  session: Session,
  connector: Connector,
  subjects: ToolRuleSubject[],
  updates: readonly { toolName: string; rule: "allow" | "ask" | "block" | null }[],
): Promise<boolean> {
  const path = `${TOOL_PERMISSIONS}/rule`
  const payloads = subjects.flatMap((subject) =>
    updates.map((update) => ({
      subject: subject.kind === "organization" ? { kind: subject.kind } : { kind: subject.kind, id: subject.id },
      connectionId: connector.id,
      toolName: update.toolName,
      rule: update.rule,
    })),
  )
  if (dryRun(context, "PUT", path, payloads.length === 1 ? payloads[0] : payloads)) return false
  for (const body of payloads) {
    await withRecentSignIn(context, session, (current) => {
      session = current
      return toolPermissionsApi(context, current, "PUT", path, body)
    })
  }
  return true
}

export async function tools(context: Context): Promise<void> {
  const wanted = oneArg(context, "connector id or name")
  const allow = splitList(context.flags.allow)
  const block = splitList(context.flags.block)
  const ask = splitList(context.flags.ask)
  const reset = context.flags.reset
  const hasMutation = allow.length > 0 || block.length > 0 || ask.length > 0 || reset
  if (reset && (allow.length > 0 || block.length > 0 || ask.length > 0)) {
    throw new CliError("usage", "Pass --reset by itself, or choose tools with --allow, --block or --ask.")
  }
  if (hasMutation && !context.flags.everyone && !hasNamedAudience(context)) {
    throw new CliError("usage", "Say who these tool rules are for: --everyone, --teams <ids-or-names> or --members <emails>.")
  }
  const session = await openSession(context)
  const connector = connectorByIdOrName(await manageableConnectors(context, session), wanted)
  const subjects = await resolveToolRuleSubjects(context, session)
  const listed = await listConnectorTools(context, session, connector)
  const off = new Set(listed.policy.disabledTools)

  if (subjects.length === 0) {
    const rows = listed.tools.map((tool) => ({ name: tool.name, readOnly: tool.readOnly, enabled: !listed.policy.allDisabled && !off.has(tool.name) }))
    emitToolResult(context, listed.source, { id: connector.id, name: connector.name, tools: rows }, rows.length
      ? table(["TOOL", "CAN CHANGE THINGS", "ALLOWED"], rows.map((tool) => [tool.name, tool.readOnly ? "no" : "yes", tool.enabled ? "yes" : "no"]))
      : `${connector.name} lists no tools yet. Connect it first.`)
    return
  }

  const scoped = await scopedToolRules(context, session, connector, subjects)
  const who = subjects.map((subject) => subject.label).join(", ")

  if (!hasMutation) {
    emitToolResult(context, listed.source, { id: connector.id, name: connector.name, subjects, rules: scoped }, scoped.length
      ? table(["WHO", "TOOL", "RULE"], scoped.map((rule) => [rule.subjectKind === "organization" ? "everyone" : rule.subjectName || rule.subjectId, rule.toolName, rule.rule]))
      : `No tool rules on ${connector.name} for ${who}.`)
    return
  }

  const known = new Set(listed.tools.map((tool) => tool.name))
  if (known.size > 0) {
    const unknown = [...allow, ...block, ...ask].filter((name) => !known.has(name))
    if (unknown.length > 0) {
      throw new CliError("unknown_tool", `${connector.name} has no tool named: ${unknown.join(", ")}. Run \`openwork connectors tools ${wanted}\`.`)
    }
  }

  if (reset) {
    const toClear = [...new Set(scoped.map((rule) => rule.toolName))]
    if (!toClear.length) {
      emitToolResult(context, listed.source, { id: connector.id, name: connector.name, subjects, cleared: 0 }, `No tool rules to clear on ${connector.name} for ${who}.`)
      return
    }
    const sent = await putToolRules(context, session, connector, subjects, toClear.map((toolName) => ({ toolName, rule: null })))
    if (!sent) return
    emitToolResult(context, listed.source, { id: connector.id, name: connector.name, subjects, cleared: toClear.length }, `Cleared ${toClear.length} tool ${toClear.length === 1 ? "rule" : "rules"} on ${connector.name} for ${who}.`)
    return
  }

  const updates: { toolName: string; rule: "allow" | "ask" | "block" | null }[] = []
  const allowsSubset = allow.length > 0 && block.length === 0 && ask.length === 0
  if (allowsSubset) {
    if (!listed.tools.length) {
      throw new CliError("no_tools_listed", `${connector.name} lists no tools yet, so OpenWork cannot restrict it to a subset. Connect it, then run this again.`)
    }
    const allowedSet = new Set(allow)
    for (const tool of listed.tools) {
      if (allowedSet.has(tool.name)) updates.push({ toolName: tool.name, rule: "allow" })
      else if (!off.has(tool.name) && !listed.policy.allDisabled) updates.push({ toolName: tool.name, rule: "block" })
    }
  } else {
    for (const toolName of allow) updates.push({ toolName, rule: "allow" })
    for (const toolName of ask) updates.push({ toolName, rule: "ask" })
    for (const toolName of block) updates.push({ toolName, rule: "block" })
  }
  const sent = await putToolRules(context, session, connector, subjects, updates)
  if (!sent) return
  emitToolResult(context, listed.source, { id: connector.id, name: connector.name, subjects, updates },
    allowsSubset
      ? `Restricted ${connector.name} for ${who} to ${allow.length} ${allow.length === 1 ? "tool" : "tools"}: ${allow.join(", ")}.`
      : `Updated ${updates.length} tool ${updates.length === 1 ? "rule" : "rules"} on ${connector.name} for ${who}.`, allowsSubset)
}

export async function readOnly(context: Context): Promise<void> {
  const wanted = oneArg(context, "connector id or name")
  const session = await openSession(context)
  const connector = connectorByIdOrName(await manageableConnectors(context, session), wanted)
  const subjects = await resolveToolRuleSubjects(context, session)
  const listed = await listConnectorTools(context, session, connector)
  if (!listed.tools.length) throw new CliError("no_tools_listed", `${connector.name} lists no tools yet, so there is nothing to turn off. Connect it, then run this again.`)
  const readers = listed.tools.filter((tool) => tool.readOnly)
  const writers = listed.tools.filter((tool) => !tool.readOnly).map((tool) => tool.name)
  if (!readers.length) throw new CliError("read_only_unknown", `${connector.name} does not mark any of its ${listed.tools.length} tools as read-only, so OpenWork cannot tell which are safe. Nothing was changed. See them with \`openwork connectors tools ${wanted}\`.`)
  if (writers.length > MOST_TOOLS_IN_A_POLICY) throw new CliError("too_many_tools", `${connector.name} has ${writers.length} tools that can change something; a connector's rules hold at most ${MOST_TOOLS_IN_A_POLICY}. Nothing was changed.`)
  if (subjects.length > 0) {
    const sent = await putToolRules(context, session, connector, subjects, writers.map((toolName) => ({ toolName, rule: "block" })))
    if (!sent) return
    const who = subjects.map((subject) => subject.label).join(", ")
    emitToolResult(context, listed.source, { id: connector.id, name: connector.name, subjects, readOnly: true, allowed: readers.map((tool) => tool.name), turnedOff: writers },
      `${connector.name} is read-only for ${who}: ${readers.length} tools allowed, ${writers.length} that can change something turned off.`, true)
    return
  }
  const listedNames = new Set(listed.tools.map((tool) => tool.name))
  const alreadyOffOutsideTheCatalog = listed.source === "catalog" ? listed.policy.disabledTools.filter((name) => !listedNames.has(name)) : []
  const body = { allDisabled: false, disabledTools: [...alreadyOffOutsideTheCatalog, ...writers] }
  if (dryRun(context, "PUT", connectionPath(connector, "/tool-policy"), body)) return
  await withRecentSignIn(context, session, (current) => api(context.io, current, "PUT", connectionPath(connector, "/tool-policy"), body))
  const summary = `${connector.name} is read-only: ${readers.length} tools allowed, ${writers.length} that can change something turned off.`
  emitToolResult(context, listed.source, { id: connector.id, name: connector.name, readOnly: true, allowed: readers.map((tool) => tool.name), turnedOff: writers },
    listed.source === "catalog" ? summary : `${summary} A tool the service adds later is allowed until you run this again.`, true)
}

export async function readWrite(context: Context): Promise<void> {
  const wanted = oneArg(context, "connector id or name")
  const session = await openSession(context)
  const connector = connectorByIdOrName(await manageableConnectors(context, session), wanted)
  const subjects = await resolveToolRuleSubjects(context, session)
  if (subjects.length > 0) {
    const scoped = await scopedToolRules(context, session, connector, subjects)
    const toClear = [...new Set(scoped.map((rule) => rule.toolName))]
    const who = subjects.map((subject) => subject.label).join(", ")
    if (!toClear.length) {
      emit(context.io, context.json, { id: connector.id, name: connector.name, subjects, readOnly: false, cleared: 0 }, `${connector.name} already has no per-team or per-person tool restrictions for ${who}.`)
      return
    }
    const sent = await putToolRules(context, session, connector, subjects, toClear.map((toolName) => ({ toolName, rule: null })))
    if (!sent) return
    emit(context.io, context.json, { id: connector.id, name: connector.name, subjects, readOnly: false, cleared: toClear.length },
      `Cleared ${toClear.length} tool ${toClear.length === 1 ? "restriction" : "restrictions"} on ${connector.name} for ${who}.`)
    return
  }
  const body = { allDisabled: false, disabledTools: [] }
  if (dryRun(context, "PUT", connectionPath(connector, "/tool-policy"), body)) return
  await withRecentSignIn(context, session, (current) => api(context.io, current, "PUT", connectionPath(connector, "/tool-policy"), body))
  emit(context.io, context.json, { id: connector.id, name: connector.name, readOnly: false }, `${connector.name} allows every tool again.`)
}

function readRulesFile(path: string): string {
  try {
    return readFileSync(path, "utf8").replace(/\r?\n$/, "")
  } catch (error) {
    throw new CliError("file_read_failed", `Could not read "${path}": ${error instanceof Error ? error.message : String(error)}`)
  }
}

export async function writtenRules(context: Context): Promise<void> {
  noArgs(context)
  const { set, file, clear } = context.flags
  const chosen = [set !== undefined, file !== undefined, clear].filter(Boolean).length
  if (chosen > 1) throw new CliError("usage", "Pass only one of --set, --file or --clear.")
  const rules = file !== undefined ? readRulesFile(file) : clear ? "" : set
  if (rules !== undefined && rules.length > MAX_WRITTEN_RULES_LENGTH) {
    throw new CliError("usage", `Written tool rules can be at most ${MAX_WRITTEN_RULES_LENGTH} characters. Shorten the text and try again.`)
  }
  const session = await openSession(context)
  if (rules === undefined) {
    await requireCloudToolPermissions(context, session)
    const writtenRules = parseWrittenToolRules(await toolPermissionsApi(context, session, "GET", TOOL_PERMISSIONS))
    emit(context.io, context.json, { writtenRules }, writtenRules || "No written tool rules. Use `openwork connectors written-rules --set <text>` to add them.")
    return
  }
  const path = `${TOOL_PERMISSIONS}/written-rules`
  const body = { rules }
  if (dryRun(context, "PUT", path, body)) return
  await requireCloudToolPermissions(context, session)
  const writtenRules = parseWrittenToolRules(await withRecentSignIn(context, session, (current) => toolPermissionsApi(context, current, "PUT", path, body)))
  emit(context.io, context.json, { writtenRules }, writtenRules ? "Updated the organization's written tool rules." : "Cleared the organization's written tool rules.")
}
