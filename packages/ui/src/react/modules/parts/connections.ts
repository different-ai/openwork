import type { Glyph } from "../contract"

export type Parts = {
  /** @preserve */
  "connections.provider.heading": { title: string }
  /** @preserve */
  "connections.provider.back": { label: string; Icon: Glyph; disabled: boolean }
  /** @preserve */
  "connections.provider.scope": { scope: "personal" | "organization"; label: string }
  /** @preserve */
  "connections.provider.choice": { providerId: string }
  /** @preserve */
  "connections.provider.picker.entry": { connected: boolean; disabled: boolean }
  /** @preserve */
  "connections.provider.picker.local": {}
  /** @preserve */
  "connections.provider.picker.all": { label: string }
  /** @preserve */
  "connections.provider.picker.organization": { label: string }
  /** @preserve */
  "connections.provider.detail.method": { type: string; primary: boolean; disabled: boolean }
  /** @preserve */
  "connections.provider.detail.getKey": { label: string; Icon: Glyph }
  "connections.provider.picker.loading": { label: string }
  /** @preserve */
  "connections.provider.picker.search": { placeholder: string; Icon: Glyph; disabled: boolean }
  /** @preserve */
  "connections.provider.picker.device": { label: string }
  /** @preserve */
  "connections.provider.picker.available": { label: string }
  "connections.provider.picker.empty": { label: string; filtered: boolean }
  "connections.provider.picker.shortcuts": {}
  "connections.provider.detail.test": { busy: boolean; disabled: boolean }
  "connections.provider.detail.keyField": { disabled: boolean }
  "connections.provider.test.address": { disabled: boolean }
  "connections.provider.test.model": { disabled: boolean }
  "connections.provider.test.run": { label: string; disabled: boolean }
  "connections.provider.test.cancel": { label: string }
  "connections.provider.test.dialog": { source: "chat" | "settings" }
  "connections.provider.test.panel": { source: "chat" | "settings" }
  "connections.provider.test.key": {}
  "connections.provider.detail.methods": { label: string }
  /** @preserve */
  "connections.provider.detail.alternatives": { label: string }
  /** @preserve */
  "connections.provider.detail.apiKey": { replacing: boolean }
  /** @preserve */
  "connections.provider.detail.environment": {}
  /** @preserve */
  "connections.signIn.gateway": { phase: "required" | "waiting" | "error" }
  /** @preserve */
  "connections.signIn.browser": { phase: "instructions" | "waiting" | "error" }
  /** @preserve */
  "connections.signIn.mcp": { phase: "instructions" | "waiting" | "blocked" | "reload" | "connected" | "error" }
  "connections.signIn.mcp.guidance": { label: string }
  /** @preserve */
  "connections.add.heading": { title: string }
  "connections.add.back": { label: string; disabled: boolean }
  /** @preserve */
  "connections.add.name": { placeholder: string }
  /** @preserve */
  "connections.add.oauth": {}
  /** @preserve */
  "connections.import.preview": { available: number; problems: number; busy: boolean }
  "connections.import.dismiss": { label: string; disabled: boolean }
  /** @preserve */
  "connections.import.receipt": { imported: number }
  /** @preserve */
  "connections.import.row": { blocked: boolean; attention: boolean }
}
