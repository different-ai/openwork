import { createHash, randomUUID } from "node:crypto"
import { decryptDatabaseBytes, encryptDatabaseBytes } from "@openwork-ee/den-db"
import Redis from "ioredis"
import { z } from "zod"
import { isLive, TERMINAL_LEASE_MS, type RelayState } from "./terminal-relay.js"
import { storedChatSchema } from "./terminal-schema.js"

type Change<T> = (state: RelayState | null) => { state: RelayState | null; response: T }

export type TerminalStore = {
  read(key: string): Promise<RelayState | null>
  update<T>(key: string, change: Change<T>): Promise<T>
}

type TerminalRedis = {
  get(key: string): Promise<string | null>
  eval(script: string, keyCount: number, ...args: Array<string | number>): Promise<unknown>
}

const REVISION_LENGTH = 36
const MAX_CAS_ATTEMPTS = 8
const COMPARE_AND_SWAP = `
local current = redis.call('GET', KEYS[1])
local revision = current and string.sub(current, 1, ${REVISION_LENGTH}) or ''
if revision ~= ARGV[1] then return 0 end
if ARGV[2] == '' then
  redis.call('DEL', KEYS[1])
else
  local clock = redis.call('TIME')
  local now = tonumber(clock[1]) * 1000 + math.floor(tonumber(clock[2]) / 1000)
  local expiresAt = math.min(tonumber(ARGV[3]), now + tonumber(ARGV[4]))
  if expiresAt <= now then return -1 end
  redis.call('SET', KEYS[1], ARGV[2], 'PXAT', expiresAt)
end
return 1
`

function unavailable() {
  return new Error("terminal_store_unavailable")
}

function createMemoryStore(): TerminalStore {
  const entries = new Map<string, { state: RelayState; timer: ReturnType<typeof setTimeout> }>()
  function remove(key: string) {
    const entry = entries.get(key)
    if (entry) clearTimeout(entry.timer)
    entries.delete(key)
  }
  function read(key: string) {
    const entry = entries.get(key)
    if (!entry) return null
    if (isLive(entry.state, Date.now())) return structuredClone(entry.state)
    remove(key)
    return null
  }
  return {
    async read(key) {
      return read(key)
    },
    async update(key, change) {
      const { state, response } = change(read(key))
      if (!state) {
        remove(key)
        return response
      }
      const snapshot = structuredClone(state)
      const ttl = Math.min(snapshot.expiresAt - Date.now(), TERMINAL_LEASE_MS)
      if (ttl <= 0) throw unavailable()
      remove(key)
      const timer = setTimeout(() => entries.delete(key), ttl)
      timer.unref()
      entries.set(key, { state: snapshot, timer })
      return response
    },
  }
}

function redisKey(key: string) {
  return `openwork:computer-terminals:v1:${createHash("sha256").update(key).digest("hex")}`
}

const cursor = z.int().nonnegative()
const storedLease = z.tuple([z.string(), z.object({
  codeHash: z.string().regex(/^[0-9a-f]{64}$/),
  expiresAt: cursor,
  attachedUntil: cursor.nullable(),
  commandSeq: cursor,
  deliveredThrough: cursor,
  commands: z.array(z.object({
    seq: cursor, type: z.enum(["open", "input", "resize", "close"]),
    data: z.string().optional(), cols: cursor.optional(), rows: cursor.optional(),
  })),
  outputSeq: cursor,
  output: z.array(z.object({ seq: cursor, data: z.string() })),
  chat: storedChatSchema.optional(),
})])

function createRedisStore(redis: TerminalRedis): TerminalStore {
  async function read(key: string): Promise<{ revision: string; state: RelayState | null }> {
    try {
      const raw = await redis.get(key)
      if (raw === null) return { revision: "", state: null }
      const bytes = decryptDatabaseBytes(Buffer.from(raw.slice(REVISION_LENGTH), "base64"))
      const [scope, state] = storedLease.parse(JSON.parse(Buffer.from(bytes).toString("utf8")))
      if (scope !== key) throw unavailable()
      return { revision: raw.slice(0, REVISION_LENGTH), state: isLive(state, Date.now()) ? state : null }
    } catch {
      throw unavailable()
    }
  }

  async function commit(key: string, revision: string, state: RelayState | null) {
    let result: unknown
    try {
      const value = state ? randomUUID() + Buffer.from(
        encryptDatabaseBytes(Buffer.from(JSON.stringify([key, state]))),
      ).toString("base64") : ""
      result = await redis.eval(COMPARE_AND_SWAP, 1, key, revision, value, state?.expiresAt ?? 0, TERMINAL_LEASE_MS)
    } catch {
      throw unavailable()
    }
    if (result === 1) return true
    if (result === 0) return false
    throw unavailable()
  }

  return {
    async read(key) {
      return (await read(redisKey(key))).state
    },
    async update(key, change) {
      const scopedKey = redisKey(key)
      for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt++) {
        const { revision, state } = await read(scopedKey)
        const next = change(state)
        if (await commit(scopedKey, revision, next.state)) return next.response
      }
      throw unavailable()
    },
  }
}

export function createTerminalStore(redis: TerminalRedis | null = null): TerminalStore {
  return redis ? createRedisStore(redis) : createMemoryStore()
}

let configuredStore: Promise<TerminalStore> | undefined
function getConfiguredStore() {
  configuredStore ??= import("../env.js").then(async ({ env }) => {
    if (!env.databaseRedisUrl) return createTerminalStore()
    const redis = new Redis(env.databaseRedisUrl, {
      lazyConnect: true,
      enableOfflineQueue: false,
      autoResendUnfulfilledCommands: false,
      maxRetriesPerRequest: 0,
      connectTimeout: 2_000,
      commandTimeout: 2_000,
    })
    redis.on("error", () => {})
    await redis.connect().catch(() => {})
    return createTerminalStore(redis)
  }).catch(() => { throw unavailable() })
  return configuredStore
}

export const terminalStore: TerminalStore = {
  async read(key) {
    return (await getConfiguredStore()).read(key)
  },
  async update(key, change) {
    return (await getConfiguredStore()).update(key, change)
  },
}
