import { setRequestOrgScope } from "./org-scope"

export type DashboardHost = {
  organizationId: string
  scopeKey: string
  invitationVisit?: object
  location: () => URL
  navigate: (href: string, replace: boolean) => void
  request: (path: string, init: RequestInit, timeoutMs?: number) => Promise<Response>
}

let active: DashboardHost | undefined
let installed = false

export function installDashboardHost(host: DashboardHost) {
  installed = true
  active = host
  setRequestOrgScope(host.organizationId)
  return () => {
    if (active !== host) return
    active = undefined
    setRequestOrgScope(null)
  }
}

export function isAppDashboard() {
  return installed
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
