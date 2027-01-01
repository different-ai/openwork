/** @jsxImportSource react */
import { rememberGatewayEffort, useGatewayEffort } from "../gateway-effort";
import { currentPersistentTurn, persistentUnavailable } from "@/app/lib/model-behavior";
import { useSessionExtensions } from "@/react-app/kernel/session-extensions";
import { memo, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import type { Agent } from "@opencode-ai/sdk/v2/client";
import type { PickerComputer } from "@openwork/types/computer-picker";
import type { PartProps } from "@openwork/ui/modules";
import { Check, ChevronDown, FileText, Paperclip, RefreshCw, Terminal, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SelectionRewrite } from "./selection-rewrite";
import { ComposerView } from "./module-composer";
import { composerControls } from "@/react-app/kernel/modules/composer-policy";
import { isSelectedPrompt, promptEditorSelector, requestPromptFocus } from "./prompt-focus";
import { ComposerFrame } from "./composer-frame";
import { ComposerSendButton } from "./composer-send-button";
import fuzzysort from "fuzzysort";
import { toast } from "@/components/ui/sonner";
import type { CloudImportedPlugin, CloudImportedPluginFile } from "@/app/cloud/import-state";
import type { ComposerAttachment, McpServerEntry, McpStatus, McpStatusMap, ModelOption, ModelRef, PersistentTurn, SkillCard, SlashCommandOption } from "@/app/types";
import { t } from "@/i18n";
import { useComposerStateStore } from "../composer-state-store";
import {
  composerConfigureSectionForMenu,
  isLibraryCommand,
  slugifyLibraryItemName,
  type ComposerSettingsSection,
} from "@/react-app/domains/settings/library";
import { ModelSelect } from "@/components/model-select";
import { CloudEngineCatalogContext, type CloudCatalogControls } from "@/react-app/kernel/cloud-catalog-state";
import { ImageLightbox } from "@/components/chat/image-lightbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { LexicalPromptEditor, syncAttachmentChipStatus, type ComposerAttachmentToken, type LexicalPromptEditorHandle } from "./editor";
import { readDrop, type FolderSource } from "./folder-attachments";
import { isHtmlTextPaste, isOfficeTextPaste } from "./html-paste-links";
import { listExtensionItems, type ExtensionItem } from "@/react-app/kernel/modules/extension-items";
import { decodeComposerMentionValue, type ComposerMentionKind } from "./mention-encoding";
import {
  connectSkillSlashCommandOptions,
  filterSlashCommands,
  getSlashCommandQuery,
  parseSlashCommandInvocation,
  pastedSkillToken,
  skillSlashCommandName,
  type ComposerSlashCommandOption,
  type SlashTrigger,
} from "./slash-command";
import { agentDisplayName, connectSkillDraft } from "@/react-app/kernel/capability-draft";
import { PLUGIN_AGENT_PREFIX } from "@openwork/types/plugin-agents";
import { FILE_URL_RE, HTTP_URL_RE, type PastedTextChip, type PasteTextOptions } from "./pasted-text";
import { loadSessionConnectCapabilities } from "@/react-app/domains/connections/cloud-inventory-cache";
import { useOrgMcpConnections } from "@/react-app/domains/connections/use-org-mcp-connections";
import {
  composerConnectionSignIn,
  mergeComposerConnectionInventory,
} from "./composer-connections";
import { DevProfiler } from "@/react-app/shell/dev-profiler";
import { encodeConnectorToken } from "./connector-token";
import { ComposerPlusMenu, type ComposerPlusMenuPick } from "./composer-plus-menu";
import { ComposerSuggestionMenu, composerSuggestionRowClass } from "./composer-suggestion-menu";
import type { PlusMenuAgent, PlusMenuConnector, PlusMenuSection } from "./composer-plus-menu-model";
import { connectionDiagnosticHistory, type ConnectionDiagnosticSource, type SendDiagnosticReason } from "@/app/lib/connection-diagnostic-history";
import { composerDiagnosticBlockers, firstSubmitBlock } from "./composer-diagnostics";
import { attemptFirstSubmit, blockFirstSubmit, observeFirstComposer, observeFirstSubmitDisabled, startFirstTask, type StarterVariant } from "@/app/lib/analytics";
import { resolveComposerSubmit } from "./composer-submit";
import { ModelRecoveryNote } from "./model-recovery-note";
import { modelRecoveryChatKey, useModelRecoveryStore } from "../model-recovery-store";
import { useComposedDictation } from "./composed-dictation";
import { startNativeDictation } from "./start-native-dictation";
import { useDesktopSpeechDictation } from "./desktop-speech-dictation";
import { isDesktopRuntime } from "@/app/lib/runtime-env";
import { NativeDictationControl } from "./native-dictation-control";
import {
  APP_ACTION_EVENT,
  DICTATION_HOLD_EVENT,
  appActionFromEvent,
  dictationHoldFromEvent,
} from "@/react-app/kernel/app-actions";
import { useSessionReferencesMaybe, type SessionReferenceCandidate } from "@/components/chat/session-reference-context";
import { formatRelativeTime } from "@/app/utils";
import { filterSessionReferenceCandidates } from "./session-reference-search";
import { AgentFace } from "@/react-app/design-system/agent-face";
import { resolveExtensionIconSrc } from "@/react-app/design-system/extension-icon-src";
import { ComputerKindIcon } from "./computer-picker";
import { computerPickerRows } from "./computer-picker-model";
import { ModuleControls, ModuleSlot } from "@/react-app/kernel/modules/controls";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { COMPOSER_DRAFT_TOKEN_RE } from "./composer-pills";
import { isComputerTarget } from "./computer-mentions";
import { isComposerModuleKeyTarget, useComposerModuleSlots, type ComposerModuleSubmission } from "./text-composer";

import {
  computerMentionSuggestions,
  extensionItemSuggestions,
  filterMentionItems,
  filterPersonalAgentCandidates,
  inlineMentionAtCaret,
  inlineMentionSuggestions,
  isSingleWordMentionQuery,
  type ComputerMentionSuggestion,
  type MentionItem,
  type MentionSuggestion,
  type MentionTrigger,
  type PersonalAgentMentionCandidate,
} from "./mention-suggestions";

type ComposerProps = CloudCatalogControls & {
  draft: string;
  mentions: Record<string, ComposerMentionKind>;
  onDraftChange: (value: string, options?: { preserveAttachments?: boolean }) => void;
  firstTaskStarter?: StarterVariant;
  onSend: () => void | Promise<void>;
  onPersistentSend?: (choice: PersistentTurn) => void | Promise<void>;
  persistentActive?: boolean;
  onSteer: () => void | Promise<void>;
  onQueue: () => void | Promise<void>;
  onStop: () => void | Promise<void>;
  busy: boolean;
  childConversation?: boolean;
  editing?: boolean;
  stopping?: boolean;
  steering: boolean;
  followUpDefault?: "queue" | "steer";
  answeringQuestion?: boolean;
  questionPlaceholder?: string;
  submissionPreparing: boolean;
  submissionPreparingLabel?: string;
  queuedCount: number;
  disabled: boolean;
  disabledReasons?: readonly SendDiagnosticReason[];
  preparingReasons?: readonly SendDiagnosticReason[];
  modelUnavailable?: boolean;
  modelUnavailableMessage?: string | null;
  modelNotice?: string | null;
  modelRecoveryScope?: string;
  organizationModelsEmpty?: boolean;
  statusLabel: string;
  modelPickerOpen: boolean;
  cloudModelCatalog?: boolean;
  registeredSession?: boolean;
  cloudConnectorFilter?: (connection: import("@/app/lib/den").DenExternalMcpConnection) => boolean;
  selectedModel: ModelRef;
  modelOptions?: readonly ModelOption[];
  sessionId?: string;
  draftFocusKey?: string;
  openWorkModelsEntitled?: boolean;
  openWorkModelsSyncing?: boolean;
  onRefreshOrganizationModels?: () => void | Promise<void>;
  onModelPickerOpenChange: (open: boolean) => void;
  onModelChange: (model: ModelRef, variant?: string | null) => void;
  attachments: ComposerAttachment[];
  onAttachFiles: (files: File[], draftOffset?: number) => void;
  onAttachFolder?: (source: FolderSource) => void;
  onRemoveAttachment: (id: string) => void;
  attachmentsEnabled: boolean;
  attachmentsUploading?: boolean;
  attachmentsDisabledReason: string | null;
  modelVariantLabel: string;
  modelVariant: string | null;
  modelBehaviorOptions?: { value: string | null; label: string }[];
  onModelVariantChange: (value: string | null) => void;
  modelSelectionPending?: boolean;
  agentLabel: string;
  selectedAgent: string | null;
  listAgents: () => Promise<Agent[]>;
  onSelectAgent: (agent: string | null) => void;
  listCommands: () => Promise<SlashCommandOption[]>;
  inlineSuggestions?: boolean;
  listSkills?: (options?: { waitForConnect?: boolean }) => Promise<SkillCard[]>;
  skills?: SkillCard[];
  listMcp?: () => Promise<{ servers: McpServerEntry[]; statuses: McpStatusMap; status: string | null }>;
  mcpServers?: McpServerEntry[];
  mcpStatus?: string | null;
  mcpStatuses?: McpStatusMap;
  listImportedPlugins?: () => Promise<CloudImportedPlugin[]>;
  importedPlugins?: CloudImportedPlugin[];
  onOpenSettingsSection?: (section: ComposerSettingsSection) => void;
  recentFiles: string[];
  computerFileSearch?: boolean;
  searchFiles: (query: string) => Promise<string[]>;
  onInsertMention: (kind: ComposerMentionKind, value: string, draft?: string) => void;
  inputHistory?: string[];
  followUpSuggestion?: string | null;
  pasteLinks?: boolean;
  onPasteText: (text: string, draftOffset?: number, restoredLinkCount?: number, options?: PasteTextOptions) => PastedTextChip | void;
  onUnsupportedFileLinks: (links: string[]) => void;
  pastedText: PastedTextChip[];
  onExpandPastedText: (id: string) => void;
  onRemovePastedText: (id: string) => void;
  draftScopeKey?: string;
  compactTopSpacing?: boolean;
  flush?: boolean;
  topAccessory?: ReactNode;
  runModeControl?: ReactNode;
  computerMentions?: {
    computers: readonly PickerComputer[];
    selectedId: string | null;
    onSelect: (computerId: string) => void;
  };
  sandboxModeControl?: ReactNode;
  contextControl?: ReactNode;
};

const FLUSH_PROMPT_EVENT = "openwork:flushPromptDraft";
const FOCUS_PROMPT_EVENT = "openwork:focusPrompt";

let lastFocusedComposerRoot: HTMLElement | null = null;
const DEFAULT_AGENT_NAME = "openwork";

function isNonDefaultAgent(agent: Agent) {
  return agent.name !== DEFAULT_AGENT_NAME;
}

function parseClipboardUriList(clipboard: DataTransfer) {
  const raw = clipboard.getData("text/uri-list") ?? "";
  if (!raw.trim()) return [];
  const links: string[] = [];
  const seen = new Set<string>();
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    if (!FILE_URL_RE.test(trimmed) && !HTTP_URL_RE.test(trimmed)) continue;
    const normalized = encodeURI(trimmed);
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    links.push(normalized);
  }
  return links;
}

function isImageAttachment(attachment: ComposerAttachment) {
  return attachment.kind === "image" || attachment.mimeType.startsWith("image/");
}

function mcpEntryStatus(entry: McpServerEntry, statuses: McpStatusMap | undefined) {
  if (!statuses) return undefined;
  if (entry.id && statuses[entry.id]) return statuses[entry.id];
  return statuses[entry.name];
}

function plusMenuConnectorNote(status: McpStatus | undefined) {
  if (!status) return null;
  switch (status.status) {
    case "disabled":
      return t("mcp.friendly_status_paused");
    case "failed":
    case "needs_client_registration":
      return t("mcp.friendly_status_issue");
    default:
      return null;
  }
}

function pluginSlashCommandName(file: CloudImportedPluginFile) {
  const path = file.path.trim();
  if (file.objectType === "command") {
    const command = path.match(/^\.opencode\/(?:command|commands)\/(.+)\.md$/i)?.[1];
    return command?.trim() || null;
  }
  if (file.objectType === "skill") {
    const skill = path.match(/^\.opencode\/(?:skill|skills)\/(?:[^/]+\/)?([^/]+)\/SKILL\.md$/i)?.[1];
    return skill?.trim() || null;
  }
  return null;
}

function hasUnreferencedAttachments(draft: string, attachments: ComposerAttachment[]) {
  return attachments.some(({ id }) => !draft.includes(`[attachment ${id}]`));
}

function isPlainModuleMessage(text: string, mentions: ComposerProps["mentions"]) {
  if (!text.trim() || parseSlashCommandInvocation(text)) return false;
  return !text.split(COMPOSER_DRAFT_TOKEN_RE).some((token, index) => {
    if (index % 2 === 0) return false;
    if (!token.startsWith("@")) return true;
    const mention = decodeComposerMentionValue(token.slice(1));
    return isComputerTarget(mention) || Object.hasOwn(mentions, mention);
  });
}

type MentionDisplay = {
  personalAgent: PartProps<"composer.suggestions.mention.personalAgent">;
  computer: PartProps<"composer.suggestions.mention.computer">;
  extensionItem: PartProps<"composer.suggestions.mention.extensionItem">;
  agent: PartProps<"composer.suggestions.mention.agent">;
  file: PartProps<"composer.suggestions.mention.file">;
  task: PartProps<"composer.suggestions.task">;
};

function MentionSuggestionDisplay({ items, active, children }: {
  items: readonly MentionSuggestion[];
  active: boolean;
  children: (display: MentionDisplay) => ReactNode;
}) {
  const kinds = new Set(items.map(item => item.kind));
  return (
    <PublicPart path="composer.suggestions.mention.personalAgent" active={active && kinds.has("personal-agent")}
      value={{ label: t("composer.agent_label"), showAvatar: true }}>
      {personalAgent =>
        <PublicPart path="composer.suggestions.mention.computer" active={active && kinds.has("computer-target")} value={{ showIcon: true }}>
          {computer =>
            <PublicPart path="composer.suggestions.mention.agent" active={active && kinds.has("agent")}
              value={{ label: t("composer.agent_label"), showIcon: true }}>
              {agent =>
                <PublicPart path="composer.suggestions.mention.file" active={active && kinds.has("file")}
                  value={{ label: t("composer.file_kind"), showIcon: true }}>
                  {file =>
                    <PublicPart path="composer.suggestions.task" active={active && kinds.has("task")} value={{ showIcon: true, showUpdated: true }}>
                      {task =>
                        <PublicPart path="composer.suggestions.mention.extensionItem" active={active && kinds.has("extension-item")} value={{ showIcon: true }}>
                          {extensionItem => children({ personalAgent, computer, extensionItem, agent, file, task })}
                        </PublicPart>
                      }
                    </PublicPart>
                  }
                </PublicPart>
              }
            </PublicPart>
          }
        </PublicPart>
      }
    </PublicPart>
  );
}

export const ReactSessionComposer = memo(function ReactSessionComposer(props: ComposerProps) {
  const engineCatalog = useContext(CloudEngineCatalogContext);
  const catalog = props.registeredSession ? null : props.cloudCatalogState ? props : engineCatalog;
  const catalogUnavailable = catalog?.cloudCatalogState === "empty"
    || (catalog?.cloudCatalogState === "error" && !(catalog.cloudCatalogOutage && props.sessionId));
  const latestProps = useRef(props);
  latestProps.current = props;
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const orgMcp = useOrgMcpConnections();
  const [agents, setAgents] = useState<Agent[]>([]);
  const [agentMenuOpen, setAgentMenuOpen] = useState(false);
  const [refreshingOrganizationModels, setRefreshingOrganizationModels] = useState(false);
  const [commands, setCommands] = useState<SlashCommandOption[]>([]);
  const [commandsLoading, setCommandsLoading] = useState(false);
  const [skillsLoading, setSkillsLoading] = useState(false);
  const [skills, setSkills] = useState<SkillCard[]>(props.skills ?? []);
  const [importedPlugins, setImportedPlugins] = useState<CloudImportedPlugin[]>(props.importedPlugins ?? []);
  const [pluginsLoading, setPluginsLoading] = useState(false);
  const inlineSuggestions = props.inlineSuggestions === true;
  const [legacySlashOpen, setSlashOpen] = useState(false);
  const [pastedSlash, setPastedSlash] = useState<string | null>(null);
  const pendingSkill = useRef<Promise<string | null> | null>(null);
  const slashTriggerRef = useRef<SlashTrigger | null>(null);
  const [activeSlashTrigger, setActiveSlashTrigger] = useState<SlashTrigger | null>(null);
  const [slashDismissedAt, setSlashDismissedAt] = useState<number | null>(null);
  const [toolMenuOpen, setToolMenuOpen] = useState(false);
  const [plusMenuQuery, setPlusMenuQuery] = useState("");
  const [workspaceFileResults, setWorkspaceFileResults] = useState<string[]>([]);
  const [mentionItems, setMentionItems] = useState<MentionItem[]>([]);
  const [extensionItems, setExtensionItems] = useState<readonly ExtensionItem[]>([]);
  const [activeMentionQuery, setActiveMentionQuery] = useState<string | null>(null);
  const [mentionOpen, setMentionOpen] = useState(false);
  const inlineMentionRef = useRef<MentionTrigger | null>(null);
  const [inlineMention, setInlineMention] = useState<MentionTrigger | null>(null);
  const [mentionDismissedAt, setMentionDismissedAt] = useState<number | null>(null);
  const [activeSessionTrigger, setActiveSessionTrigger] = useState<{ query: string; offset: number } | null>(null);
  const [sessionMenuDismissedAt, setSessionMenuDismissedAt] = useState<number | null>(null);
  const sessionReferences = useSessionReferencesMaybe();
  const sessionReferencesEnabled = Boolean(sessionReferences);
  const [menuIndex, setMenuIndex] = useState(0);
  const menuItemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const commandsCacheRef = useRef<SlashCommandOption[] | null>(null);
  const commandsRequestRef = useRef<Promise<SlashCommandOption[]> | null>(null);
  const skillsRequestRef = useRef<Promise<SkillCard[]> | null>(null);
  const commandsLoadVersionRef = useRef(0);
  const listCommandsRef = useRef(props.listCommands);
  const listSkillsRef = useRef(props.listSkills);
  const listImportedPluginsRef = useRef(props.listImportedPlugins);
  const listMcpRef = useRef(props.listMcp);
  const toolMenuLoadRef = useRef({
    openId: 0,
    commands: false,
    skills: false,
    plugins: false,
    mcps: false,
  });
  const [commandsLoaded, setCommandsLoaded] = useState(false);
  const sessionExtensions = useSessionExtensions();
  const extensionPlaceholder = sessionExtensions.composerPlaceholders.get(props.sessionId ?? "");
  const personalAgentMentions = props.cloudModelCatalog ? [] : sessionExtensions.mentionableAgents ?? [];
  const sessionAgents = props.cloudModelCatalog ? undefined : sessionExtensions.sessionAgents;
  const [skillsLoaded, setSkillsLoaded] = useState(Boolean(props.skills?.length));
  const [pluginsLoaded, setPluginsLoaded] = useState(Boolean(props.importedPlugins?.length));
  const [mcpLoaded, setMcpLoaded] = useState(Boolean(props.mcpServers?.length));
  const [mcpLoading, setMcpLoading] = useState(false);
  const [dropzoneActive, setDropzoneActive] = useState(false);
  const pasteLinks = props.pasteLinks === true;
  const editorRef = useRef<LexicalPromptEditorHandle | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const imeComposingRef = useRef(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const scope = JSON.stringify([
    props.sessionId, props.draftScopeKey, props.draftFocusKey, props.modelRecoveryScope,
    props.cloudModelCatalog, props.computerMentions?.selectedId, props.selectedAgent,
  ]);
  const moduleSlots = useComposerModuleSlots(scope, rootRef);
  const effortScope = JSON.stringify([scope, props.modelVariant]);
  const [effort, setEffort] = useState<{ scope: string; turn: PersistentTurn }>();
  if (effort && effort.scope !== effortScope) setEffort(undefined);
  const remembered = useGatewayEffort(props.sessionId);
  const sticky = remembered && currentPersistentTurn(remembered, props.selectedModel) && !props.busy &&
    !props.answeringQuestion && !props.editing && !props.registeredSession && !props.childConversation ? remembered : undefined;
  const persistent = effort?.scope === effortScope ? effort.turn : sticky;
  const canChoosePersistent = !!props.onPersistentSend && !props.registeredSession && !props.childConversation && !props.busy && !props.stopping
    && !props.submissionPreparing && !props.answeringQuestion && !props.editing && !props.modelSelectionPending && !props.modelUnavailable;
  const speechDictation = useDesktopSpeechDictation();
  const provisionalDraft = useRef<{ sessionId: ComposerProps["sessionId"] } | null>(null);
  const dictationInput = () => rootRef.current?.querySelector<HTMLElement>("[contenteditable='true']") ?? null;
  const dictation = useComposedDictation({
    enabled: true,
    scope: props.sessionId,
    text: props.draft,
    onText: (value, options) => {
      if (options?.provisional) {
        provisionalDraft.current = { sessionId: props.sessionId };
        props.onDraftChange(value, { preserveAttachments: true });
      } else {
        props.onDraftChange(value);
      }
    },
    selection: () => editorRef.current?.draftSelectionRange() ?? { start: props.draft.length, end: props.draft.length },
    focusInput: () => dictationInput()?.focus(),
    startNative: isDesktopRuntime() ? startNativeDictation : undefined,
    ...speechDictation,
  });
  const submissionPending = useRef(false);
  const [dictationSubmitting, setDictationSubmitting] = useState(false);
  const prepareSubmission = async () => {
    if (submissionPending.current) return null;
    if (dictation.holdActive) return null;
    if (dictation.localRecording && dictation.state === "starting") return null;
    const { sessionId: scope, draft } = latestProps.current;
    submissionPending.current = true;
    if (dictation.localRecording) setDictationSubmitting(true);
    try {
      if (pendingSkill.current && (await pendingSkill.current) !== draft) return null;
      const text = dictation.localRecording ? await dictation.finish() : dictation.commit();
      const current = latestProps.current;
      if (text === null || current.sessionId !== scope) return null;
      if (text !== current.draft || (provisionalDraft.current?.sessionId === scope && hasUnreferencedAttachments(text, current.attachments))) {
        provisionalDraft.current = null;
        flushSync(() => current.onDraftChange(text));
      }
      return latestProps.current;
    } finally {
      submissionPending.current = false;
      if (dictation.localRecording) setDictationSubmitting(false);
    }
  };
  const draftRef = useRef(props.draft);
  useEffect(() => {
    draftRef.current = props.draft;
    const pending = provisionalDraft.current;
    if (!pending) return;
    if (pending.sessionId !== props.sessionId) {
      provisionalDraft.current = null;
      return;
    }
    if (dictation.state !== "idle") return;
    provisionalDraft.current = null;
    if (hasUnreferencedAttachments(props.draft, props.attachments)) props.onDraftChange(props.draft);
  }, [dictation.state, props.sessionId, props.draft, props.attachments, props.onDraftChange]);

  const [escapeArmed, setEscapeArmed] = useState(false);
  const escapeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const disarmEscape = useCallback(() => {
    if (escapeTimerRef.current) {
      clearTimeout(escapeTimerRef.current);
      escapeTimerRef.current = null;
    }
    setEscapeArmed(false);
  }, []);

  useEffect(() => {
    if (!props.busy) disarmEscape();
  }, [props.busy, disarmEscape]);

  useEffect(() => {
    if (props.steering && props.modelPickerOpen) {
      props.onModelPickerOpenChange(false);
    }
  }, [props.modelPickerOpen, props.onModelPickerOpenChange, props.steering]);

  const handleRefreshOrganizationModels = useCallback(async () => {
    if (!props.onRefreshOrganizationModels || refreshingOrganizationModels) return;

    setRefreshingOrganizationModels(true);
    try {
      await props.onRefreshOrganizationModels();
    } catch {
      toast.error(t("models.refresh_organization_models_failed"));
    } finally {
      setRefreshingOrganizationModels(false);
    }
  }, [props.onRefreshOrganizationModels, refreshingOrganizationModels]);

  const historyPosRef = useRef<number | null>(null);
  const historyExpectedRef = useRef<string | null>(null);
  const historyStashRef = useRef("");

  useEffect(() => {
    if (historyPosRef.current === null) return;
    if (props.draft !== historyExpectedRef.current) {
      historyPosRef.current = null;
      historyExpectedRef.current = null;
    }
  }, [props.draft]);

  useEffect(() => () => {
    if (escapeTimerRef.current) clearTimeout(escapeTimerRef.current);
  }, []);

  const moduleDisabled = Boolean(props.disabled || props.stopping || props.submissionPreparing || props.editing || props.answeringQuestion
    || props.questionPlaceholder || dictation.active || dictation.holdActive);
  const moduleAvailability = useRef({ disabled: moduleDisabled, catalogUnavailable });
  moduleAvailability.current = { disabled: moduleDisabled, catalogUnavailable };

  const handleEditorSubmit = useCallback(async (options: { queue: boolean }, module?: ComposerModuleSubmission) => {
    const before = latestProps.current;
    if (module) {
      if (!module.current() || submissionPending.current || pendingSkill.current) throw new Error("This chat isn’t ready to send.");
      if ((before.draft && before.draft !== module.text) || before.attachments.length || before.pastedText.length) {
        throw new Error("Send or clear your current draft before sending this message.");
      }
      if (!isPlainModuleMessage(module.text, before.mentions)) {
        throw new Error("This action can only send a plain message.");
      }
    }
    const firstSubmit = Boolean((module?.text ?? before.draft).trim() || before.attachments.length);
    if (firstSubmit) attemptFirstSubmit();
    if (!module && dictation.holdActive) return;
    const current = module ? before : await prepareSubmission();
    if (!current) return;
    const action = resolveComposerSubmit({
      hasContent: (module?.text ?? current.draft).trim().length > 0 || current.attachments.length > 0,
      disabled: current.disabled,
      busy: current.busy && !current.childConversation,
      editing: Boolean(current.editing),
      stopping: Boolean(current.stopping),
      submissionPreparing: current.submissionPreparing,
      modifier: options.queue,
      followUpDefault: current.followUpDefault,
      persistentActive: current.persistentActive,
      answeringQuestion: current.answeringQuestion,
    });
    if (module) {
      if (persistent || action !== "send") throw new Error("This chat isn’t ready to send.");
      submissionPending.current = true;
      try {
        if (module.text !== current.draft) flushSync(() => current.onDraftChange(module.text));
        const staged = latestProps.current;
        if (!module.current() || staged.draft !== module.text || staged.attachments.length || staged.pastedText.length
          || !isPlainModuleMessage(module.text, staged.mentions)) throw new Error("This chat isn’t ready to send.");
        await staged.onSend();
      } finally {
        submissionPending.current = false;
      }
      return;
    }
    if (catalogUnavailable && !current.answeringQuestion && (action === "send" || action === "queue" || action === "steer")) {
      if (firstSubmit) blockFirstSubmit("model", "model_unavailable");
      toast.error(catalog.cloudCatalogMessage || "Couldn’t load models. Try again.");
      return;
    }
    if (persistent && action) {
      if (action !== "send" || !canChoosePersistent || !current.onPersistentSend || current.busy || !currentPersistentTurn(persistent, current.selectedModel)) {
        toast.error(persistentUnavailable);
        return;
      }
      if (current.draft.trimStart().startsWith("/")) {
        toast.error("This option applies to chat messages. Remove the command or choose another effort.");
        return;
      }
      setEffort(undefined);
      await current.onPersistentSend(persistent);
      return;
    }
    if (action === "send") void current.onSend();
    else if (action === "steer") void current.onSteer();
    else if (action === "queue") void current.onQueue();
    else if (firstSubmit) blockFirstSubmit(...firstSubmitBlock(current.disabled ? current.disabledReasons : current.preparingReasons));
  }, [catalog, catalogUnavailable, persistent, canChoosePersistent, dictation, props.childConversation, props.busy, props.disabled, props.editing, props.draft, props.attachments, props.onSend, props.onSteer, props.onQueue, props.submissionPreparing, props.stopping]);

  const showStop = props.busy && !props.editing;

  const slashCommandQuery = inlineSuggestions || pastedSlash ? null : getSlashCommandQuery(props.draft);
  const slashOpenNext = slashCommandQuery !== null;
  const slashQuery = slashCommandQuery ?? "";
  const mentionOpenNext = activeMentionQuery !== null;
  const legacyMentionQuery = activeMentionQuery ?? "";
  const mentionIsLatest = inlineMention !== null && (!activeSlashTrigger || inlineMention.offset > activeSlashTrigger.offset);
  const mentionTrigger = inlineSuggestions && mentionIsLatest && inlineMention.offset !== mentionDismissedAt ? inlineMention : null;
  const computers = props.computerMentions?.computers;
  const selectedComputerId = props.computerMentions?.selectedId ?? null;
  const legacyComputerMentionTrigger = !inlineSuggestions && computers?.length && inlineMention
    && inlineMention.offset !== mentionDismissedAt && !isSingleWordMentionQuery(inlineMention.query)
    ? inlineMention : null;
  const mentionQuery = inlineSuggestions ? mentionTrigger?.query ?? "" : legacyMentionQuery;
  const mentionSearchActive = inlineSuggestions ? mentionTrigger !== null && isSingleWordMentionQuery(mentionQuery) : mentionOpen;
  const handleInlineMentionChange = useCallback((next: MentionTrigger | null) => {
    const previous = inlineMentionRef.current;
    if (previous?.query === next?.query && previous?.offset === next?.offset) return;
    inlineMentionRef.current = next;
    setInlineMention(next);
    setMentionDismissedAt((offset) => offset === next?.offset ? offset : null);
    if (next) setMenuIndex(0);
  }, []);
  const dismissMentionMenu = () => {
    if (inlineSuggestions || legacyComputerMentionTrigger) setMentionDismissedAt(inlineMention?.offset ?? null);
    if (!inlineSuggestions) setMentionOpen(false);
  };
  const nonDefaultAgents = useMemo(() => agents.filter(isNonDefaultAgent), [agents]);
  const showAgentPicker = !props.registeredSession && props.selectedAgent !== null;

  useEffect(() => {
    setSlashOpen(slashOpenNext);
    setMenuIndex(0);
  }, [slashOpenNext, slashQuery]);

  const handleSlashTriggerChange = useCallback((next: SlashTrigger | null) => {
    const previous = slashTriggerRef.current;
    if (previous?.query === next?.query && previous?.offset === next?.offset) return;
    slashTriggerRef.current = next;
    setMenuIndex(0);
    setActiveSlashTrigger(next);
    setSlashDismissedAt((offset) => offset === next?.offset ? offset : null);
  }, []);
  const slashTrigger = inlineSuggestions && !pastedSlash && !mentionIsLatest && activeSlashTrigger?.offset !== slashDismissedAt ? activeSlashTrigger : null;
  const slashActive = inlineSuggestions ? slashTrigger !== null : legacySlashOpen;
  const dismissSlashMenu = () => {
    if (inlineSuggestions) setSlashDismissedAt(activeSlashTrigger?.offset ?? null);
    else setSlashOpen(false);
  };

  useEffect(() => {
    setMentionOpen(mentionOpenNext);
    setMenuIndex(0);
  }, [mentionOpenNext, legacyMentionQuery]);

  const handleSessionTriggerChange = useCallback((next: { query: string; offset: number } | null) => {
    setActiveSessionTrigger((current) => (
      current?.query === next?.query && current?.offset === next?.offset ? current : next
    ));
  }, []);
  const sessionTriggerActive = !inlineSuggestions && sessionReferencesEnabled && activeSessionTrigger !== null;
  const sessionQuery = activeSessionTrigger?.query ?? "";
  useEffect(() => {
    if (!sessionTriggerActive) setSessionMenuDismissedAt(null);
  }, [sessionTriggerActive]);
  const sessionMenuOpen = sessionTriggerActive && activeSessionTrigger.offset !== sessionMenuDismissedAt;
  const dismissSessionMenu = () => setSessionMenuDismissedAt(activeSessionTrigger?.offset ?? null);
  useEffect(() => {
    if (sessionMenuOpen) setMenuIndex(0);
  }, [sessionMenuOpen, sessionQuery]);

  useEffect(() => {
    if (!agentMenuOpen && !toolMenuOpen) return;
    void props.listAgents().then(setAgents).catch(() => setAgents([]));
  }, [agentMenuOpen, toolMenuOpen, props.listAgents]);

  useEffect(() => {
    if (!showAgentPicker) setAgentMenuOpen(false);
  }, [showAgentPicker]);

  useEffect(() => {
    let cancelled = false;
    void props.listAgents().then((next) => {
      if (!cancelled) setAgents(next);
    }).catch(() => {
      if (!cancelled) setAgents([]);
    });
    return () => {
      cancelled = true;
    };
  }, [props.listAgents]);

  useEffect(() => {
    setSkills(props.skills ?? []);
  }, [props.skills]);

  useEffect(() => {
    setImportedPlugins(props.importedPlugins ?? []);
  }, [props.importedPlugins]);

  useEffect(() => {
    listCommandsRef.current = props.listCommands;
  }, [props.listCommands]);

  useEffect(() => {
    listSkillsRef.current = props.listSkills;
  }, [props.listSkills]);

  useEffect(() => {
    listImportedPluginsRef.current = props.listImportedPlugins;
  }, [props.listImportedPlugins]);

  useEffect(() => {
    listMcpRef.current = props.listMcp;
  }, [props.listMcp]);

  useEffect(() => {
    commandsLoadVersionRef.current += 1;
    commandsCacheRef.current = null;
    commandsRequestRef.current = null;
  }, [props.listCommands]);

  const loadCommands = useCallback(() => {
    if (commandsCacheRef.current !== null) {
      return Promise.resolve(commandsCacheRef.current);
    }
    if (commandsRequestRef.current) {
      return commandsRequestRef.current;
    }
    const version = commandsLoadVersionRef.current;
    const request = listCommandsRef.current().then((next) => {
      if (commandsLoadVersionRef.current === version) {
        commandsCacheRef.current = next;
      }
      return next;
    }).finally(() => {
      if (commandsLoadVersionRef.current === version) {
        commandsRequestRef.current = null;
      }
    });
    commandsRequestRef.current = request;
    return request;
  }, []);

  const loadSkills = useCallback(() => {
    if (skillsRequestRef.current) return skillsRequestRef.current;
    const listSkills = listSkillsRef.current;
    if (!listSkills) return Promise.resolve([]);
    const request = listSkills().finally(() => {
      if (skillsRequestRef.current === request) skillsRequestRef.current = null;
    });
    skillsRequestRef.current = request;
    return request;
  }, []);

  const handleEditorChange = (value: string, pastedAtStart: boolean) => {
    if (value.trim()) startFirstTask("typed");
    dictation.edit(value);
    if (!pastedAtStart && !pendingSkill.current) return;
    const name = parseSlashCommandInvocation(value)?.name;
    if (!pastedAtStart && name === pastedSlash) return;
    pendingSkill.current = null;
    setPastedSlash(pastedAtStart && name ? name : null);
    if (!pastedAtStart || !name) return;

    const lookup = loadCommands().then(async (commands) => {
      if (commands.some((item) => item.name === name && item.source !== "skill")) return null;
      const skills = await props.listSkills?.({ waitForConnect: true }) ?? props.skills ?? [];
      return pastedSkillToken(name, commands, skills);
    }).catch(() => null);
    const pending = lookup.then((token) => {
      if (pendingSkill.current !== pending || !rootRef.current) return null;
      const latest = latestProps.current;
      pendingSkill.current = null;
      setPastedSlash(null);
      if (latest.sessionId !== props.sessionId || latest.draftScopeKey !== props.draftScopeKey ||
          latest.cloudModelCatalog !== props.cloudModelCatalog || parseSlashCommandInvocation(latest.draft)?.name !== name) return null;
      if (token) {
        const slash = `/${name}`;
        const draft = latest.draft.replace(slash, () => latest.draft.trimStart() === slash ? `${token} ` : token);
        flushSync(() => latest.onDraftChange(draft));
      }
      return latest.draft;
    });
    pendingSkill.current = pending;
  };

  useEffect(() => {
    if (!toolMenuOpen) return;
    toolMenuLoadRef.current = {
      openId: toolMenuLoadRef.current.openId + 1,
      commands: false,
      skills: false,
      plugins: false,
      mcps: false,
    };
    setCommandsLoaded(false);
    setSkillsLoaded(Boolean(props.skills?.length));
    setPluginsLoaded(Boolean(props.importedPlugins?.length));
    setMcpLoaded(Boolean(props.mcpServers?.length));
  }, [toolMenuOpen]);

  useEffect(() => {
    if (!slashActive && !toolMenuOpen) return;
    const openId = toolMenuLoadRef.current.openId;
    if (toolMenuOpen && toolMenuLoadRef.current.commands) return;
    if (toolMenuOpen) toolMenuLoadRef.current.commands = true;
    let cancelled = false;
    const cached = commandsCacheRef.current;
    if (cached !== null) {
      setCommands(cached);
      setCommandsLoading(false);
      if (toolMenuOpen && toolMenuLoadRef.current.openId === openId) setCommandsLoaded(true);
      return () => {
        cancelled = true;
      };
    }
    setCommandsLoading(true);
    void loadCommands()
      .then((next) => {
        if (!cancelled) {
          setCommands(next);
          if (toolMenuOpen && toolMenuLoadRef.current.openId === openId) setCommandsLoaded(true);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setCommands([]);
          if (toolMenuOpen && toolMenuLoadRef.current.openId === openId) setCommandsLoaded(true);
        }
      })
      .finally(() => {
        if (!cancelled) setCommandsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [slashActive, toolMenuOpen, loadCommands]);

  useEffect(() => {
    if (!mentionSearchActive) return;
    let cancelled = false;
    setMentionItems([]);
    void listExtensionItems().then((items) => { if (!cancelled) setExtensionItems(items); });
    void Promise.all([
      props.listAgents().catch(() => []),
      props.searchFiles(mentionQuery).catch(() => []),
    ]).then(([agentList, files]) => {
      if (cancelled) return;
      const recent = props.recentFiles.slice(0, 8);
      const next: MentionItem[] = [
        ...agentList.map((agent) => ({ id: `agent:${agent.name}`, kind: "agent" as const, value: agent.name, label: agentDisplayName(agent) })),
        ...recent.map((file) => ({ id: `file:${file}`, kind: "file" as const, value: file, label: file })),
        ...files.filter((file) => !recent.includes(file)).map((file) => ({ id: `file:${file}`, kind: "file" as const, value: file, label: file })),
      ];
      setMentionItems(next);
    }).catch(() => {
      if (!cancelled) setMentionItems([]);
    });
    return () => {
      cancelled = true;
    };
  }, [mentionSearchActive, mentionQuery, props.listAgents, props.recentFiles, props.searchFiles]);

  useEffect(() => {
    if (!toolMenuOpen) {
      setPlusMenuQuery("");
      setWorkspaceFileResults([]);
      return;
    }
    const query = plusMenuQuery.trim();
    if (query.length < 2) {
      setWorkspaceFileResults([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      void props.searchFiles(query)
        .then((files) => {
          if (!cancelled) setWorkspaceFileResults(files);
        })
        .catch(() => {
          if (!cancelled) setWorkspaceFileResults([]);
        });
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [plusMenuQuery, props.searchFiles, toolMenuOpen]);

  useEffect(() => {
    if (!toolMenuOpen) return;
    const openId = toolMenuLoadRef.current.openId;
    const listImportedPlugins = listImportedPluginsRef.current;
    if (listImportedPlugins && !toolMenuLoadRef.current.plugins) {
      let cancelled = false;
      toolMenuLoadRef.current.plugins = true;
      setPluginsLoading(true);
      void listImportedPlugins()
        .then((next) => {
          if (!cancelled && toolMenuLoadRef.current.openId === openId) {
            setImportedPlugins(next);
            setPluginsLoaded(true);
          }
        })
        .catch(() => {
          if (!cancelled && toolMenuLoadRef.current.openId === openId) {
            setImportedPlugins([]);
            setPluginsLoaded(true);
          }
        })
        .finally(() => {
          if (!cancelled && toolMenuLoadRef.current.openId === openId) setPluginsLoading(false);
        });
      return () => {
        cancelled = true;
      };
    }
    return undefined;
  }, [toolMenuOpen]);

  useEffect(() => {
    if (!toolMenuOpen) return;
    const openId = toolMenuLoadRef.current.openId;
    const listMcp = listMcpRef.current;
    if (listMcp && !toolMenuLoadRef.current.mcps) {
      let cancelled = false;
      toolMenuLoadRef.current.mcps = true;
      setMcpLoading(true);
      void listMcp()
        .then(() => {
          if (!cancelled && toolMenuLoadRef.current.openId === openId) setMcpLoaded(true);
        })
        .catch(() => {
          if (!cancelled && toolMenuLoadRef.current.openId === openId) setMcpLoaded(true);
        })
        .finally(() => {
          if (!cancelled && toolMenuLoadRef.current.openId === openId) setMcpLoading(false);
        });
      return () => {
        cancelled = true;
      };
    }
    if (!listMcp) setMcpLoaded(true);
    return undefined;
  }, [toolMenuOpen]);

  useEffect(() => {
    if (!toolMenuOpen) return;
    void orgMcp.refresh();
  }, [orgMcp.refresh, toolMenuOpen]);

  const connectingId = orgMcp.connectingId;
  const connectingIdRef = useRef(connectingId);
  useEffect(() => {
    const previous = connectingIdRef.current;
    connectingIdRef.current = connectingId;
    if (!previous || connectingId) return;
    void listMcpRef.current?.();
    void loadSessionConnectCapabilities();
  }, [connectingId]);

  useEffect(() => {
    if (!toolMenuOpen || !orgMcp.error) return;
    toast.warning(orgMcp.error);
  }, [orgMcp.error, toolMenuOpen]);

  useEffect(() => {
    if (!slashActive && !toolMenuOpen) return;
    const openId = toolMenuLoadRef.current.openId;
    if (!toolMenuOpen || !toolMenuLoadRef.current.skills) {
      let cancelled = false;
      if (toolMenuOpen) toolMenuLoadRef.current.skills = true;
      setSkillsLoading(true);
      void loadSkills()
        .then((next) => {
          if (!cancelled && (!toolMenuOpen || toolMenuLoadRef.current.openId === openId)) {
            setSkills(next);
            setSkillsLoaded(true);
          }
        })
        .catch(() => {
          if (!cancelled && (!toolMenuOpen || toolMenuLoadRef.current.openId === openId)) {
            setSkills([]);
            setSkillsLoaded(true);
          }
        })
        .finally(() => {
          if (!cancelled && (!toolMenuOpen || toolMenuLoadRef.current.openId === openId)) setSkillsLoading(false);
        });
      return () => {
        cancelled = true;
        if (toolMenuOpen && toolMenuLoadRef.current.openId === openId) {
          toolMenuLoadRef.current.skills = false;
        }
      };
    }
    return undefined;
  }, [loadSkills, slashActive, toolMenuOpen]);

  const slashItems = useMemo<ComposerSlashCommandOption[]>(
    () => [...commands, ...connectSkillSlashCommandOptions(skills)],
    [commands, skills],
  );
  const slashFiltered = useMemo(() => {
    if (inlineSuggestions) return slashTrigger ? filterSlashCommands(slashItems, slashTrigger) : [];
    if (!legacySlashOpen) return [];
    if (!slashQuery) return slashItems.slice(0, 8);
    return fuzzysort.go(slashQuery, slashItems, { keys: ["name", "description"], limit: 8 }).map((entry) => entry.obj);
  }, [inlineSuggestions, slashItems, legacySlashOpen, slashQuery, slashTrigger]);
  const computerRows = useMemo(() => {
    if (!computers?.length) return [];
    const { recent, inactive } = computerPickerRows({ computers, selectedId: selectedComputerId, now: Date.now(), lockedReason: null });
    return [...recent, ...inactive];
  }, [computers, selectedComputerId]);
  const mentionFiltered = useMemo<MentionSuggestion[]>(() => {
    if (inlineSuggestions) {
      if (!mentionTrigger) return [];
      return inlineMentionSuggestions(
        mentionItems, sessionReferences?.candidates() ?? [], mentionTrigger.query,
        props.sessionId, personalAgentMentions, sessionAgents, computerRows, extensionItems,
      );
    }
    if (legacyComputerMentionTrigger) return computerMentionSuggestions(computerRows, legacyComputerMentionTrigger.query);
    if (!mentionOpen) return [];
    return [
      ...filterPersonalAgentCandidates(personalAgentMentions, mentionQuery, 4)
        .map((agent): MentionSuggestion => ({ id: `personal-agent:${agent.id}`, kind: "personal-agent", agent })),
      ...computerMentionSuggestions(computerRows, mentionQuery),
      ...extensionItemSuggestions(extensionItems, mentionQuery),
      ...filterMentionItems(mentionItems, mentionQuery),
    ];
  }, [inlineSuggestions, mentionTrigger, mentionItems, sessionReferences, props.sessionId, personalAgentMentions, sessionAgents, mentionOpen, mentionQuery, computerRows, extensionItems, legacyComputerMentionTrigger]);
  const sessionFiltered = useMemo(() => {
    if (!sessionMenuOpen || !sessionReferences) return [];
    return filterSessionReferenceCandidates(sessionReferences.candidates(), sessionQuery, { excludeSessionId: props.sessionId });
  }, [props.sessionId, sessionMenuOpen, sessionQuery, sessionReferences]);
  const pastedTextTokens = useMemo(
    () => props.pastedText.map((item) => ({ label: item.label, lines: item.lines, text: item.text })),
    [props.pastedText],
  );
  const attachmentTokens = useMemo<ComposerAttachmentToken[]>(
    () => props.attachments.map((attachment) => ({
      id: attachment.id,
      name: attachment.name,
      kind: isImageAttachment(attachment) ? "image" : "file",
      previewUrl: attachment.previewUrl,
      mime: attachment.mimeType,
      bytes: attachment.size,
      path: attachment.path,
    })),
    [props.attachments],
  );

  const handleExpandPastedText = useCallback((label: string) => {
    const target = props.pastedText.find((item) => item.label === label);
    if (!target) return;
    props.onExpandPastedText(target.id);
  }, [props.onExpandPastedText, props.pastedText]);

  const [expandedAttachmentId, setExpandedAttachmentId] = useState<string | null>(null);
  const expandedAttachment = props.attachments.find((attachment) => attachment.id === expandedAttachmentId);

  const slashMenuOpen = inlineSuggestions ? slashFiltered.length > 0 : legacySlashOpen;
  const mentionMenuOpen = inlineSuggestions || legacyComputerMentionTrigger ? mentionFiltered.length > 0 : mentionOpen;
  const activeMenu = slashMenuOpen ? "slash" : mentionMenuOpen ? "mention" : sessionMenuOpen ? "session" : null;
  const activeItems: readonly unknown[] = activeMenu === "slash"
    ? slashFiltered
    : activeMenu === "mention" ? mentionFiltered : activeMenu === "session" ? sessionFiltered : [];
  const toolCommandItems = commands.filter(isLibraryCommand);
  const toolSkillItems = commands.filter((command) => command.source === "skill");
  const localCommandSkillNames = new Set(toolSkillItems.map((command) => command.name));
  const skillMenuItems: SkillCard[] = [
    ...toolSkillItems.map((command) => ({
      name: command.name,
      path: `command://${command.id}`,
      description: command.description,
      origin: "local" as const,
    })),
    ...skills.filter((skill) =>
      skill.origin === "openwork-connect" || !localCommandSkillNames.has(skill.name)
    ),
  ];
  const connectionInventory = useMemo(
    () => mergeComposerConnectionInventory({
      mcpServers: props.mcpServers ?? [],
      mcpStatuses: props.mcpStatuses,
      orgConnections: props.cloudConnectorFilter ? orgMcp.connections.filter(props.cloudConnectorFilter) : orgMcp.connections,
    }),
    [orgMcp.connections, props.cloudConnectorFilter, props.mcpServers, props.mcpStatuses],
  );
  const plusMenuConnectors = useMemo<PlusMenuConnector[]>(
    () => connectionInventory.servers.map((server) => {
      const status = mcpEntryStatus(server, connectionInventory.statuses);
      const connection = orgMcp.connections.find((entry) => entry.id === server.orgMcpConnectionId);
      const signIn = composerConnectionSignIn({ server, status, connection });
      const url = server.config.type === "remote" ? server.config.url : undefined;
      return {
        key: server.id ?? server.name,
        name: server.name,
        serviceUrl: url,
        signIn,
        connecting: Boolean(signIn && orgMcp.connectingId === signIn.connectionId),
        note: signIn ? null : plusMenuConnectorNote(status),
      };
    }),
    [connectionInventory, orgMcp.connectingId, orgMcp.connections],
  );
  const plusMenuAgents = useMemo<PlusMenuAgent[]>(
    () => [
      ...(props.cloudModelCatalog ? [] : [{ name: null, label: t("composer.default_agent"), selected: props.selectedAgent === null }]),
      ...nonDefaultAgents.map((agent) => ({
        name: agent.name,
        label: agentDisplayName(agent),
        description: agent.description,
        selected: props.selectedAgent === agent.name,
      })),
    ],
    [nonDefaultAgents, props.selectedAgent, props.cloudModelCatalog],
  );
  const plusMenuFiles = useMemo(
    () => [...new Set([...props.recentFiles, ...workspaceFileResults])],
    [props.recentFiles, workspaceFileResults],
  );
  const canSend = props.draft.trim().length > 0 || props.attachments.length > 0;
  const canSubmitVoice = dictation.localRecording && dictation.state !== "starting";
  const sendPreparing = Boolean(props.submissionPreparing) || dictationSubmitting;
  const sendUnavailable = (!canSend && !canSubmitVoice) || sendPreparing || (dictation.localRecording && dictation.state === "starting");
  const initialDraft = useRef(canSend);
  const disabledSubmitBlock = firstSubmitBlock(props.disabledReasons);
  const diagnosticsRef = useRef<ConnectionDiagnosticSource | null>(null);
  useEffect(() => {
    const diagnostics = connectionDiagnosticHistory.createSource();
    diagnosticsRef.current = diagnostics;
    return () => {
      diagnostics.dispose();
      diagnosticsRef.current = null;
    };
  }, [props.sessionId, props.draftScopeKey]);
  useEffect(() => {
    if (props.firstTaskStarter !== undefined) {
      const editable = rootRef.current?.querySelector('[data-composer-editor][contenteditable="true"]') != null;
      const modelState = catalogUnavailable || props.modelUnavailable ? "unavailable"
        : props.modelSelectionPending || props.openWorkModelsSyncing ? "pending" : "ready";
      observeFirstComposer(editable, modelState, props.firstTaskStarter);
      if (initialDraft.current) startFirstTask(props.attachments.length ? "attachment" : "typed", true);
      const blocked = props.disabled ? disabledSubmitBlock : sendUnavailable && !showStop ? firstSubmitBlock(props.preparingReasons) : null;
      if (canSend && blocked) observeFirstSubmitDisabled(...blocked);
      else observeFirstSubmitDisabled(null);
    }
    diagnosticsRef.current?.blockers(composerDiagnosticBlockers({
      disabled: props.disabled,
      disabledReasons: props.disabledReasons,
      busy: props.busy,
      stopping: props.stopping,
      canSend,
      submissionPreparing: props.submissionPreparing,
      preparingReasons: props.preparingReasons,
    }));
  });

  useEffect(() => {
    if (!activeItems.length) {
      setMenuIndex(0);
      return;
    }
    setMenuIndex((current) => Math.max(0, Math.min(current, activeItems.length - 1)));
  }, [activeItems.length]);

  useEffect(() => {
    menuItemRefs.current.length = activeItems.length;
    const target = menuItemRefs.current[menuIndex];
    target?.scrollIntoView({ block: "nearest" });
  }, [menuIndex, activeItems.length]);

  const applyCommandSelection = (command: ComposerSlashCommandOption, options?: { replaceSkillDraft?: boolean }) => {
    if (command.skill) {
      applySkillSelection(command.skill, options);
      return;
    }
    if (command.source === "skill") {
      applySkillSelection(command.name, options);
      return;
    }
    props.onDraftChange(`/${command.name} `);
    setSlashOpen(false);
    setToolMenuOpen(false);
  };

  const applySlashSelection = (command: ComposerSlashCommandOption) => {
    if (!inlineSuggestions) {
      applyCommandSelection(command, { replaceSkillDraft: true });
      return true;
    }
    if (!slashTrigger) return false;
    const editor = editorRef.current;
    const skill = command.skill;
    let applied: boolean | undefined;
    if (skill?.origin === "openwork-connect") {
      const slug = skillSlashCommandName(skill);
      applied = editor?.replaceSlashAtSelection(slashTrigger, {
        kind: "skill", name: slug, token: connectSkillDraft(skill),
      });
    } else {
      applied = editor?.replaceSlashAtSelection(slashTrigger, {
        kind: command.source === "skill" ? "skill" : "command",
        name: skill?.name ?? command.name,
      });
    }
    if (!applied) return false;
    setToolMenuOpen(false);
    return true;
  };

  const applySkillSelection = (input: string | SkillCard, options?: { replaceSkillDraft?: boolean }) => {
    const skill = typeof input === "string"
      ? { name: input, path: "", origin: "local" as const }
      : input;
    if (skill.origin === "openwork-connect") {
      const slug = skillSlashCommandName(skill);
      const token = connectSkillDraft(skill);
      if (options?.replaceSkillDraft) {
        props.onDraftChange(`${token} `);
      } else {
        const editor = editorRef.current;
        if (editor) {
          editor.insertSkillAtSelection(slug, token);
        } else {
          const separator = props.draft.length > 0 && !/\s$/.test(props.draft) ? " " : "";
          props.onDraftChange(`${props.draft}${separator}${token} `);
        }
      }
      setSlashOpen(false);
      setToolMenuOpen(false);
      return;
    }
    const name = skill.name;
    if (options?.replaceSkillDraft) {
      props.onDraftChange(`[skill ${name}] `);
    } else {
      const editor = editorRef.current;
      if (editor) {
        editor.insertSkillAtSelection(name);
      } else {
        const separator = props.draft.length > 0 && !/\s$/.test(props.draft) ? " " : "";
        props.onDraftChange(`${props.draft}${separator}[skill ${name}] `);
      }
    }
    setSlashOpen(false);
    setToolMenuOpen(false);
  };

  const applyPluginFileSelection = (file: CloudImportedPluginFile) => {
    if (file.skillOrigin === "openwork-connect") {
      applySkillSelection({
        name: file.skillName ?? file.title,
        trigger: file.skillTrigger,
        path: file.path,
        origin: "openwork-connect",
        marketplaceName: file.marketplaceName,
        pluginName: file.pluginName,
        connectCapabilityName: file.connectCapabilityName,
      });
      return;
    }
    if (file.objectType === "command") {
      applyCommandSelection({
        id: `plugin:${file.configObjectId}`,
        name: slugifyLibraryItemName(file.title, "command"),
        source: "command",
      });
      return;
    }
    if (file.objectType === "agent") {
      const agent = agents.find(entry => entry.name === (file.agentId ?? file.title));
      if (agent) applyAgentSelection(agent.name);
      else toast.warning(t("composer.plugin_agent_unavailable"));
      return;
    }
    if (file.objectType === "mcp") return;
    const commandName = pluginSlashCommandName(file);
    if (commandName) {
      if (file.objectType === "skill") applySkillSelection(commandName);
      else applyCommandSelection({
        id: `plugin:${file.configObjectId}`,
        name: commandName,
        source: "command",
      });
      return;
    }
    props.onInsertMention("file", file.path);
    setToolMenuOpen(false);
  };

  const applyAgentSelection = (name: string | null) => {
    props.onSelectAgent(name);
    setAgentMenuOpen(false);
    setToolMenuOpen(false);
  };


  const openFilePicker = () => {
    if (!props.attachmentsEnabled) {
      toast.warning(props.attachmentsDisabledReason ?? t("composer.attachments_unavailable"));
      return;
    }
    fileInputRef.current?.click();
  };

  const openFolderPicker = () => {
    if (!props.attachmentsEnabled) {
      toast.warning(props.attachmentsDisabledReason ?? t("composer.attachments_unavailable"));
      return;
    }
    folderInputRef.current?.click();
  };

  const attachFolder = (source: FolderSource) => {
    if (!props.attachmentsEnabled) {
      toast.warning(props.attachmentsDisabledReason ?? t("composer.attachments_unavailable"));
      return;
    }
    if (props.onAttachFolder) {
      startFirstTask("attachment");
      props.onAttachFolder(source);
    }
  };

  const applyConnectorSelection = (name: string) => {
    const editor = editorRef.current;
    if (editor) {
      editor.insertConnectorAtSelection(name);
    } else {
      const separator = props.draft.length > 0 && !/\s$/.test(props.draft) ? " " : "";
      props.onDraftChange(`${props.draft}${separator}${encodeConnectorToken(name)} `);
    }
    setToolMenuOpen(false);
  };

  const applyFileSelection = (path: string) => {
    const draft = editorRef.current?.insertFileMentionAtSelection(path);
    props.onInsertMention("file", path, draft);
    setToolMenuOpen(false);
  };

  const handlePlusMenuPick = (item: ComposerPlusMenuPick) => {
    switch (item.kind) {
      case "skill":
        applySkillSelection(item.skill);
        return;
      case "connector":
        applyConnectorSelection(item.connector.name);
        return;
      case "plugin-file":
        applyPluginFileSelection(item.file);
        return;
      case "agent":
        applyAgentSelection(item.agent.name);
        return;
      case "command":
        applyCommandSelection(item.command);
        return;
      case "file":
        applyFileSelection(item.path);
        return;
    }
  };

  const handlePlusMenuManage = (section: PlusMenuSection) => {
    const target = section === "connectors" ? "connections" : section === "agents-commands" ? "commands" : section;
    props.onOpenSettingsSection?.(composerConfigureSectionForMenu(target));
  };

  const applyMentionSelection = (item: MentionItem) => {
    const draft = editorRef.current?.insertMentionAtSelection(item.kind, item.value, inlineSuggestions);
    if (draft == null) return false;
    props.onInsertMention(item.kind, item.value, draft);
    setMentionOpen(false);
    return true;
  };

  const applySessionReferenceSelection = (candidate: SessionReferenceCandidate) => {
    const draft = editorRef.current?.insertSessionReferenceAtSelection({
      workspaceId: candidate.workspaceId,
      sessionId: candidate.sessionId,
      title: candidate.title,
    }, inlineSuggestions);
    if (draft == null) return false;
    props.onDraftChange(draft);
    setActiveSessionTrigger(null);
    return true;
  };

  const applyPersonalAgentSelection = (agent: PersonalAgentMentionCandidate) => {
    const draft = editorRef.current?.insertPersonalAgentAtSelection({
      agentId: agent.id,
      name: agent.name,
    }, inlineSuggestions);
    if (draft == null) return false;
    props.onDraftChange(draft);
    setMentionOpen(false);
    return true;
  };

  const applyExtensionItemSelection = (item: ExtensionItem) => {
    const draft = editorRef.current?.insertExtensionItemAtSelection(item, inlineSuggestions);
    if (draft == null) return false;
    props.onDraftChange(draft);
    setMentionOpen(false);
    return true;
  };

  const applyComputerSelection = (item: ComputerMentionSuggestion) => {
    const editor = editorRef.current;
    const target = props.computerMentions;
    if (!editor || !target) return false;
    const trigger = mentionTrigger ?? legacyComputerMentionTrigger;
    let draft: string | null;
    if (trigger && !isSingleWordMentionQuery(trigger.query)) {
      const caret = editor.draftOffsetAtSelection();
      if (caret === null) return false;
      const match = inlineMentionAtCaret(props.draft, caret);
      if (match?.offset !== trigger.offset || match.query !== trigger.query) return false;
      draft = props.draft.slice(0, match.offset) + props.draft.slice(match.end);
    } else {
      draft = editor.insertMentionAtSelection("agent", "", inlineSuggestions);
    }
    if (draft === null) return false;
    props.onDraftChange(draft);
    setMentionOpen(false);
    editor.focus();
    target.onSelect(item.row.id);
    return true;
  };

  const applyMentionSuggestion = (item: MentionSuggestion) => {
    switch (item.kind) {
      case "task": return applySessionReferenceSelection(item.candidate);
      case "personal-agent": return applyPersonalAgentSelection(item.agent);
      case "computer-target": return applyComputerSelection(item);
      case "extension-item": return applyExtensionItemSelection(item.item);
      default: return applyMentionSelection(item);
    }
  };

  const acceptActiveItem = () => {
    if (!activeItems.length) return false;
    if (activeMenu === "session") {
      const candidate = sessionFiltered[menuIndex];
      return candidate ? applySessionReferenceSelection(candidate) : false;
    }
    if (activeMenu === "slash") {
      const command = slashFiltered[menuIndex];
      if (!command) return false;
      return applySlashSelection(command);
    }
    if (activeMenu === "mention") {
      const item = mentionFiltered[menuIndex];
      if (!item) return false;
      return applyMentionSuggestion(item);
    }
    return false;
  };

  const focusRequested = useComposerStateStore((state) => (
    Boolean(props.sessionId) && state.pendingFocusSessionId === props.sessionId
  ));
  const settledDraft = useRef<string | undefined>(undefined);
  useEffect(() => {
    const draftKey = props.draftFocusKey;
    const openingDraft = draftKey !== undefined && settledDraft.current !== draftKey
      && !window.matchMedia("(pointer: coarse)").matches;
    if (!openingDraft && (!focusRequested || props.disabled)) return;
    return requestPromptFocus(() => rootRef.current?.querySelector<HTMLElement>(promptEditorSelector), {
      restoreSelection: openingDraft && draftRef.current ? () => editorRef.current?.focus("rootEnd") : undefined,
      isCurrent: () => !focusRequested || useComposerStateStore.getState().pendingFocusSessionId === props.sessionId,
      onSettled: () => {
        settledDraft.current = draftKey;
        if (focusRequested && useComposerStateStore.getState().pendingFocusSessionId === props.sessionId) {
          useComposerStateStore.setState({ pendingFocusSessionId: null });
        }
      },
    });
  }, [focusRequested, props.disabled, props.sessionId, props.draftFocusKey]);

  const runComposerAppAction = (event: Event) => {
    const target = appActionFromEvent(event);
    if (!target) return false;
    if (target.type === "skill") {
      if (props.disabled) return false;
      const editor = editorRef.current;
      if (editor) {
        editor.insertSkillAtSelection(target.name);
        return false;
      }
      const draft = draftRef.current;
      const separator = draft.length > 0 && !/\s$/.test(draft) ? " " : "";
      props.onDraftChange(`${draft}${separator}[skill ${target.name}] `);
      return true;
    }
    if (target.actionId !== "dictation.toggle" || event.defaultPrevented || !rootRef.current || !isSelectedPrompt(rootRef.current)) return false;
    const stopping = dictation.state === "listening";
    if (dictation.busy || (!stopping && (!dictation.available || props.disabled))) return false;
    event.preventDefault();
    void dictation.toggle();
    return !props.disabled;
  };
  const runComposerAppActionRef = useRef(runComposerAppAction);
  runComposerAppActionRef.current = runComposerAppAction;
  const runComposerDictationHold = (event: Event) => {
    const detail = dictationHoldFromEvent(event);
    if (!detail) return false;
    if (detail.phase === "end") {
      dictation.endHold(detail.holdId);
      return false;
    }
    if (detail.phase === "cancel") {
      dictation.cancelHold(detail.holdId);
      return false;
    }
    if (event.defaultPrevented) return false;
    const root = rootRef.current;
    if (!root || (lastFocusedComposerRoot?.isConnected && lastFocusedComposerRoot !== root)) return false;
    if (props.disabled || !dictation.managedAvailable) return false;
    const started = dictation.startHold(detail.holdId);
    if (started) event.preventDefault();
    return started;
  };
  const runComposerDictationHoldRef = useRef(runComposerDictationHold);
  runComposerDictationHoldRef.current = runComposerDictationHold;
  useEffect(() => {
    let cancelFocus: (() => void) | undefined;
    const handleFocus = () => {
      cancelFocus?.();
      const root = rootRef.current;
      if (!root || !isSelectedPrompt(root)) return;
      cancelFocus = requestPromptFocus(() => root.querySelector<HTMLElement>(promptEditorSelector), {
        isCurrent: () => isSelectedPrompt(root),
        transferBetweenPanes: true,
      });
    };
    const handleFlush = () => {
      const pending = provisionalDraft.current;
      props.onDraftChange(draftRef.current, pending && pending.sessionId === props.sessionId ? { preserveAttachments: true } : undefined);
    };
    const handleAppAction = (event: Event) => {
      const root = rootRef.current;
      if (!root || (lastFocusedComposerRoot?.isConnected && lastFocusedComposerRoot !== root)) return;
      if (runComposerAppActionRef.current(event)) handleFocus();
    };
    const handleDictationHold = (event: Event) => {
      if (runComposerDictationHoldRef.current(event)) handleFocus();
    };
    window.addEventListener(FOCUS_PROMPT_EVENT, handleFocus);
    window.addEventListener(FLUSH_PROMPT_EVENT, handleFlush);
    window.addEventListener(APP_ACTION_EVENT, handleAppAction);
    window.addEventListener(DICTATION_HOLD_EVENT, handleDictationHold);
    window.addEventListener("beforeunload", handleFlush);
    window.addEventListener("pagehide", handleFlush);
    return () => {
      cancelFocus?.();
      window.removeEventListener(FOCUS_PROMPT_EVENT, handleFocus);
      window.removeEventListener(FLUSH_PROMPT_EVENT, handleFlush);
      window.removeEventListener(APP_ACTION_EVENT, handleAppAction);
      window.removeEventListener(DICTATION_HOLD_EVENT, handleDictationHold);
      window.removeEventListener("beforeunload", handleFlush);
      window.removeEventListener("pagehide", handleFlush);
    };
  }, [props.onDraftChange, props.sessionId]);

  const followUpSuggestion = props.followUpSuggestion && !props.draft && props.attachments.length === 0 && !props.disabled
    ? props.followUpSuggestion
    : null;

  const handleKeyDownCapture: React.KeyboardEventHandler<HTMLDivElement> = (event) => {
    if ((moduleSlots.hasButtons || moduleSlots.toolbar) && isComposerModuleKeyTarget(event.target, rootRef.current)) return;
    if (activeMenu && event.key !== "Escape" && event.target instanceof Element
      && event.target.closest("[data-composer-suggestions]") && !event.target.closest('[role="listbox"]')) return;
    const imeActive =
      imeComposingRef.current ||
      (event.nativeEvent as KeyboardEvent).isComposing === true ||
      event.keyCode === 229;
    if (event.key === "Enter" && imeActive) {
      return;
    }
    if (event.key === "Enter" && dictation.holdActive) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (
      event.key === "Tab" && followUpSuggestion && !imeActive
      && !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey
      && !agentMenuOpen && !toolMenuOpen && !props.modelPickerOpen && !activeMenu
      && event.target instanceof HTMLElement && event.target.closest("[data-composer-editor]")
    ) {
      event.preventDefault();
      props.onDraftChange(followUpSuggestion);
      return;
    }
    const anyMenuOpen = agentMenuOpen || toolMenuOpen || props.modelPickerOpen || Boolean(activeMenu);
    if (event.key === "Escape" && (dictation.localRecording || dictation.holdActive) && !anyMenuOpen) {
      event.preventDefault();
      event.stopPropagation();
      dictation.cancel();
      return;
    }
    if (event.key === "Escape" && props.busy && !props.childConversation && !anyMenuOpen) {
      event.preventDefault();
      if (props.stopping) return;
      if (escapeArmed) {
        disarmEscape();
        void props.onStop();
      } else {
        setEscapeArmed(true);
        if (escapeTimerRef.current) clearTimeout(escapeTimerRef.current);
        escapeTimerRef.current = setTimeout(() => {
          setEscapeArmed(false);
          escapeTimerRef.current = null;
        }, 3000);
      }
      return;
    }
    if (agentMenuOpen) return;

    const fromComposerDom = event.target instanceof Node && Boolean(rootRef.current?.contains(event.target));
    if (toolMenuOpen && event.key === "Escape" && fromComposerDom) {
      event.preventDefault();
      setToolMenuOpen(false);
      return;
    }
    if (
      fromComposerDom
      && (event.metaKey || event.ctrlKey)
      && !event.altKey
      && !event.shiftKey
      && event.key.toLowerCase() === "u"
    ) {
      event.preventDefault();
      openFilePicker();
      return;
    }

    if (
      (event.key === "ArrowUp" || event.key === "ArrowDown") &&
      !imeActive &&
      !agentMenuOpen &&
      !toolMenuOpen &&
      (!activeMenu || !activeItems.length)
    ) {
      const history = props.inputHistory ?? [];
      const position = historyPosRef.current;
      if (event.key === "ArrowUp") {
        const startRecall = position === null && props.draft.trim() === "" && history.length > 0;
        const continueRecall = position !== null && position > 0;
        if (startRecall || continueRecall) {
          const nextPos = position === null ? history.length - 1 : position - 1;
          if (position === null) historyStashRef.current = props.draft;
          historyPosRef.current = nextPos;
          historyExpectedRef.current = history[nextPos];
          event.preventDefault();
          props.onDraftChange(history[nextPos]);
          return;
        }
      } else if (position !== null) {
        event.preventDefault();
        const nextPos = position + 1;
        if (nextPos >= history.length) {
          historyPosRef.current = null;
          historyExpectedRef.current = null;
          props.onDraftChange(historyStashRef.current);
        } else {
          historyPosRef.current = nextPos;
          historyExpectedRef.current = history[nextPos];
          props.onDraftChange(history[nextPos]);
        }
        return;
      }
    }

    if (activeMenu && event.key === "Escape") {
      event.preventDefault();
      if (activeMenu === "session") dismissSessionMenu();
      if (!inlineSuggestions || activeMenu === "slash") dismissSlashMenu();
      if (!inlineSuggestions || activeMenu === "mention") dismissMentionMenu();
      return;
    }
    if (!activeMenu || !activeItems.length) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setMenuIndex((current) => (current + 1) % activeItems.length);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setMenuIndex((current) => (current - 1 + activeItems.length) % activeItems.length);
      return;
    }
    if (event.key === "Enter" || event.key === "Tab") {
      event.preventDefault();
      event.stopPropagation();
      void acceptActiveItem();
      return;
    }
  };

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    syncAttachmentChipStatus(root, props.attachmentsUploading ? "uploading" : "ready");
  }, [props.attachmentsUploading, props.attachments]);

  const addAttachments = async (inputFiles: File[], draftOffset?: number) => {
    if (!inputFiles.length) return;
    if (!props.attachmentsEnabled) {
      toast.warning(props.attachmentsDisabledReason ?? t("composer.attachments_unavailable"));
      return;
    }

    startFirstTask("attachment");
    props.onAttachFiles(inputFiles, draftOffset);
  };

  const optionProps = (index: number, select: () => boolean, trigger: "press" | "click") => ({
    ref: (element: HTMLButtonElement | null) => { menuItemRefs.current[index] = element; },
    role: "option" as const,
    "aria-selected": index === menuIndex,
    tabIndex: -1,
    className: composerSuggestionRowClass(index === menuIndex),
    onMouseMove: () => setMenuIndex(index),
    onMouseDown: trigger === "press" ? (event: React.MouseEvent<HTMLButtonElement>) => {
      event.preventDefault();
      event.stopPropagation();
      select();
    } : undefined,
    onClick: (event: React.MouseEvent<HTMLButtonElement>) => {
      if (trigger === "click" || event.detail === 0) select();
    },
  });

  const loadingCommands = (!commandsLoaded && commandsLoading) || skillsLoading;
  const renderSlashMenu = () => (
    <ComposerSuggestionMenu quiet={inlineSuggestions} open={activeMenu === "slash"} anchor={panelRef} onDismiss={dismissSlashMenu}>
      {slashFiltered.length > 0 ? (
        <PublicPart path="composer.suggestions.slash" active={!moduleDisabled}
          value={{ label: t("composer.plus_commands"), showIcon: true, showDescription: true }}>
          {({ label, showIcon, showDescription }) => (
            <div role="listbox" aria-label={label} className="flex flex-col gap-0.5">
              {slashFiltered.map((command, index) => (
                <button type="button" key={command.id} title={command.description || undefined}
                  {...optionProps(index, () => applySlashSelection(command), "press")}>
                  {showIcon && <Terminal size={14} className="mt-0.5 shrink-0 text-gray-9" />}
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center justify-between gap-3">
                      <span className="truncate text-xs font-semibold">/{command.name}</span>
                      {command.source && command.source !== "command" ? (
                        <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide ${command.source === "skill" ? "bg-violet-3/40 text-violet-11" : "bg-cyan-3/40 text-cyan-11"}`}>
                          {command.source === "skill" ? t("composer.skill_source") : t("composer.mcps_label")}
                        </span>
                      ) : null}
                    </span>
                    {command.description ? <span className={showDescription ? "block truncate text-xs text-gray-10" : "sr-only"}>{command.description}</span> : null}
                  </span>
                </button>
              ))}
            </div>
          )}
        </PublicPart>
      ) : (
        <PublicPart path="composer.suggestions.slash.status" active={!moduleDisabled}
          value={{ loading: loadingCommands, label: loadingCommands ? t("composer.loading_commands") : t("composer.no_commands") }}>
          {({ label }) => <div role="status" className="px-3 py-2 text-xs text-gray-10">{label}</div>}
        </PublicPart>
      )}
    </ComposerSuggestionMenu>
  );

  const taskDetails = (candidate: SessionReferenceCandidate, { showIcon, showUpdated }: MentionDisplay["task"]) => {
    const owner = sessionAgents?.get(candidate.sessionId);
    return (
      <>
        {!showIcon ? null : owner ? (
          <AgentFace name={owner.name} size="sm" className="mt-0.5 size-4" />
        ) : (
          <img src={resolveExtensionIconSrc("/openwork-sidebar-mark.svg")} alt="" aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 object-contain opacity-80 dark:invert" />
        )}
        <span className="min-w-0 flex-1">
          <span className="flex items-center justify-between gap-3">
            <span className="truncate text-xs font-semibold">{candidate.title}</span>
            {showUpdated && candidate.updatedAt > 0 ? (
              <span className="shrink-0 text-[11px] text-gray-10 tabular-nums">{formatRelativeTime(candidate.updatedAt)}</span>
            ) : null}
          </span>
          <span className="flex items-center gap-2 text-xs text-gray-10">
            <span className="min-w-0 truncate">{owner ? (owner.name === candidate.title ? t("composer.agent_label") : owner.name) : candidate.workspaceTitle}</span>
            {candidate.archived ? (
              <span className="shrink-0 rounded-sm bg-gray-3 px-1 text-[11px] text-gray-11">{t("composer.session_reference_archived")}</span>
            ) : null}
          </span>
        </span>
      </>
    );
  };

  const mentionDetails = (item: MentionSuggestion, display: MentionDisplay) => {
    if (item.kind === "task") return taskDetails(item.candidate, display.task);
    if (item.kind === "personal-agent") {
      const { agent } = item;
      return (
        <>
          {display.personalAgent.showAvatar && <AgentFace name={agent.name} size="sm" className="mt-0.5 size-4" />}
          <span className="min-w-0 flex-1">
            <span className="block truncate text-xs font-semibold">{agent.name}</span>
            <span className="block truncate text-xs text-gray-10">
              {agent.paused ? t("agents.panel_admin_paused") : display.personalAgent.label}
            </span>
          </span>
        </>
      );
    }
    if (item.kind === "computer-target") {
      const { row } = item;
      return (
        <>
          {display.computer.showIcon && <ComputerKindIcon kind={row.kind} className="mt-0.5 shrink-0 text-gray-9" />}
          <span className="min-w-0 flex-1">
            <span className="flex items-baseline gap-2">
              <span className={row.group === "inactive" ? "truncate text-xs font-semibold text-gray-10" : "truncate text-xs font-semibold"}>
                {row.name}
              </span>
              {row.differentiator ? (
                <span className="max-w-1/2 shrink-0 truncate text-xs text-gray-10" title={row.differentiator}>
                  {row.differentiator}
                </span>
              ) : null}
            </span>
            <span className="block truncate text-xs text-gray-10">{row.description}</span>
          </span>
        </>
      );
    }
    if (item.kind === "extension-item") {
      return (
        <>
          {display.extensionItem.showIcon && <FileText size={14} className="mt-0.5 shrink-0 text-gray-9" />}
          <span className="min-w-0 flex-1">
            <span className="block truncate text-xs font-semibold">{item.item.name}</span>
            <span className="block truncate text-xs text-gray-10">{item.item.source}</span>
          </span>
        </>
      );
    }
    const { label, showIcon } = display[item.kind];
    const Icon = item.kind === "agent" ? Zap : FileText;
    return (
      <>
        {showIcon && <Icon size={14} className="mt-0.5 shrink-0 text-gray-9" />}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-xs font-semibold">@{item.label}</span>
          <span className="block truncate text-xs text-gray-10">{item.description || label}</span>
        </span>
      </>
    );
  };

  const renderMentionMenu = () => (
    <ComposerSuggestionMenu
      open={activeMenu === "mention" && mentionFiltered.length > 0}
      anchor={panelRef}
      quiet={inlineSuggestions}
      onDismiss={dismissMentionMenu}
    >
      <PublicPart path="composer.suggestions.mention" active={!moduleDisabled} value={{ label: t("composer.mentions_label") }}>
        {({ label }) => (
          <MentionSuggestionDisplay items={mentionFiltered} active={!moduleDisabled}>
            {display => (
              <div role="listbox" aria-label={label} className="flex flex-col gap-0.5">
                {mentionFiltered.map((item, index) => {
                  const task = item.kind === "task" ? item.candidate : undefined;
                  const agent = item.kind === "personal-agent" ? item.agent : undefined;
                  const computer = item.kind === "computer-target" ? item.row : undefined;
                  return (
                    <button type="button" key={task ? `${task.workspaceId}:${task.sessionId}` : item.id}
                      title={computer ? t("composer.computer_picker_mention", { computer: computer.name }) : task?.title ?? agent?.name ?? (item.kind === "extension-item" ? item.item.name : undefined)}
                      data-composer-mention-kind={computer ? "computer" : undefined}
                      data-computer-id={computer?.id}
                      {...optionProps(index, () => applyMentionSuggestion(item), task || agent || item.kind === "extension-item" ? "press" : "click")}>
                      {mentionDetails(item, display)}
                    </button>
                  );
                })}
              </div>
            )}
          </MentionSuggestionDisplay>
        )}
      </PublicPart>
    </ComposerSuggestionMenu>
  );

  const renderSessionMenu = () => (
    <ComposerSuggestionMenu
      open={activeMenu === "session"}
      anchor={panelRef}
      onDismiss={dismissSessionMenu}
    >
      {sessionFiltered.length > 0 ? (
        <PublicPart path="composer.suggestions.task.list" active={!moduleDisabled} value={{ label: t("composer.session_references_label") }}>
          {({ label }) => (
            <PublicPart path="composer.suggestions.task" active={!moduleDisabled} value={{ showIcon: true, showUpdated: true }}>
              {display => (
                <div role="listbox" aria-label={label} className="flex flex-col gap-0.5" data-session-reference-menu="">
                  {sessionFiltered.map((candidate, index) => (
                    <button type="button" key={`${candidate.workspaceId}:${candidate.sessionId}`} title={candidate.title}
                      {...optionProps(index, () => applySessionReferenceSelection(candidate), "press")}>
                      {taskDetails(candidate, display)}
                    </button>
                  ))}
                </div>
              )}
            </PublicPart>
          )}
        </PublicPart>
      ) : (
        <PublicPart path="composer.suggestions.task.empty" active={!moduleDisabled} value={{
          filtered: Boolean(sessionQuery.trim()),
          label: sessionQuery.trim() ? t("composer.session_references_no_match") : t("composer.session_references_empty"),
        }}>
          {({ label }) => <div role="status" className="px-3 py-2 text-xs text-gray-10">{label}</div>}
        </PublicPart>
      )}
    </ComposerSuggestionMenu>
  );

  const hasTaskPickers = Boolean(props.contextControl || props.cloudModelCatalog);
  const agentLabel = props.selectedAgent?.startsWith(PLUGIN_AGENT_PREFIX)
    ? plusMenuAgents.find(agent => agent.selected)?.label ?? t("composer.agent_label")
    : props.agentLabel;

  const moduleCurrent = () => moduleSlots.current() && !moduleAvailability.current.disabled;
  const moduleControls = {
    surface: "composer" as const,
    scope: moduleSlots.scope,
    draft: props.draft,
    disabled: moduleDisabled,
    insert: (text: string) => {
      if (!moduleCurrent() || pendingSkill.current || submissionPending.current) throw new Error("This composer is no longer available.");
      const current = latestProps.current;
      const offset = editorRef.current?.draftSelectionRange()?.end ?? current.draft.length;
      current.onDraftChange(`${current.draft.slice(0, offset)}${text}${current.draft.slice(offset)}`);
    },
    send: props.busy || catalogUnavailable || persistent ? undefined : (text: string) => handleEditorSubmit({ queue: false }, {
      text,
      current: () => moduleCurrent() && !moduleAvailability.current.catalogUnavailable && !latestProps.current.busy,
    }),
  };
  const toolbar = moduleSlots.toolbar && !moduleDisabled && !showStop && !sendPreparing && !props.busy;
  const combined = moduleSlots.voice.when === "empty" && !showStop && !props.stopping && !sendPreparing && !props.answeringQuestion;
  const controls = composerControls({
    surface: "session", combined, ready: canSend, recording: dictation.active, recovering: Boolean(dictation.error),
    toolbar, attachments: !props.registeredSession, registry: moduleSlots.registry,
    nativePrompt: props.questionPlaceholder != null || followUpSuggestion != null || props.answeringQuestion,
    nativeTone: !!(props.answeringQuestion || props.questionPlaceholder),
  });
  const view = moduleSlots.view && !props.disabled && !props.busy && !props.stopping && !props.editing
    && !props.answeringQuestion && !props.questionPlaceholder && !props.attachments.length && !props.pastedText.length
    && !catalogUnavailable && (!props.draft.trim() || isPlainModuleMessage(props.draft, props.mentions)) ? moduleSlots.view : null;

  return (
    <DevProfiler id="SessionComposer">
    <div
      ref={rootRef}
      data-composer-root=""
      onFocusCapture={() => { lastFocusedComposerRoot = rootRef.current; }}
      data-composer-menu-open={agentMenuOpen || toolMenuOpen || props.modelPickerOpen || Boolean(activeMenu) ? "true" : undefined}
      className={props.flush ? `relative ${toolMenuOpen ? "z-50" : "z-20"}` : `sticky bottom-0 shrink-0 ${toolMenuOpen ? "z-50" : "z-20"} bg-gradient-to-t from-dls-surface via-dls-surface/95 to-transparent px-4 pb-[max(0.5rem,env(safe-area-inset-bottom))] max-lg:px-3 lg:px-8 ${props.compactTopSpacing ? "pt-0" : "pt-1"}`}
      style={{ contain: "layout style" }}
      onKeyDownCapture={handleKeyDownCapture}
      onCompositionStart={() => {
        imeComposingRef.current = true;
      }}
      onCompositionEnd={() => {
        imeComposingRef.current = false;
      }}
    >
      <div className={props.flush ? "" : "max-w-[800px] mx-auto"}>
        <ComposerFrame lifted={props.flush} panelRef={panelRef} topAccessory={props.topAccessory}>
          {renderMentionMenu()}
          {renderSlashMenu()}
          {renderSessionMenu()}

          {dropzoneActive ? (
            <div className="pointer-events-none absolute inset-3 z-20 flex items-center justify-center rounded-[20px] border-2 border-dashed border-dls-accent bg-[color:color-mix(in_oklab,var(--dls-accent)_10%,transparent)]">
              <div className="rounded-2xl border border-dls-border bg-dls-surface/95 px-5 py-4 text-center backdrop-blur-sm">
                <div className="text-sm font-medium text-dls-text">{t("composer.attach_files")}</div>
                <div className="mt-1 text-xs text-dls-secondary">{t("composer.any_file_type_supported")}</div>
              </div>
            </div>
          ) : null}

          <div className={`px-4 pt-3 pb-2${props.answeringQuestion || props.questionPlaceholder ? "" : moduleSlots.toneClass}`}>
            {view ? <ComposerView view={view} editorRef={editorRef} text={props.draft} dictation={dictation}
              onChange={handleEditorChange} onSubmit={handleEditorSubmit} disabled={sendPreparing} label={t("composer.run_task")} /> : <>
            {engineCatalog && (mentionSearchActive || props.attachments.length > 0) ? (
              <div role="status" className="mb-1 text-xs text-muted-foreground">
                {mentionSearchActive
                  ? props.computerFileSearch
                    ? "Search earlier attachments and the selected computer. Computer files start with /shared/."
                    : "Search this chat for earlier attachments. Attach other files from your device."
                  : "Files are attached to this chat. The selected computer does not receive a copy."}
              </div>
            ) : null}
            <LexicalPromptEditor
              ref={editorRef}
              value={props.draft}
              mentions={props.mentions}
              pastedText={pastedTextTokens}
              attachments={attachmentTokens}
              submitDisabled={props.disabled}
              placeholder={props.questionPlaceholder ?? followUpSuggestion ?? (!props.answeringQuestion ? moduleSlots.placeholder : undefined) ?? extensionPlaceholder ?? t("composer.placeholder")}
              placeholderShortcut={followUpSuggestion ? "Tab" : undefined}
              onChange={handleEditorChange}
              onInlineMentionChange={inlineSuggestions || computers?.length ? handleInlineMentionChange : undefined}
              onMentionQueryChange={inlineSuggestions ? undefined : setActiveMentionQuery}
              onSlashQueryChange={inlineSuggestions ? handleSlashTriggerChange : undefined}
              onSessionReferenceQueryChange={!inlineSuggestions && sessionReferencesEnabled ? handleSessionTriggerChange : undefined}
              onOpenSessionReference={sessionReferences?.openReference}
              onSubmit={handleEditorSubmit}
              onDisabledSubmit={() => {
                if (!canSend) return;
                attemptFirstSubmit();
                blockFirstSubmit(...disabledSubmitBlock);
              }}
              onTextPaste={() => startFirstTask("paste")}
              onExpandPastedText={handleExpandPastedText}
              onExpandAttachment={setExpandedAttachmentId}
              onRemoveAttachment={props.onRemoveAttachment}
              pasteLinks={pasteLinks}
              onPasteText={props.onPasteText}
              onPaste={(event) => {
                const officeText = pasteLinks && isOfficeTextPaste(event.clipboardData);
                const files = Array.from(event.clipboardData?.files ?? []);
                if (files.length && !officeText) {
                  event.preventDefault();
                  void addAttachments(files, editorRef.current?.draftOffsetAtSelection() ?? undefined);
                  return;
                }

                const uriList = event.clipboardData
                  ? parseClipboardUriList(event.clipboardData)
                  : [];
                if (uriList.length && !officeText && !(pasteLinks && isHtmlTextPaste(event.clipboardData))) {
                  event.preventDefault();
                  props.onUnsupportedFileLinks(uriList);
                  return;
                }

              }}
              onDragOver={(event) => {
                if (event.dataTransfer?.files?.length) {
                  event.preventDefault();
                  if (!dropzoneActive) setDropzoneActive(true);
                }
              }}
              onDragLeave={(event) => {
                const nextTarget = event.relatedTarget;
                if (nextTarget instanceof Node && event.currentTarget.contains(nextTarget)) return;
                setDropzoneActive(false);
              }}
              onDrop={(event) => {
                const dropped = props.onAttachFolder ? readDrop(event.dataTransfer) : null;
                const files = dropped?.folders.length ? dropped.files : Array.from(event.dataTransfer?.files ?? []);
                setDropzoneActive(false);
                if (!files.length && !dropped?.folders.length) return;
                event.preventDefault();
                if (dropped && dropped.folders.length > 1) {
                  toast.warning(t("composer.one_folder_at_a_time"));
                  return;
                }
                void addAttachments(files);
                const [entry] = dropped?.folders ?? [];
                if (entry) attachFolder({ kind: "dropped", entry });
              }}
            />

            {!props.registeredSession && props.modelNotice && !props.modelUnavailable && !catalogUnavailable && (
              <PublicPart path="composer.modelNotice" value={{ label: "Change model", invoke: () => props.onModelPickerOpenChange(true) }}>
                {({ label, invoke }) => <div className="mt-2 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground" role="status">
                  <span>{props.modelNotice}</span>
                  <Button variant="link" size="sm" className="h-auto p-0 text-xs" onClick={invoke}>{label}</Button>
                </div>}
              </PublicPart>
            )}
            <ModelRecoveryNote
              scope={props.modelRecoveryScope}
              sessionId={props.sessionId}
              selectedModel={props.selectedModel}
              onChange={() => props.onModelPickerOpenChange(true)}
              onSwitchBack={(model) => props.onModelChange(model, null)}
            />
            {props.busy && !props.stopping && escapeArmed ? (
              <div data-composer-stop-confirmation role="status" className="mt-2 text-[12px] font-medium text-gray-10">
                {t("composer.escape_to_stop")}
              </div>
            ) : null}
            {moduleSlots.hasButtons ? (
              <div data-composer-module-controls className="mt-2 flex flex-wrap items-center gap-1">
                {moduleSlots.rewrite && <SelectionRewrite publicId={moduleSlots.rewriteId} key={moduleSlots.scope} action={moduleSlots.rewrite} editor={editorRef} current={moduleCurrent} disabled={moduleDisabled} />}
                <ModuleControls {...moduleControls} />
              </div>
            ) : null}
            <PublicPart path="composer.toolbar" value={{ surface: "session", disabled: moduleDisabled, busy: props.busy, recording: dictation.active }}>
            <div ref={controls.attach} data-public-composer="" data-composer-toolbar className={`mt-2 grid items-center gap-x-1.5 gap-y-2 ${toolbar ? "grid-cols-[auto_minmax(0,1fr)] flex-wrap" : "grid-cols-[minmax(0,1fr)_auto]"} ${hasTaskPickers ? "@min-[430px]/composer:flex" : "@min-[560px]/composer:flex max-lg:flex"}`}>
              <div className="col-start-1 row-start-2 flex shrink-0 items-center">
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  className="hidden"
                  onChange={(event) => {
                    const files = Array.from(event.currentTarget.files ?? []);
                    if (files.length) void addAttachments(files);
                    event.currentTarget.value = "";
                  }}
                />
                {props.onAttachFolder ? (
                  <input
                    ref={(node) => {
                      folderInputRef.current = node;
                      node?.setAttribute("webkitdirectory", "");
                    }}
                    type="file"
                    multiple
                    className="hidden"
                    data-composer-folder-input=""
                    onChange={(event) => {
                      const files = Array.from(event.currentTarget.files ?? []);
                      if (files.length) attachFolder({ kind: "picked", files });
                      event.currentTarget.value = "";
                    }}
                  />
                ) : null}
                {!props.registeredSession && moduleSlots.plus === "files" && (
                  <PublicPart path="composer.attachments.direct" value={{ label: "Attach files", Icon: Paperclip, disabled: props.disabled || !props.attachmentsEnabled }}>
                    {({ label, Icon }) => (
                      <Button data-public-ui="composer.button.plus"
                        type="button" variant="ghost" size="icon" aria-label={label} title={props.attachmentsDisabledReason ?? label}
                        disabled={props.disabled} aria-disabled={!props.attachmentsEnabled} onClick={openFilePicker}>
                        <Icon size={16} aria-hidden="true" />
                      </Button>
                    )}
                  </PublicPart>
                )}
                {!props.registeredSession && !moduleSlots.plus && <ComposerPlusMenu
                  open={toolMenuOpen}
                  onOpenChange={(open) => {
                    if (open) {
                      dismissMentionMenu();
                      setMentionItems([]);
                      dismissSlashMenu();
                    }
                    setToolMenuOpen(open);
                  }}
                  loading={commandsLoading || skillsLoading || pluginsLoading || mcpLoading || (orgMcp.loading && !orgMcp.loaded)}
                  skills={skillMenuItems}
                  connectors={plusMenuConnectors}
                  plugins={importedPlugins}
                  agents={plusMenuAgents}
                  commands={toolCommandItems}
                  files={plusMenuFiles}
                  attachmentsEnabled={props.attachmentsEnabled}
                  attachmentsDisabledReason={props.attachmentsDisabledReason}
                  onAttach={openFilePicker}
                  onAttachFolder={props.onAttachFolder ? openFolderPicker : undefined}
                  onPick={handlePlusMenuPick}
                  onConnect={(connector) => {
                    if (!connector.signIn) return;
                    void orgMcp.connect(connector.signIn.connectionId, { forceFreshAuthorization: connector.signIn.reconnect });
                  }}
                  onManage={handlePlusMenuManage}
                  onQueryChange={setPlusMenuQuery}
                  returnFocus={() => rootRef.current?.querySelector<HTMLElement>("[contenteditable='true']") ?? null}
                />}
              </div>

              <div data-composer-settings className={`col-span-2 row-start-1 flex min-w-0 ${toolbar ? "grow basis-48" : "flex-1"} flex-wrap items-center gap-1 border-dls-border ${hasTaskPickers ? "@max-[430px]/composer:border-b @max-[430px]/composer:pb-2" : "@max-[560px]/composer:lg:border-b @max-[560px]/composer:lg:pb-2"}`}>
                <div className="flex min-w-0 items-center gap-1">
                  {props.runModeControl && <PublicPart path="composer.toolbar.runMode" value={{}}>{props.runModeControl}</PublicPart>}
                  <div className={showAgentPicker ? "relative min-w-0 max-w-[40%]" : "hidden"}>
                    <PublicPart path="composer.toolbar.agent" active={showAgentPicker} value={{ Icon: ChevronDown, open: agentMenuOpen }}>
                      {({ Icon }) => (
                        <DropdownMenu open={agentMenuOpen} onOpenChange={setAgentMenuOpen}>
                          <DropdownMenuTrigger
                            className="flex h-9 max-h-9 max-w-full items-center gap-1 rounded-md px-1.5 text-[12px] font-medium text-gray-10 transition-colors hover:bg-gray-3 hover:text-gray-12"
                            title={agentLabel}
                          >
                            <span className="max-w-[140px] truncate">{agentLabel}</span>
                            <Icon size={13} className="shrink-0" />
                          </DropdownMenuTrigger>
                          <DropdownMenuContent side="top" align="start" sideOffset={8} className="w-64">
                            <DropdownMenuGroup>
                              <DropdownMenuLabel>{t("composer.agent_label")}</DropdownMenuLabel>
                              {plusMenuAgents.map(({ name, label, description }) => (
                                <DropdownMenuItem key={name ?? ""} title={description} onClick={() => applyAgentSelection(name)}>
                                  <span className="min-w-0 flex-1 truncate">{label}</span>
                                  {props.selectedAgent === name ? <Check aria-hidden="true" /> : null}
                                </DropdownMenuItem>
                              ))}
                            </DropdownMenuGroup>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      )}
                    </PublicPart>
                  </div>

                  {!props.registeredSession && (
                    <PublicPart path="composer.toolbar.model" value={{ open: props.modelPickerOpen, disabled: Boolean(props.steering || props.modelSelectionPending) }}>
                      <ModelSelect
                        cloudCatalog={props.cloudModelCatalog}
                        cloudCatalogState={catalog?.cloudCatalogState}
                        cloudCatalogMessage={catalog?.cloudCatalogMessage}
                        onRetryCloudCatalog={catalog?.onRetryCloudCatalog}
                        open={props.modelPickerOpen}
                        value={props.selectedModel}
                        hideValue={props.organizationModelsEmpty}
                        onOpenChange={props.onModelPickerOpenChange}
                        onChange={(model, variant) => {
                          if (!props.steering && !props.modelSelectionPending) {
                            rememberGatewayEffort(props.sessionId);
                            setEffort(undefined);
                            props.onModelChange(model, variant);
                            if (props.modelRecoveryScope) useModelRecoveryStore.getState().clear(modelRecoveryChatKey(props.modelRecoveryScope, props.sessionId));
                          }
                        }}
                        disabled={props.steering || props.modelSelectionPending}
                        sessionId={props.sessionId}
                        openWorkModelsEntitled={props.openWorkModelsEntitled}
                        openWorkModelsSyncing={props.openWorkModelsSyncing}
                        fallbackOptions={catalog?.cloudCatalogState === "loading" ? undefined : props.modelOptions}
                        persistent={persistent}
                        onPersistentChange={canChoosePersistent || persistent ? turn => {
                          rememberGatewayEffort(props.sessionId, turn);
                          setEffort(turn && { scope: effortScope, turn });
                        } : undefined}
                        behaviorValue={props.modelVariant}
                        behaviorLabel={props.modelVariantLabel}
                        behaviorOptions={props.modelBehaviorOptions}
                        onBehaviorChange={(value) => {
                          if (!props.steering && !props.modelSelectionPending) props.onModelVariantChange(value);
                        }}
                      />
                    </PublicPart>
                  )}
                  {props.contextControl && <PublicPart path="composer.toolbar.context" value={{}}>{props.contextControl}</PublicPart>}
                </div>
                {props.sandboxModeControl && <PublicPart path="composer.toolbar.sandbox" value={{}}>{props.sandboxModeControl}</PublicPart>}
                {props.modelUnavailable && !catalogUnavailable ? props.onRefreshOrganizationModels ? (
                  <PublicPart path="composer.toolbar.refresh" active={!refreshingOrganizationModels} value={{ label: t("models.retry_organization_models"), Icon: RefreshCw, disabled: refreshingOrganizationModels }}>
                    {({ label, Icon }) => (
                      <button
                        type="button"
                        className="inline-flex h-7 min-w-0 max-w-full items-center gap-1.5 px-2 text-xs text-dls-secondary transition-colors hover:text-foreground disabled:cursor-wait disabled:opacity-70 sm:max-w-80"
                        onClick={() => void handleRefreshOrganizationModels()}
                        disabled={refreshingOrganizationModels}
                        title={t("models.refresh_organization_models")}
                      >
                        <span className="min-w-0 truncate">
                          {props.modelUnavailableMessage ?? t("models.model_unavailable_short")}
                        </span>
                        <span className="inline-flex shrink-0 items-center gap-1">
                          <Icon size={11} className={refreshingOrganizationModels ? "animate-spin" : ""} />
                          {refreshingOrganizationModels ? t("models.refreshing_organization_models") : label}
                        </span>
                      </button>
                    )}
                  </PublicPart>
                ) : (
                  <span className="min-w-0 max-w-full truncate text-xs text-dls-secondary">
                    {props.modelUnavailableMessage ?? t("models.model_unavailable_short")}
                  </span>
                ) : null}
              </div>

              <div data-composer-actions className={`col-start-2 row-start-2 ml-auto flex shrink-0 items-center gap-1.5${toolbar ? " min-w-0 max-w-full flex-wrap justify-end" : ""}`}>
                {controls.voice && <ModuleSlot target="composer.button.voice" {...moduleControls} active={controls.voicePlacements}>
                  <NativeDictationControl dictation={dictation} disabled={props.disabled} text={props.draft} showLabel={moduleSlots.voice.appearance === "label"} />
                </ModuleSlot>}
                {controls.send && <ModuleSlot target="composer.button.send" {...moduleControls} active={controls.placements}>
                <ComposerSendButton
                  persistentActive={props.persistentActive}
                  showLabel={toolbar && moduleSlots.showSendLabel}
                  mode={props.stopping ? "stopping" : showStop ? "stop" : sendPreparing ? "preparing" : "send"}
                  ready={(canSend || canSubmitVoice) && !props.disabled}
                  onPointerDown={(event) => {
                    if (event.pointerType === "touch" && window.matchMedia("(max-width: 1023px)").matches) event.preventDefault();
                  }}
                  onClick={
                    showStop
                      ? () => void props.onStop()
                      : sendUnavailable
                        ? undefined
                        : () => { void handleEditorSubmit({ queue: false }); }
                  }
                  disabled={
                    props.disabled
                    || Boolean(props.stopping)
                    || (!showStop && sendUnavailable)
                  }
                  label={
                    props.stopping
                      ? t("composer.stopping")
                      : showStop
                        ? t("composer.stop")
                        : dictationSubmitting
                          ? "Finishing dictation"
                          : props.submissionPreparing
                            ? props.submissionPreparingLabel ?? "Preparing connected service tools…"
                            : t("composer.run_task")
                  }
                />
                </ModuleSlot>}
              </div>
            </div>
            </PublicPart>
            </>}
          </div>
        </ComposerFrame>

      </div>
    </div>
    {expandedAttachment?.previewUrl ? (
      <ImageLightbox
        src={expandedAttachment.previewUrl}
        alt={expandedAttachment.name}
        open
        onOpenChange={(open) => {
          if (!open) setExpandedAttachmentId(null);
        }}
      />
    ) : null}
    </DevProfiler>
  );
});
