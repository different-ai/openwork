import type { EditableField } from "../part-contract"

export type Parts = {
  /** @preserve */
  "composer.suggestions.slash": { label: string; showIcon: EditableField<boolean>; showDescription: EditableField<boolean> }
  /** @preserve */
  "composer.suggestions.slash.status": { label: string; loading: boolean }
  /** @preserve */
  "composer.suggestions.mention": { label: string }
  /** @preserve */
  "composer.suggestions.mention.personalAgent": { label: string; showAvatar: EditableField<boolean> }
  /** @preserve */
  "composer.suggestions.mention.computer": { showIcon: EditableField<boolean> }
  /** @preserve */
  "composer.suggestions.mention.extensionItem": { showIcon: EditableField<boolean> }
  /** @preserve */
  "composer.suggestions.mention.agent": { label: string; showIcon: EditableField<boolean> }
  /** @preserve */
  "composer.suggestions.mention.file": { label: string; showIcon: EditableField<boolean> }
  /** @preserve */
  "composer.suggestions.task": { showIcon: EditableField<boolean>; showUpdated: EditableField<boolean> }
  /** @preserve */
  "composer.suggestions.task.list": { label: string }
  /** @preserve */
  "composer.suggestions.task.empty": { label: string; filtered: boolean }
}
