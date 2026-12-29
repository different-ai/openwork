import { HardDrive } from "lucide-react"
import { useMemo } from "react"
import { createDenClient, getOrganizationFeatureContext, readDenSettings } from "@/app/lib/den"
import { denDashboardUrl } from "@/app/lib/den-dashboard-links"
import { useCurrentOrgFeatures } from "@/react-app/infra/org-feature-query"
import { useDenAuth } from "@/react-app/kernel/den-auth-context"
import { PublicPart } from "@/react-app/kernel/modules/public-part"
import { usePlatform } from "@/react-app/kernel/platform"
import { SidebarDestination } from "./sidebar-destination"

export function MyDriveDestination({ standalone = false }: { standalone?: boolean }) {
  const auth = useDenAuth()
  const platform = usePlatform()
  const settings = readDenSettings()
  const { activeOrgId, authToken, baseUrl, apiBaseUrl } = settings
  const enabled = auth.isSignedIn && !!activeOrgId && activeOrgId === auth.verifiedIdentity?.organizationId
  const client = useMemo(() => enabled && authToken ? createDenClient({ baseUrl, apiBaseUrl, token: authToken }) : null,
    [enabled, authToken, baseUrl, apiBaseUrl])
  const features = useCurrentOrgFeatures({ client, organizationId: activeOrgId ?? null }, { enabled, poll: true })
  const context = getOrganizationFeatureContext(features.data, settings)
  if (!enabled || !features.isSuccess || !features.data.personalDrives || !context || context.currentMember.userId !== auth.verifiedIdentity?.principalId || context.capabilities.personalDrive !== true) return null
  const drive = new URL(denDashboardUrl(baseUrl, "drive"))
  drive.searchParams.set("org", activeOrgId)
  return (
    <PublicPart path="sidebar.navigation.drive" value={{
      selected: false, standalone, Icon: HardDrive, label: "My Drive", invoke: () => platform.openLink(drive.href),
    }}>
      {({ selected, Icon, label, invoke }) => <SidebarDestination active={selected} icon={Icon} label={label} onSelect={invoke} />}
    </PublicPart>
  )
}
