import type { Glyph } from "../contract"

export type Parts = {
  /** @preserve */
  "dashboard.gateway.editor.save": { disabled: boolean; saving: boolean }
  /** @preserve */
  "dashboard.gateway.custom.url": { disabled: boolean }
  /** @preserve */
  "dashboard.gateway.custom.save": { disabled: boolean; saving: boolean }
  /** @preserve */
  "dashboard.gateway.editor.credentials.shared": { named: boolean }
  /** @preserve */
  "dashboard.gateway.editor.credentials.key": { disabled: boolean; editing: boolean }
  /** @preserve */
  "dashboard.gateway.editor.credentials.warning": { problem: string }
  /** @preserve */
  "dashboard.gateway.editor.credentials.replace": { disabled: boolean }
  /** @preserve */
  "dashboard.gateway.editor.credentials.result": { saved: boolean }
  "dashboard.gateway.editor.credentials.persistent": {}
  /** @preserve */
  "dashboard.gateway.editor.credentials.heading": { label: string }
  /** @preserve */
  "dashboard.gateway.editor.credentials.instructions": { label: string }
  /** @preserve */
  "dashboard.gateway.editor.access.heading": {}
  /** @preserve */
  "dashboard.gateway.editor.summary": {}
  /** @preserve */
  "dashboard.gateway.editor.customModels.search": { placeholder: string; Icon: Glyph }
  /** @preserve */
  "dashboard.gateway.editor.customModels.summary": {}
  /** @preserve */
  "dashboard.gateway.editor.customModels.templateSearch": { placeholder: string }
  /** @preserve */
  "dashboard.gateway.editor.customModels.manual": { label: string }
  /** @preserve */
  "dashboard.gateway.editor.customModels.addCustom": { label: string; Icon: Glyph }
  "dashboard.gateway.editor.customModels.empty": { label: string }
  "dashboard.gateway.editor.customModels.noMatches": { label: string }
}
