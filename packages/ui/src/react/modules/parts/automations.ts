import type { ReactNode } from "react"
import type { Glyph } from "../contract"

type State = "active" | "inactive" | "needs_attention" | "archived"
type Status = "queued" | "claimed" | "running" | "succeeded" | "failed" | "cancelled" | "skipped"
type Frequency = "once" | "daily" | "weekly" | "interval" | "calendar"

export type Parts = {
  /** @preserve */
  "automations.chat.card": { label: string; state: "draft" | "scheduled"; blocked: boolean }
  /** @preserve */
  "automations.editor.cancel": { label: string; disabled: boolean }
  /** @preserve */
  "automations.editor.submit": { disabled: boolean }
  /** @preserve */
  "automations.editor.model": { label: string; open: boolean }
  /** @preserve */
  "automations.editor.access": {}
  /** @preserve */
  "automations.editor.form": { busy: boolean }
  "automations.list.create": { label: string; Icon: Glyph; invoke: () => void; placement: "header" | "empty" }
  /** @preserve */
  "automations.list.search": { placeholder: string; Icon: Glyph; searching: boolean }
  "automations.list.archived": { label: string; Icon: Glyph; selected: boolean; invoke: () => void }
  "automations.list.empty": { title: string; Icon: Glyph; reason: "initial" | "search" | "archived" }
  /** @preserve */
  "automations.list.retry": { label: string; Icon: Glyph }
  "automations.list.columns": { slots: { name: ReactNode; nextRun: ReactNode; lastRun: ReactNode } }
  "automations.list.columns.name": { label: string }
  "automations.list.columns.nextRun": { label: string }
  "automations.list.columns.lastRun": { label: string }
  /** @preserve */
  "automations.list.item": { compact: boolean; state: State; pendingApproval: boolean; lastRun: Status | null }
  "automations.list.item.noRuns": { label: string }
  "automations.list.shared.heading": { label: string; count: number }
  /** @preserve */
  "automations.list.shared.retry": { label: string }

  "automations.detail.back": { label: string; title: string; Icon: Glyph; invoke: () => void }
  /** @preserve */
  "automations.detail.toolbar": { state: State; busy: boolean; editable: boolean }
  "automations.detail.settings.schedule": { label: string; Icon: Glyph; kind: Frequency | "event" }
  "automations.detail.settings.nextRun": { label: string; Icon: Glyph; state: State }
  /** @preserve */
  "automations.detail.settings.more": { label: string; Icon: Glyph }
  "automations.detail.settings.model": { label: string }
  "automations.detail.settings.timeLimit": { label: string }
  "automations.detail.settings.integrations": { label: string }
  "automations.detail.settings.revision": { label: string }
  "automations.detail.history.heading": { label: string; count: number }
  "automations.detail.history.empty": { label: string }
  /** @preserve */
  "automations.detail.history.retry": { label: string }
  /** @preserve */
  "automations.detail.history.item": { status: Status; trigger: "scheduled" | "recovery" | "manual"; selected: boolean; pendingApproval: boolean }
  "automations.detail.history.receipt.result": { label: string; structured: boolean }
  "automations.detail.history.receipt.tools": { label: string; count: number }
  /** @preserve */
  "automations.detail.history.receipt.steps": { label: string; Icon: Glyph; expanded: boolean }
  /** @preserve */
  "automations.detail.history.receipt.retry": { label: string; disabled: boolean }

  "automations.editor.heading": { label: string; mode: "create" | "edit" }
  /** @preserve */
  "automations.editor.name": { label: string; placeholder: string }
  /** @preserve */
  "automations.editor.instructions": { label: string; placeholder: string }
  /** @preserve */
  "automations.editor.schedule.frequency": { label: string; kind: Frequency }
  /** @preserve */
  "automations.editor.schedule.time": { label: string; kind: "daily" | "weekly" }
  /** @preserve */
  "automations.editor.schedule.runAt": { label: string }
  /** @preserve */
  "automations.editor.schedule.days": { label: string; kind: "weekly" | "interval" }
  /** @preserve */
  "automations.editor.schedule.interval.every": { label: string }
  /** @preserve */
  "automations.editor.schedule.interval.start": { label: string }
  /** @preserve */
  "automations.editor.schedule.interval.end": { label: string }
  /** @preserve */
  "automations.editor.schedule.calendar.moment": { label: string }
  /** @preserve */
  "automations.editor.schedule.timezone": { label: string }
  /** @preserve */
  "automations.local.start": { label: string }
  /** @preserve */
  "automations.local.paused": { label: string; Icon: Glyph }
}
