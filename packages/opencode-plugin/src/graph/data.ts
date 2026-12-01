import { DenAuthError, DenRequestError, denRequest, isRecord, type DenSession, type Fetch } from "../den.ts"
import type { Audience, OrgSnapshot } from "./model.ts"

type Item<Key extends keyof OrgSnapshot> = OrgSnapshot[Key] extends readonly (infer Entry)[] ? Entry : never

export interface OrgGraphLoad {
  readonly enabled: boolean
  readonly snapshot: OrgSnapshot | null
  readonly partial: readonly string[]
}

const COMPUTER_PAGES = 4
const AGENT_PAGES = 5
const AGENT_PAGE_SIZE = 100
const ADMIN_ROLES = new Set(["owner", "admin"])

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
    const amounts = items(policy, "limits").map((limit) => `${dollars(isRecord(limit) ? limit.costLimitMicroUsd : 0)} a ${text(limit, "timeframe") || "month"}`)
    limits.push({
      id,
      name: text(policy, "name"),
      audience: {
        everyone: assignments.some((assignment) => isRecord(assignment) && assignment.organization === true),
        teamIds: unique(assignments.map((assignment) => text(assignment, "teamId"))),
        memberIds: unique(assignments.map((assignment) => text(assignment, "memberId"))),
      },
      facts: amounts.length > 0 ? [["Each person may spend", amounts.join(", ")]] : [],
    })
  }
  return limits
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
    connectors.push({ id, name: text(connection, "name"), audience })
  }
  return connectors
}

function readAgent(entry: unknown): Item<"agents"> | null {
  const agent = isRecord(entry) && isRecord(entry.agent) ? entry.agent : entry
  const id = text(agent, "id")
  if (!id || text(agent, "archivedAt")) return null
  const state = text(agent, "state")
  if (state && state !== "active") return null
  const connections = record(record(record(entry, "revision"), "toolPolicy"), "connections")
  const audience = record(entry, "audience")
  const routines = isRecord(entry) && typeof entry.routineCount === "number" ? entry.routineCount : null
  return {
    id,
    name: text(agent, "name"),
    ownerMemberId: text(agent, "ownerMemberId") || null,
    paused: text(agent, "pausedAt").length > 0,
    connectorIds: Object.entries(connections).flatMap(([connectionId, access]) => (access === "block" ? [] : [connectionId])),
    audience: {
      everyone: audience.organization === true,
      teamIds: unique(items(audience, "teams").map((team) => text(team, "teamId"))),
      memberIds: unique(items(entry, "sharedWith").map((share) => text(share, "memberId"))),
    },
    facts: routines === null ? [] : [["Routines", String(routines)]],
  }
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

  const agents = attempt<Item<"agents">[]>("agents", [], async () => {
    const found = new Map<string, Item<"agents">>()
    let cursor = ""
    for (let page = 0; page < AGENT_PAGES; page++) {
      const body = await get(`/v1/personal-agents?limit=${AGENT_PAGE_SIZE}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`)
      for (const entry of items(body, "items")) {
        const agent = readAgent(entry)
        if (agent) found.set(agent.id, agent)
      }
      cursor = text(body, "nextCursor")
      if (!cursor) break
    }
    if (admin) {
      const everyone = await get("/v1/org/personal-agents").catch((error: unknown) => {
        if (error instanceof DenRequestError && (error.status === 403 || error.status === 404)) return null
        throw error
      })
      for (const entry of items(everyone, "items")) {
        const agent = readAgent(entry)
        if (agent && !found.has(agent.id)) found.set(agent.id, agent)
      }
    }
    return [...found.values()]
  })

  const people = readPeople(org)
  const [computerList, modelList, limitList, connectorList, agentList] = await Promise.all([computers, models, limits, connectors, agents])
  return {
    enabled: true,
    partial,
    snapshot: {
      org: { id: text(organization, "id"), name: text(organization, "name") },
      viewerMemberId,
      members: people.members,
      teams: people.teams,
      invitations: people.invitations,
      agents: agentList,
      connectors: connectorList,
      models: modelList,
      computers: computerList,
      limits: limitList,
    },
  }
}
