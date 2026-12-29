import type { Glyph } from "../contract"

type RowSurface = "workspace" | "feed" | "recent" | "pinned" | "archived" | "cloud"
type FeedSection = "today" | "yesterday" | "earlier" | "active" | "inactive" | "all" | "scheduled"

export type Parts = {
  "sidebar.navigation.dashboard": { label: string; Icon: Glyph; selected: boolean; invoke: () => void }
  "sidebar.navigation.automations": { label: string; Icon: Glyph; selected: boolean; standalone: boolean; needsAttention: boolean; invoke: () => void }
  /** @preserve */
  "sidebar.navigation.automations.attention": { notice: boolean }
  "sidebar.navigation.drive": { label: string; Icon: Glyph; selected: boolean; standalone: boolean; invoke: () => void }
  "sidebar.navigation.library": { label: string; Icon: Glyph; selected: boolean; standalone: boolean; invoke: () => void }
  /** @preserve */
  "sidebar.pinned.list": { count: number }
  /** @preserve */
  "sidebar.archived.list": { count: number }
  /** @preserve */
  "sidebar.feed.section": { section: FeedSection; count: number; recent: boolean }
  "sidebar.feed.section.heading": { label: string; section: FeedSection; count: number; recent: boolean }
  "sidebar.feed.empty": { label: string; recent: boolean }
  "sidebar.feed.shelf.name": { archived: boolean; expanded: boolean; count: number }
  /** @preserve */
  "sidebar.feed.shelf.unpin": { label: string; Icon: Glyph }
  /** @preserve */
  "sidebar.chats.row": { surface: RowSurface; selected: boolean; pinned: boolean; archived: boolean; unread: boolean; invoke: () => void }
  "sidebar.chats.row.name": { surface: RowSurface; selected: boolean; pinned: boolean; archived: boolean; unread: boolean }
  "sidebar.chats.row.status": { status: "idle" | "starting" | "working" | "waiting" | "error" | "unread"; unread: boolean }
  "sidebar.chats.row.pin": { Icon: Glyph; selected: boolean }
  "sidebar.chats.row.time": { surface: RowSurface; selected: boolean }
  /** @preserve */
  "sidebar.chats.row.shortcut": { digit: number }
  "sidebar.chats.row.subtitle": { selected: boolean }
  /** @preserve */
  "sidebar.chats.row.decision": { selected: boolean }
  /** @preserve */
  "sidebar.chats.row.menu": { label: string; Icon: Glyph }
  /** @preserve */
  "sidebar.chats.row.archive": { label: string; Icon: Glyph; archived: boolean }
  /** @preserve */
  "sidebar.chats.selection": { label: string; count: number }
  /** @preserve */
  "sidebar.chats.selection.addToGroup": { label: string; Icon: Glyph; count: number }
  /** @preserve */
  "sidebar.chats.selection.archive": { archived: boolean; count: number; Icon: Glyph }
  "sidebar.chats.selection.clear": { label: string; Icon: Glyph; count: number; invoke: () => void }
  /** @preserve */
  "sidebar.chats.draft": { selected: boolean; pending: boolean; failed: boolean }
  "sidebar.chats.draft.name": { selected: boolean; pending: boolean }
  "sidebar.chats.sideChat.toggle": { label: string; expanded: boolean; count: number; invoke: () => void }
  /** @preserve */
  "sidebar.chats.sideChat.row": { selected: boolean; split: boolean; invoke: () => void }
  "sidebar.chats.sideChat.name": { selected: boolean; split: boolean }
  "sidebar.chats.sideChat.status": { status: "waiting" | "working" | "error" | "idle" }
  /** @preserve */
  "sidebar.chats.remote": { selected: boolean; waiting: boolean; invoke: () => void }
  "sidebar.chats.remote.name": { selected: boolean; waiting: boolean }
  "sidebar.chats.remote.status": { waiting: boolean }
  /** @preserve */
  "sidebar.cloud.history": { label: string }
  "sidebar.cloud.heading": { label: string; Icon: Glyph; expanded: boolean; loading: boolean; invoke: () => void }
  "sidebar.cloud.refresh": { label: string; Icon: Glyph; disabled: boolean; invoke: () => void }
  "sidebar.cloud.create": { label: string; Icon: Glyph; disabled: boolean; invoke: () => void }
  /** @preserve */
  "sidebar.cloud.create.form": { label: string; disabled: boolean }
  /** @preserve */
  "sidebar.cloud.create.name": { label: string; placeholder: string; disabled: boolean }
  /** @preserve */
  "sidebar.cloud.create.cancel": { label: string; disabled: boolean }
  /** @preserve */
  "sidebar.cloud.create.submit": { label: string; disabled: boolean }
  /** @preserve */
  "sidebar.cloud.search": { label: string; placeholder: string; Icon: Glyph; searching: boolean }
  /** @preserve */
  "sidebar.cloud.search.clear": { label: string; Icon: Glyph }
  "sidebar.cloud.search.noMatches": { label: string; hasMore: boolean }
  "sidebar.cloud.empty": { label: string }
  "sidebar.cloud.empty.start": { label: string; invoke: () => void }
  /** @preserve */
  "sidebar.cloud.list": { label: string; count: number; loading: boolean; searching: boolean }
  "sidebar.cloud.older": { label: string; disabled: boolean; searching: boolean; invoke: () => void }
  /** @preserve */
  "sidebar.cloud.archived": { label: string; Icon: Glyph; count: number }
  "sidebar.cloud.archived.older": { label: string; disabled: boolean; invoke: () => void }
}
