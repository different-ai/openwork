// Only the subset of the Workers Durable Object API used by this package.
type SqlValue = string | number | null | ArrayBuffer

type SqlCursor = Iterable<Record<string, SqlValue>> & {
  toArray(): Array<Record<string, SqlValue>>
  raw(): Iterable<SqlValue[]>
}

type CellStorage = {
  readonly sql: {
    exec(statement: string, ...params: SqlValue[]): SqlCursor
    readonly databaseSize: number
  }
  readonly kv: {
    delete(key: string): boolean
    get(key: string): unknown
    put(key: string, value: unknown): void
    list(options?: { limit: number }): Iterable<[string, unknown]>
  }
  getAlarm(): Promise<number | null>
  setAlarm(at: number): Promise<void>
  deleteAlarm(): Promise<void>
  transactionSync<T>(fn: () => T): T
  deleteAll(): Promise<void>
}

type CellId = { toString(): string }
type CellStub = { fetch(request: Request): Promise<Response> }
type CellNamespace = {
  idFromString(hex: string): CellId
  get(id: CellId): CellStub
  getByName(name: string): CellStub
}

declare module "cloudflare:workers" {
  export class DurableObject<Env> {
    constructor(ctx: DurableObjectState, env: Env)
    protected ctx: DurableObjectState
    protected env: Env
  }
}

type DurableObjectState = {
  readonly id: CellId
  readonly storage: CellStorage
  blockConcurrencyWhile<T>(fn: () => Promise<T>): Promise<T>
}
