import { Simulation, seedOf, unit, type Body } from "./layout.ts"
import { countByKind, KIND_LABELS, neighbours, NODE_KINDS, type GraphNode, type NodeKind, type OrgGraph } from "./model.ts"
import { Surface, textWidth, type Rgb } from "./paint.ts"
import { drawScene } from "./scene.ts"
import { palette, type Palette } from "./theme.ts"

export const LEGEND_KINDS: readonly NodeKind[] = NODE_KINDS.filter((kind) => kind !== "org")

export type Status =
  | { readonly kind: "ready" }
  | { readonly kind: "loading" }
  | { readonly kind: "message"; readonly title: string; readonly lines: readonly string[] }

export interface PointerInput {
  readonly type: "move" | "down" | "up" | "drag" | "scroll" | "out"
  readonly x: number
  readonly y: number
  readonly delta?: number
}

export interface Chip {
  readonly kind: NodeKind
  readonly col: number
  readonly row: number
  readonly width: number
  readonly text: string
}

const EMPTY: OrgGraph = { nodes: [], edges: [] }
const MIN_ZOOM = 0.12
const MAX_ZOOM = 4
const DIMMED = 0.2
const BLOOM_MS = 420
const RIPPLE_MS = 900

type Drag =
  | { readonly kind: "node"; readonly id: string; moved: boolean }
  | { readonly kind: "pan"; x: number; y: number; moved: boolean }

function approach(current: number, target: number, rate: number): number {
  const next = current + (target - current) * rate
  return Math.abs(target - next) < 0.004 ? target : next
}

export class GraphView {
  readonly sim = new Simulation()
  readonly surface = new Surface()
  palette: Palette
  status: Status = { kind: "loading" }
  title = ""
  note = ""
  fresh = true
  visible: OrgGraph = EMPTY
  nodes = new Map<string, GraphNode>()
  links = new Map<string, Set<string>>()
  counts: Record<NodeKind, number> = countByKind(EMPTY)
  hidden = new Set<NodeKind>()
  camera = { x: 0, y: 0, zoom: 1 }
  hover: string | null = null
  selected: string | null = null
  emphasis = new Map<string, number>()
  heat = new Map<string, number>()
  born = new Map<string, number>()
  ripples: { readonly id: string; readonly start: number }[] = []
  focusAmount = 0
  clock = 0
  cols = 0
  rows = 0
  chips: Chip[] = []
  animating = true
  private graph: OrgGraph = EMPTY
  private auto = true
  private drag: Drag | null = null
  private order: string[] = []

  constructor(options: { readonly mode: "dark" | "light"; readonly background?: Rgb }) {
    this.palette = palette(options.mode, options.background)
  }

  get focus(): string | null {
    return this.hover ?? this.selected
  }

  get legendRows(): number {
    return this.chips.length === 0 ? 0 : (this.chips[this.chips.length - 1]?.row ?? 0) - (this.chips[0]?.row ?? 0) + 1
  }

  setTheme(mode: "dark" | "light", background?: Rgb): void {
    this.palette = palette(mode, background)
  }

  setStatus(status: Status): void {
    this.status = status
    if (status.kind === "message") {
      this.title = ""
      this.note = ""
      this.selected = null
      this.hover = null
    }
    this.layoutChips()
    this.animating = true
  }

  setGraph(graph: OrgGraph, title: string): void {
    this.graph = graph
    this.title = title
    this.counts = countByKind(graph)
    this.status = { kind: "ready" }
    this.refresh()
  }

  resize(cols: number, rows: number): void {
    if (cols === this.cols && rows === this.rows) return
    this.cols = cols
    this.rows = rows
    this.sim.shape(rows > 0 ? (cols * 2) / (rows * 4) : 1)
    this.layoutChips()
    if (this.auto) this.camera = this.fit()
    this.animating = true
  }

  bloom(id: string): number {
    const start = this.born.get(id)
    if (start === undefined) return 1
    const t = (this.clock - start) / BLOOM_MS
    if (t <= 0) return 0
    if (t >= 1) return 1
    const back = t - 1
    return 1 + 2.4 * back * back * back + 1.4 * back * back
  }

  project(body: Body): { x: number; y: number; r: number } {
    const centre = this.centre()
    return {
      x: (body.x - this.camera.x) * this.camera.zoom + centre.x,
      y: (body.y - this.camera.y) * this.camera.zoom + centre.y,
      r: Math.max(1, body.radius * this.camera.zoom),
    }
  }

  advance(elapsedMs: number): boolean {
    const elapsed = Math.max(0, Math.min(100, elapsedMs))
    this.clock += elapsed
    let active = this.sim.advance(elapsed) || !this.sim.asleep
    if (this.auto && this.status.kind === "ready") {
      const target = this.fit()
      const rate = 1 - Math.exp(-elapsed / 160)
      const before = this.camera
      this.camera = {
        x: approach(before.x, target.x, rate),
        y: approach(before.y, target.y, rate),
        zoom: Math.abs(target.zoom - before.zoom) < 0.002 ? target.zoom : before.zoom + (target.zoom - before.zoom) * rate,
      }
      if (this.camera.x !== target.x || this.camera.y !== target.y || this.camera.zoom !== target.zoom) active = true
    }
    const focus = this.focus
    const near = focus ? this.links.get(focus) : undefined
    const rate = 1 - Math.exp(-elapsed / 110)
    for (const node of this.visible.nodes) {
      const wanted = !focus || node.id === focus || near?.has(node.id) ? 1 : DIMMED
      const emphasis = approach(this.emphasis.get(node.id) ?? 1, wanted, rate)
      const heat = approach(this.heat.get(node.id) ?? 0, node.id === focus ? 1 : 0, rate)
      if (emphasis !== wanted || heat !== (node.id === focus ? 1 : 0)) active = true
      this.emphasis.set(node.id, emphasis)
      this.heat.set(node.id, heat)
    }
    const amount = approach(this.focusAmount, focus ? 1 : 0, rate)
    if (amount !== this.focusAmount) active = true
    this.focusAmount = amount
    this.ripples = this.ripples.filter((ripple) => this.clock - ripple.start < RIPPLE_MS)
    for (const [id, start] of this.born) {
      if (this.clock - start >= BLOOM_MS) this.born.delete(id)
    }
    if (focus || this.ripples.length > 0 || this.born.size > 0 || this.status.kind === "loading" || this.drag) active = true
    this.animating = active
    return active
  }

  paint(): Surface {
    drawScene(this.surface, this)
    return this.surface
  }

  pointer(input: PointerInput): void {
    this.animating = true
    if (this.status.kind !== "ready") return
    const dotX = input.x * 2 + 1
    const dotY = input.y * 4 + 2
    if (input.type === "out") {
      this.hover = null
      return
    }
    if (input.type === "move") {
      this.hover = this.chipAt(input.x, input.y) ? null : this.nodeAt(dotX, dotY)
      return
    }
    if (input.type === "scroll") {
      this.zoomAt(dotX, dotY, (input.delta ?? 0) < 0 ? 1.18 : 1 / 1.18)
      return
    }
    if (input.type === "down") {
      const chip = this.chipAt(input.x, input.y)
      if (chip) {
        this.toggle(chip.kind)
        return
      }
      const id = this.nodeAt(dotX, dotY)
      if (id) {
        this.selected = id
        this.hover = id
        this.drag = { kind: "node", id, moved: false }
        return
      }
      this.drag = { kind: "pan", x: dotX, y: dotY, moved: false }
      return
    }
    if (input.type === "drag" && this.drag) {
      if (this.drag.kind === "node") {
        const body = this.sim.body(this.drag.id)
        if (!body) return
        if (!this.drag.moved) {
          this.drag.moved = true
          body.pinned = true
          this.sim.hold(true)
        }
        const world = this.world(dotX, dotY)
        body.x = world.x
        body.y = world.y
        return
      }
      this.auto = false
      this.camera = {
        ...this.camera,
        x: this.camera.x - (dotX - this.drag.x) / this.camera.zoom,
        y: this.camera.y - (dotY - this.drag.y) / this.camera.zoom,
      }
      this.drag.x = dotX
      this.drag.y = dotY
      this.drag.moved = true
      return
    }
    if (input.type === "up") {
      const drag = this.drag
      this.drag = null
      if (!drag) return
      if (drag.kind === "node") {
        const body = this.sim.body(drag.id)
        if (body) body.pinned = false
        this.sim.hold(false)
        return
      }
      if (!drag.moved) this.selected = null
    }
  }

  key(name: string): "handled" | "close" | "ignored" {
    this.animating = true
    if (name === "escape") {
      if (this.selected || this.hover) {
        this.selected = null
        this.hover = null
        return "handled"
      }
      return "close"
    }
    if (name === "q") return "close"
    if (this.status.kind !== "ready") return "ignored"
    if (name === "tab" || name === "shift+tab") {
      this.step(name === "tab" ? 1 : -1)
      return "handled"
    }
    if (name === "left" || name === "right" || name === "up" || name === "down") {
      this.travel(name)
      return "handled"
    }
    if (name === "+" || name === "=") {
      const centre = this.centre()
      this.zoomAt(centre.x, centre.y, 1.25)
      return "handled"
    }
    if (name === "-") {
      const centre = this.centre()
      this.zoomAt(centre.x, centre.y, 0.8)
      return "handled"
    }
    if (name === "f" || name === "0") {
      this.auto = true
      return "handled"
    }
    if (name === "r") {
      this.sim.reheat(0.9)
      return "handled"
    }
    const index = Number.parseInt(name, 10)
    if (name.length === 1 && index >= 1 && index <= LEGEND_KINDS.length) {
      const kind = LEGEND_KINDS[index - 1]
      if (kind) this.toggle(kind)
      return "handled"
    }
    return "ignored"
  }

  toggle(kind: NodeKind): void {
    if (this.hidden.has(kind)) this.hidden.delete(kind)
    else this.hidden.add(kind)
    this.refresh()
  }

  private refresh(): void {
    const nodes = this.graph.nodes.filter((node) => !this.hidden.has(node.kind))
    const ids = new Set(nodes.map((node) => node.id))
    const edges = this.graph.edges.filter((edge) => ids.has(edge.from) && ids.has(edge.to))
    const first = this.sim.bodies.length === 0
    this.visible = { nodes, edges }
    this.nodes = new Map(nodes.map((node) => [node.id, node]))
    this.links = neighbours(this.visible)
    const added = this.sim.setGraph(nodes, edges)
    if (first && nodes.length > 0) {
      this.sim.settle(220)
      this.camera = this.fit()
      const root = nodes.find((node) => node.kind === "org")
      const origin = root ? this.sim.body(root.id) : undefined
      for (const node of nodes) {
        const body = this.sim.body(node.id)
        const distance = body && origin ? Math.hypot(body.x - origin.x, body.y - origin.y) : 0
        this.born.set(node.id, this.clock + Math.min(700, distance * 4) + unit(seedOf(node.id), 7) * 60)
      }
    }
    for (const id of added) {
      this.born.set(id, this.clock)
      this.ripples.push({ id, start: this.clock })
    }
    for (const id of [...this.emphasis.keys()]) {
      if (!ids.has(id)) {
        this.emphasis.delete(id)
        this.heat.delete(id)
        this.born.delete(id)
      }
    }
    if (this.selected && !ids.has(this.selected)) this.selected = null
    if (this.hover && !ids.has(this.hover)) this.hover = null
    this.order = [...nodes]
      .sort((a, b) => (this.links.get(b.id)?.size ?? 0) - (this.links.get(a.id)?.size ?? 0) || a.label.localeCompare(b.label))
      .map((node) => node.id)
    this.layoutChips()
    this.animating = true
  }

  private layoutChips(): void {
    const texts = LEGEND_KINDS.filter((kind) => this.counts[kind] > 0).map((kind, index) => ({
      kind,
      text: `${LEGEND_KINDS.indexOf(kind) + 1} ${KIND_LABELS[kind].many} ${this.counts[kind]}`,
      index,
    }))
    const placed: { kind: NodeKind; col: number; line: number; width: number; text: string }[] = []
    let col = 1
    let line = 0
    for (const entry of texts) {
      const width = textWidth(entry.text) + 2
      if (col > 1 && col + width > this.cols - 1) {
        col = 1
        line++
      }
      placed.push({ kind: entry.kind, col, line, width, text: entry.text })
      col += width + 2
    }
    const lines = placed.length === 0 ? 0 : line + 1
    const top = this.rows - 1 - lines
    this.chips = this.status.kind === "ready" && this.rows >= 8 ? placed.map((chip) => ({ kind: chip.kind, col: chip.col, row: top + chip.line, width: chip.width, text: chip.text })) : []
  }

  private chipAt(col: number, row: number): Chip | undefined {
    return this.chips.find((chip) => chip.row === row && col >= chip.col && col < chip.col + chip.width)
  }

  private centre(): { x: number; y: number } {
    const top = 4
    const bottom = (this.rows - 1 - this.legendRows) * 4
    return { x: this.cols, y: (top + Math.max(top + 4, bottom)) / 2 }
  }

  private fit(): { x: number; y: number; zoom: number } {
    const bounds = this.sim.bounds()
    const width = Math.max(8, this.cols * 2 - 36)
    const height = Math.max(8, (this.rows - 2 - this.legendRows) * 4 - 20)
    const zoom = Math.min(width / Math.max(1, bounds.maxX - bounds.minX), height / Math.max(1, bounds.maxY - bounds.minY))
    return {
      x: (bounds.minX + bounds.maxX) / 2,
      y: (bounds.minY + bounds.maxY) / 2,
      zoom: Math.max(MIN_ZOOM, Math.min(1.6, zoom)),
    }
  }

  private world(dotX: number, dotY: number): { x: number; y: number } {
    const centre = this.centre()
    return {
      x: (dotX - centre.x) / this.camera.zoom + this.camera.x,
      y: (dotY - centre.y) / this.camera.zoom + this.camera.y,
    }
  }

  private zoomAt(dotX: number, dotY: number, factor: number): void {
    const before = this.world(dotX, dotY)
    const zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, this.camera.zoom * factor))
    const centre = this.centre()
    this.auto = false
    this.camera = {
      zoom,
      x: before.x - (dotX - centre.x) / zoom,
      y: before.y - (dotY - centre.y) / zoom,
    }
  }

  private nodeAt(dotX: number, dotY: number): string | null {
    let best: string | null = null
    let bestGap = Infinity
    for (const body of this.sim.bodies) {
      const point = this.project(body)
      const gap = Math.hypot(point.x - dotX, point.y - dotY) - point.r
      if (gap <= 3.5 && gap < bestGap) {
        best = body.id
        bestGap = gap
      }
    }
    return best
  }

  private select(id: string): void {
    this.selected = id
    this.hover = null
    const body = this.sim.body(id)
    if (!body) return
    const point = this.project(body)
    const inside = point.x >= 8 && point.x <= this.cols * 2 - 8 && point.y >= 8 && point.y <= (this.rows - 1 - this.legendRows) * 4 - 4
    if (inside) return
    this.auto = false
    this.camera = { ...this.camera, x: body.x, y: body.y }
  }

  private step(direction: 1 | -1): void {
    if (this.order.length === 0) return
    const current = this.selected ? this.order.indexOf(this.selected) : -1
    const next = current === -1 ? (direction === 1 ? 0 : this.order.length - 1) : (current + direction + this.order.length) % this.order.length
    const id = this.order[next]
    if (id) this.select(id)
  }

  private travel(direction: "left" | "right" | "up" | "down"): void {
    const from = this.selected ? this.sim.body(this.selected) : undefined
    if (!from) {
      this.step(1)
      return
    }
    const headingX = direction === "left" ? -1 : direction === "right" ? 1 : 0
    const headingY = direction === "up" ? -1 : direction === "down" ? 1 : 0
    let best: string | null = null
    let bestScore = Infinity
    for (const body of this.sim.bodies) {
      if (body.id === from.id) continue
      const dx = body.x - from.x
      const dy = body.y - from.y
      const distance = Math.hypot(dx, dy)
      if (distance === 0) continue
      const along = (dx * headingX + dy * headingY) / distance
      if (along < 0.5) continue
      const score = distance * (2 - along) * (this.links.get(from.id)?.has(body.id) ? 0.6 : 1)
      if (score < bestScore) {
        best = body.id
        bestScore = score
      }
    }
    if (best) this.select(best)
  }
}
