import {
  databaseCharsetSchema,
  databaseCollationSchema,
  databaseSessionTimeZoneSchema,
  type DatabaseCompatibility,
} from "@openwork/types/den/diagnostics"

const TIMEOUT_MS = 750
const CACHE_MS = 30_000

const DATABASE_COMPATIBILITY_SQL = `
  SELECT /*+ MAX_EXECUTION_TIME(500) */
    VERSION() AS serverVersion,
    @@session.time_zone AS sessionTimeZone,
    @@system_time_zone AS systemTimeZone,
    @@session.character_set_database AS databaseCharset,
    @@session.collation_database AS databaseCollation,
    @@session.character_set_connection AS connectionCharset,
    (SELECT COUNT(*) FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE()
        AND DATA_TYPE IN ('char', 'varchar', 'tinytext', 'text', 'mediumtext', 'longtext')
        AND CHARACTER_SET_NAME IS NOT NULL
        AND CHARACTER_SET_NAME <> 'utf8mb4') AS nonUtf8mb4ColumnCount
`

type Probe = (sql: string, signal: AbortSignal) => Promise<unknown>
const unknown: DatabaseCompatibility = {
  engine: "unknown", version: null, sessionTimeZone: null, isUtc: null,
  databaseCharset: null, databaseCollation: null, connectionCharset: null, nonUtf8mb4ColumnCount: null,
  status: "unknown", reasons: [],
}

export const unavailablePlanetScaleCompatibility: DatabaseCompatibility = { ...unknown, unavailableReason: "planetscale_http" }

const MYSQL_BUILD_SUFFIX = /^(?:-(?:log|debug|commercial|cluster|google)(?:-log)?|-\d{1,6}(?:-log)?|-[\d.]+(?:ubuntu|debian)[\d.a-z+~-]*|-vitess(?:[-+][\da-z.+-]+)?)?$/i

function engineVersion(raw: unknown): Pick<DatabaseCompatibility, "engine" | "version"> {
  if (typeof raw !== "string" || raw.length > 255) return { engine: "unknown", version: null }
  const mariadb = /^(?:5\.5\.5-)?(\d{1,3}\.\d{1,3}\.\d{1,3})-MariaDB(?:[-+~]|$)/i.exec(raw)
  if (mariadb) return { engine: "mariadb", version: mariadb[1] }
  const aurora = /^\d{1,3}\.\d{1,3}(?:\.\d{1,3})?\.mysql_aurora\.(\d{1,3}\.\d{1,3}\.\d{1,3})(?=$|[-+])/i.exec(raw)
  if (aurora) return { engine: "mysql", version: aurora[1] }
  const tidb = /^\d{1,3}\.\d{1,3}\.\d{1,3}-TiDB-v?(\d{1,3}\.\d{1,3}\.\d{1,3})(?=$|[-+])/i.exec(raw)
  if (tidb) return { engine: "other", version: tidb[1] }
  const version = /^(\d{1,3}\.\d{1,3}\.\d{1,3})(?=$|-)/.exec(raw)?.[1]
  if (!version) return { engine: "unknown", version: null }
  return { engine: MYSQL_BUILD_SUFFIX.test(raw.slice(version.length)) ? "mysql" : "other", version }
}

function sessionZone(raw: unknown, system: unknown): Pick<DatabaseCompatibility, "sessionTimeZone" | "isUtc"> {
  if (raw === "SYSTEM") {
    return typeof system === "string" && /^(?:UTC|Etc\/UTC|GMT|\+00:00)$/i.test(system)
      ? { sessionTimeZone: "UTC", isUtc: true }
      : { sessionTimeZone: "SYSTEM", isUtc: null }
  }
  const candidate = typeof raw === "string" && /^(?:UTC|GMT)$/i.test(raw) ? "UTC" : raw
  const zone = databaseSessionTimeZoneSchema.safeParse(candidate)
  if (!zone.success) return { sessionTimeZone: null, isUtc: null }
  const sessionTimeZone = zone.data
  if (sessionTimeZone.startsWith("+") || sessionTimeZone.startsWith("-")) {
    return { sessionTimeZone, isUtc: sessionTimeZone.slice(1) === "00:00" }
  }
  try {
    const canonical = new Intl.DateTimeFormat("en", { timeZone: sessionTimeZone }).resolvedOptions().timeZone
    return { sessionTimeZone, isUtc: canonical === "UTC" }
  } catch {
    return { sessionTimeZone: null, isUtc: null }
  }
}

function columnCount(raw: unknown): number | null {
  const count = typeof raw === "string" && /^\d{1,16}$/.test(raw) ? Number(raw) : raw
  return typeof count === "number" && Number.isSafeInteger(count) && count >= 0 ? count : null
}

export function summarizeDatabaseCompatibility(row: unknown): DatabaseCompatibility {
  if (!row || typeof row !== "object") return unknown
  const { engine, version } = engineVersion(Reflect.get(row, "serverVersion"))
  const { sessionTimeZone, isUtc } = sessionZone(Reflect.get(row, "sessionTimeZone"), Reflect.get(row, "systemTimeZone"))
  const databaseCharset = databaseCharsetSchema.safeParse(Reflect.get(row, "databaseCharset")).data ?? null
  const databaseCollation = databaseCollationSchema.safeParse(Reflect.get(row, "databaseCollation")).data ?? null
  const connectionCharset = databaseCharsetSchema.safeParse(Reflect.get(row, "connectionCharset")).data ?? null
  const nonUtf8mb4ColumnCount = columnCount(Reflect.get(row, "nonUtf8mb4ColumnCount"))
  const reasons: DatabaseCompatibility["reasons"] = []
  if (engine === "mariadb" || engine === "other") reasons.push("non_mysql_engine")
  if (isUtc === false) reasons.push("non_utc_session_timezone")
  if ([databaseCharset, connectionCharset].some((charset) => charset !== null && charset !== "utf8mb4") || (nonUtf8mb4ColumnCount ?? 0) > 0) {
    reasons.push("non_utf8mb4_encoding")
  }
  const complete = engine !== "unknown" && version !== null && isUtc !== null && !!databaseCharset && !!connectionCharset && nonUtf8mb4ColumnCount !== null
  return { engine, version, sessionTimeZone, isUtc, databaseCharset, databaseCollation, connectionCharset, nonUtf8mb4ColumnCount,
    status: reasons.length > 0 ? "warning" : complete ? "ok" : "unknown", reasons,
  }
}

async function check(probe: Probe, timeoutMs: number): Promise<DatabaseCompatibility> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const deadline = new Promise<DatabaseCompatibility>((resolve) => {
      timer = setTimeout(() => { controller.abort(); resolve(unknown) }, timeoutMs)
    })
    return await Promise.race([deadline, probe(DATABASE_COMPATIBILITY_SQL, controller.signal).then(summarizeDatabaseCompatibility)])
  } catch {
    return unknown
  } finally {
    clearTimeout(timer)
  }
}

export function createDatabaseCompatibilityReader(probe: Probe, { now = () => Date.now(), timeoutMs = TIMEOUT_MS } = {}) {
  let inFlight: Promise<DatabaseCompatibility> | undefined
  let cached: { until: number; summary: DatabaseCompatibility } | undefined
  return () => {
    if (cached && cached.until > now()) return Promise.resolve(cached.summary)
    inFlight ??= check(probe, timeoutMs).then((summary) => {
      cached = { until: now() + CACHE_MS, summary }
      return summary
    }).finally(() => { inFlight = undefined })
    return inFlight
  }
}
