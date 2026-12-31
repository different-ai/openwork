import type { Glyph } from "../contract"

type ComponentKind = "skill" | "command" | "agent" | "mcp"
type CreateKind = ComponentKind | "plugin"
type AddKind = CreateKind | "connection" | "workspace-mcp"
type Auth = "oauth" | "apikey" | "none"
type Group = "signin" | "setup" | "request" | "key" | "instant" | "added"

export type Parts = {
  /** @preserve */
  "library.add.picker": { title: string }
  /** @preserve */
  "library.add.picker.choice": { label: string; Icon: Glyph; kind: AddKind; selected: boolean }
  /** @preserve */
  "library.add.picker.cancel": { label: string }
  /** @preserve */
  "library.add.picker.continue": { label: string; disabled: boolean }

  /** @preserve */
  "library.create.name": { kind: CreateKind; label: string; placeholder: string; disabled: boolean }
  /** @preserve */
  "library.create.description": { kind: CreateKind; label: string; placeholder: string; disabled: boolean }
  /** @preserve */
  "library.create.instructions": { kind: CreateKind; label: string; placeholder: string; disabled: boolean }
  /** @preserve */
  "library.create.endpoint": { label: string; placeholder: string; disabled: boolean }
  /** @preserve */
  "library.create.authentication": { disabled: boolean }
  /** @preserve */
  "library.create.authentication.choice": { method: Auth; selected: boolean; disabled: boolean }
  /** @preserve */
  "library.create.authentication.secret": { disabled: boolean }
  /** @preserve */
  "library.create.check": { state: "checking" | "passed" | "failed" | "unavailable" }
  /** @preserve */
  "library.create.check.edit": { label: string; disabled: boolean }
  /** @preserve */
  "library.create.check.continue": { passed: boolean; disabled: boolean }
  /** @preserve */
  "library.create.cancel": { label: string; kind: CreateKind; disabled: boolean }
  /** @preserve */
  "library.create.submit": { kind: CreateKind; disabled: boolean }
  "library.create.plugin.heading": { label: string }
  "library.create.plugin.empty": { label: string }
  /** @preserve */
  "library.create.plugin.add": { kind: ComponentKind; label: string; Icon: Glyph; disabled: boolean }
  /** @preserve */
  "library.create.plugin.remove": { kind: ComponentKind; Icon: Glyph; disabled: boolean }
  /** @preserve */
  "library.create.plugin.name": { kind: ComponentKind; placeholder: string; disabled: boolean }
  /** @preserve */
  "library.create.plugin.description": { kind: ComponentKind; placeholder: string; disabled: boolean }
  /** @preserve */
  "library.create.plugin.instructions": { kind: ComponentKind; placeholder: string; disabled: boolean }
  /** @preserve */
  "library.create.plugin.preset": { selected: boolean; disabled: boolean }
  /** @preserve */
  "library.create.plugin.custom": { label: string; disabled: boolean }
  /** @preserve */
  "library.create.plugin.endpoint": { placeholder: string; disabled: boolean }

  /** @preserve */
  "library.edit.name": { label: string; disabled: boolean }
  /** @preserve */
  "library.edit.description": { label: string; disabled: boolean }
  /** @preserve */
  "library.edit.instructions": { label: string; disabled: boolean }
  /** @preserve */
  "library.edit.shared": { disabled: boolean }
  /** @preserve */
  "library.edit.copy": { label: string; disabled: boolean }
  /** @preserve */
  "library.edit.cancel": { label: string; disabled: boolean }
  /** @preserve */
  "library.edit.save": { shared: boolean; disabled: boolean }

  /** @preserve */
  "library.share.preview": {}
  /** @preserve */
  "library.share.heading": { label: string }
  /** @preserve */
  "library.share.everyone": { selected: boolean; disabled: boolean }
  /** @preserve */
  "library.share.owner": {}
  /** @preserve */
  "library.share.addPerson": { label: string; Icon: Glyph; disabled: boolean }
  /** @preserve */
  "library.share.addTeam": { label: string; Icon: Glyph; disabled: boolean }
  /** @preserve */
  "library.share.remove": { kind: "team" | "person"; disabled: boolean }
  /** @preserve */
  "library.share.summary": { shared: boolean }
  /** @preserve */
  "library.share.cancel": { label: string; disabled: boolean }
  /** @preserve */
  "library.share.submit": { shared: boolean; disabled: boolean }

  "library.catalog.heading": { label: string }
  /** @preserve */
  "library.catalog.search": { placeholder: string; Icon: Glyph; searching: boolean }
  /** @preserve */
  "library.catalog.group": { kind: Group; count: number }
  "library.catalog.group.expand": { label: string; expanded: boolean; invoke: () => void }
  /** @preserve */
  "library.catalog.entry": { added: boolean; needsSetup: boolean; problem: boolean }
  /** @preserve */
  "library.catalog.entry.request": { custom: boolean }
  /** @preserve */
  "library.catalog.entry.setup": {}
  /** @preserve */
  "library.catalog.entry.settings": {}
  /** @preserve */
  "library.catalog.entry.signIn": { disabled: boolean }
  /** @preserve */
  "library.catalog.entry.pick": { needsSetup: boolean; connect: boolean }
  "library.catalog.entry.added": { label: string; Icon: Glyph }
  "library.catalog.empty": { label: string; searching: boolean }
  /** @preserve */
  "library.catalog.retry": { label: string }
  "library.catalog.browse": { label: string; Icon: Glyph; invoke: () => void }
  /** @preserve */
  "library.catalog.custom": { label: string }

  /** @preserve */
  "library.setup.cloud": { disabled: boolean }
  /** @preserve */
  "library.setup.locked": { disabled: boolean }
  /** @preserve */
  "library.setup.submit": { method: Auth; disabled: boolean }
  /** @preserve */
  "library.setup.cancel": { label: string; disabled: boolean }
  /** @preserve */
  "library.setup.notice": { locked: boolean; needsSetup: boolean }
  /** @preserve */
  "library.setup.secret": { disabled: boolean }
}
