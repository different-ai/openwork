import type { ReactNode } from "react"
import type { Glyph } from "../contract"

type GroupKind = "project" | "folder" | "group"
type Screen = "chooser" | "local"

export type Parts = {
  "projects.info": { connected: boolean; slots: { heading: ReactNode; status: ReactNode } }
  "projects.info.heading": { connected: boolean; Icon: Glyph }
  /** @preserve */
  "projects.info.name": { connected: boolean }
  /** @preserve */
  "projects.info.status": { connected: boolean; label: string }
  /** @preserve */
  "projects.info.settings": { label: string; Icon: Glyph }
  "projects.history": { count: number; slots: { heading: ReactNode; list: ReactNode } }
  "projects.history.heading": { label: string; count: number }
  /** @preserve */
  "projects.history.list": { count: number }
  "projects.history.empty": { label: string }
  "projects.history.chat": { side: boolean; invoke: () => void }
  /** @preserve */
  "projects.history.chat.name": { side: boolean }
  "projects.history.chat.timestamp": { side: boolean }
  /** @preserve */
  "projects.history.archive": { label: string; Icon: Glyph; count: number }
  "projects.history.archive.chat": { invoke: () => void }
  /** @preserve */
  "projects.history.archive.restore": { label: string }
  "projects.history.archive.more": { label: string; invoke: () => void }

  /** @preserve */
  "projects.create": { busy: boolean; hasError: boolean }
  /** @preserve */
  "projects.create.heading": { title: string }
  /** @preserve */
  "projects.create.name": { label: string; disabled: boolean }
  /** @preserve */
  "projects.create.error": {}
  /** @preserve */
  "projects.create.cancel": { label: string; disabled: boolean }
  /** @preserve */
  "projects.create.submit": { label: string; disabled: boolean }

  /** @preserve */
  "projects.group.create": { kind: GroupKind }
  /** @preserve */
  "projects.group.create.heading": { title: string; kind: GroupKind }
  /** @preserve */
  "projects.group.create.name": { placeholder: string; kind: GroupKind }
  /** @preserve */
  "projects.group.create.cancel": { label: string; kind: GroupKind }
  /** @preserve */
  "projects.group.create.save": { label: string; kind: GroupKind; disabled: boolean }

  /** @preserve */
  "projects.workspace.rename.heading": { title: string }
  "projects.workspace.rename.description": { label: string }
  /** @preserve */
  "projects.workspace.rename.name": { label: string; placeholder: string }
  /** @preserve */
  "projects.workspace.rename.cancel": { label: string; disabled: boolean }
  /** @preserve */
  "projects.workspace.rename.save": { label: string; disabled: boolean }

  /** @preserve */
  "projects.workspace.create.heading": { title: string; screen: Screen }
  "projects.workspace.create.description": { label: string; screen: Screen }
  "projects.workspace.create.back": { label: string; Icon: Glyph; disabled: boolean; invoke: () => void }
  /** @preserve */
  "projects.workspace.create.local": { title: string; Icon: Glyph; disabled: boolean; invoke: () => void }
  /** @preserve */
  "projects.workspace.create.local.badge": { label: string }
  /** @preserve */
  "projects.workspace.create.importConfig": { label: string; disabled: boolean }
  /** @preserve */
  "projects.workspace.create.selectFolder": { label: string; Icon: Glyph; selected: boolean; disabled: boolean }
  /** @preserve */
  "projects.workspace.create.analytics": { title: string; Icon: Glyph }
  /** @preserve */
  "projects.workspace.create.analytics.name": { label: string; placeholder: string; disabled: boolean }
  /** @preserve */
  "projects.workspace.create.progress": { failed: boolean; expanded: boolean }
  /** @preserve */
  "projects.workspace.create.progress.logs": { label: string; expanded: boolean }
  /** @preserve */
  "projects.workspace.create.worker.setup": { disabled: boolean }
  /** @preserve */
  "projects.workspace.create.worker.retry": { disabled: boolean }
  /** @preserve */
  "projects.workspace.create.worker.debug": {}
  /** @preserve */
  "projects.workspace.create.worker.confirm": { label: string; disabled: boolean; busy: boolean }
  /** @preserve */
  "projects.workspace.create.error": {}
  /** @preserve */
  "projects.workspace.create.cancel": { label: string; disabled: boolean }
  /** @preserve */
  "projects.workspace.create.confirm": { label: string; disabled: boolean; busy: boolean }
}
