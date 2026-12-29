/** @jsxImportSource react */
import type * as React from "react";
import {
  MessagesSquare,
  Bug,
  Cable,
  ChevronDown,
  CloudCog,
  Cog,
  FolderCog,
  FolderLock,
  Gauge,
  HardDriveDownload,
  Keyboard,
  Monitor,
  Paintbrush,
  Puzzle,
  RefreshCcw,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Store,
  Terminal,
  UserCircle,
  Wrench,
  Zap,
} from "lucide-react";

import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  useSidebar,
} from "@/components/ui/sidebar";
import { SidebarTitlebar } from "../../../shell/sidebar-chrome";
import type { HistoryControls } from "../../../shell/view-history";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { t } from "../../../../i18n";
import { isSettingsTabAllowed, type DesktopAppRestrictionChecker } from "../../../../app/cloud/desktop-app-restrictions";
import type { PlatformCapabilities } from "../../../../app/lib/platform-capabilities";
import type { SettingsTab } from "../../../../app/types";
import { isElectronRuntime } from "../../../../app/utils";
import { cn } from "@/lib/utils";
import { usePlatform } from "../../../kernel/platform";
import { useCheckDesktopRestriction } from "../../cloud/desktop-config-provider";
import {
  SettingsContent,
  SettingsPanel,
  SettingsPanelDescription,
  SettingsPanelHeading,
  SettingsPanelTitle,
  SettingsPanelToolbar,
  SettingsPanelToolbarActions,
  SettingsPanelToolbarButton,
  SettingsPanelToolbarMessage,
  SettingsPanelToolbarStatus,
} from "./panel";
import { SidebarDestination } from "../../session/sidebar/sidebar-destination";

export function getSettingsTabIcon(tab: SettingsTab) {
  switch (tab) {
    case "project":
      return FolderCog;
    case "ai":
      return Zap;
    case "preferences":
      return SlidersHorizontal;
    case "permissions":
      return FolderLock;
    case "cloud-account":
      return UserCircle;
    case "usage":
      return Gauge;
    case "connect":
      return Cable;
    case "cloud-marketplaces":
      return Store;
    case "cloud-providers":
      return CloudCog;
    case "skills":
      return Sparkles;
    case "extensions":
      return Puzzle;
    case "environment":
      return Terminal;
    case "advanced":
      return Wrench;
    case "import":
      return HardDriveDownload;
    case "appearance":
      return Paintbrush;
    case "shortcuts":
      return Keyboard;
    case "computer":
    case "devices":
      return Monitor;
    case "updates":
      return RefreshCcw;
    case "recovery":
      return ShieldCheck;
    case "debug":
      return Bug;
    default:
      return Cog;
  }
}

export function getSettingsTabLabel(tab: SettingsTab) {
  switch (tab) {
    case "project":
      return t("project_settings.title");
    case "ai":
      return t("common.ai_providers");
    case "ollama":
      return "Ollama";
    case "preferences":
      return t("settings.preferences");
    case "permissions":
      return t("settings.permissions");
    case "cloud-account":
      return t("settings.tab_cloud_account");
    case "usage":
      return t("common.usage");
    case "connect":
      return t("settings.tab_connect");
    case "cloud-marketplaces":
      return t("settings.tab_cloud_marketplaces");
    case "cloud-providers":
      return t("settings.tab_cloud_providers");
    case "skills":
      return t("settings.tab_skills");
    case "extensions":
      return t("settings.tab_extensions");
    case "environment":
      return t("settings.tab_environment");
    case "advanced":
      return t("settings.tab_advanced");
    case "import":
      return t("settings.tab_import");
    case "appearance":
      return t("settings.tab_appearance");
    case "shortcuts":
      return t("settings.keyboard_shortcuts");
    case "computer":
      return t("settings.computer_use");
    case "devices":
      return t("settings.devices");
    case "updates":
      return t("settings.tab_updates");
    case "recovery":
      return t("settings.tab_recovery");
    case "debug":
      return t("settings.tab_debug");
    case "general":
      return t("settings.tab_general");
    default:
      return t("settings.tab_general");
  }
}

export function getSettingsTabDescription(tab: SettingsTab, projects = false) {
  if (projects && tab === "preferences") return t("project_settings.preferences_desc");
  switch (tab) {
    case "ai":
      return t("settings.connect_openai_anthropic_local_models_and_more");
    case "ollama":
      return t("settings.connect_to_ollama_and_manage_local_models");
    case "preferences":
      return t("settings.default_model_reasoning_and_compaction_2");
    case "permissions":
      return t("settings.authorized_folders_and_file_access_2");
    case "cloud-account":
      return t("settings.tab_description_cloud_account");
    case "usage":
      return t("settings.how_much_of_your_limits_is_left");
    case "connect":
      return t("settings.tab_description_connect");
    case "cloud-marketplaces":
      return t("settings.tab_description_cloud_marketplaces");
    case "cloud-providers":
      return t("settings.tab_description_cloud_providers");
    case "skills":
      return t("settings.tab_description_skills");
    case "extensions":
      return t("settings.tab_description_extensions");
    case "environment":
      return t("settings.tab_description_environment");
    case "advanced":
      return t("settings.tab_description_advanced");
    case "import":
      return t("settings.tab_description_import");
    case "appearance":
      return t("settings.tab_description_appearance");
    case "shortcuts":
      return t("settings.keys_that_switch_to_the_models_you");
    case "computer":
      return t("settings.let_the_agent_use_apps_on_this");
    case "devices":
      return t("settings.your_desktops_and_cloud_computers");
    case "updates":
      return t("settings.tab_description_updates");
    case "recovery":
      return t("settings.tab_description_recovery");
    case "debug":
      return t("settings.tab_description_debug");
    case "general":
      return t("settings.overview_of_all_settings");
    default:
      return t("settings.tab_description_general");
  }
}

export function getWorkspaceSettingsTabs(): SettingsTab[] {
  return ["preferences", "permissions", "extensions", "import", "advanced"];
}

export function getGlobalSettingsTabs(
  developerMode: boolean,
  capabilities: Pick<PlatformCapabilities, "autoUpdate">,
  options: { desktop?: boolean } = {},
): SettingsTab[] {
  const tabs: SettingsTab[] = ["ai", "ollama", "appearance", "shortcuts", "environment"];
  if (options.desktop) tabs.push("computer");
  if (capabilities.autoUpdate) tabs.push("updates");
  if (developerMode) tabs.push("debug");
  return tabs;
}

const PROJECT_SETTINGS_TABS: SettingsTab[] = ["project", "extensions", "import"];

export function isProjectSettingsTab(tab: SettingsTab) {
  return PROJECT_SETTINGS_TABS.includes(tab);
}

export const CLOUD_SETTINGS_TABS: SettingsTab[] = [
  "cloud-account",
  "usage",
];

export function isSettingsTabBeta(_tab: SettingsTab) {
  return false;
}

export function isSettingsTabActive(activeTab: SettingsTab, tab: SettingsTab) {
  return activeTab === tab;
}

export function SettingsBetaBadge({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "shrink-0 rounded-full border border-amber-6/40 bg-amber-3/60 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-[0.08em] text-amber-11",
        className,
      )}
    >
      {t("common.beta")}
    </span>
  );
}

function SettingsSidebarTabLabel({ tab }: { tab: SettingsTab }) {
  return (
    <>
      <span>{getSettingsTabLabel(tab)}</span>
      {isSettingsTabBeta(tab) ? <SettingsBetaBadge className="ml-auto" /> : null}
    </>
  );
}

export type SettingsNavGroups = {
  hub: SettingsTab[];
  workspace: SettingsTab[];
  global: SettingsTab[];
  cloud: SettingsTab[];
};

export function getSettingsNavGroups(input: {
  developerMode: boolean;
  capabilities: Pick<PlatformCapabilities, "autoUpdate">;
  checkRestriction: DesktopAppRestrictionChecker;
  projects?: boolean;
}): SettingsNavGroups {
  const allowed = (tabs: SettingsTab[]) =>
    tabs.filter((tab) => isSettingsTabAllowed({ tab, checkRestriction: input.checkRestriction }));
  const workspaceTabs = getWorkspaceSettingsTabs();
  const globalTabs = getGlobalSettingsTabs(input.developerMode, input.capabilities, { desktop: isElectronRuntime() });
  const sharedTabs = workspaceTabs.filter((tab) => !isProjectSettingsTab(tab));
  return {
    hub: allowed(["general"]),
    workspace: allowed(input.projects ? PROJECT_SETTINGS_TABS : workspaceTabs),
    global: allowed(input.projects ? [...sharedTabs, ...globalTabs] : globalTabs),
    cloud: allowed([...CLOUD_SETTINGS_TABS, "devices"]),
  };
}

export function useSettingsNavGroups(developerMode: boolean, projects?: boolean): SettingsNavGroups {
  const platform = usePlatform();
  const checkRestriction = useCheckDesktopRestriction();
  return getSettingsNavGroups({ developerMode, capabilities: platform.capabilities, checkRestriction, projects });
}

type SettingsPageProps = {
  projectName?: string;
  activeTab: SettingsTab;
  onSelectTab: (tab: SettingsTab) => void;
  developerMode: boolean;
  showUpdateToolbar?: boolean;
  updateToolbarTone?: string;
  updateToolbarTitle?: string;
  updateToolbarSpinning?: boolean;
  updateToolbarLabel?: string;
  updateToolbarActionLabel?: string | null;
  updateToolbarDisabled?: boolean;
  updateRestartBlockedMessage?: string | null;
  onUpdateToolbarAction?: () => void;
  children: React.ReactNode;
};

type SettingsSidebarProps = Pick<SettingsPageProps, "projectName" | "activeTab" | "onSelectTab" | "developerMode"> & {
  history?: HistoryControls;
  onClose: () => void;
  selectedWorkspaceId: string;
  selectedWorkspaceName: string;
  selectedWorkspaceColor: string;
  workspaces: Array<{ id: string; name: string; color: string }>;
  onSelectWorkspace: (workspaceId: string) => void;
};

function SettingsSidebarGroup(props: {
  label: string;
  tabs: SettingsTab[];
  activeTab: SettingsTab;
  onSelectTab: (tab: SettingsTab) => void;
}) {
  if (props.tabs.length === 0) return null;
  return (
    <SidebarGroup>
      <SidebarGroupLabel><span className="truncate">{props.label}</span></SidebarGroupLabel>
      <SidebarGroupContent>
        <SidebarMenu>
          {props.tabs.map((tab) => {
            const Icon = getSettingsTabIcon(tab);
            return (
              <SidebarDestination
                key={tab}
                active={isSettingsTabActive(props.activeTab, tab)}
                icon={Icon}
                label={getSettingsTabLabel(tab)}
                labelContent={<SettingsSidebarTabLabel tab={tab} />}
                onSelect={() => props.onSelectTab(tab)}
              />
            );
          })}
        </SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  );
}

export function SettingsSidebar(props: SettingsSidebarProps) {
  const { projectName } = props;
  const projects = projectName !== undefined;
  const groups = useSettingsNavGroups(props.developerMode, projects);
  const { open, isMobile } = useSidebar();

  return (
    <Sidebar collapsible="icon" className="mac:**:data-[sidebar=sidebar]:bg-transparent">
      {open && !isMobile ? <SidebarTitlebar history={props.history} /> : <div className="hidden h-10 mac:block mac:titlebar-drag" />}
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton type="button" onClick={props.onClose}>
              <MessagesSquare size={14} />
              <span>{t("dashboard.back_to_app")}</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
          {projects ? null : <SidebarMenuItem>
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <SidebarMenuButton type="button">
                    <span className="truncate">{props.selectedWorkspaceName}</span>
                    <ChevronDown className="ml-auto" />
                  </SidebarMenuButton>
                }
              />
              <DropdownMenuContent className="w-(--anchor-width)">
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
          </SidebarMenuItem>}
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        {groups.hub.length > 0 ? (
          <SidebarGroup>
            <SidebarGroupContent>
              <SidebarMenu>
                <SidebarMenuItem>
                  <SidebarMenuButton
                    type="button"
                    isActive={isSettingsTabActive(props.activeTab, "general")}
                    aria-current={isSettingsTabActive(props.activeTab, "general") ? "page" : undefined}
                    tooltip={getSettingsTabLabel("general")}
                    onClick={() => props.onSelectTab("general")}
                  >
                    <Cog />
                    <span>{getSettingsTabLabel("general")}</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        ) : null}

        {!projects || isProjectSettingsTab(props.activeTab) ? <SettingsSidebarGroup
          label={projectName ?? t("settings.group_workspace")}
          tabs={groups.workspace}
          activeTab={props.activeTab}
          onSelectTab={props.onSelectTab}
        /> : null}
        <SettingsSidebarGroup
          label={projects ? t("project_settings.app") : t("settings.group_global")}
          tabs={groups.global}
          activeTab={props.activeTab}
          onSelectTab={props.onSelectTab}
        />
        <SettingsSidebarGroup
          label={t("settings.group_cloud")}
          tabs={groups.cloud}
          activeTab={props.activeTab}
          onSelectTab={props.onSelectTab}
        />
      </SidebarContent>
      <SidebarRail />
    </Sidebar>
  );
}

export function SettingsPageHeading({ activeTab, projectName }: Pick<SettingsPageProps, "activeTab" | "projectName">) {
  return (
    <SettingsPanelHeading>
      <SettingsPanelTitle>{activeTab === "project" ? projectName : getSettingsTabLabel(activeTab)}</SettingsPanelTitle>
      {activeTab !== "devices" && activeTab !== "project" ? <SettingsPanelDescription>{getSettingsTabDescription(activeTab, projectName !== undefined)}</SettingsPanelDescription> : null}
    </SettingsPanelHeading>
  );
}

export function SettingsPage(props: SettingsPageProps) {
  return (
    <SettingsContent>
      {props.activeTab !== "extensions" && props.activeTab !== "ai" ? <SettingsPanel>
        <SettingsPageHeading activeTab={props.activeTab} projectName={props.projectName} />

        {props.showUpdateToolbar && props.activeTab === "general" ? (
          <SettingsPanelToolbar>
            <SettingsPanelToolbarActions>
              <SettingsPanelToolbarStatus
                tone={props.updateToolbarTone}
                title={props.updateToolbarTitle}
                spinning={props.updateToolbarSpinning}
              >
                {props.updateToolbarLabel}
              </SettingsPanelToolbarStatus>
              {props.updateToolbarActionLabel ? (
                <SettingsPanelToolbarButton
                  onClick={props.onUpdateToolbarAction}
                  disabled={props.updateToolbarDisabled}
                  title={props.updateRestartBlockedMessage ?? ""}
                >
                  {props.updateToolbarActionLabel}
                </SettingsPanelToolbarButton>
              ) : null}
            </SettingsPanelToolbarActions>
            {props.updateRestartBlockedMessage ? (
              <SettingsPanelToolbarMessage>{props.updateRestartBlockedMessage}</SettingsPanelToolbarMessage>
            ) : null}
          </SettingsPanelToolbar>
        ) : null}
      </SettingsPanel> : null}

      {props.children}
    </SettingsContent>
  );
}
