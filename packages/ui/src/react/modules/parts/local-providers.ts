import type { Glyph } from "../contract"

type Scope = "project" | "global"
type CheckState = "pending" | "pass" | "warn" | "fail" | "skip"
type OllamaState = "checking" | "running" | "unreachable"

export type Parts = {
  /** @preserve */
  "library.detail.back": { label: string; Icon: Glyph }
  "library.detail.loading": { label: string }
  "library.detail.unavailable": { label: string }
  /** @preserve */
  "library.detail.openInDen": { label: string; Icon: Glyph }
  /** @preserve */
  "library.detail.actions": { label: string; Icon: Glyph }
  /** @preserve */
  "library.detail.menuItem": { kind: "share" | "chat" | "hide" | "show" | "reconnect" | "remove"; label: string }
  /** @preserve */
  "library.detail.connect": { label: string; busy: boolean }
  /** @preserve */
  "library.inventory.signUp": {}
  "cloud.signIn.button": { label: string; disabled: boolean }
  /** @preserve */
  "library.inventory.entry.cancelSignIn": { label: string }
  /** @preserve */
  "library.setup": { guided: boolean }
  /** @preserve */
  "library.setup.providerSettings": {}
  /** @preserve */
  "library.setup.verify": { location: "row" | "detail"; busy: boolean; disabled: boolean }
  /** @preserve */
  "library.create.check.step": {
    kind: "reach" | "protocol" | "sign-in" | "registration" | "tools"
    status: CheckState
  }
  /** @preserve */
  "library.create.check.step.indicator": { status: CheckState }

  /** @preserve */
  "library.mcp.managedUnavailable": {}
  "library.mcp.capability": { kind: "tools" | "signIn"; label: string }
  /** @preserve */
  "library.mcp.details": { label: string; remote: boolean }
  /** @preserve */
  "library.mcp.reconnectReason": {}
  /** @preserve */
  "library.mcp.signIn": { reconnect: boolean; disabled: boolean }
  /** @preserve */
  "library.mcp.signOut": { busy: boolean; disabled: boolean }
  /** @preserve */
  "library.mcp.toggle": { enabled: boolean; disabled: boolean }
  /** @preserve */
  "library.mcp.remove": {}
  /** @preserve */
  "library.mcp.advanced": { label: string; Icon: Glyph; expanded: boolean }
  "library.mcp.advanced.guidance": { label: string }
  /** @preserve */
  "library.mcp.advanced.add": { label: string; Icon: Glyph }
  /** @preserve */
  "library.mcp.advanced.scope.project": { selected: boolean; label: string }
  /** @preserve */
  "library.mcp.advanced.scope.global": { selected: boolean; label: string }
  /** @preserve */
  "library.mcp.advanced.file": { scope: Scope; label: string; state: "missing" | "available" | "unknown" }
  /** @preserve */
  "library.mcp.advanced.reveal": { scope: Scope; busy: boolean; disabled: boolean }
  "library.mcp.advanced.docs": { label: string; Icon: Glyph }
  /** @preserve */
  "library.mcp.advanced.error": { scope: Scope }

  /** @preserve */
  "settings.providers.local.blocked": {}
  "settings.providers.ollama.heading": { title: string; status: OllamaState }
  "settings.providers.ollama.guidance": { label: string; status: OllamaState }
  /** @preserve */
  "settings.providers.ollama.refresh": { Icon: Glyph; disabled: boolean }
  /** @preserve */
  "settings.providers.ollama.error": {}
  /** @preserve */
  "settings.providers.ollama.status": { status: "checking" | "running"; count: number }
  "settings.providers.ollama.unreachable": { title: string }
  /** @preserve */
  "settings.providers.ollama.download": { label: string }
  /** @preserve */
  "settings.providers.ollama.models": { count: number }
  "settings.providers.ollama.models.heading": { label: string }
  "settings.providers.ollama.models.guidance": { label: string }
  /** @preserve */
  "settings.providers.ollama.models.selection": { selected: boolean }
  /** @preserve */
  "settings.providers.ollama.models.item": { selected: boolean }
  "settings.providers.ollama.empty": { title: string }
  /** @preserve */
  "settings.providers.ollama.pull.open": { label: string; empty: boolean }
  /** @preserve */
  "settings.providers.ollama.pull.progress": { busy: boolean }
  /** @preserve */
  "settings.providers.ollama.pull.heading": { title: string }
  /** @preserve */
  "settings.providers.ollama.pull.input": { label: string; placeholder: string }
  /** @preserve */
  "settings.providers.ollama.pull.cancel": { label: string }
  /** @preserve */
  "settings.providers.ollama.pull.confirm": { disabled: boolean }
  /** @preserve */
  "settings.providers.ollama.sync": { busy: boolean; disabled: boolean }
  /** @preserve */
  "settings.providers.ollama.defaultModel": { checked: boolean }
  /** @preserve */
  "settings.providers.ollama.install": { busy: boolean; disabled: boolean }
  /** @preserve */
  "settings.providers.ollama.receipt": {}
}
