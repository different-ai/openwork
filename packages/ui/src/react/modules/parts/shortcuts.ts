import type { ReactNode } from "react"
import type { Glyph } from "../contract"

type ShortcutOs = "macos" | "other"
type ModelStatus = "available" | "blocked" | "pending" | "model_missing" | "provider_disconnected" | "unassigned"
type ChatAction = "nextModel" | "cycleReasoning" | "toggleFast"

export type Parts = {
  /** @preserve */
  "settings.shortcuts": { os: ShortcutOs; editing: boolean }
  /** @preserve */
  "settings.shortcuts.keycap": { scope: "model" | "chat"; muted: boolean }

  /** @preserve */
  "settings.shortcuts.models": { count: number; editing: boolean }
  "settings.shortcuts.models.heading": { label: string }
  "settings.shortcuts.models.summary": { count: number; capacity: number }
  /** @preserve */
  "settings.shortcuts.models.add": { label: string; Icon: Glyph; disabled: boolean }
  "settings.shortcuts.models.empty": { label: string }
  /** @preserve */
  "settings.shortcuts.models.row": { shortcutId: string | null; status: ModelStatus }
  "settings.shortcuts.models.row.name": { shortcutId: string | null; status: ModelStatus }
  "settings.shortcuts.models.row.reasoning": { shortcutId: string; isDefault: boolean }
  /** @preserve */
  "settings.shortcuts.models.row.fast": { offered: boolean; label: string; Icon: Glyph }
  /** @preserve */
  "settings.shortcuts.models.row.status": { status: ModelStatus }
  "settings.shortcuts.models.row.reconnect": { label: string; invoke: () => void }
  /** @preserve */
  "settings.shortcuts.models.row.edit": { shortcutId: string | null; status: ModelStatus; Icon: Glyph }
  /** @preserve */
  "settings.shortcuts.models.row.remove": { shortcutId: string; Icon: Glyph }

  /** @preserve */
  "settings.shortcuts.editor": { os: ShortcutOs; editing: boolean; recording: boolean; canSave: boolean }
  /** @preserve */
  "settings.shortcuts.editor.model": { label: string; open: boolean; selected: boolean }
  /** @preserve */
  "settings.shortcuts.editor.model.picker": { searching: boolean }
  /** @preserve */
  "settings.shortcuts.editor.reasoning": { label: string; count: number }
  /** @preserve */
  "settings.shortcuts.editor.reasoning.option": { selected: boolean; isDefault: boolean }
  /** @preserve */
  "settings.shortcuts.editor.fast": { label: string; disabled: boolean; checked: boolean }
  /** @preserve */
  "settings.shortcuts.editor.fast.notice": { offered: boolean }
  "settings.shortcuts.editor.keyName": { label: string }
  /** @preserve */
  "settings.shortcuts.editor.recorder": { os: ShortcutOs; recording: boolean; assigned: boolean }
  /** @preserve */
  "settings.shortcuts.editor.validation": { invalid: boolean; conflict: boolean }
  /** @preserve */
  "settings.shortcuts.editor.cancel": { label: string }
  /** @preserve */
  "settings.shortcuts.editor.save": { label: string; disabled: boolean }
  /** @preserve */
  "settings.shortcuts.editor.reassign": { disabled: boolean }

  /** @preserve */
  "settings.shortcuts.actions": { os: ShortcutOs; count: number }
  "settings.shortcuts.actions.heading": { label: string }
  /** @preserve */
  "settings.shortcuts.actions.row": { actionId: string; os: ShortcutOs; overridden: boolean; unsupported: boolean }
  "settings.shortcuts.actions.row.name": { actionId: string }
  /** @preserve */
  "settings.shortcuts.actions.row.hint": { actionId: string; os: ShortcutOs; unsupported: boolean; hold: boolean }
  /** @preserve */
  "settings.shortcuts.actions.row.fixed": { actionId: string; os: ShortcutOs }
  /** @preserve */
  "settings.shortcuts.actions.row.reset": { actionId: string; title: string; Icon: Glyph }
  /** @preserve */
  "settings.shortcuts.actions.row.clear": { actionId: string; title: string; Icon: Glyph }

  /** @preserve */
  "settings.shortcuts.recorder": {
    actionId: string | null
    shortcutId: string | null
    os: ShortcutOs
    hold: boolean
    recording: boolean
    assigned: boolean
  }
  /** @preserve */
  "settings.shortcuts.recorder.validation": {
    actionId: string | null
    shortcutId: string | null
    invalid: boolean
    awaitingRelease: boolean
  }

  /** @preserve */
  "settings.shortcuts.skills": { count: number; pending: boolean }
  "settings.shortcuts.skills.heading": { label: string }
  "settings.shortcuts.skills.description": { label: string }
  /** @preserve */
  "settings.shortcuts.skills.picker": { label: string; Icon: Glyph; disabled: boolean; open: boolean }
  /** @preserve */
  "settings.shortcuts.skills.picker.search": { placeholder: string }
  "settings.shortcuts.skills.picker.loading": { label: string }
  "settings.shortcuts.skills.picker.empty": { searching: boolean }
  /** @preserve */
  "settings.shortcuts.skills.picker.option": { skill: boolean }
  "settings.shortcuts.skills.empty": { label: string }
  /** @preserve */
  "settings.shortcuts.skills.row": { shortcutId: string | null; pending: boolean }
  "settings.shortcuts.skills.row.name": { shortcutId: string | null; pending: boolean }
  /** @preserve */
  "settings.shortcuts.skills.row.remove": { shortcutId: string; Icon: Glyph }
  /** @preserve */
  "settings.shortcuts.skills.row.cancel": { label: string; Icon: Glyph }

  "settings.shortcuts.chat": { os: ShortcutOs }
  "settings.shortcuts.chat.heading": { label: string }
  "settings.shortcuts.chat.row": { actionId: ChatAction; os: ShortcutOs; slots: { name: ReactNode; keycap: ReactNode } }
  "settings.shortcuts.chat.row.name": { actionId: ChatAction }
}
