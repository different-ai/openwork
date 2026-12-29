import { useCallback, useMemo, useRef, useState } from "react"
import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query"
import type { SessionStatus } from "@opencode-ai/sdk/v2/client"
import type { UIMessage } from "ai"
import type { CloudChatTurn } from "@openwork/types/den/remote-sessions"

import { isDenSessionSnapshotCurrent, readDenSettings } from "@/app/lib/den"
import { createPromptMessageID, unwrap } from "@/app/lib/opencode"
import type { PromptDelivery } from "@/app/lib/opencode-v2-adapter"
import type { ComposerDraft } from "@/app/types"
import { toast } from "@/components/ui/sonner"
import { t } from "@/i18n"
import { remoteSessionRouteId } from "@/lib/remote-session-route"
import { cloudSendError, cloudTurnAgent } from "@/react-app/kernel/cloud-chat-send"
import { getVerifiedDenIdentity } from "@/react-app/kernel/den-auth-context"
import { useCloudComposerOptions } from "../chat/cloud-composer-options"
import { prepareCloudDraft } from "../chat/cloud-draft"
import { useCloudFolderReview } from "../chat/cloud-folder"
import { attachWorkspaceCopies, workspaceMentions, type CloudWorkspaceFiles } from "../chat/cloud-workspace-files"
import { applyCloudChatUpdate, cloudArchiveKey, readCloudChatArchived, writeCloudChatArchived } from "../sidebar/cloud-chats"
import { resolvePastedTextPlaceholders } from "../surface/composer/pasted-text"
import { getQueuedSendGeneration } from "../surface/queued-drain-machine"
import { sendWithRevertRollback } from "../surface/safe-edit-resend"
import { getSessionModelSelection } from "../surface/session-model-store"
import type { ComposerSessionState } from "../surface/composer-state-store"
import type { SessionSurfaceProps } from "../surface/session-surface"
import { cloudSessionDraftScope } from "../sync/draft-store"
import { applySessionRevert, applySessionUnrevert, statusKey, transcriptKey } from "../sync/session-sync"
import { trackTaskTurn, withTaskTurnInterruption } from "../sync/task-turn-analytics"
import { useCloudChatComputerSelection } from "./cloud-chat-computer-picker"
import type { RemoteHelperNavigation } from "./remote-session-surface"
import { sendRemoteFollowUp, stopRemoteThread } from "./remote-thread-actions"
import type { RemoteThreadEntry } from "./remote-thread-store"

type CloudComposerNavigation = RemoteHelperNavigation & Pick<SessionSurfaceProps, "onOpenSettingsSection" | "onOpenLibraryDetail"> & {
  onOpenConnect?: SessionSurfaceProps["onOpenConnect"]
}

type CloudSurfaceInput = {
  entry: RemoteThreadEntry
  scope: string
  navigation: CloudComposerNavigation
  workspaceId: string
  sessionId: string
  baseUrl: string
  client: ReturnType<typeof import("@/app/lib/opencode-v2-adapter").createClientV2>
  onOpenChat?: (id: string) => void
}

type FileReview = { paths: string[]; resolve: (confirmed: boolean) => void }

const noop = () => undefined

export function cloudComposerState(draft: ComposerDraft): ComposerSessionState {
  const mentions: ComposerSessionState["mentions"] = {}
  const pasteParts: ComposerSessionState["pasteParts"] = []
  for (const part of draft.parts) {
    if (part.type === "file") mentions[part.path] = "file"
    if (part.type === "paste") pasteParts.push({ id: part.id, label: part.label, text: part.text, lines: part.lines })
  }
  return { draft: draft.text, attachments: draft.attachments, mentions, pasteParts, revertMessageId: draft.revertMessageId ?? null }
}

export async function prepareCloudSurfaceTurn(
  state: ComposerSessionState,
  resolvePrompt: ReturnType<typeof useCloudComposerOptions>["resolvePrompt"],
  options: Pick<CloudChatTurn, "agent" | "model">,
): Promise<CloudChatTurn> {
  const expanded = resolvePastedTextPlaceholders(state.draft, state.pasteParts)
  const { text, promptContext } = await resolvePrompt(state, expanded)
  return {
    ...await prepareCloudDraft(state, text),
    ...options,
    ...(promptContext ? { promptContext } : {}),
  }
}

export async function dispatchCloudSurfaceTurn(input: {
  entry: RemoteThreadEntry
  turn: CloudChatTurn
  messageId: string
  expectedBindingRevision: string | null
  delivery?: PromptDelivery
  onBindingChanged?: () => void
}) {
  const { entry, turn, messageId, expectedBindingRevision } = input
  const failure = await sendRemoteFollowUp(entry, turn.prompt, messageId, expectedBindingRevision, turn, input.delivery)
  if (!failure) return
  if (failure.code === "binding_changed") input.onBindingChanged?.()
  throw cloudSendError(failure, messageId)
}

export function useCloudSurfaceProps({ entry, scope, navigation, workspaceId, sessionId, baseUrl, client, onOpenChat }: CloudSurfaceInput) {
  const account = readDenSettings()
  const draftKey = JSON.stringify(["cloud-thread", scope, entry.start.key])
  const cloud = useCloudComposerOptions(true, draftKey, sessionId)
  const { settings } = cloud
  const selection = useCloudChatComputerSelection(sessionId, entry.organizationId)
  const [developerMode] = useState(() => typeof window !== "undefined" && window.localStorage.getItem("openwork.developerMode") === "1")
  const [sending, setSending] = useState(false)
  const [fileReview, setFileReview] = useState<FileReview | null>(null)
  const folder = useCloudFolderReview()
  const pendingReview = useRef<FileReview | null>(null)
  const inFlight = useRef(false)
  const mounted = useRef(false)
  const latestSelection = useRef(selection)
  latestSelection.current = selection
  const mount = useCallback((node: HTMLDivElement | null) => {
    if (!node) return
    mounted.current = true
    return () => {
      mounted.current = false
      pendingReview.current?.resolve(false)
      pendingReview.current = null
    }
  }, [])
  const finishReview = (confirmed: boolean) => {
    pendingReview.current?.resolve(confirmed)
    pendingReview.current = null
    setFileReview(null)
  }
  const { data: transcript } = useQuery<UIMessage[]>({ queryKey: transcriptKey(workspaceId, sessionId), queryFn: skipToken })
  const { data: status } = useQuery<SessionStatus>({ queryKey: statusKey(workspaceId, sessionId), queryFn: skipToken })
  const queryClient = useQueryClient()
  const { data: archived } = useQuery({
    queryKey: cloudArchiveKey(scope, baseUrl, sessionId),
    queryFn: ({ signal }) => readCloudChatArchived(baseUrl, sessionId, signal),
  })
  const recentFiles = useMemo(() => [...new Set((transcript ?? []).flatMap(message => message.role === "user"
    ? message.parts.flatMap(part => part.type === "file" && part.filename ? [part.filename] : []) : []))].reverse(), [transcript])
  const workspaceFiles: CloudWorkspaceFiles | null = navigation.cloudFiles?.client && navigation.cloudFiles.workspaceId ? navigation.cloudFiles : null
  const isCurrent = () => mounted.current && isDenSessionSnapshotCurrent(account) && cloudSessionDraftScope(getVerifiedDenIdentity()) === scope
  const assertCurrent = () => {
    if (!isCurrent()) throw new Error(t("session.your_openwork_account_changed_return_to_the"))
  }
  const unavailable = entry.stale || entry.status?.error?.code === "session_access_denied" || entry.status?.error?.code === "unknown_session"
  const cloudSendBlockedReason = unavailable ? t("session.cant_reach_this_chat_reconnect_before_sending")
    : selection.binding.isError ? t("session.couldnt_verify_the_computer_selection_refresh")
    : selection.expectedBindingRevision === undefined ? t("session.wait_for_cloud_to_verify_the_computer")
    : !cloud.ready ? cloud.error ?? t("session.the_cloud_chat_model_isnt_ready_yet")
    : null

  async function revert(messageID: string) {
    assertCurrent()
    const reverted = unwrap(await client.session.revert({ sessionID: sessionId, messageID }))
    if (isCurrent()) applySessionRevert(workspaceId, reverted)
  }

  async function unrevert() {
    assertCurrent()
    unwrap(await client.session.unrevert({ sessionID: sessionId }))
    if (isCurrent()) applySessionUnrevert(workspaceId, sessionId)
  }

  async function interrupt() {
    assertCurrent()
    return withTaskTurnInterruption(baseUrl, sessionId, "superseded", async () => {
      return unwrap(await client.session.abort({ sessionID: sessionId }))
    })
  }

  const onStop = async () => {
    assertCurrent()
    const messageId = transcript?.findLast(message => message.role === "user")?.id
    const failure = await stopRemoteThread(entry, messageId)
    if (failure) throw new Error(failure.message)
  }

  const onSendDraft: SessionSurfaceProps["onSendDraft"] = async (draft, target, onPrepared, agent, origin = "composer", onTurnStarted, delivery) => {
    if (target !== sessionId || !isCurrent() || (!draft.text.trim() && !draft.attachments.length)) {
      return { outcome: "cancelled", reason: "context_changed" }
    }
    if (inFlight.current) throw new Error(t("session.this_message_is_already_being_sent_wait"))
    if (cloudSendBlockedReason) throw new Error(cloudSendBlockedReason)
    if (draft.mode !== "prompt") throw new Error(t("session.cloud_chats_accept_prompts_not_shell_commands"))
    const expectedRevision = delivery ? delivery.expectedBindingRevision : selection.expectedBindingRevision
    if (expectedRevision === undefined) throw new Error(t("common.couldnt_verify_the_computer_selection_check_it"))
    const generation = getQueuedSendGeneration(sessionId)
    const assertSendCurrent = () => {
      assertCurrent()
      if (getQueuedSendGeneration(sessionId) !== generation) throw new Error("Send cancelled by Stop.")
    }
    const messageId = draft.messageId ?? createPromptMessageID()
    inFlight.current = true
    setSending(true)
    try {
      const submitted = cloudComposerState(draft)
      const paths = workspaceMentions(submitted, recentFiles)
      let prepared = submitted
      if (paths.length) {
        if (!workspaceFiles) throw new Error(t("common.attach_these_files_from_your_device_before"))
        const confirmed = await new Promise<boolean>((resolve) => {
          pendingReview.current = { paths, resolve }
          setFileReview(pendingReview.current)
        })
        if (!confirmed) return { outcome: "cancelled", reason: mounted.current ? "context_changed" : "unmounted" }
        assertSendCurrent()
        prepared = await attachWorkspaceCopies(submitted, paths, workspaceFiles)
      }
      const selected = getSessionModelSelection(sessionId)?.model
      const model: CloudChatTurn["model"] = selected && settings.modelOptions.some(option => option.providerID === selected.providerID && option.modelID === selected.modelID)
        ? { providerId: "openwork", modelId: selected.modelID }
        : cloud.turn.model
      const turn = await prepareCloudSurfaceTurn(prepared, cloud.resolvePrompt, { agent: cloudTurnAgent(agent ?? cloud.turn.agent), model })
      assertSendCurrent()
      if (latestSelection.current.expectedBindingRevision !== expectedRevision) {
        throw new Error(t("session.the_computer_selection_changed_check_it_before"))
      }
      if (await readCloudChatArchived(baseUrl, sessionId)) {
        throw new Error(t("common.this_session_is_archived_restore_it_before"))
      }
      await sendWithRevertRollback({
        assertCurrent: assertSendCurrent,
        revertMessageId: draft.revertMessageId,
        abort: interrupt,
        revert,
        unrevert,
        onUnrevertError: () => toast.error(t("session.restore_failed")),
        prompt: async () => {
          assertSendCurrent()
          if (latestSelection.current.expectedBindingRevision !== expectedRevision) {
            throw new Error(t("session.the_computer_selection_changed_check_it_before"))
          }
          onPrepared?.(turn.prompt)
          const tracked = trackTaskTurn({ baseUrl, sessionId, draft: { ...draft, messageId }, origin,
            model: turn.model ? { providerID: turn.model.providerId, modelID: turn.model.modelId } : undefined,
            workspaceType: "cloud", textLength: turn.prompt.length })
          onTurnStarted?.(tracked)
          await tracked.send(() => dispatchCloudSurfaceTurn({ entry, turn, messageId, expectedBindingRevision: expectedRevision, delivery: delivery?.delivery,
            onBindingChanged: () => { if (isCurrent()) void latestSelection.current.refreshBinding?.() },
          }))
        },
      })
      return { outcome: "sent", bypassed: true }
    } finally {
      inFlight.current = false
      if (mounted.current) setSending(false)
    }
  }

  const surface = {
    ...settings,
    draftScope: scope,
    draftStorage: { workspaceId: "remote", sessionId: remoteSessionRouteId(entry.start.key) },
    isControlTarget: true,
    developerMode,
    modelLabel: settings.modelOptions.find(option => option.modelID === settings.selectedModel.modelID)?.title ?? "OpenWork",
    onModelClick: () => settings.onModelPickerOpenChange(true),
    providerConnectedCount: settings.modelOptions.length,
    cloudSendBlockedReason,
    cloudMcpSubmissionState: { status: "idle", issue: null, attempt: 0, maxAttempts: 0 } satisfies SessionSurfaceProps["cloudMcpSubmissionState"],
    onOpenConnect: navigation.onOpenConnect ?? noop,
    onOpenSettingsSection: navigation.onOpenSettingsSection,
    onOpenLibraryDetail: navigation.onOpenLibraryDetail,
    onDraftChange: noop,
    attachmentsEnabled: true,
    attachmentsDisabledReason: null,
    folderAttachments: folder.review,
    recentFiles,
    searchFiles: workspaceFiles ? async (query: string) => (await workspaceFiles.searchFiles(query))
      .filter(path => !path.endsWith("/") && !recentFiles.includes(path)) : settings.searchFiles,
    sessionTitle: entry.status?.title && entry.status.title !== "Remote session" ? entry.status.title : entry.start.title,
    archived,
    onRestoreSession: async () => {
      try {
        assertCurrent()
        await writeCloudChatArchived(baseUrl, sessionId, false)
        if (isCurrent()) applyCloudChatUpdate(queryClient, scope, { baseUrl, scope: workspaceId, orgId: entry.organizationId }, sessionId, { time: { archived: 0 } })
      } catch {
        if (isCurrent()) toast.error(t("session.restore_failed"))
      }
    },
    onSendDraft,
    readPromptBindingRevision: () => latestSelection.current.expectedBindingRevision,
    onStop,
    onRevertToMessage: async (messageId: string, target: string) => {
      if (target !== sessionId) return false
      try {
        await interrupt()
        await revert(messageId)
        return isCurrent()
      } catch {
        if (isCurrent()) toast.error(t("session.revert_failed"))
        return false
      }
    },
    onRestoreRevertedSession: async (target: string) => {
      if (target !== sessionId) return false
      try {
        await unrevert()
        return isCurrent()
      } catch {
        if (isCurrent()) toast.error(t("session.restore_failed"))
        return false
      }
    },
    onForkAtMessage: onOpenChat ? async (messageId: string | null, target: string, isForkCurrent: () => boolean) => {
      if (target !== sessionId || !isForkCurrent()) return
      assertCurrent()
      const forked = unwrap(await client.session.fork({ sessionID: sessionId, messageID: messageId ?? undefined }))
      if (isCurrent() && isForkCurrent()) onOpenChat(forked.id)
    } : undefined,
  }
  return { surface, selection, busy: sending || (status !== undefined && status.type !== "idle"), unavailable, fileReview, finishReview, folderDialog: folder.dialog, mount }
}
