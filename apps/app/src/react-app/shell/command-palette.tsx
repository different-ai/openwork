/** @jsxImportSource react */
import { agentDisplayName } from "../kernel/capability-draft";
import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import type { Agent } from "@opencode-ai/sdk/v2/client";

import type { OpenworkServerClient } from "@/app/lib/openwork-server";
import { useOpencodeEngineControls } from "./opencode-engine-controls";
import { currentLocale, t } from "@/i18n";
import {
  Command,
  CommandCollection,
  CommandDialog,
  CommandDialogPopup,
  CommandDialogTitle,
  CommandEmpty,
  CommandFooter,
  CommandHeader,
  CommandGroup,
  CommandGroupLabel,
  CommandInput,
  CommandItem,
  CommandList,
  CommandPanel,
  CommandShortcut,
} from "@/components/ui/command";
import { Button } from "@/components/ui/button";
import { ChevronLeftIcon, SearchIcon } from "lucide-react";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import type { ModelOption, ModelRef } from "@/app/types";
import { useModelChoice } from "@/react-app/domains/models/use-model-catalog";
import { useCheckDesktopRestriction } from "../domains/cloud/desktop-config-provider";
import { usePlatform } from "../kernel/platform";
import { formatChord, resolveShortcutOs } from "@/react-app/domains/shortcuts/shortcut-keys";
import { ModelPickerList } from "@/react-app/domains/models/model-picker-list";
import { modelTitle, publicModelTitle } from "@/react-app/domains/models/model-catalog";
import { useModelCollectionsStore } from "../domains/session/models/model-collections-store";
import {
  commandPaletteBackMode,
  createCommandPaletteModelControls,
  type CommandPaletteMode,
} from "./command-palette-models";
import { buildCommandPaletteSplitSessions, type CommandPaletteSessionRef } from "./command-palette-sessions";
import { loadPaletteRecents, recordPaletteRecent } from "./command-palette-recents";
import {
  rankPaletteItems,
  type PaletteGroup,
  type PaletteItem,
  type PaletteResultGroup,
} from "./command-palette-search";
import { useOrganizationNavigation } from "@/react-app/infra/organization-navigation";
import { buildCommandPaletteSettingsItems } from "./command-palette-settings";
import { assignmentLabel, buildSessionGroupActions, type AssignmentKind } from "@/react-app/domains/session/sidebar/session-menu-actions";
import { sessionGroupActionsToPalette } from "./command-palette-session-actions";

export type { PaletteItem } from "./command-palette-search";

const ACTIONS_GROUP: PaletteGroup = "actions";

function paletteItemSearchValue(item: unknown) {
  if (!item || typeof item !== "object") return "";
  const title = Reflect.get(item, "title");
  const detail = Reflect.get(item, "detail");
  const searchText = Reflect.get(item, "searchText");
  return [title, detail, searchText]
    .filter((value): value is string => typeof value === "string")
    .join(" ");
}

function paletteCopy(mode: CommandPaletteMode, assignmentKind?: AssignmentKind) {
  switch (mode) {
    case "root":
      return {
        heading: t("session.palette_title_actions"),
        placeholder: "Search actions and settings…",
        empty: "No matches. Try a different word, or type > for actions only.",
      };
    case "split-sessions":
      return {
        heading: t("session_management.open_in_split_view"),
        placeholder: "Search sessions and workspaces...",
        empty: t("session.palette_no_matches"),
      };
    case "accessible-items":
      return {
        heading: "Accessible items",
        placeholder: "Search servers and artifacts...",
        empty: "No accessible items found for this session.",
      };
    case "agents":
      return {
        heading: t("session.cmd_agents_title"),
        placeholder: t("session.palette_placeholder_agents"),
        empty: t("session.palette_no_matches"),
      };
    case "groups":
      return {
        heading: assignmentLabel(assignmentKind),
        placeholder: assignmentKind === "project" ? t("projects.find") : assignmentKind === "folder" ? t("chat_groups.search") : "Search groups...",
        empty: assignmentKind ? t("session.palette_no_matches") : "No groups found for this workspace.",
      };
    case "models":
      return {
        heading: "Models",
        placeholder: t("session.palette_placeholder_actions"),
        empty: t("session.palette_no_matches"),
      };
  }
}

export type AccessibleTargetOption = {
  id: string;
  kind: "url" | "file";
  value: string;
  name: string;
  preview: string;
};

export type SessionOption = {
  workspaceId: string;
  sessionId: string;
  title: string;
  workspaceTitle: string;
  updatedAt: number;
  searchText: string;
  isActive: boolean;
};

export type SessionGroupOption = {
  id: string;
  label: string;
};

export type CommandPaletteProps = {
  engineClient?: OpenworkServerClient | null;
  open: boolean;
  onClose: () => void;
  developerMode: boolean;
  onOpenSession: (workspaceId: string, sessionId: string) => void;
  onOpenSessionInSplit?: (workspaceId: string, sessionId: string) => void;
  currentSession?: CommandPaletteSessionRef | null;
  secondarySession?: CommandPaletteSessionRef | null;
  onCloseSplitSession?: () => void;
  onCreateNewSession: () => void;
  projects?: boolean;
  onCreateNewSplitSession?: () => void;
  newSplitDisabledReason?: string;
  onOpenSettings: (route?: string) => void;
  onOpenExtensions: (section?: string) => void;
  onToggleSidebar?: () => void;
  onOpenAutomations?: () => void;
  onOpenDashboard?: () => void;
  dashboardLabel?: string;
  onCreateWorkspace?: () => void;
  onOpenModelPicker?: () => void;
  modelOptions?: ModelOption[];
  selectedModel?: ModelRef;
  selectedModelBehavior?: string | null;
  onSelectModel?: (model: ModelRef, behavior?: string | null) => void;
  onNextPinnedModel?: () => void;
  onCycleModelSource?: () => void;
  onOpenUrl?: (url: string) => void;
  accessibleTargets?: AccessibleTargetOption[];
  onOpenAccessibleTarget?: (target: AccessibleTargetOption) => void;
  onHideAccessibleTarget?: (target: AccessibleTargetOption) => void;
  sessions: SessionOption[];
  sessionGroups?: SessionGroupOption[];
  assignmentKind?: AssignmentKind;
  currentSessionForGroupMove?: { title: string } | null;
  currentSessionGroupId?: string | null;
  onMoveCurrentSessionToGroup?: (groupId: string | null) => void;
  onCreateGroup?: () => void;
  extraItems?: PaletteItem[];
  listAgents?: () => Promise<Agent[]>;
  selectedAgent?: string | null;
  onSelectAgent?: (agent: string | null) => void;
};

export const CommandPalette = memo(CommandPaletteDialog, (previous, next) => !previous.open && !next.open);

function CommandPaletteDialog(props: CommandPaletteProps) {
  const platform = usePlatform();
  const shortcutOs = resolveShortcutOs(platform.os, typeof navigator === "undefined" ? "" : navigator.platform);
  const engine = useOpencodeEngineControls(props.engineClient, props.open);
  const [mode, setMode] = useState<CommandPaletteMode>("root");
  const [query, setQuery] = useState("");
  const [recents, setRecents] = useState(loadPaletteRecents);
  const [agents, setAgents] = useState<Agent[]>([]);
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!props.open) {
      setMode("root");
      setQuery("");
    }
  }, [props.open]);

  useEffect(() => {
    if (mode !== "root") setQuery("");
  }, [mode]);

  useEffect(() => {
    if (!props.open) return;
    const frame = window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => searchInputRef.current?.focus());
    });
    return () => window.cancelAnimationFrame(frame);
  }, [mode, props.open]);

  const listAgents = props.listAgents;
  useEffect(() => {
    if (mode !== "agents" || !listAgents) return;
    let cancelled = false;
    void listAgents()
      .then((next) => {
        if (!cancelled) setAgents(next);
      })
      .catch(() => {
        if (!cancelled) setAgents([]);
      });
    return () => {
      cancelled = true;
    };
  }, [mode, listAgents]);

  const openUrl = (url: string) => {
    if (props.onOpenUrl) {
      props.onOpenUrl(url);
    } else {
      window.open(url, "_blank", "noopener");
    }
  };

  const accessibleTargetCount = props.accessibleTargets?.length ?? 0;
  const sessionGroupCount = props.sessionGroups?.length ?? 0;
  const canMoveCurrentSessionToGroup = Boolean(props.currentSessionForGroupMove && props.onMoveCurrentSessionToGroup);
  const hasNestedModelPicker = props.modelOptions !== undefined && props.onSelectModel !== undefined;
  const favorites = useModelCollectionsStore((state) => state.favorites);
  const choice = useModelChoice(JSON.stringify([props.selectedModel, props.selectedModelBehavior]));
  const modelControls = createCommandPaletteModelControls({ options: props.modelOptions ?? [], current: props.selectedModel,
    behavior: props.selectedModelBehavior, favorites, onSelect: (model, behavior, option) => {
      choice.choose(option, () => props.onSelectModel?.(model, behavior));
    } });
  const currentModelOption = props.modelOptions?.find((option) => option.providerID === props.selectedModel?.providerID && option.modelID === props.selectedModel.modelID);
  const currentModelTitle = currentModelOption ? publicModelTitle(currentModelOption) : undefined;
  const checkDesktopRestriction = useCheckDesktopRestriction();

  const rootItems = useMemo<PaletteItem[]>(() => [
    {
      id: "new-session",
      title: props.projects ? t("projects.new_chat") : t("session.cmd_new_session_title"),
      detail: props.projects ? t("projects.none") : t("session.cmd_new_session_detail"),
      meta: t("session.cmd_new_session_meta"),
      keywords: ["new task", "new chat", "conversation", "start"],
      group: ACTIONS_GROUP,
      action: () => {
        props.onClose();
        props.onCreateNewSession();
      },
    },
    ...(props.onOpenSessionInSplit && props.currentSession
      ? [{
          id: "open-in-split-view",
          title: `${t("session_management.open_in_split_view")}…`,
          detail: "Choose any session, including one from another workspace",
          meta: "Workbench",
          searchText: "side chat split view side by side session workspace",
          group: ACTIONS_GROUP,
          action: () => {
            setMode("split-sessions");
          },
        }]
      : []),
    ...(props.onCreateNewSplitSession && props.currentSession
      ? [{
          id: "new-split",
          title: t("session_management.new_split"),
          detail: props.newSplitDisabledReason ?? "Start an empty session beside this one",
          disabled: Boolean(props.newSplitDisabledReason),
          meta: "Workbench",
          searchText: "new side chat new split empty session side by side pane",
          action: () => {
            if (props.newSplitDisabledReason) return;
            props.onClose();
            props.onCreateNewSplitSession?.();
          },
        }]
      : []),
    ...(props.onCloseSplitSession ? [{
      id: "close-split", title: t("session_management.close_split_view"), meta: "Workbench",
      searchText: "close side chat split view pane keep conversation",
      action: () => { props.onClose(); props.onCloseSplitSession?.(); },
    }] : []),
    ...(hasNestedModelPicker || props.onNextPinnedModel ? [{ id: "models.next-pinned", title: "Next pinned model", shortcut: formatChord(shortcutOs === "macos" ? "Ctrl+Shift+M" : "Mod+Shift+M", shortcutOs), group: ACTIONS_GROUP,
      detail: modelControls.nextPinnedOption ? [currentModelTitle, modelTitle(modelControls.nextPinnedOption)].filter(Boolean).join(" → ") : "No alternative pinned model",
      disabled: !modelControls.nextPinnedOption,
      action: () => { (props.onNextPinnedModel ?? modelControls.onNextPinnedModel)(); props.onClose(); } }] : []),
    ...(hasNestedModelPicker || props.onCycleModelSource ? [{ id: "models.next-source", title: "Cycle model source", shortcut: formatChord(shortcutOs === "macos" ? "Ctrl+Alt+M" : "Mod+Alt+M", shortcutOs), group: ACTIONS_GROUP,
      detail: modelControls.sourceCycleDetail || "No accessible model sources", disabled: !modelControls.nextSourceOption,
      action: () => { (props.onCycleModelSource ?? modelControls.onCycleModelSource)(); props.onClose(); } }] : []),
    ...(hasNestedModelPicker || props.onOpenModelPicker
      ? [{
          id: "models",
          title: "Models",
          meta: currentModelTitle,
          detail: "Choose the LLM that runs your next prompts",
          searchText: "model models llm provider openai anthropic claude gpt gemini switch pick select default",
          group: ACTIONS_GROUP,
          action: () => {
            if (hasNestedModelPicker) {
              setMode("models");
              return;
            }
            props.onClose();
            props.onOpenModelPicker?.();
          },
        }]
      : []),
    ...(props.listAgents
      ? [{
          id: "agents",
          title: t("session.cmd_agents_title"),
          detail: t("session.cmd_agents_detail"),
          meta: props.selectedAgent
            ? props.selectedAgent.charAt(0).toUpperCase() + props.selectedAgent.slice(1)
            : t("session.default_agent"),
          searchText: "agent agents switch pick select default build plan",
          group: ACTIONS_GROUP,
          action: () => {
            setMode("agents");
          },
        }]
      : []),
    ...(canMoveCurrentSessionToGroup
      ? [{
          id: "move-to-group",
          title: assignmentLabel(props.assignmentKind),
          detail: props.currentSessionForGroupMove?.title,
          meta: props.assignmentKind ? undefined : sessionGroupCount > 0 ? `${sessionGroupCount.toLocaleString(currentLocale())} groups` : "No groups",
          searchText: "move to group add task session folder organize",
          group: ACTIONS_GROUP,
          action: () => {
            setMode("groups");
          },
        }]
      : []),
    {
      id: "accessible-items",
      title: "Accessible items",
      detail: accessibleTargetCount > 0
        ? `Open ${accessibleTargetCount.toLocaleString(currentLocale())} servers and artifacts detected in this session`
        : "No servers or artifacts detected in this session yet",
      meta: "Session",
      keywords: ["servers", "artifacts", "files", "urls", "open"],
      group: ACTIONS_GROUP,
      action: () => {
        setMode("accessible-items");
      },
    },
    {
      id: "open-docs",
      title: t("session.support_docs"),
      meta: t("session.cmd_settings_meta"),
      keywords: ["help", "documentation", "guides", "support"],
      group: ACTIONS_GROUP,
      action: () => {
        props.onClose();
        openUrl("https://openwork.dev/docs");
      },
    },
    {
      id: "open-feedback",
      title: t("session.support_feedback"),
      meta: t("session.cmd_settings_meta"),
      keywords: ["feedback", "issue", "bug", "support"],
      group: ACTIONS_GROUP,
      action: () => {
        props.onClose();
        openUrl("https://openwork.dev/feedback");
      },
    },
  ], [accessibleTargetCount, canMoveCurrentSessionToGroup, hasNestedModelPicker, props, sessionGroupCount, currentModelTitle, modelControls, shortcutOs]);

  const organization = useOrganizationNavigation();
  const settingsItems = useMemo(
    () => buildCommandPaletteSettingsItems({
      onOpenOrganization: organization ? () => {
        props.onClose();
        organization.open();
      } : undefined,
      developerMode: props.developerMode,
      projects: props.projects,
      capabilities: platform.capabilities,
      checkRestriction: checkDesktopRestriction,
      onOpenSettings: (route) => {
        props.onClose();
        props.onOpenSettings(route);
      },
      onOpenExtensions: (section) => {
        props.onClose();
        props.onOpenExtensions(section);
      },
    }),
    [
      organization,
      checkDesktopRestriction,
      platform.capabilities,
      props.developerMode,
      props.onClose,
      props.onOpenExtensions,
      props.onOpenSettings,
      props.projects,
    ],
  );

  const coreActionItems = useMemo<PaletteItem[]>(() => [
    ...(props.onToggleSidebar
      ? [{
          id: "sidebar.toggle",
          title: "Toggle sidebar",
          keywords: ["hide", "show", "sidebar", "collapse", "expand"],
          group: ACTIONS_GROUP,
          action: () => {
            props.onClose();
            props.onToggleSidebar?.();
          },
        }]
      : []),
    ...(props.onOpenAutomations
      ? [{
          id: "automations.open",
          title: "Automations",
          keywords: ["schedule", "scheduled", "recurring", "cron", "daily", "weekly"],
          group: ACTIONS_GROUP,
          action: () => {
            props.onClose();
            props.onOpenAutomations?.();
          },
        }]
      : []),
    ...(props.onOpenDashboard
      ? [{
          id: "dashboard.open",
          title: props.dashboardLabel ?? "Dashboard",
          keywords: ["home", "overview", "apps", "artifacts", "dashboard"],
          group: ACTIONS_GROUP,
          action: () => {
            props.onClose();
            props.onOpenDashboard?.();
          },
        }]
      : []),
    ...(props.onCreateWorkspace
      ? [{
          id: "workspace.create",
          title: props.projects ? t("projects.new_project") : "New workspace…",
          keywords: ["open folder", "add project", "directory"],
          group: ACTIONS_GROUP,
          action: () => {
            props.onClose();
            props.onCreateWorkspace?.();
          },
        }]
      : []),
    {
      id: "cloud.sign_in",
      title: "Sign in to OpenWork Cloud",
      keywords: ["login", "account", "organization", "org", "den", "cloud"],
      group: ACTIONS_GROUP,
      action: () => {
        props.onClose();
        props.onOpenSettings("/settings/cloud-account");
      },
    },
  ], [props]);

  const allRootItems = useMemo(
    () => [
      ...rootItems,
      ...coreActionItems,
      ...settingsItems,
      ...engine.items.map((item) => ({ ...item, action: () => { props.onClose(); item.action(); } })),
      ...(props.extraItems ?? []),
    ],
    [coreActionItems, engine.items, props.extraItems, props.onClose, rootItems, settingsItems],
  );

  const rootGroups = useMemo(
    () => rankPaletteItems(query, allRootItems, recents),
    [allRootItems, query, recents],
  );

  const splitSessionItems = useMemo<PaletteItem[]>(
    () => buildCommandPaletteSplitSessions(props.sessions, props.currentSession, props.secondarySession).map((item) => ({
      id: `split-session:${item.workspaceId}:${item.sessionId}`,
      title: item.title,
      detail: item.workspaceTitle,
      meta: item.isActive ? t("session.cmd_current_workspace") : "Other workspace",
      searchText: `${item.searchText} split side by side`,
      action: () => {
        props.onOpenSessionInSplit?.(item.workspaceId, item.sessionId);
        props.onClose();
      },
    })),
    [props.currentSession, props.secondarySession, props.onClose, props.onOpenSessionInSplit, props.sessions],
  );

  const accessibleItems = useMemo<PaletteItem[]>(() => {
    const targets = props.accessibleTargets ?? [];
    return [
      ...targets.map((target) => ({
        id: `accessible:${target.id}`,
        title: target.name || target.value,
        detail: target.value,
        meta: target.kind === "url" ? "Server" : "Artifact",
        searchText: `${target.name} ${target.value} ${target.preview}`.toLowerCase(),
        action: () => {
          props.onClose();
          props.onOpenAccessibleTarget?.(target);
        },
      })),
      ...targets.map((target) => ({
        id: `accessible-hide:${target.id}`,
        title: `Stop tracking ${target.name || target.value}`,
        detail: target.value,
        meta: "Hide",
        searchText: `stop tracking hide ${target.name} ${target.value} ${target.preview}`.toLowerCase(),
        action: () => {
          props.onClose();
          props.onHideAccessibleTarget?.(target);
        },
      })),
    ];
  }, [props]);

  const agentItems = useMemo<PaletteItem[]>(() => {
    const selectAgent = (name: string | null) => {
      props.onSelectAgent?.(name);
      props.onClose();
    };
    return [
      {
        id: "agent:default",
        title: t("session.default_agent"),
        detail: t("session.cmd_agent_default_detail"),
        meta: props.selectedAgent == null ? t("session.cmd_agent_active") : undefined,
        action: () => selectAgent(null),
      },
      ...agents.map((agent) => ({
        id: `agent:${agent.name}`,
        title: agentDisplayName(agent),
        detail: agent.description,
        meta: props.selectedAgent === agent.name ? t("session.cmd_agent_active") : undefined,
        searchText: `agent ${agent.name} ${agent.description ?? ""}`.toLowerCase(),
        action: () => selectAgent(agent.name),
      })),
    ];
  }, [agents, props]);

  const groupItems = useMemo<PaletteItem[]>(() => sessionGroupActionsToPalette(buildSessionGroupActions({
    assignmentKind: props.assignmentKind,
    groups: props.sessionGroups ?? [],
    assignedGroupId: props.currentSessionGroupId ?? null,
    onAssignGroup: (groupId) => props.onMoveCurrentSessionToGroup?.(groupId),
    onCreateGroup: props.onCreateGroup,
  }), props.onClose), [props]);

  const navigateBack = () => {
    const nextMode = commandPaletteBackMode(mode);
    if (!nextMode) return;
    setMode(nextMode);
  };

  const handleEscape = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (choice.loginOpen) return;
    if (event.target instanceof Element && event.target.closest('[data-slot="select-content"]')) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (mode !== "root") {
        navigateBack();
        return;
      }
      props.onClose();
    }
  };

  const handleBackspace = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (
      event.key === "Backspace" &&
      event.currentTarget.value === "" &&
      mode !== "root"
    ) {
      event.preventDefault();
      navigateBack();
    }
  };

  const handleOpenChange = (open: boolean) => {
    if (!open) {
      props.onClose();
    }
  };

  const submodeItems = mode === "split-sessions"
      ? splitSessionItems
    : mode === "accessible-items"
      ? accessibleItems
      : mode === "agents"
        ? agentItems
        : mode === "groups"
          ? groupItems
          : [];

  const renderPaletteItem = (item: PaletteItem) => {
    const disabled = Boolean(item.disabled);
    return <CommandItem
      key={item.id}
      value={mode === "root" ? item.id : item}
      data-command-palette-item={item.id}
      className="gap-2.5"
      disabled={item.disabled}
      onClick={() => {
        if (item.disabled) return;
        setRecents(recordPaletteRecent(item.id));
        item.action();
      }}
    >
      <div className="min-w-0 flex-1">
        <PublicPart path="palette.item.name" value={{ mode, group: item.group ?? ACTIONS_GROUP, disabled }}>
          <div className="truncate font-medium">{item.title}</div>
        </PublicPart>
        {item.breadcrumb || item.detail ? (
          <PublicPart path="palette.item.detail" value={{ mode, disabled, breadcrumb: Boolean(item.breadcrumb) }}>
            <div data-slot="command-item-detail" className="truncate text-muted-foreground text-xs">
              {item.breadcrumb ? (
                <span className="text-muted-foreground/72">
                  {item.breadcrumb}{item.detail ? " › " : ""}
                </span>
              ) : null}
              {item.detail}
            </div>
          </PublicPart>
        ) : null}
        {item.searchText ? (
          <span className="sr-only">{item.searchText}</span>
        ) : null}
      </div>
      {item.shortcut || item.meta ? (
        <PublicPart path="palette.item.hint" value={{ mode, disabled, shortcut: Boolean(item.shortcut) }}>
          <CommandShortcut className="tracking-normal">{item.shortcut ?? item.meta}</CommandShortcut>
        </PublicPart>
      ) : null}
    </CommandItem>;
  };

  const { heading, placeholder, empty } = paletteCopy(mode, props.assignmentKind);
  const backButton = mode !== "root" && (
    <PublicPart path="palette.back" value={{ mode, label: t("common.back"), Icon: ChevronLeftIcon }}>
      {({ Icon, label }) => (
        <Button variant="outline" size="icon-sm" className={mode === "models" ? "mr-2 rounded-xl" : "rounded-xl"} onClick={navigateBack}>
          <Icon className="size-4" />
          <span className="sr-only">{label}</span>
        </Button>
      )}
    </PublicPart>
  );

  return (
    <>
    <CommandDialog open={props.open} onOpenChange={handleOpenChange}>
      <CommandDialogPopup onKeyDownCapture={handleEscape}>
        <CommandDialogTitle>
          <PublicPart path="palette.heading" value={{ mode, label: heading }}>
            {({ label }) => label}
          </PublicPart>
        </CommandDialogTitle>
        {mode === "models" ? (
          <div data-testid="palette-model-picker" className="flex min-h-0 flex-1 flex-col"
            onKeyDownCapture={(event) => {
              if (event.key === "Backspace" && event.target instanceof HTMLInputElement && event.target.value === "") {
                event.preventDefault();
                navigateBack();
              }
            }}>
            <ModelPickerList searchInputRef={searchInputRef} autoFocusSearch={false}
              options={props.modelOptions ?? []} current={props.selectedModel ?? { providerID: "", modelID: "" }}
              currentBehaviorValue={props.selectedModelBehavior} query={query} onQueryChange={setQuery}
              leading={backButton}
              onSelect={(option, behavior) => choice.choose(option, () => {
                props.onSelectModel?.({ providerID: option.providerID, modelID: option.modelID }, behavior?.variant);
                props.onClose();
              })} />
          </div>
        ) : (
          <Command
            key={mode}
            items={mode === "root" ? rootGroups : submodeItems}
            {...(mode === "root"
              ? { filter: null, value: query, onValueChange: setQuery }
              : { itemToStringValue: paletteItemSearchValue })}
          >
            <CommandHeader className="flex items-center gap-0">
              {backButton}
              <PublicPart path="palette.input" value={{ mode, placeholder, Icon: SearchIcon }}>
                {({ placeholder, Icon }) => (
                  <CommandInput
                    ref={searchInputRef}
                    data-command-palette-input
                    className="w-full"
                    placeholder={placeholder}
                    startAddon={<Icon />}
                    onKeyDown={handleBackspace}
                  />
                )}
              </PublicPart>
            </CommandHeader>
            <CommandPanel>
              <CommandEmpty>
                <PublicPart path="palette.empty" value={{ mode, label: empty }}>
                  {({ label }) => label}
                </PublicPart>
              </CommandEmpty>
              <CommandList>
                {mode === "root"
                  ? (group: PaletteResultGroup) => (
                      <CommandGroup
                        key={group.value}
                        items={group.items}
                        data-command-palette-group={group.value}
                      >
                        <CommandGroupLabel>
                          <PublicPart path="palette.group.heading" value={{ group: group.value, label: group.label, count: group.items.length }}>
                            {({ label }) => label}
                          </PublicPart>
                        </CommandGroupLabel>
                        <CommandCollection>
                          {renderPaletteItem}
                        </CommandCollection>
                      </CommandGroup>
                    )
                  : renderPaletteItem}
              </CommandList>
            </CommandPanel>
            <CommandFooter>
              <PublicPart path="palette.footer.navigate" value={{ mode, label: t("session.palette_hint_navigate") }}>
                {({ label }) => <span>{label}</span>}
              </PublicPart>
              <PublicPart path="palette.footer.run" value={{ mode, label: t("session.palette_hint_run") }}>
                {({ label }) => <span>{label}</span>}
              </PublicPart>
            </CommandFooter>
          </Command>
        )}
      </CommandDialogPopup>
    </CommandDialog>
    </>
  );
}
