import type { Glyph } from "../contract"

export type Parts = {
  /** @preserve */
  "settings.environment": { editable: boolean }
  "settings.environment.heading": { label: string }
  /** @preserve */
  "settings.environment.description": {}
  /** @preserve */
  "settings.environment.add": { placement: "header" | "empty"; label: string; Icon: Glyph }
  /** @preserve */
  "settings.environment.error": {}
  /** @preserve */
  "settings.environment.pending": { blocked: boolean; manual: boolean }
  /** @preserve */
  "settings.environment.pending.apply": { disabled: boolean }
  /** @preserve */
  "settings.environment.pending.confirm": {}
  /** @preserve */
  "settings.environment.guidance": {}

  "settings.environment.loading": { label: string }
  "settings.environment.empty.heading": { label: string }
  "settings.environment.empty.description": { label: string }
  /** @preserve */
  "settings.environment.table": { editable: boolean }
  "settings.environment.table.keyHeading": { label: string }
  "settings.environment.table.valueHeading": { label: string }
  /** @preserve */
  "settings.environment.table.row.name": { editable: boolean }
  /** @preserve */
  "settings.environment.table.row.updated": {}
  /** @preserve */
  "settings.environment.table.row.reveal": { disabled: boolean }
  /** @preserve */
  "settings.environment.table.row.value": {}
  /** @preserve */
  "settings.environment.table.row.edit": { Icon: Glyph }
  /** @preserve */
  "settings.environment.table.row.remove": { disabled: boolean }
  /** @preserve */
  "settings.environment.table.confirmRemoval": {}

  /** @preserve */
  "settings.environment.editor": { mode: "add" | "edit" }
  /** @preserve */
  "settings.environment.editor.keyField": { label: string; disabled: boolean }
  /** @preserve */
  "settings.environment.editor.keyHint": {}
  /** @preserve */
  "settings.environment.editor.valueField": { label: string; disabled: boolean }
  /** @preserve */
  "settings.environment.editor.validation": {}
  /** @preserve */
  "settings.environment.editor.save": { disabled: boolean }

  /** @preserve */
  "settings.environment.privateValues.ask": { disabled: boolean }
  /** @preserve */
  "settings.environment.privateValues.ask.policy": {}
  /** @preserve */
  "settings.environment.privateValues.secret": {}
  /** @preserve */
  "settings.environment.privateValues.secret.use": {}
  /** @preserve */
  "settings.environment.privateValues.secret.remove": { disabled: boolean }
  /** @preserve */
  "settings.environment.privateValues.secret.stopAsking": { disabled: boolean }
  /** @preserve */
  "settings.environment.privateValues.activity": {}

  /** @preserve */
  "settings.folders": { loading: boolean; writable: boolean }
  "settings.folders.heading": { label: string }
  /** @preserve */
  "settings.folders.description": {}
  /** @preserve */
  "settings.folders.picker": { placement: "header" | "empty"; Icon: Glyph; disabled: boolean }
  "settings.folders.loading": {}
  /** @preserve */
  "settings.folders.retry": { scope: "discovery" | "list"; label: string }
  /** @preserve */
  "settings.folders.access": {}
  /** @preserve */
  "settings.folders.list": { writable: boolean }
  /** @preserve */
  "settings.folders.row": { root: boolean; Icon: Glyph }
  /** @preserve */
  "settings.folders.row.rootNotice": {}
  /** @preserve */
  "settings.folders.row.remove": { disabled: boolean }
  "settings.folders.empty.heading": { label: string }
  /** @preserve */
  "settings.folders.empty.guidance": { pickerAvailable: boolean }
  /** @preserve */
  "settings.folders.status": { saving: boolean }
  /** @preserve */
  "settings.folders.error": {}
}
