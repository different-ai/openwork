/** These resources are bound to a single approved function invocation. */
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json }
export type Version = { key: string; revision: number }
export type Stored = Version & { value: Json }
export type StoredBlob = Version & { bytes: Uint8Array; contentType: string }

export function request(): Readonly<{ requestId: string; signal: AbortSignal; deadline: number }>
export function identity(): Readonly<{
  organizationId: string
  appId: string
  memberId: string
  actorId: string
  kind: "person" | "agent"
}>

/** Keys belong to the current organization, installation, member, actor and module. */
export const storage: {
  get(key: string): Promise<Stored | null>
  list(options?: { after?: string; limit?: number }): Promise<Stored[]>
  /** Pass 0 to create or the last seen revision to update. Omission reads the current revision. */
  put(key: string, value: Json, expectedRevision?: number): Promise<Version>
}

export const blobs: {
  get(key: string): Promise<StoredBlob | null>
  put(key: string, bytes: Uint8Array, options?: { contentType?: string; expectedRevision?: number }): Promise<Version>
}

export const models: {
  /** Runs through the operator's metered inference gateway. */
  generate(prompt: string): Promise<{ text: string; operation: string; cents: number }>
}

export type WorkspaceFields = Record<string, string | number | boolean | null>
export type WorkspaceRow = { id: string; revision: number; data: WorkspaceFields }
export type WorkspaceBinding = {
  open(id: string): {
    readonly id: string
    readonly installationRevision: number
    can(path: readonly string[], action: "read" | "create" | "update"): boolean
    collection(name: string): {
      list(): WorkspaceRow[]
      create(data: WorkspaceFields): string
      update(row: Pick<WorkspaceRow, "id" | "revision">, data: WorkspaceFields): string
    }
  }
}
export const workspace: WorkspaceBinding
