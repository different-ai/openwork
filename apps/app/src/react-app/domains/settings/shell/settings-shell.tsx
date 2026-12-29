/** @jsxImportSource react */
import type * as React from "react";
import { useRef } from "react";
import { DesktopUpdateButton } from "../state/desktop-updater-provider";
import { ChevronDown, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { AppFrame } from "@/react-app/kernel/modules/app-frame";
import type { PartProps } from "@openwork/ui/modules";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  SidebarInset,
  SidebarProvider,
  useSidebar,
} from "@/components/ui/sidebar";
import { t } from "../../../../i18n";
import { NotificationBell } from "../../../shell/notification-center";
import { useViewHistory, type HistoryControls } from "../../../shell/view-history";
import { HistoryArrows, SidebarToggle } from "../../../shell/sidebar-chrome";
import { SettingsFindBar, SettingsFindButton, useSettingsFind } from "../find/settings-find";
import {
  SettingsBetaBadge,
  SettingsCategory,
  SettingsNavEntry,
  SettingsPage,
  SettingsSidebar,
  SettingsWorkspaceMenu,
  getSettingsTabIcon,
  getSettingsTabLabel,
  isProjectSettingsTab,
  isSettingsTabBeta,
  useSettingsNavGroups,
} from "./settings-page";

type SettingsPageFrameProps = Omit<React.ComponentProps<typeof SettingsPage>, "children">;

export type SettingsShellProps = SettingsPageFrameProps & {
  selectedWorkspaceId: string;
  selectedWorkspaceName: string;
  selectedWorkspaceColor: string;
  workspaces: Array<{ id: string; name: string; color: string }>;
  headerStatus?: string;
  busyHint?: string | null;
  onSelectWorkspace: (workspaceId: string) => void;
  onClose: () => void;
  headerLeadingSlot?: React.ReactNode;
  children: React.ReactNode;
  modalSlot?: React.ReactNode;
  footer?: React.ReactNode;
  compact?: boolean;
  paneHistory?: HistoryControls;
};

function SettingsTitlebarControls({ history, active }: { history?: HistoryControls; active: boolean }) {
  const { isMobile, open } = useSidebar();
  if (open && !isMobile) return null;
  return <>
    <PublicPart path="settings.frame.sidebarToggle" active={active} value={{ mobile: isMobile }}>
      <SidebarToggle surface="main" />
    </PublicPart>
    <HistoryArrows history={history} settings={active ? "titlebar" : undefined} />
  </>;
}

export function SettingsShell(props: SettingsShellProps) {
  const title = getSettingsTabLabel(props.activeTab);
  const projects = props.projectName !== undefined;
  const views = useViewHistory();
  const controls = props.compact ? props.paneHistory : views;
  const shellRef = useRef<HTMLDivElement>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  const find = useSettingsFind({
    scopeRef: shellRef,
    besideChat: props.compact === true,
  });
  const active = props.activeTab !== "recovery";
  const embedded = Boolean(props.compact);
  const findButton = (
    <PublicPart path="settings.frame.find" active={active} value={{ embedded, invoke: find.openFind }}>
      {({ invoke }) => <SettingsFindButton active={active} onOpen={invoke} />}
    </PublicPart>
  );
  const closeButton = (
    <PublicPart path="settings.frame.close" active={active}
      value={{ embedded, label: t("dashboard.close_settings"), Icon: X, invoke: props.onClose }}>
      {({ label, Icon, invoke }) => (
        <Button
          variant="ghost"
          type="button"
          className={embedded
            ? "flex size-8 shrink-0 items-center justify-center rounded-md text-gray-10 transition-colors hover:bg-gray-2/70 hover:text-dls-text"
            : "flex size-9 items-center justify-center rounded-md text-gray-10 transition-colors hover:bg-gray-2/70 hover:text-dls-text lg:hidden"}
          onClick={invoke}
          title={label}
          aria-label={label}
        >
          <Icon size={embedded ? 17 : 18} />
        </Button>
      )}
    </PublicPart>
  );
  const page = (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div ref={pageRef} className="contents">
        <SettingsPage {...props}>{props.children}</SettingsPage>
      </div>
      {find.open ? <SettingsFindBar active={active} contentRef={pageRef} focusNonce={find.focusNonce} onClose={find.closeFind} /> : null}
    </div>
  );

  if (props.compact) {
    return (
      <div ref={shellRef} className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-background">
        <header className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-dls-border px-3 mac:titlebar-drag">
          <div className="flex min-w-0 items-center gap-2 mac:titlebar-no-drag">
            <HistoryArrows history={controls} settings={active ? "pane" : undefined} />
            <SettingsSectionMenu
              projectName={props.projectName}
              activeTab={props.activeTab}
              developerMode={props.developerMode}
              onSelectTab={props.onSelectTab}
            />
            {projects ? null : <SettingsWorkspaceMenu
              embedded
              activeTab={props.activeTab}
              selectedWorkspaceId={props.selectedWorkspaceId}
              selectedWorkspaceName={props.selectedWorkspaceName}
              workspaces={props.workspaces}
              onSelectWorkspace={props.onSelectWorkspace}
            />}
          </div>
          <div className="flex shrink-0 items-center gap-1 mac:titlebar-no-drag">
            {findButton}
            {closeButton}
          </div>
        </header>

        <main className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <div className="flex min-h-0 flex-1 flex-col">
            {page}

            {props.modalSlot}
          </div>

          {props.footer}
        </main>
      </div>
    );
  }

  const navigation = (
    <SettingsSidebar
      projectName={props.projectName}
      history={controls}
      activeTab={props.activeTab}
      onSelectTab={props.onSelectTab}
      developerMode={props.developerMode}
      onClose={props.onClose}
      selectedWorkspaceId={props.selectedWorkspaceId}
      selectedWorkspaceName={props.selectedWorkspaceName}
      selectedWorkspaceColor={props.selectedWorkspaceColor}
      workspaces={props.workspaces}
      onSelectWorkspace={props.onSelectWorkspace}
    />
  );

  return (
    <div ref={shellRef} className="flex h-dvh min-h-dvh w-full overflow-hidden">
      <SidebarProvider defaultOpen className="relative min-h-0 flex-1">
        <AppFrame section="settings" navigation={navigation} active={active}>
          <SidebarInset className="min-h-0 overflow-hidden bg-background mac:bg-background/80 mac:[&_header]:transition-[padding-left] mac:[&_header]:duration-200 mac:[&_header]:ease-linear mac:peer-data-[state=collapsed]:[&_header]:pl-16 [&_header]:pl-16 lg:[&_header]:pl-6">
            <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
              <header data-settings-titlebar className="window-titlebar shrink-0 flex items-center justify-between border-b border-dls-border px-4 md:px-6 electron:titlebar-drag">
                <div className="flex min-w-0 items-center gap-3 titlebar-no-drag">
                  <SettingsTitlebarControls history={controls} active={active} />
                  {props.headerLeadingSlot}
                  <PublicPart path="settings.frame.heading" active={active} value={{ title }}>
                    {({ title }) => <div className="truncate text-[15px] font-semibold text-dls-text">{title}</div>}
                  </PublicPart>
                  {!projects || isProjectSettingsTab(props.activeTab) ? (
                    <PublicPart path="settings.frame.workspace" active={active} value={{}}>
                      <span className="hidden truncate text-[13px] text-dls-secondary lg:inline">
                        {props.projectName ?? props.selectedWorkspaceName}
                      </span>
                    </PublicPart>
                  ) : null}
                  {props.developerMode && props.headerStatus ? (
                    <PublicPart path="settings.frame.status" active={active} value={{}}>
                      <span className="hidden text-[12px] text-dls-secondary lg:inline">
                        {props.headerStatus}
                      </span>
                    </PublicPart>
                  ) : null}
                  {props.busyHint ? (
                    <PublicPart path="settings.frame.busy" active={active} value={{}}>
                      <span className="hidden text-[12px] text-dls-secondary lg:inline">
                        {props.busyHint}
                      </span>
                    </PublicPart>
                  ) : null}
                </div>
                <div className="flex shrink-0 items-center gap-1.5 text-gray-10 titlebar-no-drag">
                  {findButton}
                  <PublicPart path="settings.frame.updates" active={active} value={{}}>
                    <DesktopUpdateButton />
                  </PublicPart>
                  <PublicPart path="settings.frame.notifications" active={active} value={{}}>
                    <NotificationBell />
                  </PublicPart>
                  {closeButton}
                </div>
              </header>

              <div className="flex min-h-0 flex-1 flex-col">
                {page}
              </div>

              {props.footer}
            </main>
          </SidebarInset>
        </AppFrame>
        {props.modalSlot}
      </SidebarProvider>
    </div>
  );
}

function SettingsSectionMenu(props: Pick<SettingsPageFrameProps, "projectName" | "activeTab" | "developerMode" | "onSelectTab">) {
  const groups = useSettingsNavGroups(props.developerMode, props.projectName !== undefined);
  const categories = ["hub", "workspace", "global", "cloud"] as const;
  const sections = categories.filter(category => groups[category].length > 0);
  const tab = props.activeTab;

  const render = ({ label, Icon }: PartProps<"settings.project.navigation.sectionMenu">) => (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={(
          <Button type="button" variant="outline" size="sm" className="min-w-0 max-w-46 justify-start gap-2">
            <Icon className="size-4 shrink-0" />
            <span className="truncate">{label}</span>
            {isSettingsTabBeta(tab) ? <SettingsBetaBadge /> : null}
            <ChevronDown className="ml-auto size-4 shrink-0" />
          </Button>
        )}
      />
      <DropdownMenuContent className="w-64">
        {sections.map((category, index) => (
          <DropdownMenuGroup key={category}>
            {index > 0 ? <DropdownMenuSeparator /> : null}
            <SettingsCategory category={category} activeTab={tab} projectName={props.projectName} embedded />
            {groups[category].map(entry => (
              <SettingsNavEntry key={entry} tab={entry} category={category} activeTab={tab}
                embedded onSelectTab={props.onSelectTab} />
            ))}
          </DropdownMenuGroup>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
  if (tab === "project") {
    return (
      <PublicPart path="settings.project.navigation.sectionMenu"
        value={{ label: getSettingsTabLabel(tab), Icon: getSettingsTabIcon(tab) }}>
        {(entry) => render(entry)}
      </PublicPart>
    );
  }
  return (
    <PublicPart path="settings.navigation.sectionMenu" active={tab !== "recovery"}
      value={{ tab, label: getSettingsTabLabel(tab), Icon: getSettingsTabIcon(tab) }}>
      {(entry) => render(entry)}
    </PublicPart>
  );
}
