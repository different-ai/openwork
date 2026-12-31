/** Experimental operator API. No service credentials belong in browser bundles. */
export const protocol: "openwork.backend.v1"
export type Permission = "identity.read" | "storage.read" | "storage.write" | "blobs.read" | "blobs.write" | "models.generate"
export type Value = null | string | number | boolean | Value[] | { [key: string]: Value }
export type ObjectSchema = {
  readonly type: "object"
  readonly properties: Readonly<Record<string, Schema>>
  readonly required: readonly string[]
  readonly additionalProperties: false
}
export type Schema = ObjectSchema |
  { readonly type: "number" | "integer" | "null" | "boolean" | "string" } |
  { readonly type: "array", readonly items: Schema } |
  { readonly const: null | string | boolean | number } |
  { readonly anyOf: readonly Schema[] }

export type Descriptor = {
  readonly protocol: typeof protocol
  readonly id: string
  readonly revision: string
  readonly functions: readonly {
    readonly name: string
    readonly description: string
    readonly input: ObjectSchema
    readonly output: Schema
    readonly permissions: readonly Permission[]
    readonly tool: boolean
  }[]
}
export type Review = {
  readonly descriptor: Descriptor
  readonly digest: string
  readonly permissions: readonly Permission[]
  readonly actions: readonly string[]
  readonly tools: readonly string[]
}
export type Actor = Readonly<{
  organizationId: string
  installationId: string
  memberId: string
  actorId: string
  kind: "person" | "agent"
}>
export type Call = Readonly<{
  protocol: typeof protocol
  id: string
  revision: string
  name: string
  input: Record<string, Value>
  requestId: string
  actor: Actor
  permissions: readonly Permission[]
}>
export type Options = { signal?: AbortSignal }
export interface Backend {
  /** Untrusted data until describeBackend validates and normalizes it. */
  describe(options?: Options): Promise<unknown>
  /** The adapter unwraps the matching response. The installer validates its schema. */
  invoke(call: Call, options?: Options): Promise<unknown>
}
export type WorkspaceView = {
  id: string; installationRevision: number; collection: string; write: boolean
  permissions: ("read" | "create" | "update")[]
  rows: import("../server.mjs").WorkspaceRow[]
}
export type ProviderTransport = Backend & {
  invokeWorkspace(call: Call, workspace: WorkspaceView, options?: Options): Promise<{ result: unknown; mutation?: unknown }>
  channel(call: { operation: { op: "next" | "open" | "send" | "close" }; [key: string]: unknown }, options?: Options): Promise<unknown>
  machine(call: { operation: { op: "execute" | "file" }; [key: string]: unknown }, options?: Options): Promise<unknown>
}
type ProviderRef = Readonly<{ id: string; revision: number; digest: string }>
type ProviderMember = Readonly<{ organizationId: string; memberId: string }>
type Awaitable<T> = T | Promise<T>
export type ChannelHandler = (scope: {
  actor: ProviderMember & { kind: "person" }; provider: ProviderRef; consumer: ProviderRef
  mode: "watch" | "control"; signal: AbortSignal
}) => Awaitable<{
  next(signal: AbortSignal): Awaitable<Uint8Array>
  send?(input: Record<string, unknown>, signal: AbortSignal): Awaitable<void>
}>
export type MachineHandler = (request: {
  provider: ProviderRef; actor: ProviderMember & { kind: "agent" }
  machine: string; requestId: string; signal: AbortSignal
  operation: { op: "file"; path: string } |
    { op: "execute"; call: { tool: "shell" | "read" | "write" | "edit" | "glob" | "grep"; input: Record<string, unknown> } }
}) => Awaitable<Uint8Array | { output: string; truncated: boolean; exitCode?: number }>
export function createProvider(options: {
  organizationId: string; token: string; descriptor: unknown; maxLeases?: number; allowAgentTools?: boolean
  channels?: Record<string, ChannelHandler>
  machines?: Record<string, MachineHandler>
  functions?: Record<string, (input: Record<string, Value>, context: {
    actor: Actor; signal: AbortSignal; requestId: string; workspace: import("../server.mjs").WorkspaceBinding
  }) => Awaitable<Value>>
}): { fetch(request: Request): Promise<Response>; close(): void }
type Fetch = (request: Request) => Promise<Response>
export function remoteBackend(options: { origin: string, token: string, fetch?: Fetch, timeoutMs?: number }): ProviderTransport
export function workerdBackend(options: { service: { fetch: Fetch }, token: string, timeoutMs?: number }): ProviderTransport
export function descriptorFromTypeScript(service: unknown, revision: string): Descriptor
export function typescriptBackend(
  service: unknown, revision: string,
  dispatch: (call: Omit<Call, "protocol" | "id" | "revision">, options: Options) => unknown,
): Backend

export function parseDescriptor(raw: unknown): Descriptor
export function reviewDescriptor(raw: unknown): Review
export function describeBackend(backend: Backend, options?: Options): Promise<Review>
export function actionFor(id: string, name: string): string
export function validated(schema: Schema, value: unknown, output?: boolean): Value
export function generateClient(raw: unknown): string

/** Operator-owned names, never service secrets or user-selected destinations. */
export type Policy = {
  organizationId: string
  installationId: string
  backend: string
  resources: Partial<Record<Permission, string>>
  reads?: readonly string[]
  tools?: readonly string[]
  delegate?: { memberId: string, actorId: string }
}
export type Grant = Readonly<{ source: string, export: string, action: string }>
export type Release = {
  readonly actions: readonly string[]
  readonly agentActions: readonly string[]
  readonly grants: readonly Grant[]
}
export type Plan = Release & {
  readonly descriptor: Descriptor
  readonly descriptorDigest: string
  readonly policy: Policy
  readonly digest: string
}
type CheckContext = { actor: Actor, name: string, digest: string }
export type Operator = Options & {
  backends: Record<string, Backend>
  resources: Record<string, (check: CheckContext & { permission: Permission }) => boolean>
  enabled(actor: Actor): boolean
  authorize(check: CheckContext & { input: Record<string, Value> }): boolean
}
export interface Host {
  register(pack: unknown): () => void
  bind(organizationId: string, owner: string, name: string,
    handler: (call: Call, options: Options) => Promise<unknown>,
    options: { readOnly(call: Call): boolean }): () => void
}
export function reviewInstallation(raw: unknown, selection: Policy): Plan
export function installBackend(
  host: Host, plan: Pick<Plan, "descriptor" | "policy">, approvedDigest: string, operator: Operator,
): Promise<Release & { uninstall(): void }>
