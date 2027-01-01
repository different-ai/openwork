import type { Glyph } from "../contract"
import type { EditableField } from "../part-contract"

export type Parts = {
  /** @preserve */
  "sidebar.feed.options.groupBy": { label: string; selected: "day" | "activity" | "none"; isDefault: boolean }
  /** @preserve */
  "sidebar.feed.options.groupBy.day": { label: string }
  /** @preserve */
  "sidebar.feed.options.groupBy.activity": { label: string }
  /** @preserve */
  "sidebar.feed.options.groupBy.none": { label: string }
  /** @preserve */
  "sidebar.feed.options.sortBy": { label: string; selected: "activity" | "created"; isDefault: boolean }
  /** @preserve */
  "sidebar.feed.options.sortBy.activity": { label: string }
  /** @preserve */
  "sidebar.feed.options.sortBy.created": { label: string }
  /** @preserve */
  "sidebar.projects.recent.options.sortBy": { label: string; selected: "activity" | "created" | "name" }
  /** @preserve */
  "sidebar.projects.recent.options.sortBy.activity": { label: string }
  /** @preserve */
  "sidebar.projects.recent.options.sortBy.created": { label: string }
  /** @preserve */
  "sidebar.projects.recent.options.sortBy.name": { label: string }
  /** @preserve */
  "sidebar.projects.recent.options.scheduled": { label: string; selected: "shown" | "grouped" | "hidden" }
  /** @preserve */
  "sidebar.projects.recent.options.scheduled.shown": { label: string }
  /** @preserve */
  "sidebar.projects.recent.options.scheduled.grouped": { label: string }
  /** @preserve */
  "sidebar.projects.recent.options.scheduled.hidden": { label: string }
  /** @preserve */
  "sidebar.projects.missingHome": { label: string }
  /** @preserve */
  "sidebar.feed.section.scheduled.disclosure": { Icon: Glyph; recent: boolean; count: number }
  /** @preserve */
  "sidebar.feed.shelf.disclosure": {
    Icon: Glyph; archived: boolean; expanded: boolean; count: number
    showWorkspace: EditableField<boolean>
  }
  /** @preserve */
  "sidebar.feed.shelf.attention": { status: "needs-you" | "unread" }
  /** @preserve */
  "sidebar.feed.shelf.list": { archived: boolean; count: number }
  /** @preserve */
  "sidebar.archived.disclosure": { Icon: Glyph; expanded: boolean; count: number }
  /** @preserve */
  "sidebar.workspaces.list": { count: number }
  /** @preserve */
  "sidebar.workspaces.item.loading": { label: string; selected: boolean }
  /** @preserve */
  "sidebar.workspaces.item.status": { selected: boolean; error: boolean; loading: boolean }
  /** @preserve */
  "sidebar.projects.settings": { label: string; Icon: Glyph; kind: "folder" | "group" }
  /** @preserve */
  "sidebar.projects.groups.attention": { status: "needs-you" | "unread" }
  "sidebar.projects.groups.item.showMore": { label: string; invoke: () => void }
  /** @preserve */
  "sidebar.projects.recent.drop": { hasFiled: boolean }
  /** @preserve */
  "sidebar.session.dropZone": { accepting: boolean; dragOver: boolean }
  "sidebar.projects.recent.openArchived": { label: string; Icon: Glyph; invoke: () => void }
  "sidebar.projects.archived.heading": { label: string }
  /** @preserve */
  "sidebar.projects.archived.list": { count: number }
  /** @preserve */
  "sidebar.projects.archived.close": { label: string; Icon: Glyph }
  /** @preserve */
  "sidebar.projects.archived.search": { placeholder: string }
  "sidebar.projects.archived.empty": { label: string; filtered: boolean }
  /** @preserve */
  "sidebar.feed.rows": { count: number; recent: boolean }
  /** @preserve */
  "sidebar.feed.history.loading": { label: string }
  /** @preserve */
  "sidebar.feed.history.preview": { label: string; count: number; failed: boolean }
  /** @preserve */
  "sidebar.feed.history.preview.row": {}
  /** @preserve */
  "sidebar.feed.history.failed": { label: string }
  /** @preserve */
  "sidebar.feed.history.retry": { label: string }
}
