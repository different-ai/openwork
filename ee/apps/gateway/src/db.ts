import {
  createDenDb,
  resolveMySqlPoolConfig,
  type MySqlPoolEnvSource,
  type ResolvedMySqlPoolConfig,
} from "@openwork-ee/den-db"
import { env } from "./env.js"

const DEFAULT_AUX_POOL_CONNECTION_LIMIT = 5
const MIN_AUX_POOL_CONNECTION_LIMIT = 1
const MAX_AUX_POOL_CONNECTION_LIMIT = 1_000

type GatewayPoolEnvSource = MySqlPoolEnvSource & {
  DATABASE_POOL_AUX_CONNECTION_LIMIT?: string
}

export function resolveGatewayAuxMySqlPoolConfig(
  source: GatewayPoolEnvSource = process.env,
): ResolvedMySqlPoolConfig {
  const primary = resolveMySqlPoolConfig(undefined, source)
  const raw = source.DATABASE_POOL_AUX_CONNECTION_LIMIT?.trim()
  let connectionLimit = Math.min(DEFAULT_AUX_POOL_CONNECTION_LIMIT, primary.connectionLimit)
  if (raw) {
    if (!/^\d+$/.test(raw)) {
      throw new Error(
        `DATABASE_POOL_AUX_CONNECTION_LIMIT must be an integer between ${MIN_AUX_POOL_CONNECTION_LIMIT} and ${MAX_AUX_POOL_CONNECTION_LIMIT}`,
      )
    }
    const parsed = Number(raw)
    if (
      !Number.isSafeInteger(parsed) ||
      parsed < MIN_AUX_POOL_CONNECTION_LIMIT ||
      parsed > MAX_AUX_POOL_CONNECTION_LIMIT
    ) {
      throw new Error(
        `DATABASE_POOL_AUX_CONNECTION_LIMIT must be an integer between ${MIN_AUX_POOL_CONNECTION_LIMIT} and ${MAX_AUX_POOL_CONNECTION_LIMIT}`,
      )
    }
    connectionLimit = parsed
  }
  return resolveMySqlPoolConfig({ connectionLimit }, source)
}

const primaryPool = env.dbMode === "mysql" ? resolveMySqlPoolConfig(undefined, process.env) : undefined
const auxPool = env.dbMode === "mysql" ? resolveGatewayAuxMySqlPoolConfig(process.env) : undefined
const configuration = {
  databaseUrl: env.databaseUrl,
  mode: env.dbMode,
  planetscale: env.planetscale,
  readReplica: env.readReplica,
  pool: primaryPool,
}
const auxConfiguration = { ...configuration, pool: auxPool }

export const { db, client } = createDenDb(configuration)
let usageWrites: ReturnType<typeof createDenDb> | undefined
export function usageWriteDatabase() {
  usageWrites ??= createDenDb(auxConfiguration)
  return usageWrites.db
}
export function usageWriteDatabaseClient() {
  return usageWrites?.client
}
let freeAuto: ReturnType<typeof createDenDb> | undefined
export function freeAutoDatabase() {
  freeAuto ??= createDenDb(auxConfiguration)
  return freeAuto.db
}
export async function closeUsageWriteDatabase() {
  if (usageWrites && "end" in usageWrites.client) await usageWrites.client.end()
  if (usageWrites?.readClient && "end" in usageWrites.readClient) await usageWrites.readClient.end()
  usageWrites = undefined
}
