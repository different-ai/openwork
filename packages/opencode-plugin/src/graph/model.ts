export const NODE_KINDS = ["org", "team", "member", "invite", "agent", "connector", "model", "computer", "limit", "routine", "permission"] as const
export type NodeKind = (typeof NODE_KINDS)[number]

export interface Audience {
  readonly everyone: boolean
  readonly teamIds: readonly string[]
  readonly memberIds: readonly string[]
}

export type Facts = readonly (readonly [string, string])[]

export type GuardState = "all" | "some" | "closed"

export interface GraphGuard {
  readonly actor: string
  readonly connector: string
  readonly state: GuardState
  readonly label: string
}

export interface GraphMeter {
  readonly spender: string
  readonly model: string
  readonly fill: number
  readonly stopped: boolean
  readonly label: string
}

export interface ConnectorToolSummary {
  readonly allDisabled: boolean
  readonly disabledToolCount: number
  readonly totalToolCount?: number | null
}

export interface MemberSpendSummary {
  readonly memberId: string
  readonly state: "unlimited" | "within_limit" | "over_limit" | "blocked"
  readonly buckets: readonly {
    readonly policyId: string
    readonly timeframe: string
    readonly allowanceMicroUsd: number
    readonly usedMicroUsd: number
    readonly resetAt: string
    readonly hardLimit: boolean
    readonly providerId?: string | null
  }[]
}

export interface AgentToolAccessSummary {
  readonly connections: Readonly<Record<string, "allow" | "ask" | "block">>
  readonly tools: Readonly<Record<string, Readonly<Record<string, "allow" | "ask" | "block">>>>
}

export interface AgentSpendSummary {
  readonly monthMicros: number
  readonly budgetMicros: number | null
  readonly overBudget: boolean
}

export interface OrgSnapshot {
  readonly org: { readonly id: string; readonly name: string }
  readonly viewerMemberId: string | null
  readonly maxAgentsPerMember?: number | null
  readonly members: readonly { readonly id: string; readonly name: string; readonly email: string; readonly role: string; readonly teamIds: readonly string[] }[]
  readonly teams: readonly { readonly id: string; readonly name: string }[]
  readonly invitations: readonly { readonly id: string; readonly email: string; readonly teamIds: readonly string[] }[]
  readonly agents: readonly {
    readonly id: string
    readonly name: string
    readonly ownerMemberId: string | null
    readonly paused: boolean
    readonly connectorIds: readonly string[]
    readonly audience: Audience
    readonly toolPolicy?: AgentToolAccessSummary
    readonly spend?: AgentSpendSummary
    readonly facts?: Facts
  }[]
  readonly connectors: readonly {
    readonly id: string
    readonly name: string
    readonly audience: Audience
    readonly credentialMode?: "shared" | "per_member"
    readonly connected?: boolean
    readonly connectedMemberIds?: readonly string[]
    readonly toolPolicy?: ConnectorToolSummary
    readonly memberToolOverrides?: Readonly<Record<string, ConnectorToolSummary>>
    readonly facts?: Facts
  }[]
  readonly models: readonly { readonly id: string; readonly name: string; readonly audience: Audience; readonly facts?: Facts }[]
  readonly computers: readonly { readonly id: string; readonly name: string; readonly ownerMemberId: string | null; readonly kind: string; readonly state: string; readonly idle: boolean }[]
  readonly limits: readonly {
    readonly id: string
    readonly name: string
    readonly audience: Audience
    readonly providerId?: string | null
    readonly amountMicroUsd?: number | null
    readonly timeframe?: string | null
    readonly facts?: Facts
  }[]
  readonly memberSpend?: readonly MemberSpendSummary[]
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
  readonly guards?: readonly GraphGuard[]
  readonly meters?: readonly GraphMeter[]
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
const MAX_CARD_ROWS = 8

export function nodeId(kind: NodeKind, id: string): string {
  return `${kind}:${id}`
}

function shortName(label: string): string {
  const clean = label.replace(/ \(you\)$/, "").trim()
  const at = clean.indexOf("@")
  if (at > 0 && !clean.includes(" ")) return clean.slice(0, at)
  return clean.split(/\s+/)[0] || clean
}

function usd(micros: number): string {
  const amount = Math.max(0, micros) / 1_000_000
  const whole = Math.abs(amount - Math.round(amount)) < 0.005
  return whole ? `$${Math.round(amount).toLocaleString("en-US")}` : `$${amount.toFixed(2)}`
}

function spendBar(ratio: number): string {
  const clamped = ratio <= 0 ? 0 : ratio >= 1 ? 1 : ratio
  const cells = Math.round(clamped * 8)
  return "█".repeat(cells) + "░".repeat(8 - cells)
}

function guardGlyph(state: GuardState): string {
  return state === "all" ? "◇" : state === "some" ? "⬖" : "⬥"
}

function audienceHasMember(audience: Audience, member: OrgSnapshot["members"][number]): boolean {
  if (audience.everyone) return true
  if (audience.memberIds.includes(member.id)) return true
  return member.teamIds.some((teamId) => audience.teamIds.includes(teamId))
}

function formatResetDay(iso: string): string {
  if (!iso) return ""
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ""
  return date.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })
}

function summarizeConnectorPolicy(policy: ConnectorToolSummary | undefined): { state: GuardState; label: string } {
  if (!policy) return { state: "all", label: "all tools" }
  if (policy.allDisabled) return { state: "closed", label: "all tools off" }
  const total = typeof policy.totalToolCount === "number" && policy.totalToolCount > 0 ? policy.totalToolCount : null
  if (policy.disabledToolCount > 0) {
    if (total !== null) {
      const allowed = Math.max(0, total - policy.disabledToolCount)
      return allowed === 0
        ? { state: "closed", label: `0 of ${total} tools` }
        : { state: "some", label: `${allowed} of ${total} tools` }
    }
    return { state: "some", label: `${policy.disabledToolCount} ${policy.disabledToolCount === 1 ? "tool" : "tools"} off` }
  }
  return { state: "all", label: total !== null ? `all ${total} tools` : "all tools" }
}

function evaluateMemberConnectorGuard(
  connector: OrgSnapshot["connectors"][number],
  memberId: string,
): { state: GuardState; label: string; signedIn: boolean } {
  const perMember = connector.credentialMode === "per_member"
  const signedIn = perMember
    ? (connector.connectedMemberIds ? connector.connectedMemberIds.includes(memberId) : connector.connected === true)
    : connector.connected !== false
  if (perMember && !signedIn) return { state: "closed", label: "not signed in", signedIn: false }
  const override = connector.memberToolOverrides?.[memberId]
  const base = summarizeConnectorPolicy(connector.toolPolicy)
  if (base.state === "closed") return { ...base, signedIn }
  if (override) {
    const narrowed = summarizeConnectorPolicy(override)
    if (narrowed.state === "closed") return { ...narrowed, signedIn }
    if (narrowed.state === "some") return { ...narrowed, signedIn }
  }
  return { ...base, signedIn }
}

function evaluateAgentConnectorGuard(
  agent: OrgSnapshot["agents"][number],
  connector: OrgSnapshot["connectors"][number],
): { state: GuardState; label: string } {
  const base = summarizeConnectorPolicy(connector.toolPolicy)
  if (base.state === "closed") return base
  const connAccess = agent.toolPolicy?.connections[connector.id]
  if (connAccess === "block") return { state: "closed", label: "blocked" }
  const toolRules = agent.toolPolicy?.tools[connector.id]
  if (toolRules) {
    const entries = Object.values(toolRules)
    const blocked = entries.filter((value) => value === "block").length
    const asked = entries.filter((value) => value === "ask").length
    const allowed = entries.filter((value) => value === "allow").length
    const total = typeof connector.toolPolicy?.totalToolCount === "number" && connector.toolPolicy.totalToolCount > 0
      ? connector.toolPolicy.totalToolCount
      : null
    if (blocked > 0 || asked > 0) {
      if (total !== null) {
        const passing = Math.max(0, total - (connector.toolPolicy?.disabledToolCount ?? 0) - blocked)
        return passing === 0
          ? { state: "closed", label: `0 of ${total} tools` }
          : { state: "some", label: `${passing} of ${total} tools` }
      }
      if (allowed > 0) return { state: "some", label: `${allowed} chosen ${allowed === 1 ? "tool" : "tools"}` }
      return { state: "some", label: `${blocked + asked} restricted` }
    }
  }
  return base
}

function pickBucketForModel(
  spend: MemberSpendSummary | undefined,
  modelId: string,
): MemberSpendSummary["buckets"][number] | null {
  if (!spend || spend.buckets.length === 0) return null
  const specific = spend.buckets.filter((bucket) => bucket.providerId === modelId)
  const candidates = specific.length > 0 ? specific : spend.buckets.filter((bucket) => !bucket.providerId)
  if (candidates.length === 0) return null
  return candidates.reduce((tightest, current) => {
    const currentRatio = current.allowanceMicroUsd > 0 ? current.usedMicroUsd / current.allowanceMicroUsd : 0
    const tightestRatio = tightest.allowanceMicroUsd > 0 ? tightest.usedMicroUsd / tightest.allowanceMicroUsd : 0
    if (currentRatio !== tightestRatio) return currentRatio > tightestRatio ? current : tightest
    return current.allowanceMicroUsd < tightest.allowanceMicroUsd ? current : tightest
  })
}

export function buildOrgGraph(snapshot: OrgSnapshot): OrgGraph {
  const nodes = new Map<string, GraphNode>()
  const edges = new Map<string, GraphEdge>()
  const guards: GraphGuard[] = []
  const meters: GraphMeter[] = []

  const add = (kind: NodeKind, id: string, label: string, facts: Facts, muted = false, everyone = false) => {
    const key = nodeId(kind, id)
    if (nodes.has(key) || nodes.size >= MAX_NODES) return key
    nodes.set(key, { id: key, kind, label: label.trim() || KIND_LABELS[kind].one, facts, muted, everyone })
    return key
  }
  const appendFacts = (id: string, extra: readonly (readonly [string, string])[]) => {
    const existing = nodes.get(id)
    if (!existing || extra.length === 0) return
    nodes.set(id, { ...existing, facts: [...existing.facts, ...extra] })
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
    const ownedAgents = snapshot.agents.filter((agent) => agent.ownerMemberId === member.id).length
    const baseFacts: (readonly [string, string])[] = [
      ["Email", member.email],
      ["Role", member.role],
      ...(typeof snapshot.maxAgentsPerMember === "number"
        ? [["Agents", `${ownedAgents} of ${snapshot.maxAgentsPerMember}`] as const]
        : ownedAgents > 0
          ? [["Agents", String(ownedAgents)] as const]
          : []),
    ]
    const key = add("member", member.id, member.id === snapshot.viewerMemberId ? `${name} (you)` : name, baseFacts)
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

  for (const connector of snapshot.connectors) {
    const cKey = add("connector", connector.id, connector.name, [audienceFact(connector.audience), ...(connector.facts ?? [])], false, connector.audience.everyone)
    reach(cKey, connector.audience)
    const reachableMembers = snapshot.members.filter((member) => audienceHasMember(connector.audience, member))
    const policySummary = summarizeConnectorPolicy(connector.toolPolicy)
    const extraConnectorFacts: (readonly [string, string])[] = []
    if (connector.toolPolicy && (connector.toolPolicy.allDisabled || connector.toolPolicy.disabledToolCount > 0 || typeof connector.toolPolicy.totalToolCount === "number")) {
      extraConnectorFacts.push(["Tools", policySummary.label])
    }
    if (connector.credentialMode === "per_member" && reachableMembers.length > 0) {
      const signedCount = reachableMembers.filter((member) => evaluateMemberConnectorGuard(connector, member.id).signedIn).length
      extraConnectorFacts.push(["Signed in", `${signedCount} of ${reachableMembers.length} ${reachableMembers.length === 1 ? "person" : "people"}`])
    }
    for (const [index, member] of reachableMembers.entries()) {
      const mKey = nodeId("member", member.id)
      const evaluated = evaluateMemberConnectorGuard(connector, member.id)
      guards.push({ actor: mKey, connector: cKey, state: evaluated.state, label: evaluated.label })
      const rowValue = `${guardGlyph(evaluated.state)} ${evaluated.label}`
      if (index < MAX_CARD_ROWS) extraConnectorFacts.push([shortName(member.name || member.email), rowValue])
      appendFacts(mKey, [[connector.name, rowValue]])
    }
    if (reachableMembers.length > MAX_CARD_ROWS) {
      extraConnectorFacts.push(["", `+ ${reachableMembers.length - MAX_CARD_ROWS} more people`])
    }
    appendFacts(cKey, extraConnectorFacts)
  }

  const spendByMember = new Map((snapshot.memberSpend ?? []).map((entry) => [entry.memberId, entry]))
  const embedLimits = snapshot.models.length > 0

  for (const model of snapshot.models) {
    const mKey = add("model", model.id, model.name, [audienceFact(model.audience), ...(model.facts ?? [])], false, model.audience.everyone)
    reach(mKey, model.audience)
    const matchingLimits = snapshot.limits.filter((limit) => !limit.providerId || limit.providerId === model.id)
    const modelExtra: (readonly [string, string])[] = []
    if (matchingLimits.length > 0) {
      const firstLimit = matchingLimits[0]
      if (firstLimit && typeof firstLimit.amountMicroUsd === "number" && firstLimit.timeframe) {
        modelExtra.push(["Limit", `${usd(firstLimit.amountMicroUsd)} a ${firstLimit.timeframe}`])
      } else if (firstLimit?.facts?.[0]) {
        modelExtra.push(["Limit", firstLimit.facts[0][1]])
      } else if (firstLimit?.name) {
        modelExtra.push(["Limit", firstLimit.name])
      }
    }
    const reachableMembers = snapshot.members.filter((member) => audienceHasMember(model.audience, member))
    let shownRows = 0
    for (const member of reachableMembers) {
      const memberKey = nodeId("member", member.id)
      const spend = spendByMember.get(member.id)
      const bucket = pickBucketForModel(spend, model.id)
      if (!bucket || bucket.allowanceMicroUsd <= 0) {
        const policyLimit = matchingLimits.find((limit) => audienceHasMember(limit.audience, member) && typeof limit.amountMicroUsd === "number" && limit.amountMicroUsd > 0)
        if (!policyLimit || typeof policyLimit.amountMicroUsd !== "number") continue
        const label = `$0 of ${usd(policyLimit.amountMicroUsd)}`
        meters.push({ spender: memberKey, model: mKey, fill: 0, stopped: false, label })
        if (shownRows < MAX_CARD_ROWS) {
          modelExtra.push([shortName(member.name || member.email), `${spendBar(0)} ${label}`])
          shownRows++
        }
        appendFacts(memberKey, [[model.name, `${spendBar(0)} ${label}`]])
        continue
      }
      const ratio = bucket.usedMicroUsd / bucket.allowanceMicroUsd
      const stopped = spend?.state === "blocked" || (bucket.hardLimit && bucket.usedMicroUsd >= bucket.allowanceMicroUsd)
      const reading = `${usd(bucket.usedMicroUsd)} of ${usd(bucket.allowanceMicroUsd)}`
      const label = stopped ? `${reading} · stopped` : reading
      meters.push({ spender: memberKey, model: mKey, fill: Math.min(1, ratio), stopped, label })
      if (shownRows < MAX_CARD_ROWS) {
        modelExtra.push([shortName(member.name || member.email), `${spendBar(ratio)} ${stopped ? `${usd(bucket.usedMicroUsd)} stopped` : reading}`])
        shownRows++
      }
      const resetDay = formatResetDay(bucket.resetAt)
      const statusLine = stopped
        ? (resetDay ? `Stopped until ${resetDay}` : "Stopped at limit")
        : (resetDay ? `This ${bucket.timeframe} · renews ${resetDay}` : `This ${bucket.timeframe}`)
      appendFacts(memberKey, [
        [model.name, `${spendBar(ratio)} ${reading}`],
        ["", statusLine],
      ])
    }
    if (reachableMembers.length > shownRows && shownRows >= MAX_CARD_ROWS) {
      modelExtra.push(["", `+ ${reachableMembers.length - shownRows} more`])
    }
    appendFacts(mKey, modelExtra)
  }

  if (!embedLimits) {
    for (const limit of snapshot.limits) {
      reach(add("limit", limit.id, limit.name, [["Applies to", audienceFact(limit.audience)[1]], ...(limit.facts ?? [])], false, limit.audience.everyone), limit.audience)
    }
  }

  for (const set of snapshot.permissionSets) reach(add("permission", set.id, set.name, set.facts ?? [], false, set.audience.everyone), set.audience)
  for (const computer of snapshot.computers) {
    const key = add("computer", computer.id, computer.name, [["Type", computer.kind], ["State", computer.state]], computer.idle)
    const owner = computer.ownerMemberId ? nodeId("member", computer.ownerMemberId) : ""
    link(nodes.has(owner) ? owner : org, key)
  }

  const connectorsById = new Map(snapshot.connectors.map((connector) => [connector.id, connector]))
  const primaryModel = snapshot.models[0] ? nodeId("model", snapshot.models[0].id) : ""
  for (const agent of snapshot.agents) {
    const agentFacts: (readonly [string, string])[] = [["State", agent.paused ? "Paused" : "Active"], ...(agent.facts ?? [])]
    const key = add("agent", agent.id, agent.name, agentFacts, agent.paused, agent.audience.everyone)
    const owner = agent.ownerMemberId ? nodeId("member", agent.ownerMemberId) : ""
    link(nodes.has(owner) ? owner : org, key)
    if (agent.audience.everyone) link(org, key)
    for (const id of agent.audience.teamIds) link(nodeId("team", id), key)
    for (const id of agent.audience.memberIds) link(nodeId("member", id), key)
    const extraAgentFacts: (readonly [string, string])[] = []
    for (const id of agent.connectorIds) {
      const cKey = nodeId("connector", id)
      const connector = connectorsById.get(id)
      if (!connector || !nodes.has(cKey)) continue
      link(key, cKey)
      const evaluated = evaluateAgentConnectorGuard(agent, connector)
      guards.push({ actor: key, connector: cKey, state: evaluated.state, label: evaluated.label })
      extraAgentFacts.push([connector.name, `${guardGlyph(evaluated.state)} ${evaluated.label}`])
    }
    if (agent.spend && agent.spend.budgetMicros !== null && agent.spend.budgetMicros > 0) {
      const ratio = agent.spend.monthMicros / agent.spend.budgetMicros
      const stopped = agent.spend.overBudget || agent.spend.monthMicros >= agent.spend.budgetMicros
      const reading = `${usd(agent.spend.monthMicros)} of ${usd(agent.spend.budgetMicros)}`
      const label = stopped ? `${reading} · stopped` : `${reading} a month`
      if (primaryModel && nodes.has(primaryModel)) {
        meters.push({ spender: key, model: primaryModel, fill: Math.min(1, ratio), stopped, label })
      }
      extraAgentFacts.push(
        ["Budget", `${spendBar(ratio)} ${reading}`],
        ["", stopped ? "Monthly budget reached" : "This month, then stops"],
      )
    } else if (agent.spend && agent.spend.monthMicros > 0) {
      extraAgentFacts.push(["Spend", `${usd(agent.spend.monthMicros)} this month`])
    }
    appendFacts(key, extraAgentFacts)
  }

  for (const routine of snapshot.routines) {
    const key = add("routine", routine.id, routine.name, [["State", routine.paused ? "Paused" : "Active"], ...(routine.facts ?? [])], routine.paused)
    const agent = routine.agentId ? nodeId("agent", routine.agentId) : ""
    const owner = routine.ownerMemberId ? nodeId("member", routine.ownerMemberId) : ""
    link(nodes.has(agent) ? agent : nodes.has(owner) ? owner : org, key)
  }
  return { nodes: [...nodes.values()], edges: [...edges.values()], guards, meters }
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
