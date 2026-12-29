import type { Glyph } from "../contract"

export type Parts = {
  /** @preserve */
  "settings.providers.device.menu": { Icon: Glyph; disabled: boolean }
  /** @preserve */
  "settings.providers.device.accounts.open": { label: string; disabled: boolean }
  /** @preserve */
  "settings.providers.device.accounts.heading": { label: string }
  /** @preserve */
  "settings.providers.device.accounts.list": {}
  /** @preserve */
  "settings.providers.device.accounts.row": { compact: boolean }
  /** @preserve */
  "settings.providers.device.accounts.row.status": {}
  /** @preserve */
  "settings.providers.device.accounts.row.rename": { label: string; disabled: boolean }
  /** @preserve */
  "settings.providers.device.accounts.row.use": { disabled: boolean }
  /** @preserve */
  "settings.providers.device.accounts.edit": {}
  /** @preserve */
  "settings.providers.device.accounts.edit.name": { label: string; disabled: boolean }
  /** @preserve */
  "settings.providers.device.accounts.edit.cancel": { label: string; disabled: boolean }
  /** @preserve */
  "settings.providers.device.accounts.edit.save": { label: string; disabled: boolean }
  /** @preserve */
  "settings.providers.device.accounts.error": {}
  /** @preserve */
  "settings.providers.device.accounts.add": { disabled: boolean }
}
