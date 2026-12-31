import { PublicPart } from "@/react-app/kernel/modules/public-part"
import { useState } from "react"
import { Copy, ExternalLink, Mail, MailOpen, Pin } from "lucide-react"
import type { CloudChat } from "@openwork/types/den/remote-sessions"
import { ActionContextMenu } from "@/components/ui/action-context-menu"
import { SidebarMenuSubButton, SidebarMenuSubItem } from "@/components/ui/sidebar"
import { toast } from "@/components/ui/sonner"
import { cn } from "@/lib/utils"
import { useRemoteThreadStore } from "../remote-threads/remote-thread-store"
import { useSessionManagementStore } from "./session-management-store"
import { buildSessionMenuActions } from "./session-menu-actions"
import { SESSION_ROW_BUTTON_CLASS, SessionActionsDropdown, SessionStatusIndicator } from "./session-row-controls"
import { SessionTitle } from "./session-title"
import { isKeyboardFocus, type SessionTitleIntent } from "./session-title-marquee"
import { formatSessionRelativeTime } from "./utils"

export function cloudRowKey(scope: string, sessionId: string) {
  return JSON.stringify(["cloud-chat", scope, sessionId])
}

export function CloudChatRow({ chat, org, scope, selected, pinned, standalone, archived = false, updatedAt, onRename, onArchive, onOpen, warm, queueWarm, cancelWarm }: {
  chat: CloudChat; org: string; scope: string; selected: boolean; pinned: boolean; standalone: boolean
  archived?: boolean; updatedAt?: number; onRename?: () => void; onArchive?: () => void
  onOpen: (chat: CloudChat) => void; warm: (id: string) => void
  queueWarm: (node: HTMLElement, id: string) => void; cancelWarm: (node: HTMLElement) => void
}) {
  const { title, sessionId } = chat
  const key = cloudRowKey(scope, sessionId)
  const unread = useSessionManagementStore(store => store.unreadIds.includes(key))
  const [intent, setIntent] = useState<SessionTitleIntent>(null)
  const status = useRemoteThreadStore(store => {
    const entry = store.threads[`cloud:${sessionId}`]
    return entry?.organizationId === org && entry.viewers > 0 ? entry.status?.state : undefined
  })
  const relativeTime = formatSessionRelativeTime(updatedAt)
  const actions = buildSessionMenuActions({ groups: null, isPinned: pinned, isArchived: archived, onRename, onArchive,
    onTogglePin: () => useSessionManagementStore.getState().togglePin(key) })
  actions.push({ type: "item", id: "read", label: unread ? "Mark as read" : "Mark as unread",
    icon: unread ? <MailOpen /> : <Mail />, onSelect: () => {
      const store = useSessionManagementStore.getState()
      if (unread) store.clearUnread(key)
      else store.markUnread(key)
    } })
  if (standalone && chat.hasOpenWebCodingTask) {
    actions.push({ type: "item", id: "original", label: "Continue coding in original Web chat", icon: <ExternalLink />,
      onSelect: () => { window.open(`/session/${encodeURIComponent(sessionId)}?originalWebChat=1`, "_blank", "noopener,noreferrer") } })
  }
  if (standalone) {
    const href = new URL(`/cloud-chats?chat=${encodeURIComponent(sessionId)}`, window.location.origin).href
    actions.push({ type: "separator" }, { type: "item", id: "open", label: "Open in new tab", icon: <ExternalLink />,
      onSelect: () => { window.open(href, "_blank", "noopener,noreferrer") } },
    { type: "item", id: "copy", label: "Copy link", icon: <Copy />, onSelect: async () => {
      try { await navigator.clipboard.writeText(href); toast.success("Link copied") }
      catch { toast.error("Couldn’t copy the link.") }
    } })
  }
  const rowState = { selected, pinned, archived, unread }
  return <SidebarMenuSubItem>
    <ActionContextMenu actions={actions} render={<div className="relative min-w-0" />}>
      <PublicPart path="sidebar.chats.row" value={{ ...rowState, surface: "cloud", invoke: () => { warm(sessionId); onOpen(chat) } }}>
        {({ invoke }) => (
          <SidebarMenuSubButton render={<button type="button" />} title={title} aria-label={title} isActive={selected}
            aria-current={selected ? "page" : undefined} data-session-tab-active={selected ? "true" : undefined}
            data-session-row-layout="list" className={cn(SESSION_ROW_BUTTON_CLASS, "w-full text-start pointer-coarse:min-h-11", !relativeTime && "pe-8")}
            onPointerEnter={event => {
              if (event.pointerType !== "touch" && event.buttons === 0) {
                setIntent("hover")
                queueWarm(event.currentTarget, sessionId)
              }
            }}
            onPointerLeave={event => { setIntent(null); cancelWarm(event.currentTarget) }}
            onPointerCancel={event => { setIntent(null); cancelWarm(event.currentTarget) }}
            onFocus={event => { if (isKeyboardFocus(event.currentTarget)) setIntent("focus"); warm(sessionId) }}
            onBlur={() => setIntent(null)}
            onPointerDown={event => { if (event.button === 0) warm(sessionId) }}
            onClick={invoke}>
            {pinned && !unread && (!status || status === "idle") ? (
              <PublicPart path="sidebar.chats.row.pin" value={{ Icon: Pin, selected }}>
                {({ Icon }) => <Icon className="size-3.5 text-muted-foreground" />}
              </PublicPart>
            ) : (
              <SessionStatusIndicator status={status} isUnread={unread} isStarting={status === "starting"} isActiveWork={status === "running"} />
            )}
            <PublicPart path="sidebar.chats.row.name" value={{ ...rowState, surface: "cloud" }}>
              <SessionTitle intent={intent} title={title} tooltip={title} />
            </PublicPart>
            {relativeTime ? (
              <span data-session-activity-time className="min-w-[1.25rem] shrink-0 text-end text-[11px] tabular-nums text-muted-foreground/80 transition-opacity duration-75 group-hover/menu-sub-item:opacity-0 group-focus-within/menu-sub-item:opacity-0 group-has-data-popup-open/menu-sub-item:opacity-0 pointer-coarse:opacity-0">
                <PublicPart path="sidebar.chats.row.time" value={{ surface: "cloud", selected }}>{relativeTime}</PublicPart>
              </span>
            ) : null}
          </SidebarMenuSubButton>
        )}
      </PublicPart>
      <SessionActionsDropdown actions={actions} sessionId={sessionId} compact className="absolute end-1.5 top-1/2 -translate-y-1/2 pointer-coarse:size-8" />
    </ActionContextMenu>
  </SidebarMenuSubItem>
}
