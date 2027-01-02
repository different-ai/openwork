import { useState, type ReactNode } from "react"

type Phase = "loading" | "ready" | "failed"
type Layer<T> = { id: number; item: T; attempt: number; phase: Phase }
type Layers<T> = { shown: Layer<T> | null; next: Layer<T> | null }

export type HandoffLayer = {
  id: number
  current: boolean
  visible: boolean
  replacing: boolean
  attempt: number
  ready: () => void
  failed: () => void
  retry: () => void
}

function enter<T>({ shown, next }: Layers<T>, item: T, attempt = 0): Layers<T> {
  const layer: Layer<T> = { id: ((next ?? shown)?.id ?? 0) + 1, item, attempt, phase: "loading" }
  return shown?.phase === "ready" ? { shown, next: layer } : { shown: layer, next: null }
}

function advance<T>(layers: Layers<T>, id: number, phase: Phase): Layers<T> {
  const { shown, next } = layers
  if (next?.id === id) return phase === "ready" ? { shown: { ...next, phase }, next: null } : { shown, next: { ...next, phase } }
  return shown?.id === id && shown.phase !== phase ? { shown: { ...shown, phase }, next } : layers
}

function hold<T>({ shown, next }: Layers<T>, item: T): Layers<T> {
  return next ? { shown, next: { ...next, item } } : { shown: shown && { ...shown, item }, next }
}

export function Handoff<T>({ item, same, placeholder, children }: {
  item: T | null
  same: (left: T, right: T) => boolean
  placeholder?: ReactNode
  children: (item: T, layer: HandoffLayer) => ReactNode
}) {
  const [layers, setLayers] = useState<Layers<T>>({ shown: null, next: null })
  const latest = layers.next ?? layers.shown
  if (item !== null && latest?.item !== item) {
    setLayers(latest && same(latest.item, item) ? hold(layers, item) : enter(layers, item))
  }

  const move = (id: number, phase: Phase) => setLayers(value => advance(value, id, phase))
  const active = item === null ? null : latest
  const { shown, next } = layers
  const covered = placeholder !== undefined && (!shown || (shown === active ? shown.phase === "loading" : shown.phase !== "ready"))
  return (
    <div className="relative min-w-0" aria-busy={!active || active.phase === "loading" || undefined}>
      {[shown, next].map(layer => {
        if (!layer) return null
        const current = layer === active
        const visible = layer === shown ? !covered : layer.phase === "failed"
        return (
          <div key={layer.id} inert={!visible || !current || undefined} aria-hidden={!visible || undefined}
            className={visible ? undefined : "pointer-events-none absolute inset-0 overflow-hidden opacity-0"}>
            {children(layer.item, {
              id: layer.id,
              current,
              visible,
              replacing: layer === next,
              attempt: layer.attempt,
              ready: () => move(layer.id, "ready"),
              failed: () => move(layer.id, "failed"),
              retry: () => setLayers(value => enter(value, (value.next ?? value.shown ?? layer).item, layer.attempt + 1)),
            })}
          </div>
        )
      })}
      {covered ? placeholder : null}
    </div>
  )
}
