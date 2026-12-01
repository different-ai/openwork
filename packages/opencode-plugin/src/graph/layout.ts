export interface Body {
  readonly id: string
  readonly kind?: string
  x: number
  y: number
  vx: number
  vy: number
  radius: number
  degree: number
  pinned: boolean
}

export interface Link {
  readonly a: Body
  readonly b: Body
  readonly stretch: number
}

const ALPHA_MIN = 0.004
const ALPHA_DECAY = 0.985
const DAMPING = 0.82
const LINK_LENGTH = 26
const REPEL = 520
const REPEL_REACH = 160
const GRAVITY = 0.012
const BAND_Y = 74
const BAND_PULL = 0.085
const STEP_MS = 16
const MAX_STEPS = 4

function targetBandY(kind: string | undefined): number {
  if (kind === "model") return -BAND_Y
  if (kind === "connector") return BAND_Y
  return 0
}

function linkStretch(aKind: string | undefined, bKind: string | undefined): number {
  if (aKind === "model" || bKind === "model") return 1.55
  if (aKind === "connector" || bKind === "connector") return 1.55
  return 1
}

export function seedOf(text: string): number {
  let hash = 2166136261
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

export function unit(seed: number, salt: number): number {
  let value = (seed ^ Math.imul(salt + 1, 0x9e3779b1)) >>> 0
  value = Math.imul(value ^ (value >>> 15), 0x2c1b3c6d)
  value = Math.imul(value ^ (value >>> 12), 0x297a2d39)
  return ((value ^ (value >>> 15)) >>> 0) / 4294967296
}

export class Simulation {
  bodies: Body[] = []
  links: Link[] = []
  alpha = 0
  private squash = 1
  private alphaFloor = 0
  private carry = 0
  private byId = new Map<string, Body>()

  get asleep(): boolean {
    return this.alpha <= ALPHA_MIN && this.alphaFloor === 0
  }

  body(id: string): Body | undefined {
    return this.byId.get(id)
  }

  setGraph(nodes: readonly { id: string; kind?: string }[], edges: readonly { from: string; to: string }[]): string[] {
    const previous = this.byId
    const next = new Map<string, Body>()
    const added: string[] = []
    const pairs = edges.filter((edge) => edge.from !== edge.to)
    const anchors = new Map<string, string[]>()
    for (const edge of pairs) {
      anchors.set(edge.from, [...(anchors.get(edge.from) ?? []), edge.to])
      anchors.set(edge.to, [...(anchors.get(edge.to) ?? []), edge.from])
    }
    for (const node of nodes) {
      const existing = previous.get(node.id)
      if (existing) {
        next.set(node.id, existing)
        continue
      }
      const seed = seedOf(node.id)
      const anchor = (anchors.get(node.id) ?? []).map((id) => previous.get(id)).find((body) => body !== undefined)
      const angle = unit(seed, 1) * Math.PI * 2
      const reach = anchor ? 6 + unit(seed, 2) * 6 : 10 + unit(seed, 2) * 30
      const band = targetBandY(node.kind)
      next.set(node.id, {
        id: node.id,
        kind: node.kind,
        x: (anchor?.x ?? 0) + Math.cos(angle) * reach,
        y: band !== 0 ? band * 0.75 + (unit(seed, 3) - 0.5) * 18 : (anchor?.y ?? 0) + Math.sin(angle) * reach,
        vx: 0,
        vy: 0,
        radius: 1.5,
        degree: 0,
        pinned: false,
      })
      added.push(node.id)
    }
    const removed = [...previous.keys()].some((id) => !next.has(id))
    this.byId = next
    this.bodies = [...next.values()]
    for (const body of this.bodies) body.degree = 0
    this.links = []
    for (const edge of pairs) {
      const a = next.get(edge.from)
      const b = next.get(edge.to)
      if (!a || !b) continue
      a.degree++
      b.degree++
      this.links.push({ a, b, stretch: linkStretch(a.kind, b.kind) })
    }
    for (const body of this.bodies) body.radius = Math.min(5.6, 1.7 + Math.sqrt(body.degree) * 0.72)
    if (added.length > 0 || removed) this.reheat(previous.size === 0 ? 1 : 0.35)
    return previous.size === 0 ? [] : added
  }

  shape(aspect: number): void {
    const squash = Math.max(0.75, Math.min(2.4, aspect)) ** 2
    if (Math.abs(squash - this.squash) < 0.2) return
    this.squash = squash
    if (this.bodies.length > 0) this.reheat(0.4)
  }

  reheat(alpha = 0.5): void {
    this.alpha = Math.max(this.alpha, alpha)
  }

  hold(active: boolean): void {
    this.alphaFloor = active ? 0.25 : 0
    if (active) this.reheat(0.25)
  }

  advance(elapsedMs: number): boolean {
    if (this.asleep) return false
    this.carry = Math.min(this.carry + elapsedMs, STEP_MS * MAX_STEPS)
    let moved = false
    while (this.carry >= STEP_MS && !this.asleep) {
      this.carry -= STEP_MS
      this.step()
      moved = true
    }
    return moved
  }

  settle(maxSteps = 600): void {
    for (let index = 0; index < maxSteps && !this.asleep; index++) this.step()
  }

  private step(): void {
    const alpha = Math.max(this.alpha, this.alphaFloor)
    const bodies = this.bodies
    for (let i = 0; i < bodies.length; i++) {
      const a = bodies[i]
      if (!a) continue
      for (let j = i + 1; j < bodies.length; j++) {
        const b = bodies[j]
        if (!b) continue
        let dx = b.x - a.x
        let dy = b.y - a.y
        let distance = dx * dx + dy * dy
        if (distance > REPEL_REACH * REPEL_REACH) continue
        if (distance < 0.01) {
          const angle = unit(seedOf(a.id), j) * Math.PI * 2
          dx = Math.cos(angle) * 0.1
          dy = Math.sin(angle) * 0.1
          distance = 0.01
        }
        const length = Math.sqrt(distance)
        const gap = a.radius + b.radius + 3
        const push = (REPEL * alpha) / distance + (length < gap ? (gap - length) * 0.5 : 0)
        const fx = (dx / length) * push
        const fy = (dy / length) * push
        a.vx -= fx
        a.vy -= fy
        b.vx += fx
        b.vy += fy
      }
    }
    for (const link of this.links) {
      const dx = link.b.x - link.a.x
      const dy = link.b.y - link.a.y
      const length = Math.sqrt(dx * dx + dy * dy) || 0.01
      const rest = (LINK_LENGTH + (link.a.radius + link.b.radius) * 2) * link.stretch
      const strength = (0.9 / Math.min(link.a.degree, link.b.degree)) * alpha
      const pull = ((length - rest) / length) * strength
      const share = link.a.degree / (link.a.degree + link.b.degree)
      link.a.vx += dx * pull * (1 - share)
      link.a.vy += dy * pull * (1 - share)
      link.b.vx -= dx * pull * share
      link.b.vy -= dy * pull * share
    }
    const hasBands = bodies.some((body) => targetBandY(body.kind) !== 0)
    for (const body of bodies) {
      if (body.pinned) {
        body.vx = 0
        body.vy = 0
        continue
      }
      const band = hasBands ? targetBandY(body.kind) : 0
      const verticalPull = band !== 0 ? (band - body.y) * BAND_PULL * alpha : -body.y * GRAVITY * this.squash * alpha
      body.vx = (body.vx - body.x * GRAVITY * alpha) * DAMPING
      body.vy = (body.vy + verticalPull) * DAMPING
      body.x += body.vx
      body.y += body.vy
    }
    this.alpha *= ALPHA_DECAY
  }

  bounds(): { minX: number; minY: number; maxX: number; maxY: number } {
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const body of this.bodies) {
      minX = Math.min(minX, body.x - body.radius)
      minY = Math.min(minY, body.y - body.radius)
      maxX = Math.max(maxX, body.x + body.radius)
      maxY = Math.max(maxY, body.y + body.radius)
    }
    return this.bodies.length === 0 ? { minX: -1, minY: -1, maxX: 1, maxY: 1 } : { minX, minY, maxX, maxY }
  }
}
