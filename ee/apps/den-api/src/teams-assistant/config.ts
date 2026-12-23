export type TeamsConfig = {
  appId: string
  appSecret: string
  tenantId: string
  organizationId: string
  bindings: Record<string, string>
  redisUrl: string
}

const ENTRA_GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const OPENWORK_ID = /^[A-Za-z0-9_-]+$/

function parseBindings(value: string): Record<string, string> | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    return null
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null

  const entries = Object.entries(parsed)
  if (entries.length === 0) return null
  const bindings: Record<string, string> = Object.create(null)
  for (const [entraId, userId] of entries) {
    if (!ENTRA_GUID.test(entraId) || typeof userId !== "string" || !OPENWORK_ID.test(userId)) return null
    bindings[entraId] = userId
  }

  let keyCount = 0
  for (const token of value.matchAll(/"(?:[^"\\]|\\.)*"\s*(:)?/g)) {
    if (token[1]) keyCount++
  }
  return keyCount === entries.length ? bindings : null
}

function isRedisUrl(value: string): boolean {
  if (!/^rediss?:\/\//.test(value) || /[\s?#]/.test(value)) return false
  try {
    const url = new URL(value)
    if (!url.hostname || url.port === "0" || !/^(?:\/\d*)?$/.test(url.pathname)) return false
    decodeURIComponent(url.username)
    decodeURIComponent(url.password)
    return true
  } catch {
    return false
  }
}

export function teamsConfig(env: Record<string, string | undefined> = process.env): TeamsConfig | null {
  const appId = env.DEN_TEAMS_BOT_APP_ID?.trim().toLowerCase()
  const appSecret = env.DEN_TEAMS_BOT_APP_SECRET
  const tenantId = env.DEN_TEAMS_BOT_TENANT_ID?.trim().toLowerCase()
  const organizationId = env.DEN_TEAMS_BOT_ORGANIZATION_ID
  const rawBindings = env.DEN_TEAMS_BOT_BINDINGS
  const redisUrl = env.DEN_TEAMS_BOT_REDIS_URL?.trim()
  if (!appId || !ENTRA_GUID.test(appId) || !appSecret?.trim() || !tenantId || !ENTRA_GUID.test(tenantId)) return null
  if (!organizationId || !OPENWORK_ID.test(organizationId) || !rawBindings || !redisUrl || !isRedisUrl(redisUrl)) return null

  const bindings = parseBindings(rawBindings)
  if (!bindings) return null
  return { appId, appSecret, tenantId, organizationId, bindings, redisUrl }
}
