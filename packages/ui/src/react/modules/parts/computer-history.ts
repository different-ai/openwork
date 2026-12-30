import type { Glyph } from "../contract"

export type Parts = {
  /** @preserve */
  "computers.history": { expanded: boolean; running: boolean }
  /** @preserve */
  "computers.history.disclosure": { Icon: Glyph; expanded: boolean; running: boolean }
  /** @preserve */
  "computers.history.preview": {}
  /** @preserve */
  "computers.history.live": { watching: boolean }

  /** @preserve */
  "computers.history.crew": {}
  "computers.history.crew.heading": { label: string; active: boolean }
  /** @preserve */
  "computers.history.crew.member": { state: "working" | "waiting" | "paused" | "done" }

  /** @preserve */
  "computers.history.files": { expanded: boolean }
  /** @preserve */
  "computers.history.files.row": { Icon: Glyph; hasMenu: boolean }
  /** @preserve */
  "computers.history.files.menu": { Icon: Glyph }
  /** @preserve */
  "computers.history.files.menu.open": {}
  /** @preserve */
  "computers.history.files.menu.reveal": {}
  /** @preserve */
  "computers.history.files.menu.attach": {}
  /** @preserve */
  "computers.history.files.toggle": { label: string; Icon: Glyph; expanded: boolean }

  /** @preserve */
  "computers.history.summary": { running: boolean }
  "computers.history.summary.count": { count: number }
  "computers.history.summary.duration": { label: string }
  /** @preserve */
  "computers.history.frame": {}
  /** @preserve */
  "computers.history.frame.unavailable": {}
  /** @preserve */
  "computers.history.frame.details": {}
  "computers.history.frame.empty": { label: string }

  /** @preserve */
  "computers.history.playback.play": { playing: boolean; disabled: boolean }
  /** @preserve */
  "computers.history.playback.scrubber": { disabled: boolean }
  "computers.history.playback.position": { position: number; count: number }
  /** @preserve */
  "computers.history.playback.speed": { speed: number; disabled: boolean }
  /** @preserve */
  "computers.history.actions.open": { Icon: Glyph }
  /** @preserve */
  "computers.history.actions.show": { label: string }
  /** @preserve */
  "computers.history.actions.list": {}
}
