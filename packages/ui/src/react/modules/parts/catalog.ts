import type { Glyph } from "../contract"

export type Parts = {
  "catalog.back": { Icon: Glyph; label: string; invoke: () => void }
  /** @preserve */
  "catalog.loading": {}
  /** @preserve */
  "catalog.signedOut": { Icon: Glyph; title: string }
  /** @preserve */
  "catalog.preview.open": { Icon: Glyph; label: string; inline: boolean; disabled: boolean }
  /** @preserve */
  "catalog.preview.toolbar": { floating: boolean; readOnly: boolean; updating: boolean }
  "catalog.preview.status": { label: string; updating: boolean }
  /** @preserve */
  "catalog.preview.pin": { Icon: Glyph; label: string; pinned: boolean; disabled: boolean }
  /** @preserve */
  "catalog.preview.share": { label: string; disabled: boolean }
  /** @preserve */
  "catalog.preview.close": { Icon: Glyph; label: string }
  "catalog.preview.disconnected": { label: string }
  /** @preserve */
  "catalog.preview.updated": { label: string }
  /** @preserve */
  "catalog.preview.loading": {}
  /** @preserve */
  "catalog.preview.cloudStatus": { loading: boolean; failed: boolean }

  /** @preserve */
  "catalog.sharing.heading": { signedIn: boolean }
  /** @preserve */
  "catalog.sharing.audience": {}
  /** @preserve */
  "catalog.sharing.signedOut": {}
  /** @preserve */
  "catalog.sharing.organization.retry": { label: string }
  /** @preserve */
  "catalog.sharing.organization.restricted": {}
  /** @preserve */
  "catalog.sharing.organization.link.heading": { label: string }
  /** @preserve */
  "catalog.sharing.organization.link.retry": { label: string }
  /** @preserve */
  "catalog.sharing.organization.link.copy": { Icon: Glyph; label: string; copied: boolean }
  /** @preserve */
  "catalog.sharing.organization.link.open": { Icon: Glyph; label: string }
  /** @preserve */
  "catalog.sharing.publicLink.restricted": { Icon: Glyph }
  /** @preserve */
  "catalog.sharing.publicLink.retry": { label: string; changed: boolean }
  /** @preserve */
  "catalog.sharing.publicLink.status": { published: boolean; saving: boolean }
  /** @preserve */
  "catalog.sharing.publicLink.copy": { Icon: Glyph; label: string; copied: boolean; disabled: boolean }
  /** @preserve */
  "catalog.sharing.publicLink.open": { Icon: Glyph; label: string; disabled: boolean }
  /** @preserve */
  "catalog.sharing.publicLink.revoke": { disabled: boolean }
  /** @preserve */
  "catalog.sharing.publicLink.publish": { disabled: boolean; saving: boolean }
  /** @preserve */
  "catalog.sharing.dashboard.open": { Icon: Glyph; label: string }
  /** @preserve */
  "catalog.sharing.dashboard.heading": {}
  /** @preserve */
  "catalog.sharing.dashboard.done": { label: string; complete: boolean }
  /** @preserve */
  "catalog.sharing.dashboard.recipient": { placeholder: string; disabled: boolean }
  /** @preserve */
  "catalog.sharing.dashboard.choices": { count: number; selected: number; disabled: boolean }
  /** @preserve */
  "catalog.sharing.dashboard.item": { selected: boolean; shared: boolean; disabled: boolean }
  /** @preserve */
  "catalog.sharing.dashboard.cancel": { label: string; disabled: boolean }
  /** @preserve */
  "catalog.sharing.dashboard.submit": { disabled: boolean; pending: boolean }

  /** @preserve */
  "catalog.options": { Icon: Glyph; disabled: boolean }
  /** @preserve */
  "catalog.options.open": { Icon: Glyph; label: string }
  /** @preserve */
  "catalog.options.refresh": { Icon: Glyph; label: string; disabled: boolean }
  /** @preserve */
  "catalog.options.run": { Icon: Glyph }
  /** @preserve */
  "catalog.options.edit": { Icon: Glyph; label: string }
  /** @preserve */
  "catalog.options.update": { Icon: Glyph; label: string; disabled: boolean }
  /** @preserve */
  "catalog.options.share": { Icon: Glyph; label: string }
  /** @preserve */
  "catalog.options.remove": { Icon: Glyph; label: string }
  /** @preserve */
  "catalog.options.delete": { Icon: Glyph }
  /** @preserve */
  "catalog.options.delete.cancel": { label: string; disabled: boolean }
  /** @preserve */
  "catalog.options.delete.confirm": { disabled: boolean }

  /** @preserve */
  "catalog.tile.heading": { subtitleShown: boolean }
  /** @preserve */
  "catalog.tile.refresh": { Icon: Glyph; title: string; disabled: boolean }
  /** @preserve */
  "catalog.tile.badge": { refreshing: boolean; failed: boolean }
  /** @preserve */
  "catalog.tile.run": { Icon: Glyph; requiresApproval: boolean }
  /** @preserve */
  "catalog.tile.connection": {}
  /** @preserve */
  "catalog.tile.error": {}
  "catalog.tile.closed": { label: string }
  "catalog.tile.disconnected": { label: string }
  /** @preserve */
  "catalog.tile.loading": {}
  /** @preserve */
  "catalog.tile.refreshStatus": { failed: boolean; inToolbar: boolean }
  /** @preserve */
  "catalog.tile.retry": { label: string }
  /** @preserve */
  "catalog.tile.update": { label: string; disabled: boolean }
  "catalog.tile.unavailable": { label: string }

  /** @preserve */
  "catalog.tracker.search": { placeholder: string; searching: boolean }
  /** @preserve */
  "catalog.tracker.column": { label: string; hasColumn: boolean }
  /** @preserve */
  "catalog.tracker.filter": { filtered: boolean }
  "catalog.tracker.count": { count: number; total: number }
  /** @preserve */
  "catalog.tracker.table": { count: number; columns: number }
  "catalog.tracker.empty": { label: string }

  /** @preserve */
  "catalog.picker.search": { placeholder: string; searching: boolean }
  "catalog.picker.results": { label: string; count: number; searching: boolean }
  "catalog.picker.empty": { label: string }
  /** @preserve */
  "catalog.picker.item": { Icon: Glyph; label: string; disabled: boolean }
  "catalog.picker.footer": { label: string }
  /** @preserve */
  "catalog.picker.create": { Icon: Glyph; label: string }
  /** @preserve */
  "catalog.picker.other": { label: string }
  /** @preserve */
  "catalog.picker.back": { Icon: Glyph; label: string }
  /** @preserve */
  "catalog.picker.saved.search": { placeholder: string; searching: boolean }
  /** @preserve */
  "catalog.picker.saved.add": { label: string; added: boolean; disabled: boolean }
  "catalog.picker.saved.empty": { label: string; searching: boolean }
  /** @preserve */
  "catalog.picker.start": { Icon: Glyph; label: string; disabled: boolean }
  /** @preserve */
  "catalog.picker.choose": { Icon: Glyph; label: string; disabled: boolean }
  /** @preserve */
  "catalog.dashboard.add": { Icon: Glyph; label: string }
  /** @preserve */
  "catalog.dashboard.addMore": { Icon: Glyph; label: string; remaining: number }
  /** @preserve */
  "catalog.dashboard.retry": { label: string; shared: boolean }
  "catalog.dashboard.heading": { label: string; count: number }
  "catalog.dashboard.empty": { label: string }
  /** @preserve */
  "catalog.dashboard.empty.add": { Icon: Glyph; label: string }
  "catalog.dashboard.empty.readOnly": { label: string }
}
