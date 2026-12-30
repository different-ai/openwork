import type { Glyph } from "../contract"

type ComputerKind = "this_computer" | "desktop" | "cloud_sandbox" | "local_sandbox"
type PanelMode = "floating" | "fullscreen" | "popout" | "minimized"

export type Parts = {
  /** @preserve */
  "computers.terminals": {}
  /** @preserve */
  "computers.terminals.heading": { label: string }
  "computers.terminals.list.heading": { label: string }
  "computers.terminals.list.empty": { label: string }
  /** @preserve */
  "computers.terminals.list.error": { blocked: boolean }
  /** @preserve */
  "computers.terminals.list.retry": { label: string; disabled: boolean }
  /** @preserve */
  "computers.terminals.list.open": { disabled: boolean }
  /** @preserve */
  "computers.terminals.commandLine": {}
  /** @preserve */
  "computers.terminals.sharing.status": { verified: boolean }
  /** @preserve */
  "computers.terminals.sharing.start": { disabled: boolean }
  /** @preserve */
  "computers.terminals.sharing.stop": { disabled: boolean }
  /** @preserve */
  "computers.terminals.sharing.setup": { disabled: boolean }
  /** @preserve */
  "computers.terminals.sharing.code": {}
  /** @preserve */
  "computers.terminals.sharing.code.reveal": {}
  /** @preserve */
  "computers.terminals.sharing.code.copy": {}
  /** @preserve */
  "computers.terminals.connect": { disabled: boolean }

  /** @preserve */
  "computers.picker": { open: boolean; pending: boolean; locked: boolean }
  "computers.picker.heading": { label: string }
  /** @preserve */
  "computers.picker.lock": { required: boolean }
  /** @preserve */
  "computers.picker.option": { kind: ComputerKind; selected: boolean; disabled: boolean; shell: boolean }
  /** @preserve */
  "computers.picker.empty": {}
  /** @preserve */
  "computers.picker.clear": { disabled: boolean }
  /** @preserve */
  "computers.picker.error": {}
  /** @preserve */
  "computers.picker.retry": { label: string; disabled: boolean }
  "computers.picker.loading": {}
  /** @preserve */
  "computers.picker.sessions": { label: string }
  /** @preserve */
  "computers.picker.approvals": { disabled: boolean }
  /** @preserve */
  "computers.picker.more": { label: string; expanded: boolean; disabled: boolean }
  /** @preserve */
  "computers.picker.inactive": { label: string }
  /** @preserve */
  "computers.picker.add": { label: string; Icon: Glyph }

  /** @preserve */
  "computers.setup.access": { disabled: boolean }
  /** @preserve */
  "computers.setup.row": { kind: ComputerKind }
  /** @preserve */
  "computers.setup.row.control": { disabled: boolean }
  "computers.setup.empty": { label: string }
  "computers.setup.instructions.heading": { label: string }
  /** @preserve */
  "computers.setup.instructions": {}
  /** @preserve */
  "computers.setup.register": { disabled: boolean }
  /** @preserve */
  "computers.setup.devices": { label: string; disabled: boolean }
  /** @preserve */
  "computers.setup.refresh": { label: string; disabled: boolean }
  /** @preserve */
  "computers.sandbox.mode": { attention: boolean; preparing: boolean }
  /** @preserve */
  "computers.sandbox.policy": { required: boolean }
  /** @preserve */
  "computers.sandbox.turnOff": { disabled: boolean }
  /** @preserve */
  "computers.sandbox.settings": { label: string; disabled: boolean }

  /** @preserve */
  "computers.cloud.open": { Icon: Glyph; open: boolean }
  /** @preserve */
  "computers.cloud.heading": { label: string }
  /** @preserve */
  "computers.cloud.status": {}
  /** @preserve */
  "computers.cloud.control": { paused: boolean; disabled: boolean }
  /** @preserve */
  "computers.cloud.stop": { disabled: boolean }
  /** @preserve */
  "computers.cloud.viewport": { interactive: boolean }
  /** @preserve */
  "computers.cloud.input": { disabled: boolean }
  /** @preserve */
  "computers.panel": { mode: PanelMode }
  /** @preserve */
  "computers.panel.heading": { mode: "fullscreen" | "popout"; Icon: Glyph }
  /** @preserve */
  "computers.panel.status": { mode: "fullscreen" | "popout" }
  /** @preserve */
  "computers.panel.control": { mode: PanelMode; paused: boolean; disabled: boolean }
  /** @preserve */
  "computers.panel.stop": { mode: PanelMode; disabled: boolean }
  /** @preserve */
  "computers.panel.viewport": { mode: PanelMode }
  /** @preserve */
  "computers.panel.move": { minimized: boolean }
  /** @preserve */
  "computers.panel.popout": { detached: boolean; Icon: Glyph }
  /** @preserve */
  "computers.panel.fullscreen": { expanded: boolean; Icon: Glyph }
  /** @preserve */
  "computers.panel.minimize": { minimized: boolean; Icon: Glyph }
}
