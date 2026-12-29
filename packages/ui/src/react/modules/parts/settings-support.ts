import type { Glyph } from "../contract"
import type { EditableField } from "../part-contract"

type Service = "engine" | "server"

export type Parts = {
  /** @preserve */
  "settings.general.preferences.desktopIntegration.heading": { label: string }
  /** @preserve */
  "settings.general.preferences.desktopIntegration.status": { needsRepair: boolean }
  /** @preserve */
  "settings.general.preferences.desktopIntegration.location": { format: EditableField<"plain" | "monospace"> }
  /** @preserve */
  "settings.general.preferences.desktopIntegration.install": { disabled: boolean }
  /** @preserve */
  "settings.general.preferences.desktopIntegration.repair": { disabled: boolean }
  /** @preserve */
  "settings.general.preferences.desktopIntegration.remove": { disabled: boolean }
  /** @preserve */
  "settings.general.preferences.desktopIntegration.useManager": { disabled: boolean }
  /** @preserve */
  "settings.general.preferences.desktopIntegration.recheck": { label: string; disabled: boolean }

  /** @preserve */
  "settings.recovery.desktopRequired": {}
  /** @preserve */
  "settings.recovery.config.heading": { label: string }
  /** @preserve */
  "settings.recovery.config.location": { format: EditableField<"plain" | "monospace"> }
  /** @preserve */
  "settings.recovery.config.reveal": { disabled: boolean }
  /** @preserve */
  "settings.recovery.config.reset": { disabled: boolean }
  /** @preserve */
  "settings.recovery.config.unavailable": {}
  /** @preserve */
  "settings.recovery.cache.heading": { label: string }
  /** @preserve */
  "settings.recovery.cache.repair": { disabled: boolean }
  /** @preserve */
  "settings.recovery.cache.unavailable": {}
  /** @preserve */
  "settings.recovery.containers.heading": { label: string }
  /** @preserve */
  "settings.recovery.containers.cleanup": { disabled: boolean }
  /** @preserve */
  "settings.recovery.containers.unavailable": {}

  /** @preserve */
  "settings.diagnostics.debug.bootstrap.heading": { label: string }
  /** @preserve */
  "settings.diagnostics.debug.service.status": { service: Service }
  /** @preserve */
  "settings.diagnostics.debug.service.execution.heading": { service: Service; label: string }
  /** @preserve */
  "settings.diagnostics.debug.service.execution.command": { service: Service; label: string }
  /** @preserve */
  "settings.diagnostics.debug.service.execution.directory": { service: Service; label: string }
  /** @preserve */
  "settings.diagnostics.debug.service.execution.environment": { service: Service; label: string }
  /** @preserve */
  "settings.diagnostics.debug.service.output.stdout": { service: Service; label: string }
  /** @preserve */
  "settings.diagnostics.debug.service.output.stderr": { service: Service; label: string }
  /** @preserve */
  "settings.diagnostics.debug.sdk.heading": { label: string }
  /** @preserve */
  "settings.diagnostics.debug.sdk.status": {}
  /** @preserve */
  "settings.diagnostics.debug.agentAccess.heading": {}
  /** @preserve */
  "settings.diagnostics.debug.server.capabilities.heading": { label: string }
  /** @preserve */
  "settings.diagnostics.debug.activity.audit.heading": { label: string }
  /** @preserve */
  "settings.diagnostics.debug.activity.audit.status": {}
  /** @preserve */
  "settings.diagnostics.debug.activity.permissions.heading": { label: string }
  /** @preserve */
  "settings.diagnostics.debug.activity.events.heading": { label: string }
  /** @preserve */
  "settings.diagnostics.debug.activity.workspace.heading": { label: string }

  /** @preserve */
  "settings.diagnostics.debug.tools.engine.heading": { label: string }
  /** @preserve */
  "settings.diagnostics.debug.tools.engine.source": { label: string }
  /** @preserve */
  "settings.diagnostics.debug.tools.engine.binary": { label: string }
  /** @preserve */
  "settings.diagnostics.debug.tools.startup.heading": { label: string }
  /** @preserve */
  "settings.diagnostics.debug.tools.startup.mode": { Icon: Glyph }
  /** @preserve */
  "settings.diagnostics.debug.tools.startup.switchHost": { disabled: boolean }
  /** @preserve */
  "settings.diagnostics.debug.tools.startup.reset": { Icon: Glyph }
  /** @preserve */
  "settings.diagnostics.debug.recovery.heading": { label: string }
  /** @preserve */
  "settings.diagnostics.debug.migration.heading": { label: string }
  /** @preserve */
  "settings.diagnostics.debug.migration.release": { Icon: Glyph }
  /** @preserve */
  "settings.diagnostics.debug.migration.resolve": { disabled: boolean }
  /** @preserve */
  "settings.diagnostics.debug.migration.prepare": { disabled: boolean }
  /** @preserve */
  "settings.diagnostics.debug.migration.backup": { disabled: boolean }
  /** @preserve */
  "settings.diagnostics.debug.updates.heading": { label: string }
  /** @preserve */
  "settings.diagnostics.debug.updates.feed": { option: "alpha" | "stable"; disabled: boolean }
  /** @preserve */
  "settings.diagnostics.debug.updates.check": { disabled: boolean }
}
