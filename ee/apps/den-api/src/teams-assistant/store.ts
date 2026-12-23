import { createHash, randomUUID } from "node:crypto"
import { decryptDatabaseBytes, encryptDatabaseBytes } from "@openwork-ee/den-db"
import Redis from "ioredis"
import { z } from "zod"
import type { TeamsConfig } from "./config.js"
import { teamsThreadKey, type TeamsTurn } from "./protocol.js"

export type TeamsStore = {
  enqueue(turn: TeamsTurn): Promise<boolean>
  claim(): Promise<{ turn: TeamsTurn; lease: string; attempt: number } | null>
  finish(lease: string, retry: boolean): Promise<void>
  renew(lease: string): Promise<boolean>
  get(key: string): Promise<string | null>
  put(key: string, value: string, ttlSeconds: number): Promise<void>
  close(): void
}

const JOB_TTL_MS = 60 * 60_000
const DEDUP_TTL_MS = 24 * JOB_TTL_MS
const MAX_VALUE_TTL_SECONDS = 30 * 24 * 60 * 60
const LEASE_MS = 120_000
const MAX_ATTEMPTS = 3

const queuedTurnSchema = z.strictObject({
  id: z.string(),
  tenantId: z.string(),
  aadId: z.string(),
  conversationId: z.string(),
  serviceUrl: z.string(),
  rootId: z.string(),
  text: z.string(),
  personal: z.boolean(),
  boundMemberId: z.string().optional(),
})
const sealedValueSchema = z.tuple([z.string(), z.string()])
const claimResultSchema = z.tuple([z.string(), z.string(), z.string(), z.number().int().positive()]).nullable()

const CLOCK = `
local clock = redis.call('TIME')
local now = tonumber(clock[1]) * 1000 + math.floor(tonumber(clock[2]) / 1000)
`

const ENQUEUE = CLOCK + `
local threads, queue, job, dedup = KEYS[1], KEYS[2], KEYS[3], KEYS[4]
local thread, payload, jobTtl, dedupTtl = ARGV[1], ARGV[2], ARGV[3], ARGV[4]
if redis.call('EXISTS', dedup) == 1 then return 0 end
redis.call('SET', dedup, '1', 'PX', dedupTtl)
redis.call('HSET', job, 'payload', payload, 'attempt', 0)
redis.call('PEXPIRE', job, jobTtl)
if redis.call('RPUSH', queue, job) == 1 then
  redis.call('ZADD', threads, now, thread)
end
redis.call('PEXPIRE', queue, jobTtl)
redis.call('PEXPIRE', threads, jobTtl)
return 1
`

const CLAIM = CLOCK + `
local threads = KEYS[1]
local queuePrefix, nonce = ARGV[1], ARGV[2]
local leaseMs, maxAttempts = tonumber(ARGV[3]), tonumber(ARGV[4])
local maxScan = 64
for _ = 1, maxScan do
  local thread = redis.call('ZRANGEBYSCORE', threads, '-inf', now, 'LIMIT', 0, 1)[1]
  if not thread then return nil end
  local queue = queuePrefix .. thread
  local job = redis.call('LINDEX', queue, 0)
  if not job then
    redis.call('ZREM', threads, thread)
  else
    local entry = redis.call('HMGET', job, 'payload', 'attempt')
    local ttl = redis.call('PTTL', job)
    if entry[1] and ttl > 0 and tonumber(entry[2]) < maxAttempts then
      local lease = thread .. ':' .. nonce
      local attempt = redis.call('HINCRBY', job, 'attempt', 1)
      redis.call('HSET', job, 'lease', lease)
      redis.call('ZADD', threads, now + math.min(leaseMs, ttl), thread)
      return {job, entry[1], lease, attempt}
    end
    redis.call('LPOP', queue)
    redis.call('DEL', job)
    if redis.call('LLEN', queue) == 0 then redis.call('ZREM', threads, thread) end
  end
end
return nil
`

const UPDATE_LEASE = CLOCK + `
local threads, queue = KEYS[1], KEYS[2]
local thread, lease, action = ARGV[1], ARGV[2], ARGV[3]
local leaseMs, maxAttempts = tonumber(ARGV[4]), tonumber(ARGV[5])
local score = redis.call('ZSCORE', threads, thread)
if not score or tonumber(score) <= now then return 0 end
local job = redis.call('LINDEX', queue, 0)
if not job or redis.call('HGET', job, 'lease') ~= lease then return 0 end
local ttl = redis.call('PTTL', job)
if ttl <= 0 then return 0 end
if action == 'renew' then
  redis.call('ZADD', threads, now + math.min(leaseMs, ttl), thread)
elseif action == 'retry' and tonumber(redis.call('HGET', job, 'attempt')) < maxAttempts then
  local attempt = tonumber(redis.call('HGET', job, 'attempt'))
  redis.call('HDEL', job, 'lease')
  redis.call('ZADD', threads, now + math.min(1000 * 2 ^ (attempt - 1), ttl), thread)
else
  redis.call('LPOP', queue)
  redis.call('DEL', job)
  if redis.call('LLEN', queue) == 0 then
    redis.call('ZREM', threads, thread)
  else
    redis.call('ZADD', threads, now, thread)
  end
end
return 1
`

function digest(...parts: string[]) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex")
}

function seal(key: string, value: string): string {
  return Buffer.from(encryptDatabaseBytes(Buffer.from(JSON.stringify([key, value])))).toString("base64")
}

function open(key: string, value: string): string {
  const decoded = Buffer.from(decryptDatabaseBytes(Buffer.from(value, "base64"))).toString("utf8")
  const [storedKey, plaintext] = sealedValueSchema.parse(JSON.parse(decoded))
  if (storedKey !== key) throw new Error("teams_store_invalid_payload")
  return plaintext
}

export function createTeamsStore(config: TeamsConfig): TeamsStore {
  const url = config.redisUrl?.trim()
  if (!url) throw new Error("teams_store_redis_required")
  const redis = new Redis(url, { maxRetriesPerRequest: 1, commandTimeout: 5000, autoResendUnfulfilledCommands: false })
  redis.on("error", () => {})
  const scope = `openwork:teams-assistant:v1:{${digest(config.organizationId, config.appId)}}:`
  const threads = `${scope}threads`
  const queuePrefix = `${scope}queue:`
  const valueKey = (key: string) => `${scope}value:${digest(key)}`

  async function updateLease(lease: string, action: "finish" | "renew" | "retry"): Promise<boolean> {
    const match = /^([0-9a-f]{64}):[0-9a-f-]{36}$/.exec(lease)
    const thread = match?.[1]
    if (!thread) return false
    return await redis.eval(UPDATE_LEASE, 2, threads, `${queuePrefix}${thread}`,
      thread, lease, action, LEASE_MS, MAX_ATTEMPTS) === 1
  }

  return {
    async enqueue(turn) {
      const queuedTurn = queuedTurnSchema.parse(turn)
      const thread = teamsThreadKey(queuedTurn)
      const id = digest(queuedTurn.tenantId, queuedTurn.conversationId, queuedTurn.id)
      const job = `${scope}job:${id}`
      return await redis.eval(ENQUEUE, 4, threads, `${queuePrefix}${thread}`, job, `${scope}dedup:${id}`,
        thread, seal(job, JSON.stringify(queuedTurn)), JOB_TTL_MS, DEDUP_TTL_MS) === 1
    },
    async claim() {
      const result = claimResultSchema.parse(await redis.eval(CLAIM, 1, threads, queuePrefix, randomUUID(), LEASE_MS, MAX_ATTEMPTS))
      if (result === null) return null
      const [job, payload, lease, attempt] = result
      return { turn: queuedTurnSchema.parse(JSON.parse(open(job, payload))), lease, attempt }
    },
    async finish(lease, retry) {
      await updateLease(lease, retry ? "retry" : "finish")
    },
    renew: (lease) => updateLease(lease, "renew"),
    async get(key) {
      const scopedKey = valueKey(key)
      const value = await redis.get(scopedKey)
      return value === null ? null : open(scopedKey, value)
    },
    async put(key, value, ttlSeconds) {
      if (!Number.isFinite(ttlSeconds) || ttlSeconds <= 0) throw new Error("teams_store_invalid_ttl")
      const scopedKey = valueKey(key)
      const ttl = Math.min(MAX_VALUE_TTL_SECONDS, Math.ceil(ttlSeconds))
      await redis.set(scopedKey, seal(scopedKey, value), "EX", ttl)
    },
    close: () => redis.disconnect(),
  }
}
