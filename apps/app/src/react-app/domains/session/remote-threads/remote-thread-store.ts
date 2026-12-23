import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from "react"
import { denSettingsChangedEvent } from "@/app/lib/den-session-events"
import { getVerifiedDenIdentity, subscribeVerifiedDenIdentity } from "@/react-app/kernel/den-auth-context"
import type { DynamicToolUIPart } from "ai"
import { create } from "zustand"
import { useShallow } from "zustand/react/shallow"
import {
  REMOTE_SESSION_STATUS_THREADS_MAX,
  REMOTE_SESSION_STATUS_WAIT_MAX_MS,
  type RemoteSessionAnswerInput,
  type RemoteSessionStatusResult,
  type RemoteSessionThreadStatus,
} from "@openwork/types/automations"
import type { BoundRemoteSession } from "@openwork/types/den/remote-sessions"

import { createDenClient, DenApiError, readDenSettings } from "@/app/lib/den"
import {
  mergeRemoteThreadStart,
  parseRemoteRead,
  remoteFollowUpMatches,
  remoteThreadKey,
  type RemoteThreadFollowUp,
  type RemoteThreadStart,
  type RemoteTranscriptPage,
} from "@/lib/remote-session-thread"
import type { RemoteAnswerFailure } from "@/lib/remote-session-answers"
import { remoteThreadFollowUpsInPart } from "@/lib/remote-thread-starts"
import { clearCloudChats } from "./cloud-chat-snapshots"
import { clearRemoteHelperOrigins, rememberRemoteHelperOrigin, remoteHelperOrigin } from "./remote-helper-navigation"
import { clearRemoteDraftMessageIds } from "./remote-draft-message-id"

const WAIT_MS = REMOTE_SESSION_STATUS_WAIT_MAX_MS
const MIN_CALL_INTERVAL_MS = 2_000
const BACKOFF_BASE_MS = 2_000
const BACKOFF_MAX_MS = 60_000
const LINGER_MS = 15 * 60_000
export const REMOTE_THREAD_FOLLOW_MAX_MS = 6 * 60 * 60_000
const FOLLOW_MAX_MS = REMOTE_THREAD_FOLLOW_MAX_MS
const FOLLOW_UP_GRACE_MS = 90_000
const REVIVE_WINDOW_MS = 2 * 60_000

export type RemoteThreadOwner = { workspaceId: string; sessionId: string }

const ANSWER_GRACE_MS = 15_000

const cloudViewWatches = new Map<string, { organizationId: string; viewers: number; stop: () => void }>()
let cloudWatchGeneration = 0

function shareCloudView(key: string, organizationId: string, watch: () => () => void) {
  const existing = cloudViewWatches.get(key)
  const shared = existing?.organizationId === organizationId ? existing : { organizationId, viewers: 0, stop: watch() }
  cloudViewWatches.set(key, shared)
  shared.viewers++
  let released = false
  return () => {
    if (released || cloudViewWatches.get(key) !== shared) return
    released = true
    if (--shared.viewers > 0) return
    cloudViewWatches.delete(key)
    shared.stop()
  }
}

export type RemoteAnswerAttempt = {
  answer: RemoteSessionAnswerInput
  phase: "sending" | "sent" | "failed"
  failure: RemoteAnswerFailure | null
  startedAt: number
  settledAt: number | null
  expired?: boolean
}

export type RemoteThreadEntry = {
  answerAttempt?: RemoteAnswerAttempt
  start: RemoteThreadStart
  organizationId: string
  version: string | null
  status: RemoteSessionThreadStatus | null
  stale: boolean
  checkedAt: number | null
  lastAttemptedAt?: number
  activeSince: number | null
  firstSeenAt: number
  followedUpAt: number | null
  followUpVersion: string | null
  revivedAt: number | null
  owners: Record<string, RemoteThreadOwner>
  viewers: number
  lastViewedAt: number
  streamCovered?: boolean
  tailUpdatedAt?: number | null
  cloudTitle?: string
}

type RemoteThreadState = {
  threads: Record<string, RemoteThreadEntry>
  tailsByKey: Record<string, RemoteTranscriptPage>
  liveHydratedOrgId: string | null
  watch: (start: RemoteThreadStart, input: { owner?: RemoteThreadOwner | null; organizationId: string; startedAt: number | null }) => () => void
  followedUp: (key: string) => void
  revive: (followUp: RemoteThreadFollowUp) => void
  apply: (result: RemoteSessionStatusResult, keys: readonly string[], checkedAt: number) => void
  applyBoundSessions: (
    organizationId: string,
    sessions: readonly BoundRemoteSession[],
    options?: { replace?: boolean; fromStream?: boolean; tails?: Readonly<Record<string, unknown>>; checkedAt?: number },
  ) => void
  setTail: (threadKey: string, page: RemoteTranscriptPage, updatedAt?: number) => void
  markStale: (keys: readonly string[], attemptedAt?: number) => void
  clearAll: () => void
}

function retainedAnswer(status: RemoteSessionThreadStatus, attempt?: RemoteAnswerAttempt) {
  return attempt && status.state === "waiting" && status.pending?.requestId === attempt.answer.requestId ? attempt : undefined
}

export function optimisticRemoteAnswer(entry: RemoteThreadEntry, now: number) {
  const attempt = entry.answerAttempt
  if (!attempt || entry.status?.state !== "waiting") return null
  if (entry.status.pending && entry.status.pending.requestId !== attempt.answer.requestId) return null
  return attempt.phase === "sending" || (attempt.phase === "sent" && !attempt.expired && attempt.settledAt !== null && now - attempt.settledAt < ANSWER_GRACE_MS)
    ? attempt.answer : null
}

function settled(entry: RemoteThreadEntry) {
  return entry.status?.state === "idle" || entry.status?.state === "error"
}

export function remoteThreadAwaitingFollowUp(entry: RemoteThreadEntry, now: number): boolean {
  return settled(entry) && entry.followedUpAt !== null && now - entry.followedUpAt < FOLLOW_UP_GRACE_MS
}

function remoteThreadPollingDeadline(entry: RemoteThreadEntry) {
  return Math.min(entry.lastViewedAt + LINGER_MS, (entry.activeSince ?? entry.firstSeenAt) + FOLLOW_MAX_MS)
}

export function remoteThreadNeedsStatus(entry: RemoteThreadEntry, organizationId: string, now: number): boolean {
  if (entry.organizationId !== organizationId) return false
  if (entry.start.cloudChat && (entry.viewers === 0 || !("sessionId" in entry.start.ref))) return false
  if (entry.viewers === 0 && now >= remoteThreadPollingDeadline(entry)) return false
  if (!entry.status || entry.stale) return true
  if (entry.viewers > 0 && (entry.version === null || (entry.start.cloudChat && entry.status.state === "idle"))) return true
  if (!settled(entry)) return true
  return entry.followedUpAt !== null && now - entry.followedUpAt < FOLLOW_UP_GRACE_MS
}

function activeOrganization() {
  return readDenSettings().activeOrgId?.trim() || null
}

function boundToEntry(
  organizationId: string,
  session: BoundRemoteSession,
  existing: RemoteThreadEntry | undefined,
  checkedAt: number,
): RemoteThreadEntry {
  const ref = session.target === "cloud" && session.status.sessionId
    ? { sessionId: session.status.sessionId }
    : { commandId: session.commandId }
  const start: RemoteThreadStart = {
    key: session.threadKey,
    ref,
    toolCallId: existing?.start.toolCallId ?? `den:${session.commandId}`,
    title: session.title,
    prompt: session.prompt,
    target: session.target,
    sessionId: session.status.sessionId,
    workspaceId: session.status.workspaceId,
    computerId: session.status.computerId,
  }
  const sameOrg = existing && existing.organizationId === organizationId
  const owners: Record<string, RemoteThreadOwner> = sameOrg ? { ...existing.owners } : {}
  if (session.parentSessionId) {
    const workspaceId = session.parentWorkspaceId ?? ""
    owners[`${workspaceId}:${session.parentSessionId}`] = { workspaceId, sessionId: session.parentSessionId }
  }
  const newTurn = session.status.state !== "idle" && session.status.state !== "error"
    || (sameOrg && existing.followUpVersion !== null && session.status.version !== existing.followUpVersion)
  const followedUpAt = sameOrg && existing.followedUpAt !== null && !newTurn ? existing.followedUpAt : null
  const activeSince = followedUpAt !== null && existing?.activeSince != null
    ? Math.max(session.activeSince, existing.activeSince)
    : session.activeSince
  return {
    start: sameOrg ? mergeRemoteThreadStart(existing.start, start) : start,
    organizationId,
    version: session.status.version,
    status: session.status,
    answerAttempt: retainedAnswer(session.status, sameOrg ? existing.answerAttempt : undefined),
    stale: false,
    checkedAt,
    activeSince,
    firstSeenAt: sameOrg ? existing.firstSeenAt : checkedAt,
    followedUpAt,
    followUpVersion: sameOrg ? existing.followUpVersion : null,
    revivedAt: sameOrg ? existing.revivedAt : null,
    owners,
    viewers: sameOrg ? existing.viewers : 0,
    lastViewedAt: sameOrg ? existing.lastViewedAt : checkedAt,
    tailUpdatedAt: session.tailUpdatedAt,
  }
}

export const useRemoteThreadStore = create<RemoteThreadState>()((set, get) => ({
  threads: {},
  tailsByKey: {},
  liveHydratedOrgId: null,
  clearAll: () => {
    clearCloudChats()
    cloudWatchGeneration++
    cloudViewWatches.clear()
    cloudStatus.inflight?.controller.abort()
    cloudStatus.wake?.()
    set({ threads: {}, tailsByKey: {}, liveHydratedOrgId: null })
  },
  setTail: (threadKey, page, updatedAt) => {
    set((state) => {
      const existing = state.threads[threadKey]
      return {
        tailsByKey: { ...state.tailsByKey, [threadKey]: page },
        ...(existing && typeof updatedAt === "number"
          ? {
              threads: {
                ...state.threads,
                [threadKey]: { ...existing, tailUpdatedAt: Math.max(existing.tailUpdatedAt ?? 0, updatedAt) },
              },
            }
          : {}),
      }
    })
  },
  applyBoundSessions: (organizationId, sessions, options = {}) => {
    const checkedAt = options.checkedAt ?? Date.now()
    set((state) => {
      const threads = options.replace ? {} : { ...state.threads }
      if (options.replace) {
        for (const [key, entry] of Object.entries(state.threads)) {
          if (entry.organizationId === organizationId && entry.viewers > 0) threads[key] = { ...entry, streamCovered: false }
        }
      }
      for (const session of sessions) {
        const previous = state.threads[session.threadKey]
        if (previous?.organizationId === organizationId && previous.start.cloudChat) continue
        threads[session.threadKey] = {
          ...boundToEntry(organizationId, session, previous, checkedAt),
          streamCovered: options.fromStream || options.replace || (previous?.organizationId === organizationId && previous.streamCovered),
        }
      }
      let tailsByKey = state.tailsByKey
      if (options.tails) {
        let copied = false
        for (const [threadKey, rawTail] of Object.entries(options.tails)) {
          if (threads[threadKey]?.start.cloudChat) continue
          const parsed = parseRemoteRead(rawTail)
          if (parsed.kind !== "page") continue
          if (!copied) {
            tailsByKey = { ...state.tailsByKey }
            copied = true
          }
          tailsByKey[threadKey] = parsed.page
        }
      }
      return {
        threads,
        tailsByKey,
        liveHydratedOrgId: options.replace ? organizationId : state.liveHydratedOrgId ?? organizationId,
      }
    })
    if (liveSyncEnabled) kickStatus(legacyStatus)
  },
  watch: (start, input) => {
    const owner = input.owner?.sessionId ? input.owner : null
    const ownerKey = owner ? `${owner.workspaceId}:${owner.sessionId}` : null
    const now = Date.now()
    const generation = cloudWatchGeneration
    let openedCloudView = false
    set((state) => {
      const current = state.threads[start.key]
      const sameOrg = current && current.organizationId === input.organizationId
        && (!start.cloudChat || current.start.cloudChat)
      openedCloudView = start.cloudChat === true && (!sameOrg || current.viewers === 0)
      const owners = sameOrg
        ? owner && ownerKey ? { ...current.owners, [ownerKey]: owner } : current.owners
        : owner && ownerKey ? { [ownerKey]: owner } : {}
      const entry: RemoteThreadEntry = sameOrg
        ? {
            ...current,
            start: mergeRemoteThreadStart(current.start, start),
            activeSince: input.startedAt !== null && (current.activeSince === null || input.startedAt > current.activeSince)
              ? input.startedAt
              : current.activeSince,
            ...(openedCloudView ? { version: null } : {}),
            viewers: current.viewers + 1,
            lastViewedAt: now,
            owners,
          }
        : {
            start,
            organizationId: input.organizationId,
            version: null,
            status: null,
            stale: false,
            checkedAt: null,
            activeSince: input.startedAt,
            firstSeenAt: now,
            followedUpAt: null,
            followUpVersion: null,
            revivedAt: null,
            owners,
            viewers: 1,
            lastViewedAt: now,
          }
      return { threads: { ...state.threads, [start.key]: entry } }
    })
    if (start.cloudChat) {
      if (legacyStatus.inflight?.keys.has(start.key)) legacyStatus.inflight.controller.abort()
      if (openedCloudView) {
        if (cloudStatus.inflight?.keys.has(start.key)) cloudStatus.inflight.controller.abort()
        scheduleCloudStatusCheck(true)
      }
    } else {
      scheduleStatusCheck()
    }
    let released = false
    return () => {
      let closedCloudView = false
      set((state) => {
        const current = state.threads[start.key]
        if (!current) return state
        if (start.cloudChat && (released || generation !== cloudWatchGeneration || !current.start.cloudChat || current.organizationId !== input.organizationId)) return state
        released = true
        const viewers = Math.max(0, current.viewers - 1)
        closedCloudView = start.cloudChat === true && viewers === 0
        const next = { ...current, viewers, lastViewedAt: Date.now() }
        if (closedCloudView && next.status?.state === "waiting") {
          next.status = null
          next.answerAttempt = undefined
        }
        return { threads: { ...state.threads, [start.key]: next } }
      })
      if (closedCloudView) scheduleCloudStatusCheck()
    }
  },
  followedUp: (key) => {
    const entry = get().threads[key]
    if (!entry) return
    const now = Date.now()
    set((state) => ({
      threads: { ...state.threads, [key]: { ...entry, followedUpAt: now, followUpVersion: entry.version, activeSince: now } },
    }))
    kickStatus(entry.start.cloudChat ? cloudStatus : legacyStatus, true)
  },
  revive: (followUp) => {
    const sentAt = followUp.sentAt
    if (sentAt === null) return
    const entry = Object.values(get().threads).find((candidate) => remoteFollowUpMatches(followUp, candidate.start, candidate.status?.sessionId ?? null))
    if (!entry || (entry.revivedAt !== null && entry.revivedAt >= sentAt)) return
    const key = entry.start.key
    set((state) => {
      const current = state.threads[key]
      return current ? { threads: { ...state.threads, [key]: { ...current, revivedAt: sentAt } } } : state
    })
    get().followedUp(key)
  },
  apply: (result, keys, checkedAt) => {
    set((state) => {
      const threads = { ...state.threads }
      const byRef = new Map(keys.map((key) => [refId(key), key]))
      for (const thread of result.threads) {
        const key = byRef.get(thread.ref)
        const current = key ? threads[key] : undefined
        if (!key || !current || (current.start.cloudChat ? current.viewers === 0 : liveSyncEnabled && current.streamCovered)) continue
        if (!thread.changed) {
          threads[key] = { ...current, version: thread.version, stale: thread.stale === true, lastAttemptedAt: checkedAt, checkedAt: thread.stale ? current.checkedAt : checkedAt }
          continue
        }
        const newTurn = thread.state !== "idle" && thread.state !== "error"
          || (current.followUpVersion !== null && thread.version !== current.followUpVersion)
        const followedUpAt = current.followedUpAt !== null && newTurn ? null : current.followedUpAt
        const enrichedStart: RemoteThreadStart = {
          ...current.start,
          sessionId: thread.sessionId ?? current.start.sessionId,
          workspaceId: thread.workspaceId ?? current.start.workspaceId,
          computerId: thread.computerId ?? current.start.computerId,
          title: current.cloudTitle ?? (thread.title && thread.title !== "Remote session" ? thread.title : current.start.title),
        }
        threads[key] = {
          ...current, start: enrichedStart, version: thread.version,
          status: current.cloudTitle ? { ...thread, title: current.cloudTitle } : thread, stale: false, checkedAt, followedUpAt,
          answerAttempt: retainedAnswer(thread, current.answerAttempt),
        }
      }
      return { threads }
    })
  },
  markStale: (keys, attemptedAt) => {
    set((state) => {
      const threads = { ...state.threads }
      for (const key of keys) {
        const current = threads[key]
        if (current) threads[key] = { ...current, stale: true, lastAttemptedAt: attemptedAt ?? current.lastAttemptedAt }
      }
      return { threads }
    })
  },
}))

export function beginRemoteAnswer(entry: RemoteThreadEntry, answer: RemoteSessionAnswerInput): RemoteAnswerAttempt | null {
  const key = entry.start.key
  const { threads } = useRemoteThreadStore.getState()
  const current = threads[key]
  if (!current || current.organizationId !== entry.organizationId || current.status?.state !== "waiting") return null
  if (current.status.pending && current.status.pending.requestId !== answer.requestId) return null
  const previous = current.answerAttempt
  if (previous?.answer.requestId === answer.requestId && !previous.failure?.retryable) return null
  const attempt: RemoteAnswerAttempt = { answer, phase: "sending", failure: null, startedAt: Date.now(), settledAt: null }
  useRemoteThreadStore.setState({ threads: { ...threads, [key]: { ...current, answerAttempt: attempt } } })
  return attempt
}

export function settleRemoteAnswer(key: string, sending: RemoteAnswerAttempt, failure: RemoteAnswerFailure | null) {
  const { threads } = useRemoteThreadStore.getState()
  const entry = threads[key]
  if (entry?.answerAttempt !== sending) return false
  const attempt: RemoteAnswerAttempt = { ...sending, phase: failure ? "failed" : "sent", failure, settledAt: Date.now() }
  useRemoteThreadStore.setState({ threads: { ...threads, [key]: { ...entry, answerAttempt: attempt } } })
  if (!failure) {
    setTimeout(() => {
      const { threads } = useRemoteThreadStore.getState()
      const current = threads[key]
      if (current?.answerAttempt === attempt) {
        useRemoteThreadStore.setState({ threads: { ...threads, [key]: { ...current, answerAttempt: { ...attempt, expired: true } } } })
      }
    }, ANSWER_GRACE_MS)
  }
  return true
}

export function refreshRemoteThreadStatus(key: string) {
  const { threads } = useRemoteThreadStore.getState()
  const entry = threads[key]
  if (!entry) return
  if (liveSyncEnabled && entry.streamCovered && !entry.start.cloudChat) {
    kickStream(true)
    return
  }
  useRemoteThreadStore.setState({ threads: { ...threads, [key]: { ...entry, version: null } } })
  const poller = entry.start.cloudChat ? cloudStatus : legacyStatus
  poller.inflight?.controller.abort()
  kickStatus(poller, true)
}

let liveSyncEnabled = false
let streamRunning = false
let streamController: AbortController | null = null
let streamWake: (() => void) | null = null

type StatusPoller = {
  kind: "cloud" | "legacy"
  running: boolean
  inflight?: { controller: AbortController; keys: ReadonlySet<string> }
  wake?: () => void
}

const cloudStatus: StatusPoller = { kind: "cloud", running: false }
const legacyStatus: StatusPoller = { kind: "legacy", running: false }

let listening = false

function abortStatusChecks() {
  cloudStatus.inflight?.controller.abort()
  legacyStatus.inflight?.controller.abort()
  cloudStatus.wake?.()
  legacyStatus.wake?.()
}

function refId(key: string) {
  return key.slice(key.indexOf(":") + 1)
}

function subscribeDenSettings(notify: () => void) {
  if (typeof window === "undefined") return () => undefined
  window.addEventListener(denSettingsChangedEvent, notify)
  return () => window.removeEventListener(denSettingsChangedEvent, notify)
}

export function useRemoteThreadOrganization() {
  return useSyncExternalStore(subscribeDenSettings, activeOrganization, () => null)
}

function denContext() {
  const settings = readDenSettings()
  const token = settings.authToken?.trim()
  const organizationId = settings.activeOrgId?.trim()
  if (!token || !organizationId) return null
  return { client: createDenClient({ baseUrl: settings.baseUrl, apiBaseUrl: settings.apiBaseUrl, token }), organizationId }
}

function canCall() {
  if (typeof document !== "undefined" && document.visibilityState === "hidden") return false
  return typeof navigator === "undefined" || navigator.onLine !== false
}

function lastStatusAttempt(entry: RemoteThreadEntry): number {
  return Math.max(entry.lastAttemptedAt ?? 0, entry.checkedAt ?? 0)
}

export function selectRemoteThreadKeysToCheck(
  threads: Readonly<Record<string, RemoteThreadEntry>>,
  organizationId: string,
  now: number,
  liveSync = false,
  kind?: StatusPoller["kind"],
): string[] {
  return Object.values(threads)
    .filter(entry => !kind || (kind === "cloud") === Boolean(entry.start.cloudChat))
    .filter(entry => entry.start.cloudChat || !liveSync || (entry.viewers > 0 && !entry.streamCovered))
    .filter((entry) => remoteThreadNeedsStatus(entry, organizationId, now))
    .sort((left, right) => Number(right.viewers > 0) - Number(left.viewers > 0)
      || lastStatusAttempt(left) - lastStatusAttempt(right)
      || (right.activeSince ?? right.firstSeenAt) - (left.activeSince ?? left.firstSeenAt))
    .slice(0, REMOTE_SESSION_STATUS_THREADS_MAX)
    .map((entry) => entry.start.key)
}

function keysToCheck(poller: StatusPoller, organizationId: string, now: number): string[] {
  const state = useRemoteThreadStore.getState()
  if (poller.kind === "legacy" && liveSyncEnabled && state.liveHydratedOrgId !== organizationId) return []
  return selectRemoteThreadKeysToCheck(state.threads, organizationId, now, liveSyncEnabled, poller.kind)
}

function pause(poller: StatusPoller, ms: number) {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(done, ms)
    function done() {
      clearTimeout(timer)
      if (poller.wake === done) poller.wake = undefined
      resolve()
    }
    poller.wake = done
  })
}

function pauseStream(ms: number) {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(done, ms)
    function done() {
      clearTimeout(timer)
      if (streamWake === done) streamWake = null
      resolve()
    }
    streamWake = done
  })
}

export function clearPersistedRemoteThreads() {
  useRemoteThreadStore.getState().clearAll()
  clearRemoteHelperOrigins()
  clearRemoteDraftMessageIds()
}

export function setRemoteSessionLiveSync(enabled: boolean) {
  if (liveSyncEnabled === enabled) return
  liveSyncEnabled = enabled
  queueMicrotask(() => {
    scheduleRemoteWorkExpiry()
    if (liveSyncEnabled) {
      legacyStatus.inflight?.controller.abort()
      kickStream(true)
    } else {
      streamController?.abort()
      streamWake?.()
      kickStatus(legacyStatus, true)
    }
  })
}

export async function fetchBoundRemoteSessions(parentSessionId?: string): Promise<void> {
  if (!liveSyncEnabled) return
  const context = denContext()
  if (!context) return
  try {
    const sessions = await context.client.getBoundRemoteSessions(context.organizationId, {
      ...(parentSessionId ? { parentSessionId } : {}),
      limit: 50,
    })
    if (!liveSyncEnabled || activeOrganization() !== context.organizationId) return
    useRemoteThreadStore.getState().applyBoundSessions(context.organizationId, sessions, {
      replace: !parentSessionId,
    })
  } catch {
  }
}

export async function fetchRemoteSessionTail(threadKey: string, signal?: AbortSignal): Promise<RemoteTranscriptPage | null> {
  if (!liveSyncEnabled || useRemoteThreadStore.getState().threads[threadKey]?.start.cloudChat) return null
  const context = denContext()
  if (!context) return null
  try {
    const response = await context.client.getRemoteSessionTail(context.organizationId, threadKey, { signal })
    if (!response.tail) return null
    const parsed = parseRemoteRead(response.tail)
    if (parsed.kind !== "page") return null
    useRemoteThreadStore.getState().setTail(threadKey, parsed.page, response.updatedAt ?? undefined)
    return parsed.page
  } catch {
    return null
  }
}

function kickStream(restart = false) {
  listen()
  if (!liveSyncEnabled) return
  if (restart) streamController?.abort()
  streamWake?.()
  if (!streamRunning) void followStream()
}

async function followStream() {
  streamRunning = true
  let failures = 0
  try {
    while (liveSyncEnabled) {
      const context = denContext()
      if (!context || !canCall()) return
      const controller = new AbortController()
      streamController = controller
      try {
        await context.client.openRemoteSessionStream(context.organizationId, {
          signal: controller.signal,
          onSnapshot: (event) => {
            failures = 0
            useRemoteThreadStore.getState().applyBoundSessions(context.organizationId, event.sessions, { replace: true })
          },
          onUpdate: (event) => {
            failures = 0
            useRemoteThreadStore.getState().applyBoundSessions(context.organizationId, event.sessions, { fromStream: true, tails: event.tails })
          },
        })
      } catch (error) {
        if (controller.signal.aborted) continue
        if (error instanceof DenApiError && (error.status === 401 || error.status === 404)) {
          return
        }
        failures += 1
        const state = useRemoteThreadStore.getState()
        const keys = Object.values(state.threads)
          .filter(entry => entry.organizationId === context.organizationId && !entry.start.cloudChat)
          .map(entry => entry.start.key)
        if (keys.length > 0) state.markStale(keys)
      } finally {
        if (streamController === controller) streamController = null
      }
      if (!liveSyncEnabled || !canCall()) return
      await pauseStream(Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.max(0, failures - 1)))
    }
  } finally {
    streamRunning = false
  }
}

function listen() {
  if (listening || typeof window === "undefined") return
  listening = true
  let identity = getVerifiedDenIdentity()
  subscribeVerifiedDenIdentity(() => {
    const previous = identity
    identity = getVerifiedDenIdentity()
    if (!previous || previous === identity) return
    abortStatusChecks()
    streamController?.abort()
    useRemoteThreadStore.getState().clearAll()
  })
  const onChange = () => {
    if (!canCall()) {
      abortStatusChecks()
      streamController?.abort()
    } else {
      if (liveSyncEnabled) kickStream(true)
      kick(true)
    }
  }
  document.addEventListener("visibilitychange", onChange)
  window.addEventListener("online", onChange)
  window.addEventListener("offline", onChange)
  window.addEventListener(denSettingsChangedEvent, () => {
    abortStatusChecks()
    if (!readDenSettings().authToken?.trim()) {
      streamController?.abort()
      clearPersistedRemoteThreads()
      return
    }
    if (liveSyncEnabled) kickStream(true)
    kick(true)
  })
}

listen()

let statusCheckScheduled = false
let cloudStatusCheckScheduled = false
let cloudStatusCheckImmediate = false

function scheduleCloudStatusCheck(now = false) {
  cloudStatusCheckImmediate ||= now
  if (cloudStatusCheckScheduled) return
  cloudStatusCheckScheduled = true
  queueMicrotask(() => {
    cloudStatusCheckScheduled = false
    const immediate = cloudStatusCheckImmediate
    cloudStatusCheckImmediate = false
    kickStatus(cloudStatus, immediate)
  })
}

function scheduleStatusCheck() {
  if (statusCheckScheduled) return
  statusCheckScheduled = true
  queueMicrotask(() => {
    statusCheckScheduled = false
    kick()
  })
}

function kick(now = false) {
  kickStatus(cloudStatus, now)
  kickStatus(legacyStatus, now)
}

function kickStatus(poller: StatusPoller, now = false) {
  listen()
  const organizationId = activeOrganization()
  const keys = organizationId ? keysToCheck(poller, organizationId, Date.now()) : []
  const inflight = poller.inflight
  if (keys.length === 0) {
    inflight?.controller.abort()
    poller.wake?.()
    return
  }
  const added = inflight && keys.some((key) => !inflight.keys.has(key))
  if (added && !poller.wake) inflight.controller.abort()
  if (added || now) poller.wake?.()
  if (!poller.running) void follow(poller)
}

async function follow(poller: StatusPoller) {
  poller.running = true
  let failures = 0
  try {
    for (;;) {
      const context = denContext()
      if (!context) return
      const keys = keysToCheck(poller, context.organizationId, Date.now())
      if (keys.length === 0) return
      if (!canCall()) return
      const threads = useRemoteThreadStore.getState().threads
      const firstLook = keys.some((key) => threads[key]?.version === null || threads[key]?.stale)
      const waitMs = firstLook ? 0 : WAIT_MS
      const controller = new AbortController()
      poller.inflight = { controller, keys: new Set(keys) }
      const calledAt = Date.now()
      try {
        const result = await context.client.getRemoteSessionStatus(context.organizationId, {
          ...(poller.kind === "cloud" ? { cloudChat: true } : {}),
          threads: keys.map((key) => {
            const entry = threads[key]
            return { ...entry.start.ref, ...(entry.version ? { version: entry.version } : {}) }
          }),
          waitMs,
          includePendingDetail: true,
        }, { signal: controller.signal })
        if (controller.signal.aborted) continue
        if (activeOrganization() !== context.organizationId) return
        useRemoteThreadStore.getState().apply(result, keys, Date.now())
        const unchecked = result.threads.length > 0 && result.threads.every((thread) => !thread.changed && thread.stale)
        failures = unchecked ? failures + 1 : 0
        const changed = result.threads.some((thread) => thread.changed)
        const backoff = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.max(0, failures - 1))
        const next = unchecked ? backoff : changed || waitMs > 0 ? 0 : result.retryAfterMs ?? 0
        const floor = changed ? 250 : MIN_CALL_INTERVAL_MS
        await pause(poller, Math.max(next, floor - (Date.now() - calledAt)))
      } catch (error) {
        if (controller.signal.aborted) continue
        if (error instanceof DenApiError && error.status === 401) {
          return
        }
        failures += 1
        useRemoteThreadStore.getState().markStale(keys, Date.now())
        await pause(poller, Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** (failures - 1)))
      } finally {
        if (poller.inflight?.controller === controller) poller.inflight = undefined
      }
    }
  } finally {
    poller.running = false
  }
}

export function useRemoteThread(key: string | null): RemoteThreadEntry | null {
  const organizationId = useRemoteThreadOrganization()
  return useRemoteThreadStore((state) => {
    const entry = key ? state.threads[key] : undefined
    if (!entry) return null
    if (organizationId) return entry.organizationId === organizationId ? entry : null
    return readDenSettings().authToken?.trim() ? null : entry
  })
}

export function updateCloudThreadTitle(scope: string, organizationId: string, sessionId: string, title: string) {
  const key = remoteThreadKey({ sessionId })
  const store = useRemoteThreadStore.getState()
  const entry = store.threads[key]
  const current = entry?.organizationId === organizationId && entry.start.cloudChat ? entry : null
  const saved = remoteHelperOrigin(key, scope)
  const start = current?.start ?? saved?.start
  if (start?.cloudChat && saved?.start.title !== title) {
    rememberRemoteHelperOrigin({
      start: { ...start, title }, owner: saved?.owner ?? { workspaceId: "", sessionId: "" }, parentTitle: saved?.parentTitle ?? null,
    }, scope)
  }
  if (current && current.cloudTitle !== title) {
    useRemoteThreadStore.setState({ threads: { ...store.threads, [key]: {
      ...current, cloudTitle: title, start: { ...current.start, title },
      status: current.status ? { ...current.status, title } : null,
    } } })
  }
}

export function useRemoteThreadTail(key: string | null): RemoteTranscriptPage | null {
  return useRemoteThreadStore((state) => (key ? state.tailsByKey[key] ?? null : null))
}

export function useRemoteThreadLiveHydrated(): boolean {
  const organizationId = useRemoteThreadOrganization()
  return useRemoteThreadStore((state) => Boolean(organizationId && state.liveHydratedOrgId === organizationId))
}

export function useFollowRemoteThread(start: RemoteThreadStart | null, owner: RemoteThreadOwner | null, startedAt: number | null) {
  const latest = useRef({ start, startedAt })
  latest.current = { start, startedAt }
  const key = start?.key ?? null
  const cloudChat = start?.cloudChat === true
  const workspaceId = owner?.workspaceId ?? ""
  const sessionId = owner?.sessionId ?? ""
  const organizationId = useRemoteThreadOrganization()
  useLayoutEffect(() => {
    const { start, startedAt } = latest.current
    if (!key || !start || !organizationId) return
    const owner = workspaceId && sessionId ? { workspaceId, sessionId } : null
    const watch = () => useRemoteThreadStore.getState().watch(start, { owner, organizationId, startedAt })
    return cloudChat && !owner && startedAt === null ? shareCloudView(key, organizationId, watch) : watch()
  }, [key, cloudChat, workspaceId, sessionId, organizationId])
}

export function reviveRemoteThreads(followUps: readonly RemoteThreadFollowUp[], now = Date.now()) {
  for (const followUp of followUps) {
    if (followUp.sentAt === null || now - followUp.sentAt > REVIVE_WINDOW_MS) continue
    useRemoteThreadStore.getState().revive(followUp)
  }
}

export function useReviveRemoteThread(part: DynamicToolUIPart | null) {
  const followUps = part ? remoteThreadFollowUpsInPart(part) : []
  const latest = useRef(followUps)
  latest.current = followUps
  const signature = followUps.map((followUp) => `${followUp.toolCallId}@${followUp.sentAt ?? ""}`).join("\n")
  useEffect(() => {
    if (signature) reviveRemoteThreads(latest.current)
  }, [signature])
}

export type RemoteThreadAttention = { kind: "permission" | "question"; title: string }

export function useRemoteThreadAttentionKey(): string {
  const organizationId = useRemoteThreadOrganization()
  return useRemoteThreadStore((state) => {
    if (!organizationId) return "[]"
    const rows: string[][] = []
    for (const entry of Object.values(state.threads)) {
      if (entry.organizationId !== organizationId) continue
      if (entry.checkedAt === null || entry.status?.state !== "waiting" || optimisticRemoteAnswer(entry, Date.now())) continue
      for (const owner of Object.values(entry.owners)) {
        rows.push([owner.sessionId, entry.status.waitingFor ?? "question", entry.status.title ?? entry.start.title])
      }
    }
    return JSON.stringify(rows.sort())
  })
}

function isRemoteThreadWorking(entry: RemoteThreadEntry, now: number) {
  return entry.status?.state === "starting" || entry.status?.state === "running" || Boolean(optimisticRemoteAnswer(entry, now))
}

export function remoteThreadWorkingSessionIds(
  threads: Readonly<Record<string, RemoteThreadEntry>>,
  organizationId: string | null,
  now = Date.now(),
  liveSync = false,
): ReadonlySet<string> {
  const owners = new Set<string>()
  if (!organizationId) return owners
  for (const entry of Object.values(threads)) {
    if (entry.organizationId !== organizationId || !isRemoteThreadWorking(entry, now)) continue
    const tracked = liveSync ? (entry.streamCovered || entry.viewers > 0) : remoteThreadNeedsStatus(entry, organizationId, now)
    if (!tracked) continue
    for (const { sessionId } of Object.values(entry.owners)) owners.add(sessionId)
  }
  return owners
}

export function useRemoteThreadWorkingSessionIds(liveSync: boolean): ReadonlySet<string> {
  const organizationId = useRemoteThreadOrganization()
  return useRemoteThreadStore(useShallow((state) => remoteThreadWorkingSessionIds(state.threads, organizationId, Date.now(), liveSync)))
}

export function getRemoteThreadWorkingSessionIds(): ReadonlySet<string> {
  return remoteThreadWorkingSessionIds(useRemoteThreadStore.getState().threads, activeOrganization(), Date.now(), liveSyncEnabled)
}

let remoteWorkExpiry: { deadline: number; timer: ReturnType<typeof setTimeout> } | undefined

function scheduleRemoteWorkExpiry() {
  const now = Date.now()
  let deadline = Infinity
  if (!liveSyncEnabled) {
    for (const entry of Object.values(useRemoteThreadStore.getState().threads)) {
      if (entry.viewers !== 0 || !isRemoteThreadWorking(entry, now) || !Object.keys(entry.owners).length) continue
      const expiresAt = remoteThreadPollingDeadline(entry)
      if (expiresAt > now) deadline = Math.min(deadline, expiresAt)
    }
  }
  if (remoteWorkExpiry?.deadline === deadline) return
  if (remoteWorkExpiry) clearTimeout(remoteWorkExpiry.timer)
  remoteWorkExpiry = Number.isFinite(deadline) ? { deadline, timer: setTimeout(() => {
    remoteWorkExpiry = undefined
    useRemoteThreadStore.setState((state) => ({ threads: state.threads }))
    scheduleRemoteWorkExpiry()
  }, deadline - now) } : undefined
}

useRemoteThreadStore.subscribe((state, previous) => {
  if (state.threads !== previous.threads) scheduleRemoteWorkExpiry()
})

export function remoteThreadAttentionBySession(key: string): Map<string, RemoteThreadAttention> {
  const attention = new Map<string, RemoteThreadAttention>()
  const rows: unknown = JSON.parse(key)
  if (!Array.isArray(rows)) return attention
  for (const row of rows) {
    if (!Array.isArray(row)) continue
    const [sessionId, kind, title] = row
    if (typeof sessionId !== "string" || typeof title !== "string" || attention.has(sessionId)) continue
    attention.set(sessionId, { kind: kind === "permission" ? "permission" : "question", title })
  }
  return attention
}
