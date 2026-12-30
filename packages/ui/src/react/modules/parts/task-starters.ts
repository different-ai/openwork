import type { Glyph } from "../contract"

export type Parts = {
  "session.newTask.greeting": { label: string }
  /** @preserve */
  "session.newTask.starters": { count: number; source: "default" | "organization" | "library" }
  "session.newTask.starters.prompt": { label: string; kind: "summary" | "spreadsheet" | "document" | "browser"; invoke: () => void }
  "session.newTask.starters.library": { label: string; Icon: Glyph; kind: "connection" | "skill"; invoke: () => void }
  /** @preserve */
  "session.newTask.starters.custom": { source: "organization" | "connectedApp"; disabled: boolean }
  "session.newTask.models.hint": { label: string }
  /** @preserve */
  "session.newTask.models.upgrade": { label: string; Icon: Glyph }
  "session.newTask.models.dismiss": { label: string; Icon: Glyph; invoke: () => void }
  /** @preserve */
  "session.newTask.models.connect": { label: string; Icon: Glyph }

  /** @preserve */
  "session.newTask.destination.trigger": { label: string; Icon: Glyph; disabled: boolean; open: boolean }
  /** @preserve */
  "session.newTask.destination.search": { placeholder: string; project: boolean }
  /** @preserve */
  "session.newTask.destination.blocked": { project: boolean }
  "session.newTask.destination.empty": { label: string; project: boolean }
  /** @preserve */
  "session.newTask.destination.option": { kind: "workspace" | "group"; selected: boolean; disabled: boolean }
  /** @preserve */
  "session.newTask.destination.selected": { label: string; Icon: Glyph }
  /** @preserve */
  "session.newTask.draft.actions": { label: string; Icon: Glyph; disabled: boolean }
  /** @preserve */
  "session.newTask.draft.discard": { Icon: Glyph; disabled: boolean; surface: "destination" | "menu" }
  /** @preserve */
  "session.newTask.run.trigger": { label: string; Icon: Glyph; cloud: boolean; disabled: boolean }
  /** @preserve */
  "session.newTask.run.device": { label: string; selected: boolean; disabled: boolean }
  /** @preserve */
  "session.newTask.run.cloud": { label: string; selected: boolean; disabled: boolean }

  /** @preserve */
  "session.newTask.composer": { cloud: boolean; busy: boolean; disabled: boolean }
  /** @preserve */
  "session.newTask.cloud.loading": { label: string }
  /** @preserve */
  "session.newTask.cloud.files": { count: number }
  /** @preserve */
  "session.newTask.cloud.computer": { workspace: boolean; loading: boolean; disabled: boolean }
  /** @preserve */
  "session.newTask.cloud.connecting": {}
  /** @preserve */
  "session.newTask.cloud.remote": {}
  /** @preserve */
  "session.newTask.problem": { kind: "destination" | "cloud" }
  /** @preserve */
  "session.newTask.recovery": { unsent: boolean }
  /** @preserve */
  "session.newTask.recovery.restore": { label: string; disabled: boolean }
}
