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
export type ExtensionSessionStatus = "idle" | "working" | "needs_input" | "error"
export type ExtensionSessionWaitingFor = "permission" | "question" | null
export type ExtensionSessionState = {
  ref: string
  title: string
  status: ExtensionSessionStatus
  waitingFor: ExtensionSessionWaitingFor
  latestStep: string | null
  finalText?: string | null
  computerId: string | null
  version: string
  changed?: boolean
  questionCount?: number | null
  errorCode?: string | null
}
export type ExtensionSessionComputer = {
  id: string
  label: string
  online: boolean
  kind?: "member_machine" | "local_sandbox" | "cloud_sandbox"
  startsWhenNeeded?: boolean
}
export type ExtensionSessionSendResult = {
  alreadyPresent?: boolean
  queued?: true
  position?: number
  steered?: true
}
export type ExtensionSessionAgent = {
  id: string
  name: string
  summary: string
  paused: boolean
}
export type ExtensionSessionAskResult = {
  agentId: string
  agentName: string
  turnId: string
  status: "succeeded" | "running" | "failed"
  reply: string | null
  error: string | null
}
export type PageProps = Services & ViewState & {
  items?: {
    readonly target: WorkspaceItem | null
    open(target: WorkspaceItem | null): void
    url(target: WorkspaceItem): Promise<string>
  }
  hold?: () => ExtensionHold
  sessions?: {
    readonly storageKey: string
    readonly supportsFinalText?: boolean
    create(input: { requestId?: string; title: string; prompt?: string; computerId?: string }): Promise<{ ref: string }>
    find(requestId: string, options?: { signal?: AbortSignal }): Promise<{ ref: string } | null>
    open(ref: string): Promise<void>
    send(ref: string, input: { requestId?: string; prompt: string; delivery?: "queue" | "steer" }): Promise<ExtensionSessionSendResult>
    stop(ref: string): Promise<{ stopped: boolean }>
    get(ref: string, options?: { signal?: AbortSignal; includeFinalText?: boolean }): Promise<ExtensionSessionState>
    subscribe(
      ref: string,
      onState: (state: ExtensionSessionState) => void,
      options?: { onError?: (error: Error) => void; includeFinalText?: boolean },
    ): () => void
    computers(options?: { signal?: AbortSignal }): Promise<ExtensionSessionComputer[]>
    agents(options?: { signal?: AbortSignal }): Promise<ExtensionSessionAgent[]>
    ask(agentId: string, input: { requestId?: string; message: string }, options?: { signal?: AbortSignal }): Promise<ExtensionSessionAskResult>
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
