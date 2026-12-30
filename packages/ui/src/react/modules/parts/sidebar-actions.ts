import type { Glyph } from "../contract"

export type Parts = {
  /** @preserve */
  "sidebar.folderMenu": { label: string; Icon: Glyph; projects: boolean }
  "sidebar.folderMenu.rename": { label: string; Icon: Glyph; invoke: () => void }
  /** @preserve */
  "sidebar.folderMenu.reveal": { label: string; Icon: Glyph }
  "sidebar.folderMenu.newGroup": { label: string; Icon: Glyph; invoke: () => void }
  "sidebar.projects.offer": { label: string }
  "sidebar.projects.offer.description": { label: string }
  "sidebar.projects.offer.preview": { label: string; invoke: () => void }
  /** @preserve */
  "sidebar.projects.offer.later": { label: string; disabled: boolean }
  "sidebar.projects.recent.create": { label: string; Icon: Glyph; invoke: () => void }
  "sidebar.feed.options.reset": { label: string; disabled: boolean; invoke: () => void }
  /** @preserve */
  "sidebar.workspaces.error": {}
  "sidebar.workspaces.empty": { label: string; disabled: boolean; invoke: () => void }
  "sidebar.groupMenu.pin": { label: string; Icon: Glyph; pinned: boolean; invoke: () => void }
  "sidebar.groupMenu.newTask": { label: string; Icon: Glyph; disabled: boolean; invoke: () => void }
  "sidebar.groupMenu.rename": { label: string; Icon: Glyph; invoke: () => void }
  /** @preserve */
  "sidebar.groupMenu.rename.heading": { label: string }
  /** @preserve */
  "sidebar.groupMenu.rename.name": { label: string }
  /** @preserve */
  "sidebar.groupMenu.rename.cancel": { label: string }
  /** @preserve */
  "sidebar.groupMenu.rename.save": { label: string; disabled: boolean }
  /** @preserve */
  "sidebar.groupMenu.remove.drafts": { label: string }
  /** @preserve */
  "sidebar.groupMenu.remove.cancel": { label: string }
  "sidebar.workspaces.group.empty": { label: string }
}
