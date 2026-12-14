type ParsedMySqlConfig = {
  host: string
  port: number
  user: string
  password: string
  database: string
  socketPath?: string
  ssl?: {
    rejectUnauthorized: boolean
    verifyIdentity?: boolean
  }
}

const sslModesCheckingChainAndHostname = new Set(["verify-full", "verify-identity"])
const sslModesCheckingChainOnly = new Set(["verify-ca", "require"])

function readSslModeInEitherSpelling(parsed: URL) {
  const sslMode = parsed.searchParams.get("sslmode") ?? parsed.searchParams.get("ssl-mode")
  return sslMode?.trim().toLowerCase().replaceAll("_", "-")
}

function readSslSettings(parsed: URL) {
  const sslAccept = parsed.searchParams.get("sslaccept")?.trim().toLowerCase()
  const sslMode = readSslModeInEitherSpelling(parsed)

  const needsSsl = Boolean(sslAccept || sslMode)
  if (!needsSsl) {
    return undefined
  }

  if (sslMode && sslModesCheckingChainAndHostname.has(sslMode)) {
    return { rejectUnauthorized: true, verifyIdentity: true }
  }

  const rejectUnauthorized = sslAccept === "strict" || Boolean(sslMode && sslModesCheckingChainOnly.has(sslMode))
  return { rejectUnauthorized }
}

export function parseMySqlConnectionConfig(databaseUrl: string): ParsedMySqlConfig {
  const parsed = new URL(databaseUrl)
  const database = parsed.pathname.replace(/^\//, "")

  if (!parsed.hostname || !parsed.username || !database) {
    throw new Error("DATABASE_URL must include host, username, and database for mysql mode")
  }

  const socketPath = parsed.searchParams.get("socket")?.trim()

  return {
    host: parsed.hostname,
    port: Number(parsed.port || "3306"),
    user: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
    database,
    ...(socketPath ? { socketPath } : {}),
    ssl: readSslSettings(parsed),
  }
}
