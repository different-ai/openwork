import type { ReactNode } from "react"
import type { Glyph } from "../contract"

type Kind = "app" | "connection" | "mcp" | "skill" | "command" | "agent" | "plugin" | "model"
type Category = "all" | Kind
type Section = "mac" | "mine" | "openwork"
type Status = "hidden" | "blocked" | "attention" | "setup" | "ready"

export type Parts = {
  /** @preserve */
  "library.accountView": {}
  "library.view": {}
  "library.heading": { label: string }
  /** @preserve */
  "library.toolbar": { category: Category; browsing: boolean; guided: boolean }
  /** @preserve */
  "library.toolbar.search": { placeholder: string; browsing: boolean; searching: boolean }
  "library.toolbar.categories": { category: Category; models: boolean }
  "library.toolbar.categories.item": { category: Category; label: string; selected: boolean; guided: boolean; invoke: () => void }
  "library.toolbar.needsSignIn": { label: string; count: number; selected: boolean; invoke: () => void }
  /** @preserve */
  "library.toolbar.back": { label: string; Icon: Glyph }
  /** @preserve */
  "library.toolbar.add": { label: string; Icon: Glyph; kind: "connection" | "skill" | "plugin" | "mcp"; disabled: boolean; browseOnly: boolean }
  /** @preserve */
  "library.toolbar.manageModels": { label: string; Icon: Glyph }
  /** @preserve */
  "library.toolbar.more": { label: string; Icon: Glyph; restricted: boolean }
  /** @preserve */
  "library.toolbar.status": { tone: "warning" | "info" }
  /** @preserve */
  "library.add": { label: string; disabled: boolean; pending: boolean }
  /** @preserve */
  "library.catalog": { guided: boolean; preview: boolean; state: "ready" | "error" | "loading" }
  "library.inventory": { category: Category; searching: boolean; onlyNeedsSignIn: boolean; count: number; loading: boolean; signedOut: boolean }
  "library.inventory.preview": { disabled: boolean }
  "library.dialog": { busy: boolean }
  "library.dialog.back": { label: string; disabled: boolean }
  "library.inventory.section": { section: Section; count: number; slots: { heading: ReactNode; rows: ReactNode } }
  "library.inventory.section.heading": { section: Section; label: string; locked: boolean }
  "library.inventory.entry": {
    kind: Kind
    status: Status
    disabled: boolean
    connecting: boolean
    slots: { details: ReactNode; badge: ReactNode; actions: ReactNode }
  }
  "library.inventory.entry.details": { kind: Kind; disabled: boolean; connecting: boolean }
  /** @preserve */
  "library.inventory.entry.badge": { kind: Kind; status: Status }
  /** @preserve */
  "library.inventory.entry.actions": { kind: Kind; status: Status; connecting: boolean }
  /** @preserve */
  "library.detail.options": { canCheck: boolean }
  /** @preserve */
  "library.inventory.entry.options": { canShare: boolean }
  /** @preserve */
  "library.inventory.entry.menu": { canEdit: boolean; canDuplicate: boolean; shared: boolean }
  "library.inventory.empty": { title: string; category: Category; searching: boolean; failed: boolean; unavailable: boolean }
  "library.inventory.empty.clear": { label: string; invoke: () => void }
  /** @preserve */
  "library.inventory.empty.refresh": { label: string }
  /** @preserve */
  "library.inventory.empty.account": { label: string }
}
