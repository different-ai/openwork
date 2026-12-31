import { createContext, useContext, type ComponentType, type ReactNode } from "react"
import type { SurfaceHost } from "./floating-surface"
import type { ActionButtonProps, PageProps } from "./contract"

export type Primitives = {
  openSurface?: SurfaceHost
  Button: ComponentType<ActionButtonProps>
  Badge: ComponentType<{ children: ReactNode; variant?: "secondary" | "outline" | "default" }>
}
export type ComponentServices = Pick<PageProps, "call" | "discover">
export type ServiceAccess = (source: string) => ComponentServices

export const Kit = createContext<Primitives | null>(null)
export const Services = createContext<ComponentServices | null>(null)

export function usePrimitives() {
  const value = useContext(Kit)
  if (!value) throw new Error("This host does not provide native components.")
  return value
}

export function useModuleServices() {
  const value = useContext(Services)
  if (!value) throw new Error("This component needs a reviewed source and service connection.")
  return value
}

export function componentServices(current: () => boolean, access: ServiceAccess, lifetime: () => AbortSignal | undefined, owner: string): ComponentServices {
  async function run<T>(signal: AbortSignal | undefined, send: (service: ComponentServices, scoped: AbortSignal) => Promise<T>) {
    const active = lifetime()
    if (!active || active.aborted || !current()) throw new Error("This component is no longer active.")
    signal?.throwIfAborted()
    const controller = signal ? new AbortController() : undefined
    const scoped = controller?.signal ?? active
    const expire = () => controller?.abort()
    if (controller) {
      active.addEventListener("abort", expire, { once: true })
      signal?.addEventListener("abort", expire, { once: true })
    }
    try {
      const result = await send(access(owner.split("/")[0]), scoped)
      scoped.throwIfAborted()
      if (!current() || active !== lifetime()) throw new Error("This component changed.")
      return result
    } finally {
      if (controller) {
        active.removeEventListener("abort", expire)
        signal?.removeEventListener("abort", expire)
      }
    }
  }
  return {
    discover: signal => run(signal, (port, scoped) => port.discover(scoped)),
    call: (operation, input, signal, requestId) => run(signal, (port, scoped) => port.call(operation, input, scoped, requestId)),
  }
}
