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
type Fetch = (request: Request) => Promise<Response>
export function remoteBackend(options: { origin: string, token: string, fetch?: Fetch, timeoutMs?: number }): Backend
export function workerdBackend(options: { service: { fetch: Fetch }, token: string, timeoutMs?: number }): Backend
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
