import { useContext, useMemo, useSyncExternalStore } from "react"
import { Kit } from "./component-scope"

export type SurfaceOptions = { title: string; width: number; height: number }
export type SurfaceHost = (options: SurfaceOptions, onClose: () => void) => {
  container: HTMLElement
  close(): void
} | null

function surfaceStore(host?: SurfaceHost) {
  const listeners = new Set<() => void>()
  let current: ReturnType<SurfaceHost> = null
  function notify() {
    for (const listener of listeners) listener()
  }
  function close() {
    const previous = current
    if (!previous) return
    current = null
    previous.close()
    notify()
  }
  function open(options: SurfaceOptions) {
    if (!host || !listeners.size) return false
    if (current) return true
    const panel = host(options, () => {
      if (current !== panel) return
      current = null
      notify()
    })
    if (!panel) return false
    current = panel
    notify()
    return true
  }
  return {
    open, close, read: () => current?.container ?? null,
    subscribe(fn: () => void) {
      listeners.add(fn)
      return () => {
        listeners.delete(fn)
        if (!listeners.size) close()
      }
    },
  }
}

export function useFloatingSurface() {
  const host = useContext(Kit)?.openSurface
  const store = useMemo(() => surfaceStore(host), [host])
  const container = useSyncExternalStore(store.subscribe, store.read, () => null)
  return { supported: !!host, container, open: store.open, close: store.close }
}
