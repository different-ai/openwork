import type { ReactNode } from "react"
import type { Glyph } from "../contract"

type Activity = "working" | "waiting" | "paused" | "on" | "off" | "ready"
type Scope = "all" | "connectors" | "skills"
type View = "browser" | "computer"

export type Parts = {
  /** @preserve */
  "agents.chat.proposal.responseForm": { disabled: boolean }
  /** @preserve */
  "agents.memory.form": { busy: boolean; conflict: boolean }
  /** @preserve */
  "agents.settings.budget.form": { saving: boolean }
  "agents.sidebar.heading": { label: string }
  /** @preserve */
  "agents.sidebar.create": { label: string; Icon: Glyph; disabled: boolean }
  /** @preserve */
  "agents.sidebar.row": { selected: boolean; disabled: boolean; working: boolean; needsAttention: boolean }
  /** @preserve */
  "agents.sidebar.row.avatar": { selected: boolean; compact: boolean }
  /** @preserve */
  "agents.sidebar.shared": { label: string; Icon: Glyph; disabled: boolean }
  /** @preserve */
  "agents.sidebar.offer": { disabled: boolean }
  "agents.sidebar.rename.heading": { label: string }
  /** @preserve */
  "agents.sidebar.rename.field": { label: string }
  /** @preserve */
  "agents.sidebar.rename.save": { disabled: boolean }
  /** @preserve */
  "agents.sidebar.delete.confirm": { disabled: boolean }

  "agents.header.breadcrumb": { label: string }
  /** @preserve */
  "agents.header.panel": { expanded: boolean; Icon: Glyph; invoke: () => void }
  /** @preserve */
  "agents.header.avatar": { compact: boolean }
  /** @preserve */
  "agents.header.location": { Icon: Glyph }
  /** @preserve */
  "agents.status": { state: Activity; announce: boolean }
  "agents.status.symbol": { state: "working"; kind: View | "routine"; Icon: Glyph }
  "agents.status.elapsed": { state: Activity }

  "agents.panel.close": { label: string; Icon: Glyph; invoke: () => void }
  /** @preserve */
  "agents.panel.identity": { state: Activity; shared: boolean }
  /** @preserve */
  "agents.panel.identity.avatar": { compact: boolean }
  /** @preserve */
  "agents.panel.run": { Icon: Glyph; disabled: boolean; paused: boolean }
  /** @preserve */
  "agents.panel.duplicate": { Icon: Glyph; disabled: boolean }
  /** @preserve */
  "agents.panel.share": { label: string; Icon: Glyph; expanded: boolean }
  /** @preserve */
  "agents.panel.share.add": { label: string; Icon: Glyph; disabled: boolean }
  /** @preserve */
  "agents.panel.share.search": { placeholder: string }
  "agents.panel.routines.heading": { label: string }
  /** @preserve */
  "agents.panel.routines.schedule": { enabled: boolean; disabled: boolean }
  "agents.panel.routines.empty": { label: string }
  "agents.panel.routines.mark": { Icon: Glyph; active: boolean }
  /** @preserve */
  "agents.panel.routines.latest": { label: string; Icon: Glyph; expanded: boolean }
  "agents.panel.navigation": { slots: { memory: ReactNode; settings: ReactNode } }
  "agents.panel.navigation.memory": { label: string; Icon: Glyph; invoke: () => void }
  "agents.panel.navigation.settings": { label: string; Icon: Glyph; invoke: () => void }
  /** @preserve */
  "agents.panel.access.manage": { label: string; title: string; Icon: Glyph; scope: "connectors" | "skills"; invoke: () => void }
  "agents.panel.access.retry": { label: string; scope: "connectors" | "skills"; invoke: () => void }
  /** @preserve */
  "agents.panel.access.computer": { Icon: Glyph; invoke: () => void }

  "agents.activity.heading": { label: string }
  "agents.activity.history": { label: string; title: string; Icon: Glyph; working: boolean; invoke: () => void }
  /** @preserve */
  "agents.activity.summary": { working: boolean; empty: boolean; invoke: () => void }
  "agents.activity.recent": { label: string }
  /** @preserve */
  "agents.activity.entry": { expanded: boolean; disabled: boolean; status: "working" | "done" | "failed" | "stopped"; invoke: () => void }
  "agents.activity.step.mark": { done: boolean }
  "agents.activity.back": { label: string; Icon: Glyph; invoke: () => void }
  "agents.activity.current": { label: string }
  "agents.activity.watch": { label: string; Icon: Glyph; view: View; invoke: () => void }

  "agents.memory.heading": { label: string }
  "agents.memory.back": { label: string; Icon: Glyph; invoke: () => void }
  "agents.memory.edit": { label: string; invoke: () => void }
  "agents.memory.history": { label: string }
  /** @preserve */
  "agents.memory.notes": { label: string; readOnly: boolean }
  /** @preserve */
  "agents.memory.reload": { label: string; conflict: boolean; disabled: boolean }
  /** @preserve */
  "agents.memory.save": { disabled: boolean; conflict: boolean }
  /** @preserve */
  "agents.memory.cancel": { label: string; disabled: boolean }
  "agents.memory.empty": { label: string }

  "agents.settings.heading": { label: string }
  "agents.settings.back": { label: string; Icon: Glyph; invoke: () => void }
  "agents.settings.catalog": { label: string }
  /** @preserve */
  "agents.settings.search": { label: string; placeholder: string; Icon: Glyph; scope: Scope }
  "agents.settings.search.clear": { label: string; Icon: Glyph; invoke: () => void }
  "agents.settings.search.reset": { label: string; invoke: () => void }
  "agents.settings.search.switchScope": { label: string; scope: Scope; invoke: () => void }
  "agents.settings.search.hint": { label: string; scope: Scope }
  "agents.settings.scope.all": { label: string; selected: boolean }
  "agents.settings.scope.connectors": { label: string; selected: boolean }
  "agents.settings.scope.skills": { label: string; selected: boolean }
  "agents.settings.loading": { label: string }
  "agents.settings.retry": { label: string; invoke: () => void }
  "agents.settings.connectors.heading": { label: string }
  "agents.settings.connectors.empty": { label: string }
  /** @preserve */
  "agents.settings.connectors.row": { expanded: boolean; disabled: boolean; enabled: boolean }
  /** @preserve */
  "agents.settings.connectors.row.shareLogin": { disabled: boolean }
  /** @preserve */
  "agents.settings.connectors.row.tools": { write: boolean; disabled: boolean; allowDisabled: boolean }
  "agents.settings.connectors.row.showAll": { label: string; invoke: () => void }
  "agents.settings.skills.heading": { label: string }
  /** @preserve */
  "agents.settings.skills.row": { disabled: boolean; granted: boolean }
  /** @preserve */
  "agents.settings.spend": { overBudget: boolean; unpriced: boolean }
  /** @preserve */
  "agents.settings.budget": { editable: boolean; capped: boolean; saving: boolean }
  /** @preserve */
  "agents.settings.budget.custom": { placeholder: string }
  /** @preserve */
  "agents.settings.budget.save": { disabled: boolean }
  /** @preserve */
  "agents.settings.posting.toggle": { label: string; expanded: boolean; invoke: () => void }
  /** @preserve */
  "agents.settings.posting.channel": { placeholder: string }
  /** @preserve */
  "agents.settings.posting.check": { disabled: boolean }

  "agents.chat.greeting": { label: string; standing: boolean }
  /** @preserve */
  "agents.chat.empty": { starter: boolean }
  "agents.chat.starters.watch": { label: string; invoke: () => void }
  "agents.chat.starters.morning": { label: string; invoke: () => void }
  "agents.chat.starters.follow": { label: string; invoke: () => void }
  "agents.chat.starters.other": { label: string; invoke: () => void }
  /** @preserve */
  "agents.chat.locked": {}
  "agents.chat.loading": { label: string }
  "agents.chat.jump": { invoke: () => void }
  "agents.chat.retry": { label: string; saved: boolean; invoke: () => void }
  /** @preserve */
  "agents.chat.composer": { label: string; disabled: boolean; sending: boolean }
  /** @preserve */
  "agents.chat.approval": { busy: boolean }
  /** @preserve */
  "agents.chat.change": { busy: boolean; stale: boolean }
  /** @preserve */
  "agents.chat.receipt": { grouped: boolean; denied: boolean }
  /** @preserve */
  "agents.chat.run": { summary: boolean; running: boolean }
  /** @preserve */
  "agents.chat.proposal": { disabled: boolean; busy: boolean }
  /** @preserve */
  "agents.chat.proposal.answer": { placeholder: string; disabled: boolean }

  "agents.desktop.launcher": { slots: { browser: ReactNode; computer: ReactNode } }
  /** @preserve */
  "agents.desktop.launcher.browser": { label: string; Icon: Glyph }
  /** @preserve */
  "agents.desktop.launcher.computer": { label: string; Icon: Glyph }
  /** @preserve */
  "agents.desktop.card": { view: View; watchable: boolean }
  /** @preserve */
  "agents.desktop.view": { label: string; Icon: Glyph; view: View; disabled: boolean; selected: boolean }
  /** @preserve */
  "agents.desktop.tab": { selected: boolean; loading: boolean; Icon: Glyph }
  /** @preserve */
  "agents.desktop.newTab": { label: string; Icon: Glyph; disabled: boolean }
  /** @preserve */
  "agents.desktop.stop": { disabled: boolean }
  "agents.desktop.close": { label: string; Icon: Glyph; invoke: () => void }
  /** @preserve */
  "agents.desktop.back": { label: string; Icon: Glyph; disabled: boolean }
  /** @preserve */
  "agents.desktop.forward": { label: string; Icon: Glyph; disabled: boolean }
  /** @preserve */
  "agents.desktop.reload": { label: string; Icon: Glyph; disabled: boolean; loading: boolean }
  /** @preserve */
  "agents.desktop.address": { label: string; placeholder: string; Icon: Glyph; disabled: boolean }
  /** @preserve */
  "agents.desktop.openPage": { label: string; Icon: Glyph }
  /** @preserve */
  "agents.desktop.status": { state: "control" | "waiting" | "stopped" }
  "agents.artifact.updated": { label: string }
  /** @preserve */
  "agents.artifact.actions": { label: string; Icon: Glyph }
  /** @preserve */
  "agents.artifact.item": { kind: "open-tab" | "download" | "copy-link" | "share"; Icon: Glyph }
  "agents.artifact.close": { label: string; Icon: Glyph; invoke: () => void }
}
