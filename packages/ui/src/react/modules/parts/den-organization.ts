import type { Glyph } from "../contract"

type SettingsPage = "settings" | "appearance"
type Asset = "logo" | "icon"

export type Parts = {
  /** @preserve */
  "dashboard.organization.loading": { page: SettingsPage }
  /** @preserve */
  "dashboard.organization.unavailable": { page: SettingsPage }
  /** @preserve */
  "dashboard.organization.heading": { title: string }
  /** @preserve */
  "dashboard.organization.navigation": { selected: "organization" | "models" | "automations" | "computers" | "advanced" | null }
  /** @preserve */
  "dashboard.organization.identity": { title: string }
  /** @preserve */
  "dashboard.organization.identity.name": { label: string; disabled: boolean }
  /** @preserve */
  "dashboard.organization.identity.identifier": {}
  /** @preserve */
  "dashboard.organization.identity.identifier.copy": { label: string; Icon: Glyph }
  /** @preserve */
  "dashboard.organization.domains": { title: string }
  /** @preserve */
  "dashboard.organization.domains.restriction": {}
  /** @preserve */
  "dashboard.organization.domains.editor": { label: string; placeholder: string; disabled: boolean }
  /** @preserve */
  "dashboard.organization.domains.edit": { label: string; Icon: Glyph }
  "dashboard.organization.domains.empty": { label: string }
  /** @preserve */
  "dashboard.organization.automations": {}
  /** @preserve */
  "dashboard.organization.desktop": { title: string }
  /** @preserve */
  "dashboard.organization.desktop.updates": { disabled: boolean }
  /** @preserve */
  "dashboard.organization.desktop.versions": { label: string }
  /** @preserve */
  "dashboard.organization.desktop.versions.option": { disabled: boolean }
  /** @preserve */
  "dashboard.organization.computers.open": { label: string }
  /** @preserve */
  "dashboard.organization.computers.rules": {}
  /** @preserve */
  "dashboard.organization.computers.sandboxes": {}
  /** @preserve */
  "dashboard.organization.models": { title: string }
  /** @preserve */
  "dashboard.organization.models.providers": { label: string; Icon: Glyph }
  /** @preserve */
  "dashboard.organization.models.defaultModel": {}
  /** @preserve */
  "dashboard.organization.models.options": {}
  /** @preserve */
  "dashboard.organization.webOrigins": {}
  /** @preserve */
  "dashboard.organization.ipNotifications": {}
  /** @preserve */
  "dashboard.organization.changes.discard": { disabled: boolean }
  /** @preserve */
  "dashboard.organization.changes.save": { disabled: boolean }
  "dashboard.organization.appearance.heading": { title: string }
  /** @preserve */
  "dashboard.organization.appearance.name": { label: string; placeholder: string; disabled: boolean }
  /** @preserve */
  "dashboard.organization.appearance.accent": { label: string; disabled: boolean }
  /** @preserve */
  "dashboard.organization.appearance.asset": { kind: Asset; title: string; disabled: boolean }
  /** @preserve */
  "dashboard.organization.appearance.asset.choose": { kind: Asset; Icon: Glyph }
  /** @preserve */
  "dashboard.organization.appearance.asset.clear": { kind: Asset; Icon: Glyph }
  /** @preserve */
  "dashboard.organization.appearance.save": { disabled: boolean }
}
