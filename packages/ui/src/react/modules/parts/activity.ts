import type { Glyph } from "../contract"

type Surface = "page" | "panel"
type Resource = "skill" | "plugin" | "connection" | "provider"
type Filter = Exclude<Resource, "provider">
type Change = "available" | "updated" | "unavailable"

export type Parts = {
  /** @preserve */
  "activity.page": { label: string; filter: Filter | "all" }
  /** @preserve */
  "activity.filters": { label: string; selected: Filter | "all" }
  /** @preserve */
  "activity.filters.all": { label: string; selected: boolean }
  /** @preserve */
  "activity.filters.skills": { label: string; selected: boolean }
  /** @preserve */
  "activity.filters.plugins": { label: string; selected: boolean }
  /** @preserve */
  "activity.filters.connections": { label: string; selected: boolean }
  /** @preserve */
  "activity.group.heading": {}

  "activity.empty": { compact: boolean }
  "activity.empty.mark": { Icon: Glyph }
  "activity.empty.heading": { label: string }
  "activity.empty.description": { label: string }
  "activity.empty.browse": { label: string; invoke: () => void }

  /** @preserve */
  "activity.status.loading": { label: string; surface: Surface }
  /** @preserve */
  "activity.status.refreshError": { Icon: Glyph; surface: Surface; previouslyVerified: boolean }
  "activity.status.refreshError.retry": { label: string; invoke: () => void }
  "activity.status.noMatches": { label: string; Icon: Glyph; kind: Filter }
  "activity.status.noMatches.showAll": { label: string; invoke: () => void }
  /** @preserve */
  "activity.status.nothingShared": { label: string; surface: Surface }
  /** @preserve */
  "activity.status.nothingShared.browse": { label: string; surface: Surface }
  "activity.status.caughtUp": { label: string; Icon: Glyph }

  /** @preserve */
  "activity.row": { kind: Resource | "baseline"; change: Change | "baseline"; surface: Surface; unread: boolean; unavailable: boolean }
  "activity.row.mark": { Icon: Glyph; kind: Resource | "baseline"; change: Change | "baseline" }
  /** @preserve */
  "activity.row.service": { kind: Resource }
  /** @preserve */
  "activity.row.summary": { kind: Resource | "baseline" }
  /** @preserve */
  "activity.row.detail": { kind: Resource | "baseline" }
  /** @preserve */
  "activity.row.time": { surface: Surface }
  /** @preserve */
  "activity.row.unread": { label: string }
  /** @preserve */
  "activity.row.openLibrary": { label: string; surface: Surface }
  /** @preserve */
  "activity.row.openResource": { label: string; kind: Resource }
  /** @preserve */
  "activity.row.panelLink": { kind: Resource }
  /** @preserve */
  "activity.row.askAdmin": { label: string; title: string }
  /** @preserve */
  "activity.row.trySkill": { label: string }

  /** @preserve */
  "notifications.bell": { title: string; Icon: Glyph; open: boolean; unread: boolean; current: boolean }
  /** @preserve */
  "notifications.bell.unread": {}
  /** @preserve */
  "notifications.panel": { empty: boolean; unread: boolean; loading: boolean }
  /** @preserve */
  "notifications.panel.heading": { label: string }
  /** @preserve */
  "notifications.panel.viewAll": { label: string }
  "notifications.panel.earlier": { label: string }
}
