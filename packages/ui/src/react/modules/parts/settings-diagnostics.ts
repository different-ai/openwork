import type { Glyph } from "../contract"

type Tone = "ready" | "warning" | "neutral" | "error"
type Service = "engine" | "server"

export type Parts = {
  "settings.diagnostics.support.heading": { label: string }
  /** @preserve */
  "settings.diagnostics.support.status": { tone: Tone }
  "settings.diagnostics.support.check": { label: string; busy: boolean; disabled: boolean; invoke: () => void }
  /** @preserve */
  "settings.diagnostics.support.copy": { label: string; Icon: Glyph; disabled: boolean }
  /** @preserve */
  "settings.diagnostics.support.details": { label: string; Icon: Glyph }
  /** @preserve */
  "settings.diagnostics.support.healthJson": { label: string }

  "settings.diagnostics.runtime.heading": { label: string }
  "settings.diagnostics.runtime.service.heading": { service: Service; tone: Tone; label: string; Icon: Glyph }
  /** @preserve */
  "settings.diagnostics.runtime.service.status": { service: Service; tone: Tone }
  "settings.diagnostics.config.heading": { label: string }
  "settings.diagnostics.config.snapshot": { label: string }
  /** @preserve */
  "settings.diagnostics.config.refresh": { label: string; Icon: Glyph; busy: boolean; disabled: boolean }
  /** @preserve */
  "settings.diagnostics.config.desiredJson": { label: string }
  /** @preserve */
  "settings.diagnostics.config.sourceJson": { label: string; source: "project" | "global" | "database" | "injected" }

  "settings.diagnostics.developer.heading": { label: string }
  /** @preserve */
  "settings.diagnostics.developer.mode": { label: string }
  /** @preserve */
  "settings.diagnostics.developer.recording": { disabled: boolean }
  /** @preserve */
  "settings.diagnostics.developer.runMode": { disabled: boolean }
  /** @preserve */
  "settings.diagnostics.developer.engine": { disabled: boolean }
  /** @preserve */
  "settings.diagnostics.developer.engineDetails": { label: string }
  "settings.diagnostics.developer.deepLink.toggle": { label: string; expanded: boolean; disabled: boolean; invoke: () => void }
  /** @preserve */
  "settings.diagnostics.developer.deepLink.field": { placeholder: string }
  /** @preserve */
  "settings.diagnostics.developer.deepLink.open": { disabled: boolean }

  "settings.diagnostics.agent.heading": { label: string }
  /** @preserve */
  "settings.diagnostics.agent.run": { label: string; Icon: Glyph; busy: boolean; disabled: boolean }
  "settings.diagnostics.agent.report.heading": { label: string; Icon: Glyph }
  /** @preserve */
  "settings.diagnostics.agent.report.copy": { Icon: Glyph; disabled: boolean }

  "settings.diagnostics.debug.heading": { label: string }
  /** @preserve */
  "settings.diagnostics.debug.copy": { Icon: Glyph }
  /** @preserve */
  "settings.diagnostics.debug.exportReport": { Icon: Glyph }
  /** @preserve */
  "settings.diagnostics.debug.reportJson": { label: string }
  "settings.diagnostics.debug.config.heading": { label: string }
  /** @preserve */
  "settings.diagnostics.debug.config.details": { label: string }
  "settings.diagnostics.debug.services.heading": { label: string }
  "settings.diagnostics.debug.service.heading": { label: string; service: Service }
  /** @preserve */
  "settings.diagnostics.debug.service.restart": { service: Service; Icon: Glyph; disabled: boolean; busy: boolean }
  /** @preserve */
  "settings.diagnostics.debug.service.copyLogs": { service: Service; Icon: Glyph }
  /** @preserve */
  "settings.diagnostics.debug.service.exportLogs": { service: Service; Icon: Glyph }
  /** @preserve */
  "settings.diagnostics.debug.service.output": { service: Service; label: string }
  "settings.diagnostics.debug.server.heading": { label: string }
  "settings.diagnostics.debug.activity.heading": { label: string }
  /** @preserve */
  "settings.diagnostics.debug.activity.clear": { disabled: boolean }
  "settings.diagnostics.debug.log.heading": { label: string }
  /** @preserve */
  "settings.diagnostics.debug.log.clear": {}
  /** @preserve */
  "settings.diagnostics.debug.log.copy": { Icon: Glyph }
  /** @preserve */
  "settings.diagnostics.debug.log.exportLogs": { Icon: Glyph }
  "settings.diagnostics.debug.tools.heading": { label: string }
  /** @preserve */
  "settings.diagnostics.debug.tools.engineOption": { option: "sidecar" | "path" | "custom"; disabled: boolean }
  /** @preserve */
  "settings.diagnostics.debug.tools.chooseBinary": { disabled: boolean }
  /** @preserve */
  "settings.diagnostics.debug.tools.clearBinary": { disabled: boolean }
}
