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
import type { PartProps } from "@openwork/ui/modules";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import type { HistoryControls } from "../../../shell/view-history";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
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
      return "AI Providers";
    case "ollama":
      return "Ollama";
    case "preferences":
      return "Preferences";
    case "permissions":
      return "Permissions";
    case "cloud-account":
      return t("settings.tab_cloud_account");
    case "usage":
      return "Usage";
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
      return "Keyboard shortcuts";
    case "computer":
      return "Computer use";
    case "devices":
      return "Devices";
    case "updates":
      return t("settings.tab_updates");
    case "recovery":
      return t("settings.tab_recovery");
    case "debug":
      return t("settings.tab_debug");
    case "general":
      return "Settings";
    default:
      return t("settings.tab_general");
  }
}

export function getSettingsTabDescription(tab: SettingsTab, projects = false) {
  if (projects && tab === "preferences") return t("project_settings.preferences_desc");
  switch (tab) {
    case "ai":
      return "Connect OpenAI, Anthropic, local models and more";
    case "ollama":
      return "Connect to Ollama and manage local models";
    case "preferences":
      return "Default model, reasoning, and compaction";
    case "permissions":
      return "Authorized folders and file access";
    case "cloud-account":
      return t("settings.tab_description_cloud_account");
    case "usage":
      return "How much of your limits is left";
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
      return "Keys that switch to the models you use most";
    case "computer":
      return "Let the agent use apps on this computer";
    case "devices":
      return "Your desktops and cloud computers";
    case "updates":
      return t("settings.tab_description_updates");
    case "recovery":
      return t("settings.tab_description_recovery");
    case "debug":
      return t("settings.tab_description_debug");
    case "general":
      return "Overview of all settings";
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

type Category = keyof SettingsNavGroups;

export function SettingsCategory(props: { category: Category; activeTab: SettingsTab; embedded: boolean; projectName?: string }) {
  const { category, embedded } = props;
  if (category === "hub") return null;
  const keys = {
    workspace: "settings.group_workspace",
    global: "settings.group_global",
    cloud: "settings.group_cloud",
  } as const;
  const projects = props.projectName !== undefined;
  const defaultLabel = projects && category === "global" ? t("project_settings.app")
    : projects && category === "workspace" ? t("project_settings.title") : t(keys[category]);
  return (
    <PublicPart path="settings.navigation.category" active={props.activeTab !== "recovery"}
      value={{ category, embedded, label: defaultLabel }}>
      {({ label }) => {
        const text = category === "workspace" && label === defaultLabel ? props.projectName ?? label : label;
        return embedded ? <DropdownMenuLabel className="truncate">{text}</DropdownMenuLabel>
          : <SidebarGroupLabel><span className="truncate">{text}</span></SidebarGroupLabel>;
      }}
    </PublicPart>
  );
}

export function SettingsNavEntry(props: Pick<SettingsSidebarProps, "activeTab" | "onSelectTab"> & {
  tab: SettingsTab;
  category: Category;
  embedded: boolean;
}) {
  const { category, embedded, tab } = props;
  const selected = isSettingsTabActive(props.activeTab, tab);
  const render = ({ Icon, label, invoke }: PartProps<"settings.project.navigation.entry">) => {
    const caption = <>
      <span>{label}</span>
      {isSettingsTabBeta(tab) ? <SettingsBetaBadge className="ml-auto" /> : null}
    </>;
    return embedded ? (
      <DropdownMenuItem onClick={invoke} className={selected ? "bg-foreground/10 text-accent-foreground" : undefined}>
        <Icon />
        {caption}
      </DropdownMenuItem>
    ) : category === "hub" ? (
      <SidebarMenuItem>
        <SidebarMenuButton type="button" isActive={selected} aria-current={selected ? "page" : undefined}
          tooltip={label} onClick={invoke}>
          <Icon />
          {caption}
        </SidebarMenuButton>
      </SidebarMenuItem>
    ) : (
      <SidebarDestination active={selected} icon={Icon} label={label} labelContent={caption} onSelect={invoke} />
    );
  };
  if (tab === "project") {
    return (
      <PublicPart path="settings.project.navigation.entry" active={props.activeTab !== "recovery"}
        value={{ category, embedded, selected, label: getSettingsTabLabel(tab), Icon: getSettingsTabIcon(tab), invoke: () => props.onSelectTab(tab) }}>
        {(entry) => render(entry)}
      </PublicPart>
    );
  }
  return (
    <PublicPart path="settings.navigation.entry" active={props.activeTab !== "recovery"} value={{
      category, embedded, tab, selected, Icon: getSettingsTabIcon(tab), label: getSettingsTabLabel(tab),
      invoke: () => props.onSelectTab(tab),
    }}>
      {(entry) => render(entry)}
    </PublicPart>
  );
}

function SettingsSidebarGroup(props: {
  projectName?: string;
  category: Category;
  tabs: SettingsTab[];
  activeTab: SettingsTab;
  onSelectTab: (tab: SettingsTab) => void;
}) {
  return (
    <SidebarGroup>
      <SettingsCategory category={props.category} activeTab={props.activeTab} projectName={props.projectName} embedded={false} />
      <SidebarGroupContent>
        <SidebarMenu>
          {props.tabs.map(tab => (
            <SettingsNavEntry key={tab} tab={tab} category={props.category} activeTab={props.activeTab}
              embedded={false} onSelectTab={props.onSelectTab} />
          ))}
        </SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  );
}

export function SettingsWorkspaceMenu(props: Pick<SettingsSidebarProps,
  "selectedWorkspaceId" | "selectedWorkspaceName" | "workspaces" | "onSelectWorkspace" | "activeTab"
> & { embedded: boolean }) {
  const { embedded } = props;
  return (
    <PublicPart path="settings.navigation.workspaceMenu" active={props.activeTab !== "recovery"}
      value={{ embedded, Icon: ChevronDown }}>
      {({ Icon }) => (
        <DropdownMenu>
          <DropdownMenuTrigger render={embedded ? (
            <Button type="button" variant="ghost" size="sm" className="min-w-0 max-w-36 justify-start gap-2 text-dls-secondary">
              <span className="truncate">{props.selectedWorkspaceName}</span>
              <Icon className="ml-auto size-4 shrink-0" />
            </Button>
          ) : (
            <SidebarMenuButton type="button">
              <span className="truncate">{props.selectedWorkspaceName}</span>
              <Icon className="ml-auto" />
            </SidebarMenuButton>
          )} />
          <DropdownMenuContent className={embedded ? "w-56" : "w-(--anchor-width)"}>
            {props.workspaces.map(workspace => {
              const disabled = workspace.id === props.selectedWorkspaceId;
              return (
                <PublicPart key={workspace.id} path="settings.navigation.workspaceMenu.option"
                  active={props.activeTab !== "recovery"} value={{ embedded, disabled }}>
                  <DropdownMenuItem onClick={() => props.onSelectWorkspace(workspace.id)} disabled={disabled}>
                    <span className="truncate">{workspace.name}</span>
                  </DropdownMenuItem>
                </PublicPart>
              );
            })}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </PublicPart>
  );
}

export function SettingsSidebar(props: SettingsSidebarProps) {
  const { projectName } = props;
  const projects = projectName !== undefined;
  const groups = useSettingsNavGroups(props.developerMode, projects);
  const { open, isMobile } = useSidebar();
  const active = props.activeTab !== "recovery";
  const group = (category: Category) => groups[category].length ? (
    <SettingsSidebarGroup category={category} tabs={groups[category]} activeTab={props.activeTab} projectName={projectName} onSelectTab={props.onSelectTab} />
  ) : null;
  const slots = {
    hub: group("hub"),
    workspace: !projects || isProjectSettingsTab(props.activeTab) ? group("workspace") : null,
    global: group("global"),
    cloud: group("cloud"),
  };

  return (
    <Sidebar collapsible="icon" className="mac:**:data-[sidebar=sidebar]:bg-transparent">
      {open && !isMobile ? <SidebarTitlebar history={props.history} /> : <div className="hidden h-10 mac:block mac:titlebar-drag" />}
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <PublicPart path="settings.navigation.back" active={active}
              value={{ mobile: isMobile, label: t("dashboard.back_to_app"), Icon: MessagesSquare, invoke: props.onClose }}>
              {({ label, Icon, invoke }) => (
                <SidebarMenuButton type="button" onClick={invoke}>
                  <Icon size={14} />
                  <span>{label}</span>
                </SidebarMenuButton>
              )}
            </PublicPart>
          </SidebarMenuItem>
          {projects ? null : <SidebarMenuItem>
            <SettingsWorkspaceMenu activeTab={props.activeTab} embedded={false} selectedWorkspaceId={props.selectedWorkspaceId}
              selectedWorkspaceName={props.selectedWorkspaceName} workspaces={props.workspaces} onSelectWorkspace={props.onSelectWorkspace} />
          </SidebarMenuItem>}
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        <PublicPart path="settings.navigation.groups" active={active} value={{ slots }}>
          {({ slots }) => <>{slots.hub}{slots.workspace}{slots.global}{slots.cloud}</>}
        </PublicPart>
      </SidebarContent>
      <SidebarRail />
    </Sidebar>
  );
}

export function SettingsPageHeading({ activeTab, projectName }: Pick<SettingsPageProps, "activeTab" | "projectName">) {
  const defaultTitle = getSettingsTabLabel(activeTab);
  return (
    <SettingsPanelHeading>
      {activeTab === "project" ? (
        <PublicPart path="settings.project.heading" value={{ title: defaultTitle }}>
          {({ title }) => <SettingsPanelTitle>{title === defaultTitle ? projectName ?? title : title}</SettingsPanelTitle>}
        </PublicPart>
      ) : (
        <PublicPart path="settings.page.heading" active={activeTab !== "recovery"}
          value={{ tab: activeTab, title: defaultTitle }}>
          {({ title }) => <SettingsPanelTitle>{title}</SettingsPanelTitle>}
        </PublicPart>
      )}
      {activeTab !== "devices" && activeTab !== "project" ? (
        <PublicPart path="settings.page.description" active={activeTab !== "recovery"}
          value={{ tab: activeTab, label: getSettingsTabDescription(activeTab, projectName !== undefined) }}>
          {({ label }) => <SettingsPanelDescription>{label}</SettingsPanelDescription>}
        </PublicPart>
      ) : null}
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
              <PublicPart path="settings.page.update.notice" value={{}}>
                <SettingsPanelToolbarMessage>{props.updateRestartBlockedMessage}</SettingsPanelToolbarMessage>
              </PublicPart>
            ) : null}
          </SettingsPanelToolbar>
        ) : null}
      </SettingsPanel> : null}

      {props.children}
    </SettingsContent>
  );
}
