import type { Glyph } from "../contract"

type Inventory = "desktop" | "vm"
type Operation = "register" | "rename" | "disconnect" | "remove"
type SessionScope = "off" | "created" | "all"
type Permission = "accessibility" | "screenRecording"
type Group = "permissions" | "fileSends" | "fileSharing" | "privateValues" | "sources" | "secrets" | "activity"

export type Parts = {
  /** @preserve */
  "settings.devices": {}
  /** @preserve */
  "settings.devices.signIn": {}
  /** @preserve */
  "settings.devices.disconnected": {}
  /** @preserve */
  "settings.devices.disconnected.signOut": {}
  /** @preserve */
  "settings.devices.add": { label: string }
  /** @preserve */
  "settings.devices.outcome": {}
  /** @preserve */
  "settings.devices.retry": { label: string }
  "settings.devices.loading": { label: string }
  /** @preserve */
  "settings.devices.empty": {}
  /** @preserve */
  "settings.devices.inventory": {}
  "settings.devices.inventory.heading": { kind: Inventory; label: string }
  "settings.devices.inventory.empty": { kind: Inventory; label: string }
  /** @preserve */
  "settings.devices.inventory.row": { kind: Inventory }
  "settings.devices.inventory.row.symbol": { kind: Inventory; Icon: Glyph }
  /** @preserve */
  "settings.devices.inventory.row.status": {}
  /** @preserve */
  "settings.devices.inventory.row.manage": { Icon: Glyph }
  /** @preserve */
  "settings.devices.inventory.row.manage.edit": {}
  /** @preserve */
  "settings.devices.inventory.row.manage.disconnect": {}
  /** @preserve */
  "settings.devices.inventory.row.manage.remove": {}
  /** @preserve */
  "settings.devices.inventory.row.report": {}
  /** @preserve */
  "settings.devices.inventory.row.events": { label: string }
  /** @preserve */
  "settings.devices.inventory.row.events.retry": { label: string }
  "settings.devices.inventory.row.events.empty": { label: string }

  /** @preserve */
  "settings.devices.dialog": { operation: Operation }
  /** @preserve */
  "settings.devices.dialog.form": { operation: Operation; disabled: boolean }
  /** @preserve */
  "settings.devices.dialog.name": { label: string; disabled: boolean }
  /** @preserve */
  "settings.devices.dialog.provider": { label: string; disabled: boolean }
  /** @preserve */
  "settings.devices.dialog.externalId": { label: string; disabled: boolean }
  /** @preserve */
  "settings.devices.dialog.platform": { label: string; disabled: boolean }
  /** @preserve */
  "settings.devices.dialog.share": { disabled: boolean }
  /** @preserve */
  "settings.devices.dialog.cancel": { disabled: boolean }
  /** @preserve */
  "settings.devices.dialog.submit": { disabled: boolean }
  /** @preserve */
  "settings.devices.dialog.access.details": {}
  /** @preserve */
  "settings.devices.dialog.access.toggle": { disabled: boolean }
  /** @preserve */
  "settings.devices.dialog.access.policy": {}
  /** @preserve */
  "settings.devices.dialog.access.folder": { disabled: boolean }
  /** @preserve */
  "settings.devices.dialog.access.save": { disabled: boolean }
  /** @preserve */
  "settings.devices.dialog.access.retry": { label: string }

  /** @preserve */
  "settings.devices.sharing": {}
  "settings.devices.sharing.heading": { label: string }
  /** @preserve */
  "settings.devices.sharing.unavailable": {}
  /** @preserve */
  "settings.devices.sharing.retry": { disabled: boolean; label: string }
  /** @preserve */
  "settings.devices.sharing.toggle": { disabled: boolean }
  /** @preserve */
  "settings.devices.sharing.status": {}
  "settings.devices.sharing.folders.heading": { label: string }
  /** @preserve */
  "settings.devices.sharing.folders.list": {}
  /** @preserve */
  "settings.devices.sharing.folders.add": { disabled: boolean; Icon: Glyph }
  "settings.devices.sharing.folders.symbol": { Icon: Glyph }
  /** @preserve */
  "settings.devices.sharing.folders.access": { disabled: boolean }
  /** @preserve */
  "settings.devices.sharing.folders.stop": { disabled: boolean }
  "settings.devices.sharing.sources.heading": { label: string }
  /** @preserve */
  "settings.devices.sharing.sources.row": { source: "desktop" | "workbot" | "cloud" }
  /** @preserve */
  "settings.devices.sharing.sources.toggle": { source: "desktop" | "workbot" | "cloud"; disabled: boolean }
  /** @preserve */
  "settings.devices.sharing.sources.remove": { disabled: boolean }

  /** @preserve */
  "settings.devices.sessionAccess": {}
  /** @preserve */
  "settings.devices.sessionAccess.retry": { label: string }
  /** @preserve */
  "settings.devices.sessionAccess.choices": { disabled: boolean }
  /** @preserve */
  "settings.devices.sessionAccess.choices.option": { mode: SessionScope; disabled: boolean }
  /** @preserve */
  "settings.devices.sessionAccess.confirm": {}
  /** @preserve */
  "composer.remoteAccess": {}
  "composer.remoteAccess.symbol": { Icon: Glyph }
  /** @preserve */
  "composer.remoteAccess.decline": { disabled: boolean }
  /** @preserve */
  "composer.remoteAccess.allow": { disabled: boolean }
  /** @preserve */
  "composer.remoteAccess.level": { disabled: boolean }
  /** @preserve */
  "composer.remoteAccess.level.choices": {}
  /** @preserve */
  "composer.remoteAccess.level.option": { mode: Exclude<SessionScope, "off">; disabled: boolean }

  /** @preserve */
  "settings.devices.terminals.viewer": {}
  /** @preserve */
  "settings.devices.terminals.viewer.status": {}
  /** @preserve */
  "settings.devices.terminals.viewer.end": { disabled: boolean }
  /** @preserve */
  "settings.devices.terminals.viewer.detach": { disabled: boolean }

  /** @preserve */
  "settings.computerUse": {}
  /** @preserve */
  "settings.computerUse.summary": {}
  "settings.computerUse.summary.symbol": { Icon: Glyph }
  /** @preserve */
  "settings.computerUse.target": { disabled: boolean }
  /** @preserve */
  "settings.computerUse.permissions.reset": { permission: Permission; disabled: boolean }
  /** @preserve */
  "settings.computerUse.permissions.open": { permission: Permission; disabled: boolean }
  /** @preserve */
  "settings.computerUse.permissions.status": { permission: Permission }

  /** @preserve */
  "settings.permissions.group.heading": { group: Group }
  /** @preserve */
  "settings.permissions.group.row": { group: Group }
  /** @preserve */
  "settings.permissions.group.row.description": { group: Group }
  /** @preserve */
  "settings.permissions.fileSends": {}
  /** @preserve */
  "settings.permissions.fileSends.remove": { disabled: boolean }
  /** @preserve */
  "settings.permissions.fileSends.retry": { label: string }
  /** @preserve */
  "settings.permissions.fileSharing": {}
  /** @preserve */
  "settings.permissions.fileSharing.remove": { disabled: boolean }
  /** @preserve */
  "settings.permissions.fileSharing.retry": { label: string }
  /** @preserve */
  "settings.environment.privateValues": {}
  /** @preserve */
  "settings.environment.privateValues.policy": {}
  /** @preserve */
  "settings.environment.privateValues.source": { source: "commands" | "paste" | "keep"; disabled: boolean }
  /** @preserve */
  "settings.environment.privateValues.retry": { label: string }
}
