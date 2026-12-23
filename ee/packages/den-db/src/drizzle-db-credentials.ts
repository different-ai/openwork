import { parseMySqlConnectionConfig } from "./mysql-config.js"

export function resolveDrizzleDbCredentials(env: NodeJS.ProcessEnv = process.env) {
  const databaseUrl = env.DATABASE_URL?.trim()
  if (databaseUrl) return parseMySqlConnectionConfig(databaseUrl)

  const host = env.DATABASE_HOST?.trim()
  const user = env.DATABASE_USERNAME?.trim()
  const password = env.DATABASE_PASSWORD ?? ""
  const database = env.DATABASE_NAME?.trim()
  if (!host || !user || !database) return undefined

  return { host, user, password, database, ssl: { rejectUnauthorized: true } }
}

export const missingDrizzleDbCredentials = "Provide DATABASE_URL for mysql or DATABASE_HOST/DATABASE_USERNAME/DATABASE_PASSWORD/DATABASE_NAME for planetscale"
