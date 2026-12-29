/** @jsxImportSource react */
import type * as React from "react";
import { useRef } from "react";
import { DesktopUpdateButton } from "../state/desktop-updater-provider";
import { ChevronDown, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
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
import type { SettingsTab } from "../../../../app/types";
import { SettingsFindBar, SettingsFindButton, useSettingsFind } from "../find/settings-find";
import {
  SettingsPage,
  SettingsBetaBadge,
  SettingsSidebar,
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

function SettingsTitlebarControls({ history }: { history?: HistoryControls }) {
  const { isMobile, open } = useSidebar();
  if (open && !isMobile) return null;
  return <>
    <SidebarToggle surface="main" />
    <HistoryArrows history={history} />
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
  const page = (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div ref={pageRef} className="contents">
        <SettingsPage {...props}>{props.children}</SettingsPage>
      </div>
      {find.open ? <SettingsFindBar contentRef={pageRef} focusNonce={find.focusNonce} onClose={find.closeFind} /> : null}
    </div>
  );

  if (props.compact) {
    return (
      <div ref={shellRef} className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-background">
        <header className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-dls-border px-3 mac:titlebar-drag">
          <div className="flex min-w-0 items-center gap-2 mac:titlebar-no-drag">
            <HistoryArrows history={controls} />
            <SettingsSectionMenu
              projectName={props.projectName}
              activeTab={props.activeTab}
              developerMode={props.developerMode}
              onSelectTab={props.onSelectTab}
            />
            {projects ? null : <WorkspaceMenu
              selectedWorkspaceId={props.selectedWorkspaceId}
              selectedWorkspaceName={props.selectedWorkspaceName}
              workspaces={props.workspaces}
              onSelectWorkspace={props.onSelectWorkspace}
            />}
          </div>
          <div className="flex shrink-0 items-center gap-1 mac:titlebar-no-drag">
            <SettingsFindButton onOpen={find.openFind} />
            <Button
              variant="ghost"
              type="button"
              className="flex size-8 shrink-0 items-center justify-center rounded-md text-gray-10 transition-colors hover:bg-gray-2/70 hover:text-dls-text"
              onClick={props.onClose}
              title={t("dashboard.close_settings")}
              aria-label={t("dashboard.close_settings")}
            >
              <X size={17} />
            </Button>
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

  return (
    <div ref={shellRef} className="flex h-dvh min-h-dvh w-full overflow-hidden">
      <SidebarProvider defaultOpen className="relative min-h-0 flex-1">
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
        <SidebarInset className="min-h-0 overflow-hidden bg-background mac:bg-background/80 mac:[&_header]:transition-[padding-left] mac:[&_header]:duration-200 mac:[&_header]:ease-linear mac:peer-data-[state=collapsed]:[&_header]:pl-16 [&_header]:pl-16 lg:[&_header]:pl-6">
          <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
            <header data-settings-titlebar className="window-titlebar shrink-0 flex items-center justify-between border-b border-dls-border px-4 md:px-6 electron:titlebar-drag">
              <div className="flex min-w-0 items-center gap-3 titlebar-no-drag">
                <SettingsTitlebarControls history={controls} />
                {props.headerLeadingSlot}
                <div className="truncate text-[15px] font-semibold text-dls-text">{title}</div>
                {!projects || isProjectSettingsTab(props.activeTab) ? <span className="hidden truncate text-[13px] text-dls-secondary lg:inline">
                  {props.projectName ?? props.selectedWorkspaceName}
                </span> : null}
                {props.developerMode && props.headerStatus ? (
                  <span className="hidden text-[12px] text-dls-secondary lg:inline">
                    {props.headerStatus}
                  </span>
                ) : null}
                {props.busyHint ? (
                  <span className="hidden text-[12px] text-dls-secondary lg:inline">
                    {props.busyHint}
                  </span>
                ) : null}
              </div>
              <div className="flex shrink-0 items-center gap-1.5 text-gray-10 titlebar-no-drag">
                <SettingsFindButton onOpen={find.openFind} />
                <DesktopUpdateButton />
                <NotificationBell />
                <Button
                  variant="ghost"
                  type="button"
                  className="flex size-9 items-center justify-center rounded-md text-gray-10 transition-colors hover:bg-gray-2/70 hover:text-dls-text lg:hidden"
                  onClick={props.onClose}
                  title={t("dashboard.close_settings")}
                  aria-label={t("dashboard.close_settings")}
                >
                  <X size={18} />
                </Button>
              </div>
            </header>

            <div className="flex min-h-0 flex-1 flex-col">
              {page}

              {props.modalSlot}
            </div>

            {props.footer}
          </main>
        </SidebarInset>
      </SidebarProvider>
    </div>
  );
}

function SettingsSectionMenu(props: Pick<SettingsPageFrameProps, "projectName" | "activeTab" | "developerMode" | "onSelectTab">) {
  const projects = props.projectName !== undefined;
  const groups = useSettingsNavGroups(props.developerMode, projects);
  const sections: Array<{ label: string | null; tabs: SettingsTab[] }> = [
    { label: null, tabs: groups.hub },
    { label: props.projectName ?? t("settings.group_workspace"), tabs: groups.workspace },
    { label: projects ? t("project_settings.app") : t("settings.group_global"), tabs: groups.global },
    { label: t("settings.group_cloud"), tabs: groups.cloud },
  ].filter((section) => section.tabs.length > 0);
  const ActiveIcon = getSettingsTabIcon(props.activeTab);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={(
          <Button variant="outline" size="sm" className="min-w-0 max-w-46 justify-start gap-2">
            <ActiveIcon className="size-4 shrink-0" />
            <span className="truncate">{getSettingsTabLabel(props.activeTab)}</span>
            {isSettingsTabBeta(props.activeTab) ? <SettingsBetaBadge /> : null}
            <ChevronDown className="ml-auto size-4 shrink-0" />
          </Button>
        )}
      />
      <DropdownMenuContent className="w-64">
        {sections.map((section, index) => (
          <DropdownMenuGroup key={index}>
            {index > 0 ? <DropdownMenuSeparator /> : null}
            {section.label ? <DropdownMenuLabel className="truncate">{section.label}</DropdownMenuLabel> : null}
            {section.tabs.map((tab) => {
              const Icon = getSettingsTabIcon(tab);
              return (
                <DropdownMenuItem
                  key={tab}
                  onClick={() => props.onSelectTab(tab)}
                  className={props.activeTab === tab ? "bg-foreground/10 text-accent-foreground" : undefined}
                >
                  <Icon />
                  <span>{getSettingsTabLabel(tab)}</span>
                  {isSettingsTabBeta(tab) ? <SettingsBetaBadge className="ml-auto" /> : null}
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuGroup>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function WorkspaceMenu(props: Pick<SettingsShellProps, "selectedWorkspaceId" | "selectedWorkspaceName" | "workspaces" | "onSelectWorkspace">) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={(
          <Button variant="ghost" size="sm" className="min-w-0 max-w-36 justify-start gap-2 text-dls-secondary">
            <span className="truncate">{props.selectedWorkspaceName}</span>
            <ChevronDown className="ml-auto size-4 shrink-0" />
          </Button>
        )}
      />
      <DropdownMenuContent className="w-56">
        {props.workspaces.map((workspace) => (
          <DropdownMenuItem
            key={workspace.id}
            onClick={() => props.onSelectWorkspace(workspace.id)}
            disabled={workspace.id === props.selectedWorkspaceId}
          >
            <span className="truncate">{workspace.name}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
