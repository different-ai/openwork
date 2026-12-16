import { createContext, useContext } from "react"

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
