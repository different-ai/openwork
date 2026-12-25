import { useCallback, useEffect, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { ArrowLeft, Columns2 } from "lucide-react"

import { Button } from "@/components/ui/button"
import { SessionHistoryLoading } from "../surface/session-history"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { t } from "@/i18n"
import { childOrigin, prepareChildReturn } from "@/lib/child-navigation"
import { remoteSessionRouteId } from "@/lib/remote-session-route"
import { remoteThreadKey, type RemoteThreadStart } from "@/lib/remote-session-thread"
import { openRemoteThreadPanel } from "@/components/chat/remote-thread-run-line"
import { getVerifiedDenIdentity, useDenAuth } from "@/react-app/kernel/den-auth-context"
import { useCloudEngine } from "@/react-app/kernel/cloud-engine-registration"
import { applyCloudChatUpdate } from "../sidebar/cloud-chats"
import { cloudSessionDraftScope } from "../sync/draft-store"
import { rememberRemoteHelperOrigin, remoteHelperOrigin, type RemoteHelperOrigin } from "./remote-helper-navigation"
import { CloudNativeSurface, useCloudNativeAvailability } from "./cloud-native-surface"
import { useRemoteHelperScope } from "./use-remote-helper-scope"
import { RemoteFollowUpComposer } from "./remote-follow-up-composer"
import { RemoteThreadTranscriptBody } from "./remote-thread-panel"
import { stopRemoteThread } from "./remote-thread-actions"
import { useCloudChatAccess, useDesktopFeature } from "@/react-app/domains/session/status/use-desktop-feature"
import { RemoteThreadAnswerSlot } from "./remote-thread-answer-card"
import {
  fetchBoundRemoteSessions,
  useFollowRemoteThread,
  useRemoteThread,
  useRemoteThreadLiveHydrated,
  type RemoteThreadEntry,
} from "./remote-thread-store"
import { remoteThreadView } from "./remote-thread-view"
import { useRemoteThreadConversation } from "./use-remote-thread-conversation"
import { useCloudChatComputerSelection } from "./cloud-chat-computer-picker"
import { CloudThreadComposer } from "./cloud-thread-composer"
import { CloudRunHistory } from "./cloud-run-history"

export type RemoteHelperNavigation = {
  scope: string
  verifiedCloudChat?: RemoteThreadStart | null
  cloudFiles?: import("../chat/cloud-workspace-files").CloudWorkspaceFiles | null
  openParent: (sessionId: string) => void
  openThread?: (threadKey: string) => void
  resolveParentTitle?: (sessionId: string) => string | null
}

function fallbackOriginFromEntry(entry: RemoteThreadEntry | null, saved: RemoteHelperOrigin | null = null): RemoteHelperOrigin | null {
  if (!entry) return saved
  const owner = Object.values(entry.owners)[0] ?? saved?.owner ?? { workspaceId: "", sessionId: "" }
  return {
    start: entry.start,
    owner,
    parentTitle: saved?.parentTitle ?? null,
  }
}

function useRemoteHelper(threadKey: string, navigation: RemoteHelperNavigation) {
  const denAuth = useDenAuth()
  const liveSyncEnabled = useDesktopFeature("remoteSessionLiveSync")
  const liveHydrated = useRemoteThreadLiveHydrated()
  const scope = useRemoteHelperScope()
  const entry = useRemoteThread(threadKey)
  const verified = navigation.scope === scope ? navigation.verifiedCloudChat : null
  const savedOrigin = verified?.cloudChat && verified.key === threadKey
    ? { start: verified, owner: { workspaceId: "", sessionId: "" }, parentTitle: null }
    : scope ? remoteHelperOrigin(threadKey, scope) : null
  const direct = Boolean(savedOrigin?.start.cloudChat || entry?.start.cloudChat)
  const cloud = useCloudChatAccess(direct ? scope : null)
  const origin = !scope ? null
    : direct ? (cloud.enabled && savedOrigin?.start.cloudChat ? savedOrigin : null)
    : liveSyncEnabled ? fallbackOriginFromEntry(entry, savedOrigin) : (savedOrigin ?? fallbackOriginFromEntry(entry))
  const checking = denAuth.status === "checking" || (direct ? cloud.checking || (!!origin && !entry) : liveSyncEnabled && Boolean(scope) && !liveHydrated && !entry)
  if (!direct && liveSyncEnabled && scope && !liveHydrated && !entry) void fetchBoundRemoteSessions()
  useFollowRemoteThread(origin?.start ?? null, origin && origin.owner.sessionId ? origin.owner : null, null)
  return { origin, entry, checking, ready: Boolean(scope), scope }
}

function useReturnToParent(threadKey: string, origin: RemoteHelperOrigin | null, navigation: RemoteHelperNavigation) {
  return () => {
    const routeId = remoteSessionRouteId(threadKey)
    const parent = childOrigin(navigation.scope, routeId)?.parentId ?? origin?.owner.sessionId
    prepareChildReturn(navigation.scope, routeId)
    if (parent) navigation.openParent(parent)
  }
}

export function RemoteSessionHeader({ threadKey, navigation }: { threadKey: string; navigation: RemoteHelperNavigation }) {
  const { origin, entry, scope } = useRemoteHelper(threadKey, navigation)
  const returnToParent = useReturnToParent(threadKey, origin, navigation)
  const [stopping, setStopping] = useState(false)
  const start = entry?.start.cloudChat ? entry.start : origin?.start
  const view = start ? remoteThreadView(start, entry, Date.now()) : null
  const chatTitle = start?.cloudChat ? view?.title : null
  const setDocumentTitle = useCallback((header: HTMLDivElement | null) => {
    if (!header || !chatTitle) return
    const doc = header.ownerDocument
    const previous = doc.title
    doc.title = chatTitle
    return () => { if (doc.title === chatTitle) doc.title = previous }
  }, [chatTitle])
  if (!origin || !view) return null
  const routeId = remoteSessionRouteId(threadKey)
  const rememberedParent = childOrigin(navigation.scope, routeId)
  const parentSessionId = rememberedParent?.parentId ?? origin.owner.sessionId
  const parentTitle = origin.parentTitle?.trim()
    || rememberedParent?.title?.trim()
    || (parentSessionId ? navigation.resolveParentTitle?.(parentSessionId)?.trim() : null)
    || t("session.remote_task_parent_fallback")
  const hasParent = Boolean(parentSessionId)
  return (
    <div ref={setDocumentTitle} className="flex min-w-0 items-center gap-2 text-[13px]" data-remote-session-header={threadKey}>
      {hasParent ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant="ghost"
                size="sm"
                className="h-6 shrink-0 cursor-pointer gap-1 rounded-lg px-1.5 text-[12px] text-gray-10 transition-colors hover:bg-muted hover:text-foreground titlebar-no-drag"
                aria-label={t("session.remote_task_back_to", { title: parentTitle })}
                data-remote-session-parent={parentSessionId}
                onClick={returnToParent}
              >
                <ArrowLeft size={14} />
                <span className="max-w-44 truncate max-lg:hidden">{parentTitle}</span>
              </Button>
            }
          />
          <TooltipContent>{t("session.remote_task_back_to", { title: parentTitle })}</TooltipContent>
        </Tooltip>
      ) : null}
      <nav className="flex min-w-0 items-center gap-1 text-[13px] titlebar-no-drag" aria-label={view.title}>
        {origin.start.cloudChat ? (
          <span className="shrink-0 px-1 text-dls-secondary">{t("common.cloud_chat")}</span>
        ) : (
          <span className="max-w-44 shrink-0 truncate px-1 text-dls-secondary" data-remote-thread-computer="">
            {view.computer}
          </span>
        )}
        <span aria-hidden="true" className="text-dls-secondary/50">/</span>
        <h1 className="min-w-0 truncate px-1 text-[13px] font-medium text-dls-text" data-session-header-title>
          {view.title}
        </h1>
      </nav>
      {entry?.start.cloudChat ? <CloudRunHistory key={JSON.stringify([scope, threadKey])} entry={entry} /> : null}
      {hasParent ? (
        <Button
          variant="ghost"
          size="xs"
          className="shrink-0 gap-1.5 text-muted-foreground hover:text-foreground titlebar-no-drag"
          data-remote-session-open-beside=""
          onClick={() => {
            returnToParent()
            openRemoteThreadPanel(parentSessionId, origin.owner.workspaceId, origin.start, view.title)
          }}
        >
          <Columns2 className="size-3.5" aria-hidden="true" />
          {t("session.remote_task_open_beside")}
        </Button>
      ) : null}
      {!origin.start.cloudChat && view.active && view.started && entry ? (
        <Button
          variant="ghost"
          size="xs"
          className="shrink-0 titlebar-no-drag"
          disabled={stopping}
          aria-label={t(stopping ? "session.remote_task_stopping" : "session.remote_task_stop", { title: view.title })}
          onClick={() => {
            setStopping(true)
            void stopRemoteThread(entry).finally(() => setStopping(false))
          }}
        >
          {t(stopping ? "session.remote_task_stopping_short" : "session.remote_task_stop_short")}
        </Button>
      ) : null}
    </div>
  )
}

export function RemoteSessionSurface({ threadKey, navigation }: { threadKey: string; navigation: RemoteHelperNavigation }) {
  const { origin, entry, checking, ready, scope } = useRemoteHelper(threadKey, navigation)
  if (checking && (!ready || !origin || !entry)) {
    return (
      <div data-remote-session-loading={threadKey}>
        <SessionHistoryLoading />
      </div>
    )
  }
  if (!origin || !entry) {
    return (
      <div className="mx-auto max-w-3xl px-6 py-12 text-sm text-muted-foreground" data-remote-session-missing={threadKey}>
        {t("session.remote_task_missing")}
      </div>
    )
  }
  if (entry.start.cloudChat) return <CloudChatSurface key={JSON.stringify([scope, threadKey])} entry={entry} origin={origin} navigation={navigation} scope={scope} />
  return <RemoteSessionConversation key={threadKey} entry={entry} origin={origin} navigation={navigation} scope={scope} />
}

function CloudChatSurface({ entry, origin, navigation, scope }: { entry: RemoteThreadEntry; origin: RemoteHelperOrigin; navigation: RemoteHelperNavigation; scope: string | null }) {
  const availability = useCloudNativeAvailability(entry, scope)
  const queryClient = useQueryClient()
  const engine = useCloudEngine()
  const { organizationId } = entry
  const onSessionUpdated = useCallback((update: { sessionId: string; info: Record<string, unknown> }) => {
    if (!engine || engine.orgId !== organizationId || !scope || scope !== cloudSessionDraftScope(getVerifiedDenIdentity())) return
    applyCloudChatUpdate(queryClient, scope, engine, update.sessionId, update.info)
  }, [engine, organizationId, queryClient, scope])
  const { openThread } = navigation
  if (availability === "checking") return <div data-remote-session-loading={entry.start.key}><SessionHistoryLoading /></div>
  if (availability === "viewer") return <RemoteSessionConversation entry={entry} origin={origin} navigation={navigation} scope={scope} />
  const openChat = openThread ? (sessionId: string) => {
    const key = remoteThreadKey({ sessionId })
    rememberRemoteHelperOrigin({
      start: { cloudChat: true, key, target: "cloud", sessionId, title: entry.start.title, ref: { sessionId },
        toolCallId: key, prompt: null, computerId: null, workspaceId: null },
      owner: { sessionId: "", workspaceId: "" }, parentTitle: null,
    }, scope)
    openThread(key)
  } : undefined
  return (
    <div className="flex h-full min-h-0 flex-col" data-remote-session-surface={entry.start.key} data-cloud-native-session="">
      <CloudNativeSurface entry={entry} scope={scope} navigation={navigation} onOpenChat={openChat} onSessionUpdated={onSessionUpdated} />
    </div>
  )
}

function RemoteSessionConversation({ entry, origin, navigation, scope }: { entry: RemoteThreadEntry; origin: RemoteHelperOrigin; navigation: RemoteHelperNavigation; scope: string | null }) {
  const threadKey = entry.start.key
  const selection = useCloudChatComputerSelection(entry.start.cloudChat ? entry.start.sessionId : null, entry.organizationId)
  const conversation = useRemoteThreadConversation(entry, selection)
  const { view } = conversation
  const returnToParent = useReturnToParent(threadKey, origin, navigation)

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return
      if (event.key !== "Escape" && !(event.metaKey && event.key === "[")) return
      if (entry.start.cloudChat && event.key === "Escape" && event.target instanceof Element && event.target.closest("[data-cloud-thread-composer]")) return
      if ([...document.querySelectorAll<HTMLElement>('[role="dialog"], [role="menu"], [role="listbox"], [data-composer-menu-open="true"]')]
        .some(element => element.getClientRects().length > 0 && !element.hasAttribute("data-closed")
          && element.getAttribute("data-state") !== "closed")) return
      event.preventDefault()
      event.stopPropagation()
      returnToParent()
    }
    document.addEventListener("keydown", handler, true)
    return () => document.removeEventListener("keydown", handler, true)
  })

  return (
    <div className="flex h-full min-h-0 flex-col" data-remote-session-surface={threadKey} data-remote-thread-state={view.state}>
      <RemoteThreadTranscriptBody entry={entry} conversation={conversation} />
      {entry.start.cloudChat ? (
        scope ? <CloudThreadComposer entry={entry} conversation={conversation} selection={selection} scope={scope} workspaceFiles={navigation.cloudFiles} /> : null
      ) : (
        <>
          <RemoteThreadAnswerSlot entry={entry} conversation={conversation} />
          <div className="mx-auto w-full max-w-3xl">
            <RemoteFollowUpComposer
              draft={conversation.draft}
              onDraftChange={conversation.setDraft}
              onSend={() => void conversation.sendFollowUp()}
              onStop={() => void conversation.stop()}
              computer={view.computer}
              running={view.active && view.started}
              disabled={!view.started}
              sending={conversation.sending}
              stopping={conversation.stopping}
              error={conversation.actionError}
              autoFocus
            />
          </div>
        </>
      )}
    </div>
  )
}
