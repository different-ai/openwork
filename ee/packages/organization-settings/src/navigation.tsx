import { createContext, useContext, useMemo, type ComponentProps } from "react"
import type { AuthUser } from "../../../apps/den-web/app/(den)/_lib/den-flow"
import { EMPTY_RUNTIME_CONFIG } from "../../../apps/den-web/app/(den)/_lib/runtime-config"

export type Navigation = {
  url: URL
  user: AuthUser
  apiBaseUrl: string
  cloud: boolean
  href: (href: string) => string
  go: (href: string, replace?: boolean) => void
  back: () => void
  forward: () => void
  refresh: () => void
  warm: (href: string) => void
  cancel: () => void
}

export const NavigationContext = createContext<Navigation | null>(null)

export function useNavigation() {
  const value = useContext(NavigationContext)
  if (!value) throw new Error("Organization settings are unavailable.")
  return value
}

export function useDenFlow() {
  const { user, apiBaseUrl, cloud } = useNavigation()
  return {
    user, sessionHydrated: true, runtimeConfigLoaded: true,
    runtimeConfig: { ...EMPTY_RUNTIME_CONFIG, denApiUrl: apiBaseUrl, orgMode: cloud ? "multi_org" : "single_org" },
    setupPending: false, setupOrganizationId: null,
  }
}

export function useRouter() {
  const { go, back, forward, refresh, warm } = useNavigation()
  return useMemo(() => ({
    push: (href: string) => go(href),
    replace: (href: string) => go(href, true),
    back, forward, refresh, prefetch: warm,
  }), [go, back, forward, refresh, warm])
}

export function usePathname() {
  return useNavigation().url.pathname
}

export function useSearchParams() {
  return useNavigation().url.searchParams
}

export function notFound(): never {
  throw new Error("This page is unavailable for this organization.")
}

export function redirect(href: string): never {
  throw new DashboardRedirect(href)
}

export class DashboardRedirect extends Error {}

type LinkProps = Omit<ComponentProps<"a">, "href"> & {
  href: string
  replace?: boolean
  prefetch?: boolean
  scroll?: boolean
  onNavigate?: (event: { preventDefault: () => void }) => void
}

export default function OrganizationLink({ href, onClick, onNavigate, replace, prefetch, scroll, ...props }: LinkProps) {
  const nav = useNavigation()
  return <a {...props} href={nav.href(href)}
    onPointerEnter={event => { props.onPointerEnter?.(event); if (prefetch !== false) nav.warm(href) }}
    onPointerLeave={event => { props.onPointerLeave?.(event); nav.cancel() }}
    onFocus={event => { props.onFocus?.(event); if (prefetch !== false) nav.warm(href) }}
    onBlur={event => { props.onBlur?.(event); nav.cancel() }}
    onClick={event => {
      onClick?.(event)
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
      event.preventDefault()
      let blocked = false
      onNavigate?.({ preventDefault() { blocked = true } })
      if (!blocked) nav.go(href, replace)
    }} />
}
