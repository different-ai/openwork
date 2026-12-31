import { Clock3, LayoutGrid } from "lucide-react"
import { readDenSettings } from "@/app/lib/den"
import { denDashboardUrl, type DenDashboardLink } from "@/app/lib/den-dashboard-links"
import { AccountStatusMenu } from "./account-status-menu"
import { Sidebar, SidebarContent, SidebarFooter, SidebarHeader, SidebarMenu, useSidebar } from "@/components/ui/sidebar"
import { remoteSessionRouteId } from "@/lib/remote-session-route"
import { t } from "@/i18n"
import { PublicPart } from "@/react-app/kernel/modules/public-part"
import { usePlatform } from "@/react-app/kernel/platform"
import { CloudChats } from "./cloud-chats"
import { SidebarActions, SidebarBrand, SidebarNewSession, SidebarTitlebar } from "../../../shell/sidebar-chrome"
import { MyDriveDestination } from "./my-drive-destination"
import { SidebarDestination } from "./sidebar-destination"

type Props = {
  threadKey: string | null
  onOpen: (threadKey: string) => void
  onNew: () => void
  signOut: () => void
  searchOpen: boolean
  automations: boolean
  setSearchOpen: (open: boolean) => void
}

export function CloudChatSidebar({ threadKey, onOpen, onNew, signOut, searchOpen, setSearchOpen, automations }: Props) {
  const { open, isMobile } = useSidebar()
  const platform = usePlatform()
  const settings = readDenSettings()
  const destination = (link: DenDashboardLink) => platform.openLink(denDashboardUrl(settings.baseUrl, link))
  return <Sidebar collapsible="offcanvas" className="h-dvh border-e-0 group-data-[side=left]:border-e-0">
    <SidebarTitlebar />
    <div className="flex shrink-0 items-center pr-2">
      <SidebarBrand name="OpenWork" />
      {open || isMobile ? <SidebarActions onOpenSessionSearch={() => setSearchOpen(true)} /> : null}
    </div>
    <SidebarHeader className="mb-0 mt-2">
      <SidebarMenu>
        <SidebarNewSession onCreate={onNew} />
        <MyDriveDestination standalone />
        {automations && <PublicPart path="sidebar.navigation.automations" value={{
          selected: false, standalone: true, Icon: Clock3, label: "Automations", needsAttention: false, invoke: () => destination("automations"),
        }}>
          {({ selected, Icon, label, invoke }) => <SidebarDestination active={selected} icon={Icon} label={label} onSelect={invoke} />}
        </PublicPart>}
        <PublicPart path="sidebar.navigation.library" value={{
          selected: false, standalone: true, Icon: LayoutGrid, label: t("settings.tab_extensions"), invoke: () => destination("library"),
        }}>
          {({ selected, Icon, label, invoke }) => <SidebarDestination active={selected} icon={Icon} label={label} onSelect={invoke} />}
        </PublicPart>
      </SidebarMenu>
    </SidebarHeader>
    <SidebarContent className="no-scrollbar gap-0 overflow-x-hidden [overflow-anchor:none]">
      <PublicPart path="sidebar.cloud.history" value={{ label: "Chat history" }}>
        {({ label }) => (
          <nav aria-label={label} className="pb-2">
            <CloudChats standalone activeId={threadKey ? remoteSessionRouteId(threadKey) : null} onOpen={onOpen}
              searchDialog={{ open: searchOpen, close: () => setSearchOpen(false) }} />
          </nav>
        )}
      </PublicPart>
    </SidebarContent>
    <SidebarFooter className="border-t border-sidebar-border/60 p-1.5 pe-0">
      <AccountStatusMenu showConnectionStatus={false} showWorkspaceStatus={false} clientConnected={false} openworkServerStatus="disconnected"
        developerMode={false} providerConnectedIds={[]} mcpConnectedCount={0} showSettingsButton={false}
        onOpenComputers={() => destination("computers")} onSignOut={signOut} />
    </SidebarFooter>
  </Sidebar>
}
