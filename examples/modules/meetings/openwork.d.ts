declare module "@openwork/sdk" {
  export type ModelAvailability = {
    route: { protocol: string }
    model: { capabilities: readonly string[] }
  }

  export type ModelRequest = {
    instructions?: string
    max_output_tokens?: number
    reasoning?: { effort?: string, experimental?: object }
    tools?: readonly object[]
  }

  export type ModelBehavior = {
    label: string
    description?: string
    available?(context: ModelAvailability): boolean
    configure(context: { request: ModelRequest }): ModelRequest
    onEvent?(event: { type: "provider.rest", wakeAt: number }, context: {
      session: { sleepUntil(wakeAt: number): Promise<void> }
    }): Promise<void>
  }
}

declare module "@openwork/ui/modules" {
  import type { ComponentType, ReactElement, ReactNode, Ref } from "react"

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
  export type ExtensionSessionParticipant = {
    id: string
    ref: string
    name: string
    description?: string
  }
  export type ExtensionSessionMessage = {
    id: string
    sequence: number
    from: string
    to: string
    text: string
    at: number
    inReplyTo?: string
    state: "queued" | "delivered" | "replied" | "failed" | "stopped"
  }
  export type ExtensionSessionChannels = {
    open(input: { key: string; participants: ExtensionSessionParticipant[] }): Promise<{ id: string; stopped: boolean }>
    read(id: string, options?: { after?: number; signal?: AbortSignal }): Promise<{
      id: string
      stopped: boolean
      messages: ExtensionSessionMessage[]
      more: boolean
    }>
    stop(id: string): Promise<{ stopped: boolean }>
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
      send(ref: string, input: { requestId?: string; prompt: string } & (
        { delivery?: "queue" | "steer"; channelId?: undefined } | { delivery?: "queue"; channelId: string }
      )): Promise<ExtensionSessionSendResult>
      channels?: ExtensionSessionChannels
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
  export type PagePrimitives = {
    Button: ComponentType<ActionButtonProps>
    Badge: ComponentType<{ children: ReactNode; variant?: "secondary" | "outline" | "default" }>
  }
  export type MemberLinkProps = Pick<PageProps, "Button" | "items"> & {
    label: string
    target(): WorkspaceItem
  }
  export type SurfaceOptions = { title: string; width: number; height: number }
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

  export type Conditional = { when?: (state: ViewState) => boolean }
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
  export type TopItem = SidebarItem | ComponentType<PageProps> | (
    { id?: string; order?: number; icon?: Icon; when?: (state: ViewState) => boolean } & (
      | { label: string; href: string }
      | { render: ComponentType<PageProps>; label?: string }
    )
  )
  export type SidebarExports = { top?: TopItem | readonly (TopItem | false | undefined | null)[]; newSession?: NewSessionChange }
  export type ComposerExports = { microphone?: VoiceChange | ComponentType<MicrophoneProps> }
  export type ContentExports = Record<string, Page | ComponentType<PageProps>>
  export type ServiceReference = string | ((...args: never[]) => Promise<unknown>)

  export type UIState = ViewState & {
    session: { recording: boolean }
    user: { can(action: ServiceReference): boolean }
  }
  export type Dynamic<T> = T | ((state: UIState) => T | null)
  export type PageModule = {
    useLayoutProtection(active: boolean): void
    usePrimitives(): PagePrimitives
    useModuleServices(): Pick<PageProps, "call" | "discover">
    usePartRef(): ((element: Element | null) => void) | undefined
    useFloatingSurface(): {
      supported: boolean
      container: HTMLElement | null
      open(options: SurfaceOptions): boolean
      close(): void
    }
    MemberLink(props: MemberLinkProps): ReactElement | null
  }
  export const useLayoutProtection: PageModule["useLayoutProtection"]
  export const usePrimitives: PageModule["usePrimitives"]
  export const useModuleServices: PageModule["useModuleServices"]
  export const usePartRef: PageModule["usePartRef"]
  export const useFloatingSurface: PageModule["useFloatingSurface"]
  export const MemberLink: PageModule["MemberLink"]
  export type ClientExports = {
    sidebar?: Dynamic<SidebarExports>
    content?: Dynamic<ContentExports>
    composer?: Dynamic<ComposerExports>
  } & { [Part in "activity" | "agents" | "app" | "artifacts" | "automations" | "catalog" | "chat" | "cloud" | "computers" | "connections" | "dashboard" | "intro" | "library" | "models" | "notifications" | "onboarding" | "palette" | "projects" | "search" | "session" | "settings" | "tools"]?: Dynamic<object> }
}

declare module "openwork:permissions" {
  export type SystemPermission = "accessibility" | "screenRecording"
  export function available(permission: SystemPermission): boolean
  export function request(permission: SystemPermission, options?: { signal?: AbortSignal }): Promise<{ ok: true } | { ok: false; reason: import("openwork:media").MediaFailure; message: string }>
}

declare module "openwork:media" {
  export type MediaSourceKind = "microphone" | "camera" | "screen" | "tabAudio" | "appAudio"
  export type MediaFailure = "undeclared" | "unsupported" | "gesture" | "busy" | "cancelled" | "denied" | "missing" | "unavailable" | "revoked"
  export type MediaLease = { ok: true; stream: typeof globalThis extends { MediaStream: { prototype: infer T } } ? T : never; signal: AbortSignal; release(): void }
  export type MediaResult = MediaLease | { ok: false; reason: MediaFailure; message: string }
  export type MediaAccess = {
    available(source: MediaSourceKind): boolean
    request(source: MediaSourceKind, options?: { signal?: AbortSignal }): Promise<MediaResult>
  }
  export const available: MediaAccess["available"]
  export const request: MediaAccess["request"]
}

declare module "openwork:channels" {
  export type Channel = {
    readonly mode: "watch" | "control"
    readonly signal: AbortSignal
    next(): Promise<Uint8Array>
    send(input: Record<string, unknown>): Promise<void>
    close(): void
  }
  export type OpenChannel = (target: `${string}.${string}`, options?: {
    mode?: "watch" | "control"
    signal?: AbortSignal
  }) => Promise<Channel>
  export const openChannel: OpenChannel
}

declare module "openwork:workspace" {
  export type Role = "admin" | "editor" | "participant" | "viewer" | "limited"
  export type Action = "read" | "create" | "update" | "delete" | "use"
  export type Path = readonly string[]
  export type Rule = {
    path: Path
    access: "none" | "viewer" | "participant" | "editor" | readonly Action[]
  }
  export type Access = { resources: readonly Rule[] }
  export type Invitation = Access & { expiresIn?: "1d" | "7d" | "30d" }
  export type Fields = Record<string, string | number | boolean | null>
  export type Row<T extends Fields> = {
    id: string
    revision: number
    by: string
    origin: "agent" | "member" | "guest"
    data: T
    path: Path
  }
  export type Person = { memberId: string; name: string; role: Role; resources?: readonly Rule[] }
  export type Teammate = { memberId: string; name: string; email: string; assigned: boolean }
  export type TeamOption = { teamId: string; name: string }
  export type AccessReport = {
    source: "direct" | "teams" | "blocked" | "none" | "unassigned" | "unavailable"
    role?: Role
    teams: readonly string[]
    total: number
    read: number
    update: number
    remove: number
    ask: boolean
    assistant: number
    assistantPeople: boolean
  }
  export type SharingProps = {
    space: Workspace
    noun: string
    items: readonly { id: string; label: string }[]
    selected?: string
  }
  export type GuestLink = {
    id: string
    url: string
    email: string
    collection: string
    expiresAt: string
    resources?: readonly Rule[]
  }
  export type GuestRecord = {
    id: string
    revision: number
    path: Path
    collection: string
    data: Fields
    canUpdate: boolean
    canDelete: boolean
  }
  export type GuestPreview = {
    sponsor: { memberId: string; name: string }
    email: string
    mode: "collection" | "app"
    revision: number
    expiresAt: string
    replace?: string
    ended: number
    page: Pick<GuestPageProps, "name" | "rows" | "creatable">
    confirm(): Promise<void>
  }
  export type GuestReviewProps = {
    space: Workspace
    email: string
    access: string | Invitation
    linkId?: string
    disabled?: boolean
    onPendingChange?(busy: boolean): void
    onSaved(): void
  }
  export type GuestPageProps = {
    name: string
    rows: readonly GuestRecord[]
    creatable: readonly Path[]
    create(collection: Path, data: Fields): Promise<void>
    update(row: GuestRecord, data: Fields): Promise<void>
    remove(row: GuestRecord): Promise<void>
  }
  export type Resource = { id: string; name: string; role: Role; revision: number }
  export type Turn = { id: string; by: string; model: string; message: string }
  export type WorkspaceConnection = {
    state: "connecting" | "current" | "recovering" | "reconnecting" | "offline" | "unavailable" | "access-ended" | "update-required"
    transport: "socket" | "poll" | "none"
    reconnects: number
    snapshots: number
    patches: number
    duplicates: number
    fallbacks: number
    checks?: number
    checkMs?: number
    recoveryMs?: number
  }
  export type Presence = Person & { idle?: boolean; editing?: string; typing?: boolean }
  export type Workspace = {
    status: "loading" | "ready" | "offline" | "revoked"
    connection?: Readonly<WorkspaceConnection>
    setActivity?(editing: RecordRef | null, typing?: boolean): void
    memberId: string
    spaces: readonly Resource[]
    current: Resource | null
    members: readonly Person[]
    guests: readonly GuestLink[]
    teams: readonly { teamId: string; resources: readonly Rule[] }[]
    agentAccess: readonly Rule[]
    canCreate: boolean
    canEdit: boolean
    canShare: boolean
    canInvite: boolean
    canInviteToApp: boolean
    canAsk: boolean
    can(path: Path, action: Action): boolean
    reference(record?: RecordRef): { workspaceId: string; recordId?: string }
    recordPath(recordId: string): Path | null
    refresh(): Promise<void>
    create(name: string): Promise<string>
    people(): Promise<readonly Teammate[]>
    teamOptions(): Promise<readonly TeamOption[] | null>
    explain(memberId: string, recordId?: string): Promise<AccessReport>
    share(email: string, access: Exclude<Role, "admin" | "limited"> | Access): Promise<void>
    shareTeam(teamId: string, access: Access): Promise<void>
    revokeTeam(teamId: string): Promise<void>
    setAgentAccess(access: Access | null): Promise<void>
    revoke(memberId: string): Promise<void>
    invite(email: string, access: string | Invitation): Promise<void>
    previewGuest(email: string, access: string | Invitation, linkId?: string): Promise<GuestPreview>
    changeGuest(id: string, access: Access): Promise<void>
    withdraw(id: string): Promise<void>
    delete(): Promise<void>
  }
  export type Collection<T extends Fields> = {
    rows: readonly Row<T>[]
    path: Path
    rejected: number
    create(data: T): Promise<void>
    update(row: Row<T>, data: T): Promise<void>
    remove(row: Row<T>): Promise<void>
  }
  export type RecordRef = { id: string; revision: number }
  export type QuestionOptions = { model: string; collect?: string }
  export type PreparedQuestion = {
    bytes: number
    limit: number
    send(options: QuestionOptions): Promise<void>
  }
  export type SharedAgent = {
    turns: readonly (Turn & { reply: string })[]
    pending: (Turn & { expiresAt: string }) | null
    models(): Promise<readonly { id: string; name: string }[]>
    prepare(message: string, selection: { records: readonly RecordRef[] }): PreparedQuestion | null
    send(message: string, options: QuestionOptions): Promise<void>
    stop(): Promise<void>
  }
  export type WorkspaceHooks = {
    useWorkspace(id?: string | null): Workspace
    usePresence(space: Workspace, options?: { includeIdle?: boolean }): readonly Presence[]
    useCollection<T extends Fields>(space: Workspace, collection: string, accepts: (data: Fields) => data is T, parent?: Path): Collection<T>
    useAgent(space: Workspace): SharedAgent
  }
  export const useWorkspace: WorkspaceHooks["useWorkspace"]
  export const useCollection: WorkspaceHooks["useCollection"]
  export const usePresence: WorkspaceHooks["usePresence"]
  export const useAgent: WorkspaceHooks["useAgent"]
  export function WorkspaceSharing(props: SharingProps): import("react").ReactElement | null
  export function GuestReview(props: GuestReviewProps): import("react").ReactElement | null
}
