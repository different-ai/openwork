/** @jsxImportSource react */
import { cloudTurnEffort } from "@/app/lib/model-behavior";
import { isHostedPhone, WEB_HANDOFFS_CLEARED } from "@/app/lib/gateway-runtime";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { isCloudEngineScope } from "@/react-app/kernel/cloud-engine";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { useCloudFolderReview } from "./cloud-folder";
import { attachWorkspaceCopies, ConfirmCloudFiles, workspaceMentions, type CloudWorkspaceFiles } from "./cloud-workspace-files";
import type { Agent } from "@opencode-ai/sdk/v2/client";

import type { CloudImportedPlugin } from "@/app/cloud/import-state";
import type { CloudChatTurn } from "@openwork/types/den/remote-sessions";
import type { OpenworkServerClient } from "@/app/lib/openwork-server";
import type { ComposerAttachment, McpServerEntry, McpStatusMap, ModelOption, ModelRef, PersistentTurn, SkillCard, SlashCommandOption } from "@/app/types";
import { t } from "@/i18n";
import { TaskRecovery } from "@/components/chat/task-recovery";
import { toast } from "@/components/ui/sonner";
import { SessionReferenceProvider, type SessionReferenceInventory } from "@/components/chat/session-reference-context";
import { presentOpencodeSessionError, type OpencodeSessionErrorPresentation } from "../sync/session-error";
import type { ComposerSettingsSection } from "@/react-app/domains/settings/library";
import { THIS_COMPUTER_ID } from "@openwork/types/computer-picker";
import { ReactSessionComposer } from "@/react-app/domains/session/surface/composer/composer";
import { blockFirstSubmit, type StarterVariant } from "@/app/lib/analytics";
import { firstSubmitErrorDetail, firstSubmitErrorReason } from "../sync/first-submit-error";
import { SessionHeaderComputerContent, SessionHeaderComputerPicker } from "@/react-app/domains/session/surface/composer/session-computer-header";
import { usePendingComputerStore } from "@/react-app/domains/session/surface/composer/pending-computer-store";
import { useSessionComputer } from "@/react-app/domains/session/surface/composer/use-session-computer";
import { WorkspaceRunModeMenu } from "@/react-app/domains/session/surface/composer/workspace-run-mode-menu";
import { WorkspaceSandboxModePill } from "@/react-app/domains/session/surface/composer/sandbox-mode-pill";
import {
  snapshotComposerSessionState,
  persistableComposerDraftText,
  useComposerStateStore,
  type ComposerSessionState,
} from "@/react-app/domains/session/surface/composer-state-store";
import { addFolder, attachmentTokens, type FolderSource } from "@/react-app/domains/session/surface/composer/folder-attachments";
import { encodeComposerMentionValue, type ComposerMentionKind } from "@/react-app/domains/session/surface/composer/mention-encoding";
import {
  createPastedTextChip,
  insertDraftToken,
  resolvePastedTextPlaceholders,
  type PastedTextChip,
  type PasteTextOptions,
} from "@/react-app/domains/session/surface/composer/pasted-text";
import {
  loadSessionConnectCapabilities,
  readCachedConnectCapabilities,
  readCloudInventoryScope,
} from "@/react-app/domains/connections/cloud-inventory-cache";
import { connectPluginsForComposer, EMPTY_CONNECT_CAPABILITY_INVENTORY } from "@/react-app/domains/session/surface/connect-capability-inventory";
import { resolveAttachmentFileMetadata } from "@/react-app/domains/session/sync/attachment-file-part";
import type { NewSessionDestination } from "./new-session-destination";
import { draftHasWorkspaceFiles, draftWorkspaceChangeBlocked, newSessionDraftSlot } from "./new-session-destination";
import { useSessionManagementStore } from "../sidebar/session-management-store";
import { NewTaskDestinationMenu } from "./new-task-destination-menu";
import { clearSessionDraft, saveSessionDraft } from "../sync/draft-store";
import { useCloudChatAccess, useDesktopFeature } from "../status/use-desktop-feature";
import { useRemoteHelperScope } from "../remote-threads/use-remote-helper-scope";
import { CloudRunComputerPicker, CloudRunControl, CloudWorkspaceDraftPicker, type CloudRunComputerChoice } from "./cloud-run-control";
import { useCloudComposerOptions } from "./cloud-composer-options";
import { prepareCloudDraft } from "./cloud-draft";
import { useStartCloudRun } from "./use-start-cloud-run";

export const MOVE_NEW_TASK_DRAFT_EVENT = "openwork:move-new-task-draft";

export type NewTaskComposerContext = {
  destination?: NewSessionDestination;
  draftSessionId?: string;
  projectHomeId?: string;
  workspaceOptions?: { id: string; label: string }[];
  onChangeDestination?: (source: NewSessionDestination, destination: NewSessionDestination, state: ComposerSessionState) => void;
  client: OpenworkServerClient | null;
  workspaceId: string | null;
  draftOwnerKey?: string;
  draftScope?: string | null;
  selectedModel: ModelRef;
  modelOptions?: readonly ModelOption[];
  modelUnavailable?: boolean;
  modelUnavailableMessage?: string | null;
  modelNotice?: string | null;
  modelRecoveryScope?: string;
  organizationModelsEmpty?: boolean;
  onRefreshOrganizationModels?: () => void | Promise<void>;
  modelPickerOpen: boolean;
  onModelPickerOpenChange: (open: boolean) => void;
  onModelChange: (model: ModelRef, variant?: string | null) => void;
  openWorkModelsEntitled?: boolean;
  openWorkModelsSyncing?: boolean;
  modelVariantLabel: string;
  modelVariant: string | null;
  modelBehaviorOptions?: { value: string | null; label: string }[];
  onModelVariantChange: (value: string | null) => void;
  agentLabel: string;
  selectedAgent: string | null;
  listAgents: () => Promise<Agent[]>;
  onSelectAgent: (agent: string | null) => void;
  listCommands: () => Promise<SlashCommandOption[]>;
  inlineSuggestions?: boolean;
  searchFiles: (query: string) => Promise<string[]>;
  onOpenSettingsSection?: (section: ComposerSettingsSection) => void;
  onOpenCloudChat?: (threadKey: string) => void;
};

export type NewTaskComposerProps = {
  firstTaskStarter?: StarterVariant;
  flush?: boolean;
  initialComposer?: ComposerSessionState;
  draft: string;
  onDraftChange: (value: string) => void;
  onRunTask: (
    resolvedDraft: string,
    attachments: ComposerAttachment[],
    handoff?: NewTaskComposerHandoff,
  ) => void | Promise<void>;
  busy: boolean;
  context: NewTaskComposerContext | null;
  sandboxModeControl?: ReactNode;
  computerScope?: Pick<NewTaskComposerContext, "client" | "workspaceId"> & { draftKey: string };
  cloudThread?: {
    registered?: boolean;
    draftKey: string;
    scope?: string;
    sessionId?: string | null;
    sendPending?: boolean;
    sendBlockedReason?: string | null;
    computerControl: ReactNode | ((busy: boolean) => ReactNode);
    topAccessory?: ReactNode;
    inputHistory?: string[];
    workspaceFiles?: CloudWorkspaceFiles | null;
    recentFiles?: string[];
    running: boolean;
    stopping: boolean;
    onStop: () => void;
    send: (turn: CloudChatTurn) => Promise<void>;
  };
};

export type NewTaskComposerHandoff = {
  persistent?: PersistentTurn;
  destination?: NewSessionDestination;
  draftKey?: string | null;
  submitted: ComposerSessionState;
  getContinuation: () => ComposerSessionState;
  consume?: () => void;
};

type NewTaskContinuationHolder = {
  ownerKey: string;
  state: ComposerSessionState;
  frozen: boolean;
  consumed?: boolean;
  savedOnUnmount?: ComposerSessionState;
};

function emptyNewTaskComposerState(): ComposerSessionState {
  return {
    draft: "",
    attachments: [],
    mentions: {},
    pasteParts: [],
    revertMessageId: null,
  };
}

const noop = () => {};
const noCloudConnectors = () => false;
const emptyAgents = async (): Promise<Agent[]> => [];
const emptyCommands = async (): Promise<SlashCommandOption[]> => [];
const emptyFiles = async (): Promise<string[]> => [];
const FALLBACK_MODEL: ModelRef = { providerID: "", modelID: "" };

export function NewTaskComposer(props: NewTaskComposerProps) {
  return <NewTaskComposerBody key={props.cloudThread?.draftKey} {...props} />;
}

const EMPTY_SESSION_REFERENCES: readonly SessionReferenceInventory[] = [];
const EMPTY_RECENT_FILES: string[] = [];

function NewTaskComposerBody(props: NewTaskComposerProps) {
  const pasteLinks = useDesktopFeature("composerPasteLinks");
  const cloudThread = props.cloudThread;
  const context = cloudThread ? null : props.context;
  const ownedDraftKey = cloudThread?.draftKey ?? context?.draftOwnerKey;
  const draftOwnerKey = ownedDraftKey ?? "legacy";
  const workspaceFiles = cloudThread?.workspaceFiles ?? context;
  const [fileReview, setFileReview] = useState<{ paths: string[]; key: string; persistent?: PersistentTurn } | null>(null);
  const findWorkspaceFiles = workspaceFiles?.client && workspaceFiles.workspaceId ? workspaceFiles.searchFiles : emptyFiles;
  const searchCloudFiles = useCallback(async (query: string) => {
    const files = await findWorkspaceFiles(query);
    return files.filter(path => !path.endsWith("/") && !cloudThread?.recentFiles?.includes(path));
  }, [findWorkspaceFiles, cloudThread?.recentFiles]);
  const [initialState] = useState(() => props.initialComposer ?? (ownedDraftKey ? useComposerStateStore.getState().sessions[ownedDraftKey] : undefined));
  const [mentions, setMentions] = useState<Record<string, ComposerMentionKind>>(initialState?.mentions ?? {});
  const [attachments, setAttachments] = useState<ComposerAttachment[]>(initialState?.attachments ?? []);
  const [skills, setSkills] = useState<SkillCard[]>([]);
  const [mcpServers, setMcpServers] = useState<McpServerEntry[]>([]);
  const [mcpStatuses, setMcpStatuses] = useState<McpStatusMap>({});
  const [mcpStatus, setMcpStatus] = useState<string | null>(null);
  const [importedPlugins, setImportedPlugins] = useState<CloudImportedPlugin[]>([]);
  const [pastedText, setPastedText] = useState<PastedTextChip[]>(initialState?.pasteParts ?? []);
  const submittingRef = useRef(false);
  const draftRevisionRef = useRef(0);
  const [pendingSubmission, setPendingSubmission] = useState<ComposerSessionState | null>(null);
  const [submissionError, setSubmissionError] = useState<OpencodeSessionErrorPresentation | null>(null);
  const [destinationError, setDestinationError] = useState<string | null>(null);
  const [failedSubmission, setFailedSubmission] = useState<ComposerSessionState | null>(null);
  const draftRef = useRef(props.draft);
  const continuationHolderRef = useRef<NewTaskContinuationHolder>({
    ownerKey: draftOwnerKey,
    state: { ...(initialState ?? emptyNewTaskComposerState()), draft: props.draft },
    frozen: false,
  });
  const mountedDraftOwnerKeyRef = useRef(draftOwnerKey);
  const currentHolder = continuationHolderRef.current;
  if (currentHolder.ownerKey !== draftOwnerKey) {
    currentHolder.frozen = true;
    continuationHolderRef.current = {
      ownerKey: draftOwnerKey,
      state: snapshotComposerSessionState({ ...currentHolder.state, draft: props.draft }),
      frozen: false,
    };
  } else if (!currentHolder.frozen) {
    currentHolder.state = { ...currentHolder.state, draft: props.draft };
  }
  draftRef.current = props.draft;
  const skillsConnectPushRef = useRef(0);
  const mcpConnectPushRef = useRef(0);
  const pluginConnectPushRef = useRef(0);
  const workspaceClient = context?.client ?? null;
  const workspaceId = context?.workspaceId ?? null;
  const draftKey = (cloudThread?.draftKey ?? props.computerScope?.draftKey ?? ownedDraftKey) || null;
  const remoteHelperScope = useRemoteHelperScope();
  const canOpenCloudChat = Boolean(context?.onOpenCloudChat && !context.destination?.parent);
  const cloudAccess = useCloudChatAccess(canOpenCloudChat ? remoteHelperScope : null);
  const cloudAvailable = Boolean(canOpenCloudChat && remoteHelperScope && cloudAccess.enabled);
  const cloudComputersEnabled = useDesktopFeature("computers");
  const [cloudChoice, setCloudChoice] = useState<{ ownerKey: string; scope: string; computer?: CloudRunComputerChoice | null } | null>(null);
  const cloudSelection = cloudChoice?.ownerKey === draftOwnerKey ? cloudChoice : null;
  const inCloud = Boolean(cloudThread || cloudSelection);
  const registeredSession = Boolean(cloudThread ? cloudThread.registered : cloudSelection?.computer?.registered);
  const cloudScopeCurrent = cloudAvailable && cloudSelection?.scope === remoteHelperScope;
  const threadScopeCurrent = cloudThread?.scope === undefined || cloudThread.scope === remoteHelperScope;
  const cloudSettingsActive = inCloud && !registeredSession && (cloudThread ? threadScopeCurrent : cloudScopeCurrent);
  const cloudOptions = useCloudComposerOptions(cloudSettingsActive, draftKey, cloudThread?.sessionId);
  const cloud = useStartCloudRun({ onOpen: context?.onOpenCloudChat, draftKey });
  const submissionPreparing = props.busy || pendingSubmission !== null || failedSubmission !== null;
  const cloudRunning = cloudThread?.running ?? false;
  const controlsBusy = submissionPreparing || cloudRunning || Boolean(cloudThread?.stopping);
  const computerWorkspaceId = (props.computerScope?.workspaceId ?? context?.destination?.workspaceId ?? workspaceId) || null;
  const computerClient = !inCloud && draftKey && computerWorkspaceId ? props.computerScope?.client ?? workspaceClient : null;
  const computerTarget = useSessionComputer({
    client: computerClient,
    workspaceId: computerClient ? computerWorkspaceId : null,
    sessionId: null,
    draftKey,
    busy: props.busy || pendingSubmission !== null,
  });
  const hasChosenComputer = usePendingComputerStore((state) => Boolean(draftKey && state.choices[draftKey]));
  const groupsByWorkspace = useSessionManagementStore((state) => state.groupsByWorkspace);

  useEffect(() => {
    const holder = continuationHolderRef.current;
    if (!ownedDraftKey || holder.frozen) return;
    useComposerStateStore.setState((state) => ({ sessions: {
      ...state.sessions,
      [holder.ownerKey]: snapshotComposerSessionState(holder.state),
    } }));
  }, [draftOwnerKey, props.draft, attachments, mentions, pastedText]);

  useEffect(() => {
    const holder = continuationHolderRef.current;
    holder.frozen = false;
    const discard = () => {
      holder.frozen = true;
      holder.consumed = true;
      holder.state = emptyNewTaskComposerState();
      holder.savedOnUnmount = undefined;
    };
    if (isHostedPhone()) window.addEventListener(WEB_HANDOFFS_CLEARED, discard);
    if (mountedDraftOwnerKeyRef.current !== draftOwnerKey) {
      mountedDraftOwnerKeyRef.current = draftOwnerKey;
      holder.state = emptyNewTaskComposerState();
      draftRef.current = "";
      submittingRef.current = false;
      props.onDraftChange("");
      setAttachments([]);
      setMentions({});
      setPastedText([]);
      setPendingSubmission(null);
      setSubmissionError(null);
      setDestinationError(null);
      setFailedSubmission(null);
    }
    return () => {
      window.removeEventListener(WEB_HANDOFFS_CLEARED, discard);
      holder.frozen = true;
      if (ownedDraftKey && !holder.consumed) {
        const snapshot = snapshotComposerSessionState(holder.state);
        holder.savedOnUnmount = snapshot;
        useComposerStateStore.setState((state) => ({ sessions: {
          ...state.sessions,
          [holder.ownerKey]: snapshot,
        } }));
      }
    };
  }, [draftOwnerKey]);

  const updateDraft = (value: string) => {
    const holder = continuationHolderRef.current;
    if (holder.frozen) return;
    draftRevisionRef.current += 1;
    draftRef.current = value;
    holder.state = { ...holder.state, draft: value };
    props.onDraftChange(value);
  };

  const updateAttachments = (next: ComposerAttachment[]) => {
    const holder = continuationHolderRef.current;
    if (holder.frozen) return;
    draftRevisionRef.current += 1;
    holder.state = { ...holder.state, attachments: next };
    setAttachments(next);
  };

  const updateMentions = (next: Record<string, ComposerMentionKind>) => {
    const holder = continuationHolderRef.current;
    if (holder.frozen) return;
    draftRevisionRef.current += 1;
    holder.state = { ...holder.state, mentions: next };
    setMentions(next);
  };

  const updatePasteParts = (next: PastedTextChip[]) => {
    const holder = continuationHolderRef.current;
    if (holder.frozen) return;
    draftRevisionRef.current += 1;
    holder.state = { ...holder.state, pasteParts: next };
    setPastedText(next);
  };

  const restoreComposer = (state: ComposerSessionState) => {
    const holder = continuationHolderRef.current;
    if (holder.frozen) return;
    const restored = snapshotComposerSessionState(state);
    holder.state = restored;
    draftRef.current = restored.draft;
    props.onDraftChange(restored.draft);
    setAttachments(restored.attachments);
    setMentions(restored.mentions);
    setPastedText(restored.pasteParts);
  };

  const listSkills = workspaceClient && workspaceId
    ? async (options?: { waitForConnect?: boolean }): Promise<SkillCard[]> => {
        const pushId = ++skillsConnectPushRef.current;
        const scope = readCloudInventoryScope();
        const cachedConnect = (scope ? readCachedConnectCapabilities(scope) : null) ?? EMPTY_CONNECT_CAPABILITY_INVENTORY;
        const connectPromise = loadSessionConnectCapabilities();
        const response = await workspaceClient.listSkills(workspaceId, { includeGlobal: true });
        const localSkills = (response.items ?? []).map((skill) => ({
          name: skill.name,
          path: skill.path,
          description: skill.description,
          trigger: skill.trigger,
          scope: skill.scope,
          origin: "local",
        } satisfies SkillCard));
        if (options?.waitForConnect) return [...localSkills, ...(await connectPromise).skills];
        void connectPromise.then((connect) => {
          if (skillsConnectPushRef.current !== pushId) return;
          setSkills([...localSkills, ...connect.skills]);
        });
        const next = [...localSkills, ...cachedConnect.skills];
        setSkills(next);
        return next;
      }
    : undefined;

  const listMcp = workspaceClient && workspaceId
    ? async (): Promise<{ servers: McpServerEntry[]; statuses: McpStatusMap; status: string | null }> => {
        const pushId = ++mcpConnectPushRef.current;
        const scope = readCloudInventoryScope();
        const cachedConnect = (scope ? readCachedConnectCapabilities(scope) : null) ?? EMPTY_CONNECT_CAPABILITY_INVENTORY;
        const connectPromise = loadSessionConnectCapabilities();
        const response = await workspaceClient.listMcp(workspaceId);
        const localServers = (response.items ?? []).map((entry) => ({
          name: entry.name,
          config: entry.config as McpServerEntry["config"],
          source: entry.source,
          origin: entry.name === "openwork-cloud" ? "openwork-connect" : "local",
        } satisfies McpServerEntry));
        void connectPromise.then((connect) => {
          if (mcpConnectPushRef.current !== pushId) return;
          const freshServers = [...localServers, ...connect.mcpServers];
          const freshStatus = freshServers.length ? null : "No connectors loaded.";
          setMcpServers(freshServers);
          setMcpStatuses(connect.mcpStatuses);
          setMcpStatus(freshStatus);
        });
        const servers = [...localServers, ...cachedConnect.mcpServers];
        const statuses = cachedConnect.mcpStatuses;
        const status = servers.length ? null : "No connectors loaded.";
        setMcpServers(servers);
        setMcpStatuses(statuses);
        setMcpStatus(status);
        return { servers, statuses, status };
      }
    : undefined;

  const listImportedPlugins = async (): Promise<CloudImportedPlugin[]> => {
    const cloudEngine = isCloudEngineScope(workspaceId);
    const pushId = ++pluginConnectPushRef.current;
    const scope = readCloudInventoryScope();
    const cachedConnect = (scope ? readCachedConnectCapabilities(scope) : null) ?? EMPTY_CONNECT_CAPABILITY_INVENTORY;
    const connectPromise = loadSessionConnectCapabilities();
    void connectPromise.then((connect) => {
      if (pluginConnectPushRef.current !== pushId) return;
      setImportedPlugins(connectPluginsForComposer(connect.plugins, cloudEngine));
    });
    const plugins = connectPluginsForComposer(cachedConnect.plugins, cloudEngine);
    setImportedPlugins(plugins);
    return plugins;
  };

  const handleInsertMention = (kind: ComposerMentionKind, value: string, nextDraft?: string) => {
    if (kind === "agent") {
      updateDraft(nextDraft ?? continuationHolderRef.current.state.draft.replace(/@([^\s@]*)$/, ""));
      if (inCloud) cloudOptions.settings.onSelectAgent(value);
      else context?.onSelectAgent(value);
      return;
    }
    updateDraft(nextDraft ?? continuationHolderRef.current.state.draft.replace(/@([^\s@]*)$/, `@${encodeComposerMentionValue(value)} `));
    updateMentions({ ...continuationHolderRef.current.state.mentions, [value]: kind });
  };

  const handlePasteText = (text: string, draftOffset?: number, restoredLinkCount?: number, options?: PasteTextOptions) => {
    const pasted = createPastedTextChip(text, restoredLinkCount, options);
    updatePasteParts([...continuationHolderRef.current.state.pasteParts, pasted]);
    if (!options?.editorOwnsDraft) updateDraft(insertDraftToken(continuationHolderRef.current.state.draft, `[pasted text ${pasted.label}]`, draftOffset));
    return pasted;
  };

  const handleExpandPastedText = (id: string) => {
    const pasted = continuationHolderRef.current.state.pasteParts.find((item) => item.id === id);
    if (!pasted) return;
    updateDraft(continuationHolderRef.current.state.draft.replace(`[pasted text ${pasted.label}]`, () => pasted.text));
    updatePasteParts(continuationHolderRef.current.state.pasteParts.filter((item) => item.id !== id));
  };

  const handleRemovePastedText = (id: string) => {
    const pasted = continuationHolderRef.current.state.pasteParts.find((item) => item.id === id);
    if (!pasted) return;
    updateDraft(continuationHolderRef.current.state.draft.replace(`[pasted text ${pasted.label}]`, ""));
    updatePasteParts(continuationHolderRef.current.state.pasteParts.filter((item) => item.id !== id));
  };

  const handleDraftChange = (value: string, options?: { preserveAttachments?: boolean }) => {
    if (options?.preserveAttachments) {
      updateDraft(value);
      return;
    }
    const idsInDraft = new Set(
      [...value.matchAll(/\[attachment ([^\]]+)\]/g)].map((match) => match[1]).filter((id): id is string => Boolean(id)),
    );
    const currentAttachments = continuationHolderRef.current.state.attachments;
    const retained = currentAttachments.filter((attachment) => idsInDraft.has(attachment.id));
    if (retained.length !== currentAttachments.length) {
      for (const attachment of currentAttachments) {
        if (!idsInDraft.has(attachment.id)) revokeAttachmentPreview(attachment);
      }
      updateAttachments(retained);
    }
    updateDraft(value);
  };

  const handleAttachFiles = (files: File[], draftOffset?: number) => {
    if (!files.length) return;
    const next: ComposerAttachment[] = files.map((file) => {
      const metadata = resolveAttachmentFileMetadata(file);
      return {
        id: `att-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
        name: file.name,
        mimeType: metadata.mime,
        size: file.size,
        kind: metadata.kind,
        file,
        previewUrl: metadata.kind === "image" ? URL.createObjectURL(file) : undefined,
      };
    });
    updateAttachments([...continuationHolderRef.current.state.attachments, ...next]);
    updateDraft(insertDraftToken(continuationHolderRef.current.state.draft, next.map((attachment) => `[attachment ${attachment.id}]`).join(""), draftOffset));
  };

  const folderReview = useCloudFolderReview();
  const foldersSupported = (inCloud || isCloudEngineScope(workspaceId) || Boolean(context?.projectHomeId)) && !registeredSession;
  const handleAttachFolder = (source: FolderSource) => {
    const holder = continuationHolderRef.current;
    void addFolder(source, {
      review: folderReview.review,
      attached: () => holder.state.attachments,
      attach: (next) => {
        if (continuationHolderRef.current !== holder) return;
        updateAttachments([...holder.state.attachments, ...next]);
        updateDraft(insertDraftToken(holder.state.draft, attachmentTokens(next)));
      },
      unreadable: () => toast.error("Couldn’t read that folder. Try again, or attach the files instead."),
    });
  };

  const handleRemoveAttachment = (id: string) => {
    const target = continuationHolderRef.current.state.attachments.find((item) => item.id === id);
    if (target) revokeAttachmentPreview(target);
    updateAttachments(continuationHolderRef.current.state.attachments.filter((item) => item.id !== id));
    updateDraft(continuationHolderRef.current.state.draft.replaceAll(`[attachment ${id}]`, ""));
  };

  const cloudBlock = cloudThread ? !threadScopeCurrent
    ? "This chat belongs to another account. Switch back to send your message."
    : cloudThread.sendBlockedReason ?? null
    : cloudSelection && !cloudScopeCurrent ? "Cloud runs aren’t available for this draft. Choose where to run it again."
    : cloudSelection?.computer && !cloudComputersEnabled ? "Computer access changed. Choose where to run this task again."
    : null;
  const needsCloudModel = !registeredSession && !cloudOptions.ready;
  const cloudSendPending = Boolean(inCloud && !cloudBlock && (cloudThread?.sendPending || (needsCloudModel && !cloudOptions.error)));
  const missingModel = Boolean(context && (!context.selectedModel.providerID || !context.selectedModel.modelID));
  const localSendDisabled = !inCloud && (missingModel || Boolean(context?.modelUnavailable));
  const cloudSendDisabled = inCloud && Boolean(cloudBlock || cloudSendPending || needsCloudModel);

  const handleRunTask = async (confirmedKey?: string, persistent?: PersistentTurn) => {
    const submissionHolder = continuationHolderRef.current;
    const originalDraft = submissionHolder.state.draft;
    if (submittingRef.current || controlsBusy || submissionHolder.frozen || (!originalDraft.trim() && !submissionHolder.state.attachments.length)) return;
    if (cloudSendDisabled || localSendDisabled) return;
    const revision = draftRevisionRef.current;
    const submitted = snapshotComposerSessionState(submissionHolder.state);
    const resolved = resolvePastedTextPlaceholders(originalDraft, submitted.pasteParts);
    const paths = inCloud ? workspaceMentions(submitted, cloudThread?.recentFiles ?? []) : [];
    if (registeredSession && (paths.length || submitted.attachments.length || Object.keys(submitted.mentions).some(name => resolved.includes(name)))) {
      blockFirstSubmit("attachment", "remote_attachment");
      setDestinationError("Remote sessions accept text only. Remove attachments and mentions or choose a Cloud chat.");
      return;
    }
    const reviewKey = JSON.stringify([draftOwnerKey, remoteHelperScope, workspaceFiles?.workspaceId, paths, revision]);
    if (confirmedKey && (!inCloud || confirmedKey !== reviewKey)) {
      blockFirstSubmit("attachment", "draft_changed");
      setDestinationError("The draft or workspace changed. Review your files before sending.");
      return;
    }
    if (paths.length && !confirmedKey) {
      if (workspaceFiles?.client && workspaceFiles.workspaceId) setFileReview({ paths, key: reviewKey, persistent });
      else {
        blockFirstSubmit("attachment", "file_review");
        setDestinationError("Attach these files from your device before sending to Cloud.");
      }
      return;
    }
    setSubmissionError(null);
    setDestinationError(null);
    submittingRef.current = true;
    setPendingSubmission(submitted);
    const consume = (freeze: boolean) => {
      if (freeze) {
        submissionHolder.consumed = true;
        submissionHolder.frozen = true;
      }
      submissionHolder.state = emptyNewTaskComposerState();
      if (ownedDraftKey) useComposerStateStore.getState().clearSession(ownedDraftKey);
      if (context?.workspaceId) clearSessionDraft(context.draftScope, context.workspaceId, context.draftSessionId);
    };
    if (inCloud) {
      let sending = false;
      try {
        const prepared = paths.length && workspaceFiles ? await attachWorkspaceCopies(submitted, paths, workspaceFiles) : submitted;
        const expanded = prepared === submitted ? resolved : resolvePastedTextPlaceholders(prepared.draft, prepared.pasteParts);
        const { text, promptContext } = registeredSession ? { text: expanded, promptContext: undefined } : await cloudOptions.resolvePrompt(prepared, expanded);
        const turn = {
          ...await prepareCloudDraft(prepared, text),
          ...(registeredSession ? {} : cloudOptions.turn),
          ...(persistent ? { model: cloudTurnEffort(cloudOptions.turn.model, persistent, cloudOptions.settings.modelOptions) } : {}),
          ...(promptContext ? { promptContext } : {}),
        };
        if (continuationHolderRef.current !== submissionHolder || submissionHolder.frozen) return;
        sending = true;
        if (cloudThread) await cloudThread.send(turn);
        else await cloud.start({ ...turn, persistent, computerId: cloudSelection?.computer?.id ?? null, noComputer: cloudSelection?.computer === null, registered: cloudSelection?.computer?.registered }, cloudComputersEnabled);
        if (continuationHolderRef.current !== submissionHolder) return;
        if (submissionHolder.frozen && ownedDraftKey &&
          useComposerStateStore.getState().sessions[submissionHolder.ownerKey] !== submissionHolder.savedOnUnmount) return;
        if (draftRevisionRef.current === revision && submissionHolder.state.draft === originalDraft) {
          submitted.attachments.forEach(revokeAttachmentPreview);
          restoreComposer(emptyNewTaskComposerState());
          consume(submissionHolder.frozen);
        }
      } catch (error) {
        blockFirstSubmit(firstSubmitErrorReason(error, sending ? "runtime" : "attachment"), firstSubmitErrorDetail(error));
        if (continuationHolderRef.current === submissionHolder && !submissionHolder.frozen) {
          const presentation = presentOpencodeSessionError(error, "Couldn’t send your message");
          if (sending) setSubmissionError(presentation);
          else setDestinationError(presentation.title);
        }
      } finally {
        if (continuationHolderRef.current === submissionHolder && !submissionHolder.frozen) {
          setPendingSubmission(null);
          submittingRef.current = false;
        }
      }
      return;
    }
    if (draftKey && computerTarget.visible && (
      computerTarget.selectedId === THIS_COMPUTER_ID
      || computerTarget.lockedCode === "local_sandbox"
      || computerTarget.lockedCode === "local_sandbox_required"
    )) {
      usePendingComputerStore.getState().clear(draftKey);
    }
    try {
      const work = props.onRunTask(resolved, submitted.attachments, {
        ...(persistent ? { persistent } : {}),
        destination: context?.destination,
        draftKey,
        submitted,
        getContinuation: () => snapshotComposerSessionState(submissionHolder.state),
        consume: () => consume(true),
      });
      props.onDraftChange("");
      draftRef.current = "";
      submissionHolder.state = emptyNewTaskComposerState();
      setAttachments([]);
      setMentions({});
      setPastedText([]);
      await work;
      if (submissionHolder.consumed) return;
      submissionHolder.state = emptyNewTaskComposerState();
      if (context?.draftOwnerKey) useComposerStateStore.getState().clearSession(context.draftOwnerKey);
    } catch (error) {
      if (submissionHolder.consumed) return;
      blockFirstSubmit(firstSubmitErrorReason(error), firstSubmitErrorDetail(error));
      if (continuationHolderRef.current !== submissionHolder || submissionHolder.frozen) {
        const existing = useComposerStateStore.getState().sessions[submissionHolder.ownerKey];
        if (context?.draftOwnerKey && !existing?.draft && !existing?.attachments.length) {
          useComposerStateStore.setState((state) => ({ sessions: { ...state.sessions, [submissionHolder.ownerKey]: submitted } }));
          if (context.workspaceId) saveSessionDraft(context.draftScope, context.workspaceId, context.draftSessionId, { text: persistableComposerDraftText(submitted.draft), mode: "prompt" });
        }
        return;
      }
      if (draftRevisionRef.current === revision && !draftRef.current) {
        restoreComposer(submitted);
      } else {
        setFailedSubmission(submitted);
      }
      setSubmissionError(presentOpencodeSessionError(error, "Couldn’t send your message"));
      setPendingSubmission(null);
      submittingRef.current = false;
    }
  };

  const handleUnsupportedFileLinks = (links: string[]) => {
    if (!links.length) return;
    const currentDraft = continuationHolderRef.current.state.draft;
    updateDraft(`${currentDraft}${currentDraft && !currentDraft.endsWith("\n") ? "\n" : ""}${links.join("\n")}`);
  };

  const changeDestination = (destination: NewSessionDestination) => {
    const source = context?.destination;
    if (!source || !context?.onChangeDestination || submittingRef.current) return;
    if (source.workspaceId === destination.workspaceId && newSessionDraftSlot(source) === newSessionDraftSlot(destination)) return;
    const holder = continuationHolderRef.current;
    if (draftWorkspaceChangeBlocked(source.workspaceId, destination.workspaceId, holder.state)) {
      setDestinationError("Remove workspace files before changing workspace.");
      return;
    }
    try {
      context.onChangeDestination(source, destination, snapshotComposerSessionState(holder.state));
      holder.state = emptyNewTaskComposerState();
      props.onDraftChange("");
    } catch (error) {
      setDestinationError(error instanceof Error ? error.message : "Could not change destination.");
    }
  };

  const changeDestinationRef = useRef(changeDestination);
  changeDestinationRef.current = changeDestination;
  const moveTargetKey = context?.draftOwnerKey;
  useEffect(() => {
    const onMove = (event: Event) => {
      if (!(event instanceof CustomEvent) || !moveTargetKey || event.detail?.draftOwnerKey !== moveTargetKey) return;
      const source = context?.destination;
      if (!source) return;
      const groupId = typeof event.detail.groupId === "string" && event.detail.groupId ? event.detail.groupId : undefined;
      changeDestinationRef.current({ ...source, groupId });
    };
    window.addEventListener(MOVE_NEW_TASK_DRAFT_EVENT, onMove);
    return () => window.removeEventListener(MOVE_NEW_TASK_DRAFT_EVENT, onMove);
  }, [moveTargetKey, context?.destination]);

  const changeRunLocation = (nextCloud: boolean) => {
    if (submittingRef.current || controlsBusy || nextCloud === inCloud) return;
    if (nextCloud) {
      if (!cloudAvailable || !remoteHelperScope) return;
      setCloudChoice({ ownerKey: draftOwnerKey, scope: remoteHelperScope });
      if (context?.modelPickerOpen) context.onModelPickerOpenChange(false);
    } else {
      cloudOptions.settings.onModelPickerOpenChange(false);
      setCloudChoice(null);
    }
    setDestinationError(null);
    setSubmissionError(null);
  };

  const displayedSubmissionError = submissionError;
  const isGatewayProviderAuthFailure = displayedSubmissionError?.kind === "gateway-provider-authentication-failed"
    || displayedSubmissionError?.kind === "gateway-provider-permission-denied";

  const localSettings = {
    modelUnavailable: context?.modelUnavailable,
    modelUnavailableMessage: context?.modelUnavailableMessage,
    modelNotice: context?.modelNotice,
    modelRecoveryScope: context?.modelRecoveryScope,
    organizationModelsEmpty: context?.organizationModelsEmpty,
    modelPickerOpen: context?.modelPickerOpen ?? false,
    selectedModel: context?.selectedModel ?? FALLBACK_MODEL,
    modelOptions: context?.modelOptions,
    openWorkModelsEntitled: context?.openWorkModelsEntitled,
    openWorkModelsSyncing: context?.openWorkModelsSyncing,
    onRefreshOrganizationModels: context?.onRefreshOrganizationModels,
    onModelPickerOpenChange: context?.onModelPickerOpenChange ?? noop,
    onModelChange: context?.onModelChange ?? noop,
    modelVariantLabel: context?.modelVariantLabel ?? "",
    modelVariant: context?.modelVariant ?? null,
    modelBehaviorOptions: context?.modelBehaviorOptions,
    onModelVariantChange: context?.onModelVariantChange ?? noop,
    agentLabel: context?.agentLabel ?? t("session.default_agent"),
    selectedAgent: context?.selectedAgent ?? null,
    listAgents: context?.listAgents ?? emptyAgents,
    onSelectAgent: context?.onSelectAgent ?? noop,
    listCommands: context?.listCommands ?? emptyCommands,
    listSkills,
    skills,
    listMcp,
    mcpServers,
    mcpStatus,
    mcpStatuses,
    listImportedPlugins,
    importedPlugins,
    onOpenSettingsSection: context?.onOpenSettingsSection,
    searchFiles: context?.searchFiles ?? emptyFiles,
  };
  const keepDraftUntilIdle = () => {
    if (cloudRunning) toast.info("Wait for this turn to finish before sending. Your draft is still here.");
  };
  const statusError = destinationError ?? cloudBlock;
  const threadComputerControl = !threadScopeCurrent ? null : typeof cloudThread?.computerControl === "function"
    ? cloudThread.computerControl(controlsBusy)
    : cloudThread?.computerControl;
  const cloudComputer = cloudThread ? threadComputerControl
    : cloudSelection && cloudScopeCurrent && cloudComputersEnabled && remoteHelperScope && cloudAccess.client && cloudAccess.organizationId ? (
      <CloudRunComputerPicker
        client={cloudAccess.client}
        org={cloudAccess.organizationId}
        scope={remoteHelperScope}
        selected={cloudSelection.computer}
        busy={controlsBusy}
        onSelect={computer => {
          if (submittingRef.current) return;
          setCloudChoice({ ...cloudSelection, computer });
          setDestinationError(null);
          setSubmissionError(null);
        }}
      />
    ) : null;
  const disabled = cloudRunning ? submissionPreparing : inCloud ? cloudSendDisabled : localSendDisabled;
  const editor = (
    <ReactSessionComposer
      key={inCloud ? JSON.stringify(["cloud", draftKey, remoteHelperScope]) : "device"}
      {...(inCloud ? cloudOptions.settings : localSettings)}
      sessionId={cloudThread?.sessionId ?? undefined}
      cloudModelCatalog={inCloud}
      cloudConnectorFilter={inCloud ? (cloudSettingsActive ? cloudOptions.settings.cloudConnectorFilter : noCloudConnectors) : undefined}
      modelSelectionPending={inCloud && submissionPreparing ? true : undefined}
      topAccessory={threadScopeCurrent ? cloudThread?.topAccessory : undefined}
      inputHistory={threadScopeCurrent ? cloudThread?.inputHistory : undefined}
      computerMentions={!inCloud && computerTarget.visible && !computerTarget.lockedReason ? {
        computers: computerTarget.computers,
        selectedId: computerTarget.selectedId,
        onSelect: computerTarget.select,
      } : undefined}
      draftFocusKey={context?.destination && !context.destination.parent ? context.workspaceId ?? undefined : undefined}
      inlineSuggestions={inCloud || context?.inlineSuggestions}
      contextControl={!inCloud && context?.destination?.workspaceId && context.workspaceOptions ? <NewTaskDestinationMenu
        destination={context.destination}
        projectHomeId={context.projectHomeId}
        workspaces={context.workspaceOptions}
        groupsByWorkspace={Object.fromEntries(context.workspaceOptions.map((workspace) => [workspace.id, groupsByWorkspace[workspace.id]?.groups ?? []]))}
        hasDraft={Boolean(props.draft || attachments.length || (computerTarget.visible && hasChosenComputer))}
        workspaceChangeBlocked={draftHasWorkspaceFiles({ draft: props.draft, attachments, mentions })}
        disabled={pendingSubmission !== null || failedSubmission !== null}
        onChange={changeDestination}
        onDiscard={() => {
          if (draftKey) usePendingComputerStore.getState().clear(draftKey);
          attachments.forEach(revokeAttachmentPreview);
          restoreComposer(emptyNewTaskComposerState());
          setSubmissionError(null);
          setDestinationError(null);
        }}
      /> : null}
      runModeControl={cloudThread ? null : <>
        {!inCloud ? <WorkspaceRunModeMenu client={workspaceClient} workspaceId={workspaceId} busy={props.busy} /> : null}
        <CloudRunControl cloud={inCloud} available={cloudAvailable} busy={controlsBusy} onChange={changeRunLocation} />
      </>}
      sandboxModeControl={inCloud ? null : props.sandboxModeControl ?? <WorkspaceSandboxModePill client={workspaceClient} workspaceId={workspaceId} onOpenPermissions={() => context?.onOpenSettingsSection?.("permissions")} />}
      draft={props.draft}
      firstTaskStarter={props.firstTaskStarter}
      mentions={mentions}
      onDraftChange={handleDraftChange}
      onSend={handleRunTask}
      onPersistentSend={!inCloud && context?.destination?.parent ? undefined : turn => handleRunTask(undefined, turn)}
      onSteer={keepDraftUntilIdle}
      onQueue={keepDraftUntilIdle}
      onStop={submissionPreparing ? noop : cloudThread?.onStop ?? noop}
      busy={cloudRunning}
      stopping={cloudThread?.stopping}
      steering={false}
      submissionPreparing={submissionPreparing}
      submissionPreparingLabel={failedSubmission ? "Restore the unsent message before sending" : "Send"}
      queuedCount={0}
      disabled={disabled}
      disabledReasons={cloudRunning ? ["send_submitting"] : cloudBlock || cloudThread?.sendPending ? ["send_admission_unknown"] : ["send_model_unavailable"]}
      preparingReasons={failedSubmission ? ["send_restore_unsent"] : cloudThread ? ["send_submitting"] : ["send_creating_session"]}
      statusLabel=""
      attachments={attachments}
      onAttachFiles={handleAttachFiles}
      onAttachFolder={foldersSupported ? handleAttachFolder : undefined}
      onRemoveAttachment={handleRemoveAttachment}
      registeredSession={registeredSession}
      attachmentsEnabled={!registeredSession}
      attachmentsDisabledReason={registeredSession ? "Remote sessions accept text only." : null}
      recentFiles={threadScopeCurrent ? cloudThread?.recentFiles ?? EMPTY_RECENT_FILES : EMPTY_RECENT_FILES}
      searchFiles={inCloud ? (cloudSettingsActive ? searchCloudFiles : emptyFiles) : localSettings.searchFiles}
      onInsertMention={handleInsertMention}
      pasteLinks={pasteLinks}
      onPasteText={handlePasteText}
      onUnsupportedFileLinks={handleUnsupportedFileLinks}
      pastedText={pastedText}
      onExpandPastedText={handleExpandPastedText}
      onRemovePastedText={handleRemovePastedText}
      flush={props.flush ?? true}
      draftScopeKey={ownedDraftKey || `new-task:${workspaceId ?? "chat-first"}`}
    />
  );
  const composer = (
    <PublicPart path="session.newTask.composer" value={{ cloud: inCloud, busy: controlsBusy, disabled }}>
      {editor}
    </PublicPart>
  );
  const restoreDisabled = Boolean(props.draft || attachments.length);

  return (
    <div className={inCloud ? "min-w-0" : undefined}>
      {fileReview && inCloud ? <ConfirmCloudFiles paths={fileReview.paths} close={() => setFileReview(null)} send={() => {
        setFileReview(null);
        void handleRunTask(fileReview.key, fileReview.persistent);
      }} /> : null}
      {foldersSupported ? folderReview.dialog : null}
      {inCloud ? (
        <PublicPart path="session.newTask.cloud.connecting" active={cloudSendPending && !cloudRunning} value={{}}>
          <span role="status" className="sr-only">{cloudSendPending && !cloudRunning ? "You can keep drafting while Cloud connects." : ""}</span>
        </PublicPart>
      ) : null}
      {cloudSelection?.computer?.registered && !cloudThread ? (
        <PublicPart path="session.newTask.cloud.remote" value={{}}>
          <p role="status" className="mb-2 text-sm text-muted-foreground">Start a session on {cloudSelection.computer.label} using its default model. Text only.</p>
        </PublicPart>
      ) : null}
      {statusError ? (
        <PublicPart path="session.newTask.problem" value={{ kind: destinationError ? "destination" : "cloud" }}>
          <div role={destinationError ? "alert" : "status"} className={destinationError ? "mb-2 text-sm text-destructive" : "mb-2 text-sm text-muted-foreground"}>{statusError}</div>
        </PublicPart>
      ) : null}
      {displayedSubmissionError ? (
        <PublicPart path="session.newTask.recovery" value={{ unsent: Boolean(failedSubmission) }}>
          <TaskRecovery title={isGatewayProviderAuthFailure ? displayedSubmissionError.title : displayedSubmissionError.kind === "generic" ? "Couldn’t send your message" : displayedSubmissionError.title}
            description={isGatewayProviderAuthFailure ? displayedSubmissionError.description : failedSubmission ? "Your unsent message is saved below." : "Your draft is still here. Try sending it again."}
            technicalDetails={displayedSubmissionError.technicalDetails} />
        </PublicPart>
      ) : null}
      {failedSubmission ? (
        <PublicPart path="session.newTask.recovery.restore" value={{ label: "Clear the current draft to restore the unsent message", disabled: restoreDisabled }}>
          {({ label }) => (
            <button type="button" disabled={restoreDisabled} className="mb-2 text-sm disabled:opacity-50" onClick={() => {
              restoreComposer(failedSubmission);
              setFailedSubmission(null);
            }}>{label}</button>
          )}
        </PublicPart>
      ) : null}
      {inCloud ? <SessionReferenceProvider inventories={EMPTY_SESSION_REFERENCES} onOpenReference={noop}>
        <SessionHeaderComputerContent>{cloudComputer}</SessionHeaderComputerContent>
        {composer}
      </SessionReferenceProvider> : <>
        {draftKey && !computerClient && isCloudEngineScope(computerWorkspaceId) ? (
          <SessionHeaderComputerContent>
            <CloudWorkspaceDraftPicker key={draftKey} workspaceId={computerWorkspaceId} draftKey={draftKey} busy={controlsBusy} />
          </SessionHeaderComputerContent>
        ) : <SessionHeaderComputerPicker key={draftKey} target={computerTarget} />}
        {composer}
      </>}
    </div>
  );
}

function revokeAttachmentPreview(attachment: { previewUrl?: string | undefined }) {
  if (!attachment.previewUrl) return;
  URL.revokeObjectURL(attachment.previewUrl);
}
