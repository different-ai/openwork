import { DenAuthError, DenRequestError, denRequest, isRecord, type DenSession, type Fetch } from "../den.ts"
import type { AgentSpendSummary, AgentToolAccessSummary, Audience, ConnectorToolSummary, MemberSpendSummary, OrgSnapshot } from "./model.ts"

type Item<Key extends keyof OrgSnapshot> = OrgSnapshot[Key] extends readonly (infer Entry)[] ? Entry : never

export interface OrgGraphLoad {
  readonly enabled: boolean
  readonly snapshot: OrgSnapshot | null
  readonly partial: readonly string[]
}

const COMPUTER_PAGES = 4
const AGENT_PAGES = 5
const AGENT_PAGE_SIZE = 100
const ROUTINE_AGENTS = 20
const ROUTINE_PAGE_SIZE = 100
const TOOL_CATALOGS = 8
const TOOL_CATALOG_TIMEOUT_MS = 4_000
const ADMIN_ROLES = new Set(["owner", "admin"])
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]


const AVAILABILITY: Record<string, string> = {
  online: "Online",
  paused: "Paused",
  needs_setup: "Needs setup",
  offline: "Offline",
  unknown: "Unknown",
}

const INSTANCE_STATUS: Record<string, string> = {
  provisioning: "Starting",
  healthy: "Running",
  failed: "Failed",
  stopped: "Stopped",
}

function text(value: unknown, key: string): string {
  const found = isRecord(value) ? value[key] : undefined
  return typeof found === "string" ? found : ""
}

function record(value: unknown, key: string): Record<string, unknown> {
  const found = isRecord(value) ? value[key] : undefined
  return isRecord(found) ? found : {}
}

function items(value: unknown, key: string): unknown[] {
  const found = isRecord(value) ? value[key] : undefined
  return Array.isArray(found) ? found : []
}

function strings(value: unknown, key: string): string[] {
  return items(value, key).filter((entry): entry is string => typeof entry === "string" && entry.length > 0)
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values.filter((value) => value.length > 0))]
}

function dollars(microUsd: unknown): string {
  const amount = typeof microUsd === "number" && Number.isFinite(microUsd) ? microUsd / 1_000_000 : 0
  return amount.toLocaleString("en-US", { style: "currency", currency: "USD" })
}

function count(value: unknown, key: string): number {
  const found = isRecord(value) ? value[key] : undefined
  return typeof found === "number" && Number.isFinite(found) ? found : 0
}

function clock(hour: number, minute: number): string {
  return `${hour}:${String(minute).padStart(2, "0")}`
}

function days(schedule: unknown): string {
  const listed = items(schedule, "daysOfWeek").filter((day): day is number => typeof day === "number" && day >= 0 && day <= 6)
  if (listed.length === 0 || listed.length === 7) return "Every day"
  if (listed.join() === "1,2,3,4,5") return "Weekdays"
  return listed.map((day) => DAYS[day]).join(", ")
}

export function describeSchedule(schedule: unknown): string {
  const kind = text(schedule, "kind")
  if (kind === "daily") return `Every day at ${clock(count(schedule, "hour"), count(schedule, "minute"))}`
  if (kind === "weekly") return `${days(schedule)} at ${clock(count(schedule, "hour"), count(schedule, "minute"))}`
  if (kind === "interval") {
    const every = count(schedule, "everyHours")
    return `${days(schedule)}, every ${every === 1 ? "hour" : `${every} hours`} from ${clock(count(schedule, "startHour"), 0)} to ${clock(count(schedule, "endHour"), 0)}`
  }
  if (kind === "calendar") return text(schedule, "edge") === "start" ? "Around the start of each meeting" : "Around the end of each meeting"
  if (kind === "once") return "Once"
  return ""
}

function moment(value: unknown, timezone: string): string {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return ""
  const options: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }
  try {
    return new Date(value).toLocaleString("en-US", { ...options, timeZone: timezone || undefined })
  } catch {
    return new Date(value).toLocaleString("en-US", options)
  }
}

function readRoutine(entry: unknown): Item<"routines"> | null {
  const automation = record(entry, "automation")
  const id = text(automation, "id")
  const state = text(automation, "state")
  if (!id || state === "archived" || text(automation, "archivedAt") || count(automation, "archivedAt") > 0) return null
  const revision = record(entry, "revision")
  const schedule = record(revision, "schedule")
  const timezone = text(schedule, "timezone")
  const when = describeSchedule(schedule)
  const next = moment(automation.nextDueAt, timezone)
  const last = moment(automation.latestRunAt, timezone)
  const target = text(revision, "executionTarget")
  return {
    id,
    name: text(automation, "name"),
    ownerMemberId: text(automation, "ownerMemberId") || null,
    agentId: text(automation, "agentId") || null,
    paused: state !== "active",
    facts: [
      ...(state === "needs_attention" ? [["Status", "Needs attention"] as const] : []),
      ...(when ? [["Runs", when] as const] : []),
      ...(timezone ? [["Time zone", timezone] as const] : []),
      ...(next ? [["Next run", next] as const] : []),
      ...(last ? [["Last run", last] as const] : []),
      ["Runs on", target === "cloud" ? "OpenWork Cloud" : "Desktop"],
    ],
  }
}

function headcount(amount: number): string {
  return `${amount} ${amount === 1 ? "person" : "people"}`
}

function readPermissionSets(body: unknown, members: readonly Item<"members">[]): Item<"permissionSets">[] {
  const sets: Item<"permissionSets">[] = []
  for (const set of items(body, "sets")) {
    const id = text(set, "id")
    if (!id) continue
    const kind = text(set, "kind")
    const applies = record(set, "appliesTo")
    const teamIds = unique(items(set, "teams").map((team) => text(team, "id")))
    const direct = unique(strings(set, "directMemberIds"))
    const adminTeamIds = unique(items(applies, "adminTeams").map((team) => text(team, "id")))
    const admins = members.filter((member) => member.role === "admin").map((member) => member.id)
    const audience: Audience = kind === "member_default"
      ? { everyone: true, teamIds: [], memberIds: [] }
      : kind === "admin_default"
        ? { everyone: false, teamIds: adminTeamIds, memberIds: admins }
        : { everyone: false, teamIds: kind === "team" ? teamIds : [], memberIds: direct }
    const appliesTo = kind === "member_default" ? "Everyone"
      : kind === "admin_default" ? `Admins (${headcount(count(applies, "directAdminCount"))})`
        : kind === "super_admin_default" ? `Super admins (${headcount(count(applies, "superAdminCount"))})`
          : kind === "billing_manager_default" ? `Billing managers (${headcount(direct.length)})`
            : headcount(count(applies, "memberCount") + direct.length)
    sets.push({
      id,
      name: text(set, "name"),
      audience,
      facts: [["Applies to", appliesTo], ["Allows", `${count(set, "allowedCount")} permissions`]],
    })
  }
  return sets
}

export const GRAPH_FEATURE = "orgGraph"

export function graphEnabled(org: unknown): boolean {
  return record(org, "features")[GRAPH_FEATURE] === true
}

export async function readOrg(fetcher: Fetch, session: DenSession, signal?: AbortSignal): Promise<unknown> {
  return denRequest(fetcher, session, "/v1/org", { signal })
}

function readPeople(org: unknown) {
  const teams: Item<"teams">[] = []
  const membership = new Map<string, string[]>()
  for (const team of items(org, "teams")) {
    const id = text(team, "id")
    if (!id) continue
    teams.push({ id, name: text(team, "name") })
    for (const memberId of strings(team, "memberIds")) {
      const list = membership.get(memberId) ?? []
      list.push(id)
      membership.set(memberId, list)
    }
  }
  const members: Item<"members">[] = []
  for (const member of items(org, "members")) {
    const id = text(member, "id")
    if (!id) continue
    const user = record(member, "user")
    members.push({
      id,
      name: text(user, "name"),
      email: text(user, "email"),
      role: isRecord(member) && member.isOwner === true ? "owner" : text(member, "effectiveRole") || text(member, "role") || "member",
      teamIds: unique(membership.get(id) ?? []),
    })
  }
  const invitations: Item<"invitations">[] = []
  for (const invitation of items(org, "invitations")) {
    const id = text(invitation, "id")
    const status = text(invitation, "status")
    if (!id || (status && status !== "pending")) continue
    invitations.push({ id, email: text(invitation, "email"), teamIds: [] })
  }
  return { teams, members, invitations }
}

function readComputers(pages: readonly unknown[]): Item<"computers">[] {
  const computers = new Map<string, Item<"computers">>()
  const claimed = new Set<string>()
  for (const page of pages) {
    for (const device of items(page, "devices")) {
      const id = text(device, "id")
      if (!id || text(device, "removedAt")) continue
      const computerId = text(device, "computerId")
      if (computerId) claimed.add(computerId)
      const owner = record(device, "owner")
      const availability = text(device, "availability")
      const sharedDevice = isRecord(device) && device.shared === true
      computers.set(`device:${id}`, {
        id,
        name: text(device, "label"),
        ownerMemberId: sharedDevice || owner.former === true ? null : text(owner, "memberId") || null,
        kind: sharedDevice ? "Shared" : text(device, "kind") === "vm" ? "Cloud" : "Desktop",
        state: AVAILABILITY[availability] ?? "Unknown",
        idle: availability !== "online",
      })
    }
  }
  for (const page of pages) {
    for (const instance of items(page, "instances")) {
      const id = text(instance, "id")
      if (!id || claimed.has(id) || computers.has(`instance:${id}`)) continue
      const status = text(instance, "status")
      computers.set(`instance:${id}`, {
        id,
        name: text(instance, "name"),
        ownerMemberId: text(record(instance, "owner"), "memberId") || null,
        kind: text(instance, "destination") === "local" ? "Local" : "Cloud",
        state: INSTANCE_STATUS[status] ?? "Unknown",
        idle: status !== "healthy" && status !== "provisioning",
      })
    }
  }
  return [...computers.values()]
}

function readModels(body: unknown): Item<"models">[] {
  const models: Item<"models">[] = []
  for (const provider of items(body, "inferenceProviders")) {
    const id = text(provider, "id")
    if (!id) continue
    const grants = items(provider, "accessGrants").map((grant) => record(grant, "audience"))
    const modelIds = unique([...strings(provider, "modelIds"), ...items(provider, "modelGroups").flatMap((group) => strings(group, "modelIds"))])
    const status = text(provider, "status")
    models.push({
      id,
      name: text(provider, "name"),
      audience: {
        everyone: grants.some((grant) => grant.type === "organization"),
        teamIds: unique(grants.map((grant) => (grant.type === "team" ? text(grant, "teamId") : ""))),
        memberIds: unique(grants.map((grant) => (grant.type === "member" ? text(grant, "memberId") : ""))),
      },
      facts: [
        ["Models", modelIds.length > 0 ? String(modelIds.length) : "All supported"],
        ...(status && status !== "active" ? [["State", "Turned off"] as const] : []),
      ],
    })
  }
  return models
}

function readLimits(body: unknown): Item<"limits">[] {
  const limits: Item<"limits">[] = []
  for (const policy of items(body, "policies")) {
    const id = text(policy, "id")
    if (!id || text(policy, "archivedAt")) continue
    const assignments = items(policy, "assignments")
    const ruleItems = items(policy, "limits")
    const firstRule = ruleItems[0]
    const amountMicroUsd = isRecord(firstRule) && typeof firstRule.costLimitMicroUsd === "number" ? firstRule.costLimitMicroUsd : null
    const timeframe = isRecord(firstRule) ? text(firstRule, "timeframe") || "month" : null
    const providerId = text(policy, "providerId") || null
    const amounts = ruleItems.map((limit) => `${dollars(isRecord(limit) ? limit.costLimitMicroUsd : 0)} a ${text(limit, "timeframe") || "month"}`)
    limits.push({
      id,
      name: text(policy, "name"),
      audience: {
        everyone: assignments.some((assignment) => isRecord(assignment) && assignment.organization === true),
        teamIds: unique(assignments.map((assignment) => text(assignment, "teamId"))),
        memberIds: unique(assignments.map((assignment) => text(assignment, "memberId"))),
      },
      ...(providerId ? { providerId } : {}),
      ...(amountMicroUsd !== null ? { amountMicroUsd } : {}),
      ...(timeframe ? { timeframe } : {}),
      facts: amounts.length > 0 ? [["Each person may spend", amounts.join(", ")]] : [],
    })
  }
  return limits
}

function readConnectorToolSummary(connection: unknown): ConnectorToolSummary | undefined {
  const summary = record(connection, "toolPolicySummary")
  if (typeof summary.allDisabled !== "boolean" && typeof summary.disabledToolCount !== "number") return undefined
  const totalToolCount = typeof summary.totalToolCount === "number" ? summary.totalToolCount : null
  return {
    allDisabled: summary.allDisabled === true,
    disabledToolCount: typeof summary.disabledToolCount === "number" && Number.isFinite(summary.disabledToolCount) ? summary.disabledToolCount : 0,
    ...(totalToolCount !== null ? { totalToolCount } : {}),
  }
}

interface ToolCatalog {
  readonly names: ReadonlySet<string>
  readonly disabled: ReadonlySet<string>
  readonly allDisabled: boolean
}

function readToolCatalog(body: unknown): ToolCatalog | null {
  const names = new Set(items(body, "tools").map((tool) => text(tool, "name")).filter((name) => name.length > 0))
  if (names.size === 0) return null
  const policy = record(body, "policy")
  return {
    names,
    disabled: new Set(strings(policy, "disabledTools").filter((name) => names.has(name))),
    allDisabled: policy.allDisabled === true,
  }
}

function readConnectors(body: unknown, viewerMemberId: string | null): Item<"connectors">[] {
  const connectors: Item<"connectors">[] = []
  for (const connection of items(body, "connections")) {
    const id = text(connection, "id")
    if (!id) continue
    const access = isRecord(connection) && isRecord(connection.access) ? connection.access : null
    const audience: Audience = access
      ? { everyone: access.orgWide === true, teamIds: unique(strings(access, "teamIds")), memberIds: unique(strings(access, "memberIds")) }
      : { everyone: false, teamIds: [], memberIds: viewerMemberId ? [viewerMemberId] : [] }
    const rawMode = text(connection, "credentialMode")
    const credentialMode = rawMode === "per_member" || rawMode === "shared" ? rawMode : undefined
    const connected = isRecord(connection) && typeof connection.connected === "boolean" ? connection.connected : undefined
    const connectedMemberIds = isRecord(connection) && Array.isArray(connection.connectedMemberIds)
      ? unique(strings(connection, "connectedMemberIds"))
      : undefined
    const toolPolicy = readConnectorToolSummary(connection)
    connectors.push({
      id,
      name: text(connection, "name"),
      audience,
      ...(credentialMode ? { credentialMode } : {}),
      ...(connected !== undefined ? { connected } : {}),
      ...(connectedMemberIds ? { connectedMemberIds } : {}),
      ...(toolPolicy ? { toolPolicy } : {}),
    })
  }
  return connectors
}

function readAgentToolPolicy(entry: unknown): AgentToolAccessSummary | undefined {
  const raw = isRecord(entry) && isRecord(entry.toolPolicy)
    ? entry.toolPolicy
    : record(record(entry, "revision"), "toolPolicy")
  const rawConnections = record(raw, "connections")
  const rawTools = record(raw, "tools")
  const connections: Record<string, "allow" | "ask" | "block"> = {}
  for (const [id, access] of Object.entries(rawConnections)) {
    if (access === "allow" || access === "ask" || access === "block") connections[id] = access
  }
  const tools: Record<string, Record<string, "allow" | "ask" | "block">> = {}
  for (const [connectionId, entryTools] of Object.entries(rawTools)) {
    if (!isRecord(entryTools)) continue
    const parsed: Record<string, "allow" | "ask" | "block"> = {}
    for (const [toolName, access] of Object.entries(entryTools)) {
      if (access === "allow" || access === "ask" || access === "block") parsed[toolName] = access
    }
    if (Object.keys(parsed).length > 0) tools[connectionId] = parsed
  }
  if (Object.keys(connections).length === 0 && Object.keys(tools).length === 0) return undefined
  return { connections, tools }
}

function readAgentSpend(entry: unknown): AgentSpendSummary | undefined {
  const spend = record(entry, "spend")
  if (typeof spend.monthMicros !== "number") return undefined
  const budgetMicros = typeof spend.budgetMicros === "number" && Number.isFinite(spend.budgetMicros) ? spend.budgetMicros : null
  return {
    monthMicros: Number.isFinite(spend.monthMicros) ? spend.monthMicros : 0,
    budgetMicros,
    overBudget: spend.overBudget === true,
  }
}

function readAgent(entry: unknown): Item<"agents"> | null {
  const agent = isRecord(entry) && isRecord(entry.agent) ? entry.agent : entry
  const id = text(agent, "id")
  if (!id || text(agent, "archivedAt")) return null
  const state = text(agent, "state")
  if (state && state !== "active") return null
  const toolPolicy = readAgentToolPolicy(entry)
  const connections = toolPolicy?.connections ?? {}
  const audience = record(entry, "audience")
  const routines = isRecord(entry) && typeof entry.routineCount === "number" ? entry.routineCount : null
  const spend = readAgentSpend(entry)
  return {
    id,
    name: text(agent, "name"),
    ownerMemberId: text(agent, "ownerMemberId") || null,
    paused: text(agent, "pausedAt").length > 0,
    connectorIds: unique([
      ...Object.entries(connections).flatMap(([connectionId, access]) => (access === "block" ? [] : [connectionId])),
      ...Object.keys(toolPolicy?.tools ?? {}).filter((connectionId) => connections[connectionId] !== "block"),
    ]),
    audience: {
      everyone: audience.organization === true,
      teamIds: unique(items(audience, "teams").map((team) => text(team, "teamId"))),
      memberIds: unique(items(entry, "sharedWith").map((share) => text(share, "memberId"))),
    },
    ...(toolPolicy ? { toolPolicy } : {}),
    ...(spend ? { spend } : {}),
    facts: routines === null ? [] : [["Routines", String(routines)]],
  }
}

function readMemberSpend(body: unknown, fallbackMemberId: string): MemberSpendSummary | null {
  if (!isRecord(body)) return null
  const rawState = text(body, "state")
  const state = rawState === "unlimited" || rawState === "within_limit" || rawState === "over_limit" || rawState === "blocked" ? rawState : null
  if (!state) return null
  const memberId = text(body, "memberId") || fallbackMemberId
  const collect = (list: unknown[], providerId?: string | null) =>
    list.flatMap((entry) => {
      if (!isRecord(entry)) return []
      const allowanceMicroUsd = count(entry, "allowanceMicroUsd")
      const usedMicroUsd = count(entry, "usedMicroUsd")
      const policyId = text(entry, "policyId")
      if (!policyId) return []
      const entryProvider = text(entry, "providerId") || providerId || null
      return [{
        policyId,
        timeframe: text(entry, "timeframe") || "month",
        allowanceMicroUsd,
        usedMicroUsd,
        resetAt: text(entry, "resetAt"),
        hardLimit: entry.hardLimit === true,
        ...(entryProvider ? { providerId: entryProvider } : {}),
      }]
    })
  const buckets = [
    ...collect(items(body, "buckets")),
    ...items(body, "providers").flatMap((provider) => collect(items(provider, "buckets"), text(provider, "providerId") || null)),
  ]
  return { memberId, state, buckets }
}

export async function loadOrgGraph(fetcher: Fetch, session: DenSession, signal?: AbortSignal): Promise<OrgGraphLoad> {
  const org = await readOrg(fetcher, session, signal)
  if (!graphEnabled(org)) return { enabled: false, snapshot: null, partial: [] }

  const organization = record(org, "organization")
  const currentMember = record(org, "currentMember")
  const viewerMemberId = text(currentMember, "id") || null
  const permissions = new Set(strings(currentMember, "permissions"))
  const admin = currentMember.isOwner === true || ADMIN_ROLES.has(text(currentMember, "role"))
  const get = (path: string) => denRequest(fetcher, session, path, { signal })

  const partial: string[] = []
  const attempt = async <Result>(part: string, fallback: Result, run: () => Promise<Result>): Promise<Result> => {
    try {
      return await run()
    } catch (error) {
      if (error instanceof DenAuthError || signal?.aborted) throw error
      if (error instanceof DenRequestError && (error.status === 403 || error.status === 404)) return fallback
      partial.push(part)
      return fallback
    }
  }

  const computers = !permissions.has("computers.view") ? Promise.resolve<Item<"computers">[]>([]) : attempt("computers", [], async () => {
    const pages: unknown[] = []
    for (let page = 1; page <= COMPUTER_PAGES; page++) {
      const body = await get(`/v1/org/computers?page=${page}&instancePage=${page}`)
      pages.push(body)
      const seen = page * 50
      const total = isRecord(body) && typeof body.total === "number" ? body.total : 0
      const instancesTotal = isRecord(body) && typeof body.instancesTotal === "number" ? body.instancesTotal : 0
      if (seen >= total && seen >= instancesTotal) break
    }
    return readComputers(pages)
  })

  const models = !permissions.has("gateway_providers.view") ? Promise.resolve<Item<"models">[]>([])
    : attempt("models", [], async () => readModels(await get("/v1/inference-providers?scope=manageable")))

  const limits = !permissions.has("gateway_limits.view") ? Promise.resolve<Item<"limits">[]>([])
    : attempt("limits", [], async () => readLimits(await get("/v1/gateway/usage-limit-policies")))

  const connectors = attempt<Item<"connectors">[]>("connectors", [], async () => {
    if (permissions.has("connections.view")) {
      try {
        return readConnectors(await get("/v1/mcp-connections?scope=manageable"), viewerMemberId)
      } catch (error) {
        if (!(error instanceof DenRequestError) || error.status !== 403) throw error
      }
    }
    return readConnectors(await get("/v1/mcp-connections"), viewerMemberId).map((connector) => ({
      ...connector,
      audience: { everyone: false, teamIds: [], memberIds: viewerMemberId ? [viewerMemberId] : [] },
    }))
  })

  let maxAgentsPerMember: number | null = null
  const withRoutines = new Set<string>()
  const noteRoutines = (entry: unknown, agent: Item<"agents">) => {
    if (count(entry, "routineCount") > 0) withRoutines.add(agent.id)
  }
  const agents = attempt<Item<"agents">[]>("agents", [], async () => {
    const found = new Map<string, Item<"agents">>()
    let cursor = ""
    for (let page = 0; page < AGENT_PAGES; page++) {
      const body = await get(`/v1/personal-agents?limit=${AGENT_PAGE_SIZE}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`)
      for (const entry of items(body, "items")) {
        const agent = readAgent(entry)
        if (!agent) continue
        found.set(agent.id, agent)
        noteRoutines(entry, agent)
      }
      cursor = text(body, "nextCursor")
      if (!cursor) break
    }
    if (admin) {
      const everyone = await get("/v1/org/personal-agents").catch((error: unknown) => {
        if (error instanceof DenRequestError && (error.status === 403 || error.status === 404)) return null
        throw error
      })
      const policy = record(everyone, "policy")
      if (typeof policy.maxAgentsPerMember === "number" && Number.isFinite(policy.maxAgentsPerMember)) {
        maxAgentsPerMember = policy.maxAgentsPerMember
      }
      for (const entry of items(everyone, "items")) {
        const agent = readAgent(entry)
        if (!agent) continue
        const existing = found.get(agent.id)
        if (!existing) {
          found.set(agent.id, agent)
        } else if (!existing.spend && agent.spend) {
          found.set(agent.id, { ...existing, spend: agent.spend })
        }
        noteRoutines(entry, agent)
      }
    }
    return [...found.values()]
  })

  const people = readPeople(org)

  const routines = attempt<Item<"routines">[]>("scheduled tasks", [], async () => {
    const found = new Map<string, Item<"routines">>()
    const keep = (body: unknown) => {
      for (const entry of items(body, "items")) {
        const routine = readRoutine(entry)
        if (routine && !found.has(routine.id)) found.set(routine.id, routine)
      }
    }
    keep(await get(`/v1/automations?limit=${ROUTINE_PAGE_SIZE}`))
    const owned = new Set([...found.values()].map((routine) => routine.agentId))
    const others = (await agents).filter((agent) => withRoutines.has(agent.id) && !owned.has(agent.id)).slice(0, ROUTINE_AGENTS)
    const bodies = await Promise.all(others.map((agent) => get(`/v1/personal-agents/${encodeURIComponent(agent.id)}/routines`).catch((error: unknown) => {
      if (error instanceof DenRequestError && (error.status === 403 || error.status === 404)) return null
      throw error
    })))
    for (const body of bodies) keep(body)
    return [...found.values()]
  })

  const permissionSets = !permissions.has("permissions.view") ? Promise.resolve<Item<"permissionSets">[]>([])
    : attempt("permission sets", [], async () => readPermissionSets(await get("/v1/permissions/sets"), people.members))

  const [computerList, modelList, limitList, connectorList, agentList, routineList, permissionSetList] = await Promise.all([computers, models, limits, connectors, agents, routines, permissionSets])

  const toolRules = admin && record(org, "deploymentCapabilities").deployment === "cloud" && connectorList.length > 0
    ? await attempt("tool rules", null, () => get("/v1/org/tool-permissions"))
    : null
  const enrichedConnectors = await (async () => {
    const memberOverridesByConn = new Map<string, Map<string, { allDisabled: boolean; blocked: Set<string> }>>()
    const apply = (connId: string, memberId: string, toolName: string, rule: string) => {
      if (rule !== "block" && rule !== "ask") return
      let byMember = memberOverridesByConn.get(connId)
      if (!byMember) memberOverridesByConn.set(connId, byMember = new Map())
      let entry = byMember.get(memberId)
      if (!entry) byMember.set(memberId, entry = { allDisabled: false, blocked: new Set() })
      if (toolName === "*" && rule === "block") entry.allDisabled = true
      else entry.blocked.add(toolName)
    }
    for (const rule of items(toolRules, "rules")) {
      const connId = text(rule, "connectionId")
      const toolName = text(rule, "toolName")
      const access = text(rule, "rule")
      const subject = record(rule, "subject")
      const kind = text(subject, "kind")
      const subjectId = text(subject, "id")
      if (!connId || !toolName) continue
      if (kind === "member" && subjectId) apply(connId, subjectId, toolName, access)
      else if (kind === "team" && subjectId) {
        for (const member of people.members) {
          if (member.teamIds.includes(subjectId)) apply(connId, member.id, toolName, access)
        }
      }
    }
    const narrowed = connectorList.filter((connector) => {
      if (connector.connected === false || connector.toolPolicy?.allDisabled) return false
      if ((connector.toolPolicy?.disabledToolCount ?? 0) > 0) return true
      if (memberOverridesByConn.has(connector.id)) return true
      return agentList.some((agent) => Object.values(agent.toolPolicy?.tools[connector.id] ?? {}).some((rule) => rule !== "allow"))
    }).slice(0, TOOL_CATALOGS)
    const catalogs = new Map<string, ToolCatalog>()
    const found = await Promise.all(narrowed.map((connector) => denRequest(fetcher, session, `/v1/mcp-connections/${encodeURIComponent(connector.id)}/tools`, {
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(TOOL_CATALOG_TIMEOUT_MS)]) : AbortSignal.timeout(TOOL_CATALOG_TIMEOUT_MS),
    }).then(readToolCatalog, (error: unknown) => {
      if (error instanceof DenAuthError || signal?.aborted) throw error
      return null
    })))
    for (const [index, catalog] of found.entries()) {
      const connector = narrowed[index]
      if (connector && catalog) catalogs.set(connector.id, catalog)
    }
    return connectorList.map((connector) => {
      const byMember = memberOverridesByConn.get(connector.id)
      const catalog = catalogs.get(connector.id)
      if (!catalog && (!byMember || byMember.size === 0)) return connector
      const toolPolicy: ConnectorToolSummary | undefined = catalog
        ? { allDisabled: connector.toolPolicy?.allDisabled ?? catalog.allDisabled, disabledToolCount: catalog.disabled.size, totalToolCount: catalog.names.size }
        : connector.toolPolicy
      const memberToolOverrides: Record<string, ConnectorToolSummary> = {}
      for (const [memberId, entry] of byMember ?? []) {
        memberToolOverrides[memberId] = catalog
          ? {
            allDisabled: entry.allDisabled,
            disabledToolCount: [...catalog.names].filter((name) => catalog.disabled.has(name) || entry.blocked.has(name)).length,
            totalToolCount: catalog.names.size,
          }
          : { allDisabled: entry.allDisabled, disabledToolCount: entry.blocked.size }
      }
      return {
        ...connector,
        ...(toolPolicy ? { toolPolicy } : {}),
        ...(byMember && byMember.size > 0 ? { memberToolOverrides } : {}),
      }
    })
  })()

  const memberSpend: MemberSpendSummary[] = []
  if (limitList.length > 0 && permissions.has("gateway_limits.view")) {
    const targets = people.members.slice(0, 30)
    for (let index = 0; index < targets.length; index += 6) {
      const batch = targets.slice(index, index + 6)
      const bodies = await Promise.all(batch.map((member) => get(`/v1/gateway/usage-limits/members/${encodeURIComponent(member.id)}`).catch((error: unknown) => {
        if (error instanceof DenRequestError && (error.status === 403 || error.status === 404)) return null
        return null
      })))
      for (const [offset, body] of bodies.entries()) {
        const target = batch[offset]
        if (!target || !body) continue
        const parsed = readMemberSpend(body, target.id)
        if (parsed) memberSpend.push(parsed)
      }
    }
  } else if (limitList.length > 0 && viewerMemberId) {
    const body = await get("/v1/gateway/usage-limits/me").catch(() => null)
    const parsed = body ? readMemberSpend(body, viewerMemberId) : null
    if (parsed) memberSpend.push(parsed)
  }

  return {
    enabled: true,
    partial,
    snapshot: {
      org: { id: text(organization, "id"), name: text(organization, "name") },
      viewerMemberId,
      ...(maxAgentsPerMember !== null ? { maxAgentsPerMember } : {}),
      members: people.members,
      teams: people.teams,
      invitations: people.invitations,
      agents: agentList,
      connectors: enrichedConnectors,
      models: modelList,
      computers: computerList,
      limits: limitList,
      ...(memberSpend.length > 0 ? { memberSpend } : {}),
      routines: routineList,
      permissionSets: permissionSetList,
    },
  }
}
