export const NODE_KINDS = ["org", "team", "member", "invite", "agent", "connector", "model", "computer", "limit", "routine", "permission"] as const
export type NodeKind = (typeof NODE_KINDS)[number]

export interface Audience {
  readonly everyone: boolean
  readonly teamIds: readonly string[]
  readonly memberIds: readonly string[]
}

export type Facts = readonly (readonly [string, string])[]

export interface OrgSnapshot {
  readonly org: { readonly id: string; readonly name: string }
  readonly viewerMemberId: string | null
  readonly members: readonly { readonly id: string; readonly name: string; readonly email: string; readonly role: string; readonly teamIds: readonly string[] }[]
  readonly teams: readonly { readonly id: string; readonly name: string }[]
  readonly invitations: readonly { readonly id: string; readonly email: string; readonly teamIds: readonly string[] }[]
  readonly agents: readonly { readonly id: string; readonly name: string; readonly ownerMemberId: string | null; readonly paused: boolean; readonly connectorIds: readonly string[]; readonly audience: Audience; readonly facts?: Facts }[]
  readonly connectors: readonly { readonly id: string; readonly name: string; readonly audience: Audience; readonly facts?: Facts }[]
  readonly models: readonly { readonly id: string; readonly name: string; readonly audience: Audience; readonly facts?: Facts }[]
  readonly computers: readonly { readonly id: string; readonly name: string; readonly ownerMemberId: string | null; readonly kind: string; readonly state: string; readonly idle: boolean }[]
  readonly limits: readonly { readonly id: string; readonly name: string; readonly audience: Audience; readonly facts?: Facts }[]
  readonly routines: readonly { readonly id: string; readonly name: string; readonly ownerMemberId: string | null; readonly agentId: string | null; readonly paused: boolean; readonly facts?: Facts }[]
  readonly permissionSets: readonly { readonly id: string; readonly name: string; readonly audience: Audience; readonly facts?: Facts }[]
}

const SNAPSHOT_LISTS = ["members", "teams", "invitations", "agents", "connectors", "models", "computers", "limits", "routines", "permissionSets"] as const

function hasId(value: unknown): boolean {
  return typeof value === "object" && value !== null && "id" in value && typeof value.id === "string"
}

export function isOrgSnapshot(value: unknown): value is OrgSnapshot {
  if (typeof value !== "object" || value === null || !("org" in value)) return false
  const org = value.org
  if (!hasId(org) || typeof org !== "object" || org === null || !("name" in org) || typeof org.name !== "string") return false
  return SNAPSHOT_LISTS.every((key) => {
    const list: unknown = Reflect.get(value, key)
    return Array.isArray(list) && list.every(hasId)
  })
}

export interface GraphNode {
  readonly id: string
  readonly kind: NodeKind
  readonly label: string
  readonly facts: Facts
  readonly muted: boolean
  readonly everyone: boolean
}

export interface GraphEdge {
  readonly from: string
  readonly to: string
}

export interface OrgGraph {
  readonly nodes: readonly GraphNode[]
  readonly edges: readonly GraphEdge[]
}

export const KIND_LABELS: Record<NodeKind, { readonly one: string; readonly many: string }> = {
  org: { one: "Organization", many: "Organization" },
  team: { one: "Team", many: "Teams" },
  member: { one: "Person", many: "People" },
  invite: { one: "Invited", many: "Invited" },
  agent: { one: "Agent", many: "Agents" },
  connector: { one: "Connector", many: "Connectors" },
  model: { one: "Models", many: "Models" },
  computer: { one: "Computer", many: "Computers" },
  limit: { one: "Limit", many: "Limits" },
  routine: { one: "Scheduled task", many: "Scheduled tasks" },
  permission: { one: "Permission set", many: "Permission sets" },
}

const MAX_NODES = 600

export function nodeId(kind: NodeKind, id: string): string {
  return `${kind}:${id}`
}

export function buildOrgGraph(snapshot: OrgSnapshot): OrgGraph {
  const nodes = new Map<string, GraphNode>()
  const edges = new Map<string, GraphEdge>()
  const add = (kind: NodeKind, id: string, label: string, facts: Facts, muted = false, everyone = false) => {
    const key = nodeId(kind, id)
    if (nodes.has(key) || nodes.size >= MAX_NODES) return key
    nodes.set(key, { id: key, kind, label: label.trim() || KIND_LABELS[kind].one, facts, muted, everyone })
    return key
  }
  const link = (from: string, to: string) => {
    if (from === to || !nodes.has(from) || !nodes.has(to)) return
    const key = from < to ? `${from}|${to}` : `${to}|${from}`
    if (!edges.has(key)) edges.set(key, { from, to })
  }

  const org = add("org", snapshot.org.id, snapshot.org.name, [
    ["People", String(snapshot.members.length)],
    ["Teams", String(snapshot.teams.length)],
    ["Agents", String(snapshot.agents.length)],
  ])
  for (const team of snapshot.teams) {
    const count = snapshot.members.filter((member) => member.teamIds.includes(team.id)).length
    link(org, add("team", team.id, team.name, [["People", String(count)]]))
  }
  for (const member of snapshot.members) {
    const name = member.name || member.email
    const key = add("member", member.id, member.id === snapshot.viewerMemberId ? `${name} (you)` : name, [
      ["Email", member.email],
      ["Role", member.role],
    ])
    const teams = member.teamIds.map((id) => nodeId("team", id)).filter((id) => nodes.has(id))
    if (teams.length === 0) link(org, key)
    for (const team of teams) link(team, key)
  }
  for (const invitation of snapshot.invitations) {
    const key = add("invite", invitation.id, invitation.email, [["Status", "Invited, not joined yet"]], true)
    const teams = invitation.teamIds.map((id) => nodeId("team", id)).filter((id) => nodes.has(id))
    if (teams.length === 0) link(org, key)
    for (const team of teams) link(team, key)
  }
  const reach = (key: string, audience: Audience) => {
    let linked = false
    for (const id of audience.teamIds) {
      const team = nodeId("team", id)
      if (nodes.has(team)) { link(team, key); linked = true }
    }
    for (const id of audience.memberIds) {
      const member = nodeId("member", id)
      if (nodes.has(member)) { link(member, key); linked = true }
    }
    if (audience.everyone || !linked) link(org, key)
  }
  const audienceFact = (audience: Audience): readonly [string, string] => [
    "Who can use it",
    audience.everyone
      ? "Everyone"
      : [audience.teamIds.length ? `${audience.teamIds.length} ${audience.teamIds.length === 1 ? "team" : "teams"}` : "", audience.memberIds.length ? `${audience.memberIds.length} ${audience.memberIds.length === 1 ? "person" : "people"}` : ""].filter(Boolean).join(", ") || "Nobody yet",
  ]
  for (const connector of snapshot.connectors) reach(add("connector", connector.id, connector.name, [audienceFact(connector.audience), ...(connector.facts ?? [])], false, connector.audience.everyone), connector.audience)
  for (const model of snapshot.models) reach(add("model", model.id, model.name, [audienceFact(model.audience), ...(model.facts ?? [])], false, model.audience.everyone), model.audience)
  for (const limit of snapshot.limits) reach(add("limit", limit.id, limit.name, [["Applies to", audienceFact(limit.audience)[1]], ...(limit.facts ?? [])], false, limit.audience.everyone), limit.audience)
  for (const set of snapshot.permissionSets) reach(add("permission", set.id, set.name, set.facts ?? [], false, set.audience.everyone), set.audience)
  for (const computer of snapshot.computers) {
    const key = add("computer", computer.id, computer.name, [["Type", computer.kind], ["State", computer.state]], computer.idle)
    const owner = computer.ownerMemberId ? nodeId("member", computer.ownerMemberId) : ""
    link(nodes.has(owner) ? owner : org, key)
  }
  for (const agent of snapshot.agents) {
    const key = add("agent", agent.id, agent.name, [["State", agent.paused ? "Paused" : "Active"], ...(agent.facts ?? [])], agent.paused, agent.audience.everyone)
    const owner = agent.ownerMemberId ? nodeId("member", agent.ownerMemberId) : ""
    link(nodes.has(owner) ? owner : org, key)
    if (agent.audience.everyone) link(org, key)
    for (const id of agent.audience.teamIds) link(nodeId("team", id), key)
    for (const id of agent.audience.memberIds) link(nodeId("member", id), key)
    for (const id of agent.connectorIds) link(key, nodeId("connector", id))
  }
  for (const routine of snapshot.routines) {
    const key = add("routine", routine.id, routine.name, [["State", routine.paused ? "Paused" : "Active"], ...(routine.facts ?? [])], routine.paused)
    const agent = routine.agentId ? nodeId("agent", routine.agentId) : ""
    const owner = routine.ownerMemberId ? nodeId("member", routine.ownerMemberId) : ""
    link(nodes.has(agent) ? agent : nodes.has(owner) ? owner : org, key)
  }
  return { nodes: [...nodes.values()], edges: [...edges.values()] }
}

export function neighbours(graph: OrgGraph): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>()
  for (const node of graph.nodes) map.set(node.id, new Set())
  for (const edge of graph.edges) {
    map.get(edge.from)?.add(edge.to)
    map.get(edge.to)?.add(edge.from)
  }
  return map
}

export function countByKind(graph: OrgGraph): Record<NodeKind, number> {
  const counts: Record<NodeKind, number> = { org: 0, team: 0, member: 0, invite: 0, agent: 0, connector: 0, model: 0, computer: 0, limit: 0, routine: 0, permission: 0 }
  for (const node of graph.nodes) counts[node.kind]++
  return counts
}
