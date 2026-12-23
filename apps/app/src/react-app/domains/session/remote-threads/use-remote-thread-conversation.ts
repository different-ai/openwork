import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import type { UIMessage } from "ai"
import type { CloudChatFileInfo, CloudChatTurn } from "@openwork/types/den/remote-sessions"
import { createDenClient, readDenSettings } from "@/app/lib/den"
import { t } from "@/i18n"

import { latestUserMessageId, type RemoteReadOutcome, type RemoteTranscriptPage } from "@/lib/remote-session-thread"
import { CLOUD_OPEN_LIMIT, loadCloudChat } from "./cloud-chat-open"
import { cloudChatEpoch, currentCloudChat, peekCloudChat, type CloudChatSnapshot } from "./cloud-chat-snapshots"
import { mergeCloudLiveReply } from "./cloud-live-reply"
import { useCloudLiveReply } from "./use-cloud-live-reply"
import { remoteTranscriptToUIMessages } from "@/lib/remote-transcript-messages"
import { readRemoteThread, REMOTE_THREAD_PAGE_SIZE, sendRemoteFollowUp, stopRemoteThread } from "./remote-thread-actions"
import {
  refreshRemoteThreadStatus,
  fetchRemoteSessionTail,
  useRemoteThreadStore,
  useRemoteThreadTail,
  type RemoteThreadEntry,
} from "./remote-thread-store"
import { remoteThreadView } from "./remote-thread-view"
import { cloudTurnDigest } from "../chat/use-start-cloud-run"
import { getVerifiedDenIdentity, subscribeVerifiedDenIdentity, useDenAuth } from "@/react-app/kernel/den-auth-context"
import { remoteSessionRouteId } from "@/lib/remote-session-route"
import { cloudSessionDraftScope, getSessionDraft, useSessionDraftState } from "../sync/draft-store"
import { useDesktopFeature } from "../status/use-desktop-feature"
import {
  clearRemoteFollowUpDraftMessageId,
  remoteFollowUpDraftMessageId,
} from "./remote-draft-message-id"

export { REMOTE_THREAD_PAGE_SIZE }
export const REMOTE_THREAD_PAGE_MAX = 100
const READ_GAP_MS = 3_000
const RECENT_CLOUD_SNAPSHOT_MS = 1_000
const CLOUD_UNAVAILABLE = { kind: "error", code: "cloud_unavailable", get message() { return t("session.this_chat_isnt_available"); }, retryable: false } satisfies RemoteReadOutcome
const CLOUD_STATUS_DENIALS = new Set(["unknown_session", "session_access_denied", "openwork_web_access_required", "feature_disabled"])
const LIVE_FALLBACK_POLL_MS = 10_000
const CLOUD_EVENT_GAP_MS = 100
const RETRY_BASE_MS = 2_000
const RETRY_MAX_MS = 15_000
const MAX_AUTO_RETRIES = 6
const FOLLOW_SLACK_PX = 48
const REMOTE_DRAFT_WORKSPACE = "remote"

export function remoteTailIsStale(
  entry: Pick<RemoteThreadEntry, "status" | "activeSince" | "tailUpdatedAt">,
  tail?: Pick<RemoteTranscriptPage, "messageCount"> | null,
): boolean {
  if (
    typeof entry.status?.messageCount === "number"
    && typeof tail?.messageCount === "number"
    && entry.status.messageCount > tail.messageCount
  ) {
    return true
  }
  const latestSignal = Math.max(entry.status?.observedAt ?? 0, entry.activeSince ?? 0)
  if (latestSignal <= 0) return false
  return (entry.tailUpdatedAt ?? 0) < latestSignal
}

type FollowUp = { id: string; text: string; createdAt: number; files?: CloudChatFileInfo[] }

function pendingFollowUps(sent: FollowUp[], page: RemoteTranscriptPage, cloudChat?: boolean): FollowUp[] {
  const delivered = new Set(page.messages.filter((message) => message.role === "user")
    .map((message) => cloudChat ? message.id : message.text.trim()))
  const pending = sent.filter((followUp) => !delivered.has(cloudChat ? followUp.id : followUp.text))
  return pending.length === sent.length ? sent : pending
}

function userTurn(id: string, text: string, createdAt?: number): UIMessage {
  return {
    id,
    role: "user",
    ...(typeof createdAt === "number" ? { metadata: { opencode: { created: createdAt } } } : {}),
    parts: [{ type: "text", text }],
  }
}

function canAutoRetry(): boolean {
  if (typeof document !== "undefined" && document.visibilityState === "hidden") return false
  return typeof navigator === "undefined" || navigator.onLine !== false
}

function terminalCloudVersion(entry: RemoteThreadEntry): string | undefined {
  const status = entry.status
  if (entry.start.cloudChat && (status?.state === "idle" || status?.state === "error")) return status.version
}

export function useRemoteThreadConversation(entry: RemoteThreadEntry, selection?: {
  expectedBindingRevision: string | null | undefined
  refreshBinding?: () => Promise<unknown>
}) {
  const cloudChat = entry.start.cloudChat === true
  const liveSyncEnabled = useDesktopFeature("remoteSessionLiveSync") && !cloudChat
  const { verifiedIdentity } = useDenAuth()
  const draftScope = verifiedIdentity?.organizationId === entry.organizationId ? cloudSessionDraftScope(verifiedIdentity) : null
  const renderedAccount = cloudChat ? readDenSettings() : null
  const accountMatches = () => {
    if (!renderedAccount) return true
    if (!draftScope || cloudSessionDraftScope(getVerifiedDenIdentity()) !== draftScope) return false
    const current = readDenSettings()
    return current.authToken === renderedAccount.authToken && current.activeOrgId === renderedAccount.activeOrgId
      && current.baseUrl === renderedAccount.baseUrl && current.apiBaseUrl === renderedAccount.apiBaseUrl
  }
  const cloudSessionId = cloudChat && entry.start.target === "cloud" ? entry.start.sessionId ?? undefined : undefined
  const cloudAddress = cloudSessionId && draftScope ? { sessionId: cloudSessionId, scope: draftScope, org: entry.organizationId } : null
  const [limit, setLimit] = useState(REMOTE_THREAD_PAGE_SIZE)
  const [fetched, setFetched] = useState<(CloudChatSnapshot & { fromCache?: true }) | null>(() => {
    const seed = cloudAddress && peekCloudChat(cloudAddress)
    return seed ? { ...seed, fromCache: true } : null
  })
  const cached = cloudAddress && limit === CLOUD_OPEN_LIMIT && fetched?.fromCache ? peekCloudChat(cloudAddress) : null
  if (cached && fetched && cached.page !== fetched.page && cached.at >= fetched.at) {
    setFetched({ ...cached, fromCache: true })
  }
  const page = fetched?.page ?? null
  const pageFetchedAt = fetched?.at ?? 0
  const initialCloudRead = useRef(fetched ? { at: fetched.at, statusVersion: entry.status?.version, activeSince: entry.activeSince, count: fetched.page.messageCount } : null)
  const draftSessionId = remoteSessionRouteId(entry.start.key)
  const [now, setNow] = useState(() => Date.now())
  const turnStartedAt = cloudChat ? entry.activeSince ?? entry.firstSeenAt : entry.firstSeenAt
  const [stoppedTurn, setStoppedTurn] = useState<number | null>(null)
  const stoppedHere = stoppedTurn === turnStartedAt
  const view = remoteThreadView(entry.start, entry, now, stoppedHere)
  const useTail = liveSyncEnabled || entry.answerAttempt?.failure?.code === "stale_request"
  const streamedTail = useRemoteThreadTail(useTail ? entry.start.key : null)
  const [readError, setReadError] = useState<string | null>(null)
  const [readDenied, setReadDenied] = useState(false)
  const [sent, setSent] = useState<FollowUp[]>([])
  const { scopeKey, snapshot, save, clear } = useSessionDraftState(draftScope, REMOTE_DRAFT_WORKSPACE, draftSessionId)
  const [unsaved, setUnsaved] = useState<{ scopeKey: string; text: string } | null>(null)
  const draft = unsaved?.scopeKey === scopeKey ? unsaved.text : snapshot?.text ?? ""
  const draftRevision = useRef(0)
  const sendInFlight = useRef(false)
  const tailIsFresher = Boolean(streamedTail) && (!page || (entry.tailUpdatedAt ?? 0) >= pageFetchedAt)
  const cloudUnavailable = cloudChat && (readDenied || CLOUD_STATUS_DENIALS.has(entry.status?.error?.code ?? "")
    || !cloudAddress || (!cached && !currentCloudChat(cloudAddress)))
  const activePage = cloudUnavailable ? null : useTail && limit <= REMOTE_THREAD_PAGE_SIZE
    ? (tailIsFresher ? streamedTail : (page ?? streamedTail))
    : (page ?? streamedTail)

  function setDraft(text: string) {
    draftRevision.current += 1
    if (!text.trim()) clearRemoteFollowUpDraftMessageId(draftScope, entry.start.key)
    const result = text ? save({ text, mode: "prompt" }) : clear()
    setUnsaved(result.status === "saved" ? null : { scopeKey, text })
  }

  const [sending, setSending] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const latest = useRef({ entry, limit, liveSyncEnabled, selection, started: view.started, cloudAddress, renderedAccount, accountMatches })
  latest.current = { entry, limit, liveSyncEnabled, selection, started: view.started, cloudAddress, renderedAccount, accountMatches }
  const reads = useRef<{ inflight: AbortController | null; again: boolean; hasPage: boolean; lastAt: number; mounted: boolean; timer?: number; retryCount: number; terminalCloudVersion?: string }>({
    inflight: null,
    again: false,
    hasPage: page !== null,
    lastAt: 0,
    mounted: true,
    retryCount: 0,
  })
  const scroller = useRef<HTMLDivElement>(null)
  const following = useRef(true)
  const draftRef = useRef(draft)
  draftRef.current = draft
  const currentScope = useRef(scopeKey)
  currentScope.current = scopeKey

  useEffect(() => {
    if (view.state !== "running") return
    const interval = window.setInterval(() => setNow(Date.now()), 1_000)
    return () => window.clearInterval(interval)
  }, [view.state])

  const read = useCallback(async function read(forceRunnerRead = false): Promise<void> {
    const state = reads.current
    if (!state.mounted) return
    initialCloudRead.current = null
    if (state.inflight && !state.inflight.signal.aborted) {
      state.again = true
      return
    }
    window.clearTimeout(state.timer)
    state.again = false
    const controller = new AbortController()
    state.inflight = controller
    state.lastAt = Date.now()
    let retryDelayMs: number | null = null
    try {
      const { entry: currentEntry, limit: currentLimit, liveSyncEnabled: useLiveSync, cloudAddress: address, renderedAccount: account, accountMatches: isCurrentAccount } = latest.current
      if (useLiveSync && !forceRunnerRead && currentLimit <= REMOTE_THREAD_PAGE_SIZE) {
        const tail = await fetchRemoteSessionTail(currentEntry.start.key, controller.signal)
        if (controller.signal.aborted || !state.mounted) return
        if (tail) {
          state.retryCount = 0
          setFetched({ page: tail, at: Date.now() })
          setReadError(null)
          setSent((current) => pendingFollowUps(current, tail, currentEntry.start.cloudChat))
          const updatedEntry = useRemoteThreadStore.getState().threads[currentEntry.start.key] ?? currentEntry
          if (!remoteTailIsStale(updatedEntry, tail)) return
        }
      }
      const token = account?.authToken?.trim()
      const cloud = currentEntry.start.cloudChat === true
      const verified = account && token && address && isCurrentAccount() && currentCloudChat(address)
        ? { account, token, address, epoch: cloudChatEpoch(address) }
        : null
      let outcome = cloud && !verified ? CLOUD_UNAVAILABLE
        : verified && currentLimit === CLOUD_OPEN_LIMIT ? await loadCloudChat(createDenClient({
          baseUrl: verified.account.baseUrl, apiBaseUrl: verified.account.apiBaseUrl, token: verified.token,
        }), verified.address, controller.signal)
        : await readRemoteThread(currentEntry, { limit: currentLimit, signal: controller.signal })
      if (controller.signal.aborted || !state.mounted) return
      if (verified && (!isCurrentAccount() || !currentCloudChat(verified.address))) outcome = CLOUD_UNAVAILABLE
      else if (verified && outcome.kind === "page" && verified.epoch !== cloudChatEpoch(verified.address)) {
        outcome = { kind: "error", code: "stale_cloud_read", message: t("session.couldnt_refresh_this_chat_try_again"), retryable: true }
      }
      state.hasPage = outcome.kind === "page"
      if (outcome.kind === "page") {
        if (verified) {
          setReadDenied(false)
          state.terminalCloudVersion = terminalCloudVersion(currentEntry)
        }
        state.retryCount = 0
        const fetchedAt = Date.now()
        setFetched({ page: outcome.page, at: fetchedAt })
        if (useLiveSync && currentLimit <= REMOTE_THREAD_PAGE_SIZE) {
          useRemoteThreadStore.getState().setTail(currentEntry.start.key, outcome.page, fetchedAt)
        }
        setReadError(null)
        setSent((current) => pendingFollowUps(current, outcome.page, currentEntry.start.cloudChat))
      } else if (outcome.kind === "pending") {
        if (!useLiveSync && state.retryCount < MAX_AUTO_RETRIES && canAutoRetry()) {
          state.retryCount += 1
          retryDelayMs = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.min(3, state.retryCount - 1))
          setReadError(null)
        } else {
          setReadError(t("session.remote_task_read_failed"))
        }
      } else {
        if (cloud && !outcome.retryable) {
          setReadDenied(true)
          setFetched(null)
          setSent([])
        }
        setReadError(outcome.message || t("session.remote_task_read_failed"))
        if (!useLiveSync && outcome.retryable && state.retryCount < MAX_AUTO_RETRIES && canAutoRetry()) {
          state.retryCount += 1
          retryDelayMs = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.min(3, state.retryCount - 1))
        }
      }
    } finally {
      if (state.inflight === controller) {
        state.inflight = null
        if (state.mounted && !controller.signal.aborted) {
          if (state.again) {
            state.again = false
            const current = latest.current
            const currentTail = useRemoteThreadStore.getState().tailsByKey[current.entry.start.key] ?? null
            if (!current.liveSyncEnabled || remoteTailIsStale(current.entry, currentTail)) {
              const gap = current.entry.start.cloudChat ? CLOUD_EVENT_GAP_MS : READ_GAP_MS
              state.timer = window.setTimeout(() => void read(current.liveSyncEnabled), Math.max(0, state.lastAt + gap - Date.now()))
            }
          } else if (retryDelayMs !== null && canAutoRetry()) {
            state.timer = window.setTimeout(() => void read(), retryDelayMs)
          }
        }
      }
    }
  }, [])

  useEffect(() => {
    const state = reads.current
    state.mounted = true
    let statusTimer: number | undefined
    let liveTimer: number | undefined
    let reconnectTimer: number | undefined
    let lastReconnectAt = -Infinity
    const wakeIdleStatus = () => {
      if (!canAutoRetry()) return
      const current = latest.current.entry
      if ((current.status?.state !== "idle" && current.status?.state !== "error") || current.version === null) return
      refreshRemoteThreadStatus(current.start.key)
    }
    const reconnect = () => {
      if (!canAutoRetry()) {
        window.clearTimeout(reconnectTimer)
        lastReconnectAt = -Infinity
        window.clearTimeout(state.timer)
        if (state.inflight && !state.inflight.signal.aborted) {
          state.hasPage = false
          state.inflight.abort()
        }
        return
      }
      if (Date.now() - lastReconnectAt < READ_GAP_MS) return
      lastReconnectAt = Date.now()
      wakeIdleStatus()
      const current = latest.current.entry
      if (state.hasPage && current.status?.state !== "running" && terminalCloudVersion(current) === state.terminalCloudVersion) return
      reconnectTimer = window.setTimeout(() => {
        if (!canAutoRetry() || (state.inflight && !state.inflight.signal.aborted) || Date.now() - state.lastAt < READ_GAP_MS) return
        state.retryCount = 0
        void read(true)
      }, Math.max(0, state.lastAt + READ_GAP_MS - Date.now()))
    }
    if (cloudChat) {
      window.addEventListener("online", reconnect)
      window.addEventListener("offline", reconnect)
      document.addEventListener("visibilitychange", reconnect)
      statusTimer = window.setInterval(() => {
        if (Date.now() - (latest.current.entry.checkedAt ?? 0) >= 30_000) wakeIdleStatus()
      }, 30_000)
      liveTimer = window.setInterval(() => {
        if (latest.current.entry.status?.state !== "running" || !canAutoRetry() || state.inflight) return
        if (Date.now() - state.lastAt >= LIVE_FALLBACK_POLL_MS) void read(true)
      }, LIVE_FALLBACK_POLL_MS)
    }
    return () => {
      state.mounted = false
      state.inflight?.abort()
      window.clearTimeout(state.timer)
      window.clearTimeout(reconnectTimer)
      window.clearInterval(statusTimer)
      window.clearInterval(liveTimer)
      window.removeEventListener("online", reconnect)
      window.removeEventListener("offline", reconnect)
      document.removeEventListener("visibilitychange", reconnect)
    }
  }, [cloudChat, entry.start.key, read])

  const staleTail = remoteTailIsStale(entry, streamedTail)
  const tailUpdatedAt = entry.tailUpdatedAt ?? 0
  const liveActive = view.state === "running" || view.state === "waiting"
  const refreshAt = cloudChat ? 0 : pageFetchedAt
  const statusVersion = cloudChat ? entry.status?.version : entry.version
  const cloudMessageCount = cloudChat ? entry.status?.messageCount : null
  const cloudActiveSince = cloudChat ? entry.activeSince : null
  const cloudWaiting = cloudChat && view.waitingFor !== null

  useEffect(() => {
    if (cloudChat) {
      if (!view.started) return
      const state = reads.current
      const timer = window.setTimeout(() => {
        const initial = initialCloudRead.current
        initialCloudRead.current = null
        if (initial && !cloudWaiting && limit === CLOUD_OPEN_LIMIT && Date.now() - initial.at < RECENT_CLOUD_SNAPSHOT_MS
          && initial.statusVersion === statusVersion && initial.activeSince === cloudActiveSince
          && (typeof cloudMessageCount !== "number" || (typeof initial.count === "number" && cloudMessageCount <= initial.count))) {
          const address = latest.current.cloudAddress
          if (address && peekCloudChat(address)) return
        }
        if (canAutoRetry()) void read(true)
      }, Math.max(0, state.lastAt + CLOUD_EVENT_GAP_MS - Date.now()))
      return () => window.clearTimeout(timer)
    }
    if (liveSyncEnabled) {
      if (limit > REMOTE_THREAD_PAGE_SIZE) {
        if (view.started) void read(true)
        return
      }
      if (!streamedTail) {
        void read(false)
        return
      }
      if (!view.started) return
      if (staleTail) {
        const wait = reads.current.lastAt === 0 ? 0 : Math.max(0, reads.current.lastAt + READ_GAP_MS - Date.now())
        const timer = window.setTimeout(() => void read(true), wait)
        return () => window.clearTimeout(timer)
      }
      if (!liveActive) return
      const timer = window.setTimeout(() => {
        if (canAutoRetry()) void read(true)
      }, LIVE_FALLBACK_POLL_MS)
      return () => window.clearTimeout(timer)
    }
    if (!view.started) return
    const wait = reads.current.lastAt === 0 ? 0 : Math.max(0, reads.current.lastAt + READ_GAP_MS - Date.now())
    const timer = window.setTimeout(() => void read(), wait)
    return () => window.clearTimeout(timer)
  }, [cloudChat, liveSyncEnabled, statusVersion, cloudMessageCount, cloudActiveSince, cloudWaiting, view.started, limit, streamedTail, staleTail, liveActive, tailUpdatedAt, refreshAt, read])

  const transcript = activePage?.messages ?? []
  const running = view.state === "running"
  const liveReply = useCloudLiveReply({
    entry, address: cloudAddress, account: renderedAccount,
    enabled: running && !cloudUnavailable && !readError && !stopping && !stoppedHere,
  })
  const prompt = entry.start.prompt?.trim() ?? ""
  const { activeSince } = entry
  const projectedMessages = useMemo(() => {
    if (cloudUnavailable) return []
    const options = { running: running || view.waitingFor !== null, cloudSessionId }
    const shown = activePage ? remoteTranscriptToUIMessages(activePage.messages, options) : []
    const pendingSent = activePage ? pendingFollowUps(sent, activePage, cloudChat) : sent
    return [
      ...(activePage ? shown : prompt ? [userTurn(`${entry.start.key}:prompt`, prompt, activeSince ?? undefined)] : []),
      ...pendingSent.flatMap(({ id, text, createdAt, files }) => files && cloudSessionId
        ? remoteTranscriptToUIMessages([{ id, role: "user", text, createdAt, files, completedAt: null, steps: 0, error: null, parts: [] }], options)
        : [userTurn(id, text, createdAt)]),
    ]
  }, [activePage, running, view.waitingFor, entry.start.key, prompt, sent, cloudChat, activeSince, cloudSessionId, cloudUnavailable])
  const messages = useMemo(() => mergeCloudLiveReply(projectedMessages, liveReply), [projectedMessages, liveReply])

  useLayoutEffect(() => {
    const element = scroller.current
    if (element && following.current) element.scrollTop = element.scrollHeight
  }, [messages])

  const onScroll = useCallback((element: HTMLElement) => {
    following.current = element.scrollHeight - element.scrollTop - element.clientHeight <= FOLLOW_SLACK_PX
  }, [])

  async function sendFollowUp() {
    const text = draft.trim()
    if (!text || !view.started || sendInFlight.current || !accountMatches()) return
    const revision = draftRevision.current
    const messageId = remoteFollowUpDraftMessageId(draftScope, entry.start.key, text)
    sendInFlight.current = true
    setSending(true)
    setActionError(null)
    const failure = await sendRemoteFollowUp(entry, text, messageId, selection?.expectedBindingRevision)
    sendInFlight.current = false
    setSending(false)
    if (currentScope.current !== scopeKey || !accountMatches()) return
    if (failure) {
      if (failure.code === "binding_changed") void selection?.refreshBinding?.()
      setActionError(failure.message)
      return
    }
    clearRemoteFollowUpDraftMessageId(draftScope, entry.start.key)
    const storedDraft = getSessionDraft(draftScope, REMOTE_DRAFT_WORKSPACE, draftSessionId)?.text
    if (draftRevision.current === revision && draftRef.current.trim() === text && (storedDraft === undefined || storedDraft.trim() === text)) setDraft("")
    recordFollowUp(messageId, text)
  }

  function recordFollowUp(messageId: string, text: string, files?: CloudChatFileInfo[]) {
    following.current = true
    const sentAt = Date.now()
    setSent((current) => [...current, {
      id: cloudChat ? messageId : `follow-up:${sentAt}`, text, createdAt: sentAt,
      ...(files?.length ? { files } : {}),
    }])
    if (cloudChat) void read(true)
  }

  async function sendCloudTurn(turn: CloudChatTurn): Promise<void> {
    const { prompt, files, agent, model, promptContext } = turn
    const accountChanged = () => new Error(t("session.your_openwork_account_changed_return_to_the"))
    if (!cloudSessionId || !latest.current.started) throw new Error(t("session.wait_for_the_cloud_chat_to_start"))
    if (!prompt.trim()) throw new Error(t("session.enter_a_message_to_send_in_cloud"))
    if (sendInFlight.current) throw new Error(t("session.this_message_is_already_being_sent_wait"))
    let changed = false
    const isCurrent = () => !changed && reads.current.mounted && currentScope.current === scopeKey
      && latest.current.entry.start.key === entry.start.key && accountMatches()
    if (!isCurrent()) throw accountChanged()
    const unsubscribe = subscribeVerifiedDenIdentity(() => { if (!accountMatches()) changed = true })
    sendInFlight.current = true
    setSending(true)
    setActionError(null)
    try {
      const digest = await cloudTurnDigest(turn)
      if (!isCurrent()) throw accountChanged()
      const messageId = remoteFollowUpDraftMessageId(draftScope, entry.start.key, `cloud-turn:${digest}`)
      const current = latest.current
      const failure = await sendRemoteFollowUp(current.entry, prompt, messageId, selection?.expectedBindingRevision, { files, agent, model, promptContext })
      if (!isCurrent()) throw accountChanged()
      if (failure) {
        if (failure.code === "binding_changed") void latest.current.selection?.refreshBinding?.()
        throw new Error(failure.message)
      }
      clearRemoteFollowUpDraftMessageId(draftScope, entry.start.key)
      recordFollowUp(messageId, prompt, files?.map(({ name, mime, path }) => path === undefined ? { name, mime } : { name, mime, path }))
    } catch (error) {
      if (isCurrent()) setActionError(error instanceof Error ? error.message : t("session.couldnt_send_your_message_try_again"))
      throw error
    } finally {
      unsubscribe()
      sendInFlight.current = false
      if (reads.current.mounted) setSending(false)
    }
  }

  async function stop() {
    setStopping(true)
    setActionError(null)
    const userId = cloudChat ? messages.findLast((message) => message.role === "user")?.id : latestUserMessageId(transcript)
    const failure = await stopRemoteThread(entry, userId)
    setStopping(false)
    if (failure) setActionError(failure.message)
    else setStoppedTurn(turnStartedAt)
    if (cloudChat) void read(true)
  }

  const refresh = useCallback(() => read(true), [read])

  return {
    view, page: activePage, transcript, messages, running, readError: cloudUnavailable ? CLOUD_UNAVAILABLE.message : readError, read: refresh, limit, setLimit,
    draft, setDraft, draftRef, sending, stopping, actionError, sendFollowUp, sendCloudTurn, stop, scroller, onScroll,
  }
}
