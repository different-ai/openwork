import { KIND_LABELS, NODE_KINDS, neighbours, type GraphNode, type NodeKind, type OrgGraph } from "./model.ts"

export type Page =
  | { readonly type: "home" }
  | { readonly type: "list"; readonly kind: NodeKind }
  | { readonly type: "item"; readonly id: string }

export type Row =
  | { readonly type: "title"; readonly text: string; readonly tag: string; readonly kind: NodeKind }
  | { readonly type: "fact"; readonly key: string; readonly value: string }
  | { readonly type: "heading"; readonly text: string; readonly count: number }
  | { readonly type: "link"; readonly page: Page; readonly label: string; readonly detail: string; readonly kind: NodeKind; readonly muted: boolean }
  | { readonly type: "note"; readonly text: string }
  | { readonly type: "gap" }

export interface Related {
  readonly node: GraphNode
  readonly via: string
}

export interface OrgIndex {
  readonly nodes: ReadonlyMap<string, GraphNode>
  readonly links: ReadonlyMap<string, ReadonlySet<string>>
  readonly byKind: ReadonlyMap<NodeKind, readonly GraphNode[]>
}

const INHERITED: ReadonlySet<NodeKind> = new Set(["agent", "connector", "model", "limit", "permission"])
const LIST_KINDS: readonly NodeKind[] = NODE_KINDS.filter((kind) => kind !== "org")

function byLabel(a: GraphNode, b: GraphNode): number {
  return a.label.localeCompare(b.label)
}

export function indexOrg(graph: OrgGraph): OrgIndex {
  const byKind = new Map<NodeKind, GraphNode[]>()
  for (const node of graph.nodes) {
    const list = byKind.get(node.kind) ?? []
    list.push(node)
    byKind.set(node.kind, list)
  }
  for (const list of byKind.values()) list.sort(byLabel)
  return { nodes: new Map(graph.nodes.map((node) => [node.id, node])), links: neighbours(graph), byKind }
}

export function related(index: OrgIndex, id: string): Related[] {
  const node = index.nodes.get(id)
  if (!node) return []
  const found = new Map<string, Related>()
  const near = (from: string): GraphNode[] => [...(index.links.get(from) ?? [])].flatMap((other) => index.nodes.get(other) ?? [])
  const add = (entry: GraphNode, via: string) => {
    if (entry.id !== id && !found.has(entry.id)) found.set(entry.id, { node: entry, via })
  }
  const direct = near(id)
  for (const entry of direct) add(entry, "")
  if (node.kind === "member") {
    for (const team of direct.filter((entry) => entry.kind === "team")) {
      for (const entry of near(team.id)) if (INHERITED.has(entry.kind)) add(entry, `through ${team.label}`)
    }
  }
  if (node.kind === "member" || node.kind === "team") {
    for (const entry of index.nodes.values()) if (entry.everyone && INHERITED.has(entry.kind)) add(entry, "for everyone")
  }
  if (node.kind === "member") {
    for (const agent of direct.filter((entry) => entry.kind === "agent")) {
      for (const entry of near(agent.id)) if (entry.kind === "routine") add(entry, `run by ${agent.label}`)
    }
  }
  return [...found.values()].sort((a, b) => NODE_KINDS.indexOf(a.node.kind) - NODE_KINDS.indexOf(b.node.kind) || byLabel(a.node, b.node))
}

function samePage(a: Page, b: Page): boolean {
  if (a.type === "list" && b.type === "list") return a.kind === b.kind
  if (a.type === "item" && b.type === "item") return a.id === b.id
  return a.type === "home" && b.type === "home"
}

function summary(node: GraphNode): string {
  return node.facts[0]?.[1] ?? ""
}

export function pageTitle(index: OrgIndex, page: Page): string {
  if (page.type === "home") return "Everything"
  if (page.type === "list") return KIND_LABELS[page.kind].many
  return index.nodes.get(page.id)?.label ?? "No longer here"
}

export function pageRows(index: OrgIndex, page: Page): Row[] {
  if (page.type === "home") {
    const rows: Row[] = [{ type: "title", text: "Everything", tag: "", kind: "org" }, { type: "gap" }]
    for (const org of index.byKind.get("org") ?? []) rows.push({ type: "link", page: { type: "item", id: org.id }, label: org.label, detail: KIND_LABELS.org.one, kind: "org", muted: false })
    for (const kind of LIST_KINDS) {
      const count = index.byKind.get(kind)?.length ?? 0
      if (count > 0) rows.push({ type: "link", page: { type: "list", kind }, label: KIND_LABELS[kind].many, detail: String(count), kind, muted: false })
    }
    return rows
  }
  if (page.type === "list") {
    const nodes = index.byKind.get(page.kind) ?? []
    const rows: Row[] = [{ type: "title", text: KIND_LABELS[page.kind].many, tag: String(nodes.length), kind: page.kind }, { type: "gap" }]
    if (nodes.length === 0) rows.push({ type: "note", text: "Nothing here that you can see." })
    for (const node of nodes) rows.push({ type: "link", page: { type: "item", id: node.id }, label: node.label, detail: summary(node), kind: node.kind, muted: node.muted })
    return rows
  }
  const node = index.nodes.get(page.id)
  if (!node) return [{ type: "title", text: "No longer here", tag: "", kind: "org" }, { type: "gap" }, { type: "note", text: "This was removed, or you can no longer see it." }]
  const rows: Row[] = [{ type: "title", text: node.label, tag: KIND_LABELS[node.kind].one, kind: node.kind }]
  if (node.facts.length > 0) rows.push({ type: "gap" })
  for (const [key, value] of node.facts) rows.push({ type: "fact", key, value })
  const entries = related(index, node.id)
  if (entries.length === 0) rows.push({ type: "gap" }, { type: "note", text: "Not linked to anything you can see." })
  for (const kind of NODE_KINDS) {
    const group = entries.filter((entry) => entry.node.kind === kind)
    if (group.length === 0) continue
    rows.push({ type: "gap" }, { type: "heading", text: kind === "org" ? KIND_LABELS.org.one : KIND_LABELS[kind].many, count: group.length })
    for (const entry of group) rows.push({ type: "link", page: { type: "item", id: entry.node.id }, label: entry.node.label, detail: entry.via || summary(entry.node), kind, muted: entry.node.muted })
  }
  return rows
}

interface Visit {
  readonly page: Page
  cursor: number
  scroll: number
}

export class Browser {
  private trail: Visit[] = []
  private ahead: Visit[] = []

  get open(): boolean {
    return this.trail.length > 0
  }

  get depth(): number {
    return this.trail.length
  }

  get current(): Visit | undefined {
    return this.trail[this.trail.length - 1]
  }

  get pages(): readonly Page[] {
    return this.trail.map((visit) => visit.page)
  }

  get canGoForward(): boolean {
    return this.ahead.length > 0
  }

  visit(page: Page): void {
    const current = this.current
    if (current && samePage(current.page, page)) return
    this.trail.push({ page, cursor: 0, scroll: 0 })
    this.ahead = []
  }

  back(): boolean {
    const left = this.trail.pop()
    if (left) this.ahead.push(left)
    return this.trail.length > 0
  }

  forward(): boolean {
    const next = this.ahead.pop()
    if (!next) return false
    this.trail.push(next)
    return true
  }

  rewind(depth: number): void {
    while (this.trail.length > Math.max(0, depth)) {
      const left = this.trail.pop()
      if (left) this.ahead.push(left)
    }
  }

  close(): void {
    this.trail = []
    this.ahead = []
  }

  prune(index: OrgIndex): void {
    const gone = (visit: Visit) => visit.page.type === "item" && !index.nodes.has(visit.page.id)
    const first = this.trail.findIndex(gone)
    if (first > 0) this.trail.length = first
    this.ahead = this.ahead.filter((visit) => !gone(visit))
  }
}
