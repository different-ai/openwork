import { createHash, randomUUID } from "node:crypto"
import { setTimeout as delay } from "node:timers/promises"
import Redis from "ioredis"
import { z } from "zod"
import {
  computerControlJson, MAX_COMPUTER_CONTROL_BYTES, scopeKey,
  type ComputerCall, type ComputerJob, type ComputerReply, type ComputerScope,
} from "./service-protocol.js"

export type ServiceMailbox = {
  request(scope: ComputerScope, call: ComputerCall, signal: AbortSignal): Promise<unknown>
  exchange(scope: ComputerScope, reply: ComputerReply | undefined, signal: AbortSignal): Promise<ComputerJob | null>
}

const CALL_MS = 15_000
const EXCHANGE_MS = 10_000
const POLL_MS = 200
const MAX_SCOPE_JOBS = 8
const MAX_LOCAL_REQUESTS = 128
const MAX_LOCAL_POLLS = 128
const MAX_ENVELOPE_BYTES = MAX_COMPUTER_CONTROL_BYTES + 512

const callSchema = z.strictObject({
  protocol: z.literal("openwork.backend.v1"),
  id: z.string(),
  revision: z.string(),
  name: z.string(),
  input: z.record(z.string(), z.json()),
  requestId: z.string(),
  actor: z.strictObject({
    organizationId: z.string(), installationId: z.string(), memberId: z.string(), actorId: z.string(),
    kind: z.literal("person"),
  }),
  permissions: z.tuple([]),
  workspace: z.strictObject({
    id: z.string(), installationRevision: z.number(), collection: z.string(), write: z.literal(false),
    permissions: z.array(z.enum(["read", "create", "update"])), rows: z.tuple([]),
  }),
})
const replySchema = z.union([
  z.strictObject({ result: z.json() }),
  z.strictObject({ error: z.literal("unavailable") }),
])
const envelopeSchema = z.tuple([z.string(), z.uuidv4(), z.enum(["call", "reply"]), z.unknown()])

function unavailable() {
  return new Error("computer_service_unavailable")
}

function boundedJson(value: unknown) {
  const json = JSON.stringify(value)
  if (json === undefined || Buffer.byteLength(json) > MAX_ENVELOPE_BYTES) throw unavailable()
  return json
}

type Action = "enqueue" | "claim" | "reply" | "take" | "cancel"
type Store = (key: string, action: Action, id?: string, data?: string, ttl?: number) => Promise<string[]>

const TRANSITION = `
local key, action, id, payload = KEYS[1], ARGV[1], ARGV[2], ARGV[3]
local clock = redis.call('TIME')
local now = tonumber(clock[1]) * 1000 + math.floor(tonumber(clock[2]) / 1000)
local function live(job, value)
  if not value then return nil end
  local separator = string.find(value, ':', 2, true)
  local deadline = separator and tonumber(string.sub(value, 2, separator - 1))
  if deadline and deadline > now then return deadline, separator end
  redis.call('HDEL', key, job)
  return nil
end
if action == 'cancel' then
  redis.call('HDEL', key, id)
  return {}
end
if action == 'enqueue' or action == 'claim' then
  local entries, count, first, expiration, value = redis.call('HGETALL', key), 0, nil, nil, nil
  for i = 1, #entries, 2 do
    local job, entry = entries[i], entries[i + 1]
    local deadline, separator = live(job, entry)
    if deadline then
      count = count + 1
      if action == 'claim' and string.sub(entry, 1, 1) == 'p' and (not expiration or deadline < expiration) then
        first, expiration, value = job, deadline, string.sub(entry, separator + 1)
      end
    end
  end
  if action == 'claim' then
    if not first then return {} end
    redis.call('HSET', key, first, 'c' .. expiration .. ':')
    return {first, value}
  end
  local ttl = tonumber(ARGV[4])
  if count >= tonumber(ARGV[5]) or ttl <= 0 or redis.call('HEXISTS', key, id) == 1 then return {} end
  redis.call('HSET', key, id, 'p' .. (now + ttl) .. ':' .. payload)
  if redis.call('PTTL', key) < ttl then redis.call('PEXPIRE', key, ttl) end
  return {id}
end
local entry = redis.call('HGET', key, id)
local deadline, separator = live(id, entry)
if not deadline then return {} end
local state = string.sub(entry, 1, 1)
if action == 'reply' and state == 'c' then
  redis.call('HSET', key, id, 'r' .. deadline .. ':' .. payload)
elseif action == 'take' and state == 'r' then
  redis.call('HDEL', key, id)
  return {string.sub(entry, separator + 1)}
end
return {}
`

function createMemoryStore(): Store {
  type Entry = { state: "pending" | "claimed" | "replied"; deadline: number; data: string }
  const scopes = new Map<string, Map<string, Entry>>()
  return async (key, action, id = "", data = "", ttl = 0) => {
    const now = performance.now()
    const entries = scopes.get(key) ?? new Map<string, Entry>()
    for (const [job, entry] of entries) if (entry.deadline <= now) entries.delete(job)
    if (!entries.size) scopes.delete(key)
    if (action === "enqueue") {
      if (entries.size >= MAX_SCOPE_JOBS || entries.has(id) || ttl <= 0) return []
      entries.set(id, { state: "pending", deadline: now + ttl, data })
      scopes.set(key, entries)
      return [id]
    }
    if (action === "claim") {
      let first: [string, Entry] | undefined
      for (const entry of entries) {
        if (entry[1].state === "pending" && (!first || first[1].deadline > entry[1].deadline)) first = entry
      }
      if (!first) return []
      const [job, { deadline, data }] = first
      entries.set(job, { state: "claimed", deadline, data: "" })
      return [job, data]
    }
    const entry = entries.get(id)
    if (action === "reply" && entry?.state === "claimed") entries.set(id, { ...entry, state: "replied", data })
    const take = action === "take" && entry?.state === "replied" ? entry.data : undefined
    if (action === "cancel" || take !== undefined) {
      entries.delete(id)
      if (!entries.size) scopes.delete(key)
    }
    return take === undefined ? [] : [take]
  }
}

function createRedisStore(url: string): Store {
  let redis: Redis | undefined
  let initialConnection: Promise<void> | undefined
  return async (key, action, id = "", data = "", ttl = 0) => {
    if (!redis) {
      redis = new Redis(url, {
        lazyConnect: true,
        enableOfflineQueue: false,
        autoResendUnfulfilledCommands: false,
        maxRetriesPerRequest: 0,
        connectTimeout: 1_000,
        commandTimeout: 1_000,
        socketTimeout: 1_000,
      })
      redis.on("error", () => {})
      initialConnection = redis.connect().catch(() => undefined)
    }
    await initialConnection
    const result: unknown = await redis.eval(TRANSITION, 1, key, action, id, data, ttl, MAX_SCOPE_JOBS)
    return z.array(z.string()).max(2).parse(result)
  }
}

function interruptible<T>(signal: AbortSignal, run: () => Promise<T>): Promise<T> {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const abort = () => reject(unavailable())
    signal.addEventListener("abort", abort, { once: true })
    const finish = () => signal.removeEventListener("abort", abort)
    void Promise.resolve().then(() => {
      signal.throwIfAborted()
      return run()
    }).then((value) => { finish(); resolve(value) }, (error: unknown) => { finish(); reject(error) })
  })
}

export function createServiceMailbox(redisUrl?: string): ServiceMailbox {
  const store = redisUrl === undefined ? createMemoryStore() : createRedisStore(redisUrl)
  const crypto = redisUrl === undefined ? undefined : () => import("@openwork-ee/den-db")
  let requests = 0
  let polls = 0
  let operations = 0

  function mailboxKey(scope: ComputerScope) {
    return `openwork:computer-services:v1:${createHash("sha256").update(scopeKey(scope)).digest("hex")}`
  }

  async function operate(key: string, action: Action, id?: string, data?: string, ttl?: number) {
    if (operations >= MAX_LOCAL_REQUESTS + MAX_LOCAL_POLLS) throw unavailable()
    operations++
    try {
      return await store(key, action, id, data, ttl)
    } finally {
      operations--
    }
  }

  async function pack(key: string, id: string, kind: "call" | "reply", value: unknown) {
    const json = boundedJson([key, id, kind, value])
    if (!crypto) return json
    const { encryptDatabaseBytes } = await crypto()
    return Buffer.from(encryptDatabaseBytes(Buffer.from(json))).toString("base64")
  }

  async function unpack(key: string, id: string, kind: "call" | "reply", data: string) {
    if (Buffer.byteLength(data) > MAX_ENVELOPE_BYTES * 2) throw unavailable()
    let json = data
    if (crypto) {
      const { decryptDatabaseBytes } = await crypto()
      json = Buffer.from(decryptDatabaseBytes(Buffer.from(data, "base64"))).toString("utf8")
    }
    if (Buffer.byteLength(json) > MAX_ENVELOPE_BYTES) throw unavailable()
    const [storedKey, storedId, storedKind, payload] = envelopeSchema.parse(JSON.parse(json))
    if (storedKey !== key || storedId !== id || storedKind !== kind) throw unavailable()
    return payload
  }

  return {
    async request(scope, call, signal) {
      if (signal.aborted || requests >= MAX_LOCAL_REQUESTS) throw unavailable()
      const key = mailboxKey(scope)
      const id = randomUUID()
      requests++
      const deadline = performance.now() + CALL_MS
      const active = AbortSignal.any([signal, AbortSignal.timeout(CALL_MS)])
      let attempted = false
      let consumed = false
      try {
        if (call.actor.organizationId !== scope.organizationId || call.id !== scope.extensionId) throw unavailable()
        const checked = callSchema.parse(computerControlJson.parse(call))
        const payload = await interruptible(active, () => pack(key, id, "call", checked))
        const [created] = await interruptible(active, async () => {
          attempted = true
          return operate(key, "enqueue", id, payload, Math.floor(deadline - performance.now()))
        })
        if (created !== id) throw unavailable()
        while (true) {
          const [reply] = await interruptible(active, () => operate(key, "take", id))
          if (reply !== undefined) {
            consumed = true
            const output = replySchema.parse(await interruptible(active, () => unpack(key, id, "reply", reply)))
            if (active.aborted || "error" in output) throw unavailable()
            return output.result
          }
          await delay(POLL_MS, undefined, { signal: active })
        }
      } catch {
        throw unavailable()
      } finally {
        if (attempted && !consumed) void operate(key, "cancel", id).catch(() => undefined)
        requests--
      }
    },
    async exchange(scope, reply, signal) {
      if (signal.aborted) return null
      if (polls >= MAX_LOCAL_POLLS) throw unavailable()
      const key = mailboxKey(scope)
      polls++
      const active = AbortSignal.any([signal, AbortSignal.timeout(EXCHANGE_MS)])
      try {
        if (reply) {
          const id = z.uuidv4().parse(reply.id)
          const value = "error" in reply ? { error: reply.error } : { result: computerControlJson.parse(reply.result) }
          const checked = replySchema.parse(value)
          const payload = await interruptible(active, () => pack(key, id, "reply", checked))
          await interruptible(active, () => operate(key, "reply", id, payload))
          return null
        }
        while (true) {
          const [id, data] = await interruptible(active, () => operate(key, "claim"))
          if (id !== undefined && data !== undefined) {
            const call = callSchema.parse(await interruptible(active, () => unpack(key, id, "call", data)))
            return active.aborted ? null : { id, call }
          }
          await delay(POLL_MS, undefined, { signal: active })
        }
      } catch {
        if (active.aborted) return null
        throw unavailable()
      } finally {
        polls--
      }
    },
  }
}

let configuredMailbox: Promise<ServiceMailbox> | undefined
function getConfiguredMailbox() {
  configuredMailbox ??= import("../env.js").then(({ env }) => {
    if (env.databaseRedisUrl) return createServiceMailbox(env.databaseRedisUrl)
    if (env.devMode && (process.env.NODE_TEST_CONTEXT || process.env.NODE_ENV === "test")) return createServiceMailbox()
    throw unavailable()
  }).catch(() => { throw unavailable() })
  return configuredMailbox
}

export const serviceMailbox: ServiceMailbox = {
  async request(scope, call, signal) {
    return (await getConfiguredMailbox()).request(scope, call, signal)
  },
  async exchange(scope, reply, signal) {
    return (await getConfiguredMailbox()).exchange(scope, reply, signal)
  },
}
