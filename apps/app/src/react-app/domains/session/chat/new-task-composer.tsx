/** @jsxImportSource react */
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Agent } from "@opencode-ai/sdk/v2/client";

import type { CloudImportedPlugin } from "@/app/cloud/import-state";
import { createDenClient, readDenSettings } from "@/app/lib/den";
import type { OpenworkServerClient } from "@/app/lib/openwork-server";
import type { ComposerAttachment, McpServerEntry, McpStatusMap, ModelOption, ModelRef, SkillCard, SlashCommandOption } from "@/app/types";
import { t } from "@/i18n";
import { TaskRecovery } from "@/components/chat/task-recovery";
import { presentOpencodeSessionError, type OpencodeSessionErrorPresentation } from "../sync/session-error";
import type { ComposerSettingsSection } from "@/react-app/domains/settings/library";
import { THIS_COMPUTER_ID } from "@openwork/types/computer-picker";
import { ReactSessionComposer } from "@/react-app/domains/session/surface/composer/composer";
import { SessionHeaderComputerPicker } from "@/react-app/domains/session/surface/composer/session-computer-header";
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
import { useDesktopFeature } from "../status/use-desktop-feature";

export const MOVE_NEW_TASK_DRAFT_EVENT = "openwork:move-new-task-draft";

export type NewTaskComposerContext = {
  destination?: NewSessionDestination;
  draftSessionId?: string;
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
};

export type NewTaskComposerProps = {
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
};

export type NewTaskComposerHandoff = {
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
const emptyAgents = async (): Promise<Agent[]> => [];
const emptyCommands = async (): Promise<SlashCommandOption[]> => [];
const emptyFiles = async (): Promise<string[]> => [];
const FALLBACK_MODEL: ModelRef = { providerID: "", modelID: "" };

export function NewTaskComposer(props: NewTaskComposerProps) {
  const pasteLinks = useDesktopFeature("composerPasteLinks");
  const context = props.context;
  const draftOwnerKey = context?.draftOwnerKey ?? "legacy";
  const [initialState] = useState(() => props.initialComposer ?? (context?.draftOwnerKey ? useComposerStateStore.getState().sessions[draftOwnerKey] : undefined));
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
  const draftKey = (props.computerScope?.draftKey ?? context?.draftOwnerKey) || null;
  const computerWorkspaceId = (props.computerScope?.workspaceId ?? context?.destination?.workspaceId ?? workspaceId) || null;
  const computerClient = draftKey && computerWorkspaceId ? props.computerScope?.client ?? workspaceClient : null;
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
    if (!context?.draftOwnerKey || holder.frozen) return;
    useComposerStateStore.setState((state) => ({ sessions: {
      ...state.sessions,
      [holder.ownerKey]: snapshotComposerSessionState(holder.state),
    } }));
  }, [draftOwnerKey, props.draft, attachments, mentions, pastedText]);

  useEffect(() => {
    const holder = continuationHolderRef.current;
    holder.frozen = false;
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
      holder.frozen = true;
      if (context?.draftOwnerKey && !holder.consumed) {
        useComposerStateStore.setState((state) => ({ sessions: {
          ...state.sessions,
          [holder.ownerKey]: snapshotComposerSessionState(holder.state),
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
    ? async (): Promise<SkillCard[]> => {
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
          const freshStatus = freshServers.length ? null : "No MCP servers loaded.";
          setMcpServers(freshServers);
          setMcpStatuses(connect.mcpStatuses);
          setMcpStatus(freshStatus);
        });
        const servers = [...localServers, ...cachedConnect.mcpServers];
        const statuses = cachedConnect.mcpStatuses;
        const status = servers.length ? null : "No MCP servers loaded.";
        setMcpServers(servers);
        setMcpStatuses(statuses);
        setMcpStatus(status);
        return { servers, statuses, status };
      }
    : undefined;

  const listImportedPlugins = async (): Promise<CloudImportedPlugin[]> => {
    const pushId = ++pluginConnectPushRef.current;
    const scope = readCloudInventoryScope();
    const cachedConnect = (scope ? readCachedConnectCapabilities(scope) : null) ?? EMPTY_CONNECT_CAPABILITY_INVENTORY;
    const connectPromise = loadSessionConnectCapabilities();
    void connectPromise.then((connect) => {
      if (pluginConnectPushRef.current !== pushId) return;
      setImportedPlugins(connectPluginsForComposer(connect.plugins));
    });
    const plugins = connectPluginsForComposer(cachedConnect.plugins);
    setImportedPlugins(plugins);
    return plugins;
  };

  const handleInsertMention = (kind: ComposerMentionKind, value: string, nextDraft?: string) => {
    if (kind === "agent") {
      updateDraft(nextDraft ?? continuationHolderRef.current.state.draft.replace(/@([^\s@]*)$/, ""));
      context?.onSelectAgent(value);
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
    updateDraft(continuationHolderRef.current.state.draft.replace(`[pasted text ${pasted.label}]`, pasted.text));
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

  const handleRemoveAttachment = (id: string) => {
    const target = continuationHolderRef.current.state.attachments.find((item) => item.id === id);
    if (target) revokeAttachmentPreview(target);
    updateAttachments(continuationHolderRef.current.state.attachments.filter((item) => item.id !== id));
    updateDraft(continuationHolderRef.current.state.draft.replaceAll(`[attachment ${id}]`, ""));
  };

  const handleRunTask = async () => {
    if (submittingRef.current || props.busy || failedSubmission || (!props.draft.trim() && !attachments.length)) return;
    submittingRef.current = true;
    const submissionHolder = continuationHolderRef.current;
    const originalDraft = submissionHolder.state.draft;
    const revision = draftRevisionRef.current;
    const submitted = snapshotComposerSessionState({ ...submissionHolder.state, draft: originalDraft });
    const resolved = resolvePastedTextPlaceholders(originalDraft, submitted.pasteParts);
    setPendingSubmission(submitted);
    setSubmissionError(null);
    setDestinationError(null);
    if (draftKey && computerTarget.visible && (
      computerTarget.selectedId === THIS_COMPUTER_ID
      || computerTarget.lockedCode === "local_sandbox"
      || computerTarget.lockedCode === "local_sandbox_required"
    )) {
      usePendingComputerStore.getState().clear(draftKey);
    }
    try {
      const work = props.onRunTask(resolved, submitted.attachments, {
        destination: context?.destination,
        draftKey,
        submitted,
        getContinuation: () => snapshotComposerSessionState(submissionHolder.state),
        consume: () => {
          submissionHolder.consumed = true;
          submissionHolder.frozen = true;
          submissionHolder.state = emptyNewTaskComposerState();
          if (context?.draftOwnerKey) useComposerStateStore.getState().clearSession(context.draftOwnerKey);
          if (context?.workspaceId) clearSessionDraft(context.draftScope, context.workspaceId, context.draftSessionId);
        },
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

  const displayedSubmissionError = submissionError;
  const isGatewayProviderAuthFailure = displayedSubmissionError?.kind === "gateway-provider-authentication-failed"
    || displayedSubmissionError?.kind === "gateway-provider-permission-denied";

  return (
    <div>
    {destinationError ? <div role="alert" className="mb-2 text-sm text-red-11">{destinationError}</div> : null}
    {displayedSubmissionError ? <TaskRecovery title={isGatewayProviderAuthFailure ? displayedSubmissionError.title : displayedSubmissionError.kind === "generic" ? "Couldn’t send your message" : displayedSubmissionError.title}
      description={isGatewayProviderAuthFailure ? displayedSubmissionError.description : failedSubmission ? "Your unsent message is saved below." : "Your draft is still here. Try sending it again."}
      technicalDetails={displayedSubmissionError.technicalDetails} /> : null}
    {failedSubmission ? <button type="button" disabled={Boolean(props.draft || attachments.length)} className="mb-2 text-sm disabled:opacity-50" onClick={() => {
      restoreComposer(failedSubmission);
      setFailedSubmission(null);
    }}>Clear the current draft to restore the unsent message</button> : null}
    <SessionHeaderComputerPicker key={draftKey} target={computerTarget} />
    <ReactSessionComposer
      computerMentions={computerTarget.visible && !computerTarget.lockedReason ? {
        computers: computerTarget.computers,
        selectedId: computerTarget.selectedId,
        onSelect: computerTarget.select,
      } : undefined}
      inlineSuggestions={context?.inlineSuggestions}
      contextControl={context?.destination?.workspaceId && context.workspaceOptions ? <NewTaskDestinationMenu
        destination={context.destination}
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
      runModeControl={<WorkspaceRunModeMenu client={workspaceClient} workspaceId={workspaceId} busy={props.busy} />}
      sandboxModeControl={props.sandboxModeControl ?? <WorkspaceSandboxModePill client={workspaceClient} workspaceId={workspaceId} onOpenPermissions={() => context?.onOpenSettingsSection?.("permissions")} />}
      draft={props.draft}
      mentions={mentions}
      onDraftChange={handleDraftChange}
      onSend={handleRunTask}
      onSteer={noop}
      onQueue={noop}
      onStop={noop}
      busy={false}
      steering={false}
      submissionPreparing={props.busy || pendingSubmission !== null || failedSubmission !== null}
      submissionPreparingLabel={failedSubmission ? "Restore the unsent message before sending" : "Send"}
      queuedCount={0}
      disabled={Boolean(context?.modelUnavailable)}
      disabledReasons={["send_model_unavailable"]}
      preparingReasons={[
        ...(props.busy || pendingSubmission !== null ? ["send_creating_session" as const] : []),
        ...(failedSubmission !== null ? ["send_restore_unsent" as const] : []),
      ]}
      modelUnavailable={context?.modelUnavailable}
      modelUnavailableMessage={context?.modelUnavailableMessage}
      modelRecoveryScope={context?.modelRecoveryScope}
      organizationModelsEmpty={context?.organizationModelsEmpty}
      statusLabel=""
      modelPickerOpen={context?.modelPickerOpen ?? false}
      selectedModel={context?.selectedModel ?? FALLBACK_MODEL}
      modelOptions={context?.modelOptions}
      openWorkModelsEntitled={context?.openWorkModelsEntitled}
      openWorkModelsSyncing={context?.openWorkModelsSyncing}
      onRefreshOrganizationModels={context?.onRefreshOrganizationModels}
      onModelPickerOpenChange={context?.onModelPickerOpenChange ?? noop}
      onModelChange={context?.onModelChange ?? noop}
      attachments={attachments}
      onAttachFiles={handleAttachFiles}
      onRemoveAttachment={handleRemoveAttachment}
      attachmentsEnabled
      attachmentsDisabledReason={null}
      modelVariantLabel={context?.modelVariantLabel ?? ""}
      modelVariant={context?.modelVariant ?? null}
      modelBehaviorOptions={context?.modelBehaviorOptions}
      onModelVariantChange={context?.onModelVariantChange ?? noop}
      agentLabel={context?.agentLabel ?? t("session.default_agent")}
      selectedAgent={context?.selectedAgent ?? null}
      listAgents={context?.listAgents ?? emptyAgents}
      onSelectAgent={context?.onSelectAgent ?? noop}
      listCommands={context?.listCommands ?? emptyCommands}
      listSkills={listSkills}
      skills={skills}
      listMcp={listMcp}
      mcpServers={mcpServers}
      mcpStatus={mcpStatus}
      mcpStatuses={mcpStatuses}
      listImportedPlugins={listImportedPlugins}
      importedPlugins={importedPlugins}
      onOpenSettingsSection={context?.onOpenSettingsSection}
      recentFiles={[]}
      searchFiles={context?.searchFiles ?? emptyFiles}
      onInsertMention={handleInsertMention}
      pasteLinks={pasteLinks}
      onPasteText={handlePasteText}
      onUnsupportedFileLinks={handleUnsupportedFileLinks}
      pastedText={pastedText}
      onExpandPastedText={handleExpandPastedText}
      onRemovePastedText={handleRemovePastedText}
      flush={props.flush ?? true}
      draftScopeKey={context?.draftOwnerKey || `new-task:${workspaceId ?? "chat-first"}`}
    />
    </div>
  );
}

function revokeAttachmentPreview(attachment: { previewUrl?: string | undefined }) {
  if (!attachment.previewUrl) return;
  URL.revokeObjectURL(attachment.previewUrl);
}
