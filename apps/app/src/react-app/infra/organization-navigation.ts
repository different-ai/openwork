import { createContext, useCallback, useContext } from "react"
import { denOriginComparisonKey, readDenSettings } from "@/app/lib/den"
import { denConnectorSetupUrl, denDashboardUrl, denProviderAccessUrl } from "@/app/lib/den-dashboard-links"

export const organizationRoot = "/settings/organization"

export function organizationPath(pathname: string) {
  return /^\/(?:workspace\/[^/]+\/)?settings\/organization(?:\/|$)/.test(pathname)
}

export type OrganizationNavigation = {
  open: (destination?: string) => void
  warm: () => void
  cancel: () => void
  allowed: (destination: string) => boolean
}

export const OrganizationNavigationContext = createContext<OrganizationNavigation | null>(null)

export function useOrganizationNavigation() {
  return useContext(OrganizationNavigationContext)
}

type ManagementAction = "members" | "gatewayLimits" | "gatewayProviders" | "billing" | { providerId: string }

export function connectorSetupDestination(
  navigation: Pick<OrganizationNavigation, "allowed" | "open"> | null,
  activeBaseUrl: string,
  baseUrl: string,
  presetId: string,
  openLink: (url: string) => void,
) {
  if (!/^[a-zA-Z0-9_-]+$/.test(presetId)) return null
  const href = denConnectorSetupUrl(baseUrl, presetId)
  if (!href) return null
  const destination = new URL(href).pathname.slice("/dashboard/".length)
  if (navigation && denOriginComparisonKey(activeBaseUrl) === denOriginComparisonKey(baseUrl)
    && navigation.allowed(destination)) {
    return { internal: true, open: () => navigation.open(destination) }
  }
  return { internal: false, open: () => openLink(href) }
}

export function openOrganizationPage(
  navigation: Pick<OrganizationNavigation, "allowed" | "open"> | null,
  activeBaseUrl: string,
  openLink: (url: string) => void,
  baseUrl: string,
  action: ManagementAction,
  beforeOpen?: () => void,
) {
  const href = typeof action === "string" ? denDashboardUrl(baseUrl, action) : denProviderAccessUrl(baseUrl, action.providerId)
  const url = new URL(href)
  const destination = url.pathname.slice("/dashboard/".length) + url.search
  if (navigation && denOriginComparisonKey(activeBaseUrl) === denOriginComparisonKey(baseUrl)
    && url.pathname.startsWith("/dashboard/") && navigation.allowed(destination)) {
    beforeOpen?.()
    navigation.open(destination)
  } else openLink(href)
}

export function useOpenOrganizationPage(openLink: (url: string) => void) {
  const navigation = useOrganizationNavigation()
  return useCallback((baseUrl: string, action: ManagementAction, beforeOpen?: () => void) => {
    openOrganizationPage(navigation, readDenSettings().baseUrl, openLink, baseUrl, action, beforeOpen)
  }, [navigation, openLink])
}
