import type { ClientExports } from "./exports"
import type { ComponentType, ReactNode, Ref } from "react"

export type AppIdentity = { id: string; version: string; name: string }
export type ViewState = {
  app: AppIdentity
  workspaceId: string
  recording: boolean
  newSessionLabel?: string
  activePage?: string
  services?: Record<string, string[]>
}
export type Services = {
  call(operation: string, input?: unknown, signal?: AbortSignal, requestId?: string): Promise<unknown>
}
export type ExtensionHold = Readonly<{ signal: AbortSignal; release(): void }>
export type WorkspaceItem = { workspaceId: string; recordId?: string }
export type PageProps = Services & ViewState & {
  items?: {
    readonly target: WorkspaceItem | null
    open(target: WorkspaceItem | null): void
    url(target: WorkspaceItem): Promise<string>
  }
  hold?: () => ExtensionHold
  sessions?: {
    readonly storageKey: string
    create(input: { requestId: string; title: string; prompt: string }): Promise<{ ref: string }>
    open(ref: string): Promise<void>
  }
  discover(signal?: AbortSignal): Promise<string[]>
  close(): void
  reportRecording(active: boolean): void
  Button: ComponentType<ActionButtonProps>
}
export type ActionButtonProps = {
  children: ReactNode
  onClick(): void
  label: string
  title?: string
  disabled?: boolean
  compact?: boolean
  busy?: boolean
  buttonRef?: Ref<HTMLButtonElement>
}
export type Glyph = ComponentType<{ size?: number; className?: string; strokeWidth?: number }>
export type Icon = "mic" | "waveform" | "notebook" | "map" | "add" | Glyph
export type MicrophoneProps = {
  Button: ComponentType<ActionButtonProps>
  Icon: Glyph
  label: string
  title: string
  disabled: boolean
  showLabel: boolean
  status?: ReactNode
  busy?: boolean
  start(): void
  buttonRef?: Ref<HTMLButtonElement>
}

type Conditional = { when?: (state: ViewState) => boolean }
type Ordered = Conditional & { order?: number }
export type VoiceAction = (context: { start(options?: { maxSeconds: number }): void; confirm(message: string): boolean }) => void
export type VoiceChange = Conditional & {
  icon?: Icon
  label?: string
  action?: VoiceAction
  render?: ComponentType<MicrophoneProps>
}
type Addition = Ordered & { id?: string; label: string; icon?: Icon }
export type SidebarItem = Addition & (
  | { link: string; action?: never; render?: never }
  | { action: (props: PageProps) => void; link?: never; render?: never }
  | { render: ComponentType<PageProps>; link?: never; action?: never }
)
export type Page = Ordered & { label: string; render: ComponentType<PageProps> }
export type NewSessionChange = Conditional & { label?: string; icon?: Icon }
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
