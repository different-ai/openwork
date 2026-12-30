import type { Glyph } from "../contract"

type State = "active" | "inactive" | "needs_attention" | "archived"
type Target = "cloud" | "desktop"
type Status = "queued" | "claimed" | "running" | "succeeded" | "failed" | "cancelled" | "skipped"

export type Parts = {
  "automations.loading": { label: string }
  /** @preserve */
  "automations.organization": {}
  /** @preserve */
  "automations.list.error": {}
  "automations.list.empty.description": { label: string; searching: boolean }
  /** @preserve */
  "automations.list.desktop": { label: string; Icon: Glyph; count: number; expanded: boolean; pendingApproval: boolean; attention: boolean }
  "automations.list.shared.loading": { label: string }
  /** @preserve */
  "automations.list.shared.error": {}
  /** @preserve */
  "automations.list.shared.item": { target: Target }
  /** @preserve */
  "automations.list.shared.item.copy": { disabled: boolean; pending: boolean }
  /** @preserve */
  "automations.list.shared.item.error": {}

  /** @preserve */
  "automations.editor.back": { title: string; Icon: Glyph }
  /** @preserve */
  "automations.editor.placement": { target: Target; multiple: boolean }
  /** @preserve */
  "automations.editor.workflow": { blocked: boolean }
  /** @preserve */
  "automations.detail.unavailable": {}
  "automations.detail.unavailable.back": { label: string; invoke: () => void }
  "automations.detail.back.iconOnly": { title: string; Icon: Glyph; invoke: () => void }
  /** @preserve */
  "automations.detail.heading": { state: State }
  /** @preserve */
  "automations.detail.instructions": {}
  "automations.detail.instructions.heading": { label: string }
  "automations.detail.instructions.toggle": { label: string; expanded: boolean; invoke: () => void }

  "automations.detail.toolbar.edit": { label: string; Icon: Glyph; invoke: () => void }
  /** @preserve */
  "automations.detail.toolbar.more": { title: string; Icon: Glyph }
  /** @preserve */
  "automations.detail.toolbar.restore": { disabled: boolean }
  /** @preserve */
  "automations.detail.toolbar.run": { disabled: boolean }
  /** @preserve */
  "automations.detail.toolbar.runInCloud": { disabled: boolean }
  /** @preserve */
  "automations.detail.toolbar.schedule": { active: boolean; disabled: boolean }
  /** @preserve */
  "automations.detail.toolbar.archive": { disabled: boolean }
  /** @preserve */
  "automations.detail.sharing": { open: boolean; Icon: Glyph }
  /** @preserve */
  "automations.detail.sharing.dialog": { busy: boolean }
  /** @preserve */
  "automations.detail.sharing.error": {}
  /** @preserve */
  "automations.detail.sharing.retry": { label: string }
  "automations.detail.sharing.loading": { label: string }

  /** @preserve */
  "automations.detail.offline": {}
  /** @preserve */
  "automations.detail.attention": { model: boolean; editable: boolean }
  /** @preserve */
  "automations.detail.attention.repair": { label: string }
  "automations.detail.settings.target": { label: string; Icon: Glyph; target: Target }
  "automations.detail.settings.nextRun.caption": { label: string; state: State }
  /** @preserve */
  "automations.detail.settings.value": { field: "schedule" | "nextRun" | "target" | "model" | "timeLimit" | "integrations" | "revision" }

  "automations.detail.history.loading": {}
  /** @preserve */
  "automations.detail.history.error": {}
  "automations.detail.history.close": { label: string; invoke: () => void }
  /** @preserve */
  "automations.detail.history.item.open": { selected: boolean; status: Status }
  /** @preserve */
  "automations.detail.history.item.cancel": { disabled: boolean }
  /** @preserve */
  "automations.detail.history.item.usage": {}
  /** @preserve */
  "automations.detail.history.execution": { target: Target; Icon: Glyph }
  "automations.detail.history.receipt.heading": { label: string; Icon: Glyph }
  "automations.detail.history.receipt.loading": {}
  /** @preserve */
  "automations.detail.history.receipt.error": { reason: "unavailable" | "mismatch" | "stale" }
  /** @preserve */
  "automations.detail.history.receipt.openLocal": { label: string }
  /** @preserve */
  "automations.detail.history.receipt.reconnect": {}
}
