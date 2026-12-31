import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { randomUUID } from "node:crypto"
import { z } from "zod"

const id = z.string().min(1).max(160).regex(/^[^\s\p{Cc}]+$/u)
const slug = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/)
const hash = z.string().regex(/^[a-f0-9]{64}$/)
const program = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,63}$/)

const grantRecord = z.strictObject({
  organizationId: id,
  memberId: id,
  providerId: slug,
  digest: hash,
  enabled: z.boolean(),
  agentTools: z.boolean(),
  approvedAt: z.int().nonnegative(),
  programs: z.array(program).max(16),
})

const storeFile = z.strictObject({
  version: z.literal(1),
  grants: z.record(z.string(), grantRecord),
})

function keyOf({ organizationId, memberId, providerId, digest }) {
  return JSON.stringify([id.parse(organizationId), id.parse(memberId), slug.parse(providerId), hash.parse(digest)])
}

export function createLocalBackendGrantStore({ filePath }) {
  function load() {
    try {
      const raw = readFileSync(filePath, "utf8")
      const parsed = storeFile.safeParse(JSON.parse(raw))
      if (parsed.success) return parsed.data
    } catch {
    }
    return { version: 1, grants: {} }
  }

  function save(data) {
    mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 })
    const temp = `${filePath}.${randomUUID()}.tmp`
    writeFileSync(temp, JSON.stringify(data, null, 2), { mode: 0o600 })
    renameSync(temp, filePath)
  }

  return Object.freeze({
    get(scope) {
      const key = keyOf(scope)
      const data = load()
      return data.grants[key] ? structuredClone(data.grants[key]) : null
    },
    isEnabled(scope) {
      const entry = this.get(scope)
      return entry?.enabled === true
    },
    isAgentToolsEnabled(scope) {
      const entry = this.get(scope)
      return entry?.enabled === true && entry.agentTools === true
    },
    approve(scope, options = {}) {
      const data = load()
      const organizationId = id.parse(scope.organizationId)
      const memberId = id.parse(scope.memberId)
      const providerId = slug.parse(scope.providerId)
      const digest = hash.parse(scope.digest)
      for (const [existingKey, existing] of Object.entries(data.grants)) {
        if (existing.organizationId === organizationId && existing.memberId === memberId && existing.providerId === providerId) {
          delete data.grants[existingKey]
        }
      }
      const entry = grantRecord.parse({
        organizationId,
        memberId,
        providerId,
        digest,
        enabled: true,
        agentTools: Boolean(options.agentTools),
        approvedAt: Date.now(),
        programs: Array.isArray(options.programs) ? [...new Set(options.programs)] : [],
      })
      data.grants[keyOf(entry)] = entry
      save(data)
      return structuredClone(entry)
    },
    revoke(scope) {
      const data = load()
      const organizationId = id.parse(scope.organizationId)
      const memberId = id.parse(scope.memberId)
      const providerId = slug.parse(scope.providerId)
      const digest = scope.digest ? hash.parse(scope.digest) : undefined
      let changed = false
      for (const [existingKey, existing] of Object.entries(data.grants)) {
        if (existing.organizationId === organizationId && existing.memberId === memberId &&
          existing.providerId === providerId && (!digest || existing.digest === digest)) {
          delete data.grants[existingKey]
          changed = true
        }
      }
      if (changed) save(data)
      return changed
    },
    list(organizationId, memberId) {
      const org = id.parse(organizationId)
      const member = id.parse(memberId)
      const data = load()
      return Object.values(data.grants)
        .filter(entry => entry.organizationId === org && entry.memberId === member)
        .map(entry => structuredClone(entry))
    },
  })
}
