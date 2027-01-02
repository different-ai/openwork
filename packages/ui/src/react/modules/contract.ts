import type { ClientExports } from "./exports"
import type { AppIdentity, Conditional, NewSessionChange, Page, SidebarItem, VoiceChange } from "./page-api"

export * from "./page-api"

export type Feature = Conditional & {
  ui?: ClientExports
  title?: string
  sidebar?: SidebarItem | readonly SidebarItem[]
  content?: Readonly<Record<string, Page>>
  microphone?: VoiceChange
  newSession?: NewSessionChange
}
export type ClientFeatures = Readonly<Record<string, Feature>>
export type ClientSource = AppIdentity & {
  entry: string
  digest: string
  files: readonly string[]
  permissions: readonly string[]
  features: ClientFeatures
  failed?: boolean
  exports?: ClientExports
}
export type Decisions = {
  disabled: string[]
  choose: Record<string, string>
}
export type ClientApp = AppIdentity & {
  sources: readonly ClientSource[]
  defaults?: Partial<Decisions>
}
export type Release = {
  digest: string
  organizationId: string
  apps: readonly ClientApp[]
}
