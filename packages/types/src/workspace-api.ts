export type Role = "admin" | "editor" | "participant" | "viewer"
export type Fields = Record<string, string | number | boolean | null>
export type Row<T extends Fields> = {
  id: string
  revision: number
  by: string
  origin: "agent" | "member"
  data: T
}
export type Person = { memberId: string; name: string; role: Role }
export type GuestLink = { id: string; url: string; email: string; collection: string; expiresAt: string }
export type Resource = { id: string; name: string; role: Role; revision: number }
export type Turn = { id: string; by: string; model: string; message: string }
export type Workspace = {
  status: "loading" | "ready" | "offline" | "revoked"
  memberId: string
  spaces: readonly Resource[]
  current: Resource | null
  members: readonly Person[]
  guests: readonly GuestLink[]
  canCreate: boolean
  canEdit: boolean
  canShare: boolean
  canInvite: boolean
  canAsk: boolean
  refresh(): Promise<void>
  create(name: string): Promise<string>
  share(email: string, role: Exclude<Role, "admin">): Promise<void>
  revoke(memberId: string): Promise<void>
  invite(email: string, collection: string): Promise<void>
  withdraw(id: string): Promise<void>
  delete(): Promise<void>
}
export type Collection<T extends Fields> = {
  rows: readonly Row<T>[]
  rejected: number
  create(data: T): Promise<void>
  update(row: Row<T>, data: T): Promise<void>
  remove(row: Row<T>): Promise<void>
}
export type SharedAgent = {
  turns: readonly (Turn & { reply: string })[]
  pending: (Turn & { expiresAt: string }) | null
  models(): Promise<readonly { id: string; name: string }[]>
  send(message: string, options: { model: string; collect?: string }): Promise<void>
  stop(): Promise<void>
}
export type WorkspaceHooks = {
  useWorkspace(id?: string | null): Workspace
  usePresence(space: Workspace): readonly Person[]
  useCollection<T extends Fields>(space: Workspace, collection: string, accepts: (data: Fields) => data is T): Collection<T>
  useAgent(space: Workspace): SharedAgent
}
