import { setRequestOrgScope } from "./org-scope"

export type DashboardHost = {
  organizationId: string
  scopeKey: string
  invitationVisit?: object
  desktop?: boolean
  location: () => URL
  navigate: (href: string, replace: boolean) => void
  request: (path: string, init: RequestInit, timeoutMs?: number) => Promise<Response>
}

let active: DashboardHost | undefined
let installed = false
let lifetime: AbortController | undefined

export function dashboardLifetime() {
  return lifetime?.signal
}
let providerReturn: AbortController | undefined

export function installDashboardHost(host: DashboardHost) {
  providerReturn?.abort()
  lifetime?.abort()
  lifetime = new AbortController()
  installed = true
  active = host
  setRequestOrgScope(host.organizationId)
  return () => {
    if (active !== host) return
    providerReturn?.abort()
    providerReturn = undefined
    lifetime?.abort()
    active = undefined
    setRequestOrgScope(null)
  }
}

export function isAppDashboard() {
  return installed
}

export function standaloneDashboardPrefetch(load: () => void) {
  return () => {
    if (!isAppDashboard()) load()
  }
}

export function dashboardHost() {
  if (installed && !active) throw new Error("The organization settings session ended.")
  return active
}

export function dashboardLocation() {
  return dashboardHost()?.location() ?? new URL(window.location.href)
}

export function openDashboardUrl(href: string, replace = false) {
  const host = dashboardHost()
  if (host) host.navigate(href, replace)
  else if (replace) window.location.replace(href)
  else window.location.assign(href)
}

export function replaceDashboardLocation(url: URL) {
  const host = dashboardHost()
  if (host) host.navigate(url.pathname + url.search + url.hash, true)
  else window.history.replaceState(window.history.state, "", url)
}

export function openDashboardPopup(href: string) {
  if (isAppDashboard()) openDashboardUrl(href)
  else window.open(href, "_blank", "noopener,noreferrer")
}

export function openDashboardAuthorization(href: string, reconcile: () => Promise<unknown>) {
  const host = dashboardHost()
  if (!host) return openDashboardUrl(href)
  const page = host.location()
  const url = new URL(href, page)
  if (url.username || url.password || (url.protocol !== "https:" && url.origin !== page.origin)) {
    throw new Error("The provider returned an invalid sign-in address.")
  }
  providerReturn?.abort()
  const controller = new AbortController()
  providerReturn = controller
  window.addEventListener("focus", () => {
    controller.abort()
    if (active === host && host.location().href === page.href) void reconcile().catch(() => undefined)
  }, { once: true, signal: controller.signal })
  host.navigate(url.href, false)
}
