import { useState } from "react"
import { Clock3, LayoutGrid } from "lucide-react"
import { readDenSettings } from "@/app/lib/den"
import { denDashboardUrl, type DenDashboardLink } from "@/app/lib/den-dashboard-links"
import { AccountStatusMenu } from "./account-status-menu"
import { Sidebar, SidebarContent, SidebarFooter, SidebarHeader, SidebarMenu, useSidebar } from "@/components/ui/sidebar"
import { remoteSessionRouteId } from "@/lib/remote-session-route"
import { t } from "@/i18n"
import { usePlatform } from "@/react-app/kernel/platform"
import { useAutomationDeploymentEnabled } from "../../automations/automation-availability"
import { canNavigateConversationHistory, createConversationTabHistory, navigateConversationTabHistory, syncConversationTabHistory } from "../chat/conversation-tab-history"
import { CloudChats } from "./cloud-chats"
import { SidebarActions, SidebarBrand, SidebarNewSession, SidebarTitlebar } from "./sidebar-chrome"
import { SidebarDestination } from "./sidebar-destination"

type Props = {
  scope: string
  threadKey: string | null
  onOpen: (threadKey: string) => void
  onNew: () => void
  signOut: () => void
  searchOpen: boolean
  setSearchOpen: (open: boolean) => void
}

export function CloudChatSidebar({ scope, threadKey, onOpen, onNew, signOut, searchOpen, setSearchOpen }: Props) {
  const { open, isMobile } = useSidebar()
  const platform = usePlatform()
  const settings = readDenSettings()
  const automations = useAutomationDeploymentEnabled()
  const destination = (link: DenDashboardLink) => platform.openLink(denDashboardUrl(settings.baseUrl, link))
  const current = threadKey ?? "new"
  const [visited, setVisited] = useState(() => ({ current, history: createConversationTabHistory(scope, current) }))
  const history = visited.history
  if (visited.current !== current) setVisited({ current, history: syncConversationTabHistory(history, scope, current) })
  return <Sidebar collapsible="offcanvas" className="h-dvh border-e-0 group-data-[side=left]:border-e-0">
    <SidebarTitlebar history={{
      canGoBack: canNavigateConversationHistory(history, "back"),
      canGoForward: canNavigateConversationHistory(history, "forward"),
      onNavigate: direction => {
        const next = navigateConversationTabHistory(history, direction)
        if (!next.entry) return
        setVisited({ current, history: next.history })
        if (next.entry.sessionId === "new") onNew()
        else onOpen(next.entry.sessionId)
      },
    }} />
    <div className="flex shrink-0 items-center pr-2">
      <SidebarBrand name="OpenWork" />
      {open || isMobile ? <SidebarActions onOpenSessionSearch={() => setSearchOpen(true)} /> : null}
    </div>
    <SidebarHeader className="mb-0 mt-2">
      <SidebarMenu>
        <SidebarNewSession onCreate={onNew} />
        {automations && <SidebarDestination active={false} icon={Clock3} label="Automations" onSelect={() => destination("automations")} />}
        <SidebarDestination active={false} icon={LayoutGrid} label={t("settings.tab_extensions")} onSelect={() => destination("library")} />
      </SidebarMenu>
    </SidebarHeader>
    <SidebarContent className="no-scrollbar gap-0 overflow-x-hidden [overflow-anchor:none]">
      <nav aria-label="Chat history" className="pb-2">
        <CloudChats standalone activeId={threadKey ? remoteSessionRouteId(threadKey) : null} onOpen={onOpen}
          searchDialog={{ open: searchOpen, close: () => setSearchOpen(false) }} />
      </nav>
    </SidebarContent>
    <SidebarFooter className="border-t border-sidebar-border/60 p-1.5 pe-0">
      <AccountStatusMenu showConnectionStatus={false} showWorkspaceStatus={false} clientConnected={false} openworkServerStatus="disconnected"
        developerMode={false} providerConnectedIds={[]} mcpConnectedCount={0} showSettingsButton={false}
        onOpenComputers={() => destination("computers")} onSignOut={signOut} />
    </SidebarFooter>
  </Sidebar>
}
