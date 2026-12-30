import { z } from "zod"
import { check, fingerprint, id, parse } from "../protocol.mjs"
import { wireValue } from "./wire-client.mjs"

export const resourcePermissions = Object.freeze([
  "identity.read", "storage.read", "storage.write", "blobs.read", "blobs.write", "models.generate",
])

export function dependencies(permissions) {
  return permissions.includes("models.generate") ? ["gateway.chat@1"] : []
}

const receipt = z.object({
  operation: id, result: z.string().max(32_768), cents: z.int().nonnegative().max(100_000_000),
})
const mediaType = z.string().regex(/^[a-z0-9+.-]+\/[a-z0-9+.-]+$/i).max(128)

function collection(ctx, kind, permit, delegated) {
  const { app, actor, member } = ctx.identity
  const bucket = fingerprint([kind, app, delegated ? member : actor, member])
  const pending = new Map()
  const read = key => pending.get(key) ?? ctx.atomic(tx => tx.get(bucket, key))
  ctx.beforeCommit(tx => {
    for (const [key, row] of pending) {
      tx.put(bucket, key, row.revision - 1, row.value)
    }
  })
  return {
    get(key) {
      permit(kind + ".read")
      return structuredClone(read(parse(id, key)) ?? null)
    },
    put(key, value, expected) {
      permit(kind + ".write")
      parse(id, key)
      check(!pending.has(key), "duplicate_write", "Write each key once per function.", 409)
      const current = read(key)?.revision ?? 0
      check(expected === undefined || expected === current, "conflict", "Review the latest version.", 409)
      const revision = current + 1
      pending.set(key, { key, revision, value })
      return { key, revision }
    },
    list({ after = "", limit = 100 } = {}) {
      permit(kind + ".read")
      if (after !== "") parse(id, after)
      check(Number.isSafeInteger(limit) && limit >= 1 && limit <= 200, "invalid_limit")
      const rows = new Map(ctx.atomic(tx => tx.list(bucket, after, limit)).map(row => [row.key, row]))
      for (const [key, row] of pending) if (key > after) rows.set(key, row)
      return [...rows.keys()].sort().slice(0, limit).map(key => structuredClone(rows.get(key)))
    },
  }
}

export function resources(ctx, permissions, delegate) {
  function permit(permission) {
    ctx.check()
    check(permissions.includes(permission) && (!delegate || delegate.permissions.includes(permission)),
      "missing_resource", "This module cannot use that resource.")
  }
  const records = collection(ctx, "storage", permit, delegate)
  const files = collection(ctx, "blobs", permit, delegate)
  let generation = 0
  return Object.freeze({
    request() {
      ctx.check()
      return Object.freeze({ requestId: ctx.request, signal: ctx.signal, deadline: ctx.deadline })
    },
    identity() {
      permit("identity.read")
      const { org, app, actor, member, kind } = ctx.identity
      return Object.freeze({ organizationId: org, appId: app, actorId: actor, memberId: member, kind })
    },
    storage: {
      async get(key) { return records.get(key) },
      async list(options) { return records.list(options) },
      async put(key, value, expectedRevision) { return records.put(key, wireValue(value), expectedRevision) },
    },
    blobs: {
      async get(key) {
        const row = files.get(key)
        if (!row) return null
        const { revision, value } = row
        return { key, revision, contentType: value.contentType, bytes: Uint8Array.from(Buffer.from(value.data, "base64")) }
      },
      async put(key, bytes, { contentType = "application/octet-stream", expectedRevision } = {}) {
        check(bytes instanceof Uint8Array && bytes.byteLength <= 1_048_576, "invalid_blob")
        return files.put(key, {
          contentType: parse(mediaType, contentType), data: Buffer.from(bytes).toString("base64"),
        }, expectedRevision)
      },
    },
    models: {
      async generate(prompt) {
        permit("models.generate")
        const text = parse(z.string().min(1).max(16_384), prompt)
        const reply = parse(receipt, await ctx.call("gateway.chat@1", { text }, "generate-" + generation++))
        return { text: reply.result, operation: reply.operation, cents: reply.cents }
      },
    },
  })
}
