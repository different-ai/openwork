import type { Glyph } from "../contract"

type RequestMode = "send" | "copy"
type CloudStatus =
  | "connected" | "credential_unverified" | "credential_rejected" | "syncing" | "error"
  | "conflict" | "blocked" | "needs_credential" | "needs_server" | "unavailable" | "off"

export type Parts = {
  "settings.providers.device.test": { disabled: boolean }
  /** @preserve */
  "settings.providers.description": { signedIn: boolean; sharing: boolean }
  /** @preserve */
  "settings.providers.policy": {}
  /** @preserve */
  "settings.providers.loadError": { stale: boolean }
  /** @preserve */
  "settings.providers.loadError.retry": { label: string; disabled: boolean; loading: boolean }
  /** @preserve */
  "settings.providers.loading": { scope: "device" | "organization" }
  /** @preserve */
  "settings.providers.gateway.status": { ready: boolean }
  /** @preserve */
  "settings.providers.gateway.issue": { problem: string; member: boolean }
  /** @preserve */
  "settings.providers.gateway.repair": { label: string; busy: boolean }
  "settings.providers.gateway.modelCount": { count: number }
  /** @preserve */
  "settings.providers.gateway.signIn": { busy: boolean; disabled: boolean }
  /** @preserve */
  "settings.providers.gateway.cancel": { label: string }
  "settings.providers.device.count": { count: number }
  /** @preserve */
  "settings.providers.device.guidance": { signedIn: boolean; sharing: boolean }
  "settings.providers.device.empty": { label: string }
  /** @preserve */
  "settings.providers.device.free.toggle": { enabled: boolean; disabled: boolean }
  /** @preserve */
  "settings.providers.device.free.policy": {}
  /** @preserve */
  "settings.providers.device.notice": { kind: "free" | "connect" | "disconnect"; failed: boolean }
  /** @preserve */
  "settings.providers.device.environment": {}
  /** @preserve */
  "settings.providers.device.recover": { method: "oauth" | "key" | "agent"; disabled: boolean }
  /** @preserve */
  "settings.providers.device.replace": { disabled: boolean }
  /** @preserve */
  "settings.providers.device.share": { disabled: boolean }
  /** @preserve */
  "settings.providers.device.disconnect": { agent: boolean; disabled: boolean }
  /** @preserve */
  "settings.providers.device.enable": { busy: boolean; disabled: boolean }
  /** @preserve */
  "settings.providers.local.open": { label: string; Icon: Glyph }

  /** @preserve */
  "settings.providers.cloud.managed": {}
  /** @preserve */
  "settings.providers.cloud.guidance": {}
  /** @preserve */
  "settings.providers.cloud.error": { audience: boolean }
  /** @preserve */
  "settings.providers.cloud.empty": { audience: boolean; state: "loading" | "choose" | "locked" | "share" | "add" | "empty" }
  /** @preserve */
  "settings.providers.cloud.empty.add": { label: string }
  /** @preserve */
  "settings.providers.cloud.open": { label: string }
  /** @preserve */
  "settings.providers.cloud.connections": { label: string; menu: boolean }
  /** @preserve */
  "settings.providers.cloud.gateway": { label: string; location: "section" | "row" }
  /** @preserve */
  "settings.providers.cloud.access": { label: string }
  /** @preserve */
  "settings.providers.cloud.toggle": { enabled: boolean; disabled: boolean; menu: boolean }
  /** @preserve */
  "settings.providers.cloud.sync": { busy: boolean; disabled: boolean; menu: boolean }
  /** @preserve */
  "settings.providers.cloud.retry": { busy: boolean; disabled: boolean; audience: boolean }
  /** @preserve */
  "settings.providers.cloud.status": { status: CloudStatus; audience: boolean }
  /** @preserve */
  "settings.providers.cloud.rejected": {}
  /** @preserve */
  "settings.providers.cloud.summary": { verified: boolean; providerCount: number; credentialCount: number }

  /** @preserve */
  "library.accessRequest": { mode: RequestMode }
  /** @preserve */
  "library.accessRequest.open": { mode: RequestMode }
  /** @preserve */
  "library.accessRequest.header": { mode: RequestMode }
  /** @preserve */
  "library.accessRequest.form": { mode: RequestMode }
  /** @preserve */
  "library.accessRequest.name": { placeholder: string }
  /** @preserve */
  "library.accessRequest.message": {}
  /** @preserve */
  "library.accessRequest.status": { status: "pending" | "approved" | "declined" }
  /** @preserve */
  "library.accessRequest.error": { mode: RequestMode }
  /** @preserve */
  "library.accessRequest.retry": { label: string }
  /** @preserve */
  "library.accessRequest.cancel": { label: string; mode: RequestMode; disabled: boolean }
  /** @preserve */
  "library.accessRequest.send": { disabled: boolean; busy: boolean }
  /** @preserve */
  "library.accessRequest.copy": {}
}
