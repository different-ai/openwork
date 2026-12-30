type SandboxSetting = "use" | "force"
type RetryReason = "settings" | "verification" | "save" | "status" | "prepare"

export type Parts = {
  /** @preserve */
  "computers.request.script": {}
  /** @preserve */
  "computers.request.files": { operation: "browse" | "share" | "save" }
  /** @preserve */
  "computers.request.credential": {}
  /** @preserve */
  "computers.request.savedSecret": {}
  /** @preserve */
  "computers.request.privateInputs": {}
  "computers.request.setup.heading": { label: string; remote: boolean }
  /** @preserve */
  "computers.request.setup.dismiss": { disabled: boolean }
  /** @preserve */
  "computers.request.setup.settings": { label: string }

  /** @preserve */
  "computers.privateInputs": {}
  /** @preserve */
  "computers.privateInputs.keys": {}
  /** @preserve */
  "computers.privateInputs.keys.stop": { disabled: boolean }
  /** @preserve */
  "computers.privateInputs.handsOff": { disabled: boolean }
  /** @preserve */
  "computers.privateInputs.activity": {}
  "computers.privateInputs.activity.heading": { label: string }
  /** @preserve */
  "computers.privateInputs.activity.response": { disabled: boolean }
  /** @preserve */
  "computers.privateInputs.activity.earlier": {}

  /** @preserve */
  "computers.cloud.selection": { disabled: boolean; locked: boolean }
  /** @preserve */
  "computers.cloud.selection.error": {}
  /** @preserve */
  "computers.sandbox.exit": { disabled: boolean }
  /** @preserve */
  "settings.permissions.sandbox": { ready: boolean }
  "settings.permissions.sandbox.heading": { label: string }
  "settings.permissions.sandbox.loading": {}
  /** @preserve */
  "settings.permissions.sandbox.preference": { setting: SandboxSetting; checked: boolean; disabled: boolean; note: "managed" | "included" | null }
  /** @preserve */
  "settings.permissions.sandbox.pending": { sandbox: boolean }
  /** @preserve */
  "settings.permissions.sandbox.verification": { unavailable: boolean }
  /** @preserve */
  "settings.permissions.sandbox.retry": { reason: RetryReason; disabled: boolean }
  /** @preserve */
  "settings.permissions.sandbox.step": { step: "download" | "start" | "folders"; state: "waiting" | "active" | "done" }
  /** @preserve */
  "settings.permissions.sandbox.ready": {}
  /** @preserve */
  "settings.permissions.sandbox.folder": { workspace: boolean; writable: boolean }
  /** @preserve */
  "settings.permissions.sandbox.failure": { unsupported: boolean }
}
