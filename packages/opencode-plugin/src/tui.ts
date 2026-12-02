import { BoxRenderable, RGBA, type KeyEvent, type MouseEvent } from "@opentui/core"
import { createEffect, createSignal, onCleanup } from "solid-js"
import { GRAPH_RPC } from "./graph/contract.ts"
import { buildOrgGraph, isOrgSnapshot } from "./graph/model.ts"
import { BOLD, DRAWN, type Rgb } from "./graph/paint.ts"
import { GraphView, type PointerInput } from "./graph/view.ts"

const PAGE = "graph"
const POLL_MS = 20_000
const STATUS_MS = 5 * 60_000
const COLOR_CACHE = 4096
const BOLD_ATTRIBUTE = 1

type Route = { readonly type: string; readonly [key: string]: unknown }

interface Command {
  readonly id: string
  readonly title: string
  readonly description: string
  readonly palette: true
  readonly slash: { readonly name: string }
  readonly run: () => void
}

interface Layer {
  readonly mode: "global"
  readonly enabled: () => boolean
  readonly commands: readonly Command[]
}

interface Calls {
  status(input: Record<string, never>): Promise<unknown>
  snapshot(input: Record<string, never>): Promise<unknown>
}

interface TuiContext {
  readonly renderer: unknown
  readonly client: { rpc(definition: typeof GRAPH_RPC): Calls }
  readonly theme?: { readonly background?: { readonly base?: unknown } }
  readonly themeMode?: "dark" | "light"
  readonly keymap: { layer(factory: () => Layer): void }
  readonly ui: {
    slot(claim: { readonly append: string; readonly render: () => unknown }): () => void
    readonly router: {
      register(page: { readonly name: string; readonly render: () => unknown }): () => void
      navigate(destination: Route): void
      current(): Route
    }
  }
}

function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined
}

function background(context: TuiContext): Rgb | undefined {
  const base = context.theme?.background?.base
  if (typeof base === "string") {
    const match = /^#([0-9a-f]{6})$/i.exec(base.trim())
    if (!match?.[1]) return undefined
    const value = Number.parseInt(match[1], 16)
    return [(value >> 16) & 255, (value >> 8) & 255, value & 255]
  }
  const toInts = field(base, "toInts")
  if (typeof toInts !== "function") return undefined
  const ints: unknown = toInts.call(base)
  if (!Array.isArray(ints)) return undefined
  const [red, green, blue, alpha] = ints
  if (![red, green, blue].every((part) => typeof part === "number" && part >= 0 && part <= 255)) return undefined
  if (typeof alpha === "number" && alpha < 255) return undefined
  return [red, green, blue]
}

function keyName(event: KeyEvent): string | null {
  if (event.ctrl || event.meta || event.option) return null
  if (event.name === "tab") return event.shift ? "shift+tab" : "tab"
  if (event.sequence.length === 1 && event.sequence >= " " && event.sequence !== "\x7f") return event.sequence.toLowerCase()
  return event.name
}

function createCanvas(context: TuiContext, close: () => void): BoxRenderable {
  const view = new GraphView({ mode: context.themeMode ?? "dark", background: background(context) })
  view.setStatus({ kind: "loading" })

  const colors = new Map<number, RGBA>()
  const color = (packed: number): RGBA => {
    const known = colors.get(packed)
    if (known) return known
    if (colors.size >= COLOR_CACHE) colors.clear()
    const made = RGBA.fromInts((packed >> 16) & 255, (packed >> 8) & 255, packed & 255, 255)
    colors.set(packed, made)
    return made
  }
  const base = (): RGBA => RGBA.fromInts(view.palette.background[0], view.palette.background[1], view.palette.background[2], 255)

  let stopped = false
  let loading = false
  let shown = ""

  const wake = () => {
    if (stopped || box.isDestroyed) return
    box.live = true
    box.requestRender()
  }

  const point = (type: PointerInput["type"], delta?: number) => (event: MouseEvent) => {
    view.pointer({ type, x: event.x - box.x, y: event.y - box.y, delta })
    if (type === "down" && !box.focused) box.focus()
    wake()
  }

  const box: BoxRenderable = new BoxRenderable(context.renderer, {
    flexGrow: 1,
    live: true,
    focusable: true,
    backgroundColor: base(),
    renderAfter(buffer, elapsed) {
      if (stopped) return
      view.resize(box.width, box.height)
      view.advance(elapsed)
      const surface = view.paint()
      const left = box.x
      const top = box.y
      for (let row = 0; row < surface.rows; row++) {
        for (let col = 0; col < surface.cols; col++) {
          const cell = row * surface.cols + col
          const flags = surface.flags[cell] ?? 0
          if ((flags & DRAWN) === 0) continue
          buffer.setCell(
            left + col,
            top + row,
            String.fromCodePoint(surface.chars[cell] ?? 32),
            color(surface.fg[cell] ?? 0),
            color(surface.bg[cell] ?? 0),
            flags & BOLD ? BOLD_ATTRIBUTE : 0,
          )
        }
      }
      if (!view.animating) box.live = false
    },
    onMouseDown: point("down"),
    onMouseUp: point("up"),
    onMouseMove: point("move"),
    onMouseDrag: point("drag"),
    onMouseDragEnd: point("up"),
    onMouseOut: point("out"),
    onMouseScroll(event) {
      const direction = event.scroll?.direction
      if (direction !== "up" && direction !== "down") return
      point("scroll", direction === "up" ? -1 : 1)(event)
      event.stopPropagation()
    },
    onKeyDown(event) {
      const name = keyName(event)
      if (!name) return
      const outcome = view.key(name)
      if (outcome === "ignored") return
      event.preventDefault()
      event.stopPropagation()
      if (outcome === "close") close()
      else wake()
    },
  })

  const apply = (result: unknown) => {
    const status = field(result, "status")
    const snapshot = field(result, "snapshot")
    if (status === "ready" && isOrgSnapshot(snapshot)) {
      const serialized = JSON.stringify(snapshot)
      const loaded = snapshot
      if (serialized !== shown) {
        shown = serialized
        view.setGraph(buildOrgGraph(loaded), loaded.org.name)
      }
      const partial = field(result, "partial")
      const missing = Array.isArray(partial) ? partial.filter((part): part is string => typeof part === "string") : []
      view.fresh = missing.length === 0
      view.note = missing.length === 0 ? "Live" : `Could not load ${missing.join(", ")}`
      return
    }
    if (status === "signed_out") {
      shown = ""
      view.setStatus({ kind: "message", title: "Sign in to OpenWork", lines: ["Run this in your terminal, then open the map again:", "opencode auth login openwork"] })
      return
    }
    if (status === "off") {
      shown = ""
      view.setStatus({ kind: "message", title: "The organization map is turned off", lines: ["An OpenWork admin can turn it on for your organization."] })
      return
    }
    if (shown) {
      view.fresh = false
      view.note = "Could not refresh"
      return
    }
    const message = field(result, "message")
    view.setStatus({ kind: "message", title: "Could not load your organization", lines: [typeof message === "string" && message ? message : "Try again in a moment."] })
  }

  const load = async () => {
    if (loading || stopped) return
    loading = true
    try {
      apply(await context.client.rpc(GRAPH_RPC).snapshot({}))
    } catch {
      apply({ status: "error" })
    } finally {
      loading = false
      wake()
    }
  }

  createEffect(() => {
    view.setTheme(context.themeMode ?? "dark", background(context))
    colors.clear()
    box.backgroundColor = base()
    wake()
  })

  const timer = setInterval(() => void load(), POLL_MS)
  timer.unref?.()
  void load()
  queueMicrotask(() => {
    if (!stopped && !box.isDestroyed) box.focus()
  })

  onCleanup(() => {
    stopped = true
    clearInterval(timer)
    if (!box.isDestroyed) box.live = false
  })

  return box
}

export default {
  id: "openwork.graph",
  setup(context: TuiContext) {
    if (typeof context.ui?.slot !== "function" || typeof context.keymap?.layer !== "function" || typeof context.client?.rpc !== "function") return

    const [ready, setReady] = createSignal(false)
    let disposed = false
    let previous: Route = { type: "home" }

    const check = async () => {
      try {
        const result = await context.client.rpc(GRAPH_RPC).status({})
        if (!disposed) setReady(field(result, "status") === "ready")
      } catch {
        if (!disposed) setReady(false)
      }
    }

    const open = () => {
      const current = context.ui.router.current()
      if (current.type !== "plugin") previous = { ...current }
      context.ui.router.navigate({ type: "plugin", name: PAGE })
    }

    const disposers = [
      context.ui.router.register({
        name: PAGE,
        render: () => createCanvas(context, () => context.ui.router.navigate(previous)),
      }),
      context.ui.slot({
        append: "app",
        render: () => {
          context.keymap.layer(() => ({
            mode: "global",
            enabled: ready,
            commands: [
              {
                id: "openwork.graph.open",
                title: "Organization map",
                description: "See how people, teams, agents, connectors, models and computers connect",
                palette: true,
                slash: { name: "graph" },
                run: open,
              },
            ],
          }))
          return null
        },
      }),
    ]

    const timer = setInterval(() => void check(), STATUS_MS)
    timer.unref?.()
    void check()

    return () => {
      disposed = true
      clearInterval(timer)
      for (const dispose of disposers) dispose()
    }
  },
}
