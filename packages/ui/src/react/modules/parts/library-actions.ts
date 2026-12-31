import type { Glyph } from "../contract"

type AddKind = "connection" | "skill" | "command" | "agent" | "plugin" | "mcp" | "workspace-mcp"
type Recipient = "person" | "team"
type Scope = "project" | "global"

export type Parts = {
  /** @preserve */
  "library.add.direct": { label: string; Icon: Glyph; kind: AddKind; disabled: boolean; pending: boolean }
  /** @preserve */
  "library.add.picker.trigger": { Icon: Glyph; disabled: boolean; pending: boolean }
  /** @preserve */
  "library.connector.add": { label: string; Icon: Glyph }
  /** @preserve */
  "library.connector.dialog": { step: "connector" | "destination"; busy: boolean }
  /** @preserve */
  "library.connector.back": { label: string; Icon: Glyph; disabled: boolean }
  /** @preserve */
  "library.connector.heading": { title: string; step: "connector" | "destination" }
  /** @preserve */
  "library.connector.search": { placeholder: string }
  /** @preserve */
  "library.connector.choice": { custom: boolean }
  /** @preserve */
  "library.connector.mark": { custom: boolean }
  /** @preserve */
  "library.connector.destination": { place: "account" | "computer"; Icon: Glyph; disabled: boolean }
  /** @preserve */
  "library.connector.review": { count: number }
  /** @preserve */
  "library.connector.review.dialog": { busy: boolean }
  /** @preserve */
  "library.connector.review.list": { count: number; busy: boolean }
  /** @preserve */
  "library.connector.review.signIn": { disabled: boolean }
  /** @preserve */
  "library.connector.review.dismiss": { label: string; disabled: boolean }
  /** @preserve */
  "library.connector.review.setUp": { count: number; disabled: boolean }
  /** @preserve */
  "library.connector.review.done": { label: string }

  /** @preserve */
  "library.inventory.entry.menu.trigger": { Icon: Glyph }
  /** @preserve */
  "library.inventory.entry.menu.open": { label: string }
  /** @preserve */
  "library.inventory.entry.menu.edit": { label: string }
  /** @preserve */
  "library.inventory.entry.menu.share": { label: string }
  /** @preserve */
  "library.inventory.entry.menu.duplicate": {}
  /** @preserve */
  "library.inventory.entry.menu.stopSharing": {}
  /** @preserve */
  "library.inventory.entry.menu.delete": {}

  /** @preserve */
  "library.share.recipient": { kind: Recipient; disabled: boolean }
  /** @preserve */
  "library.share.picker.empty": { kind: Recipient; label: string }
  /** @preserve */
  "library.share.picker.choice": { kind: Recipient; disabled: boolean }
  /** @preserve */
  "library.share.error": {}

  /** @preserve */
  "library.plugins.heading": { label: string }
  /** @preserve */
  "library.plugins.scope.project": { label: string; selected: boolean }
  /** @preserve */
  "library.plugins.scope.global": { label: string; selected: boolean; disabled: boolean }
  /** @preserve */
  "library.plugins.refresh": { label: string; scope: Scope }
  /** @preserve */
  "library.plugins.config": { label: string; scope: Scope }
  /** @preserve */
  "library.plugins.suggested.heading": { label: string }
  /** @preserve */
  "library.plugins.suggested.guide": { label: string; expanded: boolean }
  /** @preserve */
  "library.plugins.suggested.add": { scope: Scope; installed: boolean; disabled: boolean }
  /** @preserve */
  "library.plugins.empty": { label: string; scope: Scope }
  /** @preserve */
  "library.plugins.installed": { Icon: Glyph; removable: boolean }
  /** @preserve */
  "library.plugins.installed.remove": { scope: Scope; disabled: boolean }
  /** @preserve */
  "library.plugins.package": { label: string; placeholder: string; scope: Scope }
  /** @preserve */
  "library.plugins.add": { scope: Scope; disabled: boolean }
  /** @preserve */
  "library.plugins.status": { scope: Scope }
}
