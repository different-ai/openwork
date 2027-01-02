import { Client } from "@planetscale/database"
import { createRetryingPlanetScaleFetch } from "./transient-retry"
import { drizzle } from "drizzle-orm/mysql2"
import { drizzle as drizzlePlanetScale } from "drizzle-orm/planetscale-serverless"
import { withReplicas, type MySQLWithReplicas } from "drizzle-orm/mysql-core"
import type { FieldPacket, QueryOptions, QueryResult, RowDataPacket } from "mysql2"
import mysql from "mysql2/promise"
import { parseMySqlConnectionConfig } from "./mysql-config"
import { supplementaryTextColumnsWithoutUtf8mb4, supplementaryTextRepairPending, type Executor } from "./schema-repairs"
import * as schema from "./schema"
import type { Logger } from "drizzle-orm/logger"

export type DenDbMode = "mysql" | "planetscale"
type DenPrimaryDb = ReturnType<typeof drizzlePlanetScale<typeof schema>>
/**
 * Reads (`select`, `selectDistinct`, `$count`, `with`, `query`) go to a read
 * replica when one is configured; writes, `execute` and transactions always go
 * to the primary. Use `db.$primary` for a read that must see a write made
 * moments earlier. Without replica credentials both sides are the primary.
 */
export type DenDb = MySQLWithReplicas<DenPrimaryDb>
export type PlanetScaleCredentials = {
  host: string
  username: string
  password: string
}
/** Read-only credentials for the same database host, routed to its replicas. */
export type ReadReplicaCredentials = {
  username: string
  password: string
}

const DEFAULT_MYSQL_POOL_CONNECTION_LIMIT = 10
const MIN_MYSQL_POOL_CONNECTION_LIMIT = 1
const MAX_MYSQL_POOL_CONNECTION_LIMIT = 1_000
const MIN_MYSQL_POOL_MAX_IDLE = 0
const DEFAULT_MYSQL_POOL_IDLE_TIMEOUT_MS = 60_000
const MIN_MYSQL_POOL_IDLE_TIMEOUT_MS = 1_000
const MAX_MYSQL_POOL_IDLE_TIMEOUT_MS = 86_400_000
const DEFAULT_MYSQL_POOL_QUEUE_LIMIT = 0
const MIN_MYSQL_POOL_QUEUE_LIMIT = 0
const MAX_MYSQL_POOL_QUEUE_LIMIT = 100_000

/** Optional MySQL connection pool overrides passed to `createDenDb`. */
export type MySqlPoolConfig = {
  connectionLimit?: number
  maxIdle?: number
  idleTimeoutMs?: number
  queueLimit?: number
}

/** Validated, fully resolved MySQL pool settings with `maxIdle <= connectionLimit`. */
export type ResolvedMySqlPoolConfig = {
  connectionLimit: number
  maxIdle: number
  idleTimeoutMs: number
  queueLimit: number
}

/** Environment variables that configure MySQL pool sizing. */
export type MySqlPoolEnvSource = {
  DATABASE_POOL_CONNECTION_LIMIT?: string
  DATABASE_POOL_MAX_IDLE?: string
  DATABASE_POOL_IDLE_TIMEOUT_MS?: string
  DATABASE_POOL_QUEUE_LIMIT?: string
  [key: string]: string | undefined
}

function defaultMySqlPoolMaxIdle(connectionLimit: number): number {
  return connectionLimit <= 1
    ? 1
    : Math.min(connectionLimit - 1, Math.max(4, Math.floor(connectionLimit / 2)))
}

function parseOptionalPoolIntEnv(
  envName: string,
  raw: string | undefined,
  min: number,
  max: number,
): number | undefined {
  const trimmed = raw?.trim()
  if (!trimmed) {
    return undefined
  }
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`${envName} must be an integer between ${min} and ${max}`)
  }
  const parsed = Number(trimmed)
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${envName} must be an integer between ${min} and ${max}`)
  }
  return parsed
}

function validateOptionalPoolIntOption(
  optionName: string,
  value: number | undefined,
  min: number,
  max: number,
): number | undefined {
  if (value === undefined) {
    return undefined
  }
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`MySQL pool ${optionName} must be an integer between ${min} and ${max}`)
  }
  return value
}

/**
 * Reads and validates optional DATABASE_POOL_* environment variables for MySQL mode.
 * Blank or unset variables are omitted so defaults or explicit overrides apply.
 */
export function readMySqlPoolConfigFromEnv(source: MySqlPoolEnvSource): MySqlPoolConfig {
  const connectionLimit = parseOptionalPoolIntEnv(
    "DATABASE_POOL_CONNECTION_LIMIT",
    source.DATABASE_POOL_CONNECTION_LIMIT,
    MIN_MYSQL_POOL_CONNECTION_LIMIT,
    MAX_MYSQL_POOL_CONNECTION_LIMIT,
  )
  const maxIdle = parseOptionalPoolIntEnv(
    "DATABASE_POOL_MAX_IDLE",
    source.DATABASE_POOL_MAX_IDLE,
    MIN_MYSQL_POOL_MAX_IDLE,
    MAX_MYSQL_POOL_CONNECTION_LIMIT,
  )
  const idleTimeoutMs = parseOptionalPoolIntEnv(
    "DATABASE_POOL_IDLE_TIMEOUT_MS",
    source.DATABASE_POOL_IDLE_TIMEOUT_MS,
    MIN_MYSQL_POOL_IDLE_TIMEOUT_MS,
    MAX_MYSQL_POOL_IDLE_TIMEOUT_MS,
  )
  const queueLimit = parseOptionalPoolIntEnv(
    "DATABASE_POOL_QUEUE_LIMIT",
    source.DATABASE_POOL_QUEUE_LIMIT,
    MIN_MYSQL_POOL_QUEUE_LIMIT,
    MAX_MYSQL_POOL_QUEUE_LIMIT,
  )
  return {
    ...(connectionLimit !== undefined ? { connectionLimit } : {}),
    ...(maxIdle !== undefined ? { maxIdle } : {}),
    ...(idleTimeoutMs !== undefined ? { idleTimeoutMs } : {}),
    ...(queueLimit !== undefined ? { queueLimit } : {}),
  }
}

/**
 * Resolves effective MySQL pool settings from optional overrides, environment variables,
 * and safe defaults, clamping `maxIdle` so it never exceeds `connectionLimit`.
 * Note: in `mysql2`, idle connection expiry (`idleTimeoutMs`) only runs when
 * `maxIdle < connectionLimit`; setting `maxIdle === connectionLimit` disables idle expiry.
 */
export function resolveMySqlPoolConfig(
  overrides?: MySqlPoolConfig,
  envSource: MySqlPoolEnvSource = process.env,
): ResolvedMySqlPoolConfig {
  const fromEnv = readMySqlPoolConfigFromEnv(envSource)
  const connectionLimit =
    validateOptionalPoolIntOption(
      "connectionLimit",
      overrides?.connectionLimit,
      MIN_MYSQL_POOL_CONNECTION_LIMIT,
      MAX_MYSQL_POOL_CONNECTION_LIMIT,
    ) ??
    fromEnv.connectionLimit ??
    DEFAULT_MYSQL_POOL_CONNECTION_LIMIT
  const explicitMaxIdle =
    validateOptionalPoolIntOption(
      "maxIdle",
      overrides?.maxIdle,
      MIN_MYSQL_POOL_MAX_IDLE,
      MAX_MYSQL_POOL_CONNECTION_LIMIT,
    ) ?? fromEnv.maxIdle
  const maxIdle = Math.min(
    explicitMaxIdle ?? defaultMySqlPoolMaxIdle(connectionLimit),
    connectionLimit,
  )
  const idleTimeoutMs =
    validateOptionalPoolIntOption(
      "idleTimeoutMs",
      overrides?.idleTimeoutMs,
      MIN_MYSQL_POOL_IDLE_TIMEOUT_MS,
      MAX_MYSQL_POOL_IDLE_TIMEOUT_MS,
    ) ??
    fromEnv.idleTimeoutMs ??
    DEFAULT_MYSQL_POOL_IDLE_TIMEOUT_MS
  const queueLimit =
    validateOptionalPoolIntOption(
      "queueLimit",
      overrides?.queueLimit,
      MIN_MYSQL_POOL_QUEUE_LIMIT,
      MAX_MYSQL_POOL_QUEUE_LIMIT,
    ) ??
    fromEnv.queueLimit ??
    DEFAULT_MYSQL_POOL_QUEUE_LIMIT

  return {
    connectionLimit,
    maxIdle,
    idleTimeoutMs,
    queueLimit,
  }
}

/**
 * Reads DATABASE_READ_USERNAME / DATABASE_READ_PASSWORD. Both must be set;
 * otherwise reads keep using the primary credentials (self-hosted and
 * single-credential deployments need nothing new).
 */
export function readReplicaCredentialsFromEnv(source: { DATABASE_READ_USERNAME?: string; DATABASE_READ_PASSWORD?: string }): ReadReplicaCredentials | null {
  const username = source.DATABASE_READ_USERNAME?.trim()
  const password = source.DATABASE_READ_PASSWORD?.trim()
  if (username && password) return { username, password }
  if (username || password) {
    console.warn("[db] only one of DATABASE_READ_USERNAME / DATABASE_READ_PASSWORD is set; reads will use the primary")
  }
  return null
}

const TRANSIENT_DB_ERROR_CODES = new Set([
  "ECONNRESET",
  "ECONNABORTED",
  "EPIPE",
  "ETIMEDOUT",
  "PROTOCOL_CONNECTION_LOST",
  "PROTOCOL_ENQUEUE_AFTER_FATAL_ERROR",
])

const RETRYABLE_QUERY_PREFIXES = ["select", "show", "describe", "explain"]

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

function getErrorCode(error: unknown): string | null {
  if (!isRecord(error)) {
    return null
  }

  if (typeof error.code === "string") {
    return error.code
  }

  return getErrorCode(error.cause)
}

export function isTransientDbConnectionError(error: unknown): boolean {
  const code = getErrorCode(error)
  if (!code) {
    return false
  }
  return TRANSIENT_DB_ERROR_CODES.has(code)
}

function extractSql(value: unknown): string | null {
  if (typeof value === "string") {
    return value
  }

  if (!isRecord(value)) {
    return null
  }

  if (typeof value.sql === "string") {
    return value.sql
  }

  return null
}

function isRetryableReadQuery(sql: string | null): boolean {
  if (!sql) {
    return false
  }

  const normalized = sql.trimStart().toLowerCase()
  return RETRYABLE_QUERY_PREFIXES.some((prefix) => normalized.startsWith(prefix))
}

/**
 * MariaDB does not parse the SQL-standard `FOR SHARE` that drizzle emits for
 * `.for("share")`; it only knows `LOCK IN SHARE MODE`, which MySQL 8 still
 * accepts as an alias. Rewriting the trailing clause keeps one spelling that
 * both engines run (self-hosted Den images and the Daytona server snapshot ship
 * MariaDB) without touching every locking read.
 */
export function rewriteShareLock(sql: string): string {
  const statement = sql.trimEnd().replace(/;$/, "").trimEnd()
  const match = /\bfor\s+share$/i.exec(statement)
  return match ? `${statement.slice(0, match.index)}lock in share mode` : sql
}

function rewriteQueryInput(input: string): string
function rewriteQueryInput(input: QueryOptions): QueryOptions
function rewriteQueryInput(input: string | QueryOptions): string | QueryOptions
function rewriteQueryInput(input: string | QueryOptions): string | QueryOptions {
  if (typeof input === "string") return rewriteShareLock(input)
  return { ...input, sql: rewriteShareLock(input.sql) }
}

type QueryRunner = <T extends QueryResult>(sqlOrOptions: string | QueryOptions, values?: unknown) => Promise<[T, FieldPacket[]]>

function rewriteConnectionQueries(connection: mysql.PoolConnection): mysql.PoolConnection {
  if (rewrittenConnections.has(connection)) return connection
  rewrittenConnections.add(connection)
  const query = connection.query.bind(connection) as QueryRunner
  const execute = connection.execute.bind(connection) as QueryRunner
  connection.query = ((sqlOrOptions: string | QueryOptions, values?: unknown) => query(rewriteQueryInput(sqlOrOptions), values)) as typeof connection.query
  connection.execute = ((sqlOrOptions: string | QueryOptions, values?: unknown) => execute(rewriteQueryInput(sqlOrOptions), values)) as typeof connection.execute
  return connection
}

const rewrittenConnections = new WeakSet<mysql.PoolConnection>()

async function retryReadQuery<T>(label: "query" | "execute", sql: string | null, run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (!isRetryableReadQuery(sql) || !isTransientDbConnectionError(error)) {
      throw error
    }

    const queryType = sql?.trimStart().split(/\s+/, 1)[0]?.toUpperCase() ?? "QUERY"
    console.warn(`[db] transient mysql error on ${label} (${queryType}); retrying once`)
    return run()
  }
}

function parsePlanetScaleConfigFromDatabaseUrl(databaseUrl: string): PlanetScaleCredentials {
  const parsed = new URL(databaseUrl)
  if (!parsed.hostname || !parsed.username) {
    throw new Error("DATABASE_URL must include host and username when DB_MODE=planetscale")
  }

  return {
    host: parsed.hostname,
    username: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
  }
}

function resolveDbMode(input: { mode?: DenDbMode; databaseUrl?: string | null }): DenDbMode {
  if (input.mode) {
    return input.mode
  }

  return input.databaseUrl ? "mysql" : "planetscale"
}

function createMySqlPool(config: mysql.PoolOptions, pool: ResolvedMySqlPoolConfig) {
  const client = mysql.createPool({
    ...config,
    waitForConnections: true,
    connectionLimit: pool.connectionLimit,
    maxIdle: pool.maxIdle,
    idleTimeout: pool.idleTimeoutMs,
    queueLimit: pool.queueLimit,
    enableKeepAlive: true,
    keepAliveInitialDelay: 0,
  })

  const query = client.query.bind(client)

  async function retryingQuery<T extends QueryResult>(sql: string): Promise<[T, FieldPacket[]]>
  async function retryingQuery<T extends QueryResult>(sql: string, values: unknown): Promise<[T, FieldPacket[]]>
  async function retryingQuery<T extends QueryResult>(options: QueryOptions): Promise<[T, FieldPacket[]]>
  async function retryingQuery<T extends QueryResult>(options: QueryOptions, values: unknown): Promise<[T, FieldPacket[]]>
  async function retryingQuery<T extends QueryResult>(
    sqlOrOptions: string | QueryOptions,
    values?: unknown,
  ): Promise<[T, FieldPacket[]]> {
    const rewritten = rewriteQueryInput(sqlOrOptions)
    const sql = extractSql(rewritten)
    return retryReadQuery("query", sql, () => query<T>(rewritten as never, values as never))
  }

  client.query = retryingQuery

  const execute = client.execute.bind(client)

  async function retryingExecute<T extends QueryResult>(sql: string): Promise<[T, FieldPacket[]]>
  async function retryingExecute<T extends QueryResult>(sql: string, values: unknown): Promise<[T, FieldPacket[]]>
  async function retryingExecute<T extends QueryResult>(options: QueryOptions): Promise<[T, FieldPacket[]]>
  async function retryingExecute<T extends QueryResult>(options: QueryOptions, values: unknown): Promise<[T, FieldPacket[]]>
  async function retryingExecute<T extends QueryResult>(
    sqlOrOptions: string | QueryOptions,
    values?: unknown,
  ): Promise<[T, FieldPacket[]]> {
    const rewritten = rewriteQueryInput(sqlOrOptions)
    const sql = extractSql(rewritten)
    return retryReadQuery("execute", sql, () => execute<T>(rewritten as never, values as never))
  }

  client.execute = retryingExecute

  const getConnection = client.getConnection.bind(client)
  client.getConnection = async () => rewriteConnectionQueries(await getConnection())

  return client
}

export function createDenDb(input: {
  databaseUrl?: string | null
  mode?: DenDbMode
  planetscale?: PlanetScaleCredentials | null
  readReplica?: ReadReplicaCredentials | null
  readFromPrimary?: () => boolean
  logger?: Logger
  pool?: MySqlPoolConfig
}) {
  const mode = resolveDbMode(input)
  const readReplica = input.readReplica ?? null
  const route = (primary: DenPrimaryDb, replica: DenPrimaryDb): DenDb =>
    withReplicas(primary, [replica], () => (input.readFromPrimary?.() ? primary : replica))

  if (mode === "planetscale") {
    const credentials = input.planetscale ?? (input.databaseUrl ? parsePlanetScaleConfigFromDatabaseUrl(input.databaseUrl) : null)
    if (!credentials) {
      throw new Error("PlanetScale mode requires DATABASE_HOST, DATABASE_USERNAME, and DATABASE_PASSWORD")
    }

    const client = new Client({ ...credentials, fetch: createRetryingPlanetScaleFetch() })
    const primary: DenPrimaryDb = drizzlePlanetScale(client, { schema, logger: input.logger })
    const readClient = readReplica
      ? new Client({ host: credentials.host, ...readReplica, fetch: createRetryingPlanetScaleFetch() })
      : null
    const replica: DenPrimaryDb = readClient ? drizzlePlanetScale(readClient, { schema, logger: input.logger }) : primary
    return { client, readClient, db: route(primary, replica) }
  }

  if (!input.databaseUrl) {
    throw new Error("MySQL mode requires DATABASE_URL")
  }

  const connection = parseMySqlConnectionConfig(input.databaseUrl)
  const pool = resolveMySqlPoolConfig(input.pool)
  const client = createMySqlPool(connection, pool)
  const readClient = readReplica
    ? createMySqlPool({ ...connection, user: readReplica.username, password: readReplica.password }, pool)
    : null
  const primary = drizzle(client, { schema, mode: "default", logger: input.logger }) as unknown as DenPrimaryDb
  const replica = readClient
    ? (drizzle(readClient, { schema, mode: "default", logger: input.logger }) as unknown as DenPrimaryDb)
    : primary
  return { client, readClient, db: route(primary, replica) }
}

type ProbePool = Pick<mysql.Pool, "getConnection">
type ProbeAcquisitionResult = { connection?: mysql.PoolConnection } | { error: unknown }
type ProbeWaiter = (result: ProbeAcquisitionResult) => void
const pendingProbeAcquisitions = new WeakMap<ProbePool, Set<ProbeWaiter>>()

function pendingProbeAcquisition(pool: ProbePool) {
  const existing = pendingProbeAcquisitions.get(pool)
  if (existing) return existing
  const waiters = new Set<ProbeWaiter>()
  pendingProbeAcquisitions.set(pool, waiters)
  void Promise.resolve().then(() => pool.getConnection()).then((connection) => {
    pendingProbeAcquisitions.delete(pool)
    const [claimant, ...remaining] = waiters
    if (claimant) claimant({ connection })
    else connection.release()
    for (const waiter of remaining) waiter({})
  }, (error: unknown) => {
    pendingProbeAcquisitions.delete(pool)
    for (const waiter of waiters) waiter({ error })
  })
  return waiters
}

async function acquireProbeConnection(pool: ProbePool, signal?: AbortSignal) {
  for (;;) {
    signal?.throwIfAborted()
    const pending = pendingProbeAcquisition(pool)
    const connection = await new Promise<mysql.PoolConnection | undefined>((resolve, reject) => {
      function detach() {
        pending.delete(settle)
        signal?.removeEventListener("abort", abort)
      }
      function abort() {
        detach()
        reject(signal?.reason)
      }
      function settle(result: ProbeAcquisitionResult) {
        detach()
        if ("error" in result) reject(result.error)
        else resolve(result.connection)
      }
      pending.add(settle)
      signal?.addEventListener("abort", abort, { once: true })
    })
    if (connection) return connection
  }
}

/** Timed-out probes share a queued acquisition and cancel only a leased connection. */
export async function withMySqlProbeConnection<T>(pool: ProbePool, signal: AbortSignal | undefined, run: (executor: Executor) => Promise<T>): Promise<T> {
  const connection = await acquireProbeConnection(pool, signal)
  if (signal?.aborted) {
    connection.release()
    signal.throwIfAborted()
  }
  let destroyed = false
  const cancel = () => {
    if (destroyed) return
    destroyed = true
    connection.destroy()
  }
  signal?.addEventListener("abort", cancel, { once: true })
  try {
    const executor: Executor = {
      query: async (sql, args) => {
        signal?.throwIfAborted()
        const [rows] = await connection.query<RowDataPacket[]>(sql, args)
        return rows
      },
    }
    return await run(executor)
  } finally {
    signal?.removeEventListener("abort", cancel)
    if (!signal?.aborted) connection.release()
    else cancel()
  }
}

/** Read-only startup probe. */
export async function probeSupplementaryTextStorage(client: Client | ProbePool, signal?: AbortSignal) {
  if (client instanceof Client) return []
  return withMySqlProbeConnection(client, signal, async (executor) => {
    if (await supplementaryTextRepairPending(executor)) {
      throw Object.assign(new Error("A supplementary text repair is unfinished; rerun the database migration job before starting Den."), {
        code: "SUPPLEMENTARY_TEXT_REPAIR_INCOMPLETE",
      })
    }
    return supplementaryTextColumnsWithoutUtf8mb4(executor)
  })
}
