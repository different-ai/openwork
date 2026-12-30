type ProjectList = "skills" | "connections"

export type Parts = {
  "settings.project.row.heading": { section: "name" | "folder" | "model" | ProjectList; label: string }
  /** @preserve */
  "settings.project.name": { disabled: boolean }
  /** @preserve */
  "settings.project.folder.reveal": { label: string }
  /** @preserve */
  "settings.project.sharing": { scope: "project" | "chats" }
  "settings.project.instructions.heading": { label: string }
  /** @preserve */
  "settings.project.instructions.editor": { placeholder: string }
  /** @preserve */
  "settings.project.instructions.save": { disabled: boolean }
  /** @preserve */
  "settings.project.instructions.retry": { label: string }
  /** @preserve */
  "settings.project.instructions.warning": {}
  /** @preserve */
  "settings.project.instructions.error": { conflict: boolean }
  /** @preserve */
  "settings.project.instructions.reload": {}
  /** @preserve */
  "settings.project.model": {}
  "settings.project.manage": { section: ProjectList; label: string; invoke: () => void }
  /** @preserve */
  "settings.project.disconnected": {}

  /** @preserve */
  "settings.permissions.sandbox.connectors.heading": { label: string; managed: boolean }
  /** @preserve */
  "settings.permissions.sandbox.connectors.retry": { disabled: boolean }
  /** @preserve */
  "settings.permissions.sandbox.connectors.empty": {}
  /** @preserve */
  "settings.permissions.sandbox.connectors.switch": { checked: boolean; disabled: boolean }
  /** @preserve */
  "settings.permissions.sandbox.connectors.error": {}
  /** @preserve */
  "settings.permissions.sandbox.support": { failed: boolean; cloud: boolean }
  /** @preserve */
  "settings.permissions.sandbox.support.turnOn": { disabled: boolean }
  /** @preserve */
  "settings.permissions.sandbox.support.cloud": {}
}
