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
