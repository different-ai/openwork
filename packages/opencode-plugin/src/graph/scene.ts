import { seedOf, unit } from "./layout.ts"
import { KIND_LABELS, NODE_KINDS, type GraphNode } from "./model.ts"
import { clipText, mix, textWidth, type Rgb, type Surface } from "./paint.ts"
import type { GraphView } from "./view.ts"

interface Point {
  readonly node: GraphNode
  readonly x: number
  readonly y: number
  readonly r: number
  readonly color: Rgb
  readonly emphasis: number
  readonly heat: number
  readonly bloom: number
  readonly degree: number
}

interface Segment {
  readonly text: string
  readonly color: Rgb
  readonly bold?: boolean
}

interface Card {
  readonly col: number
  readonly row: number
  readonly width: number
  readonly accent: Rgb
  readonly lines: readonly (readonly Segment[])[]
}

const HINTS: readonly (readonly [string, string])[] = [
  ["drag", "move"],
  ["scroll", "zoom"],
  ["tab", "next"],
  ["enter", "open"],
  ["b", "browse"],
  ["1-0", "filter"],
  ["f", "fit"],
  ["r", "shuffle"],
  ["esc", "close"],
]
const BROWSE_HINTS: readonly (readonly [string, string])[] = [
  ["↑↓", "move"],
  ["enter", "open"],
  ["←", "back"],
  ["]", "forward"],
  ["1-0", "jump"],
  ["m", "map"],
  ["q", "close"],
]
const DUST_SPACING = 24
const PULSE_MS = 1300
const RIPPLE_MS = 900
const CARD_NEIGHBOURS = 6

function clamp(value: number): number {
  return value <= 0 ? 0 : value >= 1 ? 1 : value
}

const ALWAYS_LABELLED = 6

export function drawScene(surface: Surface, view: GraphView): void {
  surface.resize(view.cols, view.rows)
  surface.clear()
  const palette = view.palette
  if (view.cols < 24 || view.rows < 6) {
    surface.text(0, 0, clipText(view.title || "Organization", view.cols), palette.muted)
    surface.compose(palette.background, palette.glow)
    return
  }
  if (view.browsing) drawBrowse(surface, view)
  else if (view.status.kind === "ready") drawGraph(surface, view)
  else if (view.status.kind === "loading") drawLoading(surface, view)
  else drawMessage(surface, view, view.status.title, view.status.lines)
  drawHeader(surface, view)
  drawLegend(surface, view)
  drawFooter(surface, view)
  surface.compose(palette.background, palette.glow)
}

function drawGraph(surface: Surface, view: GraphView): void {
  const palette = view.palette
  const background = palette.background
  const focus = view.focus
  const near = focus ? new Set([...(view.links.get(focus) ?? []), ...(view.also.get(focus) ?? [])]) : undefined
  const points = new Map<string, Point>()
  for (const body of view.sim.bodies) {
    const node = view.nodes.get(body.id)
    if (!node) continue
    const projected = view.project(body)
    const kind = palette.kinds[node.kind]
    points.set(body.id, {
      node,
      x: projected.x,
      y: projected.y,
      r: projected.r,
      color: node.muted ? mix(kind, palette.faint, 0.5) : kind,
      emphasis: view.emphasis.get(body.id) ?? 1,
      heat: view.heat.get(body.id) ?? 0,
      bloom: view.bloom(body.id),
      degree: body.degree,
    })
  }

  drawDust(surface, view)

  const gated = new Set(view.guards.flatMap((guard) => [`${guard.actor}|${guard.connector}`, `${guard.connector}|${guard.actor}`]))
  const guardMarks: { col: number; row: number; glyph: string; color: Rgb }[] = []
  const callouts: { col: number; row: number; text: string; color: Rgb }[] = []
  const lanes: (readonly [number, number, number, number])[] = []

  for (const link of view.sim.links) {
    const a = points.get(link.a.id)
    const b = points.get(link.b.id)
    if (!a || !b) continue
    if (gated.has(`${link.a.id}|${link.b.id}`)) continue
    const dx = b.x - a.x
    const dy = b.y - a.y
    const length = Math.hypot(dx, dy)
    const gapA = a.r + 1.6
    const gapB = b.r + 1.6
    if (length <= gapA + gapB) continue
    const grown = clamp(Math.min(a.bloom, b.bloom))
    if (grown <= 0) continue
    const heat = Math.max(a.heat, b.heat)
    const strength = clamp((0.44 + 0.5 * heat) * Math.min(a.emphasis, b.emphasis) * grown)
    const ux = dx / length
    const uy = dy / length
    const x0 = a.x + ux * gapA
    const y0 = a.y + uy * gapA
    const x1 = b.x - ux * gapB
    const y1 = b.y - uy * gapB
    surface.line(x0, y0, x1, y1, mix(background, a.color, strength), mix(background, b.color, strength), 1 + heat * 2)
    if (heat <= 0.05) continue
    const outward = a.heat >= b.heat
    const phase = (view.clock / PULSE_MS + unit(seedOf(`${link.a.id}|${link.b.id}`), 3)) % 1
    for (let tail = 0; tail < 4; tail++) {
      const travelled = phase - tail * 0.035
      if (travelled < 0) continue
      const t = outward ? travelled : 1 - travelled
      surface.dot(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, mix(outward ? b.color : a.color, palette.bright, 0.75 - tail * 0.15), (9 - tail * 2) * heat)
    }
  }

  for (const meter of view.meters) {
    const a = points.get(meter.spender)
    const b = points.get(meter.model)
    if (!a || !b) continue
    const show = clamp(Math.max(a.heat, b.heat) * Math.min(a.bloom, b.bloom))
    if (show <= 0.02) continue
    const dx = b.x - a.x
    const dy = b.y - a.y
    const length = Math.hypot(dx, dy)
    const gapA = a.r + 2.4
    const gapB = b.r + 2.4
    if (length <= gapA + gapB) continue
    const ux = dx / length
    const uy = dy / length
    const x0 = a.x + ux * gapA
    const y0 = a.y + uy * gapA
    const x1 = b.x - ux * gapB
    const y1 = b.y - uy * gapB
    const tone = meter.stopped ? palette.kinds.model : palette.kinds.limit
    const track = mix(background, tone, 0.5 * show)
    surface.line(x0, y0, x1, y1, track, track, 1)
    const fill = clamp(meter.fill)
    if (fill > 0.01) {
      const ink = mix(background, tone, show)
      const fx = x0 + (x1 - x0) * fill
      const fy = y0 + (y1 - y0) * fill
      for (const side of [-1, 0, 1]) surface.line(x0 - uy * side, y0 + ux * side, fx - uy * side, fy + ux * side, ink, ink, 6)
      lanes.push([x0, y0, fx, fy])
    }
    if (a.heat > 0.3 && meter.label) {
      callouts.push({
        col: Math.round(((x0 + x1) / 2) / 2 - textWidth(meter.label) / 2),
        row: Math.floor(((y0 + y1) / 2) / 4) - 1,
        text: meter.label,
        color: tone,
      })
    }
    if (a.heat <= 0.05 || meter.stopped || fill >= 0.999) continue
    const phase = (view.clock / PULSE_MS + unit(seedOf(`${meter.spender}|${meter.model}`), 3)) % 1
    for (let tail = 0; tail < 4; tail++) {
      const travelled = phase - tail * 0.035
      if (travelled < 0) continue
      surface.dot(x0 + (x1 - x0) * travelled, y0 + (y1 - y0) * travelled, mix(tone, palette.bright, 0.6 - tail * 0.12), (9 - tail * 2) * a.heat)
    }
  }

  for (const guard of view.guards) {
    const a = points.get(guard.actor)
    const b = points.get(guard.connector)
    if (!a || !b) continue
    const grown = clamp(Math.min(a.bloom, b.bloom))
    const heat = Math.max(a.heat, b.heat)
    const linked = view.links.get(guard.actor)?.has(guard.connector) === true
    const show = linked ? clamp((0.5 + 0.5 * heat) * Math.min(a.emphasis, b.emphasis) * grown) : clamp(heat * grown)
    if (show <= 0.02) continue
    const dx = b.x - a.x
    const dy = b.y - a.y
    const length = Math.hypot(dx, dy)
    const gapA = a.r + 2.2
    const gapB = b.r + 2.2
    if (length <= gapA + gapB + 6) continue
    const ux = dx / length
    const uy = dy / length
    const x0 = a.x + ux * gapA
    const y0 = a.y + uy * gapA
    const x1 = b.x - ux * gapB
    const y1 = b.y - uy * gapB
    const mx = (x0 + x1) / 2
    const my = (y0 + y1) / 2
    const ink = mix(background, b.color, show)
    const wide = heat > 0.3
    const sides = wide ? [-1, 0, 1] : [0]
    const weight = wide ? 6 : 1.5
    const shut = guard.state === "closed"
    for (const side of shut ? [0] : sides) surface.line(mx - uy * side, my + ux * side, x1 - uy * side, y1 + ux * side, ink, ink, shut ? 1.5 : weight)
    if (wide && !shut) lanes.push([x0 + (x1 - x0) * 0.12, y0 + (y1 - y0) * 0.12, x0 + (x1 - x0) * 0.88, y0 + (y1 - y0) * 0.88])
    if (guard.state === "all") {
      for (const side of sides) surface.line(x0 - uy * side, y0 + ux * side, mx - uy * side, my + ux * side, ink, ink, weight)
    } else if (guard.state === "some") {
      surface.line(x0, y0, mx, my, ink, ink, weight)
    } else {
      const faint = mix(background, palette.muted, show)
      for (let step = 3; step < length / 2 - gapA; step += 3) surface.dot(mx - ux * step, my - uy * step, faint, 2)
    }
    const gCol = Math.floor(mx / 2)
    const gRow = Math.floor(my / 4)
    guardMarks.push({
      col: gCol,
      row: gRow,
      glyph: guard.state === "all" ? "◇" : guard.state === "some" ? "⬖" : "⬥",
      color: shut ? mix(background, palette.muted, clamp(show * 1.2)) : mix(background, mix(b.color, palette.bright, 0.3), clamp(show * 1.3)),
    })
    if (wide && !shut && guard.label) {
      callouts.push({ col: gCol + 2, row: gRow, text: guard.label, color: b.color })
    }
  }

  for (const ripple of view.ripples) {
    const point = points.get(ripple.id)
    if (!point) continue
    const t = clamp((view.clock - ripple.start) / RIPPLE_MS)
    surface.ring(point.x, point.y, point.r + 2 + t * 16, mix(point.color, background, t), 2 * (1 - t))
  }

  for (const point of points.values()) {
    if (point.bloom <= 0) continue
    const radius = point.r * point.bloom
    const lit = mix(mix(background, point.color, 0.25 + 0.75 * point.emphasis), palette.bright, point.heat * 0.3)
    const glow = (point.node.muted ? 0.07 : 0.22) * point.emphasis + point.heat * 0.5
    surface.halo(point.x, point.y, radius * 2.4 + 5 + point.heat * 6, point.color, glow * clamp(point.bloom))
    surface.disc(point.x, point.y, radius, lit, 8, point.node.muted && radius >= 2.2)
    if (point.node.id === view.selected) surface.ring(point.x, point.y, radius + 2.6, mix(point.color, palette.bright, 0.6), 6)
  }

  const top = 1
  const bottom = view.rows - 1 - view.legendRows
  const cols = view.cols
  const occupied = new Uint8Array(cols * view.rows)
  const mark = (col: number, row: number, width: number, height: number) => {
    for (let y = Math.max(0, row); y < Math.min(view.rows, row + height); y++) {
      for (let x = Math.max(0, col); x < Math.min(cols, col + width); x++) occupied[y * cols + x] = 1
    }
  }
  const free = (col: number, row: number, width: number) => {
    if (row < top || row >= bottom || col < 0 || col + width > cols) return false
    for (let x = Math.max(0, col - 1); x < Math.min(cols, col + width + 1); x++) {
      if (occupied[row * cols + x]) return false
    }
    return true
  }
  for (const point of points.values()) {
    const left = Math.floor((point.x - point.r) / 2)
    const right = Math.floor((point.x + point.r) / 2)
    const up = Math.floor((point.y - point.r) / 4)
    const down = Math.floor((point.y + point.r) / 4)
    mark(left, up, right - left + 1, down - up + 1)
  }
  for (const [ax, ay, bx, by] of lanes) {
    const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay)))
    for (let step = 0; step <= steps; step++) {
      const col = Math.floor((ax + ((bx - ax) * step) / steps) / 2)
      const row = Math.floor((ay + ((by - ay) * step) / steps) / 4)
      if (col >= 0 && col < cols && row >= 0 && row < view.rows) occupied[row * cols + col] = 1
    }
  }
  for (const guard of guardMarks) {
    if (guard.row < top || guard.row >= bottom) continue
    surface.text(guard.col, guard.row, guard.glyph, guard.color, { bold: true })
    mark(guard.col - 1, guard.row, 3, 1)
  }
  const focused = focus ? points.get(focus) : undefined
  const card = focused ? cardFor(view, focused, top, bottom) : null
  if (card) mark(card.col - 1, card.row, card.width + 2, card.lines.length + 2)
  for (const callout of callouts) {
    const clipped = clipText(callout.text, 24)
    const width = textWidth(clipped)
    if (!free(callout.col, callout.row, width)) continue
    surface.text(callout.col, callout.row, clipped, callout.color, { bold: true })
    mark(callout.col, callout.row, width, 1)
  }

  const ranked = [...points.values()].sort((a, b) => rank(b, focus, near) - rank(a, focus, near))
  for (const [order, point] of ranked.entries()) {
    const isFocus = point.node.id === focus
    const isNear = near?.has(point.node.id) === true
    const sized = order < ALWAYS_LABELLED ? 1 : clamp((point.r - 1.15) / 0.6)
    const fade = isFocus || isNear ? 1 : sized * clamp((point.emphasis - 0.3) / 0.5)
    const shown = fade * clamp(point.bloom)
    if (shown < 0.3) continue
    const text = clipText(point.node.label, isFocus ? 32 : 20)
    const width = textWidth(text)
    const below = Math.floor((point.y + point.r) / 4) + 1
    const above = Math.floor((point.y - point.r) / 4) - 1
    const middle = Math.floor(point.y / 4)
    const centred = Math.round(point.x / 2 - width / 2)
    const spots: readonly (readonly [number, number])[] = [
      [centred, below],
      [centred, above],
      [Math.ceil((point.x + point.r) / 2) + 2, middle],
      [Math.floor((point.x - point.r) / 2) - 1 - width, middle],
    ]
    let spot = spots.find(([col, row]) => free(col, row, width))
    if (!spot && isFocus && below >= top && below < bottom) spot = [Math.max(0, Math.min(cols - width, centred)), below]
    if (!spot) continue
    const color = isFocus ? palette.bright : isNear ? mix(palette.text, point.color, 0.25) : mix(background, mix(palette.muted, point.color, 0.3), shown)
    surface.text(spot[0], spot[1], text, color, { bold: isFocus })
    mark(spot[0], spot[1], width, 1)
  }

  if (card) drawCard(surface, view, card)
}

function rank(point: Point, focus: string | null, near: ReadonlySet<string> | undefined): number {
  if (point.node.id === focus) return 1e6
  return (near?.has(point.node.id) ? 1e4 : 0) + point.degree * 10 + point.r
}

function drawDust(surface: Surface, view: GraphView): void {
  const zoom = view.camera.zoom
  let spacing = DUST_SPACING * zoom
  while (spacing < 14) spacing *= 2
  while (spacing >= 28) spacing /= 2
  const origin = view.project({ id: "", x: 0, y: 0, vx: 0, vy: 0, radius: 0, degree: 0, pinned: false })
  const color = mix(view.palette.background, view.palette.text, 0.16)
  const startX = origin.x - Math.ceil(origin.x / spacing) * spacing
  const startY = origin.y - Math.ceil(origin.y / spacing) * spacing
  for (let y = startY; y < surface.dotsHigh; y += spacing) {
    for (let x = startX; x < surface.dotsWide; x += spacing) surface.dot(x, y, color, 0.04)
  }
}

function cardFor(view: GraphView, point: Point, top: number, bottom: number): Card | null {
  if (view.cols < 56 || bottom - top < 10) return null
  const palette = view.palette
  const node = point.node
  const linked = [...(view.links.get(node.id) ?? [])]
    .map((id) => view.nodes.get(id))
    .filter((entry): entry is GraphNode => entry !== undefined)
    .sort((a, b) => NODE_KINDS.indexOf(a.kind) - NODE_KINDS.indexOf(b.kind) || a.label.localeCompare(b.label))
  const keyWidth = Math.min(16, Math.max(0, ...node.facts.map(([key]) => textWidth(key))) + 2)
  const longest = Math.max(
    textWidth(node.label),
    ...node.facts.map(([, value]) => keyWidth + textWidth(value)),
    ...linked.slice(0, CARD_NEIGHBOURS).map((entry) => textWidth(entry.label) + 2),
  )
  const inner = Math.max(22, Math.min(38, longest))
  const lines: Segment[][] = [
    [{ text: KIND_LABELS[node.kind].one.toUpperCase(), color: mix(point.color, palette.text, 0.15) }],
    [{ text: clipText(node.label, inner), color: palette.bright, bold: true }],
  ]
  if (node.facts.length > 0) lines.push([])
  for (const [key, value] of node.facts) {
    const bar = /^(█*)(░*) (.*)$/.exec(value)
    const stopped = /stopped|reached/i.test(value)
    const warm = bar && bar[2] === "" ? palette.kinds.model : palette.kinds.limit
    const guard = /^([◇⬖⬥]) (.*)$/u.exec(value)
    if (guard) {
      const shut = guard[1] === "⬥"
      lines.push([
        { text: clipText(key, keyWidth - 1).padEnd(keyWidth), color: palette.muted },
        { text: `${guard[1]} `, color: shut ? palette.muted : palette.kinds.connector, bold: true },
        { text: clipText(guard[2] ?? "", inner - keyWidth - 2), color: shut ? palette.muted : palette.text, bold: guard[1] === "⬖" },
      ])
    } else if (bar) {
      lines.push([
        { text: clipText(key, keyWidth - 1).padEnd(keyWidth), color: palette.muted },
        { text: bar[1] ?? "", color: warm },
        { text: bar[2] ?? "", color: palette.faint },
        { text: ` ${clipText(bar[3] ?? "", inner - keyWidth - 9)}`, color: stopped ? palette.kinds.model : palette.text, bold: stopped },
      ])
    } else {
      lines.push([
        { text: clipText(key, keyWidth - 1).padEnd(keyWidth), color: palette.muted },
        { text: clipText(value, inner - keyWidth), color: stopped ? palette.kinds.model : palette.text, bold: stopped },
      ])
    }
  }
  if (linked.length > 0) {
    lines.push([], [{ text: `Linked to ${linked.length}`, color: palette.muted }])
    for (const entry of linked.slice(0, CARD_NEIGHBOURS)) {
      lines.push([
        { text: "● ", color: palette.kinds[entry.kind] },
        { text: clipText(entry.label, inner - 2), color: palette.text },
      ])
    }
    if (linked.length > CARD_NEIGHBOURS) lines.push([{ text: `+ ${linked.length - CARD_NEIGHBOURS} more`, color: palette.faint }])
  }
  const width = inner + 4
  const row = top + 1
  const height = Math.min(lines.length, bottom - row - 3)
  const right = view.cols - width - 2
  const overlaps = point.x / 2 >= right - 3 && point.y / 4 <= row + height + 2
  return { col: overlaps ? 2 : right, row, width, accent: point.color, lines: lines.slice(0, height) }
}

function drawCard(surface: Surface, view: GraphView, card: Card): void {
  const palette = view.palette
  const height = card.lines.length + 2
  surface.fill(card.col, card.row, card.width, height, palette.raised)
  for (let line = 0; line < height; line++) surface.text(card.col, card.row + line, "▎", card.accent)
  card.lines.forEach((segments, index) => {
    let col = card.col + 2
    for (const segment of segments) col += surface.text(col, card.row + 1 + index, segment.text, segment.color, { bold: segment.bold, max: card.col + card.width - 2 - col })
  })
}

function drawHeader(surface: Surface, view: GraphView): void {
  const palette = view.palette
  surface.fill(0, 0, view.cols, 1, palette.background)
  let col = 1
  col += surface.text(col, 0, "◆ ", palette.kinds.agent)
  col += surface.text(col, 0, clipText(view.title || "Organization", Math.max(8, view.cols - 30)), palette.bright, { bold: true })
  const note = view.note ? `● ${view.note}` : ""
  const noteWidth = textWidth(note)
  const room = view.cols - 1 - noteWidth - 2
  if (view.status.kind === "ready") {
    const summary = `${view.visible.nodes.length} nodes · ${view.visible.edges.length} links`
    if (col + 3 + textWidth(summary) <= room) surface.text(col + 3, 0, summary, palette.muted)
  }
  if (note && view.cols - 1 - noteWidth > col + 2) {
    const start = view.cols - 1 - noteWidth
    surface.text(start, 0, "●", view.fresh ? palette.live : palette.stale)
    surface.text(start + 2, 0, view.note, palette.muted)
  }
}

function drawLegend(surface: Surface, view: GraphView): void {
  const palette = view.palette
  const first = view.chips[0]
  if (!first) return
  surface.fill(0, first.row, view.cols, view.legendRows, palette.background)
  for (const chip of view.chips) {
    const hidden = !view.browsing && view.hidden.has(chip.kind)
    const parts = chip.text.split(" ")
    const key = parts[0] ?? ""
    const count = parts.length > 2 ? (parts[parts.length - 1] ?? "") : ""
    const label = parts.slice(1, count ? -1 : undefined).join(" ")
    let col = chip.col
    col += surface.text(col, chip.row, hidden ? "○ " : "● ", hidden ? palette.faint : palette.kinds[chip.kind])
    col += surface.text(col, chip.row, `${key} `, palette.faint)
    col += surface.text(col, chip.row, `${label} `, hidden ? palette.faint : palette.text)
    surface.text(col, chip.row, count, hidden ? palette.faint : palette.muted)
  }
}

function drawFooter(surface: Surface, view: GraphView): void {
  const palette = view.palette
  const row = view.rows - 1
  surface.fill(0, row, view.cols, 1, palette.background)
  const hints = view.browsing ? [...BROWSE_HINTS] : view.status.kind === "ready" ? [...HINTS] : HINTS.slice(-1)
  const width = () => hints.reduce((total, [key, action]) => total + textWidth(key) + textWidth(action) + 4, 0)
  while (hints.length > 1 && width() > view.cols - 2) hints.splice(hints.length - 2, 1)
  let col = 1
  for (const [key, action] of hints) {
    col += surface.text(col, row, `${key} `, palette.text)
    col += surface.text(col, row, `${action}   `, palette.faint)
  }
}

function drawBrowse(surface: Surface, view: GraphView): void {
  const layout = view.browse()
  if (!layout) return
  const palette = view.palette
  const last = layout.crumbs[layout.crumbs.length - 1]
  for (const crumb of layout.crumbs) {
    if (crumb.depth > 0) surface.text(crumb.col - 2, 1, "›", palette.faint)
    surface.text(crumb.col, 1, crumb.text, crumb === last ? palette.text : palette.muted, { bold: crumb === last })
  }
  const left = 2
  const right = view.cols - 2
  const links = layout.rows.filter((row) => row.type === "link")
  const labelWidth = Math.min(Math.max(12, Math.floor((right - left) * 0.5)), Math.max(0, ...links.map((row) => (row.type === "link" ? textWidth(row.label) : 0))) + 2)
  const keyWidth = Math.min(18, Math.max(0, ...layout.rows.map((row) => (row.type === "fact" ? textWidth(row.key) : 0))) + 2)
  for (let line = 0; line < layout.height; line++) {
    const position = layout.scroll + line
    const row = layout.rows[position]
    if (!row) break
    const y = layout.top + line
    if (row.type === "title") {
      let col = left
      col += surface.text(col, y, "● ", palette.kinds[row.kind])
      col += surface.text(col, y, clipText(row.text, Math.max(8, right - col - textWidth(row.tag) - 3)), palette.bright, { bold: true })
      if (row.tag) surface.text(col + 3, y, row.tag.toUpperCase(), mix(palette.kinds[row.kind], palette.text, 0.15))
    } else if (row.type === "fact") {
      surface.text(left + 2, y, clipText(row.key, keyWidth - 1), palette.muted)
      surface.text(left + 2 + keyWidth, y, clipText(row.value, Math.max(4, right - left - 2 - keyWidth)), palette.text)
    } else if (row.type === "heading") {
      const col = left + surface.text(left, y, row.text.toUpperCase(), palette.muted)
      surface.text(col + 1, y, String(row.count), palette.faint)
    } else if (row.type === "note") {
      surface.text(left + 2, y, clipText(row.text, right - left - 2), palette.faint)
    } else if (row.type === "link") {
      const current = position === layout.cursorRow
      const hovered = position === layout.hoverRow
      if (current || hovered) surface.fill(left - 1, y, right - left + 2, 1, current ? palette.raised : mix(palette.background, palette.raised, 0.5))
      surface.text(left, y, current ? "›" : " ", palette.bright, { bold: true })
      const kind = palette.kinds[row.kind]
      surface.text(left + 2, y, row.muted ? "○ " : "● ", row.muted ? mix(kind, palette.faint, 0.5) : kind)
      const label = clipText(row.label, Math.max(4, Math.min(labelWidth, right - left - 4)))
      surface.text(left + 4, y, label, current ? palette.bright : row.muted ? palette.muted : palette.text, { bold: current })
      const detailCol = left + 4 + labelWidth + 1
      if (row.detail && right - detailCol >= 6) surface.text(detailCol, y, clipText(row.detail, right - detailCol), current ? palette.text : palette.muted)
    }
  }
  if (layout.scroll > 0) surface.text(view.cols - 2, layout.top, "▲", palette.faint)
  if (layout.scroll + layout.height < layout.rows.length) surface.text(view.cols - 2, layout.top + layout.height - 1, "▼", palette.faint)
}

function drawLoading(surface: Surface, view: GraphView): void {
  const palette = view.palette
  const cx = view.cols
  const cy = view.rows * 2 - 4
  const radius = Math.max(6, Math.min(16, view.rows * 4 * 0.2))
  surface.ring(cx, cy, radius, mix(palette.background, palette.text, 0.14), 1)
  const kinds = [palette.kinds.member, palette.kinds.agent, palette.kinds.connector]
  kinds.forEach((color, index) => {
    const head = view.clock / 520 + (index * Math.PI * 2) / 3
    for (let tail = 0; tail < 14; tail++) {
      const angle = head - tail * 0.07
      surface.dot(cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius, mix(color, palette.background, tail / 14), 6 - tail * 0.35)
    }
    surface.halo(cx + Math.cos(head) * radius, cy + Math.sin(head) * radius, 9, color, 0.35)
  })
  const text = `Mapping your organization${".".repeat(1 + (Math.floor(view.clock / 400) % 3))}`
  surface.text(Math.round(view.cols / 2 - textWidth("Mapping your organization") / 2), Math.floor((cy + radius) / 4) + 2, text, palette.muted)
}

function drawMessage(surface: Surface, view: GraphView, title: string, lines: readonly string[]): void {
  const palette = view.palette
  const middle = Math.floor(view.rows / 2) - 1
  const max = view.cols - 4
  surface.ring(view.cols, (middle - 3) * 4 + 2, 5, mix(palette.background, palette.text, 0.3), 1)
  const heading = clipText(title, max)
  surface.text(Math.round(view.cols / 2 - textWidth(heading) / 2), middle, heading, palette.text, { bold: true })
  lines.forEach((line, index) => {
    const text = clipText(line, max)
    surface.text(Math.round(view.cols / 2 - textWidth(text) / 2), middle + 2 + index, text, palette.muted)
  })
}
