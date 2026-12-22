export type Rgb = readonly [number, number, number]

export const DRAWN = 1
export const BOLD = 2

const DOT_BITS = [
  [0x01, 0x08],
  [0x02, 0x10],
  [0x04, 0x20],
  [0x40, 0x80],
] as const

export function mix(from: Rgb, to: Rgb, amount: number): Rgb {
  const t = amount <= 0 ? 0 : amount >= 1 ? 1 : amount
  return [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t, from[2] + (to[2] - from[2]) * t]
}

export function pack(color: Rgb): number {
  const channel = (value: number) => (value <= 0 ? 0 : value >= 255 ? 255 : Math.round(value))
  return (channel(color[0]) << 16) | (channel(color[1]) << 8) | channel(color[2])
}

export function hex(value: string): Rgb {
  const number = Number.parseInt(value.replace("#", ""), 16)
  return [(number >> 16) & 255, (number >> 8) & 255, number & 255]
}

function codePointWidth(point: number): number {
  if (point < 0x20 || (point >= 0x7f && point < 0xa0)) return 0
  if ((point >= 0x300 && point <= 0x36f) || (point >= 0x200b && point <= 0x200f) || (point >= 0xfe00 && point <= 0xfe0f) || (point >= 0x1ab0 && point <= 0x1aff) || (point >= 0x20d0 && point <= 0x20ff) || point === 0xfeff) return 0
  if (
    (point >= 0x1100 && point <= 0x115f) ||
    (point >= 0x2e80 && point <= 0xa4cf) ||
    (point >= 0xac00 && point <= 0xd7a3) ||
    (point >= 0xf900 && point <= 0xfaff) ||
    (point >= 0xfe30 && point <= 0xfe4f) ||
    (point >= 0xff00 && point <= 0xff60) ||
    (point >= 0xffe0 && point <= 0xffe6) ||
    (point >= 0x1f300 && point <= 0x1faff) ||
    (point >= 0x20000 && point <= 0x3fffd)
  ) return 2
  return 1
}

export function textWidth(value: string): number {
  let width = 0
  for (const char of value) width += codePointWidth(char.codePointAt(0) ?? 0)
  return width
}

export function clipText(value: string, max: number): string {
  if (max <= 0) return ""
  if (textWidth(value) <= max) return value
  let width = 0
  let result = ""
  for (const char of value) {
    const next = codePointWidth(char.codePointAt(0) ?? 0)
    if (width + next > max - 1) break
    width += next
    result += char
  }
  return `${result.trimEnd()}…`
}

export class Surface {
  cols = 0
  rows = 0
  chars = new Uint32Array(0)
  fg = new Uint32Array(0)
  bg = new Uint32Array(0)
  flags = new Uint8Array(0)
  private mask = new Uint8Array(0)
  private ink = new Float32Array(0)
  private tint = new Float32Array(0)
  private glyph = new Uint32Array(0)
  private glyphFg = new Uint32Array(0)
  private glyphBold = new Uint8Array(0)
  private solid = new Uint32Array(0)

  get dotsWide(): number {
    return this.cols * 2
  }

  get dotsHigh(): number {
    return this.rows * 4
  }

  resize(cols: number, rows: number): void {
    const nextCols = Math.max(0, Math.floor(cols))
    const nextRows = Math.max(0, Math.floor(rows))
    if (nextCols === this.cols && nextRows === this.rows) return
    this.cols = nextCols
    this.rows = nextRows
    const size = nextCols * nextRows
    this.chars = new Uint32Array(size)
    this.fg = new Uint32Array(size)
    this.bg = new Uint32Array(size)
    this.flags = new Uint8Array(size)
    this.mask = new Uint8Array(size)
    this.ink = new Float32Array(size * 4)
    this.tint = new Float32Array(size * 4)
    this.glyph = new Uint32Array(size)
    this.glyphFg = new Uint32Array(size)
    this.glyphBold = new Uint8Array(size)
    this.solid = new Uint32Array(size)
  }

  clear(): void {
    this.mask.fill(0)
    this.ink.fill(0)
    this.tint.fill(0)
    this.glyph.fill(0)
    this.glyphBold.fill(0)
    this.solid.fill(0)
  }

  dot(x: number, y: number, color: Rgb, weight = 1): void {
    this.plot(x, y, color[0], color[1], color[2], weight)
  }

  private plot(x: number, y: number, red: number, green: number, blue: number, weight: number): void {
    const px = Math.floor(x + 0.5)
    const py = Math.floor(y + 0.5)
    if (px < 0 || py < 0 || px >= this.cols * 2 || py >= this.rows * 4) return
    const cell = (py >> 2) * this.cols + (px >> 1)
    this.mask[cell] = (this.mask[cell] ?? 0) | (DOT_BITS[py & 3]?.[px & 1] ?? 0)
    const offset = cell * 4
    this.ink[offset] = (this.ink[offset] ?? 0) + red * weight
    this.ink[offset + 1] = (this.ink[offset + 1] ?? 0) + green * weight
    this.ink[offset + 2] = (this.ink[offset + 2] ?? 0) + blue * weight
    this.ink[offset + 3] = (this.ink[offset + 3] ?? 0) + weight
  }

  line(x0: number, y0: number, x1: number, y1: number, from: Rgb, to: Rgb, weight = 1): void {
    const dx = x1 - x0
    const dy = y1 - y0
    let start = 0
    let end = 1
    const edges: readonly (readonly [number, number])[] = [
      [-dx, x0 + 1],
      [dx, this.cols * 2 - x0],
      [-dy, y0 + 1],
      [dy, this.rows * 4 - y0],
    ]
    for (const [p, q] of edges) {
      if (p === 0) {
        if (q < 0) return
        continue
      }
      const ratio = q / p
      if (p < 0) start = Math.max(start, ratio)
      else end = Math.min(end, ratio)
    }
    if (start > end) return
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) * (end - start)))
    for (let index = 0; index <= steps; index++) {
      const t = start + ((end - start) * index) / steps
      this.plot(x0 + dx * t, y0 + dy * t, from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t, from[2] + (to[2] - from[2]) * t, weight)
    }
  }

  disc(cx: number, cy: number, radius: number, color: Rgb, weight = 1, hollow = false): void {
    const reach = Math.ceil(radius)
    const outer = radius * radius
    const inner = hollow ? Math.max(0, radius - 1.25) ** 2 : -1
    const ox = Math.floor(cx + 0.5)
    const oy = Math.floor(cy + 0.5)
    for (let dy = -reach; dy <= reach; dy++) {
      for (let dx = -reach; dx <= reach; dx++) {
        const distance = (ox + dx - cx) ** 2 + (oy + dy - cy) ** 2
        if (distance <= outer + 0.3 && distance > inner) this.dot(ox + dx, oy + dy, color, weight)
      }
    }
  }

  ring(cx: number, cy: number, radius: number, color: Rgb, weight = 1): void {
    const steps = Math.max(8, Math.ceil(radius * Math.PI * 2))
    for (let index = 0; index < steps; index++) {
      const angle = (index / steps) * Math.PI * 2
      this.dot(cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius, color, weight)
    }
  }

  halo(cx: number, cy: number, radius: number, color: Rgb, strength: number): void {
    if (strength <= 0 || radius <= 0) return
    const minCol = Math.max(0, Math.floor((cx - radius) / 2))
    const maxCol = Math.min(this.cols - 1, Math.ceil((cx + radius) / 2))
    const minRow = Math.max(0, Math.floor((cy - radius) / 4))
    const maxRow = Math.min(this.rows - 1, Math.ceil((cy + radius) / 4))
    for (let row = minRow; row <= maxRow; row++) {
      for (let col = minCol; col <= maxCol; col++) {
        const distance = Math.hypot(col * 2 + 1 - cx, row * 4 + 2 - cy) / radius
        if (distance >= 1) continue
        const amount = strength * (1 - distance) ** 2
        const offset = (row * this.cols + col) * 4
        this.tint[offset] = (this.tint[offset] ?? 0) + color[0] * amount
        this.tint[offset + 1] = (this.tint[offset + 1] ?? 0) + color[1] * amount
        this.tint[offset + 2] = (this.tint[offset + 2] ?? 0) + color[2] * amount
        this.tint[offset + 3] = (this.tint[offset + 3] ?? 0) + amount
      }
    }
  }

  fill(col: number, row: number, width: number, height: number, background: Rgb): void {
    const value = pack(background) + 1
    for (let y = Math.max(0, row); y < Math.min(this.rows, row + height); y++) {
      for (let x = Math.max(0, col); x < Math.min(this.cols, col + width); x++) {
        const cell = y * this.cols + x
        this.solid[cell] = value
        this.mask[cell] = 0
        this.glyph[cell] = 0
      }
    }
  }

  text(col: number, row: number, value: string, color: Rgb, options: { readonly bold?: boolean; readonly max?: number } = {}): number {
    if (row < 0 || row >= this.rows) return 0
    const limit = Math.min(this.cols, options.max === undefined ? this.cols : col + options.max)
    const packed = pack(color)
    let x = col
    for (const char of value) {
      const point = char.codePointAt(0) ?? 0
      const width = codePointWidth(point)
      if (width === 0) continue
      if (x + width > limit) break
      if (x >= 0) {
        const cell = row * this.cols + x
        this.glyph[cell] = point
        this.glyphFg[cell] = packed
        this.glyphBold[cell] = options.bold ? 1 : 0
        if (width === 2) this.glyph[cell + 1] = 0xffffffff
      }
      x += width
    }
    return x - col
  }

  compose(base: Rgb, maxTint: number): void {
    const basePacked = pack(base)
    const size = this.cols * this.rows
    for (let cell = 0; cell < size; cell++) {
      const offset = cell * 4
      const solid = this.solid[cell] ?? 0
      const strength = this.tint[offset + 3] ?? 0
      let background = basePacked
      if (solid > 0) background = solid - 1
      else if (strength > 0.004) {
        background = pack(mix(base, [(this.tint[offset] ?? 0) / strength, (this.tint[offset + 1] ?? 0) / strength, (this.tint[offset + 2] ?? 0) / strength], Math.min(maxTint, strength)))
      }
      const glyph = this.glyph[cell] ?? 0
      const mask = this.mask[cell] ?? 0
      this.bg[cell] = background
      if (glyph === 0xffffffff) {
        this.flags[cell] = 0
        this.chars[cell] = 0
      } else if (glyph > 0) {
        this.chars[cell] = glyph
        this.fg[cell] = this.glyphFg[cell] ?? 0
        this.flags[cell] = DRAWN | (this.glyphBold[cell] ? BOLD : 0)
      } else if (mask > 0) {
        const weight = this.ink[offset + 3] || 1
        this.chars[cell] = 0x2800 + mask
        this.fg[cell] = pack([(this.ink[offset] ?? 0) / weight, (this.ink[offset + 1] ?? 0) / weight, (this.ink[offset + 2] ?? 0) / weight])
        this.flags[cell] = DRAWN
      } else if (background !== basePacked) {
        this.chars[cell] = 0x20
        this.fg[cell] = background
        this.flags[cell] = DRAWN
      } else {
        this.chars[cell] = 0
        this.flags[cell] = 0
      }
    }
  }
}
